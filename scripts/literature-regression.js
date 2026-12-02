'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { app, nativeImage } = require('electron');
const { createPdfRegionRenderer } = require('../src/main/core/pdf-region');
const { splitMarkdown, reassemble } = require('../src/main/core/chunker');
const { detectEnglishPaper } = require('../src/main/core/text');
const { checkTranslationQuality } = require('../src/main/core/translator');
const { exportResults } = require('../src/main/core/exporter');
const { printHtmlToPdf } = require('../src/main/pet/pdf-print');
const output = require('./test-output')('literature');
const corpus = path.resolve(__dirname, '../test-materials/literature');
app.setPath('userData', path.join(output, 'electron-data'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

const passages = [
  ['87b526dc80c61a18-pdf', 'Tree boosting is a highly effective and widely used machine learning method.', '提升树是一种高效且应用广泛的机器学习方法。'],
  ['43e4808a167803a9-pdf', 'Further validation with field-collected data yielded an RMSE of 4.54 m.', '使用实地采集的数据进一步验证，得到的均方根误差为 4.54 米。', '4.54 厘米'],
  ['3129e12f5e2c9c81-pdf', '752 nm and 812 nm', '752 纳米和 812 纳米', '812 微米']
];
const declarations = new Map([['48bf59baf4763120-pdf', 12], ['529c04de31130af3-pdf', 13], ['439f73d2ce426e50-pdf', 31]]);
const compact = text => text.normalize('NFKC').replace(/\s+/g, '');
async function inspect(file) {
  const renderer = createPdfRegionRenderer(file);
  try { return await renderer.inspect(); } finally { await renderer.dispose(); }
}

async function checkExperimentPaper(pdf, file) {
  const { abstract, chinese, rows } = require('./fixtures/xgboost-excerpts');
  const pageOne = compact(pdf.pages[0].nativeText);
  // 核对 PDF 换行断词，保留参考译文中的常规拼写。
  assert.ok(pageOne.replaceAll('-', '').includes(compact(abstract).replaceAll('-', '')));
  const pageEight = compact(pdf.pages[7].nativeText);
  for (const row of rows) assert.ok(pageEight.includes(compact(row.join(''))), row.join(' '));
  const table = headers => [headers, ['---', '---', '---'], ...rows].map(r => '| ' + r.join(' | ') + ' |').join('\n');
  const enTable = table(['Method', 'Time per Tree (sec)', 'Test AUC']);
  const zhTable = table(['方法', '每棵树的耗时（秒）', '测试集 AUC']);
  assert.ok(checkTranslationQuality(enTable, zhTable).ok);
  assert.ok(!checkTranslationQuality(enTable, zhTable.replace('0.6841 | 0.8304', '0.8304 | 0.6841')).ok);
  const sourcePage = pdf.pages[7];
  const figureCaption = 'Figure 10: Comparison between XGBoost and pGBRT on Yahoo LTRC dataset.';
  assert.ok(pageEight.replaceAll('-', '').includes(compact(figureCaption)));
  const renderer = createPdfRegionRenderer(file);
  let figure;
  try {
    // 已对照原刊第 8 页右栏，裁切范围包含双轴、图例和刻度。
    figure = await renderer.render({ pageIndex: 7, pageSize: sourcePage.pageSize, bbox: [345, 143, 530, 287] });
  } finally { await renderer.dispose(); }
  const image = '![Figure 10](images/figure-10.png)';
  const pendingPdf = {};
  const pairs = [
    ['# XGBoost: A Scalable Tree Boosting System', '# XGBoost：可扩展的提升树系统'],
    ['## Abstract', '## 摘要'], [abstract, chinese],
    ['Table 3: Comparison of Exact Greedy Methods with 500 trees on Higgs-1M data.',
      '表 3：在 Higgs-1M 数据集上使用 500 棵树比较精确贪心方法。'], [enTable, zhTable],
    [image, image], [figureCaption, '图 10：XGBoost 与 pGBRT 在 Yahoo LTRC 数据集上的比较。']
  ];
  const segments = splitMarkdown(pairs.map(p => p[0]).join('\n\n'), { preserveParagraphs: true });
  const translations = new Map();
  for (const [en, zh] of pairs) {
    const seg = segments.find(s => s.content.trim() === en);
    if (en === image) { assert.ok(seg && !seg.translatable); continue; }
    assert.ok(seg?.translatable, 'reference section missing: ' + en.slice(0, 20));
    translations.set(seg.id, zh);
  }
  await exportResults({ outDir: output, baseName: 'xgboost-abstract-table3-fig10', segments, translations, pendingPdf,
    images: [{ name: 'images/figure-10.png', data: figure, mime: 'image/png' }],
    outputConfig: { formats: ['pdf', 'docx'] } });
  await printHtmlToPdf({ html: pendingPdf.html, pdfPath: pendingPdf.path });
  const printed = await inspect(pendingPdf.path);
  const result = compact(printed.pages.map(p => p.nativeText).join(''));
  assert.ok(result.includes(compact(chinese)));
  const captionPage = printed.pages.find(page => compact(page.nativeText).includes(compact('图 10：XGBoost 与 pGBRT')));
  assert.ok(captionPage, 'printed Chinese figure caption');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(pendingPdf.path)) }).promise;
  try {
    const page = await doc.getPage(captionPage.pageIndex + 1);
    const operations = await page.getOperatorList();
    assert.ok(operations.fnArray.includes(pdfjs.OPS.paintImageXObject), 'chart and caption must share a page');
  } finally { await doc.destroy(); }
  for (const row of rows) assert.ok(result.includes(compact(row.join(''))), 'printed table cell order');
}

