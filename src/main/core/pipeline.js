'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { parse } = require('./parser');
const multimodal = require('./multimodal');
const { splitMarkdown, reassemble } = require('./chunker');
const translatorMod = require('./translator');
const { translateSegments, flushCache } = translatorMod;
const { exportResults, exportFromMarkdown } = require('./exporter');
const { detectEnglishPaper, extractTitle, uniqueBaseName } = require('./text');
const { rm: rmDir } = require('./fsx');
const { withDeadline } = require('./async');
const { CancelledError, isCancelled } = require('./errors');
const registry = require('./registry');
const { cacheDir } = require('../paths');

const STAGE_RANGE = {
  prepare: [0, 2],
  parse: [0, 32],
  lang: [32, 36],
  chunk: [36, 42],
  translate: [42, 84],
  export: [84, 92],
  print: [92, 96],
  archive: [96, 100]
};

function makeReporter(onProgress, { index, total, fileName }) {
  let lastStage = '';
  return ({ stage, message, percent, ...details }) => {
    const [lo, hi] = STAGE_RANGE[stage] || [0, 100];
    const hasPhasePercent = Number.isFinite(percent);

    const phasePercent = hasPhasePercent ? Math.max(0, Math.min(100, percent)) : null;
    const inPaper = lo + ((phasePercent ?? 0) / 100) * (hi - lo);

    const overall = Math.round(((index + inPaper / 100) / total) * 100);

    onProgress({
      stage,
      percent: Math.max(0, Math.min(100, overall)),
      phasePercent,
      phaseIndeterminate: phasePercent === null,
      phaseChanged: stage !== lastStage,
      inPaper: Math.round(inPaper),
      index,
      total,
      fileName,
      ...details,
      message: total > 1 ? `[${index + 1}/${total}] ${fileName} — ${message || ''}` : message
    });
    lastStage = stage;
  };
}

function safeRemove(dir) {
  return rmDir(dir).catch(() => {});
}

function isChildPath(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return Boolean(relative) && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative);
}

async function moveToUniquePath(source, destinationDir) {
  await fs.promises.mkdir(destinationDir, { recursive: true });
  const parsed = path.parse(source);
  let candidate = path.join(destinationDir, path.basename(source));
  let index = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(destinationDir, `${parsed.name} (${index})${parsed.ext}`);
    index += 1;
  }
  await fs.promises.rename(source, candidate);
  return candidate;
}

async function moveFilesBack(moved) {
  const errors = [];
  for (const item of [...moved].reverse()) {
    if (!fs.existsSync(item.to)) continue;
    if (fs.existsSync(item.from)) {
      errors.push(new Error(`恢复时源路径已被占用：${item.from}`));
      continue;
    }
    try {
      await fs.promises.mkdir(path.dirname(item.from), { recursive: true });
      await fs.promises.rename(item.to, item.from);
    } catch (err) {
      errors.push(err);
    }
  }
  return errors;
}

function attachRollbackErrors(error, rollbackErrors) {
  if (!rollbackErrors.length) return error;
  error.rollbackErrors = rollbackErrors;
  error.message += `；回滚未完全完成：${rollbackErrors.map((item) => item.message).join('；')}`;
  return error;
}

async function stashPreviousOutputs({ libraryDir, existingRecord, onlyPaths }) {
  const trashDir = path.join(libraryDir, '.trash', `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`);
  const moved = [];
  const root = path.resolve(libraryDir);
  const allowed = Array.isArray(onlyPaths) ? new Set(onlyPaths.map((item) => path.resolve(item))) : null;

  const restore = async () => {
    const errors = await moveFilesBack(moved);
    if (!errors.length) await safeRemove(trashDir);
    return errors;
  };

  try {
    if (Array.isArray(existingRecord?.files)) {
      for (const file of existingRecord.files) {
        const source = file?.path ? path.resolve(file.path) : '';
        if (!source || source === root || !isChildPath(libraryDir, source) || !fs.existsSync(source)) continue;
        if (allowed && !allowed.has(source)) continue;
        const target = await moveToUniquePath(source, trashDir);
        moved.push({ from: source, to: target });
      }
    }
  } catch (err) {
    err.commitFailure = true;
    throw attachRollbackErrors(err, await restore());
  }

  return restore;
}

