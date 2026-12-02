'use strict';
const assert = require('node:assert/strict');
const { extractMarkdownFromHtml, extractMarkdownFromDocx } = require('../src/main/core/extract');
const { renderMarkdown, buildHtmlDocument } = require('../src/main/core/markdown');
const { markdownToDocx } = require('../src/main/core/docx');
const { unzip } = require('../src/main/core/zip');

(async () => {
  const source = '# 恢复测试\n\nFormula $x_i^2=3$.\n\n$$\\frac{a}{b}<1$$\n\n' +
    '<table><tr><th rowspan="2">类型</th><th>A</th></tr><tr><td>2.5</td></tr></table>\n\n' +
    'After the table &amp; conclusion.';
  const html = buildHtmlDocument({ title: '恢复测试', bodyHtml: renderMarkdown(source, { renderMath: true }), renderMath: true });
  const recovered = extractMarkdownFromHtml(html);
  assert.equal((recovered.match(/x_i\^2=3/g) || []).length, 1);
  assert.match(recovered, /\$x_i\^2=3\$/);
  assert.match(recovered, /\$\$\\frac\{a\}\{b\}<1\$\$/);
  assert.match(recovered, /<table\b/);
  assert.match(recovered, /rowspan="2"/);
  assert.match(recovered, /<td\b[^>]*>2\.5<\/td>/);
  assert.match(recovered, /After the table & conclusion\./);
  assert.doesNotMatch(recovered, /katex|\uE100|\uE101/);
  const rerendered = renderMarkdown(recovered, { renderMath: true });
  assert.match(rerendered, /<table\b/);
  assert.equal((rerendered.match(/encoding="application\/x-tex"/g) || []).length, 2);
  const word = await markdownToDocx(recovered, { title: '恢复测试' });
  const xml = unzip(word).find(e => e.name === 'word/document.xml').data.toString('utf8');
  assert.match(xml, /<w:tbl>/);
  assert.match(xml, /2\.5/);
  assert.match(xml, /<m:oMath[> ]/);
  const fromWord = extractMarkdownFromDocx(word);
  assert.match(fromWord, /\{x\}_\{i\}/);
  assert.match(fromWord, /\\frac\{a\}\{b\}<1/);
  assert.match(fromWord, /\| 类型 \| A \|\n\| --- \| --- \|/);
  assert.match(fromWord, /2\.5/);
  const merged = await markdownToDocx('<table><tr><th colspan="2">Merged</th><th>C</th></tr><tr><td>A</td><td>B</td><td>C</td></tr></table>');
  assert.match(extractMarkdownFromDocx(merged), /\| Merged \|  \| C \|/);
  const { Document, Packer, Paragraph, TextRun, ImageRun } = require('docx');
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=', 'base64');
  const inlineImage = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph({ children: [new TextRun('Before'), new ImageRun({ data: image, type: 'png', transformation: { width: 10, height: 10 } }), new TextRun('After')] })] }] }));
  assert.match(extractMarkdownFromDocx(inlineImage), /Before.*!\[图片\].*After/);
  console.log('Recovery regression passed: HTML -> Markdown -> HTML/DOCX preserves tables and TeX.');
})().catch(error => { console.error(error); process.exitCode = 1; });
