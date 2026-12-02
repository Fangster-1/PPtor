'use strict';
const { CancelledError } = require('../core/errors');

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { BrowserWindow } = require('electron');

const TIMEOUTS = Object.freeze({
  loadMs: 30000,
  mathMs: 5000,
  imagesMs: 12000,
  printMs: 60000
});

const PRINT_LAYOUT_CHECK_SCRIPT = `
(async () => {
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  const math = typeof window.__pptorPrepareMathLayoutForPrint === 'function'
    ? window.__pptorPrepareMathLayoutForPrint()
    : { examined: 0, adjusted: [], widePages: [], unresolved: [] };
  const tableLayout = typeof window.__pptorPrepareTableBlocksForPrint === 'function'
    ? window.__pptorPrepareTableBlocksForPrint()
    : { examined: 0, kept: 0, released: 0 };
  const epsilon = 2;
  const pageHeight = (node) => (node.closest('.wide-table-page, .wide-math-page') ? 174 : 261) * 96 / 25.4;
  const report = { checkedTextRuns: 0, checkedElements: 0, splittableRows: 0, images: 0, tables: 0, math, tableLayout, unresolved: [] };
  const contextFor = (node) => node.closest('.wide-table-page, .wide-math-page') || document.querySelector('.paper') || document.body;
  const visible = (node) => {
    const style = getComputedStyle(node);
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) !== 0;
  };
  const addOverflow = (node, rect, label) => {
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const context = contextFor(node);
    const bounds = context.getBoundingClientRect();
    const isNamedWidePage = context.matches('.wide-table-page, .wide-math-page');
    const pageContentWidth = (isNamedWidePage ? 265 : 178) * 96 / 25.4;
    const allowedLeft = bounds.left;
    const allowedRight = allowedLeft + Math.max(bounds.width, pageContentWidth);
    report.checkedElements++;
    if (rect.left < allowedLeft - epsilon || rect.right > allowedRight + epsilon) {
      report.unresolved.push({ kind: label, left: Math.round(rect.left), right: Math.round(rect.right), allowedLeft: Math.round(allowedLeft), allowedRight: Math.round(allowedRight) });
    }
  };
  for (const node of document.body.querySelectorAll('*')) {
    if (!visible(node) || node.closest('.katex-mathml')) continue;
    const style = getComputedStyle(node);
    const display = style.display;
    if (!['block', 'flow-root', 'flex', 'grid', 'inline-block', 'table', 'table-cell', 'table-caption'].includes(display)) continue;
    addOverflow(node, node.getBoundingClientRect(), node.tagName.toLowerCase());
    const clipsX = ['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowX) && node.scrollWidth > node.clientWidth + epsilon;
    const clipsY = ['hidden', 'clip', 'auto', 'scroll'].includes(style.overflowY) && node.scrollHeight > node.clientHeight + epsilon;
    if (clipsX || clipsY) {
      report.unresolved.push({ kind: 'clipped element', tag: node.tagName.toLowerCase(), clipsX, clipsY });
    }
  }
  for (const image of document.querySelectorAll('img')) {
    if (!visible(image) || !image.naturalWidth || !image.naturalHeight) continue;
    report.images++;
    const maxImageHeight = image.closest('.wide-table-page, .wide-math-page') ? '145mm' : '230mm';
    if (image.getBoundingClientRect().height > pageHeight(image) && !image.closest('figure')) {
      image.style.maxHeight = maxImageHeight;
      image.style.objectFit = 'contain';
    }
    addOverflow(image, image.getBoundingClientRect(), 'image');
  }
  for (const table of document.querySelectorAll('table')) {
    if (!visible(table)) continue;
    report.tables++;
    addOverflow(table, table.getBoundingClientRect(), 'table');
    for (const row of table.querySelectorAll('tr')) {
      if (row.getBoundingClientRect().height > pageHeight(row)) {
        row.classList.add('pptor-splittable-row');
        report.splittableRows++;
      }
    }
  }
  for (const node of document.querySelectorAll('.katex-html > .katex-base, .katex-html > .katex-tag, .math-source, .img-broken, th, td, pre, blockquote')) {
    if (!visible(node) || node.closest('.katex-mathml')) continue;
    addOverflow(node, node.getBoundingClientRect(), node.classList.contains('base') ? 'formula base' : node.tagName.toLowerCase());
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode;
    if (!text.nodeValue.trim() || text.parentElement.closest('script, style, .katex-mathml')) continue;
    if (!visible(text.parentElement)) continue;
    const range = document.createRange();
    range.selectNodeContents(text);
    for (const rect of range.getClientRects()) {
      if (rect.width <= 0 || rect.height <= 0) continue;
      report.checkedTextRuns++;
      addOverflow(text.parentElement, rect, 'text');
    }
  }
  report.unresolved.push(...(math.unresolved || []));
  document.documentElement.dataset.pptorPrintLayout = report.unresolved.length ? 'unresolved' : 'ok';
  window.__pptorPrintLayoutReport = report;
  return report;
})()
`;