// 提交完整产物，失败时恢复原有文件。
async function commitStagedFiles({ libraryDir, force, existingRecord, backupPaths, files }) {
  const pending = files
    .filter((file) => file.path)
    .map((file) => ({ file, target: path.join(libraryDir, path.basename(file.path)) }));
  const moved = [];
  let restorePrevious = async () => [];

  if (force) {
    restorePrevious = await stashPreviousOutputs({ libraryDir, existingRecord, onlyPaths: backupPaths });
  }

  try {
    for (const { target } of pending) {
      if (fs.existsSync(target)) {
        throw new Error(`输出文件已存在且未登记为本次替换目标，已停止覆盖：${target}`);
      }
    }

    for (const { file, target } of pending) {
      await fs.promises.rename(file.path, target);
      moved.push({ from: file.path, to: target });
    }
    return pending.map(({ file, target }) => ({ ...file, path: target }));
  } catch (err) {
    const rollbackErrors = await moveFilesBack(moved);
    rollbackErrors.push(...await restorePrevious());
    err.commitFailure = true;
    throw attachRollbackErrors(err, rollbackErrors);
  }
}

async function runOne({ pdfPath, config, report, signal, printPdf, onBeforeTranslate, force = false, reuseCache = false }) {
  const startedAt = Date.now();
  const timingsMs = { parse: 0, translate: 0, export: 0 };
  const sourceExt = path.extname(pdfPath).toLowerCase();
  const sourceName = path.basename(pdfPath, sourceExt);
  const workDir = path.join(
    os.tmpdir(),
    'pptor',
    `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );
  await fs.promises.mkdir(workDir, { recursive: true });
  let stagingDir = '';

  try {

    const parseStartedAt = Date.now();
    report({ stage: 'parse', percent: 0, message: '解析 PDF…' });
    let parsed, segments, translations;
    if (config.translate.multimodal === true) {
      const result = await multimodal.translatePdf({
        pdfPath, workDir, translateConfig: config.translate,
        checkpointDir: path.join(cacheDir(), 'vision'), useCache: !force || reuseCache,
        onProgress: (e) => report(e), signal
      });
      ({ parsed, segments, translations } = result);
    } else {
      parsed = await parse({
        pdfPath,
        workDir,
        parserConfig: config.parser,
        onProgress: (e) => report({ ...e, percent: undefined }),
        signal
      });
    }
    timingsMs.parse = Date.now() - parseStartedAt;
    if (config.translate.multimodal) {
      timingsMs.translate = timingsMs.parse;
      timingsMs.parse = 0;
    }
    if (signal?.cancelled) throw new CancelledError();

    if (!config.translate.multimodal) report({ stage: 'lang', percent: 0, message: '判断语种…' });
    const lang = detectEnglishPaper(parsed.markdown);
    if (!config.translate.multimodal) report({
      stage: 'lang',
      percent: 100,
      message: lang.isEnglish ? '英文论文，开始翻译' : '疑似非英文文献'
    });

    if (!config.translate.multimodal && !lang.isEnglish && typeof onBeforeTranslate === 'function') {
      const proceed = await onBeforeTranslate({
        fileName: path.basename(pdfPath),
        sourceName,
        reason: lang.reason,
        cjkRatio: lang.cjkRatio
      });
      if (!proceed) {
        return { name: path.basename(pdfPath), skipped: true, reason: '已跳过（非英文文献）' };
      }
    }
    if (signal?.cancelled) throw new CancelledError();

    if (!config.translate.multimodal) report({ stage: 'chunk', percent: 40, message: '切分文档结构…' });
    segments ||= splitMarkdown(parsed.markdown, {
      maxTokens: config.translate.chunkTokens || 1200,
      preserveParagraphs: true
    });
    const translatable = segments.filter((s) => s.translatable).length;
    if (!config.translate.multimodal) report({
      stage: 'chunk',
      percent: 100,
      message: `${segments.length} 段（${translatable} 段待翻译）`
    });

const translateStartedAt = Date.now();
    translations ||= await translateSegments(segments, config.translate, {
      useCache: !force || reuseCache,
      onProgress: (e) => report(e),
      signal
    });
    if (!config.translate.multimodal) timingsMs.translate = Date.now() - translateStartedAt;
    if (signal?.cancelled) throw new CancelledError();

    const failedSegments = Array.isArray(translations.failedIds) ? translations.failedIds.length : 0;
    if (translatable > 0 && failedSegments >= translatable) {
      throw new Error(`全部 ${translatable} 段翻译失败，请检查模型连接或质量提示后重试`);
    }
    if (failedSegments > 0) {
      report({ stage: 'translate', percent: 100, message: `${failedSegments} 段未能翻译，已保留原文` });
    }

const rawTranslated = reassemble(segments, translations);

    const translatedMarkdown = rawTranslated;
    const title = extractTitle(translatedMarkdown, sourceName);

    const libraryDir = (config.output.libraryDir || '').trim();
    if (!libraryDir) throw new Error('未配置翻译文档库路径');
    await fs.promises.mkdir(libraryDir, { recursive: true });

    let existingRecord = null;
    try {
      const hit = await registry.lookup(pdfPath);
      if (hit?.record) {
        existingRecord = hit.record;
      }
    } catch {

    }

    let baseName;
    if (force && existingRecord?.baseName && (existingRecord.baseName === title || existingRecord.baseName.startsWith(`${title} (`))) {
      baseName = existingRecord.baseName;
    } else if (force) {
      baseName = uniqueBaseName(libraryDir, title);
    } else {

      baseName = uniqueBaseName(libraryDir, title);
    }

    const outDir = libraryDir;
    stagingDir = path.join(
      libraryDir,
      `.${baseName}.pptor-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
    );

const exportStartedAt = Date.now();
    report({ stage: 'export', percent: 30, message: '生成产物…' });
    const pendingPdf = {};
    let { files, embeddedMarkdown, monoEmbeddedMarkdown, bilingualEmbeddedMarkdown } = await exportResults({
      outDir: stagingDir,
      baseName,
      segments,
      translations,
      images: parsed.images,
      outputConfig: config.output,
      pendingPdf,
      signal,
      meta: {
        sourcePdf: path.resolve(pdfPath),
        sourceName,
        title,
        isEnglish: lang.isEnglish,
        cjkRatio: Number(lang.cjkRatio.toFixed(3)),
        parserMode: config.parser.mode,
        model: config.translate.model,
        targetLang: config.translate.targetLang,
        content: config.output.content
      }
    });
    if (signal?.cancelled) throw new CancelledError();

const formats = new Set(config.output.formats || ['pdf']);
    if (formats.has('pdf')) {
      if (!pendingPdf.html || !pendingPdf.path) {
        throw new Error('PDF 导出未准备好打印内容，已停止提交产物');
      }
      if (typeof printPdf !== 'function') {
        throw new Error('PDF 导出不可用：打印服务未连接');
      }
      report({ stage: 'print', percent: 0, message: '导出 PDF…' });
      await printPdf(pendingPdf.html, pendingPdf.path, {
        needsMath: pendingPdf.needsMath,
        signal
      });
      if (signal?.cancelled) throw new CancelledError();
      const real = files.find((f) => f.pending);
      if (!real || !fs.existsSync(pendingPdf.path)) {
        throw new Error('PDF 导出未生成文件，已停止提交产物');
      }
      delete real.pending;
      report({ stage: 'print', percent: 100, message: 'PDF 已生成' });
    }
    timingsMs.export = Date.now() - exportStartedAt;

report({ stage: 'archive', percent: 0, message: '提交译文产物…' });
    files = await commitStagedFiles({ libraryDir, force, existingRecord, files });

const formatsList = [...new Set(files.map((f) => path.extname(f.path).slice(1).toLowerCase()).filter(Boolean))];
    await registry.markDone(pdfPath, {
      outDir,
      title,
      baseName,
      formats: formatsList,
      files: files
        .filter((f) => f.path)
        .map((f) => ({
          path: f.path,
          name: path.basename(f.path),
          format: path.extname(f.path).slice(1).toLowerCase()
        })),
      model: config.translate.model,
      multimodal: config.translate.multimodal === true,
      modelEndpoint: config.translate.multimodal ? String(config.translate.baseUrl || '').replace(/\/+$/, '') : undefined,
      targetLang: config.translate.targetLang,
      failedSegments,
      parserWarnings: parsed.meta?.qualityWarnings || [],
      content: config.output.content === 'bilingual' ? 'bilingual' : 'mono',
      renderMath: config.output.renderMath !== false
    });

    try {
      const { key } = await registry.fingerprint(pdfPath);
      await registry.saveBundle(key, {
        title,
        baseName,
        sourceName,
        outDir,
        embeddedMarkdown,
        translatedMarkdown,
        monoEmbeddedMarkdown,
        bilingualEmbeddedMarkdown,
        formats: formatsList,
        files: files.filter((f) => f.path).map((f) => ({
          path: f.path,
          name: path.basename(f.path),
          format: path.extname(f.path).slice(1).toLowerCase()
        })),
        model: config.translate.model,
        multimodal: config.translate.multimodal === true,
        modelEndpoint: config.translate.multimodal ? String(config.translate.baseUrl || '').replace(/\/+$/, '') : undefined,
        targetLang: config.translate.targetLang,
        failedSegments,
        parserWarnings: parsed.meta?.qualityWarnings || [],
        content: config.output.content === 'bilingual' ? 'bilingual' : 'mono',
        renderMath: config.output.renderMath !== false
      });
    } catch (err) {
      console.warn('[pipeline] 成果快照持久化失败：', err.message);
    }

    report({ stage: 'archive', percent: 100, message: '完成' });
    timingsMs.other = Date.now() - startedAt - timingsMs.parse - timingsMs.translate - timingsMs.export;
    console.info(`[pipeline] 阶段耗时 ${path.basename(pdfPath)} ${JSON.stringify({ timingsMs, model: translations.metrics })}`);

    return {
      name: path.basename(pdfPath),
      sourceName,
      title,
      outDir,
      files,
      isEnglish: lang.isEnglish,
      markdown: parsed.markdown,
      translatedMarkdown,
      stats: {
        segments: segments.length,
        translated: segments.filter(segment => segment.translatable && translations.has(segment.id)).length,
        images: parsed.images.length,
        failedSegments,
        parserWarnings: parsed.meta?.qualityWarnings || [],
        timingsMs,
        model: translations.metrics
      }
    };
  } finally {

    if (stagingDir) await safeRemove(stagingDir);
    await safeRemove(workDir);
  }
}

