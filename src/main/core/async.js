'use strict';

const { CancelledError } = require('./errors');

function createCancelSignal() {
  const controller = new AbortController();
  return {
    get cancelled() { return controller.signal.aborted; },
    cancel: () => controller.abort(),
    addCancelHandler(handler) {
      if (controller.signal.aborted) { handler(); return () => {}; }
      controller.signal.addEventListener('abort', handler, { once: true });
      return () => controller.signal.removeEventListener('abort', handler);
    }
  };
}

function addCancelHandler(signal, handler) {
  if (!signal || typeof handler !== 'function') return () => {};
  if (typeof signal.addCancelHandler === 'function') return signal.addCancelHandler(handler);

  const previous = signal.onCancel;
  const wrapped = () => {
    try {
      if (typeof previous === 'function') previous();
    } finally {
      handler();
    }
  };
  signal.onCancel = wrapped;
  return () => {
    if (signal.onCancel === wrapped) signal.onCancel = previous || null;
  };
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.cancelled) {
      reject(new CancelledError());
      return;
    }
    const timer = setTimeout(() => {
      removeCancel();
      resolve();
    }, ms);
    const removeCancel = addCancelHandler(signal, () => {
      clearTimeout(timer);
      removeCancel();
      reject(new CancelledError());
    });
  });
}

function withDeadline(operation, { timeoutMs = 0, signal, label = '操作' } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.cancelled) {
      reject(new CancelledError());
      return;
    }

    let settled = false;
    let timer = null;
    let removeCancel = () => {};
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      removeCancel();
      fn(value);
    };

    removeCancel = addCancelHandler(signal, () => finish(reject, new CancelledError()));
    if (timeoutMs > 0) {
      timer = setTimeout(
        () => finish(reject, new Error(`${label}超时（超过 ${Math.ceil(timeoutMs / 1000)} 秒）`)),
        timeoutMs
      );
    }

    let pending;
    try {
      pending = operation();
    } catch (err) {
      finish(reject, err);
      return;
    }
    Promise.resolve(pending).then(
      (value) => finish(resolve, value),
      (err) => finish(reject, err)
    );
  });
}

module.exports = { withDeadline, addCancelHandler, sleep, createCancelSignal };
