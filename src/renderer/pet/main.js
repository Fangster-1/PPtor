'use strict';

async function boot() {
  state.config = await api.getConfig();
  state.lastTranslatedFiles = (state.config && Array.isArray(state.config.lastFiles)) ? state.config.lastFiles : [];

  initializePet();

  bindEvents();

  try { await api.connectivityReady?.(); } catch {                    }

  forceInteractive(true);
  try { onPetPointer(await api.petPointer?.()); } catch {                    }

  setTimeout(firstGreeting, 700);
}

const PET_SIZE = { width: 192, height: 208 };

function initializePet() {
  applyScaleToUI(state.config?.pet?.scale || 1);
  setAnim('idle', { restart: true });
  console.log(`[pet] 已初始化 SVG 小幽灵（缩放 ${state.scale}）`);
}

function applyScaleToUI(scale) {
  state.scale = scale;

  const cw = Math.round(PET_SIZE.width * scale);
  const ch = Math.round(PET_SIZE.height * scale);

  document.documentElement.style.setProperty('--pet-w', `${cw}px`);
  document.documentElement.style.setProperty('--pet-h', `${ch}px`);

  return true;
}

function onPetWheel(e) {
  if (!e.ctrlKey) return;
  e.preventDefault();

  const step = e.deltaY < 0 ? 0.1 : -0.1;
  const next = Math.max(0.5, Math.min(2, Math.round((state.scale + step) * 100) / 100));
  if (next === state.scale) return;

  if (applyScaleToUI(next)) {
    api.setPetScale(next);
  }
}

function fatal(message) {
  const box = document.createElement('div');
  box.style.cssText =
    'position:fixed;left:8px;right:8px;bottom:8px;padding:12px;background:#fff;' +
    'border-radius:12px;font-size:12px;color:#cf222e;pointer-events:auto;z-index:99';
  box.textContent = message;
  document.body.appendChild(box);
}

function bindEvents() {
  window.addEventListener('mousedown', () => {
    try { api.bringToTop?.(); } catch {              }
    dismissOnboardingNotice();
  });
  window.addEventListener('blur', dismissOnboardingNotice);
  $('pet').addEventListener('pointerdown', onPetPointerDown);
  window.addEventListener('pointermove', onPetPointerMove);
  window.addEventListener('pointerup', onPetPointerUp);
  window.addEventListener('pointercancel', onPetPointerCancel);
  window.addEventListener('blur', onPetPointerCancel);
  $('pet').addEventListener('lostpointercapture', onPetLostPointerCapture);
  $('cancelJob').addEventListener('click', onCancelJobClick);

  $('pet').addEventListener('wheel', onPetWheel, { passive: false });

  window.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    toggleMenuPanel();
  });

  bindMenuPanelEvents();

  let mouseIgnoreRaf = null;
  let lastMousePoint = { x: 0, y: 0 };
  document.addEventListener('pointermove', (e) => {
    lastMousePoint.x = e.clientX;
    lastMousePoint.y = e.clientY;
    lastMouseClient.x = e.clientX;
    lastMouseClient.y = e.clientY;

    if (state.dragging) return;
    if (mouseIgnoreRaf) return;
    mouseIgnoreRaf = requestAnimationFrame(() => {
      mouseIgnoreRaf = null;
      if (!state.dragging) updateIgnoreMouse(lastMousePoint.x, lastMousePoint.y);
    });
  });

  window.addEventListener('dragenter', onDragEnter);
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('dragleave', onDragLeave);
  window.addEventListener('drop', onDrop);

  document.addEventListener('paste', onPaste);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (isMenuPanelVisible()) hideMenuPanel();
      else if (state.askOpen) {
        say('请先点气泡里的按钮确认，否则任务会一直等你。', 5000);
      }
      else hideBubble();
    }
  });
  $('progress')?.addEventListener('click', () => {
    if (state.busy && state.task.waiting && state.lastAsk) {
      showAsk(state.lastAsk);
    }
  });

  document.addEventListener('visibilitychange', onVisibilityChange);

  try { api.petBounds?.().then(updateDialogPlacement).catch(() => {}); } catch {              }
  api.onPetBounds?.(updateDialogPlacement);
  api.onPetPointer?.(onPetPointer);

  api.onProgress(onProgress);
  api.onJobResult(onJobResult);
  api.onAction(onAction);
}

function showHelp() {
  renderBubble({
    title: '使用指南',
    texts: [
      '【翻译】拖 PDF 到我身上 / Ctrl+V 粘贴 / 右键选文件；忙时自动排队。\n' +
      '【输出】英文论文重新排版为中文文档，右键选择双语/纯译文和 PDF/Word/MD/HTML。\n' +
      '【多模态】右键勾选「多模态翻译」，由视觉模型识别 PDF、翻译并组织段落图表；文件由本地排版器生成。\n' +
      '【宠物】拖动移动 · Ctrl+滚轮缩放 · 单击看状态 · Esc 收起气泡。'
    ],
    actions: [{ label: '知道了', variant: 'primary', onClick: hideBubble }]
  });
}

function onAction(msg) {
  if (!msg) return;
  const { action, payload } = msg;

  if (state.busy && !['ask', 'toast', 'translateFiles', 'model-catalog'].includes(action)) {
    say('当前任务正在进行，完成后再打开这个功能。', 2600);
    return;
  }

  switch (action) {
    case 'multimodal:toggle':
      void setMultimodalTranslation(payload === true);
      break;
    case 'translateFiles':
      handleFiles(payload || []);
      break;

    case 'ask':
      showAsk(payload);
      break;

    case 'pet:shown':
      hideBubble();
      hideMenuPanel();

      forceInteractive(true);
      try { api.petPointer?.().then(onPetPointer).catch(() => {}); } catch {             }
      break;

    case 'wizard:translate':
      wizardTranslate(false);
      break;

    case 'wizard:parser':
      wizardParser(false);
      break;

    case 'help':
      showHelp();
      break;

    case 'toast':
      say(payload, 4000);
      break;

    case 'connectivity:start':
      handleConnectivityStart(payload || {});
      break;

    case 'connectivity:done':
      handleConnectivityDone(payload || {});
      break;

    case 'model-catalog':
      handleModelCatalogStatus(payload || {});
      break;

    default:
      break;
  }
}

boot().catch((err) => fatal(`界面初始化失败：${err.message || err}`));

window.__pt = state;

if (location.search.includes('smoke') || location.search.includes('debug') || location.protocol !== 'file:') {
  window.__ptTest = {
    setAnim: (name) => setAnim(String(name || 'idle'), { source: 'task', restart: true }),
    onProgress,
    showStatus: (name, message = '') => {
      state.busy = true;
      state.task.phase = String(name || 'idle');
      state.task.message = String(message || '');
      state.task.progress = 50;
      setTaskAnimation(state.task.phase, true);
      showProgress(state.task.progress, state.task.message);
      updateStatusUI();
    },
    finish: () => {
      finishTask();
      setAnim('complete', { source: 'task', restart: true });
    },
    cancel: requestCancel
  };
}
