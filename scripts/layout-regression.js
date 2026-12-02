'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { renderMarkdown, buildHtmlDocument } = require('../src/main/core/markdown');
const { markdownToDocx } = require('../src/main/core/docx');
const { printHtmlToPdf } = require('../src/main/pet/pdf-print');
const { unzip } = require('../src/main/core/zip');

const outputDir = require('./test-output')('layout');

function matrix(columns) {
  return Array.from({ length: 3 }, (_row, row) => Array.from({ length: columns }, (_column, column) =>
    `x_{${row + 1},${column + 1}}^{(t+1)}`
  ).join('&')).join('\\\\');
}

function wideTable() {
  const columns = Array.from({ length: 16 }, (_value, index) => `Measure ${index + 1}`);
  const rows = Array.from({ length: 46 }, (_value, row) =>
    `| ${Array.from({ length: 16 }, (_cell, column) => ((row + 1) * (column + 2) / 137).toFixed(3)).join(' | ')} |`
  );
  return `| ${columns.join(' | ')} |\n|${columns.map(() => '---').join('|')}|\n${rows.join('\n')}`;
}

function fixtureMarkdown() {
  const longToken = 'W'.repeat(320);
  const longRow = `${'A multi-stage sensitivity analysis with confidence interval, sample identifier, and source context. '.repeat(120)} LONG_ROW_END_SENTINEL`;
  return [
    '# Independent layout regression',
    `An inline formula contains a long token: $\\texttt{${'HypercharacteristicallyunbreakableScientificIdentifier'.repeat(3)}}$.`,
    `An ordinary text token must wrap without loss: ${longToken}.`,
    '## Untagged landscape display matrix',
    `$$\\begin{bmatrix}${matrix(12)}\\end{bmatrix}$$`,
    '## Two-column explanatory table',
    `| Field description | Value and interpretation |\n|---|---|\n| A meaningful first-column label | ${longRow} |`,
    '## Ultra-wide results table',
    wideTable(),
    '符号 | 释义\n--- | ---\n$|x|$ | 向量的模\n$P(A|B)$ | 条件概率',
    '|x| denotes magnitude. PARAGRAPH_VISIBLE',
    '## End marker',
    'LAYOUT_END_SENTINEL'
  ].join('\n\n');
}

async function readPdf(pdfPath) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(fs.readFileSync(pdfPath));
  const document = await pdfjs.getDocument({ data, disableFontFace: true }).promise;
  const pages = [];
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
    const page = await document.getPage(pageNumber);
    const text = await page.getTextContent();
    pages.push({
      width: page.view[2] - page.view[0],
      height: page.view[3] - page.view[1],
      text: text.items.map(item => item.str).join(' ')
    });
  }
  await document.destroy();
  return pages;
}

