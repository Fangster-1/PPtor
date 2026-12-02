'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { addCancelHandler, withDeadline } = require('./async');
const { CancelledError } = require('./errors');

const MAX_OUTPUT_DIMENSION = 2400;
const FILE_READ_TIMEOUT_MS = 15000;
const LOAD_TIMEOUT_MS = 15000;
const DOCUMENT_TIMEOUT_MS = 30000;
const RENDER_TIMEOUT_MS = 30000;

function disposedError() {
  return new Error('PDF 区域渲染器已释放');
}

function normalizePageSize(value) {
  const width = Array.isArray(value) ? Number(value[0]) : Number(value && value.width);
  const height = Array.isArray(value) ? Number(value[1]) : Number(value && value.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new TypeError('pageSize 必须是正数 [width, height]');
  }
  return [width, height];
}

function normalizeRenderRequest({ pageIndex, bbox, pageSize } = {}) {
  const index = Number(pageIndex);
  if (!Number.isInteger(index) || index < 0) throw new TypeError('pageIndex 必须是非负整数');
  if (!Array.isArray(bbox) || bbox.length !== 4) throw new TypeError('bbox 必须是 [left, top, right, bottom]');
  const rect = bbox.map(Number);
  if (!rect.every(Number.isFinite) || rect[0] < 0 || rect[1] < 0 || rect[2] <= rect[0] || rect[3] <= rect[1]) {
    throw new TypeError('bbox 无效');
  }
  const size = normalizePageSize(pageSize);
  if (rect[2] > size[0] + 1 || rect[3] > size[1] + 1) throw new RangeError('bbox 超出 layout pageSize');
  return { pageIndex: index, bbox: rect, pageSize: size };
}

function decodePngDataUri(value) {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/i.exec(String(value || ''));
  if (!match) throw new Error('PDF Canvas 未返回有效 PNG');
  const data = Buffer.from(match[1], 'base64');
  if (data.length < 24 || !data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    throw new Error('PDF Canvas 返回了无效 PNG 数据');
  }
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  if (!width || !height || Math.max(width, height) > MAX_OUTPUT_DIMENSION) {
    throw new Error(`PDF Canvas 输出尺寸无效：${width}×${height}`);
  }
  return data;
}

