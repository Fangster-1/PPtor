'use strict';
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const checks = ['lifecycle-regression.js', 'figure-layout-regression.js', 'structure-regression.js', 'integrity-regression.js', 'parser-quality-regression.js', 'selftest.js', 'translation-quality-regression.js', 'export-regression.js', 'recovery-regression.js', 'pipeline-commit-regression.js', 'runtime-regression.js', 'pet-ui-regression.js', 'pet-drag-regression.js'];
checks.unshift('document-structure-safety-regression.js', 'multimodal-integration-regression.js');
checks.unshift('figure-small-group-regression.js');
checks.unshift('partial-retry-regression.js');
checks.unshift('model-catalog-regression.js', 'model-gate-regression.js');
for (const file of checks) {
  const result = spawnSync(process.execPath, [path.join(__dirname, file)], {
    cwd: path.join(__dirname, '..'), stdio: 'inherit', timeout: 120000, windowsHide: true
  });
  if (result.error || result.status !== 0) {
    console.error(`Verification failed: ${file}`, result.error?.message || result.signal || result.status);
    process.exit(1);
  }
}
console.log('All core regressions passed. Run npm run smoke for native Electron acceptance.');
