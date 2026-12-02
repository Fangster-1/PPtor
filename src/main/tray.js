'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { Tray, Menu, nativeImage } = require('electron');

let tray = null;

function getTrayIcon() {
  const candidates = [
    path.join(__dirname, '..', '..', 'assets', 'tray.png'),
    path.join(__dirname, '..', '..', 'build', 'icon.ico')
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const img = nativeImage.createFromPath(p);
        if (!img.isEmpty()) return img;
      }
    } catch {

    }
  }
  return nativeImage.createEmpty();
}

function createTray(ctx) {
  tray = new Tray(getTrayIcon());
  tray.setToolTip('PPtor · 拖入 PDF 即可翻译 · 单击托盘召回宠物');
  tray.setContextMenu(Menu.buildFromTemplate(ctx.buildTrayMenu()));
  tray.on('click', () => ctx.onShowPet());
  tray.on('double-click', () => ctx.onShowPet());
  return tray;
}

function refreshTray(ctx) {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate(ctx.buildTrayMenu()));
}

function getTray() {
  return tray;
}

module.exports = { createTray, refreshTray, getTray, getTrayIcon };
