import { GlobalWorkerOptions, getDocument } from '../../../node_modules/pdfjs-dist/build/pdf.mjs';

GlobalWorkerOptions.workerSrc = new URL('../../../node_modules/pdfjs-dist/build/pdf.worker.mjs', import.meta.url).href;

const MAX_OUTPUT_DIMENSION = 2400;
const TARGET_SCALE = 4;
const MAX_SOURCE_DIMENSION = 10000;
const MAX_SOURCE_PIXELS = 32000000;
const PDFJS_ASSET_ROOT = new URL('../../../node_modules/pdfjs-dist/', import.meta.url);
const STANDARD_FONT_DATA_URL = new URL('standard_fonts/', PDFJS_ASSET_ROOT).href;
const CMAP_URL = new URL('cmaps/', PDFJS_ASSET_ROOT).href;
let pdfDocument = null;
let loadingTask = null;
let documentError = '';
let workerUsed = false;
let disposed = false;

window.__pptorPdfRegionReady = false;
window.__pptorPdfRegionState = () => ({
  ready: window.__pptorPdfRegionReady,
  documentReady: !!pdfDocument,
  workerUsed,
  error: documentError
});

const documentReady = (async () => {
  try {
    const rawBytes = await window.pptorPdfRegionHost.waitForDocument();
    if (disposed) throw new Error('PDF 区域渲染器已释放');
    const data = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
    loadingTask = getDocument({
      data,
      isEvalSupported: false,
      useSystemFonts: true,
      disableAutoFetch: true,
      disableStream: true,
      disableRange: true,
      standardFontDataUrl: STANDARD_FONT_DATA_URL,
      cMapUrl: CMAP_URL,
      cMapPacked: true,
      verbosity: 0
    });
    pdfDocument = await loadingTask.promise;
    workerUsed = !!(loadingTask._worker && loadingTask._worker._webWorker);
    if (!workerUsed) throw new Error('PDF.js 本地 worker 未能启动');
  } catch (error) {
    documentError = error && (error.stack || error.message) ? String(error.stack || error.message) : String(error);
    throw error;
  }
})();
documentReady.catch(() => {});

let cachedPage = null;
let pageRenderCount = 0;

function releasePage() {
  if (!cachedPage) return;
  cachedPage.canvas.width = 0;
  cachedPage.canvas.height = 0;
  cachedPage.page.cleanup();
  cachedPage = null;
}

async function pageRaster(pageIndex) {
  if (cachedPage?.pageIndex === pageIndex) return cachedPage;
  releasePage();
  const page = await pdfDocument.getPage(pageIndex + 1);
  const unit = page.getViewport({ scale: 1 });
  const scale = Math.min(TARGET_SCALE, MAX_SOURCE_DIMENSION / Math.max(unit.width, unit.height),
    Math.sqrt(MAX_SOURCE_PIXELS / (unit.width * unit.height)));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  try {
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('无法创建 PDF 页面 Canvas');
    await page.render({ canvasContext: context, viewport, background: 'rgb(255,255,255)' }).promise;
    pageRenderCount++;
    cachedPage = { pageIndex, page, canvas, viewport };
    return cachedPage;
  } catch (error) {
    canvas.width = 0;
    canvas.height = 0;
    page.cleanup();
    throw error;
  }
}

window.__pptorPdfRegionRender = async ({ pageIndex, bbox, pageSize }) => {
  await documentReady;
  if (disposed || !pdfDocument) throw new Error('PDF 区域渲染器不可用');
  if (pageIndex >= pdfDocument.numPages) throw new RangeError('pageIndex 超出 PDF 页数');
  const raster = await pageRaster(pageIndex);
  const [left, top, right, bottom] = bbox;
  const [width, height] = pageSize;
  const sourceX = left * raster.viewport.width / width;
  const sourceY = top * raster.viewport.height / height;
  const sourceWidth = (right - left) * raster.viewport.width / width;
  const sourceHeight = (bottom - top) * raster.viewport.height / height;
  const outputScale = Math.min(1, (MAX_OUTPUT_DIMENSION - 1) / Math.max(sourceWidth, sourceHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(sourceWidth * outputScale));
  canvas.height = Math.max(1, Math.ceil(sourceHeight * outputScale));
  try {
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('无法创建 PDF 裁切 Canvas');
    context.drawImage(raster.canvas, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
    return { dataUri: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height, workerUsed, pageRenderCount };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
};
window.__pptorPdfRegionInspect = async () => {
  await documentReady;
  if (disposed || !pdfDocument) throw new Error('PDF 区域渲染器不可用');
  const pages = [];
  for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber += 1) {
    const page = await pdfDocument.getPage(pageNumber);
    try {
      const viewport = page.getViewport({ scale: 1 });
      const text = await page.getTextContent({ includeMarkedContent: false });
      const items = (text.items || []).filter(item => typeof item.str === 'string');
      const nativeTextItems = items.map(item => {
        const transform = Array.isArray(item.transform) ? item.transform : [];
        let bbox = null;
        if (transform.length >= 6 && Number.isFinite(item.width)) {
          const x = transform[4];
          const y = transform[5];
          const height = Math.max(Number(item.height) || 0, Math.hypot(transform[2], transform[3]));
          const rect = viewport.convertToViewportRectangle([x, y, x + item.width, y + height]);
          const left = Math.max(0, Math.min(rect[0], rect[2]));
          const top = Math.max(0, Math.min(rect[1], rect[3]));
          const right = Math.min(viewport.width, Math.max(rect[0], rect[2]));
          const bottom = Math.min(viewport.height, Math.max(rect[1], rect[3]));
          if (right > left && bottom > top) bbox = [left, top, right, bottom];
        }
        return { str: item.str, hasEOL: item.hasEOL === true, bbox };
      });
      pages.push({
        pageIndex: pageNumber - 1,
        width: viewport.width,
        height: viewport.height,
        pageSize: [viewport.width, viewport.height],
        nativeText: nativeTextItems.map(item => `${item.str}${item.hasEOL ? '\n' : ' '}`).join('').trim(),
        nativeTextItems
      });
    } finally {
      try { page.cleanup(); } catch {                                                       }
    }
  }
  return { pageCount: pdfDocument.numPages, workerUsed, pages };
};

window.__pptorPdfRegionDispose = async () => {
  if (disposed) return;
  disposed = true;
  releasePage();
  if (pdfDocument) await pdfDocument.destroy();
  else if (loadingTask) await loadingTask.destroy();
  pdfDocument = null;
};

window.__pptorPdfRegionReady = true;
