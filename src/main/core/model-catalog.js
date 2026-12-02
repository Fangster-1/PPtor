'use strict';

const translator = require('./translator');

const CHECK_TIMEOUT_MS = 5000;

let generation = 0;
let state = emptyState();

function emptyState() {
  return {
    status: 'unknown',
    model: '',
    resolvedModel: '',
    baseUrl: '',
    checkedAt: 0,
    message: ''
  };
}

function normalizeBaseUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

function stripModelPrefix(value) {
  return String(value || '').trim().replace(/^models\//i, '');
}

function current() {
  return { ...state };
}

function reset() {
  generation += 1;
  state = emptyState();
  return current();
}

function isBlocked() {
  return state.status === 'invalid';
}

function blockResult() {
  if (state.status !== 'invalid') return null;
  return {
    code: 'MODEL_NAME_INVALID',
    message: state.message || `当前模型名“${state.model}”已失效，请重新配置模型`
  };
}

function hasModel(models, candidates) {
  const available = new Set(models.map(stripModelPrefix).filter(Boolean));
  return candidates.some(candidate => available.has(stripModelPrefix(candidate)));
}

async function check(api, { timeoutMs = CHECK_TIMEOUT_MS } = {}) {
  const requestId = ++generation;
  const model = stripModelPrefix(api?.model);
  const baseUrl = normalizeBaseUrl(api?.baseUrl);
  const apiKey = String(api?.apiKey || '');
  const resolvedModel = stripModelPrefix(translator.resolveModelAlias(baseUrl, model));
  const baseState = {
    status: 'unknown',
    model,
    resolvedModel,
    baseUrl,
    checkedAt: Date.now()
  };

  if (!apiKey || !baseUrl || !model) {
    state = { ...baseState, message: '未配置 API Key、API 地址或模型名，无法自动确认模型名' };
    return current();
  }

  try {
    const models = await translator.listModels(
      { ...api, baseUrl, model, apiKey },
      { timeoutMs }
    );
    if (requestId !== generation) return current();
    const list = Array.isArray(models) ? models.map(stripModelPrefix).filter(Boolean) : [];
    if (!list.length) {
      state = { ...baseState, status: 'unknown', checkedAt: Date.now(), message: '接口返回空模型列表，无法自动确认模型名' };
      return current();
    }
    const valid = hasModel(list, [model, resolvedModel]);
    state = {
      ...baseState,
      status: valid ? 'valid' : 'invalid',
      checkedAt: Date.now(),
      message: valid ? '' : `当前模型名“${model}”不在接口返回的模型列表中，请重新配置模型`
    };
  } catch (error) {
    if (requestId !== generation) return current();
    const timeout = error?.name === 'AbortError';
    const message = timeout
      ? `模型列表检测超时（${Math.round(Number(timeoutMs) / 1000)} 秒），无法自动确认模型名`
      : `无法自动获取模型列表：${error?.message || String(error)}`;
    state = { ...baseState, status: 'unknown', checkedAt: Date.now(), message };
  }
  return current();
}

module.exports = {
  CHECK_TIMEOUT_MS,
  check,
  current,
  isBlocked,
  reset,
  blockResult
};
