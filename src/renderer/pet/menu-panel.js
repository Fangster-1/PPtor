'use strict';

function showMultimodalError(message) {
  hideMenuPanel();
  renderBubble({ title: '多模态翻译未启用', texts: [String(message)],
    actions: [{ label: '知道了', variant: 'primary', onClick: hideBubble }] });
}

let multimodalPending = false;
async function setMultimodalTranslation(enabled) {
  if (multimodalPending) return;
  const input = $('menuMultimodal');
  if (state.busy) {
    refreshMenuPanelValues();
    say('当前任务正在进行，完成后再切换翻译模式', 3500);
    return;
  }
  multimodalPending = true;
  if (input) input.disabled = true;
  const label = input?.nextElementSibling;
  if (label && enabled) label.textContent = '多模态翻译（验证中…）';
  try {
    const result = await api.setMultimodal(enabled === true);
    state.config = await api.getConfig();
    refreshMenuPanelValues();
    if (!result?.ok) showMultimodalError(result?.message || '无法验证模型的视觉能力，请检查连接后重试');
    else {
      say(enabled ? '已启用多模态翻译：当前模型解析、翻译并组织页面内容' : '已关闭多模态翻译，使用 MinerU 解析', 4200);
      void updateMenuConnectivityUI();
    }
  } catch (err) {
    refreshMenuPanelValues();
    showMultimodalError(err.message || String(err));
  } finally {
    multimodalPending = false;
    if (label) label.textContent = '多模态翻译';
    if (input) input.disabled = false;
  }
}

function isMenuPanelVisible() {
  const m = $('menuPanel');
  return !!(m && !m.classList.contains('is-hidden'));
}

function refreshMenuPanelValues() {
  const cfg = state.config || {};
  const tr = cfg.translate || {};
  const pa = cfg.parser || {};
  const out = cfg.output || {};

  if ($('menuModelName')) {
    const hasKey = !!tr.apiKey;
    const decryptHint = (cfg.credentialDecrypt || {}).apiKeyFailed;
    if (!hasKey) {
      $('menuModelName').textContent = decryptHint ? '需重新填写' : '未配置';
      $('menuModelName').title = decryptHint
        ? 'API Key 无法在本机解密（配置可能来自其他电脑），点击右侧设置重新填写'
        : '尚未配置 API Key，点击右侧设置';
    } else {
      const rawModel = tr.model || '未配置';
      const invalid = state.modelCatalog?.status === 'invalid' && state.modelCatalog.model === rawModel;
      $('menuModelName').textContent = invalid ? `${rawModel}（已失效）` : rawModel;
      $('menuModelName').title = invalid
        ? (state.modelCatalog.message || '当前模型名已失效，请重新配置模型')
        : `当前翻译模型：${rawModel}（点击切换）`;
    }
  }

  if ($('menuParserName')) {
    $('menuParserName').textContent = tr.multimodal ? '模型视觉解析' : 'MinerU';
    $('menuParserName').title = tr.multimodal ? '当前模型识别页面并组织译文结构' : 'MinerU 官方云端解析';
  }
  if ($('menuMultimodal')) $('menuMultimodal').checked = tr.multimodal === true;
  if ($('menuConfigParser')) $('menuConfigParser').disabled = tr.multimodal === true;
  if ($('menuParserRefresh')) $('menuParserRefresh').disabled = tr.multimodal === true;

  const currentContent = out.content || 'mono';
  document.querySelectorAll('input[name="menuContent"]').forEach((r) => {
    r.checked = (r.value === currentContent);
  });

  const fmts = new Set(Array.isArray(out.formats) ? out.formats : ['pdf']);
  if ($('fmtPdf')) $('fmtPdf').checked = fmts.has('pdf');
  if ($('fmtDocx')) $('fmtDocx').checked = fmts.has('docx');
  if ($('fmtMd')) $('fmtMd').checked = fmts.has('md');
  if ($('fmtHtml')) $('fmtHtml').checked = fmts.has('html');
}

function dismissModelCatalogBubble() {
  const visible = document.getElementById('bubbleTitle')?.textContent === '模型名已失效';
  state.modelCatalogBubble = false;
  if (visible) hideBubble();
}

