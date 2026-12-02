'use strict';

const { ipcMain, dialog, shell, BrowserWindow } = require('electron');

const { getConfig, saveConfig, publicConfig, resolveCredentials, listModelProfiles, saveModelProfile, removeModelProfile } = require('../config');
const { testApi, flushCache, listModels } = require('../core/translator');
const { assertVisionCapability } = require('../core/multimodal');
const modelCatalog = require('../core/model-catalog');
const registry = require('../core/registry');
const { readClipboardFiles, filterPaths } = require('../clipboard');
const petWin = require('../pet/window');

const { createAskGateway } = require('./ask-gateway');
const { createJobManager } = require('./job-manager');

let askGateway = null;
let jobManager = null;

function assertSender(event) {
  if (!event?.sender) return;
  const frame = event.senderFrame;
  const windows = [petWin.getPetWindow()];
  if (!frame || frame !== event.sender.mainFrame || !windows.some(win => win?.webContents === event.sender)) {
    throw new Error('不允许的 IPC 来源');
  }
}

function handle(channel, callback) {
  ipcMain.handle(channel, (event, ...args) => { assertSender(event); return callback(event, ...args); });
}

function on(channel, callback) {
  ipcMain.on(channel, (event, ...args) => {
    try { assertSender(event); callback(event, ...args); }
    catch { event.returnValue = false; }
  });
}

