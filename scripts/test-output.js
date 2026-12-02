'use strict';

const fs = require('node:fs');
const path = require('node:path');

module.exports = function testOutput(name) {
  const base = path.resolve(__dirname, '..', 'test-out');
  const run = process.env.PPTOR_TEST_OUTPUT_ROOT || path.join(base, 'native', `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`);
  const output = path.resolve(run, name);
  const relative = path.relative(base, output);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('Native test output must stay inside project/test-out');
  }
  if (fs.existsSync(output) && fs.readdirSync(output).length) {
    throw new Error('Test output is not empty; use a new PPTOR_TEST_OUTPUT_ROOT');
  }
  fs.mkdirSync(output, { recursive: true });
  return output;
};