function showModelCatalogInvalidBubble(status) {
  state.modelCatalogBubble = true;
  renderBubble({
    title: '模型名已失效',
    texts: [status.message || `当前模型名“${status.model || ''}”不在接口返回的模型列表中，请重新配置模型。`],
    actions: [
      {
        label: '重新配置模型',
        variant: 'primary',
        onClick: () => {
          dismissModelCatalogBubble();
          wizardTranslate(false);
        }
      },
      {
        label: '稍后',
        onClick: dismissModelCatalogBubble
      }
    ]
  });
}

function handleModelCatalogStatus(status) {
  state.modelCatalog = status && typeof status === 'object' ? status : null;
  refreshMenuPanelValues();
  if (!state.modelCatalog) return;

  if (status.status === 'invalid') {
    setConnectivityUI('model', 'error', status.message || '当前模型名已失效，请重新配置');
    if (state.busy || state.askOpen) return;
    if (state.modelCatalogNotified === status.model) return;
    state.modelCatalogNotified = status.model;
    showModelCatalogInvalidBubble(status);
    return;
  }

  dismissModelCatalogBubble();
  if (status.status === 'valid') {
    state.modelCatalogNotified = '';
    setConnectivityUI('model', 'gray', `模型名有效：${status.model || ''}`);
  } else if (status.message) {
    setConnectivityUI('model', 'gray', status.message);
  }
}

function closeModelDropdown() {
  const dd = $('menuModelDropdown');
  const btn = $('menuModelBtn');
  if (dd) dd.classList.add('is-hidden');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

async function openModelDropdown() {
  if (state.busy) {
    say('任务执行中，暂不可切换模型', 3000);
    return;
  }
  const dd = $('menuModelDropdown');
  const btn = $('menuModelBtn');
  if (!dd || !btn) return;

  dd.innerHTML = '<div class="menu-model-loading">加载中…</div>';
  dd.classList.remove('is-hidden');
  btn.setAttribute('aria-expanded', 'true');

  try {
    const res = await api.modelLibrary.list();

    const allProfiles = Array.isArray(res?.profiles) ? res.profiles : [];

    const configuredProfiles = allProfiles.filter((p) => Boolean(p.hasKey ?? p.configured));

    if (!configuredProfiles.length) {
      dd.innerHTML = '<div class="menu-model-empty">暂无已配置 Key 的模型</div>';
      return;
    }

    dd.innerHTML = '';
    const activeId = res.activeModelId;

    configuredProfiles.forEach((p) => {
      const item = document.createElement('div');
      item.className = 'menu-model-option' + (p.id === activeId ? ' is-active' : '');
      item.setAttribute('role', 'option');
      item.setAttribute('tabindex', '0');
      item.setAttribute('aria-selected', p.id === activeId ? 'true' : 'false');
      item.dataset.id = p.id;

      const rawModel = p.model || p.id;
      const displayName = rawModel;

      const nameSpan = document.createElement('span');
      nameSpan.className = 'menu-model-option-name';
      nameSpan.textContent = displayName;
      item.appendChild(nameSpan);

      item.addEventListener('click', async (e) => {
        e.stopPropagation();
        closeModelDropdown();
        if (p.id === activeId) return;
        if (state.busy) {
          say('任务执行中，暂不可切换模型', 3000);
          return;
        }
        await switchActiveModel(p.id, displayName);
      });

      item.addEventListener('keydown', async (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          closeModelDropdown();
          if (p.id === activeId) return;
          if (state.busy) {
            say('任务执行中，暂不可切换模型', 3000);
            return;
          }
          await switchActiveModel(p.id, displayName);
        }
      });

      dd.appendChild(item);
    });
  } catch (err) {
    dd.innerHTML = `<div class="menu-model-error">加载失败: ${err.message || err}</div>`;
  }
}

async function switchActiveModel(profileId, label) {
  try {
    const activateFn = api.modelLibrary.activate;
    if (!activateFn) return;

    const res = await activateFn(profileId);
    if (!res || !res.ok) {
      say(res?.message || '切换模型失败', 3000);
      return;
    }

    state.config = await api.getConfig();
    refreshMenuPanelValues();

    if (!res.hasKey && !res.activeProfile?.configured) {
      setConnectivityUI('model', 'unconfigured', '模型未配置，请点击右侧「设置」填写 API Key');
      say(`已切换至 ${label}\n请点击右侧「设置」填写 Key`, 4000);
    } else {
      setConnectivityUI('model', 'gray', '正在测试模型连接…', '测试中…');
      if (res.multimodalWarning) showMultimodalError(res.multimodalWarning);
      else say(`已切换至 ${label}`, 2000);
      void updateMenuConnectivityUI();
    }
  } catch (err) {
    say(`切换失败: ${err.message || err}`, 3000);
  }
}