async function run() {
  const manifest = JSON.parse(fs.readFileSync(path.join(corpus, 'manifest.json')));
  const filter = process.argv.find(a => a.startsWith('--only='))?.slice(7);
  const documents = manifest.documents.filter(d => d.file && d.extension === '.pdf' &&
    ['english', 'invalid'].includes(d.status) && (!filter || d.id.startsWith(filter)));
  assert.ok(documents.length, 'No matching corpus PDFs');
  const report = { renderedTextlessPages: [], documents: [], samples: [], failures: [] };
  function check(id, label, ok) {
    if (!ok) report.failures.push({ id, label });
  }
  const sampleText = [];
  for (const doc of documents) {
    try {
      const file = path.join(corpus, doc.file);
      assert.equal(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'), doc.sha256);
      if (doc.status === 'invalid') {
        await assert.rejects(inspect(file), /PDF|Invalid|signature/i);
        report.documents.push({ id: doc.id, status: 'rejected' });
        continue;
      }
      const pdf = await inspect(file);
      assert.equal(pdf.pageCount, doc.pageCount);
      const source = pdf.pages.map(page => page.nativeText).join('\n\n').replace(/\r\n/g, '\n');
      const parts = splitMarkdown(source, { preserveParagraphs: true });
      check(doc.id, 'native text reassembly', reassemble(parts, new Map()) === source);
      check(doc.id, 'English language gate', detectEnglishPaper(source).isEnglish);
      report.documents.push({ id: doc.id, status: 'read', pages: pdf.pageCount,
        textPages: pdf.pages.filter(p => p.nativeText.trim()).length, segments: parts.length });
      for (const page of pdf.pages.filter(p => !p.nativeText.trim())) {
        const renderer = createPdfRegionRenderer(file);
        try {
          const png = await renderer.render({ pageIndex: page.pageIndex, pageSize: page.pageSize,
            bbox: [0, 0, ...page.pageSize] });
          const thumbnail = nativeImage.createFromBuffer(png).resize({ width: 256 });
          const ink = thumbnail.toBitmap().some((v, index) => index % 4 !== 3 && v < 240);
          report.renderedTextlessPages.push({ id: doc.id, page: page.pageIndex + 1, ink });
          fs.writeFileSync(path.join(output, doc.id + '-page-' + (page.pageIndex + 1) + '.png'), thumbnail.toPNG());
        } finally { await renderer.dispose(); }
      }
      if (declarations.has(doc.id)) {
        const page = declarations.get(doc.id);
        const sentence = 'The authors declare no competing interests.';
        assert.ok(compact(pdf.pages[page - 1].nativeText).includes(compact(sentence)));
        assert.ok(/^\s*References\s*$/im.test(source));
        assert.ok(compact(pdf.pages[page - 1].nativeText).includes(compact('Competing interests' + sentence)));
        check(doc.id, 'declaration in full extracted paper', parts.some(s => s.translatable && compact(s.content).includes(compact(sentence))));
        const after = splitMarkdown('References\n\nCompeting interests\n' + sentence, { preserveParagraphs: true });
        check(doc.id, 'declaration after references on page ' + page, after.some(s => s.translatable && s.content.includes(sentence)));
      }
      if (doc.id === '87b526dc80c61a18-pdf') await checkExperimentPaper(pdf, file);
      const passage = passages.find(p => p[0] === doc.id);
      if (passage) {
        const [, en, zh, wrong] = passage;
        assert.ok(compact(pdf.pages[0].nativeText).includes(compact(en)), 'Source passage missing');
        check(doc.id, 'reference translation', checkTranslationQuality(en, zh).ok);
        if (wrong) check(doc.id, 'wrong unit must fail', !checkTranslationQuality(en, zh.replace(/\d+(?:\.\d+)? (?:米|纳米)(?=。?$)/, wrong)).ok);
        sampleText.push({ en, zh });
        report.samples.push({ id: doc.id, page: 1, source: en, reference: zh });
      }
    } catch (error) {
      report.failures.push({ id: doc.id, label: error.message });
    }
  }
  if (sampleText.length) {
    const segments = splitMarkdown(sampleText.map(p => p.en).join('\n\n'), { preserveParagraphs: true });
    const translations = new Map(segments.map(s => [s.id, sampleText.find(p => p.en === s.content)?.zh]));
    const pendingPdf = {};
    await exportResults({ outDir: output, baseName: 'reference-excerpts', segments, translations, pendingPdf,
      outputConfig: { content: 'bilingual', formats: ['pdf', 'docx'] } });
    await printHtmlToPdf({ html: pendingPdf.html, pdfPath: pendingPdf.path });
    const printed = await inspect(pendingPdf.path);
    const text = compact(printed.pages.map(p => p.nativeText).join(''));
    for (const { en, zh } of sampleText) check('printed excerpts', en, text.includes(compact(en)) && text.includes(compact(zh)));
  }
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, documents: report.documents.length, failures: report.failures }));
  app.exit(report.failures.length ? 1 : 0);
}
app.whenReady().then(run).catch(error => { console.error(error); app.exit(1); });
