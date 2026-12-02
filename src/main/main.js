'use strict';

const { app, dialog, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { initStore, getConfig, saveConfig, activateModelProfile } = require('./config');
const { configFile, cacheDir, root: dataRoot } = require('./paths');
const petWin = require('./pet/window');
const { createTray, refreshTray } = require('./tray');
const { buildPetMenu } = require('./menu');
const { registerIpc, shutdownIpc } = require('./ipc');
const { initCache, initGlossary, checkConnectivity } = require('./core/translator');
const { checkParserConnectivity } = require('./core/parser');
const { assertVisionCapability } = require('./core/multimodal');
const modelCatalog = require('./core/model-catalog');
const { getTrayDotIcon } = require('./tray-dot');

const resolveLibraryDir = () => path.resolve(
  dataRoot(),
  ((getConfig().output && getConfig().output.libraryDir) || '').trim() || 'translated'
);

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', event => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (['https:', 'http:'].includes(parsed.protocol)) void shell.openExternal(parsed.href).catch(() => {});
    } catch {}
    return { action: 'deny' };
  });
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  contents.session.setPermissionCheckHandler(() => false);
});

const isSmoke = process.argv.includes('--smoke');

const useGpuDiagnostic = isSmoke && process.argv.includes('--smoke-gpu');
const forceDisableGpu = process.argv.includes('--disable-gpu');

if (isSmoke && !String(process.env.PPTOR_DATA_DIR || '').trim()) {

  process.env.PPTOR_DATA_DIR = path.join(os.tmpdir(), 'pptor-smoke', String(process.pid));
}

if ((isSmoke && !useGpuDiagnostic) || forceDisableGpu) {

  app.disableHardwareAcceleration();
}

app.setAppUserModelId('com.pptor.translator');

const runtimeData = isSmoke
  ? path.join(process.env.PPTOR_DATA_DIR, 'userData')
  : path.join(cacheDir(), 'electron');
fs.mkdirSync(runtimeData, { recursive: true });
app.setPath('userData', runtimeData);

let isQuitting = false;
let trayCtx = null;

function createConnectivityTracker({ target, isConfigured, runCheck, onStateChange, sendToPet }) {
  let status = 'idle';
  let testing = false;
  let activePromise = null;

  let requestId = 0;

  async function test({ force = false, verifyModel = false } = {}) {
    if (activePromise && !force) return activePromise;
    const myId = ++requestId;
    if (!isConfigured()) {
      status = 'unconfigured';
      testing = false;
      activePromise = null;
      onStateChange();
      sendToPet('connectivity:done', { target, requestId: myId, ok: false, reason: 'unconfigured' });
      return { ok: false, reason: 'unconfigured' };
    }

    testing = true;
    status = 'testing';
    onStateChange();
    sendToPet('connectivity:start', { target, requestId: myId });

    const task = (async () => {
      let result = { ok: false };
      try {
        result = await runCheck({ verifyModel });
      } catch (err) {
        result = { ok: false, reason: err.message || '连接失败' };
      } finally {

        if (myId !== requestId) return;
        status = result.ok ? 'ok' : 'error';
        testing = false;
        if (activePromise === task) activePromise = null;
        onStateChange();
        sendToPet('connectivity:done', { target, requestId: myId, ok: result.ok, reason: result.reason, sample: result.sample });
      }
      return result;
    })();
    activePromise = task;
    return task;
  }

function setStatus(next, details = {}) {
    requestId += 1;
    status = next;
    testing = false;
    activePromise = null;
    onStateChange();
    sendToPet('connectivity:done', {
      target, requestId, ok: next === 'ok', reason: details.reason, sample: details.sample
    });
  }

  return {
    test,
    setStatus,
    getStatus: () => status,
    isTesting: () => testing,
    currentRequestId: () => requestId
  };
}

