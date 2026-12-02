'use strict';

const fs = require('node:fs');
const { safeStorage } = require('electron');

const { configFile } = require('./paths');
const { writeJsonAtomicSync } = require('./core/fsx');

let cache = null;
const STORED_KEY = '__PPTOR_STORED_KEY__';

const STANDARD_PROFILES = [
  {
    id: 'profile-deepseek-flash',
    displayName: 'deepseek-flash',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-flash',
    credentialId: 'credential-deepseek-main'
  },
  {
    id: 'profile-glm4-flash',
    displayName: 'glm-4-flash',
    provider: 'zhipu',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    credentialId: 'credential-zhipu-main'
  },
  {
    id: 'profile-mimo-v26-flash',
    displayName: 'mimo-v2.6-flash',
    provider: 'mimo',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    model: 'mimo-v2.6-flash',
    credentialId: 'credential-mimo-main'
  }
];

const DEFAULTS = {

  pet: {
    scale: 1,
    x: null,
    y: null,
    hidden: false,
    alwaysOnTop: true
  },

parser: {

    mode: 'cloud',
    mineruToken: '',
    modelVersion: 'vlm',
    isOcr: false,
    language: 'ch'
  },

translate: {
    multimodal: false,
    modelLibraryVersion: 1,
    activeModelId: 'profile-deepseek-flash',
    modelProfiles: JSON.parse(JSON.stringify(STANDARD_PROFILES)),
    credentials: {},
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-flash',
    providerKeys: {
      deepseek: '',
      zhipu: '',
      mimo: '',
      custom: ''
    },

    temperature: 0.2,
    concurrency: 3,
    maxRetries: 3,
    chunkTokens: 1200,
    sourceLang: 'en',
    targetLang: 'zh',

    thinking: 'off',
    glossary: '',
    contextWindow: 0
  },

output: {

    libraryDir: '',

    content: 'mono',
    formats: ['pdf'],
    renderMath: true,
    allowExternalImages: false
  },

onboardingDone: false,

lastFiles: []
};

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(base, patch) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  if (!isPlainObject(patch)) return patch === undefined ? out : patch;

  for (const [key, value] of Object.entries(patch)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) continue;
    if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = deepMerge(out[key], value);
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

function normalizeFormats(formats) {
  const aliases = { markdown: 'md', word: 'docx', doc: 'docx' };
  const allowed = new Set(['pdf', 'docx', 'md', 'html']);
  const out = [];
  for (const raw of Array.isArray(formats) ? formats : ['pdf']) {
    const value = aliases[String(raw || '').toLowerCase()] || String(raw || '').toLowerCase();
    if (allowed.has(value) && !out.includes(value)) out.push(value);
  }
  return out.length ? out : ['pdf'];
}

let lastPlaintextFallback = false;
function wasPlaintextFallback() {
  return lastPlaintextFallback;
}
function clearPlaintextFallback() {
  lastPlaintextFallback = false;
}

// 解密状态只保留在内存。
const credentialDecryptState = { token: false, apiKey: false };

function encryptKey(plain) {
  if (!plain) return null;
  try {
    if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
      return safeStorage.encryptString(plain).toString('base64');
    }
    lastPlaintextFallback = true;
    console.warn('[config] safeStorage 不可用，API Key 将明文保存（已标记，需提示用户）');
  } catch (err) {
    lastPlaintextFallback = true;
    console.warn('[config] 加密失败，API Key 将明文保存：', err.message);
  }
  return null;
}

function decryptKey(enc) {
  if (!enc) return '';
  try {
    if (safeStorage && typeof safeStorage.decryptString === 'function') {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'));
    }
    return '';
  } catch {
    return '';
  }
}

function inferProvider(baseUrl) {
  const url = String(baseUrl || '').toLowerCase();
  if (url.includes('deepseek.com')) return 'deepseek';
  if (url.includes('bigmodel.cn')) return 'zhipu';
  if (url.includes('xiaomimimo.com') || url.includes('mimo.mi.com')) return 'mimo';
  return 'custom';
}

