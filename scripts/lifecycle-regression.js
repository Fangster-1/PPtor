'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const quiet = { log() {}, info() {}, warn() {}, error() {} };
const tick = () => new Promise(resolve => setImmediate(resolve));
const results = [];

function load(relative, mocks = {}, extra = {}) {
  const filename = path.join(root, relative);
  const nativeRequire = createRequire(filename);
  const module = { exports: {} };
  const context = vm.createContext({ console: quiet, Buffer, process, URL, AbortController,
    setTimeout, clearTimeout, setInterval, clearInterval, ...extra });
  const factory = vm.runInContext('(function(require,module,exports,__filename,__dirname){\n' +
    fs.readFileSync(filename, 'utf8') + '\n})', context, { filename });
  factory(name => Object.prototype.hasOwnProperty.call(mocks, name) ? mocks[name] : nativeRequire(name),
    module, module.exports, filename, path.dirname(filename));
  return module.exports;
}

function record(id) { results.push(id); console.log('PASS ' + id); }
function configStore(writer = () => {}) {
  return load('src/main/config.js', {
    electron: { safeStorage: { isEncryptionAvailable: () => false } },
    './paths': { configFile: () => 'unused-review-settings.json' },
    './core/fsx': { writeJsonAtomicSync: writer }
  });
}

