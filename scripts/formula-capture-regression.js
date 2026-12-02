'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const { markdownToDocx } = require('../src/main/core/docx');
const { unzip } = require('../src/main/core/zip');
const output = require('./test-output')('formula-capture');
app.setPath('userData', path.join(output, 'electron-data'));
app.on('window-all-closed', () => {});
let inject = true;
let failureMode = 'once';
let attempts = 0;
app.on('web-contents-created', (_event, contents) => {
  const capture = contents.capturePage.bind(contents);
  contents.capturePage = (...args) => {
    attempts++;
    if (failureMode === 'persistent') return Promise.reject(new Error('UnknownVizError'));
    if (failureMode === 'other') return Promise.reject(new Error('non-recoverable capture failure'));
    if (inject) {
      inject = false;
      return Promise.reject(new Error('UnknownVizError'));
    }
    return capture(...args);
  };
});

app.whenReady().then(async () => {
  const initialWindows = BrowserWindow.getAllWindows().length;
  const formula = `$$\\textcolor{red}{${'M'.repeat(115)}}$$`;
  for (let index = 0; index < 6; index++) {
    const docx = await markdownToDocx(formula, { title: 'Formula capture regression' });
    const xml = unzip(docx).find(entry => entry.name === 'word/document.xml').data.toString('utf8');
    assert.match(xml, /<w:drawing\b/, 'a transient compositor error must not discard a renderable formula image');
    assert.equal(BrowserWindow.getAllWindows().length, initialWindows, 'formula windows must be released');
    if (index === 0) fs.writeFileSync(path.join(output, 'recovered-formula.docx'), docx);
  }
  assert.ok(attempts >= 7, 'the injected failure must be retried');
  for (const [mode, expectedAttempts] of [['persistent', 3], ['other', 1]]) {
    failureMode = mode;
    const before = attempts;
    const docx = await markdownToDocx(formula, { title: 'Formula source fallback' });
    const xml = unzip(docx).find(entry => entry.name === 'word/document.xml').data.toString('utf8');
    assert.equal(attempts - before, expectedAttempts, 'retry count must be bounded and error-specific');
    assert.ok(xml.includes('textcolor{red}') && xml.includes('M'.repeat(115)), 'complete TeX must survive an unrecoverable capture');
    assert.equal(BrowserWindow.getAllWindows().length, initialWindows);
  }
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify({ ok: true, documents: 8, successfulRasterExports: 6, fallbackExports: 2, injectedTransientErrors: 1, persistentFailureAttempts: 3, otherFailureAttempts: 1, captureAttempts: attempts }, null, 2));
  console.log(`Formula capture passed: eight DOCX exports, ${attempts} capture attempts, bounded fallback and no leaked windows.`);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