function createController() {
  const sendToPet = (action, payload) => {
    const win = petWin.getPetWindow();
    if (win && !win.isDestroyed()) win.webContents.send('pet:action', { action, payload });
  };

  const showPet = () => {
    const win = petWin.getPetWindow();
    if (!win || win.isDestroyed()) {
      createWindow();
      return;
    }
    const wasHidden = !win.isVisible();
    saveConfig({ pet: { hidden: false } });
    if (wasHidden) {

      try {
        petWin.showAtStartupPosition();
      } catch {

        win.show();
      }
    } else {
      try {
        petWin.ensureVisible();
      } catch {              }
      win.show();
    }

    try {
      win.setAlwaysOnTop(true, 'floating');
    } catch {              }
    if (typeof petWin.bringToTop === 'function') {
      petWin.bringToTop();
    } else {
      win.moveTop();
      win.focus();
    }

    sendToPet('pet:shown');
    refreshTray(trayCtx);
  };

  const hidePet = () => {
    saveConfig({ pet: { hidden: true } });
    const win = petWin.getPetWindow();
    if (win) win.hide();
    refreshTray(trayCtx);
  };

  const quit = () => {
    isQuitting = true;
    app.quit();
  };

  const askForPdf = async () => {
    const r = await dialog.showOpenDialog(petWin.getPetWindow(), {
      title: '选择要翻译的论文',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF 文档', extensions: ['pdf'] }]
    });
    if (r.canceled || !r.filePaths.length) return;
    showPet();
    sendToPet('translateFiles', r.filePaths);
  };

const askForLibraryDir = async () => {
    const r = await dialog.showOpenDialog(petWin.getPetWindow(), {
      title: '选择翻译文档库（所有译文都归档到这里）',
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths[0]) return;
    saveConfig({ output: { libraryDir: r.filePaths[0] } });
    refreshTray(trayCtx);
    sendToPet('toast', `翻译文档库已设为：${r.filePaths[0]}`);
  };

const SPIN_FRAMES = ['🗘', '⭮', '⮔', '⭯'];
  let spinFrame = 0;
  let spinTimer = null;

  const startSpinning = () => {
    if (spinTimer) return;

    spinTimer = setInterval(() => {
      spinFrame = (spinFrame + 1) % SPIN_FRAMES.length;
    }, 500);
  };

  const syncTray = () => {
    if (modelTracker.isTesting() || parserTracker.isTesting()) {
      startSpinning();
    } else if (spinTimer) {
      clearInterval(spinTimer);
      spinTimer = null;
      spinFrame = 0;
    }
    refreshTray(trayCtx);
  };

const modelTracker = createConnectivityTracker({
    target: 'model',
    isConfigured: () => !!getConfig().translate?.apiKey,

    runCheck: (opts) => getConfig().translate.multimodal === true
      ? assertVisionCapability(getConfig().translate).then(() => ({ ok: true }))
      : checkConnectivity(getConfig().translate, opts),
    onStateChange: syncTray,
    sendToPet
  });

  const parserTracker = createConnectivityTracker({
    target: 'parser',
    isConfigured: () => {
      const p = getConfig().parser;
      return p?.mode === 'local' || !!p?.mineruToken;
    },
    runCheck: () => checkParserConnectivity(getConfig().parser),
    onStateChange: syncTray,
    sendToPet
  });

  const refreshModelCatalog = async () => {
    modelCatalog.reset();
    const status = await modelCatalog.check(getConfig().translate);
    sendToPet('model-catalog', status);
    return status;
  };

  let connectivityChecksStarted = false;
  const startConnectivityChecks = () => {
    if (connectivityChecksStarted) return;
    connectivityChecksStarted = true;
    void modelTracker.test();
    void refreshModelCatalog();
    if (!getConfig().translate.multimodal) void parserTracker.test();
  };

const onAction = (action, payload) => {
    switch (action) {
      case 'pickAndTranslate':
        askForPdf();
        break;

      case 'pasteTranslate':
        sendToPet('pasteTranslate');
        break;

      case 'pick:libraryDir':
        askForLibraryDir();
        break;

      case 'open:libraryDir': {
        const dir = resolveLibraryDir();
        if (dir && fs.existsSync(dir)) {
          shell.openPath(dir);
        } else {
          showPet();
          sendToPet('toast', dir ? `文档库路径不存在：${dir}` : '尚未设置翻译文档库（默认保存在源文件同目录）');
        }
        break;
      }

      case 'refresh':
        refreshTray(trayCtx);
        break;

      case 'testModelConnection':
        void modelTracker.test({ force: true });
        break;

      case 'testParserConnection':
        void parserTracker.test({ force: true });
        break;

      case 'pet:scale':
        petWin.applyScale(payload);
        break;

      case 'pet:hide':
        hidePet();
        break;

      case 'help':
      case 'wizard:translate':
      case 'wizard:parser':
      case 'toast':
        showPet();
        sendToPet(action, payload);
        break;

      default:
        sendToPet(action, payload);
    }
  };

  const menuCtx = {
    onAction,
    onQuit: quit,
    getModelStatus: modelTracker.getStatus,
    getParserStatus: parserTracker.getStatus,
    getSpinFrame: () => spinFrame
  };

  const buildMenu = () => buildPetMenu(menuCtx);

  const buildTrayMenu = () => {
    const cfg = getConfig();
    const win = petWin.getPetWindow();
    const visible = !!(win && win.isVisible());

    const items = [];

    if (visible) {
      items.push({ label: '隐藏宠物', click: hidePet });
    } else {
      items.push({ label: '显示宠物', click: showPet });
    }
    items.push({ type: 'separator' });
    const parserModeName = cfg.parser?.mode === 'local' ? '本地 MinerU' : '云端 API';

    items.push(
      { label: '翻译论文…', click: askForPdf },
      { type: 'separator' },
      {
        label: cfg.translate?.apiKey ? `模型：${cfg.translate.model}` : '模型：未配置',
        icon: getTrayDotIcon(cfg.translate?.apiKey ? modelTracker.getStatus() : 'unconfigured'),
        click: () => onAction('wizard:translate')
      },
      {
        label: cfg.translate.multimodal ? '解析：模型视觉解析' : cfg.parser?.mode === 'local' || cfg.parser?.mineruToken
          ? `解析：${parserModeName}`
          : `解析：${parserModeName}（未配置）`,
        icon: getTrayDotIcon(
          cfg.translate.multimodal ? modelTracker.getStatus() : cfg.parser?.mode === 'local' || cfg.parser?.mineruToken ? parserTracker.getStatus() : 'unconfigured'
        ),
        enabled: !cfg.translate.multimodal,
        click: () => onAction('wizard:parser')
      },
      { type: 'separator' },
      { label: '退出', click: quit }
    );
    return items;
  };

  return {
    onAction,
    buildMenu,
    refreshMenu: () => {
      refreshTray(trayCtx);
    },
    showPet,
    hidePet,
    activateModel: async (profileId) => {
      const { activeProfile, config } = activateModelProfile(profileId);
      let multimodalWarning = '';
      if (config.translate.multimodal === true) {
        try { await assertVisionCapability(config.translate); }
        catch (err) {
          saveConfig({ translate: { multimodal: false } });
          multimodalWarning = `多模态翻译已关闭：${err.message}`;
        }
      }
      void refreshModelCatalog();
      refreshTray(trayCtx);
      sendToPet('model-library:changed', { activeModelId: profileId, profile: activeProfile });

      const hasKey = Boolean(config?.translate?.apiKey);
      if (hasKey) {
        void modelTracker.test({ force: true, verifyModel: true }).catch(() => {});
      }
      return {
        ok: true,
        activeProfile: JSON.parse(JSON.stringify(activeProfile)),
        hasKey,
        multimodalWarning,
        requestId: modelTracker.currentRequestId()
      };
    },
    testModelConnectivity: (options) => modelTracker.test(options),
    testParserConnectivity: (options) => parserTracker.test(options),
    startConnectivityChecks,
    getModelStatus: modelTracker.getStatus,
    getParserStatus: parserTracker.getStatus,
    getConnectivityStatus: () => ({
      model: modelTracker.getStatus(),
      parser: parserTracker.getStatus(),
      modelRequestId: modelTracker.currentRequestId(),
      parserRequestId: parserTracker.currentRequestId(),
      catalog: modelCatalog.current()
    }),
    refreshModelCatalog,
    getModelCatalogStatus: () => modelCatalog.current(),
    setModelStatus: (status, details) => modelTracker.setStatus(status, details),
    setParserStatus: (status, details) => parserTracker.setStatus(status, details),
    onQuit: quit,
    start() {
      trayCtx = { buildTrayMenu, onShowPet: showPet };
      createWindow();
      createTray(trayCtx);

      setTimeout(startConnectivityChecks, 8000);

      try {
        const { wasPlaintextFallback, clearPlaintextFallback } = require('./config');
        if (wasPlaintextFallback()) {
          clearPlaintextFallback();
          setTimeout(() => sendToPet('toast', '提醒：当前 API Key 未能加密（safeStorage 不可用），为明文保存。请勿将本目录随意分享。'), 2500);
        }
      } catch {              }
    }
  };
}

function createWindow() {
  const win = petWin.createPetWindow();

  win.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      win.hide();
      saveConfig({ pet: { hidden: true } });
      refreshTray(trayCtx);
    }
  });

  return win;
}

