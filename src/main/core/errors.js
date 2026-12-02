'use strict';

class CancelledError extends Error {
  constructor(message = '已取消') {
    super(message);
    this.name = 'CancelledError';
    this.cancelled = true;
  }
}

function isCancelled(err) {
  if (!err) return false;
  if (err instanceof CancelledError || err.cancelled === true) return true;
  return err.message === '已取消';
}

module.exports = { CancelledError, isCancelled };
