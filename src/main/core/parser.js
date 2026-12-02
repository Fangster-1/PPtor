'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { unzipAsync, findBySuffix } = require('./zip');
const { CancelledError } = require('./errors');
const { addCancelHandler, sleep } = require('./async');

const MINERU_HOST = 'https://mineru.net';
const POLL_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_RESULT_ZIP_BYTES = 512 * 1024 * 1024;
const MAX_RESULT_UNZIPPED_BYTES = 768 * 1024 * 1024;
const MAX_RESULT_ENTRY_BYTES = 128 * 1024 * 1024;
const RESULT_DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const NETWORK_RETRY_DELAYS_MS = [800, 1800, 3500];

const IMAGE_EXT = /\.(png|jpe?g|webp|bmp|gif)$/i;

function safeArchiveEntryName(value) {
  const raw = String(value || '').replace(/\\/g, '/');
  if (!raw || raw.startsWith('/') || /^[A-Za-z]:\//.test(raw)) return '';
  const normalized = path.posix.normalize(raw).replace(/^\.\//, '');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) return '';
  return normalized;
}

function assetRefs(markdownName, imageName) {
  const refs = new Set([imageName]);
  const relative = path.posix.relative(path.posix.dirname(markdownName), imageName);
  if (relative && relative !== '.') refs.add(relative);
  return [...refs];
}
const MINERU_HINT = {
  A0202: 'Token 无效，请检查是否填错',
  A0211: 'Token 已过期，请到 mineru.net 重新创建',
  '-60002': '文件格式无法识别',
  '-60005': '文件超过 200MB 上限',
  '-60006': '页数超过 600 页上限',
  '-60008': '文件 URL 拉取超时'
};

function elapsedText(startedAt) {
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  return seconds >= 60 ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒` : `${seconds} 秒`;
}

function networkDetail(err) {
  const parts = [];
  let current = err;
  for (let depth = 0; current && depth < 4; depth += 1, current = current.cause) {
    const code = current.code ? `[${current.code}]` : '';
    const message = String(current.message || '').trim();
    if (message) parts.push(`${code}${message}`);
  }
  return [...new Set(parts)].join('；') || '未知网络错误';
}

function isTransientNetworkError(err) {
  if (!err) return false;
  if (err.name === 'AbortError') return true;
  const detail = networkDetail(err);
  return /fetch failed|network|socket|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|ENOTFOUND|超时/i.test(detail);
}

async function retryMinerUPoll(request, onProgress, signal) {
  let attempt = 0;
  for (;;) {
    try {
      return await request();
    } catch (err) {
      if (signal?.cancelled) throw new CancelledError();
      if (!isTransientNetworkError(err) || attempt >= NETWORK_RETRY_DELAYS_MS.length) throw err;
      const delay = NETWORK_RETRY_DELAYS_MS[attempt];
      attempt += 1;
      onProgress({
        stage: 'parse',
        message: `MinerU 网络连接暂时中断，${Math.ceil(delay / 1000)} 秒后重试（${attempt}/${NETWORK_RETRY_DELAYS_MS.length}）…`
      });
      await sleep(delay, signal);
    }
  }
}

async function httpJson(url, options = {}, timeoutMs = 60000, signal) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  const removeCancel = addCancelHandler(signal, () => ctrl.abort());
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    const text = await res.text();

    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`接口返回非 JSON（HTTP ${res.status}）：${text.slice(0, 200)}`);
    }

    if (json.code !== undefined && json.code !== 0) {
      const hint = MINERU_HINT[String(json.code)];
      throw new Error(`MinerU 错误 ${json.code}：${json.msg || '未知错误'}${hint ? `（${hint}）` : ''}`);
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}：${json.msg || json.message || text.slice(0, 200)}`);
    }
    return json;
  } catch (err) {
    if (signal?.cancelled) throw new CancelledError();
    if (timedOut) throw new Error(`网络请求超时（${Math.ceil(timeoutMs / 1000)} 秒）`, { cause: err });
    throw err;
  } finally {
    clearTimeout(timer);
    removeCancel();
  }
}