async function run() {
  app.on('window-all-closed', () => {});
  await app.whenReady();
  fs.mkdirSync(outputDir, { recursive: true });

  const markdown = fixtureMarkdown();
  const html = buildHtmlDocument({
    title: 'Independent layout regression',
    bodyHtml: renderMarkdown(markdown, { renderMath: true }),
    renderMath: true
  });
  assert.match(html, /__pptorPrepareMathLayoutForPrint/);
  assert.match(html, /class="math-inline"/);
  assert.match(html, /table-two-column/);
  assert.match(html, /table-ultra-compact/);
  fs.writeFileSync(path.join(outputDir, 'layout-regression.html'), html, 'utf8');

  const pdfPath = path.join(outputDir, 'layout-regression.pdf');
  await printHtmlToPdf({ html, pdfPath, needsMath: true });
  const pages = await readPdf(pdfPath);
  assert.ok(pages.length >= 4, `expected a multi-page PDF, got ${pages.length}`);
  assert.ok(pages.some(page => page.text.includes('PARAGRAPH_VISIBLE')));
  assert.ok(pages.every(page => page.text.trim()), 'the print flow must not create blank pages around named wide pages');
  assert.ok(pages.some(page => page.width > page.height), 'the 12-column formula or 16-column table must use a landscape page');
  const fullText = pages.map(page => page.text).join(' ');
  assert.ok(fullText.includes('LONG_ROW_END_SENTINEL'), 'the over-page table row must retain its final content');
  assert.ok(fullText.includes('LAYOUT_END_SENTINEL'), 'content following long tables must remain available');
  assert.ok(fullText.replace(/\s+/g, '').includes('W'.repeat(320)), 'an unbreakable prose token must wrap without being clipped');
  assert.ok(fullText.replace(/\s+/g, '').includes('HypercharacteristicallyunbreakableScientificIdentifier'.repeat(3)), 'an unbreakable inline math token must wrap without being clipped');
  assert.ok((fullText.match(/Measure 1/g) || []).length >= 2, 'the 16-column table header should repeat across pages');

  const smallTableHtml = buildHtmlDocument({
    title: 'Small table near page bottom',
    bodyHtml: [
      '<h1>Page-boundary table regression</h1>',
      '<div style="height:215mm"></div>',
      '<p class="caption"><strong>Table 77. Small table with two data rows.</strong></p>',
      '<div class="table-container"><table class="table-two-column">',
      '<thead><tr><th>Dataset</th><th>Baseline</th></tr></thead>',
      '<tbody><tr><td>SMALL_ROW_ALPHA</td><td>12.5</td></tr><tr><td>SMALL_ROW_BETA</td><td>8.2</td></tr></tbody>',
      '</table></div>',
      '<h2>SMALL_TABLE_AFTER_SENTINEL</h2>'
    ].join('\n'),
    renderMath: false
  });
  assert.match(smallTableHtml, /__pptorPrepareTableBlocksForPrint/);
  const smallTablePdf = path.join(outputDir, 'small-table-near-page-bottom.pdf');
  await printHtmlToPdf({ html: smallTableHtml, pdfPath: smallTablePdf, needsMath: false });
  const smallTablePages = await readPdf(smallTablePdf);
  const captionPageIndex = smallTablePages.findIndex(page => page.text.includes('Table 77. Small table with two data rows.'));
  assert.ok(captionPageIndex >= 0, 'the near-boundary table caption must remain visible');
  const captionPageText = smallTablePages[captionPageIndex].text;
  for (const marker of ['Dataset', 'Baseline', 'SMALL_ROW_ALPHA', 'SMALL_ROW_BETA']) {
    assert.ok(captionPageText.includes(marker), `${marker} must stay on the caption page with the short table`);
  }
  assert.equal(smallTablePages.filter(page => page.text.includes('SMALL_ROW_ALPHA') || page.text.includes('SMALL_ROW_BETA')).length, 1,
    'a short table must not split its rows between pages');

  const overflowHtml = buildHtmlDocument({
    title: 'Intentional overflow probe',
    bodyHtml: '<p><span style="display:inline-block;width:1400px;white-space:nowrap">OVERFLOW_SENTINEL</span></p>',
    renderMath: false
  });
  const overflowPath = path.join(outputDir, 'must-not-print.pdf');
  await assert.rejects(
    printHtmlToPdf({ html: overflowHtml, pdfPath: overflowPath, needsMath: false }),
    /PDF 排版检测发现.*可见内容超出页面范围/
  );
  assert.equal(fs.existsSync(overflowPath), false, 'unsafe overflow must not leave a clipped PDF behind');

  const capturedFormula = `$$\\textcolor{red}{${'M'.repeat(115)}}$$`;
  const sourceFallbackFormula = `$$\\textcolor{red}{${'M'.repeat(700)}}$$`;
  const docx = await markdownToDocx(`${capturedFormula}\n\n${sourceFallbackFormula}`, { title: 'DOCX formula fallback regression' });
  fs.writeFileSync(path.join(outputDir, 'layout-regression.docx'), docx);
  const docxEntries = unzip(docx);
  const documentXml = docxEntries.find(entry => entry.name === 'word/document.xml')?.data.toString('utf8') || '';
  assert.match(documentXml, /<w:drawing\b/, 'a formula wider than the former 2048px window should use dynamic capture');
  assert.match(documentXml, /w:orient="landscape"/, 'wide formula capture should receive a landscape section');
  assert.ok(documentXml.includes('textcolor{red}') && documentXml.includes('M'.repeat(700)), 'an unsafe raster fallback must retain the complete TeX source as readable text');

  fs.writeFileSync(path.join(outputDir, 'layout-regression.json'), JSON.stringify({
    pages: pages.length,
    pageSizes: pages.map(page => [Math.round(page.width), Math.round(page.height)]),
    pdfBytes: fs.statSync(pdfPath).size,
    docxBytes: docx.length,
    textItems: pages.reduce((count, page) => count + page.text.length, 0),
    overflowRejected: true,
    smallTablePageCount: smallTablePages.length,
    smallTableCaptionAndRowsStayTogether: true,
    dynamicMathCaptured: true,
    sourceFallbackRetained: true
  }, null, 2));
  console.log(`Layout regressions passed; PDF and DOCX samples: ${outputDir}`);
  app.quit();
}

run().catch(error => {
  console.error(error && error.stack || error);
  app.exit(1);
});