function registerIpc(ctl) {
  askGateway = createAskGateway();
  jobManager = createJobManager({
    askViaPet: askGateway.askViaPet,
    getCacheReady: () => ctl.cacheReady,
    getModelCatalog: () => modelCatalog.current()
  });

handle('config:get', () => publicConfig());

  handle('config:save', async (_e, patch) => {
    patch = resolveCredentials(patch);
    const current = getConfig().translate;
    const tr = { ...current, ...(patch?.translate || {}) };
    const changesModel = patch?.translate && ['multimodal', 'apiKey', 'baseUrl', 'model', 'activeModelId'].some(key => key in patch.translate);
    if (changesModel && jobManager.isBusy()) throw new Error('当前任务正在进行，完成后再修改翻译模式或模型');
    if (changesModel && tr.multimodal === true) {
      await assertVisionCapability(tr);
      const latest = { ...getConfig().translate, ...patch.translate };
      if (['apiKey', 'baseUrl', 'model'].some(key => latest[key] !== tr[key])) throw new Error('验证期间模型配置已改变，请重新保存');
      if (jobManager.isBusy()) throw new Error('任务已经开始，完成后再修改翻译模式或模型');
    }
    const next = saveConfig(patch || {});
    ctl.refreshMenu();

    if (patch && patch.parser) {
      void ctl.testParserConnectivity({ force: true }).catch(() => {});
    }
    if (patch && patch.translate && (patch.translate.apiKey || patch.translate.baseUrl || patch.translate.model)) {
      void ctl.testModelConnectivity({ force: true }).catch(() => {});
    }
    if (patch && patch.translate && ['apiKey', 'baseUrl', 'model', 'activeModelId', 'provider'].some(key => key in patch.translate)) {
      void ctl.refreshModelCatalog?.();
    }
    return publicConfig(next);
  });

  handle('translate:multimodal', async (_e, enabled) => {
    try {
      if (jobManager.isBusy()) throw new Error('当前任务正在进行，完成后再切换翻译模式');
      if (enabled !== true && enabled !== false) throw new Error('翻译模式参数无效');
      if (enabled) {
        const selected = getConfig().translate;
        await assertVisionCapability(selected);
        const latest = getConfig().translate;
        if (['apiKey', 'baseUrl', 'model'].some(key => latest[key] !== selected[key])) throw new Error('验证期间模型配置已改变，请重新勾选多模态翻译');
        if (jobManager.isBusy()) throw new Error('任务已经开始，完成后再切换翻译模式');
      }
      const config = saveConfig({ translate: { multimodal: enabled } });
      ctl.refreshMenu();
      return { ok: true, enabled: config.translate.multimodal };
    } catch (err) {
      return { ok: false, enabled: getConfig().translate.multimodal === true, message: err.message, kind: err.kind };
    }
  });

  handle('config:testApi', async (_e, api) => {
    try {
      const r = await testApi({ ...getConfig().translate, ...resolveCredentials({ translate: api }).translate });
      ctl.setModelStatus('ok', { sample: r.sample });
      return { ok: true, message: `连接成功。示例译文：${r.sample}`, sample: r.sample };
    } catch (err) {
      ctl.setModelStatus('error', { reason: err.message || '连接失败' });
      return { ok: false, message: err.message };
    }
  });

handle('config:listModels', async (_e, api) => {
    try {
      const models = await listModels({ ...getConfig().translate, ...resolveCredentials({ translate: api || {} }).translate });
      return { ok: true, models: [...models], contexts: models.contexts || {} };
    } catch (err) {
      return { ok: false, message: err.message || String(err) };
    }
  });

handle('model-library:list', () => listModelProfiles());

  handle('model-library:activate', async (_e, profileId) => {
    if (jobManager.isBusy()) {
      return { ok: false, message: '当前任务正在进行，完成后再切换模型' };
    }
    try {
      const res = await ctl.activateModel(profileId);
      return res;
    } catch (err) {
      return { ok: false, message: err.message || String(err) };
    }
  });

  handle('model-library:save', async (_e, payload) => {
    try {
      if (jobManager.isBusy()) throw new Error('当前任务正在进行，完成后再修改模型');
      const current = getConfig().translate;
      if (payload?.profile?.id === current.activeModelId) {
        if (jobManager.isBusy()) throw new Error('当前任务正在进行，完成后再修改当前模型');
        if (current.multimodal) await assertVisionCapability({ ...current, ...payload.profile, apiKey: payload.apiKey ?? current.apiKey });
      }
      if (jobManager.isBusy()) throw new Error('任务已经开始，完成后再修改模型');
      const { profile, config } = saveModelProfile(payload?.profile || {}, payload?.apiKey);
      ctl.refreshMenu();
      if (config.translate.activeModelId === profile.id) {
        void ctl.testModelConnectivity({ force: true, verifyModel: true }).catch(() => {});
        void ctl.refreshModelCatalog?.();
      }
      return { ok: true, profile };
    } catch (err) {
      return { ok: false, message: err.message || String(err) };
    }
  });

  handle('model-library:remove', async (_e, profileId) => {
    try {
      const res = removeModelProfile(profileId);
      ctl.refreshMenu();
      return res;
    } catch (err) {
      return { ok: false, message: err.message || String(err) };
    }
  });

handle('ui:answer', (_e, value) => askGateway.answer(value));

  on('pet:moveBy', (event, delta) => {
    if (delta && Number.isFinite(delta.dx) && Number.isFinite(delta.dy)) {
      event.returnValue = petWin.moveBy(delta.dx, delta.dy);
      return;
    }
    event.returnValue = false;
  });

  on('pet:dragStart', () => petWin.dragStart());
  on('pet:dragTo', (_event, delta) => petWin.dragTo(delta?.dx, delta?.dy));
  on('pet:dragEnd', (event, delta) => {
    event.returnValue = petWin.dragEnd(delta?.dx, delta?.dy);
  });

  on('pet:setIgnoreMouse', (_e, ignore) => petWin.setIgnoreMouse(ignore));

  on('pet:setScale', (_e, scale) => petWin.applyScale(scale));

  handle('pet:contextMenu', () => {
    ctl.buildMenu().popup({ window: petWin.getPetWindow() });
    return true;
  });

  handle('model-catalog:check', async () => {
    try {
      const status = typeof ctl.refreshModelCatalog === 'function'
        ? await ctl.refreshModelCatalog()
        : await modelCatalog.check(getConfig().translate);
      return { ok: true, status };
    } catch (err) {
      return { ok: false, message: err.message || String(err), status: modelCatalog.current() };
    }
  });

  handle('connectivity:checkModel', () => ctl.testModelConnectivity({ force: true }));
  handle('connectivity:checkParser', () => ctl.testParserConnectivity({ force: true }));
  handle('connectivity:status', () => ctl.getConnectivityStatus());
  handle('connectivity:rendererReady', () => {
    ctl.startConnectivityChecks();
    return true;
  });

  handle('connectivity:setStatus', (_e, payload) => {
    if (!payload || typeof payload !== 'object') return false;
    if (payload.model) ctl.setModelStatus(payload.model, { reason: payload.reason, sample: payload.sample });
    if (payload.parser) ctl.setParserStatus(payload.parser, { reason: payload.reason });
    return true;
  });

  handle('dialog:pickDirectory', async () => {
    const r = await dialog.showOpenDialog(petWin.getPetWindow(), {
      title: '选择翻译文档库（所有译文都归档到这里）',
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return r.filePaths[0];
  });

  on('app:quit', () => ctl.onQuit());

  on('pet:hide', () => ctl.hidePet());
  on('pet:scale', (_e, scale) => petWin.applyScale(scale));

handle('pet:bounds', () => petWin.getPetBounds());
  handle('pet:pointer', () => petWin.getCursorPosition());

  handle('pet:setVisibility', (_e, visible) => {
    if (visible) ctl.showPet();
    else ctl.hidePet();
    return true;
  });

  handle('pet:alwaysOnTop', (_e, on) => {
    try {
      petWin.setAlwaysOnTop(!!on);
      return { ok: true };
    } catch (err) {
      return { ok: false, message: (err && err.message) || String(err) };
    }
  });

  handle('pet:bringToTop', () => {
    try {
      petWin.bringToTop();
      return { ok: true };
    } catch (err) {
      return { ok: false, message: (err && err.message) || String(err) };
    }
  });

  handle('pet:ensureVisible', () => {
    try {
      petWin.ensureVisible();
      return { ok: true };
    } catch (err) {
      return { ok: false, message: (err && err.message) || String(err) };
    }
  });

handle('dialog:pickPdf', async (_e, opts) => {
    const multi = !!(opts && opts.multi);
    const r = await dialog.showOpenDialog(petWin.getPetWindow(), {
      title: multi ? '选择要翻译的论文' : '选择要翻译的 PDF',
      properties: multi ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: [{ name: 'PDF 文档', extensions: ['pdf'] }]
    });
    if (r.canceled || !r.filePaths.length) return multi ? [] : null;
    return multi ? r.filePaths : r.filePaths[0];
  });

handle('clipboard:readFiles', (_e, allowedExt) => {
    const { files, source } = readClipboardFiles();
    const { files: ok, rejected } = filterPaths(files, allowedExt || ['.pdf']);
    return { ok, rejected, source };
  });

handle('job:start', (_e, payload) => jobManager.start(payload));
  handle('job:cancel', (_e, jobId) => jobManager.cancel(jobId));
  handle('job:busy', () => jobManager.isBusy());

handle('registry:check', (_e, files) => jobManager.checkFiles(files));
  handle('registry:list', () => registry.list());

  handle('registry:forget', async (_e, file) => {
    try {
      await registry.forget(file);
      return { ok: true };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  });

handle('shell:openPath', (_e, target) => shell.openPath(String(target || '')));

  handle('shell:revealPath', (_e, target) => {
    shell.showItemInFolder(String(target || ''));
    return true;
  });

handle('shell:openExternal', (_e, url) => {
    const target = String(url || '');
    if (!/^https?:\/\//i.test(target)) return { ok: false, message: '仅支持 http(s) 链接' };
    shell.openExternal(target);
    return { ok: true };
  });
}

async function shutdownIpc() {
  if (askGateway) askGateway.shutdown();
  if (jobManager) await jobManager.shutdown();
  await flushCache();
}

module.exports = { registerIpc, shutdownIpc };
