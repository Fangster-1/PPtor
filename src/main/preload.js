'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, cb) {
  const handler = (_evt, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('pt', {

  getFilePath: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },

getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (patch) => ipcRenderer.invoke('config:save', patch),
  setMultimodal: (enabled) => ipcRenderer.invoke('translate:multimodal', enabled),
  testApi: (api) => ipcRenderer.invoke('config:testApi', api),
  listModels: (api) => ipcRenderer.invoke('config:listModels', api),
  checkModelConnectivity: () => ipcRenderer.invoke('connectivity:checkModel'),
  checkModelCatalog: () => ipcRenderer.invoke('model-catalog:check'),
  checkParserConnectivity: () => ipcRenderer.invoke('connectivity:checkParser'),
  getConnectivityStatus: () => ipcRenderer.invoke('connectivity:status'),
  setConnectivityStatus: (payload) => ipcRenderer.invoke('connectivity:setStatus', payload),
  connectivityReady: () => ipcRenderer.invoke('connectivity:rendererReady'),

modelLibrary: {
    list: () => ipcRenderer.invoke('model-library:list'),
    activate: (profileId) => ipcRenderer.invoke('model-library:activate', profileId),
    save: (profile) => ipcRenderer.invoke('model-library:save', profile),
    remove: (profileId) => ipcRenderer.invoke('model-library:remove', profileId)
  },
  listModelProfiles: () => ipcRenderer.invoke('model-library:list'),
  activateModelProfile: (profileId) => ipcRenderer.invoke('model-library:activate', profileId),
  saveModelProfile: (profile) => ipcRenderer.invoke('model-library:save', profile),
  removeModelProfile: (profileId) => ipcRenderer.invoke('model-library:remove', profileId),

  moveBy: (dx, dy) => ipcRenderer.sendSync('pet:moveBy', { dx, dy }),
  dragStart: () => ipcRenderer.send('pet:dragStart'),
  dragTo: (dx, dy) => ipcRenderer.send('pet:dragTo', { dx, dy }),
  dragEnd: (dx, dy) => ipcRenderer.sendSync('pet:dragEnd', { dx, dy }),
  setIgnoreMouse: (ignore) => ipcRenderer.send('pet:setIgnoreMouse', ignore),
  setPetScale: (scale) => ipcRenderer.send('pet:setScale', scale),
  contextMenu: () => ipcRenderer.invoke('pet:contextMenu'),
  hide: () => ipcRenderer.send('pet:hide'),
  setVisible: (visible) => ipcRenderer.invoke('pet:setVisibility', visible),
  setAlwaysOnTop: (on) => ipcRenderer.invoke('pet:alwaysOnTop', !!on),
  bringToTop: () => ipcRenderer.invoke('pet:bringToTop'),
  quitApp: () => ipcRenderer.send('app:quit'),
  petBounds: () => ipcRenderer.invoke('pet:bounds'),
  onPetBounds: (cb) => subscribe('pet:bounds', cb),
  petPointer: () => ipcRenderer.invoke('pet:pointer'),
  onPetPointer: (cb) => subscribe('pet:pointer', cb),

pickPdf: (opts) => ipcRenderer.invoke('dialog:pickPdf', opts),
  pickDirectory: () => ipcRenderer.invoke('dialog:pickDirectory'),

readClipboardFiles: (allowedExt) => ipcRenderer.invoke('clipboard:readFiles', allowedExt),

answer: (value) => ipcRenderer.invoke('ui:answer', value),

startJob: (payload) => ipcRenderer.invoke('job:start', payload),
  cancelJob: (jobId) => ipcRenderer.invoke('job:cancel', jobId),
  isBusy: () => ipcRenderer.invoke('job:busy'),

onJobResult: (cb) => subscribe('job:result', cb),

checkRegistry: (files) => ipcRenderer.invoke('registry:check', files),
  listRegistry: () => ipcRenderer.invoke('registry:list'),
  forgetRegistry: (file) => ipcRenderer.invoke('registry:forget', file),

openPath: (p) => ipcRenderer.invoke('shell:openPath', p),
  revealPath: (p) => ipcRenderer.invoke('shell:revealPath', p),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),

onProgress: (cb) => subscribe('job:progress', cb),
  onAction: (cb) => subscribe('pet:action', cb)
});