function syncActiveProjection(translate) {
  if (!translate || typeof translate !== 'object') return;
  if (!Array.isArray(translate.modelProfiles) || !translate.modelProfiles.length) {
    translate.modelProfiles = JSON.parse(JSON.stringify(STANDARD_PROFILES));
  }
  if (!translate.credentials || typeof translate.credentials !== 'object') {
    translate.credentials = {};
  }
  if (!translate.providerKeys || typeof translate.providerKeys !== 'object') {
    translate.providerKeys = {};
  }

  let active = translate.modelProfiles.find((p) => p.id === translate.activeModelId);
  if (!active) {
    active = translate.modelProfiles[0];
    translate.activeModelId = active.id;
  }

  translate.provider = active.provider || inferProvider(active.baseUrl);
  translate.baseUrl = active.baseUrl;
  translate.model = active.model;
  translate.apiKey = translate.credentials[active.credentialId] || '';

  translate.providerKeys[translate.provider] = translate.apiKey;

  for (const p of translate.modelProfiles) {
    if (p.provider && p.credentialId && translate.credentials[p.credentialId]) {
      if (!translate.providerKeys[p.provider]) {
        translate.providerKeys[p.provider] = translate.credentials[p.credentialId];
      }
    }
  }
}

function migrateRemovedProvider(translate) {
  if (!translate || typeof translate !== 'object') return false;
  const keys = translate.providerKeys && typeof translate.providerKeys === 'object'
    ? translate.providerKeys
    : (translate.providerKeys = {});
  const wasCurrent = translate.provider === 'siliconflow';
  const hadLegacyKey = Object.prototype.hasOwnProperty.call(keys, 'siliconflow');
  if (wasCurrent) {
    const legacyKey = keys.siliconflow || translate.apiKey || '';
    if (legacyKey) keys.custom = legacyKey;
    translate.provider = 'custom';
  }
  if (hadLegacyKey) delete keys.siliconflow;
  return wasCurrent || hadLegacyKey;
}

function isGoogleGeminiProfile(profile) {
  if (!profile || typeof profile !== 'object') return false;
  if (String(profile.provider || '').toLowerCase() === 'gemini') return true;
  return /googleapis\.com|google\.com/i.test(String(profile.baseUrl || ''));
}

function migrateRemovedGemini(translate) {
  if (!translate || typeof translate !== 'object') return false;
  const profiles = Array.isArray(translate.modelProfiles) ? translate.modelProfiles : [];
  const keys = translate.providerKeys && typeof translate.providerKeys === 'object'
    ? translate.providerKeys
    : null;
  const hadProviderKey = !!(keys && Object.prototype.hasOwnProperty.call(keys, 'gemini'));
  const removed = profiles.filter(isGoogleGeminiProfile);
  if (!removed.length && !hadProviderKey) return false;

  const remaining = profiles.filter((profile) => !isGoogleGeminiProfile(profile));
  const credentials = translate.credentials && typeof translate.credentials === 'object'
    ? translate.credentials
    : (translate.credentials = {});
  const keptCredentialIds = new Set(remaining.map((profile) => profile && profile.credentialId).filter(Boolean));
  for (const profile of removed) {
    const credentialId = profile && profile.credentialId;
    if (credentialId && !keptCredentialIds.has(credentialId)) delete credentials[credentialId];
  }
  if (keys) delete keys.gemini;
  translate.modelProfiles = remaining.length ? remaining : JSON.parse(JSON.stringify(STANDARD_PROFILES));
  if (!translate.modelProfiles.some((profile) => profile.id === translate.activeModelId)) {
    translate.activeModelId = translate.modelProfiles[0].id;
  }
  return true;
}

