'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { flushCache } = require('../core/translator');
const { withDeadline, createCancelSignal } = require('../core/async');
const { isCancelled } = require('../core/errors');
const registry = require('../core/registry');
const { root } = require('../paths');
const { getConfig, normalizeFormats, getCredentialDecryptStatus } = require('../config');
const { printHtmlToPdf } = require('../pet/pdf-print');
const { broadcast } = require('./broadcast');

const PREFLIGHT_TIMEOUT_MS = 30000;

function publicResult(result) {
  const { results = [], partialResults, ...summary } = result;
  const compact = items => items.map(({ markdown, translatedMarkdown, ...item }) => item);
  return { ...summary, results: compact(results), ...(partialResults ? { partialResults: compact(partialResults) } : {}) };
}

function createJobManager({ askViaPet, getCacheReady, getModelCatalog }) {
  const queue = [];
  let currentJob = null;
  let closed = false;
  let sequence = 0;

  async function execute(job) {
    const { files, signal } = job;
    const config = getConfig();
    config.parser = { ...config.parser, credentialDecryptFailed: getCredentialDecryptStatus().tokenFailed };
    config.output.libraryDir = path.resolve(root(), config.output.libraryDir || 'translated');
    const push = data => broadcast('job:progress', { ...data, jobId: job.id });
    for (const [index, file] of files.entries()) {
      push({ stage: 'prepare', percent: 0, phaseIndeterminate: true,
        message: '正在检查文件 ' + (index + 1) + '/' + files.length + '：' + path.basename(file), files });
      try {
        await withDeadline(() => fs.promises.access(file, fs.constants.R_OK), {
          timeoutMs: PREFLIGHT_TIMEOUT_MS, signal, label: '读取文件「' + path.basename(file) + '」'
        });
      } catch (error) {
        if (error.code === 'ENOENT') throw new Error('文件不存在：' + file);
        if (error.code === 'EACCES') throw new Error('无权读取文件：' + file);
        throw error;
      }
    }
    push({ stage: 'prepare', percent: 0, phaseIndeterminate: true, message: '正在准备翻译缓存…' });
    await withDeadline(() => getCacheReady(), { timeoutMs: PREFLIGHT_TIMEOUT_MS, signal, label: '准备翻译缓存' });
    const { run } = require('../core/pipeline');
    const result = await run({ files, config, signal, force: job.force, reformat: job.reformat, retryIncomplete: job.retryIncomplete,
      onProgress: push,
      printPdf: (html, pdfPath, opts) => printHtmlToPdf({ html, pdfPath, ...opts }),
      onBeforeTranslate: async info => await askViaPet({
        message: info.fileName + '\n\n' + info.reason + '。\n还要继续翻译吗？',
        options: [{ value: 'translate', label: '仍然翻译' }, { value: 'skip', label: '跳过这篇' }], signal
      }) === 'translate'
    });
    let message = result.failed ? '翻译失败：' + (result.failures || []).map(f => f.name + '：' + f.message).join('\n')
      : result.succeeded ? '翻译完成' : '任务结束，没有生成新译文';
    if (result.segmentFailures) message += '（' + result.segmentFailures + ' 段未译，已保留原文）';
    if (result.parseWarningCount) message += '（' + result.parseWarningCount + ' 项解析提示，请对照原文检查）';
    push({ stage: result.failed ? 'error' : 'done', percent: 100, message });
    return { ...publicResult(result), message };
  }

  async function pump() {
    if (closed || currentJob || !queue.length) return;
    const job = queue.shift();
    currentJob = job;
    let result;
    try {
      broadcast('job:progress', { stage: 'prepare', percent: 0, files: job.files, jobId: job.id, message: '准备处理论文…' });
      result = await execute(job);
    } catch (error) {
      const cancelled = isCancelled(error);
      const failures = error.partialFailures || [{ name: path.basename(job.files[0]), message: error.message }];
      result = publicResult({ ok: false, message: error.message || String(error), cancelled,
        total: job.files.length, succeeded: 0, failed: cancelled ? 0 : failures.length,
        partialResults: error.partialResults || [], failures });
      broadcast('job:progress', { jobId: job.id, stage: 'error', percent: 0, message: result.message });
    } finally {
      await flushCache().catch(error => console.warn('[cache]', error.message));
    }
    result.jobId = job.id;
    try { broadcast('job:result', result); } catch {}
    job.resolve(result);
    currentJob = null;
    void pump();
  }

  function start(payload = {}) {
    if (closed) return Promise.resolve({ ok: false, cancelled: true, message: '应用正在退出' });
    const raw = Array.isArray(payload.files) ? payload.files : [payload.files];
    const files = [...new Set(raw.filter(file => typeof file === 'string' && file.trim()))];
    if (!files.length || files.length > 1000) return Promise.resolve({ ok: false, message: '请选择 1–1000 个文件' });
    if (!getConfig().translate.apiKey && !payload.reformat) {
      return Promise.resolve({ ok: false, code: 'NO_API_KEY', message: getCredentialDecryptStatus().apiKeyFailed
        ? '翻译 API Key 无法在本机解密（配置可能来自其他电脑），请打开设置重新填写'
        : '还没配置翻译模型的 API Key' });
    }
    if (!payload.reformat && typeof getModelCatalog === 'function') {
      const catalog = getModelCatalog();
      if (catalog?.status === 'invalid') {
        return Promise.resolve({
          ok: false,
          code: 'MODEL_NAME_INVALID',
          message: catalog.message || `当前模型名“${catalog.model || ''}”已失效，请重新配置模型`
        });
      }
    }
    if (queue.length >= 100) return Promise.resolve({ ok: false, message: '排队任务过多，请稍后再试' });
    return new Promise(resolve => {
      const job = { id: 'job-' + ++sequence, files, force: !!payload.force, reformat: !!payload.reformat, retryIncomplete: !!payload.retryIncomplete,
        signal: createCancelSignal(), resolve };
      queue.push(job);
      if (currentJob) broadcast('job:progress', { stage: 'queued', jobId: job.id, position: queue.length,
        message: '已排队，第 ' + queue.length + ' 批，共 ' + files.length + ' 篇' });
      void pump();
    });
  }

  function cancel(jobId) {
    if (jobId && currentJob?.id !== jobId) {
      const index = queue.findIndex(job => job.id === jobId);
      if (index < 0) return { ok: false, message: '任务不存在' };
      const [job] = queue.splice(index, 1);
      job.resolve({ ok: false, jobId, cancelled: true, message: '已取消' });
    } else {
      if (!currentJob) return { ok: false, message: '当前没有进行中的任务' };
      currentJob.signal.cancel();
    }
    return { ok: true, message: '已请求取消' };
  }

  async function checkFiles(files) {
    const config = getConfig();
    const targetFormats = normalizeFormats(config.output?.formats);

    const list = Array.isArray(files) ? files : [];
    const CONC = 4;
    const out = new Array(list.length);
    let cursor = 0;
    async function worker() {
      for (;;) {
        const idx = cursor++;
        if (idx >= list.length) return;
        const f = list[idx];
        try {
          const hit = await withDeadline(() => registry.lookup(f, { targetFormats }), {
            timeoutMs: PREFLIGHT_TIMEOUT_MS,
            label: `检查文件「${path.basename(f)}」`
          });
          const translated = hit.translated && registry.translationModeMatches(hit.record, config.translate);
          const bundle = translated && hit.hasBundle
            ? await withDeadline(() => registry.getBundle(hit.key, hit.record), {
              timeoutMs: PREFLIGHT_TIMEOUT_MS,
              label: `读取文件「${path.basename(f)}」的译文快照`
            })
            : null;
          const needsRetypeset = !!(bundle && registry.outputProfileChanged(bundle, config.output));
          const desiredContent = config.output?.content === 'bilingual' ? 'bilingual' : 'mono';
          out[idx] = {
            file: f,
            translated,
            record: hit.record,
            existingFormats: hit.existingFormats || [],
            missingFormats: hit.missingFormats || [],
            hasBundle: !!hit.hasBundle,
            outputsDeleted: !!hit.outputsDeleted,
            needsRetypeset,
            canRetypeset: !!(bundle && registry.selectBundleMarkdown(bundle, desiredContent)),
            failedSegments: translated ? (hit.record?.failedSegments ?? bundle?.failedSegments ?? 0) : 0
          };
        } catch {
          out[idx] = {
            file: f,
            translated: false,
            record: null,
            existingFormats: [],
            missingFormats: [],
            hasBundle: false
          };
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONC, Math.max(1, list.length)) }, worker));
    return out;
  }

  async function shutdown() {
    closed = true;
    for (const job of queue.splice(0)) job.resolve({ ok: false, jobId: job.id, cancelled: true, message: '应用正在退出' });
    if (!currentJob) return;
    const job = currentJob;
    const done = new Promise(resolve => {
      const original = job.resolve;
      job.resolve = result => { original(result); resolve(); };
    });
    job.signal.cancel();
    await withDeadline(() => done, { timeoutMs: 5000, label: '结束任务' }).catch(() => {});
  }

  return { start, cancel, isBusy: () => !!currentJob, checkFiles, shutdown };
}

module.exports = { createJobManager };