function attachImageLayout(images, entries) {
  const positions = new Map();
  const nativeRefs = new Set();
  const add = (item, page, native = false) => {
    const name = item.img_path || item.content?.image_source?.path;
    const bbox = item.bbox;
    if (!name || !Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite) || bbox[2] <= bbox[0] || bbox[3] <= bbox[1]) return;
    const pageIndex = item.page_idx ?? page;
    if (!Number.isInteger(pageIndex) || pageIndex < 0) return;
    const layout = { page: pageIndex, bbox };
    const key = String(name).replace(/\\/g, '/');
    const refs = [key, path.posix.basename(key)];
    if (!native && refs.some(ref => nativeRefs.has(ref))) return;
    for (const ref of refs) {
      if (native) nativeRefs.add(ref);
      const old = positions.get(ref);
      if (!positions.has(ref)) positions.set(ref, layout);
      else if (JSON.stringify(old) !== JSON.stringify(layout)) positions.set(ref, null);
    }
  };
  for (const entry of entries.filter(entry => !/_content_list(?:_v2)?\.json$/i.test(entry.name))) {
    try {
      const info = JSON.parse(entry.data.toString('utf8')).pdf_info;
      if (!Array.isArray(info)) continue;
      const visit = (nodes, page) => {
        for (const node of nodes || []) {
          for (const line of node.lines || []) for (const span of line.spans || []) {
            if (span.image_path) add({ img_path: span.image_path, bbox: span.bbox || node.bbox }, page, true);
          }
          visit(node.blocks, page);
        }
      };
      info.forEach((page, index) => {
        const pageIndex = Number.isInteger(page.page_idx) ? page.page_idx : index;
        visit(page.preproc_blocks, pageIndex);
        visit(page.para_blocks, pageIndex);
      });
    } catch {}
  }
  const candidates = entries.filter(entry => /_content_list(?:_v2)?\.json$/i.test(entry.name));
  for (const entry of candidates) {
    try {
      const pages = JSON.parse(entry.data.toString('utf8'));
      if (!Array.isArray(pages)) continue;
      pages.forEach((item, page) => Array.isArray(item) ? item.forEach(block => add(block, page)) : add(item, undefined));
    } catch {                       }
  }
  for (const image of images) {
    const refs = [image.name, ...(image.refs || [])].map(ref => String(ref).replace(/\\/g, '/'));
    const layout = refs.map(ref => positions.has(ref) ? positions.get(ref) : positions.get(path.posix.basename(ref))).find(Boolean);
    if (layout) image.layout = layout;
    else if (refs.some(ref => nativeRefs.has(ref) || nativeRefs.has(path.posix.basename(ref)))) delete image.layout;
  }
  return images;
}

async function parseCloud(pdfPath, workDir, opts, onProgress, signal) {
  const token = (opts.mineruToken || '').trim();
  if (!token) throw new Error(opts.credentialDecryptFailed
    ? 'MinerU Token 无法在本机解密（配置可能来自其他电脑），请右键宠物 →「配置 MinerU 解析」重新填写'
    : '未配置 MinerU Token，请右键宠物 →「配置 MinerU 解析」填写（mineru.net 免费申请）');

  const rawFileName = path.basename(pdfPath);

  const safeUploadName =
    rawFileName.replace(/[^\w\u4e00-\u9fa5.-]/g, '_').slice(0, 80) || 'paper.pdf';

  const startedAt = Date.now();
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  onProgress({ stage: 'parse', message: '申请 MinerU 上传链接…' });
  const created = await httpJson(`${MINERU_HOST}/api/v4/file-urls/batch`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({
      files: [{ name: safeUploadName.endsWith('.pdf') ? safeUploadName : `${safeUploadName}.pdf`, is_ocr: !!opts.isOcr }],
      model_version: opts.modelVersion || 'vlm',
      enable_formula: true,
      enable_table: true,
      language: opts.language || 'ch'
    })
  }, 60000, signal);

  const batchId = created?.data?.batch_id;
  const uploadUrl = created?.data?.file_urls?.[0];
  if (!batchId || !uploadUrl) throw new Error('申请上传链接失败：返回结构异常');

  await uploadFile(uploadUrl, pdfPath, onProgress, signal);
  onProgress({ stage: 'parse', message: 'PDF 已上传，等待 MinerU 解析队列…' });

  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let pollCount = 0;
  for (;;) {
    if (signal?.cancelled) throw new CancelledError();
    if (Date.now() > deadline) throw new Error('MinerU 解析超时（超过 30 分钟）');

    const pollInterval = pollCount < 4 ? 2500 : 4000;
    pollCount++;
    await sleep(pollInterval, signal);

    let res;
    try {
      res = await retryMinerUPoll(
        () => httpJson(`${MINERU_HOST}/api/v4/extract-results/batch/${batchId}`, {
          headers: { Authorization: `Bearer ${token}` }
        }, 60000, signal),
        onProgress,
        signal
      );
    } catch (err) {
      if (isTransientNetworkError(err)) {
        throw new Error(`查询 MinerU 解析进度失败，请检查网络或代理后重试：${networkDetail(err)}`, { cause: err });
      }
      throw err;
    }
    const item = res?.data?.extract_result?.[0];
    const state = item?.state;

    if (state === 'done') {
      if (!item.full_zip_url) throw new Error('解析完成但未返回结果包地址');
      onProgress({ stage: 'parse', message: '下载并解压解析结果…' });
      return await downloadZip(item.full_zip_url, workDir, signal);
    }
    if (state === 'failed') {
      throw new Error(`MinerU 解析失败：${item.err_msg || '未知原因'}`);
    }
    onProgress({
      stage: 'parse',
      message: `MinerU ${state || 'running'}（已用 ${elapsedText(startedAt)}，可取消）`
    });
  }
}