let activeWindow = null;

function isCancelled(signal) {
  return !!(signal && signal.cancelled);
}

function cancelError() {
  return new CancelledError();
}

function timeoutError(label, ms) {
  return new Error(`${label}超时（${Math.round(ms / 1000)} 秒）`);
}

function destroyWindow(win) {
  try {
    if (win && !win.isDestroyed()) win.destroy();
  } catch {

  }
  if (activeWindow === win) activeWindow = null;
}

function runStage(operation, { signal, timeoutMs, label, onAbort }) {
  if (isCancelled(signal)) return Promise.reject(cancelError());

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    let cancelPoll;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(cancelPoll);
      fn(value);
    };
    const abort = (error) => {
      try {
        if (typeof onAbort === 'function') onAbort();
      } catch {

      }
      finish(reject, error);
    };
    timer = setTimeout(() => abort(timeoutError(label, timeoutMs)), timeoutMs);
    cancelPoll = setInterval(() => {
      if (isCancelled(signal)) abort(cancelError());
    }, 100);

    Promise.resolve()
      .then(operation)
      .then((value) => finish(resolve, value), (error) => finish(reject, error));
  });
}

function tmpName(prefix, ext) {
  return path.join(
    os.tmpdir(),
    `${prefix}-${process.pid}-${Date.now()}-${crypto.randomBytes(5).toString('hex')}${ext}`
  );
}

async function renameWithRetry(tmp, target, attempts = 5) {

  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      await fs.promises.rename(tmp, target);
      return;
    } catch (err) {
      lastErr = err;
      if (err?.code !== 'EPERM' && err?.code !== 'EACCES' && err?.code !== 'EBUSY') throw err;
      await new Promise((resolve) => setTimeout(resolve, 120 * (i + 1)));
    }
  }
  throw lastErr;
}

