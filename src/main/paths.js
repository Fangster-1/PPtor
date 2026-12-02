'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

let cacheRoot = null;
const IS_SMOKE = process.argv.includes('--smoke');

function configuredDataRoot() {
  if (!IS_SMOKE) return '';
  const value = String(process.env.PPTOR_DATA_DIR || '').trim();
  return value ? path.resolve(value) : path.join(require('node:os').tmpdir(), 'pptor-smoke', String(process.pid));
}

function root() {
  if (cacheRoot) return cacheRoot;

  const isolated = configuredDataRoot();
  if (isolated) {
    cacheRoot = isolated;
    return cacheRoot;
  }

  if (process.env.PORTABLE_EXECUTABLE_DIR) {

    cacheRoot = process.env.PORTABLE_EXECUTABLE_DIR;
  } else if (app && app.isPackaged) {
    const exeDir = path.dirname(app.getPath('exe'));
    const parentDir = path.dirname(exeDir);
    if (path.basename(exeDir).toLowerCase() === 'win-unpacked' && fs.existsSync(path.join(parentDir, 'config', 'settings.json'))) {
      cacheRoot = parentDir;
    } else {
      cacheRoot = exeDir;
    }
  } else {
    const projectRoot = path.resolve(__dirname, '..', '..');
    const rootConfig = path.join(projectRoot, 'config', 'settings.json');
    const distConfig = path.join(projectRoot, 'dist', 'config', 'settings.json');
    if (!fs.existsSync(rootConfig) && fs.existsSync(distConfig)) {
      cacheRoot = path.join(projectRoot, 'dist');
    } else {
      cacheRoot = projectRoot;
    }
  }
  return cacheRoot;
}

function ensure(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {

  }
  return dir;
}

module.exports = {
  root,
  isSmoke: () => IS_SMOKE,

  configFile: () => path.join(ensure(path.join(root(), 'config')), 'settings.json'),

dataFile: (name) => path.join(ensure(path.join(root(), 'config')), name),

  cacheDir: () => ensure(path.join(root(), 'cache'))
};
