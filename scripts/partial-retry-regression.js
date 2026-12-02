'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');

async function run() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'pptor-audit-recovery-'));
  process.argv.push('--smoke');
  process.env.PPTOR_DATA_DIR = path.join(temp, 'data');
  const oldFetch = global.fetch;
  const parser = require('../src/main/core/parser');
  const oldParse = parser.parse;
  const translator = require('../src/main/core/translator');
  let parseCalls = 0;
  let requests = 0;
  let failLast = true;
  const source = '# Habitat experiment\n\nThe study compares habitat conditions across several sampled regions.\n\nThe final experiment examines seasonal rainfall across the sampled regions.';
  parser.parse = async () => { parseCalls++; return { markdown: source, images: [], meta: {} }; };
  global.fetch = async (_url, options) => {
    requests++;
    const content = JSON.parse(options.body).messages.at(-1).content;
    const last = content.includes('final experiment');
    const failed = last && failLast;
    return { ok: !failed, status: failed ? 401 : 200, text: async () => JSON.stringify(failed
      ? { error: { message: 'isolated test failure' } }
      : { choices: [{ finish_reason: 'stop', message: { content: content.includes('# Habitat')
        ? '# 栖息地实验' : last ? '最终实验考察了采样地区的季节性降雨。' : '该研究比较了多个采样地区的栖息地状况。' } }] }) };
  };
  try {
    await translator.initCache(path.join(temp, 'cache'));
    const pdfPath = path.join(temp, 'source.pdf');
    await fs.writeFile(pdfPath, '%PDF-1.4 isolated recovery fixture');
    const config = { parser: {}, translate: { apiKey: 'isolated', baseUrl: 'https://offline.invalid/v1',
      model: 'offline', sourceLang: 'en', targetLang: 'zh', concurrency: 1, maxRetries: 0 },
    output: { libraryDir: path.join(temp, 'out'), formats: ['md'], renderMath: false } };
    const pipeline = require('../src/main/core/pipeline');
    const first = await pipeline.run({ files: [pdfPath], config });
    assert.equal(first.segmentFailures, 1);
    assert.equal(first.succeeded, 1);
    const firstRequests = requests;
    failLast = false;
    const repaired = await pipeline.run({ files: [pdfPath], config, retryIncomplete: true });
    assert.equal(repaired.succeeded, 1, 'partial work must not be silently skipped');
    assert.equal(repaired.segmentFailures, 0);
    assert.equal(requests - firstRequests, 1, 'only the failed segment should call the model again');
    const repairedPath = repaired.results[0].files[0].path;
    assert.equal(repairedPath, first.results[0].files[0].path, 'replace the tracked output after successful export');
    assert.match(await fs.readFile(repairedPath, 'utf8'), /最终实验考察/);
    const beforeComplete = requests;
    const complete = await pipeline.run({ files: [pdfPath], config, retryIncomplete: true });
    assert.equal(complete.skipped, 1);
    assert.equal(requests, beforeComplete);
    const unknown = path.join(temp, 'untranslated.pdf');
    await fs.writeFile(unknown, '%PDF-1.4 unknown fixture');
    const parsesBefore = parseCalls;
    const reformat = await pipeline.run({ files: [unknown], config, reformat: true });
    assert.equal(reformat.failed, 1);
    assert.equal(parseCalls, parsesBefore, 'zero-token reformat must never start a new parse/translation');
    assert.equal(requests, beforeComplete);
    await pipeline.run({ files: [pdfPath], config, force: true });
    assert.equal(requests - beforeComplete, firstRequests, 'force retranslation must still bypass the cache');

    let bubble;
    let submitted;
    const context = vm.createContext({ basename: path.basename, renderBubble: value => { bubble = value; },
      startTranslate: (...args) => { submitted = args; } });
    vm.runInContext(await fs.readFile(path.join(__dirname, '../src/renderer/pet/drop.js'), 'utf8'), context);
    context.showDupDialog([pdfPath], [{ file: pdfPath, failedSegments: 1, existingFormats: ['md'] }], []);
    bubble.actions.find(action => action.label.startsWith('补译')).onClick();
    assert.equal(submitted[0][0], pdfPath);
    assert.equal(submitted[1], false);
    assert.equal(submitted[3], true);
    console.log('PASS incomplete retry reuses validated segments; complete work skips; reformat never translates; force still refreshes; UI submits retry');
  } finally {
    global.fetch = oldFetch;
    parser.parse = oldParse;
    await fs.rm(temp, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
