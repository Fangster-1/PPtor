'use strict';

let bubbleToken = 0;

function overlayVisible() {
  const b = $('bubble');
  const m = $('menuPanel');
  const bubbleOpen = !!(b && !b.classList.contains('is-hidden'));
  const menuOpen = !!(m && !m.classList.contains('is-hidden'));
  return bubbleOpen || menuOpen;
}

function showBubble({ hideProgress = true } = {}) {
  hideMenuPanel();
  $('bubble').classList.remove('is-hidden');
  if (hideProgress) $('progress').classList.add('is-hidden');
  forceInteractive(true);
  refreshDialogPlacement();
}

function hideBubble() {
  bubbleToken += 1;
  state.onboardingNotice = false;
  const b = $('bubble');
  if (b) b.classList.add('is-hidden');
  if ($('bubbleBody')) $('bubbleBody').innerHTML = '';
  if ($('bubbleTitle')) $('bubbleTitle').textContent = '';
  if ($('bubbleActions')) $('bubbleActions').innerHTML = '';
  forceInteractive(state.busy || isMenuPanelVisible());
}

function hideBubbleNoReset() {
  bubbleToken += 1;
  const b = $('bubble');
  if (b) b.classList.add('is-hidden');
}

function renderBubble({ title = '', texts = [], actions = [], hideProgress = true, asHtml = false, taskDialog = false }) {
  $('bubble').classList.toggle('task-dialog', taskDialog);
  $('bubbleTitle').textContent = title;

  const body = $('bubbleBody');
  body.innerHTML = '';
  for (const t of texts) {
    if (!t) continue;
    const d = document.createElement('div');
    d.className = 'bubble-text';
    if (asHtml) d.innerHTML = t;
    else d.textContent = t;
    body.appendChild(d);
  }

  const bar = $('bubbleActions');
  bar.innerHTML = '';
  for (const a of actions) {
    const btn = document.createElement('button');
    btn.className = `btn ${a.variant || 'ghost'}`;
    btn.textContent = a.label;
    btn.addEventListener('click', a.onClick);
    bar.appendChild(btn);
  }

  showBubble({ hideProgress });
}

function say(text, timeout) {
  if (state.busy) {

    if (!state.task.waiting) {
      state.task.message = String(text || '');
      showProgress(state.task.progress, state.task.message);
    }
    return;
  }
  bubbleToken += 1;
  const mine = bubbleToken;
  renderBubble({ texts: [text] });
  if (timeout) {

    const isError = /失败|错误|无法|不能|异常/.test(String(text || ''));
    const delay = isError ? 0 : Math.max(timeout || 0, 5000);
    if (delay > 0) {
      setTimeout(() => {
        if (mine === bubbleToken) hideBubble();
      }, delay);
    }
  }
}