async function main() {
  {
    const win = { isDestroyed: () => false, isVisible: () => true, webContents: { send() {} } };
    const gateway = load('src/main/ipc/ask-gateway.js', { '../pet/window': { getPetWindow: () => win } }).createAskGateway();
    let settled = false;
    const pending = gateway.askViaPet({ message: 'probe', timeoutMs: 5, options: [{ value: 'skip' }] })
      .then(() => { settled = true; });
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(settled, true);
    assert.equal(gateway.hasPending(), false);
    record('ask-timeout');
    gateway.answer('skip'); await pending;

    let onCancel;
    const signal = { cancelled: false, addCancelHandler(fn) { onCancel = fn; return () => {}; } };
    settled = false;
    const cancelled = gateway.askViaPet({ message: 'cancel', timeoutMs: 1000, signal, options: [{ value: 'skip' }] })
      .then(() => { settled = true; });
    signal.cancelled = true; onCancel(); await tick();
    assert.equal(settled, true);
    record('ask-cancel');
    gateway.answer('skip'); await cancelled;
  }
  {
    const c = configStore();
    c.saveModelProfile({ id: 'custom-one', model: 'one', baseUrl: 'https://one.invalid/v1', activate: true }, 'placeholder-one');
    c.saveModelProfile({ id: 'custom-two', model: 'two', baseUrl: 'https://two.invalid/v1', activate: true }, 'placeholder-two');
    const before = c.getConfig().translate.activeModelId;
    c.saveConfig({ translate: { multimodal: false } });
    const after = c.getConfig().translate.activeModelId;
    assert.equal(before, 'custom-two'); assert.equal(after, 'custom-two');
    record('config-active-model-switch');
  }
  {
    const os = require('node:os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pptor-config-google-'));
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, JSON.stringify({
      translate: {
        modelProfiles: [{
          id: 'profile-gemini-20-flash',
          displayName: 'gemini-2.0-flash',
          provider: 'gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
          model: 'gemini-2.0-flash',
          credentialId: 'credential-gemini-main'
        }],
        credentials: { 'credential-gemini-main': 'google-placeholder' },
        providerKeys: { gemini: 'google-placeholder' },
        activeModelId: 'profile-gemini-20-flash',
        provider: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        model: 'gemini-2.0-flash'
      }
    }), 'utf8');
    const c = load('src/main/config.js', {
      electron: { safeStorage: { isEncryptionAvailable: () => false } },
      './paths': { configFile: () => file },
      './core/fsx': { writeJsonAtomicSync: (target, value) => fs.writeFileSync(target, JSON.stringify(value), 'utf8') }
    });
    c.initStore();
    const cfg = c.getConfig();
    assert.equal(cfg.translate.modelProfiles.some((p) => p.provider === 'gemini' || /googleapis/i.test(p.baseUrl || '')), false);
    assert.equal(cfg.translate.provider, 'deepseek');
    assert.equal(cfg.translate.model, 'deepseek-flash');
    assert.equal(Object.prototype.hasOwnProperty.call(cfg.translate.providerKeys, 'gemini'), false);
    assert.equal(cfg.translate.credentials['credential-gemini-main'], undefined);
    fs.rmSync(dir, { recursive: true, force: true });
    record('removed-google-profile-migrates-on-load');
  }
  {
    let writes = 0;
    const c = configStore(() => { writes++; throw new Error('injected disk failure'); });
    assert.throws(() => c.saveConfig({ pet: { scale: 1.5 } }), /disk failure/);
    const returned = c.getConfig();
    assert.equal(returned.pet.scale, 1); assert.equal(writes, 1);
    record('config-write-failure-hidden');
  }
  {
    const disk = new Map();
    const fakeFs = {
      existsSync: file => disk.has(file), mkdirSync() {},
      statSync: file => ({ isFile: () => true, size: disk.get(file).length, mtimeMs: 1 }),
      promises: {
        writeFile: async (file, value) => { disk.set(file, value); },
        rename: async (from, to) => { disk.set(to, disk.get(from)); disk.delete(from); },
        readFile: async file => disk.get(file), readdir: async () => []
      }
    };
    const b = load('src/main/core/bundles.js', {
      'node:fs': fakeFs, '../paths': { cacheDir: () => 'review-cache' }, './extract': {}
    });
    assert.equal(await b.saveBundle('test', { embeddedMarkdown: '# test', multimodal: true, modelEndpoint: 'https://vision.invalid/v1' }), true);
    const restored = await b.getBundle('test');
    assert.equal(restored.multimodal, true); assert.equal(restored.modelEndpoint, 'https://vision.invalid/v1');
    record('bundle-mode-metadata-lost');
  }
  {
    const error = Object.assign(new Error('已取消'), { name: 'CancelledError', partialResults: [{ name: 'completed.pdf', outDir: 'review-library' }] });
    const mocks = jobMocks(async () => { throw error; });
    const manager = load('src/main/ipc/job-manager.js', mocks).createJobManager({ askViaPet() {}, getCacheReady() {} });
    const result = await manager.start({ files: ['input.pdf'] });
    assert.equal(result.cancelled, true); assert.equal(result.partialResults.length, 1);
    record('job-cancel-partial-results-lost');
  }
  {
    const completions = [];
    let finishCache, failAccess;
    const cacheReady = new Promise(resolve => { finishCache = resolve; });
    const mocks = jobMocks(() => new Promise(resolve => completions.push(resolve)));
    mocks['node:fs'].promises.access = file => file === 'a.pdf'
      ? new Promise((_resolve, reject) => { failAccess = reject; }) : Promise.resolve();
    mocks['../core/translator'].flushCache = async () => { await cacheReady; };
    const manager = load('src/main/ipc/job-manager.js', mocks).createJobManager({ askViaPet() {}, getCacheReady: () => cacheReady });
    const a = manager.start({ files: ['a.pdf'] });
    await tick();
    const queued = manager.start({ files: ['queued.pdf'] });
    failAccess(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })); await tick();
    assert.equal(manager.isBusy(), true);
    const newer = manager.start({ files: ['newer.pdf'] }); await tick();
    assert.equal(completions.length, 0);
    finishCache(); await tick();
    assert.equal(completions.length, 1);
    completions.shift()({ results: [] }); await tick();
    assert.equal(completions.length, 1);
    record('job-queue-cleanup-race');
    while (completions.length) { completions.shift()({ results: [] }); await tick(); }
    await Promise.all([a, queued, newer]);
  }
  {
    const md = require('../src/main/core/markdown');
    const html = md.renderMarkdown('<img src="data:image/png;base64,AA==" onerror="reviewMarker()" style="position:fixed;inset:0">');
    assert.doesNotMatch(html, /onerror=|position:fixed/);
    record('markdown-raw-img-attributes');
    assert.equal(md.decodeHtmlEntities('&#x110000;'), '\uFFFD');
    assert.doesNotThrow(() => md.renderMarkdown('<table><tr><td>&#x110000;</td></tr></table>'));
    record('markdown-invalid-entity-range');
  }
  {
    let finishRead;
    const fakeFs = {
      existsSync: () => false,
      promises: { readFile: () => new Promise(resolve => { finishRead = resolve; }) }
    };
    const registry = load('src/main/core/registry.js', {
      'node:fs': fakeFs, '../paths': { dataFile: () => 'review-registry.json' },
      './fsx': { writeJsonAtomic: async () => {} }, './extract': {},
      './bundles': { normalizeFormat: value => value, inspectBundleFile: () => ({ exists: true }) }
    });
    const first = registry.list();
    const secondPending = registry.list();
    finishRead(JSON.stringify({ entries: [{ key: 'existing', title: 'existing work' }] }));
    const loaded = await first;
    const second = await secondPending;
    assert.equal(second.length, 1); assert.equal(loaded.length, 1);
    record('registry-concurrent-initialization');
  }
  {
    let seenHeader;
    const docx = load('src/main/core/docx.js', {
      'image-size': { imageSize: data => { seenHeader = Buffer.from(data).subarray(0, 4).toString('ascii'); return { width: 1, height: 1 }; } }
    });
    await assert.rejects(() => docx.markdownToDocx('![](data:image/png;base64,' + Buffer.from('icns-review-buffer').toString('base64') + ')'), /图片|格式/);
    assert.equal(seenHeader, undefined);
    record('image-size-mime-does-not-validate-bytes');
  }

  {
    const c = configStore();
    c.saveModelProfile({ id: 'secret', model: 'test', baseUrl: 'https://safe.invalid/v1', activate: true }, 'private-test-key');
    const visible = c.publicConfig();
    assert.equal(JSON.stringify(visible).includes('private-test-key'), false);
    assert.equal(c.resolveCredentials({ translate: visible.translate }).translate.apiKey, 'private-test-key');
    assert.throws(() => c.resolveCredentials({ translate: { ...visible.translate, baseUrl: 'https://other.invalid/v1' } }), /密钥/);
    record('renderer-config-redacts-and-binds-stored-credentials');
  }
  {
    const sent = [];
    const win = { isDestroyed: () => false, isVisible: () => true, webContents: { send: (_channel, data) => sent.push(data.payload) } };
    const gateway = load('src/main/ipc/ask-gateway.js', { '../pet/window': { getPetWindow: () => win } }).createAskGateway();
    const options = [{ value: 'skip' }];
    const first = gateway.askViaPet({ message: 'first', options, timeoutMs: 5 });
    const second = gateway.askViaPet({ message: 'second', options });
    await first;
    assert.equal(gateway.answer({ askId: sent[0].askId, value: 'skip' }), false);
    assert.equal(gateway.hasPending(), true);
    gateway.shutdown();
    assert.equal(await second, 'skip');
    assert.equal(gateway.hasPending(), false);
    record('stale-answer-cannot-settle-next-prompt');
  }
  {
    let runs = 0;
    const manager = load('src/main/ipc/job-manager.js', jobMocks(({ signal }) => {
      runs++;
      return new Promise((_resolve, reject) => signal.addCancelHandler(() => reject(new Error('已取消'))));
    })).createJobManager({ askViaPet() {}, getCacheReady() {} });
    const first = manager.start({ files: ['first.pdf'] });
    await tick();
    const second = manager.start({ files: ['second.pdf'] });
    await manager.shutdown();
    assert.equal((await first).cancelled, true);
    assert.equal((await second).cancelled, true);
    assert.equal(runs, 1);
    assert.equal((await manager.start({ files: ['third.pdf'] })).cancelled, true);
    record('shutdown-settles-queue-without-starting-another-job');
  }
  {
    let requests = 0;
    const translator = load('src/main/core/translator.js', {
      './llm-client': { chatCompletion: async () => { requests++; return { choices: [{ message: { content: '该方法改善了实验结果。' } }] }; } },
      './fsx': { writeJsonAtomic: async () => {} }
    });
    await translator.initCache(path.join(__dirname, '..', '.tmp', `empty-cache-${process.pid}`));
    const api = { baseUrl: 'https://offline.invalid/v1', apiKey: 'placeholder', model: 'test', sourceLang: 'en', targetLang: 'zh', maxRetries: 0 };
    const segments = [{ id: 1, content: 'The method improves the experimental results.', translatable: true }];
    await translator.translateSegments(segments, api);
    await translator.translateSegments(segments, api);
    assert.equal(requests, 1);
    await translator.translateSegments(segments, api, { useCache: false });
    assert.equal(requests, 2);
    record('force-retranslation-bypasses-segment-cache');
  }
  {
    const elements = new Map();
    const node = id => {
      if (!elements.has(id)) elements.set(id, { classList: { add() {}, remove() {}, toggle() {} }, style: {}, dataset: {} });
      return elements.get(id);
    };
    const context = vm.createContext({ console: quiet, Date, setTimeout, clearTimeout, setInterval, clearInterval,
      window: { pt: { saveConfig: async () => {} } }, document: { getElementById: node },
      setAnim() {}, showProgress() {}, hideProgress() {}, hideBubble() {}, renderBubble() {}, promptSetup() {} });
    for (const file of ['state.js', 'anim.js', 'task.js']) vm.runInContext(fs.readFileSync(path.join(root, 'src/renderer/pet', file), 'utf8'), context);
    vm.runInContext("onProgress({jobId:'one',stage:'prepare',files:['one.pdf']});", context);
    assert.equal(vm.runInContext('state.busy && state.task.jobId === "one"', context), true);
    vm.runInContext("onProgress({jobId:'two',stage:'queued'}); onJobResult({jobId:'stale'});", context);
    assert.equal(vm.runInContext('state.task.jobId', context), 'one');
    vm.runInContext("onJobResult({jobId:'one',succeeded:1,results:[]});", context);
    assert.equal(vm.runInContext('state.busy', context), false);
    record('renderer-follows-job-identity-and-completion');
  }
  console.log('Lifecycle regressions passed: ' + results.length);

}

function jobMocks(run) {
  return {
    'node:fs': { constants: { R_OK: 4 }, promises: { access: async () => {} } },
    '../core/pipeline': { run }, '../core/translator': { flushCache: async () => {} },
    '../core/registry': {}, '../paths': { root: () => 'review-root' },
    '../config': { getConfig: () => ({ translate: { apiKey: 'placeholder' }, output: { libraryDir: 'review-library' } }), normalizeFormats: x => x, getCredentialDecryptStatus: () => ({ tokenFailed: false, apiKeyFailed: false }) },
    '../pet/pdf-print': {}, '../pet/window': { getPetWindow: () => null }, './broadcast': { broadcast() {} }
  };
}

main().catch(error => { console.error(error); process.exitCode = 1; });
