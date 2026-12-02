"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const fsp = fs.promises;
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const { splitMarkdown } = require("../src/main/core/chunker");
const { exportResults } = require("../src/main/core/exporter");
const { unzip } = require("../src/main/core/zip");
const { inlineMarkdownImages } = require("../src/main/core/assets");
const { markdownToDocx } = require("../src/main/core/docx");
const { buildHtmlDocument, renderMarkdown, renderMath, splitLongTextMath, bondFiguresAndCaptions, isolateBlockElements, normalizeMarkdownTables, inferHtmlTableHeaderRows, tableNeedsLandscape } = require("../src/main/core/markdown");
const emptyFormulaLegend = '$$  $$ - central building height; grid size\n\nFig. 1. Model geometry.\n\n$$\nx^2=4\n$$\n\nBody after the first equation.\n\n$$\ny=3\n$$';
for (const input of [emptyFormulaLegend, isolateBlockElements(emptyFormulaLegend)]) {
  const html = renderMarkdown(input);
  assert.doesNotMatch(html, /class="math-source/);
  assert.match(html, /central building height/);
  assert.match(html, /Body after the first equation/);
  assert.equal((html.match(/class="katex-display"/g) || []).length, 2);
}
assert.match(renderMarkdown('$$x^2$$ trailing text'), /<p>trailing text<\/p>/);
assert.match(isolateBlockElements('```tex\n$$  $$ - literal sample\n```'), /\$\$  \$\$ - literal sample/);

const multilineWithProse = isolateBlockElements('$$\nx+y\n$$ The estimate is robust.');
assert.match(renderMarkdown(multilineWithProse), /<p>The estimate is robust\.<\/p>/);
const longFence = isolateBlockElements('~~~~js\n~~~\n~~~~ trailing text\nliteral\n~~~~~\nNext paragraph.');
assert.match(renderMarkdown(longFence), /<code class="lang-js">~~~\n~~~~ trailing text\nliteral<\/code>/);
assert.match(renderMarkdown(longFence), /<p>Next paragraph\.<\/p>/);

const shortTaggedDisplay = renderMarkdown('$$x=2\\tag{14}$$', { renderMath: true });
const plainDisplay = renderMarkdown('$$x=2$$', { renderMath: true });
for (const paragraph of ['Fig. 4 shows the spatial pattern of the observations.', 'Table 2 summarizes the model evaluation results.']) {
  assert.doesNotMatch(renderMarkdown(paragraph), /class="caption"/,
    'body sentences that refer to a figure or table must retain ordinary paragraph layout');
}
assert.match(renderMarkdown('Fig. 4. Spatial pattern of the observations.'), /class="caption"/);
assert.match(shortTaggedDisplay, /<div class="math-block math-block-tagged"><span class="katex-display">/);
assert.match(shortTaggedDisplay, /class="katex-tag"[\s\S]*?14/,
  'numbered display math must retain the original equation label');
assert.match(plainDisplay, /<div class="math-block"><span class="katex-display">/);
assert.doesNotMatch(plainDisplay, /math-block-tagged/,
  'unnumbered display math must not enter the tag fitting path');
const taggedDocument = buildHtmlDocument({ title: 'tag fitting', bodyHtml: shortTaggedDisplay, renderMath: true });
const plainDocument = buildHtmlDocument({ title: 'plain math', bodyHtml: plainDisplay, renderMath: true });
assert.match(taggedDocument, /script-src 'nonce-[^']+'/,
  'the local tagged-math fitter must run under a document-scoped CSP nonce');
assert.match(taggedDocument, /__pptorFitMathTagsForPrint/);
assert.match(taggedDocument, /\.img-container img \{ max-height: 230mm; object-fit: contain; \}/,
  'standalone tall images must fit a complete print page even without an adjacent figure caption');
assert.match(taggedDocument, /@page wide-math \{ size: A4 landscape; margin: 18mm 16mm; \}/,
  'overwide tagged formulas must have a dedicated landscape page rule');