// 按需创建渲染窗口，统一处理取消和资源释放。
function createPdfRegionRenderer(pdfPath, { signal } = {}) {
  const sourcePath = path.resolve(String(pdfPath || ''));
  let win = null;
  let disposed = false;
  let initialization = null;
  let queue = Promise.resolve();
  let pageRenderCount = 0;
  let removeCancel = () => {};

  const destroyWindow = () => {
    const current = win;
    win = null;
    if (!current) return;
    try {
      if (!current.isDestroyed()) current.destroy();
    } catch {

    }
  };

  const assertActive = () => {
    if (signal && signal.cancelled) throw new CancelledError();
    if (disposed) throw disposedError();
  };

  const waitForRendererState = (current, predicate, timeoutMs, label) => withDeadline(async () => {
    while (!disposed && current && !current.isDestroyed()) {
      const state = await current.webContents.executeJavaScript(
        'window.__pptorPdfRegionState ? window.__pptorPdfRegionState() : null', true
      );
      if (state && state.error) throw new Error(state.error);
      if (state && predicate(state)) return state;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw disposedError();
  }, { timeoutMs, signal, label });

  const ensureInitialized = () => {
    assertActive();
    if (initialization) return initialization;
    initialization = (async () => {
      const readController = new AbortController();
      const removeReadCancel = addCancelHandler(signal, () => readController.abort());
      let bytes;
      try {
        bytes = await withDeadline(
          () => fs.readFile(sourcePath, { signal: readController.signal }),
          { timeoutMs: FILE_READ_TIMEOUT_MS, signal, label: '原PDF读取' }
        );
      } catch (error) {
        readController.abort();
        throw error;
      } finally {
        removeReadCancel();
      }
      assertActive();
      let BrowserWindow;
      try {
        ({ BrowserWindow } = require('electron'));
      } catch (error) {
        throw new Error(`PDF 区域渲染需要 Electron：${error.message}`);
      }
      if (!BrowserWindow) throw new Error('PDF 区域渲染需要 Electron BrowserWindow');

      win = new BrowserWindow({
        show: false,
        width: 2,
        height: 2,
        webPreferences: {
          preload: path.join(__dirname, 'pdf-region-preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          offscreen: true,
          spellcheck: false,
          partition: `pdf-region-${process.pid}-${Date.now()}`
        }
      });
      const current = win;
      current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

      try {
        await withDeadline(
          () => current.loadFile(path.join(__dirname, 'pdf-region-renderer.html')),
          { timeoutMs: LOAD_TIMEOUT_MS, signal, label: 'PDF.js 本地页面加载' }
        );
        await waitForRendererState(current, state => state.ready, LOAD_TIMEOUT_MS, 'PDF.js 模块初始化');
        assertActive();
        current.webContents.send('pptor:pdf-region:load-document', new Uint8Array(bytes));
        const state = await waitForRendererState(
          current,
          value => value.documentReady,
          DOCUMENT_TIMEOUT_MS,
          'PDF 文档加载'
        );
        if (!state.workerUsed) throw new Error('PDF.js 本地 worker 未能启动');
        return true;
      } catch (error) {
        destroyWindow();
        throw error;
      }
    })();
    return initialization;
  };

  const render = request => {
    const normalized = normalizeRenderRequest(request);
    const operation = async () => {
      assertActive();
      await ensureInitialized();
      const current = win;
      if (!current || current.isDestroyed()) throw disposedError();
      const expression = `window.__pptorPdfRegionRender(${JSON.stringify(normalized)})`;
      try {
        const result = await withDeadline(
          () => current.webContents.executeJavaScript(expression, true),
          { timeoutMs: RENDER_TIMEOUT_MS, signal, label: 'PDF 区域渲染' }
        );
        if (!result || !result.workerUsed) throw new Error('PDF.js 本地 worker 状态丢失');
        pageRenderCount = result.pageRenderCount || pageRenderCount;
        return decodePngDataUri(result.dataUri);
      } catch (error) {
        if (signal?.cancelled || /超时/.test(error.message || '')) {
          disposed = true;
          removeCancel();
          destroyWindow();
        }
        throw error;
      }
    };
    const pending = queue.then(operation, operation);
    queue = pending.catch(() => {});
    return pending;
  };

  const inspect = () => {
    const operation = async () => {
      assertActive();
      await ensureInitialized();
      const current = win;
      if (!current || current.isDestroyed()) throw disposedError();
      try {
        const result = await withDeadline(
          () => current.webContents.executeJavaScript('window.__pptorPdfRegionInspect()', true),
          { timeoutMs: DOCUMENT_TIMEOUT_MS, signal, label: 'PDF 页面与原生文本检查' }
        );
        if (!result || !result.workerUsed || !Array.isArray(result.pages) || result.pageCount !== result.pages.length) {
          throw new Error('PDF.js 未返回完整页面信息');
        }
        return result;
      } catch (error) {
        if (signal?.cancelled || /超时/.test(error.message || '')) {
          disposed = true;
          removeCancel();
          destroyWindow();
        }
        throw error;
      }
    };
    const pending = queue.then(operation, operation);
    queue = pending.catch(() => {});
    return pending;
  };

  const dispose = async () => {
    if (disposed) {
      removeCancel();
      destroyWindow();
      return;
    }
    disposed = true;
    removeCancel();
    const current = win;
    if (current && !current.isDestroyed()) {
      try {
        await withDeadline(
          () => current.webContents.executeJavaScript('window.__pptorPdfRegionDispose?.()', true),
          { timeoutMs: 1000, label: 'PDF 文档释放' }
        );
      } catch {

      }
    }
    destroyWindow();
  };

  removeCancel = addCancelHandler(signal, () => {
    disposed = true;
    destroyWindow();
    removeCancel();
  });
  return { render, inspect, dispose, stats: () => ({ pageRenderCount }) };
}

async function createCanvasChallengeImage(digits, { signal } = {}) {
  const code = String(digits || '');
  if (!/^\d{8}$/.test(code)) throw new TypeError('视觉挑战必须是 8 位数字');
  if (signal?.cancelled) throw new CancelledError();
  let BrowserWindow;
  try {
    ({ BrowserWindow } = require('electron'));
  } catch (error) {
    throw new Error(`本地视觉挑战需要 Electron：${error.message}`);
  }
  const win = new BrowserWindow({
    show: false,
    width: 1000,
    height: 340,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false
    }
  });
  const close = () => {
    try {
      if (!win.isDestroyed()) win.destroy();
    } catch {

    }
  };
  const removeCancel = addCancelHandler(signal, close);
  try {
    await withDeadline(() => win.loadURL('about:blank'), {
      timeoutMs: LOAD_TIMEOUT_MS, signal, label: '本地视觉挑战页面加载'
    });
    const expression = `(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 960; canvas.height = 320;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) throw new Error('无法创建挑战 Canvas');
      ctx.fillStyle = '#f4f6f9'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.strokeStyle = 'rgba(50, 72, 96, .12)'; ctx.lineWidth = 2;
      for (let i = 0; i < 12; i += 1) {
        ctx.beginPath(); ctx.moveTo(0, 18 + i * 25); ctx.lineTo(960, 4 + i * 27); ctx.stroke();
      }
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = 'bold 112px Arial, sans-serif'; ctx.fillStyle = '#14243a';
      const value = ${JSON.stringify(code)};
      for (let i = 0; i < value.length; i += 1) {
        ctx.save(); ctx.translate(78 + i * 115, 164);
        ctx.rotate(((i % 3) - 1) * .018);
        ctx.fillText(value[i], 0, 0); ctx.restore();
      }
      ctx.fillStyle = 'rgba(22, 58, 100, .18)';
      for (let i = 0; i < 36; i += 1) {
        const x = (i * 137 + 31) % 960, y = (i * 71 + 43) % 320;
        ctx.fillRect(x, y, 3 + (i % 3), 3 + (i % 2));
      }
      return canvas.toDataURL('image/png');
    })()`;
    const dataUri = await withDeadline(() => win.webContents.executeJavaScript(expression, true), {
      timeoutMs: RENDER_TIMEOUT_MS, signal, label: '本地 Canvas 视觉挑战绘制'
    });
    return decodePngDataUri(dataUri);
  } finally {
    removeCancel();
    close();
  }
}

module.exports = { createPdfRegionRenderer, createCanvasChallengeImage };
