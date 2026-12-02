'use strict';

const { addCancelHandler } = require('./async');
const { CancelledError } = require('./errors');

class LlmHttpError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'LlmHttpError';
    this.status = status;
  }
}

async function chatCompletion({ api, body, timeoutMs = 90000, timeoutMessage, signal }) {
  const baseUrl = String(api?.baseUrl || '').replace(/\/+$/, '');
  if (!baseUrl) throw new Error('未配置 API 地址');
  if (!api?.apiKey) throw new Error('未配置 API Key');

  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  const removeCancel = addCancelHandler(signal, () => ctrl.abort());

  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${api.apiKey}`
      },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });

    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`接口返回非 JSON（HTTP ${res.status}）：${text.slice(0, 200)}`);
    }

    if (!res.ok) {
      const msg = json?.error?.message || json?.message || text.slice(0, 200);
      const err = new LlmHttpError(`HTTP ${res.status}：${msg}`, res.status);
      if (res.status === 400) {
        const { extractContextLimitFromError, recordLearnedContextLimit } = require('./context');
        const learned = extractContextLimitFromError(msg);
        if (learned > 0) {
          recordLearnedContextLimit(api.model, learned);
          err.learnedLimit = learned;
          err.isContextOverflow = true;
        }
      }
      throw err;
    }

    return json;
  } catch (err) {
    if (signal?.cancelled) throw new CancelledError();
    if (timedOut) {
      const e = new Error(timeoutMessage || `请求 ${Math.round(timeoutMs / 1000)} 秒未响应`);
      e.kind = 'timeout';
      throw e;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    removeCancel();
  }
}

module.exports = { chatCompletion, LlmHttpError };