async function showMenuPanel() {
  hideBubble();
  const menu = $('menuPanel');
  if (!menu) return;

  menu.classList.remove('is-hidden');
  forceInteractive(true);
  refreshMenuPanelValues();
  try { updateDialogPlacement(await api.petBounds?.()); } catch {                    }
  void updateMenuConnectivityUI();
}

function hideMenuPanel() {
  closeModelDropdown();
  const menu = $('menuPanel');
  if (menu) menu.classList.add('is-hidden');
  forceInteractive(state.busy || overlayVisible());
}

function toggleMenuPanel() {
  if (isMenuPanelVisible()) {
    hideMenuPanel();
  } else {
    showMenuPanel();
  }
}

async function updateMenuConnectivityUI() {
  const revision = ++connectivityUiRevision;
  const cfg = state.config || {};
  const tr = cfg.translate || {};
  const pa = cfg.parser || {};

  const modelDot = $('menuModelDot');
  const parserDot = $('menuParserDot');
  if (tr.multimodal) setConnectivityUI('parser', 'ok', '当前模型负责页面解析与译文结构，不调用 MinerU', '模型解析');

  const decrypt = cfg.credentialDecrypt || {};
  if (!tr.apiKey) {
    setConnectivityUI('model', 'unconfigured', decrypt.apiKeyFailed
      ? 'API Key 无法在本机解密（配置可能来自其他电脑），点击设置重新填写'
      : '未配置模型 API Key，点击设置');
  }
  if (!tr.multimodal && pa.mode !== 'local' && !pa.mineruToken) {
    setConnectivityUI('parser', 'unconfigured', decrypt.tokenFailed
      ? 'MinerU Token 无法在本机解密（配置可能来自其他电脑），点击设置重新填写'
      : '未配置 MinerU Token，点击设置');
  }

  try {
    const st = await api.getConnectivityStatus();

    if (revision !== connectivityUiRevision || !isMenuPanelVisible()) return;
    if (st) {
      if (st.catalog) {
        state.modelCatalog = st.catalog;
        refreshMenuPanelValues();
      }
      if (Number.isFinite(Number(st.modelRequestId))) {
        modelConnectivityRequestId = Math.max(modelConnectivityRequestId, Number(st.modelRequestId));
      }
      if (Number.isFinite(Number(st.parserRequestId))) {
        parserConnectivityRequestId = Math.max(parserConnectivityRequestId, Number(st.parserRequestId));
      }
      if (tr.apiKey && modelDot) {
        if (st.catalog?.status === 'invalid') setConnectivityUI('model', 'error', st.catalog.message || '当前模型名已失效，请重新配置');
        else if (st.catalog?.status === 'unknown' && st.model !== 'ok' && st.catalog.message) setConnectivityUI('model', 'gray', st.catalog.message);
        else if (st.model === 'ok') setConnectivityUI('model', 'ok', `模型连接正常：${tr.model || ''}`);
        else if (st.model === 'error') setConnectivityUI('model', 'error', '模型连接失败，点击重试');
        else if (st.model === 'testing') setConnectivityUI('model', 'gray', '正在测试模型连接…', '测试中…');
        else setConnectivityUI('model', 'gray', '未测试，点击 🗘 测试');
      }

      const hasParserAuth = !tr.multimodal && (pa.mode === 'local' || !!pa.mineruToken);
      if (hasParserAuth && parserDot) {
        if (st.parser === 'ok') setConnectivityUI('parser', 'ok', 'MinerU 连接正常');
        else if (st.parser === 'error') setConnectivityUI('parser', 'error', 'MinerU 连接失败，点击重试');
        else if (st.parser === 'testing') setConnectivityUI('parser', 'gray', '正在测试 MinerU 连接…', '测试中…');
        else setConnectivityUI('parser', 'gray', '未测试，点击 🗘 测试');
      }
    }
  } catch {

  }
}

