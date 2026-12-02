'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const outputDir = require('./test-output')('multimodal-flow');
const dataDir = path.join(outputDir, 'electron-data');
const replayPath = path.join(__dirname, 'fixtures', 'multimodal-synthetic-responses.jsonl');
const sourceFixture = path.join(__dirname, 'fixtures', 'multimodal-synthetic-two-page.pdf');
const sourcePdf = path.join(outputDir, 'synthetic-two-page.pdf');
const libraryDir = path.join(outputDir, 'translated');
const offlineBaseUrl = 'http://offline-replay.invalid/v1';
const offlineModel = 'mimo-v2.6-flash';
const dummyApiKey = 'offline-replay-only-not-a-secret';
const challengeDigits = '86890530';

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

function loadReplayResponses() {
  const lines = fs.readFileSync(replayPath, 'utf8').split(/\r?\n/).filter(Boolean);
  const all = lines.map(line => JSON.parse(line));
  const replay = all.slice(-3);
  assert.equal(replay.length, 3, 'the offline replay fixture must contain its last three real synthetic responses');
  assert.equal(replay[0].content, challengeDigits, 'the first replayed response must match the fixed local image challenge');
  assert.equal(replay[0].finishReason, 'stop');
  assert.equal(replay[1].finishReason, 'stop');
  assert.equal(replay[2].finishReason, 'stop');
  return replay;
}

