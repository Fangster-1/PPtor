'use strict';

const path = require('node:path');
const { BrowserWindow, screen } = require('electron');

const { getConfig, saveConfig } = require('../config');

const PET_W = 192;
const PET_H = 208;
const PAD_X = 64;
const PAD_TOP = 380;
const PAD_BOTTOM = 16;

let petWindow = null;
let ignoringMouse = false;
let cursorWatchTimer = null;
let dragOrigin = null;
let dragTarget = null;

const MIN_WINDOW_W = 320;

function computeSize(scale) {

  const s = Math.max(0.5, Math.min(2, Number(scale) || 1));
  const petW = Math.round(PET_W * s);
  const petH = Math.round(PET_H * s);
  const width = Math.max(MIN_WINDOW_W, petW + PAD_X * 2);
  const padX = Math.round((width - petW) / 2);
  return {
    width,
    height: petH + PAD_TOP + PAD_BOTTOM,
    petW,
    petH,
    padX,
    scale: s
  };
}

function petRectAt(winX, winY, w, h) {
  const s = Math.max(0.5, Math.min(2, (h - PAD_TOP - PAD_BOTTOM) / PET_H));
  const petW = Math.round(PET_W * s);
  const petH = Math.round(PET_H * s);
  const padX = Math.round((w - petW) / 2);
  return {
    x: Math.round(winX + padX),
    y: winY + PAD_TOP,
    width: petW,
    height: petH
  };
}

function windowPosForPet(petX, petY, w, h = 604) {
  const s = Math.max(0.5, Math.min(2, (h - PAD_TOP - PAD_BOTTOM) / PET_H));
  const petW = Math.round(PET_W * s);
  const padX = Math.round((w - petW) / 2);
  return { x: Math.round(petX - padX), y: Math.round(petY - PAD_TOP) };
}

function getPetBounds() {
  if (!petWindow || petWindow.isDestroyed()) return null;
  try {
    const b = petWindow.getBounds();
    const pet = petRectAt(b.x, b.y, b.width, b.height);
    const { workArea } = screen.getDisplayMatching(pet);
    return { pet, workArea };
  } catch {
    return null;
  }
}

let boundsTimer = null;

function emitPetBounds() {
  if (!petWindow || petWindow.isDestroyed()) return;
  try {
    const data = getPetBounds();
    if (data) petWindow.webContents.send('pet:bounds', data);
  } catch {

  }
}

function notifyPetBoundsSoon() {
  if (boundsTimer) return;
  boundsTimer = setTimeout(() => {
    boundsTimer = null;
    emitPetBounds();
  }, 60);
}

function getCursorPosition() {
  if (!petWindow || petWindow.isDestroyed()) return null;
  const point = screen.getCursorScreenPoint();
  const bounds = petWindow.getBounds();
  return { x: point.x - bounds.x, y: point.y - bounds.y };
}

function emitCursorPosition() {
  if (!ignoringMouse || !petWindow || petWindow.isDestroyed()) return;
  try {
    const point = getCursorPosition();
    if (point) petWindow.webContents.send('pet:pointer', point);
  } catch {

  }
}

function stopCursorWatch() {
  if (!cursorWatchTimer) return;
  clearInterval(cursorWatchTimer);
  cursorWatchTimer = null;
}

function startCursorWatch() {
  if (cursorWatchTimer) return;
  emitCursorPosition();
  cursorWatchTimer = setInterval(emitCursorPosition, 50);
}

function bottomRightPosition(size, displayWorkArea) {
  const workArea = displayWorkArea || screen.getPrimaryDisplay().workArea;
  const marginX = 24;
  const marginY = 10;
  const petW = Number(size.petW) || Math.max(0, size.width - PAD_X * 2);
  const petH = Number(size.petH) || Math.max(0, size.height - PAD_TOP - PAD_BOTTOM);

  const petX = workArea.width >= petW
    ? Math.max(workArea.x, workArea.x + workArea.width - marginX - petW)
    : workArea.x;
  const petY = workArea.height >= petH
    ? Math.max(workArea.y, workArea.y + workArea.height - marginY - petH)
    : workArea.y;
  const padX = size.padX != null ? size.padX : Math.round((size.width - petW) / 2);
  return {
    x: Math.round(petX - padX),
    y: Math.round(petY - PAD_TOP)
  };
}

function createPetWindow() {
  if (petWindow && !petWindow.isDestroyed()) return petWindow;
  const cfg = getConfig();
  const size = computeSize(cfg.pet.scale);
  const pos = bottomRightPosition(size);

  petWindow = new BrowserWindow({
    width: size.width,
    height: size.height,
    x: pos.x,
    y: pos.y,
    transparent: true,
    frame: false,
    alwaysOnTop: false,
    skipTaskbar: false,
    icon: path.join(__dirname, '..', '..', '..', 'build', 'icon.ico'),
    resizable: false,
    maximizable: false,
    minimizable: true,
    fullscreenable: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    title: 'PPtor',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false
    }
  });

  const isSmokeWin = process.argv.includes('--smoke');
  petWindow.loadFile(path.join(__dirname, '..', '..', 'renderer', 'index.html'), isSmokeWin ? { query: { smoke: '1' } } : {});

  petWindow.once('ready-to-show', () => {
    if (getConfig().pet.hidden) saveConfig({ pet: { hidden: false } });
    showAtStartupPosition();
  });

  petWindow.on('move', notifyPetBoundsSoon);
  petWindow.on('resize', notifyPetBoundsSoon);

  petWindow.on('focus', () => {
    if (petWindow && !petWindow.isDestroyed()) petWindow.moveTop();
  });

  petWindow.on('closed', () => {
    dragOrigin = null;
    dragTarget = null;
    stopCursorWatch();
    ignoringMouse = false;
    petWindow = null;
  });

  return petWindow;
}