let controller = null;

const gotSingleLock = isSmoke ? true : app.requestSingleInstanceLock();

if (!gotSingleLock) {

  app.on('ready', () => {
    if (isSmoke) {

      console.log('[smoke] 单实例锁被占用 —— 已有另一个实例在运行');
      app.exit(0);
      return;
    }

    dialog.showMessageBoxSync({
      type: 'info',
      title: 'PPtor',
      message: '桌宠已经在运行了',
      detail:
        '看不到宠物的话，点系统托盘图标召回。\n' +
        '若上次异常退出留下了残留进程，请先结束 electron.exe 再启动：\n' +
        '    taskkill /F /IM electron.exe',
      buttons: ['知道了'],
      noLink: true
    });
    app.quit();
  });
} else {
  app.on('second-instance', () => {
    if (controller) controller.showPet();
  });

  app.whenReady().then(async () => {
    initStore();
    initGlossary(require('node:path').join(require('node:path').dirname(configFile()), 'glossary.txt'));
    const cacheReady = initCache(cacheDir());

    controller = createController();
    registerIpc({
      cacheReady,
      buildMenu: () => controller.buildMenu(),
      refreshMenu: () => controller.refreshMenu(),
      showPet: () => controller.showPet(),
      hidePet: () => controller.hidePet(),

      testModelConnectivity: (options) => controller.testModelConnectivity(options),
      testParserConnectivity: (options) => controller.testParserConnectivity(options),
      startConnectivityChecks: () => controller.startConnectivityChecks(),
      getModelStatus: () => controller.getModelStatus(),
      getParserStatus: () => controller.getParserStatus(),
      getConnectivityStatus: () => controller.getConnectivityStatus(),
      setModelStatus: (status, details) => controller.setModelStatus(status, details),
      setParserStatus: (status, details) => controller.setParserStatus(status, details),
      activateModel: (profileId) => controller.activateModel(profileId),
      onQuit: () => controller.onQuit()
    });
    controller.start();

    if (isSmoke) {
      const { runSmoke } = require('./smoke');
      runSmoke();
    }

    app.on('activate', () => {
      if (!petWin.getPetWindow()) createWindow();
      else controller.showPet();
    });
  }).catch((err) => {
    console.error('[startup] 初始化失败：', err && err.stack ? err.stack : err);
    if (isSmoke) {
      app.exit(1);
      return;
    }
    dialog.showErrorBox('PPtor 启动失败', (err && err.message) || String(err));
    app.quit();
  });
}

app.on('window-all-closed', () => {

});

let shutdownPromise = null;
let shutdownComplete = false;
app.on('before-quit', (event) => {
  if (shutdownComplete) return;
  event.preventDefault();
  isQuitting = true;
  if (!shutdownPromise) {
    shutdownPromise = shutdownIpc()
      .catch((err) => console.warn('[shutdown] 清理失败：', err.message))
      .finally(() => {
        shutdownComplete = true;
        app.quit();
      });
  }
});