async function reExportOne({ pdfPath, hit, missingFormats, config, report, signal, printPdf, reformat = false }) {
  const record = hit.record || {};
  const bundle = await registry.getBundle(hit.key, record);
  if (!bundle || !bundle.embeddedMarkdown) {
    throw new Error('未找到已翻译内容的快照数据');
  }
  const storedFailures = record.failedSegments ?? bundle.failedSegments;
  const failedSegments = Number.isInteger(storedFailures) && storedFailures > 0 ? storedFailures : 0;
  const parserWarnings = record.parserWarnings || bundle.parserWarnings || [];
  const desiredContent = config.output?.content === 'bilingual' ? 'bilingual' : 'mono';
  const selectedMarkdown = registry.selectBundleMarkdown(bundle, desiredContent);
  if (!selectedMarkdown) {
    throw new Error(desiredContent === 'bilingual'
      ? '这篇论文的旧版快照不含双语内容，需要强行重翻后才能生成双语版'
      : '这篇论文的旧版快照不含单语译文，需要强行重翻后才能生成单语版');
  }

  const sourceExt = path.extname(pdfPath).toLowerCase();
  const sourceName = path.basename(pdfPath, sourceExt);
  const title = record.title || bundle.title || extractTitle(bundle.embeddedMarkdown, sourceName);
  const libraryDir = (config.output?.libraryDir || record.outDir || '').trim();
  if (!libraryDir) throw new Error('未配置翻译文档库路径');
  await fs.promises.mkdir(libraryDir, { recursive: true });

  const baseName = record.baseName || bundle.baseName || uniqueBaseName(libraryDir, title);

  const outDir = libraryDir;
  const pendingPdf = {};
  const formatsSet = new Set(missingFormats);
  const fmtLabels = missingFormats.map((f) => (f === 'docx' ? 'Word' : f === 'md' ? 'Markdown' : f.toUpperCase())).join('、');

  const stagingDir = path.join(
    libraryDir,
    `.${baseName}.pptor-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  );
  await fs.promises.mkdir(stagingDir, { recursive: true });

  try {
    report({ stage: 'export', percent: 40, message: `正在极速导出 ${fmtLabels}（0 Token 消耗）…` });

    let { files: newFiles } = await exportFromMarkdown({
      outDir: stagingDir,
      baseName,
      embeddedMarkdown: selectedMarkdown,
      formats: formatsSet,
      renderMath: config.output?.renderMath !== false,
      signal,
      pendingPdf
    });
    if (signal?.cancelled) throw new CancelledError();

    if (formatsSet.has('pdf')) {
      if (!pendingPdf.html || !pendingPdf.path) {
        throw new Error('PDF 导出未准备好打印内容，已停止提交产物');
      }
      if (typeof printPdf !== 'function') {
        throw new Error('PDF 导出不可用：打印服务未连接');
      }
      report({ stage: 'print', percent: 0, message: '导出 PDF…' });
      await printPdf(pendingPdf.html, pendingPdf.path, {
        needsMath: pendingPdf.needsMath,
        signal
      });
      if (signal?.cancelled) throw new CancelledError();
      const real = newFiles.find((f) => f.pending);
      if (!real || !fs.existsSync(pendingPdf.path)) {
        throw new Error('PDF 导出未生成文件，已停止提交产物');
      }
      delete real.pending;
      report({ stage: 'print', percent: 100, message: 'PDF 已生成' });
    }

    report({ stage: 'archive', percent: 0, message: '提交新格式产物…' });
    newFiles = await commitStagedFiles({
      libraryDir: outDir,
      force: true,
      existingRecord: record,
      backupPaths: newFiles.filter((file) => file.path).map((file) => path.join(outDir, path.basename(file.path))),
      files: newFiles
    });
    await safeRemove(stagingDir);

    await registry.updateOutputs(hit.key, {
      files: newFiles.map((f) => ({
        path: f.path,
        name: path.basename(f.path),
        format: path.extname(f.path).slice(1).toLowerCase()
      })),
      formats: missingFormats,
      outDir,
      content: desiredContent,
      renderMath: config.output?.renderMath !== false
    });

    const replacedFormats = new Set(missingFormats);
    const baseFiles = hit.outputsDeleted ? [] : (bundle.files || []).filter((f) => !replacedFormats.has(registry.normalizeFormat(f.format)));
    const baseFormats = hit.outputsDeleted ? [] : (bundle.formats || []);
    await registry.updateBundle(hit.key, {
      outDir,
      files: [
        ...baseFiles,
        ...newFiles.map((f) => ({
          path: f.path,
          name: path.basename(f.path),
          format: path.extname(f.path).slice(1).toLowerCase()
        }))
      ],
      formats: [...new Set([...baseFormats, ...missingFormats])],
      content: desiredContent,
      renderMath: config.output?.renderMath !== false,
      failedSegments,
      embeddedMarkdown: selectedMarkdown
    });

    report({
      stage: 'archive',
      percent: 100,
      message: `已完成！成功导出【${fmtLabels}】格式（0 Token 消耗）`
    });

    return {
      name: path.basename(pdfPath),
      sourceName,
      title,
      outDir,
      files: newFiles,
      isEnglish: true,
      isReExport: true,
      isRetypeset: reformat,
      reExportFormats: missingFormats,
      markdown: '',
      translatedMarkdown: bundle.translatedMarkdown || bundle.embeddedMarkdown,
      stats: {
        segments: 0,
        translated: 0,
        images: 0,
        failedSegments,
        parserWarnings,
        reExported: true
      }
    };
  } finally {
    if (stagingDir) await safeRemove(stagingDir);
  }
}

async function run({
  files,
  config,
  onProgress = () => {},
  signal,
  printPdf,
  onBeforeTranslate,
  force = false,
  reformat = false,
  retryIncomplete = false
}) {
  const list = (files || []).filter(Boolean);
  if (!list.length) throw new Error('没有待翻译的文件');

  const startedAt = Date.now();
  const results = [];
  const failures = [];

  const { normalizeFormats } = require('../config');
  const targetFormats = normalizeFormats(config.output?.formats);

  try {
    for (let i = 0; i < list.length; i++) {
      if (signal?.cancelled) throw new CancelledError();

      const pdfPath = list[i];
      const fileName = path.basename(pdfPath);
      const report = makeReporter(onProgress, { index: i, total: list.length, fileName });
      let retryingIncomplete = false;

      if (!force) {
        try {
          report({ stage: 'prepare', percent: 50, message: '正在检查翻译记录…' });
          const hit = await withDeadline(() => registry.lookup(pdfPath, { targetFormats }), {
            timeoutMs: 30000,
            signal,
            label: `读取文件「${fileName}」的翻译记录`
          });
          const matches = hit.translated && registry.translationModeMatches(hit.record, config.translate);
          if (reformat && !matches) throw new Error('没有可用的已有译文，无法免重翻重新排版；请先翻译这篇论文');
          retryingIncomplete = matches && !reformat && retryIncomplete && hit.record?.failedSegments > 0;
          if (matches && !retryingIncomplete) {
            const missingFormats = hit.missingFormats || [];
            const hasBundle = hit.hasBundle;
            if (!hasBundle && (reformat || missingFormats.length)) {
              const err = new Error('译文快照已缺失，现有文档无法完整恢复。请明确选择强行重翻后再导出新格式');
              err.recoveryFailure = true;
              throw err;
            }

            if (reformat) {
              if (!hasBundle) throw new Error('未找到已翻译内容的快照，无法免重翻重新排版');
              const reExportResult = await reExportOne({
                pdfPath,
                hit,
                missingFormats: targetFormats,
                config,
                report,
                signal,
                printPdf,
                reformat: true
              });
              results.push(reExportResult);
              continue;
            }

            const outputsDeleted = Boolean(hit.outputsDeleted);
            if ((missingFormats.length > 0 || outputsDeleted) && hasBundle) {
              const exportFormats = missingFormats.length > 0 ? missingFormats : targetFormats;
              const fmtLabels = exportFormats
                .map((f) => (f === 'docx' ? 'Word' : f === 'md' ? 'Markdown' : f.toUpperCase()))
                .join('、');
              const msg = outputsDeleted
                ? `检测到译文文档已被删除，正在使用哈希快照重新生成【${fmtLabels}】（0 Token 消耗）…`
                : `使用已有译文补出【${fmtLabels}】（免重翻）…`;
              report({
                stage: 'export',
                percent: 30,
                message: msg
              });

              try {
                const reExportResult = await reExportOne({
                  pdfPath,
                  hit,
                  missingFormats: exportFormats,
                  config,
                  report,
                  signal,
                  printPdf
                });
                results.push(reExportResult);
                continue;
              } catch (reErr) {
                reErr.recoveryFailure = true;
                throw reErr;
              }
            }

            const skippedBundle = hasBundle && (hit.record?.failedSegments === undefined || hit.record?.parserWarnings === undefined)
              ? await registry.getBundle(hit.key, hit.record) : null;
            onProgress({
              stage: 'skip',
              percent: Math.round(((i + 1) / list.length) * 100),
              index: i,
              total: list.length,
              fileName,
              message: `[${i + 1}/${list.length}] 已翻译过且格式完整，跳过：${fileName}`
            });
            results.push({
              name: fileName,
              skipped: true,
              reason: '已翻译过',
              outDir: hit.record?.outDir || null,
              title: hit.record?.title || null,
              files: hit.record?.files || [],
              stats: { failedSegments: hit.record?.failedSegments ?? skippedBundle?.failedSegments ?? 0,
                parserWarnings: hit.record?.parserWarnings || skippedBundle?.parserWarnings || [] },
              translatedMarkdown: '',
              markdown: ''
            });
            continue;
          }
        } catch (err) {

          if (signal?.cancelled || err?.message?.includes('超时')) throw err;
          if (err?.commitFailure || err?.recoveryFailure || reformat) {
            const message = (err && err.message) || String(err);
            failures.push({ name: fileName, message });
            onProgress({
              stage: 'paper-error',
              percent: Math.round(((i + 1) / list.length) * 100),
              index: i,
              total: list.length,
              fileName,
              message: `[${i + 1}/${list.length}] 导出失败：${fileName} — ${message}`
            });
            if (isCancelled(err)) {
              err.partialResults = results.slice();
              err.partialFailures = failures.slice();
              throw err;
            }
            continue;
          }

        }
      }

      try {
        const one = await runOne({ pdfPath, config, report, signal, printPdf, onBeforeTranslate,
          force: force || retryingIncomplete, reuseCache: retryingIncomplete });
        results.push(one);
      } catch (err) {
        const message = (err && err.message) || String(err);
        failures.push({ name: fileName, message });
        onProgress({
          stage: 'paper-error',
          percent: Math.round(((i + 1) / list.length) * 100),
          index: i,
          total: list.length,
          fileName,
          message: `[${i + 1}/${list.length}] 失败：${fileName} — ${message}`
        });
        if (isCancelled(err)) {

          err.partialResults = results.slice();
          err.partialFailures = failures.slice();
          throw err;
        }
      } finally {
        await flushCache().catch(() => {});
      }
    }
  } finally {

    await flushCache().catch(() => {});
  }

  const done = results.filter((r) => !r.skipped);
  const skippedNonEnglish = results.filter(
    (r) => r.skipped && typeof r.reason === 'string' && r.reason.includes('非英文')
  );

  const segmentFailures = results.reduce((n, r) => n + ((r.stats && r.stats.failedSegments) || 0), 0);
  const parseWarningCount = results.reduce((n, r) => n + (r.stats?.parserWarnings?.length || 0), 0);

  return {
    ok: failures.length === 0,
    total: list.length,
    succeeded: done.length,
    skipped: results.filter((r) => r.skipped).length,
    skippedNonEnglish: skippedNonEnglish.length,
    failed: failures.length,
    failures,
    results,
    segmentFailures,
    parseWarningCount,
    elapsedMs: Date.now() - startedAt
  };
}

module.exports = { run, runOne, makeReporter };
