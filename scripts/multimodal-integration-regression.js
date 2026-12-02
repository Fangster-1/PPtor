'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const vm = require('node:vm');

async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'pptor-multimodal-integration-'));
  process.argv.push('--smoke');
  process.env.PPTOR_DATA_DIR = path.join(temp, 'data');
  const handlers = new Map();
  const originalLoad = Module._load;
  Module._load = function (name, ...args) {
    if (name === 'electron') return {
      ipcMain: { handle: (key, fn) => handlers.set(key, fn), on: () => {} },
      safeStorage: { isEncryptionAvailable: () => false },
      Menu: { buildFromTemplate: template => template }
    };
    return originalLoad.call(this, name, ...args);
  };
  try {
    const config = require('../src/main/config');
    config.initStore();
    const vision = require('../src/main/core/multimodal');
    const assertVision = vision.assertVisionCapability;
    let probes = 0;
    let onProbe = null;
    vision.assertVisionCapability = async api => {
      probes++;
      if (api.model !== 'synthetic-vision') {
        const err = new Error('当前模型不支持多模态翻译');
        err.kind = 'unsupported_multimodal';
        throw err;
      }
      if (onProbe) await onProbe();
      return { supported: true };
    };
    const manager = require('../src/main/ipc/job-manager');
    const createJobManager = manager.createJobManager;
    let busy = false;
    manager.createJobManager = () => ({ isBusy: () => busy });
    const ctl = { refreshMenu: () => {}, testModelConnectivity: async () => {}, testParserConnectivity: async () => {} };
    require('../src/main/ipc').registerIpc(ctl);
    manager.createJobManager = createJobManager;
    const call = (key, value) => handlers.get(key)({}, value);
    assert.equal((await call('translate:multimodal', true)).kind, 'unsupported_multimodal');
    assert.equal(config.getConfig().translate.multimodal, false);
    assert.equal((await call('translate:multimodal', 'true')).ok, false);
    await call('config:save', { translate: { model: 'synthetic-vision', apiKey: 'isolated-placeholder', baseUrl: 'https://example.invalid/v1' } });
    assert.equal((await call('translate:multimodal', true)).ok, true);
    assert.equal(config.getConfig().translate.multimodal, true);
    await assert.rejects(call('config:save', { translate: { model: 'text-only' } }), /不支持多模态/);
    assert.equal(config.getConfig().translate.model, 'synthetic-vision');
    const before = probes;
    await call('config:save', { output: { formats: ['md', 'html'] } });
    assert.equal(probes, before, 'changing output formats must not trigger a vision call');
    busy = true;
    assert.equal((await call('translate:multimodal', false)).ok, false);
    assert.equal(config.getConfig().translate.multimodal, true);
    busy = false;
    await call('translate:multimodal', false);
    onProbe = () => { config.saveConfig({ translate: { model: 'text-only' } }); };
    assert.match((await call('translate:multimodal', true)).message, /模型配置已改变/);
    assert.equal(config.getConfig().translate.multimodal, false);
    config.saveConfig({ translate: { model: 'synthetic-vision' } });
    onProbe = () => { busy = true; };
    assert.match((await call('translate:multimodal', true)).message, /任务已经开始/);
    assert.equal(config.getConfig().translate.multimodal, false);
    busy = false;
    onProbe = null;
    vision.assertVisionCapability = assertVision;

    const registry = require('../src/main/core/registry');
    const tr = { model: 'synthetic-vision', baseUrl: 'https://example.invalid/v1/', multimodal: true };
    const record = { model: tr.model, modelEndpoint: 'https://example.invalid/v1', multimodal: true };
    assert.equal(registry.translationModeMatches({}, tr), false);
    assert.equal(registry.translationModeMatches(record, tr), true);
    assert.equal(registry.translationModeMatches(record, { ...tr, model: 'other-vision' }), false);
    assert.equal(registry.translationModeMatches(record, { ...tr, multimodal: false }), false);
    assert.equal(registry.translationModeMatches({}, { multimodal: false }), true);

    const parser = require('../src/main/core/parser');
    const translator = require('../src/main/core/translator');
    assert.deepEqual(translator.thinkingParam('https://api.xiaomimimo.com/v1', 'off'), { thinking: { type: 'disabled' } });
    assert.deepEqual(translator.thinkingParam('https://strict-standard-api.example/v1', 'off'), {});
    assert.deepEqual(translator.thinkingParam('https://proxy.example/v1?backend=deepseek.com', 'off'), {});
    parser.parse = async () => { throw new Error('MinerU must not run in multimodal mode'); };
    translator.translateSegments = async () => { throw new Error('text translation must not run in multimodal mode'); };
    let calls = 0;
    const source = '# Synthetic cross-domain study\n\nThis experiment compares two independent datasets and preserves the document structure.';
    const segments = require('../src/main/core/chunker').splitMarkdown(source);
    vision.translatePdf = async () => {
      calls++;
      return { parsed: { markdown: source, images: [], meta: { qualityWarnings: [] } }, segments,
        translations: new Map(segments.filter(s => s.translatable).map(s => [s.id, s.type === 'heading' ? '# 跨领域合成研究' : '本实验比较两个独立数据集，并保留文档结构。'])) };
    };
    const pipeline = require('../src/main/core/pipeline');
    const input = path.join(temp, 'input.pdf');
    await fs.writeFile(input, 'isolated synthetic input');
    const cfg = { parser: {}, translate: tr, output: { libraryDir: path.join(temp, 'out'), formats: ['md', 'html', 'docx'], renderMath: true, content: 'mono' } };
    const result = await pipeline.run({ files: [input], config: cfg });
    assert.equal(result.ok, true);
    assert.equal(result.results[0].files.length, 3);
    assert.equal(calls, 1);
    const hit = await registry.lookup(input);
    assert.equal(hit.record.multimodal, true);
    assert.equal(hit.record.modelEndpoint, 'https://example.invalid/v1');
    const cached = await pipeline.run({ files: [input], config: cfg });
    assert.equal(cached.results[0].skipped, true);
    assert.equal(calls, 1);
    const updated = await pipeline.run({ files: [input], config: { ...cfg, translate: { ...tr, model: 'new-vision' } } });
    assert.equal(updated.ok, true);
    assert.equal(calls, 2, 'a different multimodal model must not reuse the previous result');

    const protectedText = translator.protectNonTextPayloads('Please contact lead.author+paper@university.edu for the software package.');
    assert.ok(protectedText.text.includes('[[PPTOR_EMAIL_'));
    assert.ok(protectedText.restore(protectedText.text).includes('lead.author+paper@university.edu'));
    assert.throws(() => protectedText.restore(protectedText.text.replace(/\[\[PPTOR_EMAIL_\d+\]\]/g, '')), /未按原样/);

    const elements = new Map(['menuMultimodal', 'menuParserName', 'menuConfigParser', 'menuParserRefresh'].map(id => [id, { disabled: false }]));
    let bubble = '';
    const state = { config: { translate: { multimodal: false }, output: {} }, busy: false };
    const ui = { state, document: { querySelectorAll: () => [] }, $: id => elements.get(id),
      api: { setMultimodal: async () => ({ ok: false, message: '模型不支持多模态翻译' }), getConfig: async () => state.config },
      hideBubble: () => {}, renderBubble: value => { bubble = value.texts[0]; }, forceInteractive: () => {}, overlayVisible: () => false, say: () => {}, window: {} };
    vm.createContext(ui);
    vm.runInContext(await fs.readFile(path.join(__dirname, '../src/renderer/pet/menu-panel.js'), 'utf8'), ui);
    await vm.runInContext('setMultimodalTranslation(true)', ui);
    assert.match(bubble, /不支持多模态翻译/);
    assert.equal(elements.get('menuMultimodal').checked, false);
    state.config.translate.multimodal = true;
    vm.runInContext('refreshMenuPanelValues()', ui);
    assert.equal(elements.get('menuMultimodal').checked, true);
    assert.equal(elements.get('menuParserName').textContent, '模型视觉解析');
    assert.equal(elements.get('menuConfigParser').disabled, true);
    console.log('Multimodal integration passed: capability/IPC/menu/cache isolation/3-format export/email protection.');
  } finally {
    Module._load = originalLoad;
    await fs.rm(temp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
