'use strict';

let dragRaf = null;

function updateIgnoreMouse(clientX, clientY) {

  if (overlayVisible()) {
    if (state.ignoring) {
      state.ignoring = false;
      api.setIgnoreMouse(false);
    }
    return;
  }

  const el = document.elementFromPoint(clientX, clientY);
  const interactive = !!(el && el.closest && el.closest('.interactive'));
  const next = !interactive;

  if (next !== state.ignoring) {
    state.ignoring = next;
    api.setIgnoreMouse(next);
  }
}

function forceInteractive(on) {
  state.ignoring = !on;
  api.setIgnoreMouse(!on);
}

function onPetPointer({ x, y } = {}) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || state.dragging) return;
  lastMouseClient.x = x;
  lastMouseClient.y = y;
  updateIgnoreMouse(x, y);
}

function onPetPointerDown(e) {
  if (e.button !== 0 || (e.isPrimary === false && e.pointerType !== 'mouse')) return;
  if (isMenuPanelVisible()) hideMenuPanel();
  const pet = e.currentTarget || $('pet');
  if (pet && typeof pet.setPointerCapture === 'function' && Number.isFinite(e.pointerId)) {
    try { pet.setPointerCapture(e.pointerId); } catch {                                        }
  }
  state.dragging = {
    pointerId: e.pointerId,
    startX: e.screenX,
    startY: e.screenY,
    lastX: e.screenX,
    lastY: e.screenY,
    moved: false
  };
  api.dragStart();
  $('pet').classList.add('dragging');

  forceInteractive(true);
  if (!state.busy) setAnim('dragging', { source: 'interaction', restart: true });
  e.preventDefault();
}

function isDraggingPointer(e) {
  const d = state.dragging;
  return !!d && (e.pointerId == null || e.pointerId === d.pointerId);
}

function onPetPointerMove(e) {
  if (!isDraggingPointer(e)) return;
  const d = state.dragging;
  lastMouseClient.x = e.clientX;
  lastMouseClient.y = e.clientY;

  if (!d.moved && Math.hypot(e.screenX - d.startX, e.screenY - d.startY) > 4) d.moved = true;

  if (d.moved) {
    if (!state.busy && state.anim !== 'dragging') {
      setAnim('dragging', { source: 'interaction', restart: false });
    }
    const dx = e.screenX - d.startX;
    const dy = e.screenY - d.startY;
    d.lastX = e.screenX;
    d.lastY = e.screenY;

    d.dx = dx;
    d.dy = dy;
    if (dragRaf === null) {
      dragRaf = requestAnimationFrame(() => {
        dragRaf = null;
        if (state.dragging === d) api.dragTo(d.dx, d.dy);
      });
    }
  }
}

function finishPointerDrag(e, allowClick) {
  if (!isDraggingPointer(e)) return;
  const d = state.dragging;
  if (dragRaf !== null) cancelAnimationFrame(dragRaf);
  dragRaf = null;
  $('pet').classList.remove('dragging');
  state.dragging = null;
  if (d) {
    if (allowClick && Number.isFinite(e.screenX) && Number.isFinite(e.screenY)) {
      d.lastX = e.screenX;
      d.lastY = e.screenY;
    }
    if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
      lastMouseClient.x = e.clientX;
      lastMouseClient.y = e.clientY;
    }
    api.dragEnd(d.moved ? d.lastX - d.startX : 0, d.moved ? d.lastY - d.startY : 0);
  }

  if (!d || !allowClick) {
    if (d && d.moved && lastMouseClient.x >= 0) {
      updateIgnoreMouse(lastMouseClient.x, lastMouseClient.y);
    }
    if (!d || state.busy) return;
    restoreAmbientAnimation();
    return;
  }
  if (d.moved) {

    if (lastMouseClient.x >= 0) updateIgnoreMouse(lastMouseClient.x, lastMouseClient.y);
  } else {
    onPetClick();
  }

  if (d.moved && !state.busy) restoreAmbientAnimation();
}

function onPetPointerUp(e) {
  finishPointerDrag(e, true);
}

function onPetPointerCancel(e) {
  if (isDraggingPointer(e) && e.pointerType === 'mouse' && (e.buttons & 1)) return;
  finishPointerDrag(e, false);
}

function onPetLostPointerCapture(e) {

  if (isDraggingPointer(e) && (e.buttons & 1)) return;
  finishPointerDrag(e, false);
}

function updateDialogPlacement() {
  document.documentElement.classList.remove('dlg-below', 'menu-below', 'dlg-left', 'dlg-right');
}

function onPetClick() {
  if (isMenuPanelVisible()) {
    hideMenuPanel();
    return;
  }
  playPetting();

  if (needsSetup()) {
    wizardTranslate(true);
    return;
  }

  if (state.busy) {
    say('正在翻译中，稍等一下…', 3000);
    return;
  }

  const cfg = state.config || {};
  const lines = [];

  lines.push(cfg.translate && cfg.translate.apiKey ? `模型：${cfg.translate.model}` : '还没配置翻译模型');
  lines.push(`输出：${(cfg.output && describeOutput(cfg.output)) || '-'}`);
  lines.push('拖入 PDF 翻译，右键打开菜单。');
  say(lines.join('\n'), 5200);
}
