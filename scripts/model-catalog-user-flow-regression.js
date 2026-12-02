'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const outputDir = require('./test-output')('model-catalog-flow');
const dataDir = path.join(outputDir, 'electron-data');
const libraryDir = path.join(outputDir, 'translated');
const sourcePdf = path.join(outputDir, 'missing.pdf');
const offlineBaseUrl = 'http://offline-model-catalog.invalid/v1';
const offlineModel = 'retired-model';
const replacementModel = 'model-a';

process.argv.push('--smoke');
process.env.PPTOR_DATA_DIR = dataDir;
app.disableHardwareAcceleration();
app.setPath('userData', path.join(dataDir, 'userData'));
app.on('window-all-closed', () => {});

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitForRenderer(win, predicate, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (win.isDestroyed()) throw new Error(`窗口在等待“${label}”时已关闭`);
    const result = await win.webContents.executeJavaScript(`(${predicate})()`);
    if (result) return result;
    await delay(100);
  }
  throw new Error(`等待“${label}”超时`);
}

async function main() {
  fs.mkdirSync(dataDir, { recursive: true });

  let allowedModels = ['other-model', 'another-model'];
  const requests = [];
  const originalFetch = global.fetch;
  global.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.origin !== new URL(offlineBaseUrl).origin) throw new Error(`离线回放拒绝其它网络请求：${url.origin}`);
    requests.push({ method: init.method || 'GET', path: url.pathname });
    if (url.pathname === '/v1/models') {
      assert.match(String(init.headers?.Authorization || ''), /^Bearer offline-catalog-placeholder$/);
      return new Response(JSON.stringify({ data: allowedModels.map(id => ({ id })) }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    if (url.pathname === '/v1/chat/completions') {
      return new Response(JSON.stringify({ choices: [{ message: { content: '固定回答：论文研究降雨与栖息地。' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
    throw new Error(`离线回放拒绝未知路径：${url.pathname}`);
  };

  let win = null;
  let shutdownIpc = null;
  try {
    await app.whenReady();
    const config = require('../src/main/config');
    const petWin = require('../src/main/pet/window');
    const modelCatalog = require('../src/main/core/model-catalog');
    const { registerIpc, shutdownIpc: shutdown } = require('../src/main/ipc');

    const sendStatus = status => {
      const current = petWin.getPetWindow();
      if (current && !current.isDestroyed()) {
        current.webContents.send('pet:action', { action: 'model-catalog', payload: status });
      }
    };
    const refreshModelCatalog = async () => {
      modelCatalog.reset();
      const status = await modelCatalog.check(config.getConfig().translate);
      sendStatus(status);
      return status;
    };
    let checksStarted = false;
    const ctl = {
      cacheReady: Promise.resolve(),
      buildMenu: () => ({ popup() {} }),
      refreshMenu() {},
      showPet() { petWin.getPetWindow()?.show(); },
      hidePet() { petWin.getPetWindow()?.hide(); },
      testModelConnectivity: async () => ({ ok: true }),
      testParserConnectivity: async () => ({ ok: true }),
      startConnectivityChecks() {
        if (checksStarted) return;
        checksStarted = true;
        void refreshModelCatalog();
      },
      getModelStatus: () => 'ok',
      getParserStatus: () => 'ok',
      getConnectivityStatus: () => ({
        model: 'ok', parser: 'ok', modelRequestId: 0, parserRequestId: 0,
        catalog: modelCatalog.current()
      }),
      setModelStatus() {},
      setParserStatus() {},
      activateModel: async () => ({ ok: true }),
      refreshModelCatalog,
      onQuit: () => app.quit()
    };

    config.initStore();
    config.saveConfig({
      translate: {
        provider: 'custom',
        baseUrl: offlineBaseUrl,
        apiKey: 'offline-catalog-placeholder',
        model: offlineModel,
        multimodal: false,
        targetLang: 'zh',
        thinking: 'off',
        maxRetries: 0
      },
      parser: { mode: 'cloud', mineruToken: 'offline-placeholder', modelVersion: 'vlm', isOcr: false, language: 'ch' },
      output: {
        libraryDir,
        content: 'mono',
        formats: ['md'],
        renderMath: true,
        allowExternalImages: false
      },
      onboardingDone: true
    });
    registerIpc(ctl);
    shutdownIpc = shutdown;

    win = petWin.createPetWindow();
    if (win.webContents.isLoading()) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('桌宠 renderer 加载超时')), 20000);
        win.webContents.once('did-finish-load', () => { clearTimeout(timer); resolve(); });
      });
    }
    win.show();
    await waitForRenderer(win, '() => Boolean(window.pt && window.__pt?.config)', '真实preload与renderer启动');

    const invalidUi = await waitForRenderer(win, `() => document.getElementById('bubbleTitle').textContent === '模型名已失效'
      ? {
          title: document.getElementById('bubbleTitle').textContent,
          body: document.getElementById('bubbleBody').textContent,
          catalog: window.__pt.modelCatalog,
          menuText: document.getElementById('menuModelName').textContent
        }
      : null`, '启动检测失效气泡', 30000);
    assert.equal(invalidUi.catalog.status, 'invalid');
    assert.equal(invalidUi.catalog.model, offlineModel);
    assert.match(invalidUi.body, new RegExp(offlineModel));
    assert.match(invalidUi.menuText, /已失效/);

    const blockedJob = await win.webContents.executeJavaScript(`window.pt.startJob({ files: [${JSON.stringify(sourcePdf)}] })`);
    assert.equal(blockedJob.code, 'MODEL_NAME_INVALID');
    assert.match(blockedJob.message, new RegExp(offlineModel));

    allowedModels = [replacementModel, offlineModel];
    await win.webContents.executeJavaScript(`window.pt.saveConfig({ translate: { model: ${JSON.stringify(replacementModel)} } })`);
    const restored = await waitForRenderer(win, `async () => {
      const status = await window.pt.getConnectivityStatus();
      return status.catalog?.status === 'valid' && status.catalog.model === ${JSON.stringify(replacementModel)}
        ? status.catalog
        : null;
    }`, '重新配置后模型名恢复', 30000);
    assert.equal(restored.status, 'valid');
    assert.equal(restored.model, replacementModel);

    const allowedJob = await win.webContents.executeJavaScript(`window.pt.startJob({ files: [${JSON.stringify(sourcePdf)}] })`);
    assert.notEqual(allowedJob.code, 'MODEL_NAME_INVALID', 'valid model must pass the translation gate');
    assert.match(allowedJob.message, /文件不存在/);

    const report = {
      mode: 'offline model catalog replay; no live API or credentials',
      passed: true,
      startup: { status: invalidUi.catalog.status, model: invalidUi.catalog.model, bubble: invalidUi.title, menuText: invalidUi.menuText },
      blocked: { translation: blockedJob.code },
      reconfigured: { status: restored.status, model: restored.model },
      unblocked: { translationMessage: allowedJob.message },
      requests,
      network: { allowed: [new URL(offlineBaseUrl).origin], unexpected: 0 }
    };
    fs.writeFileSync(path.join(outputDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
    console.log(`Model catalog UI flow passed: ${outputDir}`);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (shutdownIpc) {
      try { await shutdownIpc(); } catch (error) { console.warn('[model-catalog-flow] IPC shutdown:', error.message); }
    }
    if (win && !win.isDestroyed()) win.destroy();
    global.fetch = originalFetch;
    app.quit();
  }
}

main().catch(error => {
  console.error(error && error.stack || error);
  app.exit(1);
});
