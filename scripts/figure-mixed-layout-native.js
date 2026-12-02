'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, nativeImage } = require('electron');
const { fixture } = require('./fixtures/split-figure');
const { recoverFigureLayout } = require('../src/main/core/figure-layout');
const { createPdfRegionRenderer } = require('../src/main/core/pdf-region');
const { exportResults } = require('../src/main/core/exporter');
const { splitMarkdown } = require('../src/main/core/chunker');
const { printHtmlToPdf } = require('../src/main/pet/pdf-print');
const { unzip } = require('../src/main/core/zip');
const output = require('./test-output')('figure-mixed-layout');
app.setPath('userData', path.join(output, 'electron-data'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
global.fetch = async () => { throw new Error('This regression must remain offline'); };

function sourcePdf(boxes) {
  const colors = ['0.85 0.18 0.18', '0.15 0.65 0.25', '0.15 0.35 0.85', '0.95 0.65 0.10'];
  const content = boxes.map(([left, top, right, bottom], i) =>
    `q ${colors[i]} rg ${left} ${800 - bottom} ${right - left} ${bottom - top} re f Q\n` +
    `BT /F1 16 Tf ${left + 8} ${800 - top - 22} Td (${String.fromCharCode(97 + i)}) Tj ET`).join('\n');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(value => `${String(value).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(pdf + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

async function run() {
  await app.whenReady();
  const input = fixture({ nested: true });
  const originalPath = path.join(output, 'original-four-panels.pdf');
  fs.writeFileSync(originalPath, sourcePdf(input.boxes));
  const renderer = createPdfRegionRenderer(originalPath);
  let recovered;
  try {
    recovered = await recoverFigureLayout(input, input.entries, { renderPdfRegion: request => renderer.render(request) });
  } finally { await renderer.dispose(); }
  assert.equal(recovered.repairedGroups.length, 1);
  const composite = recovered.images.at(-1).data;
  fs.writeFileSync(path.join(output, 'recovered-four-panels.png'), composite);
  const image = nativeImage.createFromBuffer(composite);
  const size = image.getSize();
  const pixels = image.toBitmap();
  const samples = [[0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]].map(([x, y]) => {
    const offset = (Math.floor(y * size.height) * size.width + Math.floor(x * size.width)) * 4;
    return [...pixels.subarray(offset, offset + 3)];
  });
  assert.ok(samples[0][2] > samples[0][1] * 2, 'top-left red panel');
  assert.ok(samples[1][1] > samples[1][2] * 2, 'top-right green panel');
  assert.ok(samples[2][0] > samples[2][2] * 2, 'bottom-left blue panel');
  assert.ok(samples[3][2] > 200 && samples[3][1] > 120, 'bottom-right orange panel');
  const segments = splitMarkdown('# 组图与中文混排验收\n\n' + recovered.markdown, { preserveParagraphs: true });
  const translations = new Map(segments.filter(s => s.translatable).map(s => [s.id, s.content
    .replace('Body before the figure must remain.', '图前中文正文：下图展示四种实验条件。子图必须保持原来的两行两列，图注应紧随整组图片。')
    .replace(input.caption, '图 1. 模型在四种条件下的响应：（a）对照；（b）处理；（c）重复；（d）验证。')
    .replace('Closing body sentence remains.', '图表后的中文正文保持独立。行内公式 $x_i^2$ 不应挤压行距，独立公式保留数学结构。文末验收标记。')
    .replace('Variable', '变量').replace('Value', '数值')]));
  const modes = [];
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  for (const content of ['mono', 'bilingual']) {
    const pendingPdf = {};
    const result = await exportResults({ outDir: output, baseName: `组图混排-${content}`, segments, translations,
      images: recovered.images, outputConfig: { content, formats: ['html', 'pdf', 'docx'], renderMath: true }, pendingPdf });
    await printHtmlToPdf({ html: pendingPdf.html, pdfPath: pendingPdf.path, needsMath: true });
    const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(pendingPdf.path)), disableFontFace: true }).promise;
    const pages = [];
    for (let number = 1; number <= doc.numPages; number++) {
      const page = await doc.getPage(number);
      const text = (await page.getTextContent()).items.map(item => item.str).join('');
      const ops = await page.getOperatorList();
      const images = ops.fnArray.filter(op => [pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject].includes(op)).length;
      pages.push({ text, images });
    }
    await doc.destroy();
    fs.writeFileSync(path.join(output, `${content}-page-evidence.json`), JSON.stringify(pages, null, 2));
    const preview = createPdfRegionRenderer(pendingPdf.path);
    try {
      const inspection = await preview.inspect();
      for (const page of inspection.pages) fs.writeFileSync(path.join(output, `${content}-page-${page.pageIndex + 1}.png`),
        await preview.render({ pageIndex: page.pageIndex, bbox: [0, 0, ...page.pageSize], pageSize: page.pageSize }));
    } finally { await preview.dispose(); }
    assert.ok(pages.every(page => page.text.trim()), 'no empty pages');
    const captionPage = pages.find(page => page.text.includes('模型在四种条件下'));
    assert.ok(captionPage?.images >= 1, 'Chinese caption must share a page with its entire figure');
    assert.ok(pages.map(page => page.text).join('').includes('文末验收标记'));
    assert.ok(pages.map(page => page.text).join('').includes('12.5'));
    const docxPath = result.files.find(file => file.format === 'docx').path;
    const entries = unzip(fs.readFileSync(docxPath));
    const xml = entries.find(entry => entry.name === 'word/document.xml').data.toString('utf8');
    assert.ok(entries.some(entry => /^word\/media\//.test(entry.name) && entry.data.equals(composite)), 'Word must embed the exact composite pixels');
    assert.match(xml, /<w:tbl>/);
    assert.match(xml, /<m:oMath/);
    assert.match(xml, /文末验收标记/);
    const paragraphs = xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || [];
    assert.ok(paragraphs.some(paragraph => paragraph.includes('<w:drawing') && paragraph.includes('<w:keepNext')), 'Word image keeps with following caption');
    modes.push({ content, pages: pages.length, pageEvidence: pages.map(page => ({ images: page.images, characters: page.text.length })) });
  }
  assert.equal(BrowserWindow.getAllWindows().length, 0, 'all rendering windows must be released');
  const report = { ok: true, fixture: 'synthetic MinerU nested split payload + real source PDF', networkCalls: 0,
    recovered: recovered.repairedGroups, compositeSize: size, pixelSamplesBgr: samples, modes,
    wordValidation: 'OOXML structure and embedded pixels; Word pagination not rendered' };
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`PASS original PDF crop -> Chinese mono/bilingual PDF/HTML/DOCX: ${output}`);
  app.exit(0);
}

run().catch(error => { console.error(error.stack || error); app.exit(1); });
