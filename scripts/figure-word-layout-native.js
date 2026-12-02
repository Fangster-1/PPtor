'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const { createPdfRegionRenderer } = require('../src/main/core/pdf-region');
const input = process.argv.find(arg => arg.startsWith('--input='));
if (!input) throw new Error('Pass --input=<directory containing Word-rendered fixture PDFs>');
const directory = path.resolve(input.slice('--input='.length));
const output = require('./test-output')('figure-word-layout');
app.setPath('userData', path.join(output, 'electron-data'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const report = { ok: false, engine: 'Microsoft Word ExportAsFixedFormat; PDF.js inspection', modes: [] };
  for (const mode of ['mono', 'bilingual']) {
    const pdfPath = path.join(directory, `word-rendered-${mode}.pdf`);
    const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(pdfPath)), disableFontFace: true }).promise;
    const pages = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      const text = (await page.getTextContent()).items.map(item => item.str).join('').replace(/\s/g, '');
      const ops = await page.getOperatorList();
      const images = ops.fnArray.filter(op => [pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject].includes(op)).length;
      pages.push({ text, images });
    }
    await doc.destroy();
    const preview = createPdfRegionRenderer(pdfPath);
    try {
      const document = await preview.inspect();
      for (const page of document.pages) fs.writeFileSync(path.join(output, `${mode}-page-${page.pageIndex + 1}.png`),
        await preview.render({ pageIndex: page.pageIndex, bbox: [0, 0, ...page.pageSize], pageSize: page.pageSize }));
    } finally { await preview.dispose(); }
    report.modes.push({ mode, pages });
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    assert.ok(pages.some(page => page.text.includes('模型在四种条件下') && page.images), 'Word caption stays with the figure');
    assert.ok(pages.map(page => page.text).join('').includes('文末验收标记'));
    assert.ok(pages.map(page => page.text).join('').includes('12.5'));
    assert.ok(pages.every(page => page.text || page.images), 'Word must not create blank pages');
  }
  assert.equal(BrowserWindow.getAllWindows().length, 0);
  report.ok = true;
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`PASS Word pagination and Chinese figure/table/math content: ${output}`);
  app.exit(0);
}).catch(error => { fs.writeFileSync(path.join(output, 'failure.txt'), error.stack || String(error)); console.error(error); app.exit(1); });
