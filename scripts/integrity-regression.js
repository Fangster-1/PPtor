'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pptor-integrity-'));
const ensure = p => { fs.mkdirSync(p, { recursive: true }); return p; };
const install = (name, exports) => {
  const id = require.resolve(name);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};
install('electron', { safeStorage: { isEncryptionAvailable: () => false }, app: { isPackaged: false } });
install('../src/main/paths', {
  root: () => temp, isSmoke: () => true,
  configFile: () => path.join(temp, 'settings.json'),
  dataFile: name => path.join(ensure(path.join(temp, 'config')), name),
  cacheDir: () => ensure(path.join(temp, 'cache'))
});
let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); }
  catch (e) { failures++; console.error(`FAIL ${name}: ${e.message}`); }
}
(async () => {
  await check('same-line closed display math cannot swallow translatable prose', () => {
    const { splitMarkdown } = require('../src/main/core/chunker');
    const source = '## Abstract\n\n$$  $$ - central building height and grid arrangement.\n\n$$x^2$$ The result must remain translatable.\n\n$$\ny=3\n$$\n\nThe following paragraph also needs translation.';
    const segments = splitMarkdown(source, { preserveParagraphs: true });
    for (const phrase of ['central building height', 'result must remain translatable', 'following paragraph']) {
      assert.ok(segments.some(segment => segment.translatable && segment.content.includes(phrase)), phrase);
    }
    assert.ok(segments.some(segment => !segment.translatable && segment.content === '$$x^2$$'));
  });
  await check('natural paragraphs stay separate while structured blocks reassemble exactly', () => {
    const { splitMarkdown, reassemble } = require('../src/main/core/chunker');
    const source = '# Research\n\nThe first paragraph states a hypothesis.\n\nThe second paragraph reports an outcome.\n\n$$a+b=c$$\n\n<table><tr><td>1</td><td>2</td></tr></table>\n\n```js\nconst n=1;\n\nconst m=2;\n```';
    const segments = splitMarkdown(source, { preserveParagraphs: true });
    assert.ok(segments.some(segment => segment.content === 'The first paragraph states a hypothesis.'));
    assert.ok(segments.some(segment => segment.content === 'The second paragraph reports an outcome.'));
    assert.equal(segments.filter(segment => segment.content.includes('const n')).length, 1);
    assert.equal(reassemble(segments, new Map()), source);
  });
  await check('unencrypted storage keeps every independent credential', () => {
    let config = require('../src/main/config');
    config.initStore();
    config.saveModelProfile({ id: 'one', model: 'one', baseUrl: 'https://one.test/v1', activate: true }, 'one-key');
    config.saveModelProfile({ id: 'two', model: 'two', baseUrl: 'https://two.test/v1' }, 'two-key');
    const saved = JSON.parse(fs.readFileSync(path.join(temp, 'settings.json'), 'utf8'));
    assert.equal(saved.translate.credentials['credential-one'], 'one-key');
    assert.equal(saved.translate.credentials['credential-two'], 'two-key');
    config.saveConfig({ translate: { temperature: 0.1 } });
    assert.equal(config.getConfig().translate.credentials['credential-two'], 'two-key');
  });
  const registry = require('../src/main/core/registry');
  await check('large-paper fingerprints detect edits in the middle of a file', async () => {
    const file = path.join(temp, 'large.pdf');
    fs.writeFileSync(file, Buffer.alloc(6 * 1024 * 1024));
    const before = await registry.fingerprint(file);
    const handle = fs.openSync(file, 'r+');
    try { fs.writeSync(handle, Buffer.from('changed'), 0, 7, Math.floor(4.5 * 1024 * 1024)); }
    finally { fs.closeSync(handle); }
    assert.notEqual((await registry.fingerprint(file)).key, before.key);
    assert.equal((await registry.fingerprint(file)).key, registry.fingerprintSync(file).key);
  });
  const bundles = require('../src/main/core/bundles');
  const { renderMarkdown, buildHtmlDocument, convertHtmlTablesToMarkdown } = require('../src/main/core/markdown');
  const { EMPTY_IMAGE } = require('../src/main/core/assets');
  await check('Markdown export retains merged cells, inline images and subscripts', () => {
    for (const table of [
      '<table><tr><td colspan="2">森林</td></tr></table>',
      `<table><tr><td><img src="${EMPTY_IMAGE}"></td></tr></table>`,
      '<table><tr><td>CO<sub>2</sub></td></tr></table>'
    ]) assert.equal(convertHtmlTablesToMarkdown(table), table);
  });
  const source = path.join(temp, 'source.pdf');
  fs.writeFileSync(source, '%PDF-1.4\nsource');
  const { key } = await registry.fingerprint(source);
  const html = path.join(temp, 'translated.html');
  const original = `# 译文\n\n![图](${EMPTY_IMAGE})\n\n表格与公式 $x^2$。\n\n<table><tr><td colspan="2">森林</td></tr></table>`;
  fs.writeFileSync(html, buildHtmlDocument({ title: '译文', bodyHtml: renderMarkdown(original), renderMath: true }));
  const info = { outDir: temp, title: '译文', baseName: 'translated', content: 'bilingual', failedSegments: 2,
    files: [{ path: html, format: 'html' }], formats: ['html'] };
  await check('recovery rebuilds the rich output bundle', async () => {
    const recovered = await bundles.replenishBundle(key, info, registry.inspectRecordOutputs(info));
    assert.match(recovered.embeddedMarkdown, /data:image/);
    assert.match(recovered.embeddedMarkdown, /colspan="2"/);
    const persisted = await registry.getBundle(key);
    assert.equal(persisted.content, 'bilingual');
    assert.equal(persisted.failedSegments, 2);
  });
  await check('PDF-only recovery does not claim a lossless bundle', async () => {
    fs.unlinkSync(bundles.bundleFilePath(key));
    const pdf = path.join(temp, 'translated.pdf');
    fs.writeFileSync(pdf, '%PDF-1.4\nstream\nBT (Readable but incomplete) Tj ET\nendstream\n');
    await registry.markDone(source, { ...info, title: 'PDF only', files: [{ path: pdf, format: 'pdf' }], formats: ['pdf'] });
    const hit = await registry.lookup(source, { targetFormats: ['html'] });
    assert.equal(hit.hasBundle, false);
    assert.equal(hit.translated, true);
    assert.equal(hit.record.hasBundle, false);
    assert.equal(fs.existsSync(bundles.bundleFilePath(key)), false);
  });
})().finally(() => {
  fs.rmSync(temp, { recursive: true, force: true });
  process.exitCode = failures ? 1 : 0;
}).catch(e => { console.error(e); process.exitCode = 1; });