async function uploadFile(uploadUrl, pdfPath, onProgress, signal) {
  const { size } = await fs.promises.stat(pdfPath);
  onProgress({ stage: 'parse', message: `上传 PDF（${(size / 1048576).toFixed(1)} MB）…` });

  const isBufferUpload = size <= 64 * 1024 * 1024;

  for (let attempt = 0;; attempt += 1) {
    const ctrl = new AbortController();
    let fileStream;
    const networkSignal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(120000)]);
    const removeCancel = addCancelHandler(signal, () => { ctrl.abort(); fileStream?.destroy(); });
    try {
      let body;
      if (isBufferUpload) {
        body = await fs.promises.readFile(pdfPath, { signal: networkSignal });
      } else {
        fileStream = fs.createReadStream(pdfPath);
        let uploaded = 0;
        let lastReport = 0;
        body = (async function* () {
          for await (const chunk of fileStream) {
            uploaded += chunk.length;
            const now = Date.now();
            if (now - lastReport >= 400 || uploaded === size) {
              lastReport = now;
              onProgress({ stage: 'parse', message: `上传 PDF ${Math.round(uploaded / size * 100)}%（${(uploaded / 1048576).toFixed(1)} / ${(size / 1048576).toFixed(1)} MB）` });
            }
            yield chunk;
          }
        })();
      }

      const res = await fetch(uploadUrl, {
        method: 'PUT',
        body,
        headers: { 'Content-Length': String(size) },
        duplex: 'half',
        signal: networkSignal
      });
      if (!res.ok) throw new Error(`上传失败：HTTP ${res.status}`);
      return;
    } catch (err) {
      if (signal?.cancelled) throw new CancelledError();
      if (err.name === 'TimeoutError' || networkSignal.reason?.name === 'TimeoutError') throw new Error('上传 PDF 超时（超过 120 秒）');
      if (!isTransientNetworkError(err) || attempt >= NETWORK_RETRY_DELAYS_MS.length) {
        if (isTransientNetworkError(err)) {
          throw new Error(`上传 PDF 失败，请检查网络或代理后重试：${networkDetail(err)}`, { cause: err });
        }
        throw err;
      }
      const delay = NETWORK_RETRY_DELAYS_MS[attempt];
      onProgress({
        stage: 'parse',
        message: `上传连接暂时中断，${Math.ceil(delay / 1000)} 秒后重试（${attempt + 1}/${NETWORK_RETRY_DELAYS_MS.length}）…`
      });
      await sleep(delay, signal);
    } finally {
      fileStream?.destroy();
      removeCancel();
    }
  }
}

async function downloadZip(zipUrl, workDir, signal) {
  const ctrl = new AbortController();
  const removeCancel = addCancelHandler(signal, () => ctrl.abort());
  try {

    const res = await fetch(zipUrl, { signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(RESULT_DOWNLOAD_TIMEOUT_MS)]) });
    if (!res.ok) throw new Error(`下载结果包失败：HTTP ${res.status}`);

    const declared = Number(res.headers.get('content-length') || 0);
    if (declared > MAX_RESULT_ZIP_BYTES) {
      throw new Error(`解析结果包过大（超过 ${MAX_RESULT_ZIP_BYTES / 1048576} MB），已停止下载`);
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of res.body || []) {
      if (signal?.cancelled) throw new CancelledError();
      total += chunk.length;
      if (total > MAX_RESULT_ZIP_BYTES) {
        try {
          await res.body?.cancel();
        } catch {

        }
        throw new Error(`解析结果包过大（超过 ${MAX_RESULT_ZIP_BYTES / 1048576} MB），已停止下载`);
      }
      chunks.push(chunk);
    }
    const entries = await unzipAsync(Buffer.concat(chunks, total), {
      maxTotalBytes: MAX_RESULT_UNZIPPED_BYTES,
      maxEntryBytes: MAX_RESULT_ENTRY_BYTES
    }, signal);

    const mdEntry =
      findBySuffix(entries, 'full.md') ||
      entries
        .filter((e) => e.name.toLowerCase().endsWith('.md'))
        .sort((a, b) => b.size - a.size)[0];

    if (!mdEntry) throw new Error('结果包中未找到 Markdown 文件');

    const markdownName = safeArchiveEntryName(mdEntry.name);
    if (!markdownName) throw new Error('结果包中的 Markdown 路径不安全');
    const images = entries
      .filter((e) => IMAGE_EXT.test(e.name))
      .map((e) => ({ entry: e, name: safeArchiveEntryName(e.name) }))
      .filter((item) => item.name)
      .map(({ entry, name }) => ({ name, refs: assetRefs(markdownName, name), data: entry.data }));
    attachImageLayout(images, entries);

    return {
      markdown: mdEntry.data.toString('utf8'),
      images,
      layoutEntries: entries.filter(entry => /\.json$/i.test(entry.name)),
      meta: { source: 'cloud', entries: entries.length }
    };
  } catch (err) {
    if (signal?.cancelled) throw new CancelledError();
    if (err.name === 'TimeoutError') throw new Error('下载解析结果超时（超过 5 分钟）');
    throw err;
  } finally {
    removeCancel();
  }
}