async function writePdfAtomically(pdfPath, buffer) {
  await fs.promises.mkdir(path.dirname(pdfPath), { recursive: true });
  const tmp = `${pdfPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.promises.writeFile(tmp, buffer);

    await renameWithRetry(tmp, pdfPath);
  } catch (err) {
    try {
      await fs.promises.unlink(tmp);
    } catch {

    }
    throw err;
  }
}

function createPrintWindow() {
  const win = new BrowserWindow({
    show: false,
    width: 673,
    height: 1000,
    useContentSize: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      offscreen: true,
      webSecurity: true
    }
  });
  activeWindow = win;
  return win;
}

async function waitForImages(win, signal, timeoutMs) {
  return runStage(
    () =>
      win.webContents.executeJavaScript(
        `(() => {
          for (const img of document.images) img.loading = 'eager';
          const images = Array.from(document.images);
          return Promise.all(images.map((img) => {
          if (img.complete) {
            if (!img.naturalWidth || !img.naturalHeight) throw new Error('图片加载失败');
            return true;
          }
          return new Promise((resolve, reject) => {
            const done = () => {
              img.onload = null;
              img.onerror = null;
              if (!img.naturalWidth || !img.naturalHeight) {
                reject(new Error('图片加载失败'));
                return;
              }
              resolve(true);
            };
            img.onload = done;
            img.onerror = () => {
              img.onload = null;
              img.onerror = null;
              reject(new Error('图片加载失败'));
            };
          });
        }));
        })()`,
        false
      ),
    {
      signal,
      timeoutMs,
      label: '图片加载',
      onAbort: () => destroyWindow(win)
    }
  );
}

async function waitForMath(win, signal, timeoutMs) {

  return runStage(
    () =>
      win.webContents.executeJavaScript(
        `(() => {
          if (window.__pptorMathReady) return true;
          if (!window.__pptorMathPromise) {
            window.__pptorMathPromise = Promise.all([
              document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve(true),
              document.readyState === 'complete'
                ? Promise.resolve(true)
                : new Promise((resolve) => window.addEventListener('load', () => resolve(true), { once: true }))
            ]).then(() => { window.__pptorMathReady = true; return true; });
          }
          return window.__pptorMathPromise;
        })()`,
        false
      ),
    {
      signal,
      timeoutMs,
      label: '公式排版',
      onAbort: () => destroyWindow(win)
    }
  );
}

async function fitFiguresForPrint(win, signal, timeoutMs) {
  const devtools = win.webContents.debugger;
  let attached = false;
  try {
    if (!devtools.isAttached()) {
      devtools.attach('1.3');
      attached = true;
    }
    return await runStage(
      async () => {
        await devtools.sendCommand('Emulation.setEmulatedMedia', { media: 'print' });
        return win.webContents.executeJavaScript(
          '(() => {' +
            'const pageHeight = 261 * 96 / 25.4;' +
            'for (const figure of document.querySelectorAll(\"figure.figure\")) {' +
              'const group = figure.querySelector(\".img-container\");' +
              'if (!group) continue;' +
              'const images = [...group.querySelectorAll(\"img\")];' +
              'if (!images.length) continue;' +
              'let maxHeight = Math.min(pageHeight, ...images.map(image => parseFloat(getComputedStyle(image).maxHeight) || pageHeight));' +
              'for (let attempt = 0; attempt < 8; attempt++) {' +
                'for (const image of images) {' +
                  'image.style.maxHeight = String(maxHeight) + \"px\";' +
                  'image.style.objectFit = \"contain\";' +
                '}' +
                'const figureHeight = figure.getBoundingClientRect().height;' +
                'if (figureHeight <= pageHeight + 1) break;' +
                'const nextHeight = maxHeight * pageHeight / figureHeight * 0.95;' +
                'if (nextHeight >= maxHeight - 1) break;' +
                'maxHeight = Math.max(40, nextHeight);' +
              '}' +
            '}' +
            'return true;' +
          '})()',
          false
        );
      },
      {
        signal,
        timeoutMs,
        label: 'PDF 图注排版',
        onAbort: () => destroyWindow(win)
      }
    );
  } finally {
    if (attached) {
      try {
        devtools.detach();
      } catch {

      }
    }
  }
}

async function fitMathTagsForPrint(win, signal, timeoutMs) {
  const devtools = win.webContents.debugger;
  let attached = false;
  try {
    if (!devtools.isAttached()) {
      devtools.attach('1.3');
      attached = true;
    }
    const report = await runStage(
      async () => {
        await devtools.sendCommand('Emulation.setEmulatedMedia', { media: 'print' });
        return win.webContents.executeJavaScript(
          `(() => {
            const tagCount = document.querySelectorAll('.math-block-tagged .katex-html > .katex-tag').length;
            if (!tagCount) return { examined: 0, adjusted: [], unresolved: [] };
            if (typeof window.__pptorFitMathTagsForPrint !== 'function') {
              return { examined: tagCount, adjusted: [], unresolved: [{ reason: '公式编号几何检查脚本不可用' }] };
            }
            return window.__pptorFitMathTagsForPrint();
          })()`,
          false
        );
      },
      {
        signal,
        timeoutMs,
        label: '公式编号排版',
        onAbort: () => destroyWindow(win)
      }
    );
    if (report.unresolved.length) {
      throw new Error(`有 ${report.unresolved.length} 个带编号公式在有限缩放后仍与编号或页面边缘冲突`);
    }
    return report;
  } finally {
    if (attached) {
      try {
        devtools.detach();
      } catch {

      }
    }
  }
}

async function validatePrintLayout(win, signal, timeoutMs) {
  const devtools = win.webContents.debugger;
  let attached = false;
  try {
    if (!devtools.isAttached()) {
      devtools.attach('1.3');
      attached = true;
    }
    const report = await runStage(
      async () => {
        await devtools.sendCommand('Emulation.setEmulatedMedia', { media: 'print' });
        return win.webContents.executeJavaScript(PRINT_LAYOUT_CHECK_SCRIPT, false);
      },
      {
        signal,
        timeoutMs,
        label: 'PDF 页面边界检查',
        onAbort: () => destroyWindow(win)
      }
    );
    if (report.unresolved.length) {
      const first = report.unresolved.slice(0, 4).map(item =>
        `${item.kind || 'math'} ${item.left ?? ''}..${item.right ?? ''} / ${item.allowedLeft ?? ''}..${item.allowedRight ?? ''}`
      ).join('；');
      throw new Error(`PDF 排版检测发现 ${report.unresolved.length} 处可见内容超出页面范围${first ? `：${first}` : ''}`);
    }
    return report;
  } finally {
    if (attached) {
      try {
        devtools.detach();
      } catch {

      }
    }
  }
}

async function printHtmlToPdf({ html, pdfPath, needsMath = false, signal, timeouts = {} }) {
  const limits = { ...TIMEOUTS, ...timeouts };
  const tmpHtml = tmpName('pptor-print', '.html');
  const win = createPrintWindow();

  try {
    await fs.promises.writeFile(tmpHtml, String(html || ''), 'utf8');
    await runStage(() => win.loadFile(tmpHtml), {
      signal,
      timeoutMs: limits.loadMs,
      label: 'PDF 页面加载',
      onAbort: () => destroyWindow(win)
    });
    if (isCancelled(signal)) throw cancelError();

    if (needsMath) {
      await waitForMath(win, signal, limits.mathMs);
      await fitMathTagsForPrint(win, signal, limits.mathMs);
    }
    await waitForImages(win, signal, limits.imagesMs);
    if (/<figure\s+class=\"figure\"/i.test(String(html || ''))) {
      await fitFiguresForPrint(win, signal, limits.imagesMs);
    }
    await validatePrintLayout(win, signal, limits.imagesMs);
    if (isCancelled(signal)) throw cancelError();

    const buf = await runStage(
      () =>
        win.webContents.printToPDF({
          printBackground: true,
          preferCSSPageSize: true
        }),
      {
        signal,
        timeoutMs: limits.printMs,
        label: 'PDF 打印',
        onAbort: () => destroyWindow(win)
      }
    );
    if (!Buffer.isBuffer(buf) || buf.length < 5 || buf.subarray(0, 5).toString() !== '%PDF-') {
      throw new Error('PDF 打印返回了无效文件');
    }
    if (isCancelled(signal)) throw cancelError();
    await writePdfAtomically(pdfPath, buf);
    return pdfPath;
  } finally {
    try {
      await fs.promises.unlink(tmpHtml);
    } catch {

    }
    destroyWindow(win);
  }
}

function dispose() {
  destroyWindow(activeWindow);
}

module.exports = { TIMEOUTS, dispose, fitMathTagsForPrint, validatePrintLayout, printHtmlToPdf };
