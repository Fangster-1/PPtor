'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const JSZip = require('jszip');
const { parse, hasBrokenFrontMatter, hasBrokenBodyText, hasSuspiciousMathScripts, countUnrenderedMath } = require('../src/main/core/parser');
assert.equal(countUnrenderedMath('$x^2$ and $$\\frac{1}{2}$$'), 0);
assert.equal(countUnrenderedMath('$$  $$ - legend text'), 0);
assert.equal(countUnrenderedMath('$\\notARealMacro{x}$'), 1);
assert.equal(countUnrenderedMath('```tex\n$\\notARealMacro{x}$\n```'), 0);
assert.equal(countUnrenderedMath('$\\mathbfcal{I}$'), 0);
const broken = '# Research title\n\n' + 'Department University Laboratory Research Centre Faculty Institute Sweden'.split(' ').map(word => `<sup>${word}</sup>`).join(' ') + '\n\n## Abstract\n\n' + 'This paper reports the measured results across all independent experimental conditions. '.repeat(5);
const good = broken.replace(/<\/?sup>/g, '');
assert.equal(hasBrokenFrontMatter(broken), true);
assert.equal(hasBrokenFrontMatter(good), false);
assert.equal(hasBrokenFrontMatter('# Research title\n\nAlice<sup>a</sup>, Bob<sup>b</sup>\n\n## Abstract\n\n' + broken), false);
assert.equal(hasSuspiciousMathScripts('$x^{3^{\\circ}}$'), true);
assert.equal(hasSuspiciousMathScripts('$32^{\\circ}$ and $x^{n^2}$'), false);
assert.equal(hasSuspiciousMathScripts('```tex\n$x^{3^{\\circ}}$\n```'), false);
assert.equal(hasSuspiciousMathScripts('$\\mu,' + '\\quad '.repeat(25) + '$'), true);
assert.equal(hasSuspiciousMathScripts('$\\mu,' + '\\quad '.repeat(3) + '\\sigma$'), false);
assert.equal(hasSuspiciousMathScripts('$' + '\\mathrm { - } '.repeat(24) + '$'), true);
assert.equal(hasSuspiciousMathScripts('$' + '\\mathrm { - } '.repeat(3) + '$'), false);
assert.equal(hasSuspiciousMathScripts('```tex\n$' + '\\mathrm { - } '.repeat(24) + '$\n```'), false);
assert.equal(hasSuspiciousMathScripts('```tex\n$' + '\\quad '.repeat(25) + '$\n```'), false);
assert.equal(hasBrokenBodyText('A performance estimate i h i d d f i l l f d l d i i i was corrupted.'), true);
assert.equal(hasBrokenBodyText('Variables $i h i d d f i l l f d l d i i i$ are preserved.'), false);
assert.equal(hasBrokenBodyText('```text\ni h i d d f i l l f d l d i i i\n```'), false);
const { attachImageLayout } = require('../src/main/core/parser');
const metadataImages = [{ name: 'nested/images/panel.png', refs: ['images/panel.png'], data: Buffer.from('image') }];
attachImageLayout(metadataImages, [{ name: 'paper_content_list_v2.json', data: Buffer.from(JSON.stringify([[{ type: 'image', bbox: [10, 20, 110, 220], content: { image_source: { path: 'images/panel.png' } } }]])) }]);
assert.deepEqual(metadataImages[0].layout, { page: 0, bbox: [10, 20, 110, 220] });
const normalizedEntry = { name: 'paper_content_list.json', data: Buffer.from(JSON.stringify([
  { img_path: 'images/panel.png', page_idx: 6, bbox: [188, 407, 495, 910] }
])) };
const nativeEntry = { name: 'layout.json', data: Buffer.from(JSON.stringify({ pdf_info: [{
  page_idx: 6, page_size: [595, 793], preproc_blocks: [{ bbox: [112, 323, 295, 722], lines: [{
    spans: [{ image_path: 'images/panel.png', bbox: [112, 323, 295, 722] }]
  }] }]
}] })) };
for (const entries of [[normalizedEntry, nativeEntry], [nativeEntry, normalizedEntry]]) {
  attachImageLayout(metadataImages, entries);
  assert.deepEqual(metadataImages[0].layout, { page: 6, bbox: [112, 323, 295, 722] },
    'native PDF layout coordinates must take priority over normalized content-list coordinates');
}
async function zip(text) {
  const archive = new JSZip();
  archive.file('full.md', text);
  return archive.generateAsync({ type: 'nodebuffer' });
}
(async () => {
  const cachedFormula = { markdown: '$\\notARealMacro{x}$', images: [], meta: { figureLayoutVersion: 2, qualityWarnings: ['existing warning'] } };
  await require('../src/main/core/parser').recoverFigures(cachedFormula, []);
  await require('../src/main/core/parser').recoverFigures(cachedFormula, []);
  assert.equal(cachedFormula.meta.qualityWarnings.length, 2, 'cached recovery must retain existing warnings without duplicating formula warnings');
  assert.match(cachedFormula.meta.qualityWarnings[1], /公式.*对照原文/);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pptor-parser-quality-'));
  const oldFetch = global.fetch, oldTimer = global.setTimeout;
  try {
    const input = path.join(dir, 'source.pdf');
    await fs.writeFile(input, '%PDF-1.4 test');
    const archives = [await zip(broken), await zip(good)];
    const requests = [];
    let delayedUpload = false, uploadedBytes = 0, cancelSignal;
    global.setTimeout = (fn, delay, ...args) => oldTimer(fn, delay === 2500 || delay === 4000 ? 1 : delay, ...args);
    let batch = 0;
    global.fetch = async (url, options = {}) => {
      if (String(url).includes('file-urls')) {
        requests.push(JSON.parse(options.body));
        batch++;
        return new Response(JSON.stringify({ code: 0, data: { batch_id: String(batch), file_urls: ['https://fixture.test/upload'] } }));
      }
      if (options.method === 'PUT') {
        if (delayedUpload) {
          await new Promise(resolve => oldTimer(resolve, 60));
          for await (const chunk of options.body) {
            uploadedBytes += chunk.length;
            if (cancelSignal) {
              cancelSignal.cancel();
              throw new DOMException('aborted', 'AbortError');
            }
          }
        }
        return new Response('');
      }
      if (String(url).includes('extract-results')) return new Response(JSON.stringify({ code: 0, data: { extract_result: [{ state: 'done', full_zip_url: 'https://fixture.test/result' }] } }));
      return new Response(archives[batch - 1]);
    };
    const result = await parse({ pdfPath: input, workDir: path.join(dir, 'work'), parserConfig: { mode: 'cloud', mineruToken: 'test-only' }, onProgress: () => {} });
    assert.equal(requests.length, 2);
    assert.equal(requests[0].files[0].is_ocr, false);
    assert.equal(requests[1].files[0].is_ocr, true);
    assert.equal(result.markdown, good);
    assert.equal(result.meta.ocrFallbackApplied, true);
    batch = 0;
    archives[1] = archives[0];
    await assert.rejects(parse({ pdfPath: input, workDir: path.join(dir, 'bad'), parserConfig: { mode: 'cloud', mineruToken: 'test-only' }, onProgress: () => {} }), /解析结构仍异常/);
    batch = 0;
    archives[0] = await zip(good);
    delayedUpload = true;
    const large = path.join(dir, 'large.pdf');
    await fs.writeFile(large, '%PDF-1.4');
    const handle = await fs.open(large, 'r+');
    await handle.truncate(65 * 1024 * 1024);
    await handle.close();
    await parse({ pdfPath: large, workDir: path.join(dir, 'large'), parserConfig: { mode: 'cloud', mineruToken: 'test-only' }, onProgress: () => {} });
    assert.equal(uploadedBytes, 65 * 1024 * 1024, 'waiting for the upload connection must not discard PDF bytes');
    console.log('PASS large streamed uploads retain every byte while the connection is pending');
    batch = 0;
    const handlers = new Set();
    cancelSignal = { cancelled: false, addCancelHandler(handler) { handlers.add(handler); return () => handlers.delete(handler); },
      cancel() { this.cancelled = true; for (const handler of [...handlers]) handler(); } };
    await assert.rejects(parse({ pdfPath: large, workDir: path.join(dir, 'cancel'), parserConfig: { mode: 'cloud', mineruToken: 'test-only' }, onProgress: () => {}, signal: cancelSignal }), /已取消/);
    assert.equal(handlers.size, 0);
    await fs.rename(large, path.join(dir, 'closed.pdf'));
    console.log('PASS streamed-upload cancellation releases handlers and the source file');
    console.log('PASS generic front-matter detection, automatic OCR fallback and unresolved-structure rejection');
  } finally { global.fetch = oldFetch; global.setTimeout = oldTimer; await fs.rm(dir, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