function initStore() {
  const file = configFile();
  let shouldPersist = false;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));

    const hadApiKeyEnc = !!raw.translate?.apiKeyEnc;
    const hadTokenEnc = !!raw.parser?.mineruTokenEnc;

    if (!raw.translate) raw.translate = {};
    if (!raw.translate.providerKeys || typeof raw.translate.providerKeys !== 'object') {
      raw.translate.providerKeys = {};
    }

    if (raw.translate.credentialsEnc && typeof raw.translate.credentialsEnc === 'object') {
      if (!raw.translate.credentials) raw.translate.credentials = {};
      for (const [cid, enc] of Object.entries(raw.translate.credentialsEnc)) {
        if (enc) {
          const plain = decryptKey(enc);
          if (!plain) credentialDecryptState.apiKey = true;
          raw.translate.credentials[cid] = plain;
        }
      }
      delete raw.translate.credentialsEnc;
    } else if (!raw.translate.credentials || typeof raw.translate.credentials !== 'object') {
      raw.translate.credentials = {};
    }

    if (raw.translate.providerKeysEnc && typeof raw.translate.providerKeysEnc === 'object') {
      for (const [prov, enc] of Object.entries(raw.translate.providerKeysEnc)) {
        if (enc) {
          const plain = decryptKey(enc);
          if (!plain) credentialDecryptState.apiKey = true;
          raw.translate.providerKeys[prov] = plain;
        }
      }
      delete raw.translate.providerKeysEnc;
    }

    if (raw.translate.apiKeyEnc) {
      const decrypted = decryptKey(raw.translate.apiKeyEnc);
      if (!decrypted) credentialDecryptState.apiKey = true;
      raw.translate.apiKey = decrypted;
      delete raw.translate.apiKeyEnc;
    }
    if (raw.parser && raw.parser.mineruTokenEnc) {
      const plain = decryptKey(raw.parser.mineruTokenEnc);
      if (!plain) credentialDecryptState.token = true;
      raw.parser.mineruToken = plain;
      delete raw.parser.mineruTokenEnc;
    }

    if (migrateRemovedProvider(raw.translate)) shouldPersist = true;

    if (raw.output && Object.prototype.hasOwnProperty.call(raw.output, 'layout')) {
      delete raw.output.layout;
      shouldPersist = true;
    }

    const inferred = inferProvider(raw.translate.baseUrl);
    const prov = raw.translate.provider || inferred;
    raw.translate.provider = prov;
    if (raw.translate.apiKey && !raw.translate.providerKeys[inferred]) {
      raw.translate.providerKeys[inferred] = raw.translate.apiKey;
    }
    raw.translate.apiKey = raw.translate.providerKeys[prov] || '';

    shouldPersist ||= (!!raw.translate?.apiKey && !hadApiKeyEnc) || (!!raw.parser?.mineruToken && !hadTokenEnc);

    if (raw.translate.modelLibraryVersion !== 1) {
      raw.translate.modelLibraryVersion = 1;
      shouldPersist = true;
      if (!Array.isArray(raw.translate.modelProfiles) || !raw.translate.modelProfiles.length) {
        raw.translate.modelProfiles = JSON.parse(JSON.stringify(STANDARD_PROFILES));
      }
      if (!raw.translate.credentials) raw.translate.credentials = {};

      if (raw.translate.providerKeys && typeof raw.translate.providerKeys === 'object') {
        if (raw.translate.providerKeys.deepseek) {
          raw.translate.credentials['credential-deepseek-main'] = raw.translate.providerKeys.deepseek;
        }
        if (raw.translate.providerKeys.zhipu) {
          raw.translate.credentials['credential-zhipu-main'] = raw.translate.providerKeys.zhipu;
        }
        if (raw.translate.providerKeys.mimo) {
          raw.translate.credentials['credential-mimo-main'] = raw.translate.providerKeys.mimo;
        }
        if (raw.translate.providerKeys.custom) {
          raw.translate.credentials['credential-custom-main'] = raw.translate.providerKeys.custom;
        }
      }

      const curBaseUrl = raw.translate.baseUrl;
      const curModel = raw.translate.model;
      const curKey = raw.translate.apiKey;
      let matched = raw.translate.modelProfiles.find((p) => p.baseUrl === curBaseUrl && p.model === curModel);
      if (!matched && (curBaseUrl || curModel)) {
        matched = {
          id: `profile-${prov}-${Date.now().toString(36)}`,
          displayName: curModel || `${prov} model`,
          provider: prov,
          baseUrl: curBaseUrl || 'https://api.deepseek.com/v1',
          model: curModel || 'deepseek-chat',
          credentialId: `credential-${prov}-main`
        };
        raw.translate.modelProfiles.unshift(matched);
      }
      if (matched) {
        raw.translate.activeModelId = matched.id;
        if (curKey) {
          raw.translate.credentials[matched.credentialId] = curKey;
        }
      } else if (!raw.translate.activeModelId) {
        raw.translate.activeModelId = raw.translate.modelProfiles[0].id;
      }
    }

    cache = deepMerge(cloneConfig(DEFAULTS), raw);
  } catch {
    cache = cloneConfig(DEFAULTS);
  }

  if (cache.parser) {
    if (cache.parser.mode !== 'cloud') shouldPersist = true;
    cache.parser.mode = 'cloud';
  }

  if (!cache.translate) cache.translate = {};
  cache.translate.multimodal = cache.translate.multimodal === true;
  if (cache.translate.targetLang !== 'zh') shouldPersist = true;
  cache.translate.targetLang = 'zh';

  if (!cache.output || typeof cache.output !== 'object') cache.output = {};
  if (cache.output.content !== 'mono' && cache.output.content !== 'bilingual') {
    cache.output.content = 'mono';
    shouldPersist = true;
  }
  if (!Array.isArray(cache.output.formats) || !cache.output.formats.length) {
    cache.output.formats = ['pdf'];
    shouldPersist = true;
  }
  const normalizedFormats = normalizeFormats(cache.output.formats);
  if (JSON.stringify(normalizedFormats) !== JSON.stringify(cache.output.formats)) shouldPersist = true;
  cache.output.formats = normalizedFormats;

  if (cache.translate && Math.abs(Number(cache.translate.temperature) - 1.3) < 1e-9) {
    cache.translate.temperature = 0.2;
    shouldPersist = true;
  }

  if (cache.translate && migrateRemovedGemini(cache.translate)) shouldPersist = true;

  if (cache.translate) {
    if (!Array.isArray(cache.translate.modelProfiles) || !cache.translate.modelProfiles.length) {
      cache.translate.modelProfiles = JSON.parse(JSON.stringify(STANDARD_PROFILES));
      shouldPersist = true;
    }
    if (!cache.translate.credentials) cache.translate.credentials = {};

    for (const p of cache.translate.modelProfiles) {
      if (p.id === 'profile-deepseek-flash' || p.id === 'profile-deepseek-chat') {
        p.id = 'profile-deepseek-flash';
        if (p.provider === 'zhipu' || p.model === 'deepseek-chat' || p.model === 'deepseek-reasoner') {
          p.provider = 'deepseek';
          p.baseUrl = 'https://api.deepseek.com/v1';
          p.model = 'deepseek-flash';
          p.displayName = 'deepseek-flash';
          p.credentialId = 'credential-deepseek-main';
          shouldPersist = true;
        }
      }
    }

    if (cache.translate.activeModelId === 'profile-deepseek-chat') {
      cache.translate.activeModelId = 'profile-deepseek-flash';
      shouldPersist = true;
    }

    if (cache.translate.providerKeys && typeof cache.translate.providerKeys === 'object') {
      for (const p of cache.translate.modelProfiles) {
        if (p.provider && cache.translate.providerKeys[p.provider]) {
          if (!cache.translate.credentials[p.credentialId]) {
            cache.translate.credentials[p.credentialId] = cache.translate.providerKeys[p.provider];
            shouldPersist = true;
          }
        }
      }
    }
  }

  syncActiveProjection(cache.translate);

  if (shouldPersist) persist();
  return cache;
}

