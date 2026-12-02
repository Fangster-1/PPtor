'use strict';

const { contextBridge, ipcRenderer } = require('electron');

let resolveDocument;
const documentBytes = new Promise(resolve => {
  resolveDocument = resolve;
});

ipcRenderer.once('pptor:pdf-region:load-document', (_event, bytes) => {
  resolveDocument(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
});

contextBridge.exposeInMainWorld('pptorPdfRegionHost', Object.freeze({
  waitForDocument: () => documentBytes
}));