async function validatePdfInput(pdfPath) {
  let handle;
  try {
    const stat = await fs.promises.stat(pdfPath);
    if (!stat.isFile()) throw new Error('不是普通文件');
    if (stat.size < 5) throw new Error('文件过小');
    handle = await fs.promises.open(pdfPath, 'r');
    const header = Buffer.alloc(5);
    await handle.read(header, 0, header.length, 0);
    if (header.toString('ascii') !== '%PDF-') throw new Error('文件头不是 PDF');
  } catch (err) {
    throw new Error(`无法读取有效 PDF：${err.message || err}`);
  } finally {
    await handle?.close().catch(() => {});
  }
}

function meaningfulTextCharacterCount(value) {
  const text = String(value || '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1 ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<img\b[^>]*\balt\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi, '$1$2 ')
    .replace(/<[^>]*>/g, ' ');
  return (text.match(/[\p{L}\p{N}]/gu) || []).length;
}

function summarizeLayoutCoverage(entries) {
  let selectedPages = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const data = Buffer.isBuffer(entry?.data) ? entry.data
      : entry?.data instanceof Uint8Array ? Buffer.from(entry.data)
        : typeof entry?.data === 'string' ? Buffer.from(entry.data, 'utf8') : null;
    if (!data?.length) continue;
    try {
      const parsed = JSON.parse(data.toString('utf8'));
      if (Array.isArray(parsed?.pdf_info) && parsed.pdf_info.length > selectedPages.length) selectedPages = parsed.pdf_info;
    } catch {                                        }
  }

  const pages = selectedPages.map((pageObject, arrayIndex) => {
    const values = { body: new Set(), table: new Set(), caption: new Set() };
    let visual = false;
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      const type = String(node.type || '').toLowerCase();
      if (['image', 'chart', 'figure', 'table', 'table_body'].includes(type)) visual = true;
      let role = null;
      if (/(?:image|chart|figure|table)_caption|chart_footnote/.test(type)) role = 'caption';
      else if (/table/.test(type)) role = 'table';
      else if (!type || /^(?:text|title|paragraph|list|list_item|abstract|body|section|reference)$/.test(type)) role = 'body';
      for (const line of Array.isArray(node.lines) ? node.lines : []) {
        for (const span of Array.isArray(line?.spans) ? line.spans : []) {
          if (typeof span?.content === 'string' && span.content.trim() && role) values[role].add(span.content.trim());
        }
      }
      for (const block of Array.isArray(node.blocks) ? node.blocks : []) visit(block);
    };
    for (const source of ['preproc_blocks', 'para_blocks']) {
      for (const block of Array.isArray(pageObject?.[source]) ? pageObject[source] : []) visit(block);
    }
    const count = set => meaningfulTextCharacterCount([...set].join(' '));
    return {
      pageIndex: Number.isInteger(pageObject?.page_idx) ? pageObject.page_idx : arrayIndex,
      bodyCharacters: count(values.body),
      tableCharacters: count(values.table),
      captionCharacters: count(values.caption),
      visual
    };
  });
  return {
    pageCount: pages.length,
    bodyCharacters: pages.reduce((sum, page) => sum + page.bodyCharacters, 0),
    tableCharacters: pages.reduce((sum, page) => sum + page.tableCharacters, 0),
    captionCharacters: pages.reduce((sum, page) => sum + page.captionCharacters, 0),
    textPages: pages.filter(page => page.bodyCharacters + page.tableCharacters >= 80).length,
    visualPages: pages.filter(page => page.visual).length
  };
}

