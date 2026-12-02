'use strict';

const petWin = require('../pet/window');

function broadcast(channel, data) {
  for (const win of [petWin.getPetWindow()]) {
    if (win && !win.isDestroyed()) {
      try {
        win.webContents.send(channel, data);
      } catch {

      }
    }
  }
}

module.exports = { broadcast };