function persist(next = cache) {
    lastPlaintextFallback = false;
    const t = { ...((next && next.translate) || {}) };
    const p = { ...((next && next.parser) || {}) };

    for (const field of ['credentials', 'providerKeys']) {
      const plain = {};
      const encrypted = {};
      for (const [id, key] of Object.entries(t[field] || {})) {
        if (!key) continue;
        const enc = encryptKey(key);
        if (enc) encrypted[id] = enc;
        else plain[id] = key;
      }
      t[field] = plain;
      t[`${field}Enc`] = encrypted;
    }

    const apiKeyEnc = encryptKey(t.apiKey);
    if (apiKeyEnc != null) {
      t.apiKey = '';
      t.apiKeyEnc = apiKeyEnc;
    } else {
      delete t.apiKeyEnc;
    }

    const tokenEnc = encryptKey(p.mineruToken);
    if (tokenEnc != null) {
      p.mineruToken = '';
      p.mineruTokenEnc = tokenEnc;
    } else {
      delete p.mineruTokenEnc;
    }

    writeJsonAtomicSync(configFile(), { ...next, translate: t, parser: p });
}

function cloneConfig(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function getConfig() {
  if (!cache) cache = cloneConfig(DEFAULTS);

  return cloneConfig(cache);
}

function getCredentialDecryptStatus() {
  const cfg = cache || DEFAULTS;
  const tr = cfg.translate || {};
  const hasTranslateKey = Boolean(tr.apiKey)
    || Object.values(tr.credentials || {}).some(Boolean)
    || Object.values(tr.providerKeys || {}).some(Boolean);
  return {
    tokenFailed: credentialDecryptState.token && !cfg.parser?.mineruToken,
    apiKeyFailed: credentialDecryptState.apiKey && !hasTranslateKey
  };
}

function publicConfig(config = getConfig()) {
  const result = cloneConfig(config);
  const tr = result.translate;
  tr.apiKey = tr.apiKey ? STORED_KEY : '';
  tr.credentials = {};
  tr.providerKeys = Object.fromEntries(Object.entries(tr.providerKeys || {}).map(([id, key]) => [id, key ? STORED_KEY : '']));
  result.parser.mineruToken = result.parser.mineruToken ? STORED_KEY : '';
  result.credentialDecrypt = getCredentialDecryptStatus();
  return result;
}

function resolveCredentials(patch) {
  const value = cloneConfig(patch || {});
  const current = getConfig();
  const tr = value.translate;
  if (tr?.apiKey === STORED_KEY) {
    const profile = current.translate.modelProfiles.find(p => tr.activeModelId ? p.id === tr.activeModelId
      : tr.provider && tr.provider !== current.translate.provider ? p.provider === tr.provider : p.id === current.translate.activeModelId);
    if (!profile || (tr.baseUrl && tr.baseUrl.replace(/\/+$/, '') !== profile.baseUrl.replace(/\/+$/, ''))) {
      throw new Error('API 地址已改变，请重新填写密钥');
    }
    tr.apiKey = current.translate.credentials[profile.credentialId] || '';
  }
  for (const [id, key] of Object.entries(tr?.providerKeys || {})) {
    if (key === STORED_KEY) tr.providerKeys[id] = current.translate.providerKeys[id] || '';
  }
  if (value.parser?.mineruToken === STORED_KEY) value.parser.mineruToken = current.parser.mineruToken;
  return value;
}

function getConfigRef() {

  if (!cache) cache = cloneConfig(DEFAULTS);
  return cache;
}

const CONFIG_SCHEMA = new Set([
  'pet', 'parser', 'translate', 'output', 'onboardingDone', 'lastFiles'
]);

function sanitizePatch(patch) {
  if (!patch || typeof patch !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(patch)) {
    if (CONFIG_SCHEMA.has(k)) {
      if (['pet', 'parser', 'translate', 'output'].includes(k) && !isPlainObject(v)) {
        throw new Error(`配置 ${k} 必须是对象`);
      }
      if (k === 'output' && v && typeof v === 'object' && !Array.isArray(v)) {
        const output = { ...v };
        delete output.layout;
        out[k] = output;
      } else {
        out[k] = v;
      }
    }
    else console.warn(`[config] 忽略未知配置键：${k}`);
  }
  return out;
}

function clampTranslate(cfg) {
  if (!cfg.translate) return;
  cfg.translate.multimodal = cfg.translate.multimodal === true;

  const t = Number(cfg.translate.temperature);
  if (!Number.isFinite(t) || t < 0 || t > 1.5) cfg.translate.temperature = 0.2;
  else if (Math.abs(t - 1.3) < 1e-9) cfg.translate.temperature = 0.2;
  for (const [key, min, max, fallback] of [
    ['concurrency', 1, 16, 3], ['maxRetries', 0, 5, 3], ['chunkTokens', 64, 8192, 1200], ['contextWindow', 0, 10000000, 0]
  ]) {
    const value = Number(cfg.translate[key]);
    cfg.translate[key] = Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : fallback;
  }
  cfg.translate.targetLang = 'zh';
}

function saveConfig(patch) {
  const previous = getConfig();
  cache = cloneConfig(previous);
  try {
    return applyConfigPatch(resolveCredentials(patch));
  } catch (error) {
    cache = previous;
    throw error;
  }
}

function applyConfigPatch(patch) {
  const previousProvider = getConfigRef().translate?.provider;
  const clean = sanitizePatch(patch);
  cache = deepMerge(getConfigRef(), clean);
  clampTranslate(cache);

  if (patch.translate && patch.translate.providerKeys) {
    cache.translate.providerKeys = {
      ...(cache.translate.providerKeys || {}),
      ...patch.translate.providerKeys
    };
  }
  if (cache.translate) {
    migrateRemovedGemini(cache.translate);
    migrateRemovedProvider(cache.translate);
    const curProv = cache.translate.provider || inferProvider(cache.translate.baseUrl);
    cache.translate.provider = curProv;

    if (patch.translate) {
      const profiles = cache.translate.modelProfiles || [];
      const prov = patch.translate.provider || curProv;

      let targetProfile = null;
      if (patch.translate.activeModelId) {
        targetProfile = profiles.find((p) => p.id === patch.translate.activeModelId);
        if (!targetProfile) throw new Error('未找到指定模型档案');
      }
      if (!targetProfile && (!patch.translate.provider || patch.translate.provider === previousProvider)) {
        targetProfile = profiles.find(p => p.id === cache.translate.activeModelId);
      }
      if (!targetProfile && prov) {
        targetProfile = profiles.find((p) => p.provider === prov);
      }
      if (!targetProfile && prov) {
        const std = STANDARD_PROFILES.find((p) => p.provider === prov);
        if (std) {
          targetProfile = JSON.parse(JSON.stringify(std));
        } else {
          targetProfile = {
            id: `profile-${prov}-${Date.now().toString(36)}`,
            displayName: patch.translate.model || `${prov} model`,
            provider: prov,
            baseUrl: patch.translate.baseUrl || '',
            model: patch.translate.model || '',
            credentialId: `credential-${prov}-main`
          };
        }
        profiles.push(targetProfile);
      }
      if (!targetProfile) {
        targetProfile = profiles.find((p) => p.id === cache.translate.activeModelId) || profiles[0];
      }

      if (targetProfile) {
        cache.translate.activeModelId = targetProfile.id;
        if (patch.translate.model) targetProfile.model = patch.translate.model;
        if (patch.translate.baseUrl) targetProfile.baseUrl = patch.translate.baseUrl;
        if (patch.translate.provider) targetProfile.provider = patch.translate.provider;
        targetProfile.displayName = targetProfile.model;
        if (patch.translate.apiKey !== undefined) {
          if (!cache.translate.credentials) cache.translate.credentials = {};
          cache.translate.credentials[targetProfile.credentialId] = patch.translate.apiKey;
          if (prov) {
            if (!cache.translate.providerKeys) cache.translate.providerKeys = {};
            cache.translate.providerKeys[prov] = patch.translate.apiKey;
          }
        }
      }
    }

    migrateRemovedGemini(cache.translate);
    syncActiveProjection(cache.translate);
  }

  if (!cache.output || typeof cache.output !== 'object') cache.output = {};
  delete cache.output.layout;
  if (cache.output.content !== 'bilingual' && cache.output.content !== 'mono') {
    cache.output.content = 'mono';
  }
  cache.output.formats = normalizeFormats(cache.output.formats);
  persist();
  return getConfig();
}

function listModelProfiles() {
  const cfg = getConfig();
  const tr = cfg.translate || {};
  const activeId = tr.activeModelId || '';
  const profiles = (tr.modelProfiles || []).map((p) => {
    const key = tr.credentials?.[p.credentialId] || tr.providerKeys?.[p.provider] || (tr.activeModelId === p.id ? tr.apiKey : '') || '';
    const keyMask = key ? (key.length > 8 ? `${key.slice(0, 3)}...${key.slice(-4)}` : '已配置') : '';
    return {
      id: p.id,
      displayName: p.displayName || p.model,
      provider: p.provider,
      baseUrl: p.baseUrl,
      model: p.model,
      configured: Boolean(key),
      hasKey: Boolean(key),
      keyMask,
      credentialId: p.credentialId,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt
    };
  });
  return { profiles, activeModelId: activeId };
}

function activateModelProfile(profileId) {
  const c = getConfig();
  if (!c.translate) c.translate = {};
  const profiles = c.translate.modelProfiles || [];
  const found = profiles.find((p) => p.id === profileId);
  if (!found) throw new Error(`未找到模型档案：${profileId}`);
  c.translate.activeModelId = found.id;
  syncActiveProjection(c.translate);
  persist(c);
  cache = c;
  return { ok: true, activeProfile: found, config: getConfig() };
}

function saveModelProfile(profileData, newKey) {
  const c = getConfig();
  if (!c.translate) c.translate = {};
  if (!Array.isArray(c.translate.modelProfiles)) c.translate.modelProfiles = [];
  if (!c.translate.credentials) c.translate.credentials = {};

  const id = profileData.id || `profile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const displayName = String(profileData.displayName || profileData.model || '').trim();
  if (!displayName) throw new Error('显示名称不能为空');
  const baseUrl = String(profileData.baseUrl || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(baseUrl)) throw new Error('API 地址必须是以 http 或 https 开头的有效网址');
  const model = String(profileData.model || '').trim();
  if (!model) throw new Error('模型名称不能为空');
  const provider = profileData.provider || inferProvider(baseUrl);
  const credentialId = profileData.credentialId || `credential-${id}`;

  if (typeof newKey === 'string' && newKey.trim()) {
    c.translate.credentials[credentialId] = newKey.trim();
  }

  const existingIdx = c.translate.modelProfiles.findIndex((p) => p.id === id);
  const now = Date.now();
  const profileRecord = {
    id,
    displayName,
    provider,
    baseUrl,
    model,
    credentialId,
    createdAt: existingIdx >= 0 ? (c.translate.modelProfiles[existingIdx].createdAt || now) : now,
    updatedAt: now
  };

  if (existingIdx >= 0) {
    c.translate.modelProfiles[existingIdx] = profileRecord;
  } else {
    c.translate.modelProfiles.push(profileRecord);
  }

  if (profileData.activate || c.translate.activeModelId === id || c.translate.modelProfiles.length === 1) {
    c.translate.activeModelId = id;
  }

  syncActiveProjection(c.translate);
  persist(c);
  cache = c;
  return { ok: true, profile: profileRecord, config: getConfig() };
}

function removeModelProfile(profileId) {
  const c = getConfig();
  if (!c.translate) c.translate = {};
  const profiles = c.translate.modelProfiles || [];
  if (profiles.length <= 1) {
    throw new Error('模型库中至少需保留一个模型档案');
  }
  if (c.translate.activeModelId === profileId) {
    throw new Error('无法删除当前激活的模型，请先切换到其他模型');
  }
  c.translate.modelProfiles = profiles.filter((p) => p.id !== profileId);
  persist(c);
  cache = c;
  return { ok: true, profiles: listModelProfiles().profiles };
}

module.exports = {
  initStore,
  getConfig,
  publicConfig,
  resolveCredentials,
  getConfigRef,
  saveConfig,
  deepMerge,
  DEFAULTS,
  configFile,
  normalizeFormats,
  wasPlaintextFallback,
  clearPlaintextFallback,
  getCredentialDecryptStatus,
  inferProvider,
  syncActiveProjection,
  listModelProfiles,
  activateModelProfile,
  saveModelProfile,
  removeModelProfile
};