function assessParseCoverage(markdown, pdfInfo, layoutCoverage = {}) {
  const extractedCharacters = meaningfulTextCharacterCount(markdown);
  const pages = Array.isArray(pdfInfo?.pages) ? pdfInfo.pages : [];
  const pageCount = Number.isInteger(pdfInfo?.pageCount) ? pdfInfo.pageCount
    : Number.isInteger(layoutCoverage?.pageCount) ? layoutCoverage.pageCount
      : pages.length;
  const nativeCharacters = Number.isFinite(pdfInfo?.nativeCharacters)
    ? pdfInfo.nativeCharacters
    : meaningfulTextCharacterCount(pages.map(page => page?.nativeText || '').join('\n'));
  const nativeTextPages = Number.isInteger(pdfInfo?.nativeTextPages)
    ? pdfInfo.nativeTextPages
    : pages.filter(page => meaningfulTextCharacterCount(page?.nativeText || '') >= 80).length;
  const layoutBodyCharacters = Number.isFinite(layoutCoverage?.bodyCharacters)
    ? layoutCoverage.bodyCharacters : Number(pdfInfo?.layoutBodyCharacters || 0);
  const layoutTableCharacters = Number.isFinite(layoutCoverage?.tableCharacters)
    ? layoutCoverage.tableCharacters : Number(pdfInfo?.layoutTableCharacters || 0);
  const layoutCaptionCharacters = Number.isFinite(layoutCoverage?.captionCharacters)
    ? layoutCoverage.captionCharacters : Number(pdfInfo?.layoutCaptionCharacters || 0);
  const layoutTextPages = Number.isInteger(layoutCoverage?.textPages)
    ? layoutCoverage.textPages : Number(pdfInfo?.layoutTextPages || 0);
  const visualPages = Number.isInteger(layoutCoverage?.visualPages)
    ? layoutCoverage.visualPages : Number(pdfInfo?.visualPages || 0);
  const parsedImageCount = Number.isInteger(layoutCoverage?.parsedImageCount)
    ? layoutCoverage.parsedImageCount : Number(pdfInfo?.parsedImageCount || 0);
  const requiredTextPages = pageCount <= 3 ? 1 : Math.max(3, Math.ceil(pageCount * 0.15));
  const layoutReferenceCharacters = layoutBodyCharacters + layoutTableCharacters;
  const layoutReferenceReliable = pageCount > 0
    && layoutReferenceCharacters >= Math.max(600, pageCount * 80)
    && layoutTextPages >= Math.min(pageCount, requiredTextPages);
  const nativeReferenceReliable = pageCount > 0
    && nativeCharacters >= Math.max(600, pageCount * 80)
    && nativeTextPages >= Math.min(pageCount, requiredTextPages);

  let referenceSource = null;
  let referenceCharacters = 0;
  let populatedTextPages = 0;
  if (layoutReferenceReliable) {
    referenceSource = 'layout-body-and-table-text';
    referenceCharacters = layoutReferenceCharacters;
    populatedTextPages = layoutTextPages;
  } else if (nativeReferenceReliable) {
    referenceSource = 'pdf-native-text';
    referenceCharacters = nativeCharacters;
    populatedTextPages = nativeTextPages;
  }

  const evidence = {
    pageCount,
    nativeCharacters,
    nativeTextPages,
    layoutBodyCharacters,
    layoutTableCharacters,
    layoutCaptionCharacters,
    layoutTextPages,
    visualPages,
    parsedImageCount,
    referenceSource,
    referenceCharacters,
    populatedTextPages
  };

  if (!referenceSource) {
    return {
      status: 'unknown',
      extractedCharacters,
      nativeCharacters,
      pageCount,
      referenceCharacters: 0,
      ratio: null,
      evidence,
      warning: 'PDF 原生文本或版面角色文本不足以核验正文覆盖；可能是扫描件、图像页或解析文本层缺失，已保留解析结果，请对照原文检查'
    };
  }

  const visualRatio = pageCount ? Math.max(visualPages / pageCount, parsedImageCount / pageCount) : 0;
  const hardBlockRatio = referenceSource === 'layout-body-and-table-text' ? 0.025
    : visualRatio >= 0.4 ? 0.01
      : pageCount >= 10 ? 0.025 : 0.04;
  const ratio = referenceCharacters ? extractedCharacters / referenceCharacters : null;
  if (ratio < hardBlockRatio) {
    return {
      status: 'incomplete',
      extractedCharacters,
      nativeCharacters,
      referenceCharacters,
      ratio,
      hardBlockRatio,
      pageCount,
      evidence,
      warning: `PDF 有 ${pageCount} 页，${referenceSource}约 ${referenceCharacters} 个正文/表格字符分布在 ${populatedTextPages} 页，解析结果仅有 ${extractedCharacters} 个字符（${(ratio * 100).toFixed(1)}%）`
    };
  }
  if (ratio < 0.30) {
    return {
      status: 'low-coverage',
      extractedCharacters,
      nativeCharacters,
      referenceCharacters,
      ratio,
      hardBlockRatio,
      pageCount,
      evidence,
      warning: `解析文本约覆盖可读正文基准的 ${(ratio * 100).toFixed(1)}%，未达到明确截断阻断阈值；复杂公式/图表或抽取差异可能影响比例，已保留结果，请对照原文检查`
    };
  }
  return { status: 'ok', extractedCharacters, nativeCharacters, referenceCharacters, ratio, hardBlockRatio, pageCount, evidence };
}

