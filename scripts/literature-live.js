'use strict';

const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

if (!process.argv.includes('--live') || !process.argv.includes('--smoke')) {
  throw new Error('单篇在线验收需显式指定 --live --smoke');
}
const sourceRoot = path.resolve(process.argv.find(a => a.startsWith('--config-root='))?.slice(14) || 'dist');
const input = process.argv.find(arg => arg.startsWith('--input='))?.slice(8);
if (!input || path.extname(input).toLowerCase() !== '.pdf') throw new Error('请用 --input=<PDF 路径> 指定本次获准上传的论文');
const pdfPath = path.resolve(input);
const output = require('./test-output')('paper-live');
process.env.PPTOR_DATA_DIR = output;
const profile = path.join(sourceRoot, 'cache', 'electron');
app.setPath('userData', fs.existsSync(profile) ? profile : path.join(output, 'electron-data'));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

async function run() {
  const { initStore, getConfig, getCredentialDecryptStatus } = require('../src/main/config');
  const { runOne } = require('../src/main/core/pipeline');
  const { printHtmlToPdf } = require('../src/main/pet/pdf-print');
  const { configFile, cacheDir } = require('../src/main/paths');
  const { initCache } = require('../src/main/core/translator');
  const { createCancelSignal } = require('../src/main/core/async');
  const sourceSha256 = crypto.createHash('sha256').update(fs.readFileSync(pdfPath)).digest('hex');
  const sourceFile = path.join(sourceRoot, 'config', 'settings.json');
  const isolatedFile = configFile();
  fs.copyFileSync(sourceFile, isolatedFile, fs.constants.COPYFILE_EXCL);
  try { initStore(); } finally { fs.unlinkSync(isolatedFile); }
  const config = getConfig();
  const ready = { translation: Boolean(config.translate.apiKey), parser: Boolean(config.parser.mineruToken) };
  const report = { sourceSha256, model: config.translate.model, ready, decrypt: getCredentialDecryptStatus(), onlineStarted: false };
  const save = () => fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  save();
  if (!ready.translation || (!config.translate.multimodal && !ready.parser)) {
    console.log(JSON.stringify({ output, ...report }));
    app.exit(2);
    return;
  }
  config.output = { ...config.output, formats: ['pdf', 'docx', 'md'], content: 'mono', libraryDir: path.join(output, 'translated') };
  await initCache(cacheDir());
  let last = '';
  report.onlineStarted = true;
  save();
  const result = await runOne({ pdfPath, config, signal: createCancelSignal(),
    printPdf: (html, pdfPath, opts) => printHtmlToPdf({ html, pdfPath, ...opts }),
    report: ({ stage, percent }) => {
      const key = stage + ' ' + (Number.isFinite(percent) ? Math.floor(percent / 10) * 10 : '');
      if (key !== last) console.log(key);
      last = key;
    } });
  report.files = result.files;
  report.stats = result.stats;
  save();
  console.log(output);
  app.exit(result.stats.failedSegments ? 1 : 0);
}
app.whenReady().then(run).catch(err => {
  console.error('在线验收中止', err.code || err.name, String(err.message).replace(/https?:\/\/\S+/g, '[URL]').replace(/Bearer\s+\S+/gi, '[credential]'));
  app.exit(1);
});
