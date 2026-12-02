'use strict';

const PRESETS = {
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-flash',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    extraModels: ['deepseek-flash', 'deepseek-v4-pro']
  },
  zhipu: {
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    keyUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',

    extraModels: ['glm-4-flash', 'glm-4-plus', 'glm-4-long', 'glm-4.7-flash', 'glm-4.5-flash']
  },
  mimo: {
    label: '小米 MiMo',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    model: 'mimo-v2.6-flash',
    keyUrl: 'https://platform.xiaomimimo.com',
    extraModels: ['mimo-v2.6-flash']
  },
  custom: { label: '自定义', baseUrl: '', model: '' }
};

const MINERU_KEY_URL = 'https://mineru.net/apiManage/token';

let lastModels = [];

async function saveAndReload(patch) {
  await api.saveConfig(patch);
  state.config = await api.getConfig();
  if (isMenuPanelVisible()) {
    refreshMenuPanelValues();
  }
}

function needsSetup() {
  return !(state.config && state.config.translate && state.config.translate.apiKey);
}

function guessPreset(baseUrl) {
  if (!baseUrl) return 'deepseek';
  if (baseUrl.includes('xiaomimimo.com')) return 'mimo';
  if (baseUrl.includes('deepseek.com')) return 'deepseek';
  if (baseUrl.includes('bigmodel.cn')) return 'zhipu';
  for (const [key, p] of Object.entries(PRESETS)) {
    if (p.baseUrl && baseUrl && p.baseUrl === baseUrl) return key;
  }
  return 'deepseek';
}

function describeOutput(o) {
  const content = o.content === 'bilingual' ? '双语' : '只译文';
  const fmt = (o.formats || []).map((f) => f.toUpperCase()).join('+');
  return `${content} / ${fmt}`;
}

function firstGreeting() {

  if (state.busy) return;
  if (state.modelCatalog?.status === 'invalid') {
    if (state.modelCatalogNotified !== state.modelCatalog.model) {
      state.modelCatalogNotified = state.modelCatalog.model;
      showModelCatalogInvalidBubble(state.modelCatalog);
    }
    return;
  }
  if (needsSetup()) {
    setAnim('waving', { restart: true });
    showForm({
      title: '你好，我是 PPtor，你的论文翻译搭子',
      text: '把 PDF 拖到我身上就能翻译。\n要先配好 API Key 才能开工，约 1 分钟。',
      fields: [],
      submitLabel: '开始配置（1/2）',
      onSubmit: () => wizardTranslate(true),
      onCancel: () => say('配好 Key 才能用。点我一下就能继续配置。', 5000)
    });
  } else {
    setAnim('waving', { restart: true });
    say('我准备好啦。把 PDF 拖到我身上就行～', 5000);
  }
}

function wizardTranslate(isFirstRun = false) {
  const cfg = state.config.translate || {};
  const currentProvider = cfg.provider || guessPreset(cfg.baseUrl);

  showForm({
    title: isFirstRun ? '第 1 步 / 2 · 翻译模型' : '用哪个翻译模型？',
    text: '翻译使用它。',
    fields: [
      {
        key: 'preset',
        type: 'select',
        value: currentProvider,
        options: Object.entries(PRESETS).map(([value, p]) => ({ value, label: p.label }))
      }
    ],
    submitLabel: '下一步',
    onBack: isFirstRun ? () => firstGreeting() : undefined,
    onSubmit: (v) => wizardTranslateKey(v.preset, isFirstRun)
  });
}