async function inspectPdfMetadata(pdfPath, signal, rendererOverride = null) {
  let renderer = rendererOverride;
  const ownsRenderer = !renderer;
  try {
    renderer ||= require('./pdf-region').createPdfRegionRenderer(pdfPath, { signal });
    return await renderer.inspect();
  } catch (rendererError) {
    if (signal?.cancelled) throw rendererError;

    const bytes = await fs.promises.readFile(pdfPath);
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    let loadingTask;
    let document;
    try {
      loadingTask = getDocument({
        data: new Uint8Array(bytes),
        isEvalSupported: false,
        useSystemFonts: true,
        disableAutoFetch: true,
        disableStream: true,
        disableRange: true,
        verbosity: 0
      });
      document = await loadingTask.promise;
      const pages = [];
      for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
        if (signal?.cancelled) throw new CancelledError();
        const page = await document.getPage(pageNumber);
        try {
          const text = await page.getTextContent({ includeMarkedContent: false });
          pages.push({
            pageIndex: pageNumber - 1,
            nativeText: (text.items || []).filter(item => typeof item.str === 'string').map(item => item.str).join(' ')
          });
        } finally {
          try { page.cleanup(); } catch {                                                      }
        }
      }
      return { pageCount: document.numPages, pages, source: 'pdfjs-node' };
    } finally {
      if (document) await document.destroy();
      else if (loadingTask) await loadingTask.destroy();
    }
  } finally {
    if (ownsRenderer) await renderer?.dispose();
  }
}

