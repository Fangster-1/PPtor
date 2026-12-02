'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const asar = require('@electron/asar');
const root = path.resolve(__dirname, '..');
const packageDir = path.resolve(process.argv[2]);
const archive = path.join(packageDir, 'win-unpacked', 'resources', 'app.asar');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const report = { files: [], ok: false };
function check(directory) {
  for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
    const relative = `${directory}/${entry.name}`;
    if (entry.isDirectory()) check(relative);
    else {
      const expected = hash(fs.readFileSync(path.join(root, relative)));
      assert.equal(hash(asar.extractFile(archive, path.normalize(relative))), expected, `Packaged file differs: ${relative}`);
      report.files.push({ path: relative, sha256: expected });
    }
  }
}
check('src');
check('assets');
check('build');
assert.deepEqual(asar.extractFile(archive, 'LICENSE'), fs.readFileSync(path.join(root, 'LICENSE')));
const archiveFiles = asar.listPackage(archive);
assert.ok(!archiveFiles.some(file => /^\/(?:config|cache|test-out|test-materials|docs|scripts|release|translated)(?:\/|$)/.test(file.replaceAll('\\', '/'))), 'local data, private papers, tests and technical documentation must not be packaged');
assert.ok(!archiveFiles.some(file => /(?:settings\.json|translate-cache\.json|parsed\.json)$/.test(file)), 'private test/configuration data must not be packaged');
const version = require('../package.json').version;
const packagedConfig = JSON.parse(asar.extractFile(archive, 'package.json').toString());
assert.equal(packagedConfig.version, version, 'packaged version must match the source');
assert.equal(packagedConfig.dependencies['pdfjs-dist'], require('../package.json').dependencies['pdfjs-dist']);
assert.deepEqual(packagedConfig.dependencies, require('../package.json').dependencies);
for (const name of Object.keys(packagedConfig.dependencies)) {
  const installed = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
  const packaged = JSON.parse(asar.extractFile(archive, path.normalize(`node_modules/${name}/package.json`)).toString());
  assert.equal(packaged.version, installed.version, `Packaged dependency differs: ${name}`);
}
for (const file of ['pdf.mjs', 'pdf.worker.mjs']) {
  const relative = `node_modules/pdfjs-dist/build/${file}`;
  assert.equal(hash(asar.extractFile(archive, path.normalize(relative))), hash(fs.readFileSync(path.join(root, relative))), `Packaged PDF engine differs: ${file}`);
}
const executable = path.join(packageDir, `PPtor-${version}-portable.exe`);
report.executable = { path: executable, version, bytes: fs.statSync(executable).size, sha256: hash(fs.readFileSync(executable)) };
report.ok = true;
fs.writeFileSync(path.join(packageDir, 'integrity-report.json'), JSON.stringify(report, null, 2));
fs.writeFileSync(executable + '.sha256', `${report.executable.sha256}  ${path.basename(executable)}\n`);
console.log(JSON.stringify({ ok: report.ok, files: report.files.length, executable: report.executable }));