function wizardTranslateKey(presetKey, isFirstRun = false) {
  const preset = PRESETS[presetKey] || PRESETS.custom;
  const cfg = state.config.translate || {};
  const providerKeys = cfg.providerKeys || {};
  const currentProvider = cfg.provider || guessPreset(cfg.baseUrl);
  const existingKey = providerKeys[presetKey] || (currentProvider === presetKey ? (cfg.apiKey || '') : '');

  showForm({
    title: isFirstRun ? '第 1 步 / 2 · 填 API Key' : `填 ${preset.label.replace(/（.*?）/, '')} 的 API Key`,
    fields: [
      {
        key: 'apiKey',
        label: 'API Key',
        type: 'password',
        value: existingKey,
        placeholder: existingKey ? 'sk-...'
          : (state.config?.credentialDecrypt || {}).apiKeyFailed ? '原 Key 无法在本机解密，请重新填入' : '未配置（请在此填入 Key）'
      },
      { key: 'baseUrl', label: 'API 地址', value: preset.baseUrl || cfg.baseUrl || '' }
    ],
    link: preset.keyUrl ? { label: '去官网拿 Key', url: preset.keyUrl } : null,
    submitLabel: '下一步：选模型',
    onBack: () => wizardTranslate(isFirstRun),
    onSubmit: async (v) => {
      const apiKey = String(v.apiKey || '').trim();
      const baseUrl = String(v.baseUrl || '').trim();

      if (!apiKey) {
        say('API Key 不能为空。', 3000);
        setTimeout(() => wizardTranslateKey(presetKey, isFirstRun), 1200);
        return;
      }

      const defaultModel = preset.model || cfg.model || '';
      await saveAndReload({
        translate: {
          apiKey,
          baseUrl,
          provider: presetKey,
          model: defaultModel,
          providerKeys: { [presetKey]: apiKey }
        }
      });

      void api.checkModelConnectivity().catch(() => {});
      say('正在获取这个 Key 可用的模型…');

      let r;
      try {
        r = await api.listModels({ apiKey, baseUrl });
      } catch (err) {
        r = { ok: false, message: err.message || String(err) };
      }

      if (r.ok && r.models && r.models.length) {
        wizardTranslateModel(r.models, defaultModel, presetKey, isFirstRun, r.contexts || {});
      } else {
        wizardTranslateModelManual(presetKey, isFirstRun, `${r.message || '没拿到模型列表'}，手动填一个。`);
      }
    }
  });
}

function wizardTranslateModel(models, preferred, presetKey, isFirstRun = false, contexts = {}) {
  lastModels = models.slice();
  const preset = PRESETS[presetKey] || PRESETS.custom;

  if (presetKey === 'deepseek' && (!preferred || preferred === 'deepseek-chat' || preferred === 'deepseek-reasoner')) {
    preferred = 'deepseek-flash';
  }

  const list = [...new Set([...models, preset.model, ...(preset.extraModels || [])].filter(Boolean))];

  const options = list.map((m) => {
    const label = m;
    return { value: m, label };
  });
  options.push({ value: '__manual', label: '手动输入模型名…' });
  const def = list.includes(preferred) ? preferred : list[0];

  showForm({
    title: isFirstRun ? '第 1 步 / 2 · 选模型' : '用哪个模型？',
    text: `${models.length} 个可用模型，选择或手动输入模型名字`,
    fields: [
      {
        key: 'model',
        type: 'select',
        value: def,
        options,
        onChange: (val) => {
          if (val === '__manual') {
            wizardTranslateModelManual(presetKey, isFirstRun);
          }
        }
      }
    ],
    submitLabel: '测试并保存',
    onBack: () => wizardTranslateKey(presetKey, isFirstRun),
    onSubmit: (v) => {
      if (v.model === '__manual') {
        wizardTranslateModelManual(presetKey, isFirstRun);
        return;
      }
      const detectedContext = contexts[v.model] || 0;
      finishTranslateSetup(v.model, presetKey, isFirstRun, detectedContext);
    },

    onCancel: () => {
      if (needsSetup()) wizardTranslate(isFirstRun);
      else if (isFirstRun) wizardParser(true);
    }
  });
}

function wizardTranslateModelManual(presetKey, isFirstRun = false, hint = '') {
  const preset = PRESETS[presetKey] || PRESETS.custom;
  const cfg = state.config.translate || {};

  showForm({
    title: isFirstRun ? '第 1 步 / 2 · 填模型名' : '填模型名',
    text: hint || '手动填一个模型名。',
    fields: [
      {
        key: 'model',
        label: '模型名',
        value: (presetKey === 'deepseek' && (cfg.model === 'deepseek-chat' || cfg.model === 'deepseek-reasoner')) ? 'deepseek-flash' : (cfg.model || preset.model || ''),
        placeholder: preset.model || 'deepseek-flash'
      }
    ],
    submitLabel: '测试并保存',
    onBack: () => (lastModels.length ? wizardTranslateModel(lastModels, '', presetKey, isFirstRun) : wizardTranslateKey(presetKey, isFirstRun)),
    onSubmit: (v) => {
      const model = String(v.model || '').trim();
      if (!model) {
        say('模型名不能为空。', 3000);
        setTimeout(() => wizardTranslateModelManual(presetKey, isFirstRun), 1200);
        return;
      }
      finishTranslateSetup(model, presetKey, isFirstRun);
    },

    onCancel: () => {
      if (needsSetup()) wizardTranslate(isFirstRun);
      else if (isFirstRun) wizardParser(true);
    }
  });
}