function bindMenuPanelEvents() {
  $('menuMultimodal')?.addEventListener('change', (e) => { void setMultimodalTranslation(e.target.checked); });
  $('menuPanel')?.addEventListener('contextmenu', (e) => {
    e.stopPropagation();
  });

  $('menuCloseBtn')?.addEventListener('click', hideMenuPanel);

  $('menuPickTranslate')?.addEventListener('click', () => {
    hideMenuPanel();
    pickFilesToTranslate();
  });

  $('menuModelBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const dd = $('menuModelDropdown');
    if (dd && !dd.classList.contains('is-hidden')) {
      closeModelDropdown();
    } else {
      void openModelDropdown();
    }
  });

  $('menuModelBtn')?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      const dd = $('menuModelDropdown');
      if (dd && dd.classList.contains('is-hidden')) {
        e.preventDefault();
        openModelDropdown().then(() => {
          const first = dd?.querySelector('.menu-model-option');
          first?.focus();
        });
      }
    }
  });

  $('menuModelDropdown')?.addEventListener('keydown', (e) => {
    const active = document.activeElement;
    if (!active || !active.classList.contains('menu-model-option')) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = active.nextElementSibling;
      if (next && next.classList.contains('menu-model-option')) next.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = active.previousElementSibling;
      if (prev && prev.classList.contains('menu-model-option')) prev.focus();
      else $('menuModelBtn')?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeModelDropdown();
      $('menuModelBtn')?.focus();
    }
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest || !e.target.closest('.menu-model-selector')) {
      closeModelDropdown();
    }
  });

  $('menuConfigModel')?.addEventListener('click', () => {
    hideMenuPanel();
    wizardTranslate(false);
  });

  $('menuConfigParser')?.addEventListener('click', () => {
    hideMenuPanel();
    wizardParser(false);
  });

  $('menuHidePet')?.addEventListener('click', () => {
    hideMenuPanel();
    hideBubble();
    api.hide();
  });

  $('menuHelp')?.addEventListener('click', () => {
    hideMenuPanel();
    showHelp();
  });

  $('menuQuit')?.addEventListener('click', () => {
    api.quitApp();
  });

  $('menuModelRefresh')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    const btn = $('menuModelRefresh');
    if (btn) {
      btn.classList.add('is-spinning');
      btn.disabled = true;
    }
    setConnectivityUI('model', 'gray', '正在测试模型连接与翻译…');

    const minDelay = new Promise((resolve) => setTimeout(resolve, 400));
    try {
      await Promise.all([
        api.checkModelConnectivity(),
        api.checkModelCatalog?.(),
        minDelay
      ]);
    } catch {

    } finally {
      if (btn) {
        btn.classList.remove('is-spinning');
        btn.disabled = false;
      }
    }

    await updateMenuConnectivityUI();
  });

  $('menuParserRefresh')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    const btn = $('menuParserRefresh');
    if (btn) {
      btn.classList.add('is-spinning');
      btn.disabled = true;
    }
    setConnectivityUI('parser', 'gray', '正在测试 MinerU 连接…');

    const minDelay = new Promise((resolve) => setTimeout(resolve, 400));
    try {
      await Promise.all([
        api.checkParserConnectivity(),
        minDelay
      ]);
    } catch {

    } finally {
      if (btn) {
        btn.classList.remove('is-spinning');
        btn.disabled = false;
      }
    }

    await updateMenuConnectivityUI();
  });

  document.querySelectorAll('input[name="menuContent"]').forEach((radio) => {
    radio.addEventListener('change', async (e) => {
      const content = e.target.value;
      await saveAndReload({ output: { content } });
    });
  });

  ['fmtPdf', 'fmtDocx', 'fmtMd', 'fmtHtml'].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener('change', async (e) => {
      const selected = [];
      if ($('fmtPdf')?.checked) selected.push('pdf');
      if ($('fmtDocx')?.checked) selected.push('docx');
      if ($('fmtMd')?.checked) selected.push('md');
      if ($('fmtHtml')?.checked) selected.push('html');

      if (!selected.length) {
        e.target.checked = true;
        say('至少保留一种输出格式', 2000);
        return;
      }

      await saveAndReload({ output: { formats: selected } });
    });
  });

  $('menuOpenLib')?.addEventListener('click', async () => {
    const dir = (state.config && state.config.output && state.config.output.libraryDir) || 'translated';
    try {
      await api.openPath(dir);
    } catch (err) {
      say(`无法打开目录：${err.message || err}`, 5000);
    }
  });

  $('menuPickLib')?.addEventListener('click', async () => {
    try {
      const newDir = await api.pickDirectory();
      if (newDir) {
        await saveAndReload({ output: { libraryDir: newDir } });
        say(`已更改译文输出路径：\n${newDir}`, 5000);
      }
    } catch (err) {
      say(`更改路径失败：${err.message || err}`, 5000);
    }
  });

  $('menuAlwaysOnTop')?.addEventListener('change', async (e) => {
    await saveAndReload({ pet: { alwaysOnTop: !!e.target.checked } });
    try { await api.setAlwaysOnTop(!!e.target.checked); } catch {                      }
  });
}