async function main() {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(sourceFixture, sourcePdf);

  const replay = loadReplayResponses();
  const originalFetch = global.fetch;
  const originalRandomInt = crypto.randomInt;
  let fixedChallenge = false;
  const calls = [];
  let unexpectedRequests = 0;
  let replayIndex = 0;

  crypto.randomInt = function(...args) {
    if (!fixedChallenge && args.length >= 2 && args[0] === 0 && args[1] === 100000000) {
      fixedChallenge = true;
      return Number(challengeDigits);
    }
    return originalRandomInt.apply(this, args);
  };

  global.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.origin !== new URL(offlineBaseUrl).origin || url.pathname !== '/v1/chat/completions') {
      unexpectedRequests += 1;
      throw new Error(`离线回放拒绝任何其它网络请求：${url.origin}${url.pathname}`);
    }
    if (replayIndex >= replay.length) throw new Error('离线回放响应已用尽，拒绝访问网络');
    assert.equal(init.method, 'POST');
    assert.match(String(init.headers?.Authorization || ''), /^Bearer offline-replay-only-not-a-secret$/);
    const request = JSON.parse(String(init.body || '{}'));
    assert.equal(request.model, offlineModel);
    const message = request.messages?.find(item => item.role === 'user');
    const content = Array.isArray(message?.content) ? message.content : [];
    const promptText = content.filter(item => item.type === 'text').map(item => item.text).join('\n');
    const kind = /eight digit code/i.test(promptText) ? 'vision-challenge'
      : /This is page 1 of 2/.test(promptText) ? 'page-1'
        : /This is page 2 of 2/.test(promptText) ? 'page-2' : 'unexpected';
    assert.notEqual(kind, 'unexpected', 'every model request must be the challenge or a known synthetic page');
    assert.ok(content.some(item => item.type === 'image_url'), `${kind} request must include its local PDF/challenge image`);
    const recorded = replay[replayIndex++];
    calls.push({ kind, model: request.model, finishReason: recorded.finishReason, status: recorded.status });
    const response = {
      id: `offline-replay-${replayIndex}`,
      object: 'chat.completion',
      created: 0,
      model: offlineModel,
      choices: [{ index: 0, message: { role: 'assistant', content: recorded.content }, finish_reason: recorded.finishReason }],
      usage: recorded.usage
    };
    return new Response(JSON.stringify(response), {
      status: recorded.status,
      headers: { 'content-type': 'application/json' }
    });
  };

  let win = null;
  let shutdownIpc = null;
  try {
    await app.whenReady();
    const config = require('../src/main/config');
    const petWin = require('../src/main/pet/window');
    const { registerIpc, shutdownIpc: shutdown } = require('../src/main/ipc');
    const registry = require('../src/main/core/registry');
    const ctl = {
      cacheReady: Promise.resolve(),
      buildMenu: () => ({ popup() {} }),
      refreshMenu() {},
      showPet() { petWin.getPetWindow()?.show(); },
      hidePet() { petWin.getPetWindow()?.hide(); },
      testModelConnectivity: async () => ({ ok: true }),
      testParserConnectivity: async () => ({ ok: true }),
      startConnectivityChecks() {},
      getModelStatus: () => 'ok',
      getParserStatus: () => 'ok',
      getConnectivityStatus: () => ({ model: 'ok', parser: 'ok', modelRequestId: 0, parserRequestId: 0 }),
      setModelStatus() {},
      setParserStatus() {},
      activateModel: async () => ({ ok: true }),
      onQuit: () => app.quit()
    };

    config.initStore();
    config.saveConfig({
      translate: {
        provider: 'mimo',
        baseUrl: offlineBaseUrl,
        apiKey: dummyApiKey,
        model: offlineModel,
        multimodal: false,
        targetLang: 'zh',
        thinking: 'off',
        maxRetries: 0
      },
      parser: { mode: 'cloud', mineruToken: 'offline-mineru-placeholder', modelVersion: 'vlm', isOcr: false, language: 'ch' },
      output: {
        libraryDir,
        content: 'mono',
        formats: ['md', 'html', 'docx', 'pdf'],
        renderMath: true,
        allowExternalImages: false
      },
      onboardingDone: true
    });
    registerIpc(ctl);
    shutdownIpc = shutdown;

    const initialConfig = config.getConfig();
    assert.equal(initialConfig.translate.multimodal, false);
    assert.equal(initialConfig.parser.mineruToken, 'offline-mineru-placeholder');
    assert.deepEqual(initialConfig.output.formats.slice().sort(), ['docx', 'html', 'md', 'pdf']);

    win = petWin.createPetWindow();
    if (win.webContents.isLoading()) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('桌宠 renderer 加载超时')), 20000);
        win.webContents.once('did-finish-load', () => { clearTimeout(timer); resolve(); });
      });
    }
    win.show();
    await waitForRenderer(win, '() => Boolean(window.pt && window.__pt?.config && document.getElementById("menuMultimodal"))', '真实preload与renderer启动');

    await win.webContents.executeJavaScript(`document.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))`);
    await waitForRenderer(win, '() => !document.getElementById("menuPanel").classList.contains("is-hidden")', '右键菜单打开');
    const beforeToggle = await win.webContents.executeJavaScript(`(() => ({
      checked: document.getElementById('menuMultimodal').checked,
      parserDisabled: document.getElementById('menuConfigParser').disabled,
      parserRefreshDisabled: document.getElementById('menuParserRefresh').disabled,
      parserLabel: document.getElementById('menuParserName').textContent,
      formats: ['fmtPdf','fmtDocx','fmtMd','fmtHtml'].map(id => document.getElementById(id).checked)
    }))()`);
    assert.equal(beforeToggle.checked, false);
    assert.equal(beforeToggle.parserDisabled, false);
    assert.equal(beforeToggle.parserRefreshDisabled, false);
    assert.equal(beforeToggle.parserLabel, 'MinerU');
    assert.ok(beforeToggle.formats.every(Boolean), 'the real menu must show all four selected output formats');

    await win.webContents.executeJavaScript(`(() => {
      const input = document.getElementById('menuMultimodal');
      input.click();
      return true;
    })()`);
    const enabled = await waitForRenderer(win, `async () => {
      const cfg = await window.pt.getConfig();
      const input = document.getElementById('menuMultimodal');
      return cfg.translate.multimodal === true && input.checked && document.getElementById('menuConfigParser').disabled
        ? { config: cfg.translate.multimodal, checked: input.checked, parserDisabled: true,
            refreshDisabled: document.getElementById('menuParserRefresh').disabled,
            parserLabel: document.getElementById('menuParserName').textContent,
            message: document.getElementById('bubbleBody').textContent }
        : null;
    }`, '多模态设置经preload/IPC持久化', 30000);
    assert.equal(enabled.config, true);
    assert.equal(enabled.checked, true);
    assert.equal(enabled.parserDisabled, true);
    assert.equal(enabled.refreshDisabled, true);
    assert.equal(enabled.parserLabel, '模型视觉解析');
    assert.ok(JSON.parse(fs.readFileSync(config.configFile(), 'utf8')).translate.multimodal === true,
      'the enabled mode must be saved to the isolated config file');

    win.webContents.send('pet:action', { action: 'translateFiles', payload: [sourcePdf] });
    const finishedUi = await waitForRenderer(win, `() => !window.__pt.busy && document.getElementById('bubbleTitle').textContent === '任务完成'
      ? { title: document.getElementById('bubbleTitle').textContent,
          body: document.getElementById('bubbleBody').textContent,
          outDir: window.__pt.lastOutDir,
          anim: window.__pt.anim,
          taskPhase: window.__pt.task.phase,
          progressHidden: document.getElementById('progress').classList.contains('is-hidden') }
      : null`, '实际job:start与多模态pipeline完成', 120000);
    assert.ok(finishedUi.body.includes('完成 1 篇'), finishedUi.body);
    assert.ok(finishedUi.body.includes('跨领域科学文献研究'), finishedUi.body);
    assert.equal(finishedUi.progressHidden, true, 'the completed renderer must dismiss the running-task controls');

    const recordLookup = await registry.lookup(sourcePdf, { targetFormats: ['md', 'html', 'docx', 'pdf'] });
    assert.equal(recordLookup.translated, true);
    assert.equal(recordLookup.record.multimodal, true, 'the registry record must preserve the multimodal translation mode');
    assert.equal(recordLookup.record.model, offlineModel);
    assert.deepEqual(recordLookup.existingFormats.slice().sort(), ['docx', 'html', 'md', 'pdf']);
    const files = recordLookup.record.files.map(item => ({ ...item, exists: fs.existsSync(item.path), bytes: fs.existsSync(item.path) ? fs.statSync(item.path).size : 0 }));
    assert.equal(files.length, 4);
    assert.ok(files.every(item => item.exists && item.bytes > 0), JSON.stringify(files));

    await win.webContents.executeJavaScript(`document.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))`);
    await waitForRenderer(win, '() => !document.getElementById("menuPanel").classList.contains("is-hidden")', '关闭多模态前重新打开右键菜单');
    await win.webContents.executeJavaScript(`(() => {
      const input = document.getElementById('menuMultimodal');
      input.click();
      return true;
    })()`);
    const restored = await waitForRenderer(win, `async () => {
      const cfg = await window.pt.getConfig();
      return cfg.translate.multimodal === false && document.getElementById('menuMultimodal').checked === false
        && !document.getElementById('menuConfigParser').disabled
        && !document.getElementById('menuParserRefresh').disabled
        ? { config: cfg.translate.multimodal, parserDisabled: false,
            refreshDisabled: document.getElementById('menuParserRefresh').disabled,
            parserLabel: document.getElementById('menuParserName').textContent }
        : null;
    }`, '通过真实菜单恢复MinerU模式', 30000);
    assert.equal(restored.config, false);
    assert.equal(restored.parserDisabled, false);
    assert.equal(restored.refreshDisabled, false);
    assert.equal(restored.parserLabel, 'MinerU');
    assert.equal(JSON.parse(fs.readFileSync(config.configFile(), 'utf8')).translate.multimodal, false,
      'the restored MineralU mode must be persisted');

    const disabledLookup = await registry.lookup(sourcePdf, { targetFormats: ['md', 'html', 'docx', 'pdf'] });
    assert.equal(disabledLookup.record.multimodal, true, 'changing the current mode must not rewrite the prior record');
    assert.equal(registry.translationModeMatches(disabledLookup.record, config.getConfig().translate), false,
      'the registry must not reuse a multimodal record after MinerU mode is restored');
    assert.equal(replayIndex, 3, 'the flow must consume the challenge and exactly two recorded PDF page responses');
    assert.equal(unexpectedRequests, 0);
    assert.deepEqual(calls.map(call => call.kind), ['vision-challenge', 'page-1', 'page-2']);

    const report = {
      mode: 'offline-replay; no live API or credentials',
      passed: true,
      appUserData: app.getPath('userData'),
      isolatedDataDir: dataDir,
      sourcePdf,
      persistedModes: { before: false, afterToggleOn: enabled.config, afterToggleOff: restored.config },
      ui: {
        rightClickOpenedMenu: true,
        menuCheckedBefore: beforeToggle.checked,
        menuCheckedEnabled: enabled.checked,
        parserDisabledInMultimodal: enabled.parserDisabled && enabled.refreshDisabled,
        parserRestored: restored.parserLabel
      },
      translation: {
        bubbleTitle: finishedUi.title,
        bubbleText: finishedUi.body,
        outDir: finishedUi.outDir,
        animation: finishedUi.anim,
        registryMultimodal: recordLookup.record.multimodal,
        modeMismatchPreventsReuse: !registry.translationModeMatches(disabledLookup.record, config.getConfig().translate),
        outputs: files.map(({ format, path: outputPath, bytes }) => ({ format, path: outputPath, bytes }))
      },
      offlineReplay: { responseCount: replay.length, consumed: replayIndex, calls },
      network: { allowed: false, unexpectedRequests, baseUrl: offlineBaseUrl }
    };
    fs.writeFileSync(path.join(outputDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
    console.log(`Multimodal UI→preload→IPC→pipeline replay passed: ${outputDir}`);
    console.log(JSON.stringify({ bubble: finishedUi.title, outputs: files.map(file => file.format), calls }, null, 2));
  } finally {
    if (shutdownIpc) {
      try { await shutdownIpc(); } catch (error) { console.warn('[multimodal-user-flow] IPC shutdown:', error.message); }
    }
    if (win && !win.isDestroyed()) win.destroy();
    global.fetch = originalFetch;
    crypto.randomInt = originalRandomInt;
    app.quit();
  }
}

main().catch(error => {
  console.error(error && error.stack || error);
  app.exit(1);
});
