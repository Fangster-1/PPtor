'use strict';

// 闭合围栏可比起始围栏更长。
function openingFence(line) {
  return /^(~{3,}|`{3,})/.exec(line)?.[0] || '';
}

function closesFence(line, marker) {
  return line.startsWith(marker) && openingFence(line) === line;
}

module.exports = { openingFence, closesFence };