async function finishTranslateSetup(model, presetKey, isFirstRun, contextWindow = 0) {
  const cfg = state.config.translate || {};
  say('正在测试连接…');

  let r;
  try {
    r = await api.testApi({ ...cfg, model });
  } catch (err) {
    r = { ok: false, message: err.message || String(err) };
  }

  if (!r.ok) {
    try {
      await api.setConnectivityStatus({ model: 'error', reason: r.message });
    } catch {

    }
    setConnectivityUI('model', 'error', `模型连接失败：${r.message}`);
    refreshMenuPanelValues();
    setAnim('failed', { restart: true });
    say(`连接失败：${r.message}\n换个模型试试。`, 4500);
    setTimeout(() => {
      if (lastModels.length) wizardTranslateModel(lastModels, model, presetKey, isFirstRun);
      else wizardTranslateModelManual(presetKey, isFirstRun, '再换一个模型名试试。');
    }, 1600);
    return;
  }

  const patch = { model, provider: presetKey };
  if (contextWindow > 0) patch.contextWindow = contextWindow;
  await saveAndReload({ translate: patch });
  try {
    await api.setConnectivityStatus({ model: 'ok', sample: r.sample });
  } catch {

  }
  setConnectivityUI('model', 'ok', `模型连接正常：${model}`);
  refreshMenuPanelValues();

  if (isFirstRun) {
    setAnim('jumping', { restart: true });
    setTimeout(() => wizardParser(true), 600);
  } else {
    setAnim('jumping', { restart: true });

    const pending = state.pendingFiles;
    state.pendingFiles = null;

    if (pending && pending.length) {
      say(`连上了：${model}\n接着翻刚才那 ${pending.length} 篇。`, 2500);
      setTimeout(() => handleFiles(pending), 1200);
    } else {
      say(`连上了：${model}\n示例译文：${r.sample}`, 6000);
    }
  }
}

function wizardParser(isFirstRun = false) {
  const cfg = state.config.parser || {};

  showForm({
    title: isFirstRun ? '第 2 步 / 2 · PDF 解析' : 'PDF 解析配置',
    text: 'mineru.net免费申请',
    fields: [
      {
        key: 'mineruToken',
        label: 'MinerU Token',
        type: 'password',
        value: cfg.mineruToken || '',
        placeholder: (state.config?.credentialDecrypt || {}).tokenFailed
          ? '原 Token 无法在本机解密，请重新填入' : 'mineru.net 申请'
      }
    ],
    link: { label: '去官网拿 Key', url: MINERU_KEY_URL },
    submitLabel: isFirstRun ? '完成配置' : '保存',
    onSubmit: async (v) => {
      await saveAndReload({
        parser: {
          mode: 'cloud',
          mineruToken: String(v.mineruToken || '').trim()
        }
      });

      say('正在测试 MinerU 连接…', 3000);
      let r;
      try {
        r = await api.checkParserConnectivity();
      } catch (err) {
        r = { ok: false, reason: (err && err.message) || String(err) };
      }
      if (r && r.ok) {
        setAnim('jumping', { restart: true });
        say('MinerU 连接成功～', 5000);
      } else {
        setAnim('failed', { restart: true });
        say(`MinerU 连接失败：${(r && r.reason) || '网络异常'}`, 6000);
      }

      if (isFirstRun) {
        setTimeout(() => finishOnboarding(), 800);
      }
    },
    onBack: isFirstRun ? () => wizardTranslate(true) : undefined,
    onCancel: isFirstRun ? () => finishOnboarding() : undefined
  });
}

async function finishOnboarding() {
  await saveAndReload({ onboardingDone: true });
  setAnim('jumping', { restart: true });
  state.onboardingNotice = true;
  renderBubble({
    texts: ['配置完成，可以开始翻译。直接将论文拖到桌宠上即可。']
  });

  const pending = state.pendingFiles;
  state.pendingFiles = null;
  if (pending && pending.length) setTimeout(() => handleFiles(pending), 0);
}

function dismissOnboardingNotice() {
  if (!state.onboardingNotice) return;
  state.onboardingNotice = false;
  hideBubble();
  setAnim('idle');
}

async function pickFilesToTranslate() {
  const files = await api.pickPdf({ multi: true });
  const list = Array.isArray(files) ? files : files ? [files] : [];
  if (list.length) handleFiles(list);
}