function setConnectivityUI(kind, status, title, label) {
  const dot = kind === 'parser' ? $('menuParserDot') : $('menuModelDot');
  const txt = kind === 'parser' ? $('menuParserText') : $('menuModelText');
  const labelMap = { ok: '正常', error: '失败', unconfigured: '未配置', testing: '测试中…', gray: '未测试' };
  if (dot) {
    dot.className = `status-dot-mini ${status}`;
    dot.title = title || '';
  }
  if (txt) {
    txt.textContent = label || labelMap[status] || status;
    txt.title = title || '';
  }
}

let connectivityUiRevision = 0;
let modelConnectivityRequestId = 0;
let parserConnectivityRequestId = 0;

function acceptsConnectivityEvent(target, requestId) {
  const id = Number(requestId);
  if (!Number.isFinite(id) || id <= 0) return true;
  if (target === 'parser') {
    if (id < parserConnectivityRequestId) return false;
    parserConnectivityRequestId = id;
  } else {
    if (id < modelConnectivityRequestId) return false;
    modelConnectivityRequestId = id;
  }
  return true;
}

function handleConnectivityStart({ target, requestId }) {
  if (!acceptsConnectivityEvent(target, requestId)) return;
  if (target === 'parser' && state.config?.translate?.multimodal) return;
  connectivityUiRevision += 1;
  if (target === 'parser') {
    const btn = $('menuParserRefresh');
    if (btn) { btn.classList.add('is-spinning'); btn.disabled = true; }
    setConnectivityUI('parser', 'gray', '正在测试 MinerU 连接…');
  } else {
    const btn = $('menuModelRefresh');
    if (btn) { btn.classList.add('is-spinning'); btn.disabled = true; }
    setConnectivityUI('model', 'gray', '正在测试模型连接与翻译…');
  }
}

function handleConnectivityDone({ target, requestId, ok, reason, sample }) {
  if (!acceptsConnectivityEvent(target, requestId)) return;
  if (target === 'parser' && state.config?.translate?.multimodal) {
    $('menuParserRefresh')?.classList.remove('is-spinning');
    refreshMenuPanelValues();
    setConnectivityUI('parser', 'ok', '当前模型负责页面解析与译文结构，不调用 MinerU', '模型解析');
    return;
  }
  connectivityUiRevision += 1;
  if (target === 'parser') {
    const btn = $('menuParserRefresh');
    if (btn) { btn.classList.remove('is-spinning'); btn.disabled = false; }
    const dot = $('menuParserDot');
    if (dot) dot.classList.remove('is-faded');
    if (ok) {
      setConnectivityUI('parser', 'ok', 'MinerU 连接正常');
    } else if (reason === 'unconfigured') {
      setConnectivityUI('parser', 'unconfigured', 'MinerU 未配置，请点击右侧「设置」');
    } else {
      setConnectivityUI('parser', 'error', `MinerU 连接失败：${reason || '网络超时'}`);
    }
  } else {
    const btn = $('menuModelRefresh');
    if (btn) { btn.classList.remove('is-spinning'); btn.disabled = false; }
    const dot = $('menuModelDot');
    if (dot) dot.classList.remove('is-faded');
    if (ok) {
      setConnectivityUI('model', 'ok', sample ? `模型连接与翻译正常（${sample}）` : '模型连接正常');
    } else if (reason === 'unconfigured') {
      setConnectivityUI('model', 'unconfigured', '模型未配置，请点击右侧「设置」填写 API Key');
    } else {
      setConnectivityUI('model', 'error', `模型连接失败：${reason || '网络超时'}`);
    }
  }
}
