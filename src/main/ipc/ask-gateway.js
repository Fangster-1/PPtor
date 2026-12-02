'use strict';

const petWin = require('../pet/window');
const { addCancelHandler } = require('../core/async');

function createAskGateway() {
  const queue = [];
  let pending = null;
  let closed = false;
  let sequence = 0;

  function pump() {
    if (closed || pending || !queue.length) return;
    const item = queue.shift();
    const win = petWin.getPetWindow();
    if (item.signal?.cancelled || !win || win.isDestroyed()) {
      item.resolve('skip');
      pump();
      return;
    }
    if (!win.isVisible()) {
      try { petWin.showAtStartupPosition(); } catch { item.resolve('skip'); pump(); return; }
    }

    pending = item;
    let timer;
    let removeCancel = () => {};
    const onClosed = () => settle('skip');
    const settle = value => {
      if (pending !== item) return;
      pending = null;
      clearTimeout(timer);
      removeCancel();
      win.removeListener?.('closed', onClosed);
      item.resolve(value);
      pump();
    };
    item.settle = settle;
    timer = setTimeout(() => settle(item.options.at(-1).value), item.timeoutMs);
    win.once?.('closed', onClosed);
    removeCancel = addCancelHandler(item.signal, () => settle('skip'));
    if (pending !== item) return;
    try {
      win.webContents.send('pet:action', { action: 'ask', payload: {
        message: item.message, options: item.options, askId: item.askId
      } });
    } catch {
      settle('skip');
    }
  }

  function askViaPet({ message, options, timeoutMs = 180000, signal }) {
    if (closed || signal?.cancelled) return Promise.resolve('skip');
    const choices = options?.length ? options : [{ value: 'skip', label: '跳过' }];
    return new Promise(resolve => {
      queue.push({ message, options: choices, timeoutMs, signal, resolve, askId: 'ask-' + ++sequence });
      pump();
    });
  }

  function answer(payload) {
    if (!pending || payload?.askId !== pending.askId) return false;
    const value = String(payload.value);
    if (!pending.options.some(option => option.value === value)) return false;
    pending.settle(value);
    return true;
  }

  function shutdown() {
    closed = true;
    pending?.settle('skip');
    for (const item of queue.splice(0)) item.resolve('skip');
  }

  return { askViaPet, answer, shutdown, hasPending: () => !!pending };
}

module.exports = { createAskGateway };
