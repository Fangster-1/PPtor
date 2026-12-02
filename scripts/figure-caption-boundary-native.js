'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { printHtmlToPdf } = require('../src/main/pet/pdf-print');
const input = process.argv.find(arg => arg.startsWith('--input='));
if (!input) throw new Error('Pass --input=<bilingual HTML fixture>');
const source = fs.readFileSync(path.resolve(input.slice(8)), 'utf8');
const output = require('./test-output')('figure-caption-boundary');
app.setPath('userData', path.join(output, 'electron-data'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const cases = [];
  for (const offset of [0, 10, 20, 30]) {
    const html = source.replace('<figure class="figure">', `<div style="height:${offset}mm"></div><figure class="figure">`);
    const pdfPath = path.join(output, `offset-${offset}.pdf`);
    await printHtmlToPdf({ html, pdfPath, needsMath: true });
    const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(pdfPath)), disableFontFace: true }).promise;
    let figurePage = -1;
    let captionPage = -1;
    for (let number = 1; number <= doc.numPages; number++) {
      const page = await doc.getPage(number);
      const text = (await page.getTextContent()).items.map(item => item.str).join('').replace(/\s/g, '');
      const ops = await page.getOperatorList();
      if (ops.fnArray.includes(pdfjs.OPS.paintImageXObject)) figurePage = number;
      if (text.includes('模型在四种条件下')) captionPage = number;
    }
    await doc.destroy();
    cases.push({ offsetMm: offset, figurePage, captionPage, ok: figurePage > 0 && figurePage === captionPage });
  }
  const ok = cases.every(item => item.ok);
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify({ ok, cases }, null, 2));
  console.log(JSON.stringify({ ok, cases, output }));
  assert.ok(ok, 'Chinese translated figure caption must remain with its image near page boundaries');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