assert.match(taggedDocument, /\.wide-math-page \{ page: wide-math; width: 265mm;/,
  'the named landscape formula page must reserve the full A4 landscape content width');
assert.match(taggedDocument, /window\.matchMedia\('print'\)\.matches[\s\S]*?wide-math-page/,
  'landscape fallback must activate only after print geometry fails at the minimum readable scale');
assert.doesNotMatch(taggedDocument, /\.math-block-tagged\s*>\s*\.katex-display\s*\{\s*font-size:/,
  'tagged formulas must not receive unconditional font shrinking');
assert.doesNotMatch(plainDocument, /__pptorFitMathTagsForPrint/,
  'documents without numbered formulas do not need the DOM fitter');

function crc32(buf) {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function png(width, height, rgba = [60, 120, 220, 255]) {
  const row = Buffer.from([
    0,
    ...Array.from({ length: width }, () => rgba).flat(),
  ]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const chunk = (type, data) => {
    const t = Buffer.from(type);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    t.copy(out, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc32(Buffer.concat([t, data])), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function main() {
  const fixture = await fsp.mkdtemp(path.join(os.tmpdir(), "pptor-export-regression-"));
  process.once("exit", () => fs.rmSync(fixture, { recursive: true, force: true }));
  for (const frame of [row => row, row => '| ' + row, row => row + ' |', row => '| ' + row + ' |']) {
    const grid = ['Metric | Definition', ':--- | ---:', 'Norm | $|x|$', 'Syntax | ' + String.fromCharCode(96) + 'a|b' + String.fromCharCode(96)].map(frame).join('\n');
    const doc = 'Results.\n' + grid + '\n\n|z| denotes magnitude.';
    const html = renderMarkdown(isolateBlockElements(doc));
    assert.equal((html.match(/<td>/g) || []).length, 4);
    assert.match(html, /<code>a\|b<\/code>/);
    assert.match(html, /<p>\|z\| denotes magnitude\.<\/p>/);
    assert.match(html, /class="katex/);
    const xml = unzip(await markdownToDocx(doc)).find(e => e.name === 'word/document.xml').data.toString();
    assert.equal((xml.match(/<w:tc>/g) || []).length, 6);
    assert.ok(xml.includes('|z| denotes magnitude.'));
  }
  for (const between of ['The signal doubled.', '$$x=y$$', '图 2 显示了另一组结果。']) {
    const source = ['![x](plot.png)', between, 'Fig. 2. Response.'].join('\n\n');
    const bonded = bondFiguresAndCaptions(source);
    assert.ok(bonded.indexOf(between) < bonded.indexOf('Fig. 2.'));
  }

  const realFormulaCases = [
    '$ ( \\mathrm { I C } \\_ { \\mathrm { A S 4 } } \\ + \\mathrm { N R } \\_ { \\mathrm { A S 4 } } ) $',
    '$ \\textup { \\texttt { \\textbf { \\^ { c } } } } \\mathbf { d } ^ { - 1 } $',
    '$ ( > 8 , 0 0 0 \\textup { \\texteuro } \\mathtt { d } ^ { - 1 } ) $',
    '$ ( < 5 0 0 0 \\textup { \\texteuro } \\mathtt { d } ^ { - 1 } ) $',
    '$ 8 0 0 0 \\textup { \\texteuro } \\mathtt { d } ^ { - 1 } $',
    '$ 1 2 0 0 0 \\textup { \\texteuro } \\textup d ^ { - 1 } $',
  ];
  const codeDelimiter = String.fromCharCode(96);
  const formulaHtml = renderMarkdown([
    ...realFormulaCases,
    '货币 \\$545 billion；代码 ' + codeDelimiter + '$x_i$' + codeDelimiter + '；外部 HTML <script>alert(1)</script>。',
  ].join('\n\n'));
  assert.equal((formulaHtml.match(/class="math-source"/g) || []).length, 0,
    'the six real article-9 formulas must render through KaTeX');
  assert.equal((formulaHtml.match(/class="katex(?:\s|")/g) || []).length, 6,
    'code and escaped currency must not become math');
  assert.doesNotMatch(formulaHtml, /[\uE000-\uF8FF]/,
    'inline stash placeholders must not leak into rendered math');
  assert.ok(formulaHtml.includes('货币 $545 billion；代码 <code>$x_i$</code>'));
  assert.ok(formulaHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.doesNotMatch(formulaHtml, /<script\b/i, 'external HTML must remain escaped');
  const mathmlDigits = [...formulaHtml.matchAll(/<span class="katex-mathml">([\s\S]*?)<\/span>/g)].map((match) =>
    match[1]
      .replace(/<annotation[\s\S]*?<\/annotation>/g, '')
      .replace(/<[^>]+>/g, '')
      .replace(/\D/g, ''));
  assert.deepEqual(mathmlDigits, ['44', '1', '80001', '50001', '80001', '120001'],
    'TeX normalization must preserve every formula digit');

  const multilineFormulaHtml = renderMarkdown('跨行 $x_i =\n2$ 结束');
  assert.equal((multilineFormulaHtml.match(/class="math-source"/g) || []).length, 0,
    'inline formulas must continue across non-empty lines');
  assert.match(multilineFormulaHtml, /<mn>2<\/mn>/);
  const htmlScriptFormulaHtml = renderMarkdown('HTML 上标 $x<sup>2</sup>$ 和下标 $y<sub>3</sub>$');
  assert.equal((htmlScriptFormulaHtml.match(/class="math-source"/g) || []).length, 0,
    'HTML superscript/subscript inside math must become equivalent TeX scripts');
  assert.match(htmlScriptFormulaHtml, /<msup><mi>x<\/mi><mn>2<\/mn><\/msup>/);
  assert.match(htmlScriptFormulaHtml, /<msub><mi>y<\/mi><mn>3<\/mn><\/msub>/);
  assert.doesNotMatch(htmlScriptFormulaHtml, /[\uE000-\uF8FF]/);
  const escapedDollarMathHtml = renderMarkdown(
    '公式 $\\text{price \\$5}$；货币 \\$545；代码 ' + codeDelimiter + '$x_i$' + codeDelimiter,
  );
  assert.equal((escapedDollarMathHtml.match(/class="math-source"/g) || []).length, 0);
  assert.equal((escapedDollarMathHtml.match(/class="katex(?:\s|")/g) || []).length, 1,
    'escaped dollars in text and code must not become math delimiters');
  assert.match(escapedDollarMathHtml, /<mtext>price[\u00a0 ]?\$5<\/mtext>/);
  assert.ok(escapedDollarMathHtml.includes('货币 $545；代码 <code>$x_i$</code>'));

  const boldMathcalHtml = renderMarkdown('正文中的样本均值 $\\mathbfcal { I }$ 必须保留行内位置。', { renderMath: true });
  assert.equal((boldMathcalHtml.match(/class="math-source"/g) || []).length, 0,
    'the bold calligraphic alias must render instead of falling back to raw TeX');
  assert.match(boldMathcalHtml, /class="katex(?:\s|")/);
  assert.doesNotMatch(renderMath('\\mathbfcal I'), /class="katex(?:\s|")/,
    'an unbraced unsupported alias must remain a visible source fallback');
  assert.match(renderMath('\\mathbfcal I'), /class="math-source"/);
  assert.match(renderMath('\\mathbfcal { X _ { i _ { 1 } } }'), /class="katex(?:\s|")/,
    'nested balanced groups inside the alias argument must be preserved');
  assert.match(renderMath('\\mathbfcal { I'), /class="math-source"/,
    'an unbalanced alias argument must remain a visible source fallback');

  const formulaDocx = await markdownToDocx(realFormulaCases.join('\n\n'));
  const formulaXml = unzip(formulaDocx).find((entry) => entry.name === 'word/document.xml').data.toString('utf8');
  assert.equal((formulaXml.match(/<m:oMath>/g) || []).length, 6);
  assert.match(formulaXml, /<m:t>[^<]*€[^<]*<\/m:t>/, 'DOCX must map the euro macro to its OMML symbol');
  assert.ok(formulaXml.includes('c\u0302'), 'DOCX must retain the c-hat text accent');
  assert.doesNotMatch(formulaXml, /\\(?:textup|texttt|mathtt|texteuro)\b/,
    'DOCX must not leave the supported font and euro commands as literal text');

  const originalModuleLoad = Module._load;
  class OfflineFormulaWindow {
    constructor() {
      this.destroyed = false;
      this.contentSize = { width: 1200, height: 800 };
      this.webContents = {
        executeJavaScript: async (script) => script.includes('getBoundingClientRect')
          ? { x: 0, y: 0, width: 80, height: 32 }
          : true,
        capturePage: async () => ({ toPNG: () => png(8, 4) })
      };
    }
    setContentSize(width, height) {
      this.contentSize = { width, height };
    }
    loadURL() { return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  }
  let inlineMathDocx;
  Module._load = function(request, parent, isMain) {
    if (request === 'electron') return { BrowserWindow: OfflineFormulaWindow };
    return originalModuleLoad.call(this, request, parent, isMain);
  };
  try {
    inlineMathDocx = await markdownToDocx('Before $\\mathbfcal { I }$ after.');
  } finally {
    Module._load = originalModuleLoad;
  }
  const inlineMathEntries = unzip(inlineMathDocx);
  const inlineMathXml = inlineMathEntries.find((entry) => entry.name === 'word/document.xml').data.toString('utf8');
  const beforeInlineMath = inlineMathXml.indexOf('Before');
  const inlineMathDrawing = inlineMathXml.indexOf('<w:drawing>');
  const afterInlineMath = inlineMathXml.indexOf('after', inlineMathDrawing);
  assert.ok(beforeInlineMath >= 0 && inlineMathDrawing > beforeInlineMath && afterInlineMath > inlineMathDrawing,
    'DOCX must keep the rendered formula PNG between the original preceding and following inline text');
  assert.equal((inlineMathXml.match(/<w:drawing>/g) || []).length, 1,
    'DOCX must place exactly one rendered formula drawing in the document body');
  assert.ok(inlineMathEntries.some((entry) => /^word\/media\/.+\.png$/i.test(entry.name)),
    'DOCX must embed the rendered formula as PNG media');

  const longCaption = "Figure 10. " + "A detailed caption that identifies the complete study area. ".repeat(8);
  const wideTable = "<table><thead><tr>" +
    Array.from({ length: 9 }, (_, i) => "<th>Column " + (i + 1) + "</th>").join("") +
    "</tr></thead><tbody><tr>" +
    Array.from({ length: 9 }, (_, i) => "<td>" + (i === 0 ? "0.1234567890123" : i === 1 ? "-104.7672" : i === 8 ? "https://doi.org/10.1234/long-reference-id" : "0.6") + "</td>").join("") +
    "</tr></tbody></table>";
  const multiHeaderTable = [
    '<table><thead><tr><th rowspan="2">地点</th><th colspan="2">指标</th></tr>',
    "<tr><th>均值</th><th>标准差</th></tr></thead><tbody>",
    ...Array.from({ length: 12 }, (_, i) => "<tr><td>站点" + (i + 1) + "</td><td>0.6</td><td>0.1</td></tr>"),
    "</tbody></table>",
  ].join("");
  const inferredHeaderTable = [
    '<table><tr><td rowspan="2">Location</td><td colspan="2">Indicator</td></tr>',
    "<tr><td>Mean</td><td>Standard deviation</td></tr>",
    "<tr><td>Site A</td><td>0.6</td><td>0.1</td></tr></table>",
  ].join("");
  const personnelOccupancyHeaderTable = [
    "<table><tr><td>Categories</td><td colspan=\"2\">Personnel occupancy period</td></tr>",
    "<tr><td>Office buildings</td><td>Weekday</td><td>7:00~18:00</td></tr></table>",
  ].join("");
  const componentMaterialHeaderTable = [
    "<table><tr><td>类别</td><td>部件</td><td>材料</td><td>U(W/m2K)</td></tr>",
    ...Array.from({ length: 10 }, (_, i) => `<tr><td>类别${i + 1}</td><td>外墙</td><td>混凝土材料</td><td>0.${i + 1}</td></tr>`),
    "</table>",
  ].join("");
  const numericFirstRowTable = '<table><tr><td>0.25</td><td>0.296</td></tr><tr><td>0.33</td><td>0.125</td></tr></table>';
  const rowspanNumericDataTable = '<table><tr><th rowspan="2">类型</th><th>A</th></tr><tr><td>2.5</td></tr></table>';
  const sevenColumnTextTable = [
    "<table><tr><td>Category</td><td>Indicator</td><td>Description and calculation method</td><td>Weights</td><td>Source</td><td>Format and resolution</td><td>Time</td></tr>",
    "<tr><td>Biodiversityvalue</td><td>LandscapeIndicatorWithLongEnglishName</td><td>Ordinary explanatory words remain readable and may wrap across lines.</td><td>0.495</td><td>https://doi.org/10.1234/a-very-long-reference-identifier</td><td>Raster, 1 km</td><td>2020</td></tr></table>",
  ].join("");
  const colspanOnlyGroupedHeaderTable = [
    '<table><tr><td colspan="2">Sampling context</td><td colspan="2">Land-cover fractions</td></tr>',
    '<tr><td>Site</td><td>Year</td><td>Impervious fraction</td><td>Tree fraction</td></tr>',
    '<tr><td>Site A</td><td>2019</td><td>0.31</td><td>0.42</td></tr>',
    '<tr><td>Site B</td><td>2020</td><td>0.27</td><td>0.48</td></tr></table>',
  ].join("");
  const narrowSevenColumnNumericTable = '<table><tr><th>Station</th><th>Mean</th><th>Std</th><th>Min</th><th>Max</th><th>Year</th><th>Count</th></tr>' +
    '<tr><td>Site 1</td><td>0.31</td><td>0.04</td><td>0.18</td><td>0.49</td><td>2020</td><td>48</td></tr></table>';
  const fiveColumnRegressionTable = '<table><tr><th>Variable name</th><th>OLS</th><th>SDM</th><th>Direct effect</th><th>Total effect</th></tr>' +
    '<tr><td>lnx</td><td>-0.549<sup>***</sup>(-46.681)</td><td>-0.415<sup>***</sup>(-34.398)</td><td>-0.420<sup>***</sup>(-34.468)</td><td>-0.486<sup>***</sup>(-15.289)</td></tr>' +
    '<tr><td>lnGDP</td><td>0.312<sup>***</sup>(12.091)</td><td>0.284<sup>***</sup>(10.201)</td><td>0.197<sup>***</sup>(8.450)</td><td>0.481<sup>***</sup>(15.750)</td></tr>' +
    '<tr><td>W·lnx</td><td>0.214<sup>***</sup>(8.281)</td><td>0.252<sup>***</sup>(14.001)</td><td>0.131<sup>***</sup>(5.509)</td><td>0.497<sup>***</sup>(11.209)</td></tr></table>';
  const fiveColumnNarrowNumericTable = '<table><tr><th>Station</th><th>Mean</th><th>Std</th><th>Min</th><th>Count</th></tr>' +
    '<tr><td>Site 1</td><td>0.31</td><td>0.04</td><td>0.18</td><td>48</td></tr></table>';
  const sixColumnNarrowNumericTable = '<table><tr><th>Station</th><th>Mean</th><th>Std</th><th>Min</th><th>Max</th><th>Count</th></tr>' +
    '<tr><td>Site 1</td><td>0.31</td><td>0.04</td><td>0.18</td><td>0.49</td><td>48</td></tr></table>';
  const sevenColumnNoWrapRegressionTable = '<table><tr><th>Variables</th><th>(1)</th><th>(2)</th><th>(3)</th><th>(4)</th><th>(5)</th><th>(6)</th></tr>' +
    '<tr><td>RC</td><td>-0.016 (-0.20)</td><td>-0.059 (-0.45)</td><td>-0.149* (-1.76)</td><td>-0.111 (-0.78)</td><td>0.027 (0.39)</td><td>-0.176 (-1.39)</td></tr>' +
    '<tr><td>RC*hind</td><td>0.106 (1.46)</td><td>0.252** (2.04)</td><td></td><td></td><td></td><td></td></tr>' +
    '<tr><td>sigma2_e</td><td>127.915*** (14.34)</td><td></td><td>135.077*** (14.44)</td><td></td><td>126.861*** (14.35)</td><td></td></tr></table>';
  const sixColumnCompactRegressionTable = '<table><tr><th>Variable</th><th>OLS</th><th>Direct</th><th>Indirect</th><th>Total</th><th>Spatial lag</th></tr>' +
    '<tr><td>GLRs</td><td>-0.420***(-34.468)</td><td>-0.420***(-34.468)</td><td>-0.066**(-2.306)</td><td>-0.486***(-15.289)</td><td>0.677***(46.386)</td></tr>' +
    '<tr><td>CHU</td><td>-0.704***(-9.916)</td><td>-0.368***(-3.295)</td><td>-1.071***(-7.037)</td><td>0.811</td><td>0.252***(14.001)</td></tr></table>';
  const sixColumnRegressionMarkdown = [
    '| Variable | Direct | Indirect | Total | $R^2$ | Spatial lag |',
    '| --- | --- | --- | --- | --- | --- |',
    '| GLRs | -0.420***(-34.468) | -0.066**(-2.306) | -0.486***(-15.289) | 0.811 | 0.677***(46.386) |',
    '| CHU | -0.704***(-9.916) | -0.368***(-3.295) | -1.071***(-7.037) | 0.589 | 0.252***(14.001) |'
  ].join('\n');
  const fiveColumnMathStatisticsTable = '<table><tr><th>Variables</th><th>Description</th><th>Mean</th><th>Std.</th><th>VIF</th></tr>' +
    '<tr><td>Impervious surface fraction (%)</td><td>Percentage of impervious surface area within each 1-km grid.</td><td>$27.12^a, 29.27^b$</td><td>$30.78^a, 31.26^b$</td><td>$4.90^a, 4.86^b$</td></tr>' +
    '<tr><td>Relative humidity (%)</td><td>Relative humidity at 2 m above ground level.</td><td>$43.66^a, 59.11^b$</td><td>$9.92^a, 9.90^b$</td><td>$1.64^a, 1.13^b$</td></tr></table>';
  const fiveColumnProseTable = '<table><tr><th>Item</th><th>Description</th><th>Unit</th><th>Source</th><th>Year</th></tr>' +
    '<tr><td>Water quality</td><td>Long explanatory text can wrap naturally in the description column.</td><td>Index</td><td>Survey</td><td>2020</td></tr></table>';
  const longTableCaption = '**Table 9  ' + 'Nonresidential soil concentrations and compound detection summary. '.repeat(8) + '**';
  const fiveColumnRegressionMarkdown = [
    '| Variable name | OLS | SDM | Direct effect | Total effect |',
    '| --- | --- | --- | --- | --- |',
    '| lnx | -0.549***(-46.681) | -0.415***(-34.398) | -0.420***(-34.468) | -0.486***(-15.289) |',
    '| lnGDP | 0.312***(12.091) | 0.284***(10.201) | 0.197***(8.450) | 0.481***(15.750) |',
    '| W·lnx | 0.214***(8.281) | 0.252***(14.001) | 0.131***(5.509) | 0.497***(11.209) |'
  ].join('\n');
  const longCompoundSixColumnTable = '<table><tr><th>Analyte</th><th>Detection# [%]</th><th>Mean[sd]</th><th>Geometricmean[GSD][ng/kg]</th><th>Median[min, max]</th><th>Detection</th></tr>' +
    '<tr><td>Dibenz[a,h]anthracene</td><td>[14.3][0.0021, 1.33]</td><td>Nonresidential</td><td>8.971E-05</td><td>Control</td><td>[11.4][0.111, 5.5]</td></tr></table>';
  const longScientificSevenColumnTable = '<table><tr>' + [
    'HydroxychlorinatedCongener', 'FractionalUrbanMorphology', 'ConcentrationMicrogramsPerKilogram',
    'ResidentialExposureClassification', 'NonresidentialSamplingMatrix', 'ToxicEquivalencyAdjustment',
    'LongitudinalFloodRedistributionMetric'
  ].map((label) => `<th>${label}</th>`).join('') + '</tr><tr>' +
    ['2,3,4,6,7,8-HxCDF', '0.318', '0.42', 'Residential', 'Soil', '0.0001', '2020'].map((value) => `<td>${value}</td>`).join('') +
    '</tr></table>';
  const numericSevenColumnMarkdown = [
    '| Station | Mean | Std | Min | Max | Year | Count |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| Site 1 | 0.31 | 0.04 | 0.18 | 0.49 | 2020 | 48 |'
  ].join('\n');
  const scientificSevenColumnMarkdown = [
    '| HydroxychlorinatedCongener | FractionalUrbanMorphology | ConcentrationMicrogramsPerKilogram | ResidentialExposureClassification | NonresidentialSamplingMatrix | ToxicEquivalencyAdjustment | LongitudinalFloodRedistributionMetric |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| 2,3,4,6,7,8-HxCDF | 0.318 | 0.42 | Residential | Soil | 0.0001 | 2020 |'
  ].join('\n');
  assert.equal(inferHtmlTableHeaderRows(colspanOnlyGroupedHeaderTable), 2,
    'all-colspan group headers with matching scientific leaf labels and later numeric rows must infer both header rows');
  assert.equal(tableNeedsLandscape(narrowSevenColumnNumericTable), false,
    'ordinary six/seven-column numeric tables must remain portrait');
  assert.equal(tableNeedsLandscape(sixColumnNarrowNumericTable), false,
    'ordinary six-column numeric tables must remain portrait');
  assert.equal(tableNeedsLandscape(sevenColumnNoWrapRegressionTable), true,
    'spaced numeric estimates in seven-column regression tables must be sized as unbreakable cells');
  assert.equal(tableNeedsLandscape(sixColumnCompactRegressionTable), true,
    'coefficient/t-statistic tokens in six-column regression tables must exceed the portrait safety margin');
  assert.equal(tableNeedsLandscape(sixColumnRegressionMarkdown.split('\n').filter((line) => !/^\|\s*---/.test(line)).map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()))), true,
    'six-column Markdown regression tables must use whole coefficient/t-statistic widths');
  assert.equal(tableNeedsLandscape(fiveColumnMathStatisticsTable), true,
    'five-column tables with three unbreakable numeric math-result columns must use landscape');
  assert.equal(tableNeedsLandscape(fiveColumnProseTable), false,
    'ordinary five-column descriptive tables must remain portrait');
  assert.equal(tableNeedsLandscape(fiveColumnRegressionTable), true,
    'five-column coefficient tables with unbreakable estimates and t-statistics must use landscape');
  assert.equal(tableNeedsLandscape(fiveColumnNarrowNumericTable), false,
    'narrow five-column numeric tables must remain portrait');
  assert.equal(tableNeedsLandscape(longCompoundSixColumnTable), true,
    'six-column scientific tables with long compound names and dense statistics must use landscape');
  assert.equal(tableNeedsLandscape(longScientificSevenColumnTable), true,
    'long scientific field names that exceed portrait intrinsic width must use landscape');
  assert.equal(tableNeedsLandscape('<table><tr><td>LongUnbreakableScientificIdentifierThatNeedsWrapping</td><td>Short value</td><td>0.4</td></tr></table>'), false,
    'two-to-five-column prose tables must not be rotated solely for long text');
  assert.equal(tableNeedsLandscape(Array.from({ length: 17 }, (_, i) => `column${i + 1}`)
    .map((_, row) => Array.from({ length: 17 }, (_, column) => row === 0 ? `Field ${column + 1}` : String(column + 0.125)))), true,
    'seventeen-column tables must use landscape even when values are short');
  const colspanOnlyHtml = renderMarkdown(colspanOnlyGroupedHeaderTable);
  assert.match(colspanOnlyHtml, /<thead><tr><th colspan="2">Sampling context<\/th><th colspan="2">Land-cover fractions<\/th><\/tr><tr><th>Site<\/th><th>Year<\/th><th>Impervious fraction<\/th><th>Tree fraction<\/th><\/tr><\/thead>/,
    'inferred colspan-only headers must preserve the source merge structure');
  assert.match(renderMarkdown(longScientificSevenColumnTable), /class="wide-table-page"[\s\S]*class="table-wide"/,
    'scientific seven-column tables that exceed portrait width must receive a landscape print wrapper');
  assert.match(renderMarkdown(fiveColumnRegressionTable), /class="wide-table-page"[\s\S]*class="table-wide"/,
    'numeric-dominant five-column HTML regression tables near the width limit must be landscape');
  assert.match(renderMarkdown(sevenColumnNoWrapRegressionTable), /class="wide-table-page"[\s\S]*class="table-wide"/,
    'seven-column HTML regression tables must account for numeric nowrap cells');
  assert.match(renderMarkdown(sixColumnRegressionMarkdown), /class="wide-table-page"[\s\S]*class="table-wide"/,
    'six-column Markdown regression tables must share the HTML landscape decision');
  assert.match(renderMarkdown(fiveColumnMathStatisticsTable), /class="wide-table-page"[\s\S]*class="table-wide"/,
    'five-column math-statistics HTML tables must account for inline KaTeX nowrap spans');
  const longCaptionHtml = renderMarkdown([longTableCaption, wideTable].join('\n\n'));
  assert.match(longCaptionHtml, /<div class="wide-table-page"><p class="caption"><strong>Table 9[\s\S]*?<\/strong><\/p><div class="table-container"><table class="table-compact table-wide"/,
    'a long bold table caption immediately before a wide table must travel with that table');
  assert.match(renderMarkdown(fiveColumnRegressionMarkdown), /class="wide-table-page"[\s\S]*class="table-wide"/,
    'numeric-dominant five-column Markdown regression tables must use the same landscape rule');
  assert.doesNotMatch(renderMarkdown(narrowSevenColumnNumericTable), /class="wide-table-page"/,
    'ordinary numeric seven-column tables must stay in the portrait flow');
  assert.doesNotMatch(renderMarkdown(numericSevenColumnMarkdown), /class="wide-table-page"/,
    'the Markdown-table path must use the same portrait decision');
  assert.match(renderMarkdown(scientificSevenColumnMarkdown), /class="wide-table-page"[\s\S]*class="table-wide"/,
    'the Markdown-table path must use the same scientific landscape decision');
  const eceExplanation = "CSDI, ID is the normalized number of freezing days per year, FD is the normalized number of frost days per year,and CSDI is the normalized number of continuous cold days per year.";
  const eceTable = [
    "<table><tr><td>Category</td><td>Indicator</td><td>Description and calculation method</td><td>Weights</td><td>Source</td><td>Format and resolution</td><td>Time</td></tr>",
    `<tr><td>Natural environmental costs</td><td>Extreme climate exposure (ECE)</td><td>$\\text{ECE} = \\text{ID} + \\text{FD} + \\text{${eceExplanation}}$</td><td>0.296</td><td>doi:https://doi.org/10.3974/geodb.2024.05.06.V1</td><td>Raster, 0.25°</td><td>2020</td></tr></table>`,
  ].join("");
  assert.equal(splitLongTextMath(`\\frac{1+\\text{${eceExplanation}}}{2}`), null,
    "long text nested in a fraction must remain inside the original formula");
  assert.equal(splitLongTextMath(`\\sqrt{\\text{${eceExplanation}}}`), null,
    "long text nested in a root must remain inside the original formula");

  const splitFigureMarkdown = [
    "![Fig4 first](images/fig4-first.png)",
    '<table><tr><td>R</td><td>0.82</td></tr></table>',
    "Fig. 4. Figure four caption.",
    "![Fig5 first](images/fig5-first.png)",
    "Fig. 5. Figure five caption.",
  ].join("\n\n");
  const bondedSplitFigure = bondFiguresAndCaptions(
    normalizeMarkdownTables(isolateBlockElements(splitFigureMarkdown))
  );
  const figureOrder = [
    "images/fig4-first.png",
    "<table>",
    "**Fig. 4. Figure four caption.**",
    "images/fig5-first.png",
    "**Fig. 5. Figure five caption.**",
  ].map((marker) => bondedSplitFigure.indexOf(marker));
  assert.ok(figureOrder.every((index) => index >= 0) && figureOrder.every((index, i) => i === 0 || figureOrder[i - 1] < index),
    "a figure caption after its in-figure table must stay with the preceding group, ahead of the next figure");
  const reversedCaption = bondFiguresAndCaptions("Fig. 7. Reversed source order.\n\n![Fig7](images/fig7.png)");
  assert.ok(reversedCaption.indexOf("images/fig7.png") < reversedCaption.indexOf("**Fig. 7. Reversed source order.**"),
    "caption-before-image source order must continue rendering image before caption");

  const roleImage = `data:image/png;base64,${png(8, 4).toString('base64')}`;
  const formulaRoleMarkdown = [
    `![公式](${roleImage})`,
    `![Equation](${roleImage})`,
    `![图](${roleImage})`,
    'Figure 1. Comparison of two methods with the independent measured test results.'
  ].join('\n\n');
  const formulaRoleBonded = bondFiguresAndCaptions(formulaRoleMarkdown);
  const formulaRoleHtml = renderMarkdown(formulaRoleBonded);
  const formulaRoleFigures = formulaRoleHtml.match(/<figure class="figure">[\s\S]*?<\/figure>/g) || [];
  assert.equal(formulaRoleFigures.length, 1,
    'formula crops must remain outside figure grouping while the real figure still binds to Figure 1');
  assert.equal((formulaRoleFigures[0].match(/<img\b/g) || []).length, 1);
  assert.match(formulaRoleFigures[0], /alt="图"/);
  assert.doesNotMatch(formulaRoleFigures[0], /alt="公式"|alt="equation"/);
  const formulaRoleOutsideFigure = formulaRoleHtml.replace(formulaRoleFigures[0], '');
  assert.equal((formulaRoleOutsideFigure.match(/<p class="img-container(?:\s|\")/g) || []).length, 2,
    'each Markdown formula image must keep its own standalone image paragraph');

  const embeddedFormulaRole = bondFiguresAndCaptions([
    `<img alt="equation" src="${roleImage}">`,
    `![Figure](${roleImage})`,
    'Figure 2. A real figure after an embedded equation crop.'
  ].join('\n\n'));
  const embeddedFormulaRoleHtml = renderMarkdown(embeddedFormulaRole);
  const embeddedFormulaFigure = embeddedFormulaRoleHtml.match(/<figure class="figure">[\s\S]*?<\/figure>/)?.[0] || '';
  assert.equal((embeddedFormulaFigure.match(/<img\b/g) || []).length, 1);
  assert.match(embeddedFormulaFigure, /alt="Figure"/);
  assert.doesNotMatch(embeddedFormulaFigure, /alt="equation"/,
    'an already-embedded HTML equation crop must remain outside the following figure group');

  const formulaRoleDocx = unzip(await markdownToDocx(formulaRoleBonded))
    .find(entry => entry.name === 'word/document.xml').data.toString('utf8');
  const formulaRoleParagraphs = formulaRoleDocx.match(/<w:p\b[\s\S]*?<\/w:p>/g) || [];
  const formulaRoleDrawingIndices = formulaRoleParagraphs
    .map((paragraph, index) => paragraph.includes('<w:drawing>') ? index : -1)
    .filter(index => index >= 0);
  assert.equal(formulaRoleDrawingIndices.length, 3,
    'DOCX must keep both formula crops and the actual figure as three separate image paragraphs');
  assert.ok(formulaRoleDrawingIndices.every(index => (formulaRoleParagraphs[index].match(/<w:drawing>/g) || []).length === 1));
  const formulaRoleCaptionIndex = formulaRoleParagraphs.findIndex(paragraph =>
    paragraph.includes('Figure 1. Comparison of two methods')
  );
  assert.ok(formulaRoleCaptionIndex > formulaRoleDrawingIndices[2],
    'the Figure 1 caption must follow the actual figure image, after both independent formulas');

  const ordinarySubfigures = bondFiguresAndCaptions([
    `![Panel (a)](${roleImage})`, `![Panel (b)](${roleImage})`,
    'Figure 2. Two ordinary subfigures remain grouped.'
  ].join('\n\n'));
  const ordinarySubfigureHtml = renderMarkdown(ordinarySubfigures);
  const ordinaryFigure = ordinarySubfigureHtml.match(/<figure class="figure">[\s\S]*?<\/figure>/)?.[0] || '';
  assert.equal((ordinaryFigure.match(/<img\b/g) || []).length, 2,
    'ordinary (a)/(b) subfigures must continue to group with their figure caption');
  assert.match(ordinaryFigure, /figure-row/);

  const md = [
    "# 自包含导出测试",
    "",
    "中文正文与公式 $E=mc^2$。",
    "干沉降通量单位 $\\mathsf { \\mu g } \\cdot \\mathsf { m } ^ { - 2 } \\cdot \\mathsf { h } ^ { - 1 }$。",
    "",
    "![横图](images/wide.png)",
    "",
    "![外链图](https://tracker.example.test/pixel.png)",
    "",
    '<img alt="原生图" src="images/tall.png">',
    "",
    "![引用图][figure-tall]",
    "[figure-tall]: images/tall.png",
    "",
    "| 列一 | 图示 | 列二 |",
    "| --- | --- | --- |",
    "| A | ![表格图](images/wide.png) | left\\|right |",
    "",
    '<table><tr><th rowspan="2">合并</th><td>一</td></tr><tr><td>二</td></tr></table>',
    "",
    rowspanNumericDataTable,
    "",
    wideTable,
    "",
    multiHeaderTable,
    "",
    "![长图注图](images/tall.png)",
    "",
    longCaption,
    "",
    "## Table 3",
    "",
    inferredHeaderTable,
    "",
    personnelOccupancyHeaderTable,
    "",
    componentMaterialHeaderTable,
    "",
    numericFirstRowTable,
    "",
    sevenColumnTextTable,
    "",
    eceTable,
    "",
    "## 参考文献",
    "",
    "[1] 完整参考文献条目。",
  ].join("\n");
  const segments = splitMarkdown(md, { maxTokens: 1200 });
  const translations = new Map(
    segments.filter((s) => s.translatable).map((s) => [s.id, s.content]),
  );
  const pendingPdf = {};
  const wide = png(8, 2);
  const tall = png(2, 8);
  const result = await exportResults({
    outDir: fixture,
    baseName: "自包含导出测试",
    segments,
    translations,
    images: [
      { name: "wide.png", data: wide },
      { name: "tall.png", data: tall },
    ],
    outputConfig: {
      formats: ["md", "html", "docx", "pdf"],
      content: "bilingual",
      renderMath: true,
    },
    pendingPdf,
  });

  const names = result.files.map((f) => path.basename(f.path));
  assert.deepEqual(
    new Set(names),
    new Set([
      "自包含导出测试.md",
      "自包含导出测试.html",
      "自包含导出测试.docx",
      "自包含导出测试.pdf",
    ]),
  );
  assert.equal(fs.existsSync(path.join(fixture, "meta.json")), false);
  assert.equal(fs.existsSync(path.join(fixture, "images")), false);

  const outMd = await fsp.readFile(
    path.join(fixture, "自包含导出测试.md"),
    "utf8",
  );
  const outHtml = await fsp.readFile(
    path.join(fixture, "自包含导出测试.html"),
    "utf8",
  );
  assert.match(outMd, /data:image\/png;base64,/);
  assert.match(outHtml, /data:image\/png;base64,/);
  assert.match(outHtml, /class="katex/);
  assert.match(outHtml, /rowspan="2"/);
  assert.equal((outHtml.match(/<img\b/g) || []).length, 6);
  const imageTableRow = outHtml.match(/<tr><td>A<\/td>[\s\S]*?<\/tr>/);
  assert.ok(imageTableRow, "Markdown table row with an image must stay in the table");
  assert.equal((imageTableRow[0].match(/<td>/g) || []).length, 3);
  assert.match(imageTableRow[0], /<img src="data:image\/png;base64,/);
  assert.match(imageTableRow[0], /<td>left\|right<\/td>/);
  assert.match(outHtml, /<table class="table-compact table-wide">/);
  assert.match(outHtml, /<td class="numeric">0\.1234567890123<\/td>/);
  assert.match(outHtml, /<td class="long-url">https:\/\/doi\.org/);
  assert.match(outHtml, /class="caption"><strong>Figure 10\./);
  assert.match(outHtml, /<figure class="figure"><p class="img-container[\s\S]*class="caption"><strong>Figure 10\./);
  assert.match(outHtml, /<thead><tr><th rowspan="2">地点<\/th>[\s\S]*?<\/tr><tr><th>均值<\/th><th>标准差<\/th><\/tr><\/thead>/);
  assert.match(outHtml, /th, td \{[^}]*overflow-wrap: anywhere;/);
  assert.match(outHtml, /\.wide-table-page \{ width: 265mm; max-width: 265mm; margin-left: auto;/,
    'wide wrappers must expose the landscape content width to layout auditing and scrolling');
  assert.match(outHtml, /\.wide-table-page \{ page: wide-table; \}/,
    'wide print wrappers must use the landscape page box');
  assert.match(outHtml, /\.wide-table-page \.table-ultra-compact \{ font-size: 8pt; line-height: 1\.25; \}/,
    'ultra-wide print tables must respect the readable eight-point minimum');
  assert.match(outHtml, /td\.numeric, th\.numeric \{ white-space: nowrap; \}/);
  assert.match(outHtml, /thead \{ display: table-header-group;[^}]*page-break-inside: avoid;/);
  assert.match(outHtml, /\.caption \+ \.table-container \{ break-before: avoid; page-break-before: avoid; \}/);
  assert.match(outHtml, /<h3 class="caption">Table 3<\/h3>/);
  assert.match(outHtml, /<thead><tr><th rowspan="2">Location<\/th><th colspan="2">Indicator<\/th><\/tr><tr><th>Mean<\/th><th>Standard deviation<\/th><\/tr><\/thead>/);
  assert.match(outHtml, /<th rowspan="2">类型<\/th><th>A<\/th>[\s\S]*?<td class="numeric">2\.5<\/td>/,
    "rowspan alone must not convert a numeric data row into a second header row");
  assert.match(outHtml, /<thead><tr><th>Categories<\/th><th colspan="2">Personnel occupancy period<\/th><\/tr><\/thead>/,
    "Table 3 td-only personnel occupancy labels must be inferred as a header");
  assert.match(outHtml, /<thead><tr><th>类别<\/th><th>部件<\/th><th>材料<\/th><th>U\(W\/m2K\)<\/th><\/tr><\/thead>/,
    "Table 4 td-only component/material labels must be inferred as a header");
  assert.match(outHtml, /<table(?: class="[^"]*")?><tr><td class="numeric">0\.25<\/td><td class="numeric">0\.296<\/td><\/tr>/,
    "numeric first rows must not be inferred as headers");
  assert.match(outHtml, /<thead><tr><th>Category<\/th><th>Indicator<\/th><th>Description and calculation method<\/th><th>Weights<\/th><th>Source<\/th><th>Format and resolution<\/th><th>Time<\/th><\/tr><\/thead>/,
    "seven-column td labels must become a repeating header without fixed table layout");
  assert.match(outHtml, /<td>Biodiversityvalue<\/td><td>LandscapeIndicatorWithLongEnglishName<\/td>/,
    "long ordinary English cell text must be preserved for anywhere wrapping");
  assert.match(outHtml, /class="table-math-text">, ID is the normalized number of freezing days per year, FD is the normalized number of frost days per year,and CSDI is the normalized number of continuous cold days per year\.<\/span>/);
  assert.match(outMd, /完整参考文献条目/);
  assert.ok(outMd.includes(eceExplanation), "display reflow must leave the exported Markdown body unchanged");
  assert.match(outHtml, /__pptorPrepareTableBlocksForPrint/,
    'standalone HTML must recompute small-table page breaks at print time');
  assert.match(outHtml, /script-src 'nonce-[^']+'/,
    'the inline page-break helper must be allowed only by its document nonce');
  assert.doesNotMatch(outHtml, /cdn\.jsdelivr|<script\s+src\s*=\s*["']https?:|<link\b[^>]*href\s*=\s*["']https?:/i,
    'self-contained HTML must not load scripts or stylesheets from the network');
  assert.doesNotMatch(outMd, /tracker\.example\.test/i);
  assert.doesNotMatch(outHtml, /tracker\.example\.test/i);

  const docx = await fsp.readFile(path.join(fixture, "自包含导出测试.docx"));
  const entries = unzip(docx);
  assert.ok(entries.some((e) => /^word\/document\.xml$/.test(e.name)));
  assert.ok(
    entries.some((e) => /^word\/media\//.test(e.name)),
    "DOCX must contain embedded media",
  );
  const documentXml = entries
    .find((e) => e.name === "word/document.xml")
    .data.toString("utf8");
  assert.equal((documentXml.match(/<a:blip /g) || []).length, 6);
  assert.match(documentXml, /参考文献/);
  assert.match(documentXml, /rowSpan|gridSpan|合并|一/);
  assert.match(documentXml, /left\|right/);
  const exportedTables = documentXml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g) || [];
  const markdownImageTable = exportedTables.find((table) => table.includes("列一") && table.includes("left|right"));
  assert.ok(markdownImageTable, "DOCX must preserve the Markdown table row with escaped pipe and image");
  assert.equal((markdownImageTable.match(/<w:tc>/g) || []).length, 6);
  assert.equal((markdownImageTable.match(/<a:blip /g) || []).length, 1);
  const wideWordTable = exportedTables.find((table) => table.includes("Column 1") && table.includes("-104.7672"));
  assert.ok(wideWordTable, "DOCX must contain the wide numeric table");
  assert.match(wideWordTable, /<w:noWrap\/>/);
  assert.match(wideWordTable, /<w:sz w:val="16"\/>/);
  assert.match(wideWordTable, /<w:tcMar>/);
  const narrowNumericDocx = await markdownToDocx(
    '<table><tr><th>纬度</th><th>经度</th></tr><tr><td>27.1632</td><td>-104.7672</td></tr></table>',
  );
  const narrowNumericXml = unzip(narrowNumericDocx).find((entry) => entry.name === "word/document.xml").data.toString("utf8");
  const narrowLongitudeCell = (narrowNumericXml.match(/<w:tc>[\s\S]*?-104\.7672[\s\S]*?<\/w:tc>/) || [])[0];
  assert.ok(narrowLongitudeCell, "DOCX must contain the narrow numeric table cell");
  assert.match(narrowLongitudeCell, /<w:noWrap\/>/);
  assert.doesNotMatch(narrowLongitudeCell, /<w:sz w:val="16"\/>|<w:tcMar>/);
  const multiHeaderDocxTable = exportedTables.find((table) => table.includes("地点") && table.includes("标准差"));
  assert.ok(multiHeaderDocxTable, "DOCX must contain the multi-row HTML table");
  assert.equal((multiHeaderDocxTable.match(/<w:tblHeader\s*\/>/g) || []).length, 2);
  const inferredHeaderDocxTable = exportedTables.find((table) => table.includes("Location") && table.includes("Standard deviation"));
  assert.ok(inferredHeaderDocxTable, "DOCX must contain the inferred td-only multi-row header table");
  assert.equal((inferredHeaderDocxTable.match(/<w:tblHeader\s*\/>/g) || []).length, 2);
  const colspanOnlyHeaderDocx = unzip(await markdownToDocx(colspanOnlyGroupedHeaderTable))
    .find((entry) => entry.name === "word/document.xml").data.toString("utf8");
  assert.equal((colspanOnlyHeaderDocx.match(/<w:tblHeader\s*\/>/g) || []).length, 2,
    'DOCX must repeat both rows of a colspan-only inferred header');
  const numericSevenColumnDocx = unzip(await markdownToDocx(numericSevenColumnMarkdown))
    .find((entry) => entry.name === "word/document.xml").data.toString("utf8");
  assert.doesNotMatch(numericSevenColumnDocx, /w:orient="landscape"/,
    'ordinary seven-column numeric DOCX tables must keep portrait orientation');
  const fiveColumnRegressionDocx = unzip(await markdownToDocx(fiveColumnRegressionTable))
    .find((entry) => entry.name === "word/document.xml").data.toString("utf8");
  assert.match(fiveColumnRegressionDocx, /w:orient="landscape"/,
    'five-column coefficient tables must use landscape in DOCX as in HTML');
  const fiveColumnRegressionMarkdownDocx = unzip(await markdownToDocx(fiveColumnRegressionMarkdown))
    .find((entry) => entry.name === "word/document.xml").data.toString("utf8");
  assert.match(fiveColumnRegressionMarkdownDocx, /w:orient="landscape"/,
    'five-column Markdown regression tables must also use landscape in DOCX');
  const narrowFiveColumnDocx = unzip(await markdownToDocx(fiveColumnNarrowNumericTable))
    .find((entry) => entry.name === "word/document.xml").data.toString("utf8");
  assert.doesNotMatch(narrowFiveColumnDocx, /w:orient="landscape"/,
    'short five-column numeric tables must remain portrait in DOCX');
  const sixColumnRegressionDocx = unzip(await markdownToDocx(sixColumnCompactRegressionTable))
    .find((entry) => entry.name === "word/document.xml").data.toString("utf8");
  assert.match(sixColumnRegressionDocx, /w:orient="landscape"/);
  const sixColumnRegressionMarkdownDocx = unzip(await markdownToDocx(sixColumnRegressionMarkdown))
    .find((entry) => entry.name === "word/document.xml").data.toString("utf8");
  assert.match(sixColumnRegressionMarkdownDocx, /w:orient="landscape"/);
  const fiveColumnMathDocx = unzip(await markdownToDocx(fiveColumnMathStatisticsTable))
    .find((entry) => entry.name === "word/document.xml").data.toString("utf8");
  assert.match(fiveColumnMathDocx, /w:orient="landscape"/);
  const sixColumnNumericDocx = unzip(await markdownToDocx(sixColumnNarrowNumericTable))
    .find((entry) => entry.name === "word/document.xml").data.toString("utf8");
  assert.doesNotMatch(sixColumnNumericDocx, /w:orient="landscape"/);
  const scientificSevenColumnDocx = unzip(await markdownToDocx(scientificSevenColumnMarkdown))
    .find((entry) => entry.name === "word/document.xml").data.toString("utf8");
  assert.match(scientificSevenColumnDocx, /w:orient="landscape"/,
    'wide scientific seven-column DOCX tables must use landscape orientation');
  const personnelOccupancyDocxTable = exportedTables.find((table) => table.includes("Categories") && table.includes("Personnel occupancy period"));
  assert.ok(personnelOccupancyDocxTable, "DOCX must contain the inferred personnel/occupancy header");
  const personnelHeaderRow = (personnelOccupancyDocxTable.match(/<w:tr>[\s\S]*?<\/w:tr>/g) || []).find((row) => /<w:tblHeader\s*\/>/.test(row));
  assert.ok(personnelHeaderRow, "the personnel/occupancy row must repeat as a table header");
  assert.match(personnelHeaderRow, /<w:cantSplit\s*\/>/, "the Table 3 header row must not split across pages");
  const componentMaterialDocxTable = exportedTables.find((table) => table.includes("类别") && table.includes("部件") && table.includes("材料"));
  assert.ok(componentMaterialDocxTable, "DOCX must contain the inferred component/material header");
  const componentHeaderRow = (componentMaterialDocxTable.match(/<w:tr>[\s\S]*?<\/w:tr>/g) || []).find((row) => /<w:tblHeader\s*\/>/.test(row));
  assert.ok(componentHeaderRow, "the component/material row must repeat as a table header");
  assert.match(componentHeaderRow, /<w:cantSplit\s*\/>/, "the Table 4 header row must not split across pages");
  const numericFirstRowDocxTable = exportedTables.find((table) => table.includes("0.25") && table.includes("0.33"));
  assert.ok(numericFirstRowDocxTable, "DOCX must retain the numeric-only table");
  assert.doesNotMatch(numericFirstRowDocxTable, /<w:tblHeader\s*\/>/,
    "numeric first rows must not be inferred as headers");
  const sevenColumnDocxTable = exportedTables.find((table) => table.includes("Biodiversityvalue") && table.includes("LandscapeIndicatorWithLongEnglishName"));
  assert.ok(sevenColumnDocxTable, "DOCX must retain the seven-column long-English table");
  assert.equal((sevenColumnDocxTable.match(/<w:tblHeader\s*\/>/g) || []).length, 1);
  const eceDocxTable = exportedTables.find((table) => table.includes("CSDI") && table.includes("0.296"));
  assert.ok(eceDocxTable, "DOCX must retain the ECE table row");
  const eceMathBlocks = eceDocxTable.match(/<m:oMath>[\s\S]*?<\/m:oMath>/g) || [];
  assert.ok(eceMathBlocks.some((block) => block.includes("CSDI")), "the core ECE formula must remain OMML math");
  assert.doesNotMatch(eceMathBlocks.join(""), /ID is the normalized number/,
    "long explanatory text must not remain inside an unbreakable OMML math run");
  assert.match(eceDocxTable, /ID is the normalized number of freezing days per year/);
  assert.match(eceDocxTable, /per year,and CSDI is the normalized number of continuous cold days per year\./,
    "the full explanation and its values must remain in the Word cell");
  const tableCaptionParagraph = (documentXml.match(/<w:p>[\s\S]*?<w:t[^>]*>Table 3<\/w:t>[\s\S]*?<\/w:p>/) || [])[0];
  assert.ok(tableCaptionParagraph, "the table title must remain a heading paragraph");
  assert.match(tableCaptionParagraph, /<w:keepNext\s*\/>/,
    "a table heading must stay with the following table header");
  assert.match(documentXml, /Figure 10\./);

  const separateTables = await markdownToDocx(
    '<table><tr><td>First</td></tr></table>\n<table><tr><td>Second</td></tr></table>',
  );
  const separateXml = unzip(separateTables).find((entry) => entry.name === "word/document.xml").data.toString("utf8");
  const tableEnds = [...separateXml.matchAll(/<\/w:tbl>/g)];
  const secondTableStart = separateXml.indexOf("<w:tbl>", tableEnds[0].index + tableEnds[0][0].length);
  assert.equal(tableEnds.length, 2);
  assert.match(separateXml.slice(tableEnds[0].index + tableEnds[0][0].length, secondTableStart), /<w:p(?:\s|\/|>)/);

  const mathBlocks = documentXml.match(/<m:oMath>[\s\S]*?<\/m:oMath>/g) || [];
  assert.ok(mathBlocks.length >= 1, 'DOCX must contain math');
  assert.ok(
    mathBlocks.every((m) => !/undefined/.test(m)),
    'math runs must not contain undefined',
  );
  assert.match(documentXml, /<m:t>E=mc<\/m:t>/);
  const unitMathBlock = mathBlocks.find((block) => block.includes("μg") && block.includes("- 2") && block.includes("- 1"));
  assert.ok(unitMathBlock, "DOCX must preserve the mathsf unit and both powers");
  assert.doesNotMatch(unitMathBlock, /mathsf/);
  assert.match(unitMathBlock, /<m:t>μg ·<\/m:t>/);
  const unitPowers = unitMathBlock.match(/<m:sSup>[\s\S]*?<\/m:sSup>/g) || [];
  assert.equal(unitPowers.length, 2);
  assert.match(unitPowers[0], /<m:e><m:r><m:t>m<\/m:t><\/m:r><\/m:e><m:sup><m:r><m:t>- 2<\/m:t>/);
  assert.match(unitPowers[1], /<m:e><m:r><m:t>h<\/m:t><\/m:r><\/m:e><m:sup><m:r><m:t>- 1<\/m:t>/);

  const unbracedMathsf = await markdownToDocx("$\\mathsf \\mu g$");
  const unbracedMathXml = unzip(unbracedMathsf).find((entry) => entry.name === "word/document.xml").data.toString("utf8");
  assert.doesNotMatch(unbracedMathXml, /mathsf/);
  assert.match(unbracedMathXml, /<m:t>μg<\/m:t>/);

  const missingRes = inlineMarkdownImages("![缺图](images/not-found.png)", []);
  assert.match(String(missingRes), /data:image\/png;base64/);
  assert.ok(Array.isArray(missingRes.missing) && missingRes.missing.includes('images/not-found.png'));

  await assert.rejects(
    markdownToDocx(
      "![WebP](data:image/webp;base64,UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoEAAIAAUAmJaACdLoB+AADsAD+8Bvf/1wH5wH5wH8WP/zYFc1z7mgA)",
    ),
    /Electron 图片解码能力|DOCX 图片转换失败/,
  );

  const landscapeFixture = '# 正文标题\n\n表前正文。\n\nTable 1. Wide measurements\n\n<table><tr>' +
    Array.from({ length: 17 }, (_, i) => `<th>Parameter ${i}</th>`).join('') + '</tr>' +
    Array.from({ length: 30 }, (_, row) => '<tr>' + Array.from({ length: 17 }, (_, i) => `<td>${row + i + .125}</td>`).join('') + '</tr>').join('') +
    '</table>\n\n表后正文。';
  const wideXml = unzip(await markdownToDocx(landscapeFixture)).find(entry => entry.name === 'word/document.xml').data.toString('utf8');
  assert.equal((wideXml.match(/w:orient="landscape"/g) || []).length, 1);
  assert.equal((wideXml.match(/w:orient="portrait"/g) || []).length, 2);
  assert.equal((wideXml.match(/<w:tbl>/g) || []).length, 1);
  assert.equal((wideXml.match(/<w:tblHeader\s*\/>/g) || []).length, 1,
    'a long 17-column DOCX table must repeat its header across pages');
  assert.match(wideXml, /<w:sz w:val="16"\/>/,
    'seventeen-column DOCX tables must respect the readable eight-point minimum');
  const wideRows = wideXml.match(/<w:tr>[\s\S]*?<\/w:tr>/g) || [];
  assert.ok(wideRows.length > 8);
  assert.match(wideRows[0], /<w:cantSplit\s*\/>/);
  assert.doesNotMatch(wideRows[1], /<w:cantSplit\s*\/>/,
    'long tables may flow across pages instead of forcing every body row intact');
  const wideHtml = renderMarkdown(landscapeFixture);
  assert.match(wideHtml, /<div class="wide-table-page"><p class="caption">[\s\S]*?<table class="table-compact table-wide(?: table-ultra-compact)?"/);
  assert.match(wideHtml, /表后正文/);
  assert.match(wideHtml, /class="table-compact table-wide table-ultra-compact"/,
    'seventeen-column tables must receive the ultra-compact print class');
  console.log(`export-regression passed: ${fixture}`);
}

main().catch((err) => {
  console.error(`export-regression failed: ${err.stack || err}`);
  process.exitCode = 1;
});