function showForm({ title, text, fields = [], submitLabel = '确定', link = null, onSubmit, onCancel, onBack, backLabel = '上一步' }) {
  bubbleToken += 1;
  $('bubble').classList.remove('task-dialog');

  $('bubbleTitle').textContent = title || '';

  const body = $('bubbleBody');
  body.innerHTML = '';

  if (text) {
    const d = document.createElement('div');
    d.className = 'bubble-text';
    d.textContent = text;
    body.appendChild(d);
  }

  const inputs = {};
  for (const f of fields) {
    const wrap = document.createElement('label');
    wrap.className = 'f-field';

    if (f.label) {
      const lb = document.createElement('span');
      lb.className = 'f-label';
      lb.textContent = f.label;
      wrap.appendChild(lb);
    }

    let input;
    if (f.type === 'select') {
      input = document.createElement('select');
      for (const opt of f.options) {
        const o = document.createElement('option');
        o.value = opt.value;
        o.textContent = opt.label;
        if (opt.value === f.value) o.selected = true;
        input.appendChild(o);
      }
      if (typeof f.onChange === 'function') {
        input.addEventListener('change', (e) => {
          f.onChange(e.target.value, inputs);
        });
      }
    } else {
      input = document.createElement('input');
      input.type = f.type || 'text';
      input.value = f.value || '';
      if (f.placeholder) input.placeholder = f.placeholder;
      input.autocomplete = 'off';
      input.spellcheck = false;
      if (typeof f.onChange === 'function') {
        input.addEventListener('input', (e) => {
          f.onChange(e.target.value, inputs);
        });
      }
    }

    wrap.appendChild(input);
    body.appendChild(wrap);
    inputs[f.key] = input;
  }

if (link && link.url) {
    const a = document.createElement('button');
    a.type = 'button';
    a.className = 'link-btn';
    a.textContent = link.label || '打开申请页面';
    a.addEventListener('click', () => api.openExternal(link.url));
    body.appendChild(a);
  }

  const bar = $('bubbleActions');
  bar.innerHTML = '';

  const ok = document.createElement('button');
  ok.className = 'btn primary';
  ok.textContent = submitLabel;
  ok.addEventListener('click', () => {
    const values = {};
    for (const [k, el] of Object.entries(inputs)) values[k] = String(el.value).trim();
    onSubmit(values);
  });
  bar.appendChild(ok);

  if (typeof onBack === 'function') {
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'btn ghost';
    backBtn.textContent = backLabel;
    backBtn.addEventListener('click', () => {
      onBack();
    });
    bar.appendChild(backBtn);
  }

  const cancel = document.createElement('button');
  cancel.className = 'btn ghost';
  cancel.textContent = onCancel ? '取消' : '收起';
  cancel.addEventListener('click', () => {
    hideBubble();
    if (onCancel) onCancel();
  });
  bar.appendChild(cancel);

  showBubble();

  const first = Object.values(inputs)[0];
  if (first && first.focus) {
    setTimeout(() => {
      first.focus();
      if (typeof first.select === 'function') first.select();
    }, 60);
  }

  return inputs;
}

function showProgress(percent, text, { keepBubble = false } = {}) {
  if (!keepBubble) hideBubbleNoReset();
  state.task.progress = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : state.task.progress;
  state.task.message = text || state.task.message;
  $('progress').classList.remove('is-hidden');
  $('barFill').style.width = `${state.task.progress}%`;
  const pt = $('progressText');
  if (pt) {
    pt.textContent = state.task.message || '';
    pt.title = state.task.message || '';
  }
  updateStatusUI();
  forceInteractive(false);
  refreshDialogPlacement();
}

function refreshDialogPlacement() {
  try { api.petBounds?.().then(updateDialogPlacement).catch(() => {}); } catch {              }
}

function hideProgress() {
  $('progress').classList.add('is-hidden');
  $('progress').classList.remove('has-prompt', 'is-cancelling');
}

function showAsk({ message, options, askId }) {
  const list = Array.isArray(options) && options.length ? options : [{ value: 'ok', label: '知道了' }];
  const first = list[0];
  const second = list[1];

  state.askOpen = true;
  state.lastAsk = { message, options, askId };
  if (state.busy) {
    state.task.waiting = true;
    state.task.phase = 'waiting';
    setTaskAnimation('waiting', true);
    $('progress').classList.add('has-prompt');
    const pt = $('progressText');
    if (pt) pt.title = '点击此处召回确认框';
  } else {
    setAnim('waiting', { source: 'ambient', restart: true });
  }

  renderBubble({
    title: '确认一下（请点按钮选择，Esc 不会关闭）',
    texts: [message],
    actions: [
      {
        label: first.label || '确定',
        variant: 'primary',
        onClick: () => {
          state.askOpen = false;
          if (state.busy) restoreTaskProgress();
          hideBubble();
          state.lastAsk = null;
          api.answer({ askId, value: first.value });
        }
      },
      {
        label: second ? second.label : '取消',
        onClick: () => {
          state.askOpen = false;
          if (state.busy) restoreTaskProgress();
          hideBubble();
          state.lastAsk = null;
          api.answer({ askId, value: second ? second.value : first.value });
        }
      }
    ],
    hideProgress: !state.busy
  });
}