async function parse({ pdfPath, workDir, parserConfig, onProgress, signal }) {
  if (signal?.cancelled) throw new CancelledError();
  await validatePdfInput(pdfPath);
  await fs.promises.mkdir(workDir, { recursive: true });

  const mode = 'cloud';
  const started = Date.now();

  let result = await parseCloud(pdfPath, workDir, parserConfig, onProgress, signal);

  let pdfRenderer = null;
  try {
  onProgress({ stage: 'parse', message: '对照 PDF 原生文本与版面角色，检查解析正文覆盖…' });
  const layoutCoverage = summarizeLayoutCoverage(result.layoutEntries || []);
  let coverage;
  try {
    pdfRenderer = require('./pdf-region').createPdfRegionRenderer(pdfPath, { signal });
    const pdfInfo = await inspectPdfMetadata(pdfPath, signal, pdfRenderer);
    coverage = assessParseCoverage(result.markdown, pdfInfo, {
      ...layoutCoverage,
      parsedImageCount: Array.isArray(result.images) ? result.images.length : 0
    });
  } catch (error) {
    if (signal?.cancelled) throw new CancelledError();
    coverage = assessParseCoverage(result.markdown, {
      pageCount: layoutCoverage.pageCount,
      nativeCharacters: 0,
      nativeTextPages: 0
    }, {
      ...layoutCoverage,
      parsedImageCount: Array.isArray(result.images) ? result.images.length : 0
    });
    if (coverage.status === 'unknown') {
      coverage.warning = '暂时无法读取 PDF 原生文本层；覆盖比例未知，已保留解析结果，请对照原文检查';
    }
  }
  const malformedText = hasBrokenFrontMatter(result.markdown) || hasBrokenBodyText(result.markdown);
  if (mode === 'cloud' && !parserConfig.isOcr && (malformedText || coverage?.status === 'incomplete')) {
    onProgress({ stage: 'parse', message: coverage?.status === 'incomplete'
      ? '解析文本明显少于 PDF 原生文本，正在使用 OCR 重新解析…'
      : '检测到 PDF 文本层结构异常，自动使用 OCR 重新解析…' });
    const candidate = await parseCloud(pdfPath, workDir, { ...parserConfig, isOcr: true }, onProgress, signal);
    const verifiedCandidateCoverage = assessParseCoverage(
      candidate.markdown,
      coverage.evidence,
      summarizeLayoutCoverage(candidate.layoutEntries || [])
    );
    if (hasBrokenFrontMatter(candidate.markdown) || hasBrokenBodyText(candidate.markdown) || !candidate.markdown?.trim()
      || candidate.markdown.length < result.markdown.length * 0.5 || verifiedCandidateCoverage?.status === 'incomplete') {
      throw new Error('OCR 重试后解析结构仍异常，已停止生成可能缺失内容的译文');
    }
    result = candidate;
    result.meta ||= {};
    result.meta.ocrFallbackApplied = true;
    coverage = verifiedCandidateCoverage;
  } else if (coverage?.status === 'incomplete') {
    throw new Error('解析结果明显缺少 PDF 正文，已停止生成可能不完整的译文');
  }
  if (['unknown', 'low-coverage'].includes(coverage?.status) && coverage.warning) {
    result.meta ||= {};
    result.meta.qualityWarnings = [...(result.meta.qualityWarnings || []), coverage.warning];
    onProgress({ stage: 'parse', message: coverage.warning });
  }
  result.meta ||= {};
  result.meta.parseCoverage = {
    status: coverage.status,
    pageCount: coverage.evidence.pageCount,
    extractedCharacters: coverage.extractedCharacters,
    referenceCharacters: coverage.referenceCharacters,
    ratio: coverage.ratio,
    referenceSource: coverage.evidence.referenceSource,
    nativeCharacters: coverage.evidence.nativeCharacters,
    layoutBodyCharacters: coverage.evidence.layoutBodyCharacters,
    layoutTableCharacters: coverage.evidence.layoutTableCharacters,
    visualPages: coverage.evidence.visualPages,
    parsedImageCount: coverage.evidence.parsedImageCount
  };
  if (mode === 'cloud' && !parserConfig.isOcr && !result.meta.ocrFallbackApplied && hasSuspiciousMathScripts(result.markdown)) {
    onProgress({ stage: 'parse', message: '检测到疑似公式解析噪声，使用 OCR 复核…' });
    const candidate = await parseCloud(pdfPath, workDir, { ...parserConfig, isOcr: true }, onProgress, signal);
    if (!hasBrokenFrontMatter(candidate.markdown) && !hasBrokenBodyText(candidate.markdown) && !hasSuspiciousMathScripts(candidate.markdown) && candidate.markdown?.length >= result.markdown.length * 0.5
      && countUnrenderedMath(candidate.markdown) <= countUnrenderedMath(result.markdown)) {
      result = candidate;
      result.meta ||= {};
      result.meta.ocrFallbackApplied = true;
      result.meta.mathOcrFallbackApplied = true;
    } else {
      result.meta ||= {};
      const warning = '公式包含疑似解析噪声，OCR 未能确认改善，请对照原文检查';
      result.meta.qualityWarnings = [...(result.meta.qualityWarnings || []), warning];
      onProgress({ stage: 'parse', message: warning });
    }
  }

  if (!result.markdown || !result.markdown.trim()) {
    throw new Error('解析结果为空，可能是扫描件需要开启 OCR，或 PDF 内容异常');
  }
  await recoverFigures(result, result.layoutEntries || [], signal, onProgress, pdfPath, pdfRenderer);
  delete result.layoutEntries;

  if (result.images.length) {
    const imgDir = path.join(workDir, 'parsed', 'images');
    await fs.promises.mkdir(imgDir, { recursive: true });
    for (const img of result.images) {
      const name = safeArchiveEntryName(img.name);
      if (!name) continue;
      const destination = path.join(imgDir, ...name.split('/'));
      await fs.promises.mkdir(path.dirname(destination), { recursive: true });
      await fs.promises.writeFile(destination, img.data);
    }
  }

  result.meta.elapsedMs = Date.now() - started;
  result.meta.imageCount = result.images.length;
  return result;
  } finally {
    await pdfRenderer?.dispose();
  }
}