function getPetWindow() {
  return petWindow;
}

function moveBy(dx, dy) {
  if (!petWindow || petWindow.isDestroyed()) return false;
  const bounds = petWindow.getBounds();
  const size = computeSize(getConfig().pet?.scale);
  const nx = Math.round(bounds.x + dx);
  const ny = Math.round(bounds.y + dy);

  if (nx === bounds.x && ny === bounds.y && bounds.width === size.width && bounds.height === size.height) return false;
  petWindow.setBounds({ x: nx, y: ny, width: size.width, height: size.height });
  return true;
}

function applyDragTarget() {
  if (!dragOrigin || !dragTarget || !petWindow || petWindow.isDestroyed()) return false;
  const size = computeSize(getConfig().pet?.scale);
  const bounds = petWindow.getBounds();
  const x = Math.round(dragOrigin.x + dragTarget.dx);
  const y = Math.round(dragOrigin.y + dragTarget.dy);
  if (bounds.x === x && bounds.y === y && bounds.width === size.width && bounds.height === size.height) return false;
  petWindow.setBounds({ x, y, width: size.width, height: size.height });
  return true;
}

function dragStart() {
  if (!petWindow || petWindow.isDestroyed()) return false;
  dragOrigin = petWindow.getBounds();
  dragTarget = { dx: 0, dy: 0 };
  return true;
}

function dragTo(dx, dy) {
  if (!dragOrigin || !Number.isFinite(dx) || !Number.isFinite(dy)) return false;
  dragTarget = { dx, dy };
  return applyDragTarget();
}

function dragEnd(dx, dy) {
  if (!dragOrigin) return false;
  if (Number.isFinite(dx) && Number.isFinite(dy)) dragTarget = { dx, dy };
  const moved = applyDragTarget();
  dragOrigin = null;
  dragTarget = null;
  return moved;
}

function setIgnoreMouse(ignore) {
  if (!petWindow || petWindow.isDestroyed()) return;
  const next = !!ignore;
  if (next === ignoringMouse) return;
  ignoringMouse = next;
  petWindow.setIgnoreMouseEvents(next, { forward: true });
  if (next) startCursorWatch();
  else stopCursorWatch();
}

function applyScale(scale) {
  if (!petWindow || petWindow.isDestroyed()) return;
  const b = petWindow.getBounds();
  const oldRect = petRectAt(b.x, b.y, b.width, b.height);
  const size = computeSize(scale);

  const desired = {
    x: oldRect.x + oldRect.width - size.petW,
    y: oldRect.y + oldRect.height - size.petH,
    width: size.petW,
    height: size.petH
  };
  const pos = windowPosForPet(desired.x, desired.y, size.width);

  petWindow.setBounds({ x: pos.x, y: pos.y, width: size.width, height: size.height });
  saveConfig({ pet: { scale: size.scale } });
}

function ensureVisible() {
  if (!petWindow || petWindow.isDestroyed()) return;
  emitPetBounds();
}

function setAlwaysOnTop(on) {
  saveConfig({ pet: { alwaysOnTop: !!on } });
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.setAlwaysOnTop(!!on, 'floating');
  }
}

function bringToTop() {
  if (!petWindow || petWindow.isDestroyed()) return;
  try {
    petWindow.setAlwaysOnTop(true, 'floating');
  } catch {              }
  petWindow.moveTop();
  if (!petWindow.isFocused()) {
    petWindow.focus();
  }
}

function showAtStartupPosition() {
  if (!petWindow || petWindow.isDestroyed()) return false;
  if (petWindow.isMinimized()) petWindow.restore();
  setIgnoreMouse(false);
  petWindow.show();

  moveToBottomRight();
  return true;
}

function moveToBottomRight() {
  if (!petWindow || petWindow.isDestroyed()) return;
  const cfg = getConfig();
  const size = computeSize(cfg.pet?.scale);
  const pos = bottomRightPosition(size);

  petWindow.setBounds({ x: pos.x, y: pos.y, width: size.width, height: size.height });
  emitPetBounds();
}

module.exports = {
  createPetWindow,
  getPetWindow,
  getPetBounds,
  getCursorPosition,
  moveBy,
  dragStart,
  dragTo,
  dragEnd,
  setIgnoreMouse,
  applyScale,
  ensureVisible,
  setAlwaysOnTop,
  bringToTop,
  showAtStartupPosition,
  moveToBottomRight,
  computeSize,
  petRectAt,
  windowPosForPet,
  bottomRightPosition
};
