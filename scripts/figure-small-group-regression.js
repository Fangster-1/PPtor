'use strict';

const assert = require('node:assert/strict');
const { recoverFigureLayout } = require('../src/main/core/figure-layout');

const { fixture, PNG } = require('./fixtures/split-figure');

async function run() {
  const { renderMarkdown } = require('../src/main/core/markdown');
  const bilingual = '![](data:image/png;base64,' + PNG.toString('base64') + ')\n\nFig. 1. Results.\n\n> **[译]**\n> 图 1. 实验结果。\n\n中文正文不能被吸进图注。';
  const html = renderMarkdown(bilingual);
  assert.match(html, /<figure[^>]*>[\s\S]*图 1\. 实验结果。[\s\S]*<\/figure>/);
  assert.match(html, /<\/figure>\s*<p>中文正文/);
  const unrelated = renderMarkdown(bilingual.replace('图 1. 实验结果。', '这是独立的中文正文。'));
  assert.match(unrelated, /<\/figure>\s*<blockquote>/);
  for (const options of [{}, { panels: 3 }, { panels: 5 }, { nested: true }]) {
    const input = fixture(options);
    const calls = [];
    const result = await recoverFigureLayout(input, input.entries, {
      renderPdfRegion: async request => { calls.push(request); return PNG; }
    });
    assert.equal(calls.length, 1, `one original-PDF crop is required: ${JSON.stringify(options)}`);
    assert.deepEqual(calls[0].bbox, [50, 120, 540, options.panels === 3 ? 280 : 470]);
    assert.equal(result.repairedGroups[0].panels, options.panels || 4);
    assert.equal((result.markdown.match(/!\[/g) || []).length, 1);
    assert.equal((result.markdown.match(/Fig\. 1\./g) || []).length, 1);
    assert.ok(result.markdown.includes('中文正文边界'));
    assert.ok(result.markdown.includes('| $x_i$ | 12.5 |'));
    assert.ok(result.markdown.includes('$$E = mc^2$$'));
    assert.ok(result.markdown.includes('Closing body sentence remains.'));
    assert.doesNotMatch(result.markdown, /^\([a-e]\)$/m);
    assert.equal(result.warnings.length, 0);
  }
  for (const options of [{ bodyBarrier: true }, { tableBarrier: true }, { incompleteCaption: true }, { independent: true }]) {
    const input = fixture(options);
    let calls = 0;
    const result = await recoverFigureLayout(input, input.entries, {
      renderPdfRegion: async () => { calls++; return PNG; }
    });
    assert.equal(calls, 0, `ambiguous groups must stay separate: ${JSON.stringify(options)}`);
    assert.equal(result.markdown, input.markdown);
  }
  console.log('PASS small split figures: 3/4/5 panels, nested spans, Chinese text/table/math boundaries, ambiguous groups preserved');
}

if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