async function recoverFigures(result, entries, signal, onProgress = () => {}, pdfPath, pdfRendererOverride = null) {
  result.markdown = require('./markdown').normalizeTableCaptionOrder(result.markdown);
  result.meta ||= {};
  result.meta.qualityWarnings = (result.meta.qualityWarnings || []).filter(warning => !/^有 \d+ 处公式无法确认排版/.test(warning));
  const mathWarnings = countUnrenderedMath(result.markdown);
  if (mathWarnings) result.meta.qualityWarnings.push(`有 ${mathWarnings} 处公式无法确认排版，已保留公式原文，请对照原文检查`);
  if (result.meta?.figureLayoutVersion === 2) return result;
  const ownsPdfRenderer = !pdfRendererOverride && !!pdfPath;
  const pdfRenderer = pdfRendererOverride || (pdfPath ? require('./pdf-region').createPdfRegionRenderer(pdfPath, { signal }) : null);
  let recovered;
  try {
    recovered = await require('./figure-layout').recoverFigureLayout(result, entries, {
      renderSvg: (...args) => require('./docx').renderSvgImage(...args),
      renderPdfRegion: pdfRenderer ? request => pdfRenderer.render(request) : undefined,
      signal
    });
  } finally { if (ownsPdfRenderer) await pdfRenderer?.dispose(); }
  if (signal?.cancelled) throw new CancelledError();
  result.markdown = recovered.markdown;
  result.images = recovered.images;
  result.meta = { ...result.meta, figureLayoutVersion: 2, figureRepairs: recovered.repairedGroups, figureWarnings: recovered.warnings };
  result.meta.qualityWarnings = (result.meta.qualityWarnings || []).filter(warning => !/^有 \d+ 处组图布局无法自动确认/.test(warning));
  const unresolved = recovered.warnings.filter(warning => !/Parsed Markdown or image assets are unavailable/i.test(warning));
  if (unresolved.length) result.meta.qualityWarnings = [...result.meta.qualityWarnings,
    `有 ${unresolved.length} 处组图布局无法自动确认，已保留原图，请对照原文检查`];
  if (recovered.repairedGroups.length) onProgress({ stage: 'parse', message: `已恢复 ${recovered.repairedGroups.length} 处组合图结构` });
  return result;
}

function countUnrenderedMath(markdown) {
  const text = String(markdown || '').replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '');
  const formulas = text.match(/(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$|(?<!\\)(?<!\$)\$(?!\$)[^$\n]+(?<!\\)\$(?!\$)/g) || [];
  const { renderMath } = require('./markdown');
  return formulas.filter(formula => {
    const display = formula.startsWith('$$');
    const tex = formula.slice(display ? 2 : 1, display ? -2 : -1);
    if (!tex.trim()) return false;
    const rendered = renderMath(tex, display);
    return /class="(?:math-source|katex-error)/.test(rendered);
  }).length;
}

function hasBrokenFrontMatter(markdown) {
  for (const block of String(markdown || '').split(/\n\s*\n/).slice(0, 20)) {
    const heading = block.replace(/^#+\s*/, '').replace(/\s/g, '').toLowerCase();
    if (/^(?:\d+\.)?(?:abstract|summary|introduction|background|摘要|引言)$/.test(heading)) break;
    const scripts = [...block.matchAll(/<(sup|sub)\b[^>]*>([\s\S]*?)<\/\1>/gi)];
    if (scripts.filter(match => /[A-Za-z]{3,}/.test(match[2].replace(/<[^>]*>/g, ''))).length >= 8) return true;
  }
  return false;
}

function hasSuspiciousMathScripts(markdown) {
  const text = String(markdown || '').replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, '');
  return /\^\s*\{\s*\d+\s*\^\s*\{\s*\\circ\s*\}\s*\}/.test(text)
    || [...text.matchAll(/(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$|(?<!\\)\$[^$\n]+(?<!\\)\$/g)]
      .some(match => /(?:\\(?:qquad|quad)\s*){24}|(?:\\\s+u\s*){24}|\\(mathrm|text|mathbf|mathit)\s*\{\s*([-–—−+.,])\s*\}(?:\s*\\\1\s*\{\s*\2\s*\}){23,}/.test(match[0]));
}

function hasBrokenBodyText(markdown) {
  const text = String(markdown || '').replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, '')
    .replace(/(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$|(?<!\\)\$[^$\n]+(?<!\\)\$/g, '');
  return /(?:\b[a-z]\b[ \t]+){11}\b[a-z]\b/.test(text);
}

async function checkParserConnectivity(parserConfig) {
  const cfg = parserConfig || {};
  const token = (cfg.mineruToken || '').trim();
  if (!token) {
    return { ok: false, reason: 'unconfigured' };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3500);
  try {

    const res = await fetch(`${MINERU_HOST}/api/v4/extract-results/batch/00000000-0000-4000-8000-000000000000`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: ctrl.signal
    });
    clearTimeout(timer);

    if (res.ok) {
      return { ok: true };
    }
    const reason = res.status === 401 ? 'HTTP 401 Token 失效' : `HTTP ${res.status}`;
    return { ok: false, reason };
  } catch (err) {
    clearTimeout(timer);
    if (err.name === 'AbortError') return { ok: false, reason: '连接超时' };
    return { ok: false, reason: err.message || '网络连接失败' };
  }
}

module.exports = { parse, attachImageLayout, recoverFigures, countUnrenderedMath, checkParserConnectivity, safeArchiveEntryName, hasBrokenFrontMatter, hasBrokenBodyText, hasSuspiciousMathScripts, meaningfulTextCharacterCount, assessParseCoverage, inspectPdfMetadata };
