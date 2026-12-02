'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const windowSource = fs.readFileSync(path.join(root, 'src/main/pet/window.js'), 'utf8');
let nativeMoves = 0;
class FakeWindow {
  constructor(bounds) {
    this.bounds = { ...bounds };
    this.webContents = { send() {} };
  }
  isDestroyed() { return false; }
  getBounds() { return { ...this.bounds }; }
  setBounds(bounds) { this.bounds = { ...bounds }; nativeMoves += 1; }
  loadFile() {}
  once() {}
  on() {}
}
const mainModule = { exports: {} };
vm.runInNewContext(`(function(require,module,__dirname){${windowSource}\n})`, {
  setTimeout, clearTimeout, setInterval, clearInterval, process
})((name) => {
  if (name === 'electron') return {
    BrowserWindow: FakeWindow,
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) }
  };
  if (name === '../config') return { getConfig: () => ({ pet: { scale: 1 } }), saveConfig() {} };
  return require(name);
}, mainModule, path.join(root, 'src/main/pet'));

const petWin = mainModule.exports;
const win = petWin.createPetWindow();

const pet = { classList: { add() {}, remove() {} }, setPointerCapture() {} };
const calls = [];
const api = {
  dragStart: () => { calls.push(['start']); petWin.dragStart(); },
  dragTo: (dx, dy) => { calls.push(['to', dx, dy]); petWin.dragTo(dx, dy); },
  dragEnd: (dx, dy) => { calls.push(['end', dx, dy]); petWin.dragEnd(dx, dy); },
  setIgnoreMouse() {}
};
const rendererSource = fs.readFileSync(path.join(root, 'src/renderer/pet/drag.js'), 'utf8');
const renderer = vm.createContext({
  api,
  requestAnimationFrame: (cb) => setTimeout(cb, 16),
  cancelAnimationFrame: clearTimeout,
  state: { dragging: null, ignoring: false, busy: false, anim: 'idle' },
  lastMouseClient: { x: -1, y: -1 },
  $: () => pet,
  overlayVisible: () => false,
  isMenuPanelVisible: () => false,
  setAnim() {}, restoreAmbientAnimation() {}, onPetClick() {},
  document: { elementFromPoint: () => pet },
  Number, Math
});
vm.runInContext(rendererSource, renderer);

function pointer(screenX, screenY, buttons = 1) {
  return { button: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true,
    screenX, screenY, clientX: 100, clientY: 100, buttons,
    currentTarget: pet, preventDefault() {} };
}

(async () => {
  const initial = win.getBounds();
  renderer.onPetPointerDown(pointer(100, 100));
  for (let x = 106; x <= 150; x += 2) renderer.onPetPointerMove(pointer(x, 100));
  assert.equal(nativeMoves, 0, '同一帧内的指针事件不应重复移动原生窗口');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(win.getBounds().x, initial.x + 50);
  assert.equal(nativeMoves, 1, '连续指针事件应合并成一帧');
  assert.equal(calls.filter(([name]) => name === 'to').length, 1, '连续指针事件只应发送一次 IPC');

  renderer.onPetLostPointerCapture(pointer(150, 100, 1));
  assert.equal(renderer.state.dragging !== null, true, '按键仍按住时不能提前结束拖动');
  renderer.onPetPointerCancel(pointer(150, 100, 1));
  assert.equal(renderer.state.dragging !== null, true, '窗口移动引发的取消不能提前结束鼠标拖动');
  renderer.onPetPointerMove(pointer(180, 100));
  renderer.onPetPointerUp(pointer(190, 100, 0));
  assert.equal(win.getBounds().x, initial.x + 90, '松手时应同步落到最终目标');
  assert.equal(renderer.state.dragging, null);
  assert.deepEqual(calls.at(-1), ['end', 90, 0]);
  const movesAfterRelease = nativeMoves;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(nativeMoves, movesAfterRelease, '松手后不能继续追赶旧位移');

  renderer.onPetPointerDown(pointer(200, 100));
  renderer.onPetPointerMove(pointer(230, 100));
  renderer.onPetPointerCancel(pointer(230, 100, 0));
  const movesAfterCancel = nativeMoves;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(nativeMoves, movesAfterCancel, '取消拖动后不能提交过期帧');
  assert.equal(renderer.state.dragging, null);

  const beforeOffscreen = win.getBounds();
  petWin.dragStart();
  petWin.dragTo(-3000, 0);
  petWin.dragEnd(-3000, 0);
  assert.equal(win.getBounds().x, beforeOffscreen.x - 3000, '用户拖动不应被屏幕边界钳制');
  console.log('Pet drag regression passed.');
})().catch((err) => { console.error(err); process.exitCode = 1; });
