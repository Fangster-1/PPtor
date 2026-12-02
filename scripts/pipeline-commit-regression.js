'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');

const MARKDOWN = '# Seed Study\n\nThe experimental results are reported across several independent benchmark datasets. The proposed method improves the measured accuracy in each evaluation.';

function hash(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

async function hashFile(file) {
  return hash(await fsp.readFile(file));
}

async function writeOutputs(outDir, baseName, formats, prefix) {
  await fsp.mkdir(outDir, { recursive: true });
  const files = [];
  for (const format of formats) {
    const file = path.join(outDir, `${baseName}.${format}`);
    await fsp.writeFile(file, `${prefix}:${format}:${baseName}\n`, 'utf8');
    files.push({ path: file, format });
  }
  return files;
}

function configFor(libraryDir, formats = ['md', 'html']) {
  return {
    parser: { mode: 'test' },
    translate: { model: 'offline-test', targetLang: 'zh', chunkTokens: 1200 },
    output: { libraryDir, formats, content: 'mono', layout: 'generic', renderMath: true }
  };
}

async function withRenameFailure(fsPromises, predicate, callback) {
  const originalRename = fsPromises.rename;
  let failed = false;
  fsPromises.rename = async (from, to) => {
    if (!failed && predicate(path.resolve(from), path.resolve(to))) {
      failed = true;
      const err = new Error('injected one-time rename failure');
      err.code = 'EIO';
      throw err;
    }
    return originalRename(from, to);
  };
  try {
    await callback(() => failed);
  } finally {
    fsPromises.rename = originalRename;
  }
  assert.equal(failed, true, 'the requested rename failure was not reached');
}

async function listFilesRecursive(root) {
  if (!fs.existsSync(root)) return [];
  const result = [];
  for (const entry of await fsp.readdir(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) result.push(...await listFilesRecursive(full));
    else result.push(full);
  }
  return result;
}

async function run() {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'pptor-pipeline-commit-'));
  const originalArgv = process.argv.slice();
  const originalDataDir = process.env.PPTOR_DATA_DIR;
  const originalRename = fs.promises.rename;
  let parser;
  let translator;
  let exporter;
  let text;
  let originalParse;
  let originalTranslateSegments;
  let originalExportResults;
  let originalExportFromMarkdown;
  let originalUniqueBaseName;
  let pipeline;
  let registry;
  try {
    process.argv.push('--smoke');
    process.env.PPTOR_DATA_DIR = path.join(temp, 'data');

    parser = require('../src/main/core/parser');
    translator = require('../src/main/core/translator');
    exporter = require('../src/main/core/exporter');
    text = require('../src/main/core/text');
    originalParse = parser.parse;
    originalTranslateSegments = translator.translateSegments;
    originalExportResults = exporter.exportResults;
    originalExportFromMarkdown = exporter.exportFromMarkdown;
    originalUniqueBaseName = text.uniqueBaseName;

    exporter.exportResults = async ({ outDir, baseName, outputConfig }) => ({
      files: await writeOutputs(outDir, baseName, outputConfig.formats, 'new'),
      embeddedMarkdown: MARKDOWN,
      monoEmbeddedMarkdown: MARKDOWN,
      bilingualEmbeddedMarkdown: MARKDOWN
    });
    exporter.exportFromMarkdown = async ({ outDir, baseName, formats }) => ({
      files: await writeOutputs(outDir, baseName, [...formats], 'reexport')
    });

    let baseNameOverride = '';
    let parseCalls = 0;
    let translationCalls = 0;
    let translateFailedIds = [];
    let parserWarnings = [];
    text.uniqueBaseName = (...args) => baseNameOverride || originalUniqueBaseName(...args);

    parser.parse = async () => {
      parseCalls++;
      return { markdown: MARKDOWN, images: [], meta: { qualityWarnings: parserWarnings } };
    };
    translator.translateSegments = async (segments) => {
      translationCalls++;
      const translations = new Map();
      for (const segment of segments) {
        if (segment.translatable) translations.set(segment.id, segment.content);
      }
      if (translateFailedIds.length) translations.failedIds = [...translateFailedIds];
      translations.metrics = {};
      return translations;
    };

    registry = require('../src/main/core/registry');
    pipeline = require('../src/main/core/pipeline');

    const registryFile = path.join(process.env.PPTOR_DATA_DIR, 'config', 'translated.json');

    async function makePaper(name, formats = ['md', 'html'], nestedFormats = []) {
      const root = path.join(temp, name);
      const libraryDir = path.join(root, 'library');
      const sourceDir = path.join(root, 'source');
      const pdfPath = path.join(sourceDir, `${name}.pdf`);
      await fsp.mkdir(libraryDir, { recursive: true });
      await fsp.mkdir(sourceDir, { recursive: true });
      await fsp.writeFile(pdfPath, `%PDF-1.4 ${name}\n`, 'utf8');
      const files = [];
      const oldHashes = new Map();
      for (const format of formats) {
        const file = path.join(libraryDir, `Seed Study.${format}`);
        await fsp.writeFile(file, `old:${name}:${format}\n`, 'utf8');
        files.push({ path: file, name: path.basename(file), format });
        oldHashes.set(file, await hashFile(file));
      }
      for (const format of nestedFormats) {
        const file = path.join(libraryDir, 'legacy-output', `Seed Study.${format}`);
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(file, `old:${name}:nested:${format}\n`, 'utf8');
        files.push({ path: file, name: path.basename(file), format });
        oldHashes.set(file, await hashFile(file));
      }
      const { key } = await registry.fingerprint(pdfPath);
      await registry.markDone(pdfPath, {
        title: 'Seed Study',
        baseName: 'Seed Study',
        outDir: libraryDir,
        formats: [...formats, ...nestedFormats],
        files,
        model: 'existing-model',
        targetLang: 'zh',
        content: 'mono'
      });
      await registry.saveBundle(key, {
        title: 'Seed Study',
        baseName: 'Seed Study',
        sourceName: name,
        outDir: libraryDir,
        embeddedMarkdown: MARKDOWN,
        translatedMarkdown: MARKDOWN,
        monoEmbeddedMarkdown: MARKDOWN,
        bilingualEmbeddedMarkdown: MARKDOWN,
        formats: [...formats, ...nestedFormats],
        files
      });
      await registry.lookup(pdfPath, { targetFormats: formats });
      return { name, root, libraryDir, pdfPath, key, files, oldHashes };
    }

    async function makeUnregisteredPaper(name) {
      const root = path.join(temp, name);
      const libraryDir = path.join(root, 'library');
      const sourceDir = path.join(root, 'source');
      const pdfPath = path.join(sourceDir, `${name}.pdf`);
      await fsp.mkdir(libraryDir, { recursive: true });
      await fsp.mkdir(sourceDir, { recursive: true });
      await fsp.writeFile(pdfPath, `%PDF-1.4 ${name}\n`, 'utf8');
      return { name, root, libraryDir, pdfPath, files: [], oldHashes: new Map() };
    }

    async function snapshot(paper) {
      const registryHash = fs.existsSync(registryFile) ? await hashFile(registryFile) : null;
      const bundle = registry.inspectBundleFile(paper.key);
      return {
        registryHash,
        bundleHash: bundle.exists ? await hashFile(bundle.path) : null,
        outputHashes: new Map(await Promise.all(paper.files.map(async (file) => [file.path, await hashFile(file.path)])))
      };
    }

    async function assertSnapshotUnchanged(paper, before) {
      assert.equal(fs.existsSync(registryFile) ? await hashFile(registryFile) : null, before.registryHash, 'registry changed after failed commit');
      const bundle = registry.inspectBundleFile(paper.key);
      assert.equal(bundle.exists ? await hashFile(bundle.path) : null, before.bundleHash, 'bundle changed after failed commit');
      for (const [file, expected] of before.outputHashes) {
        assert.equal(await hashFile(file), expected, `old output changed: ${file}`);
      }
    }

    async function runOne(paper, force) {
      return pipeline.runOne({
        pdfPath: paper.pdfPath,
        config: configFor(paper.libraryDir),
        report: () => {},
        signal: { cancelled: false },
        force
      });
    }

    const forcePaper = await makePaper('force-second-commit');
    const forceBefore = await snapshot(forcePaper);
    await withRenameFailure(fs.promises, (from, to) =>
      from.includes(`${path.sep}.Seed Study.pptor-`) && path.basename(from) === 'Seed Study.html' && path.dirname(to) === forcePaper.libraryDir,
    async (failed) => {
      await assert.rejects(runOne(forcePaper, true), /injected one-time rename failure/);
      assert.equal(failed(), true);
    });
    await assertSnapshotUnchanged(forcePaper, forceBefore);
    assert.equal((await listFilesRecursive(path.join(forcePaper.libraryDir, '.trash'))).length, 0, 'force rollback left stale backups');
    console.log('PASS force commit rolls back the first new file and restores all old outputs');

    const nonforcePaper = await makeUnregisteredPaper('nonforce-second-commit');
    const nonforceBefore = await snapshot(nonforcePaper);
    await withRenameFailure(fs.promises, (from, to) =>
      from.includes(`${path.sep}.Seed Study.pptor-`) && path.basename(from) === 'Seed Study.html' && path.dirname(to) === nonforcePaper.libraryDir,
    async (failed) => {
      await assert.rejects(runOne(nonforcePaper, false), /injected one-time rename failure/);
      assert.equal(failed(), true);
    });
    assert.equal(fs.existsSync(path.join(nonforcePaper.libraryDir, 'Seed Study.md')), false, 'non-force rollback left a partial output');
    assert.equal(fs.existsSync(path.join(nonforcePaper.libraryDir, 'Seed Study.html')), false, 'non-force rollback left a partial output');
    assert.equal(fs.existsSync(registryFile) ? await hashFile(registryFile) : null, nonforceBefore.registryHash);
    assert.equal((await registry.lookup(nonforcePaper.pdfPath)).record, null, 'failed non-force commit registered an output');
    console.log('PASS non-force commit rolls back the first new file without registering partial output');

    const stashPaper = await makePaper('stash-second-rename');
    const stashBefore = await snapshot(stashPaper);
    const stashTarget = stashPaper.files.find((file) => file.format === 'html').path;
    await withRenameFailure(fs.promises, (from, to) =>
      from === stashTarget && path.relative(stashPaper.libraryDir, to).startsWith(`.trash${path.sep}`),
    async (failed) => {
      await assert.rejects(runOne(stashPaper, true), /injected one-time rename failure/);
      assert.equal(failed(), true);
    });
    await assertSnapshotUnchanged(stashPaper, stashBefore);
    assert.equal((await listFilesRecursive(path.join(stashPaper.libraryDir, '.trash'))).length, 0, 'stash rollback left moved old files');
    console.log('PASS a partial old-output stash restores earlier files when a later move fails');

    const reExportPaper = await makePaper('reexport-second-format', ['md', 'html', 'pdf'], ['docx']);
    const reExportHit = await registry.lookup(reExportPaper.pdfPath, { targetFormats: ['md', 'html'] });
    assert.equal(reExportHit.translated, true, JSON.stringify(reExportHit));
    assert.equal(reExportHit.hasBundle, true, JSON.stringify(reExportHit));
    const reExportBefore = await snapshot(reExportPaper);
    await withRenameFailure(fs.promises, (from, to) =>
      from.includes(`${path.sep}.Seed Study.pptor-`) && path.basename(from) === 'Seed Study.html' && path.dirname(to) === reExportPaper.libraryDir,
    async (failed) => {
      const result = await pipeline.run({
        files: [reExportPaper.pdfPath],
        config: configFor(reExportPaper.libraryDir, ['md', 'html']),
        reformat: true,
        onProgress: () => {}
      });
      assert.equal(failed(), true);
      assert.equal(result.failed, 1, JSON.stringify(result));
    });
    await assertSnapshotUnchanged(reExportPaper, reExportBefore);
    assert.equal((await listFilesRecursive(path.join(reExportPaper.libraryDir, '.trash'))).length, 0, 're-export rollback left stale backups');
    console.log('PASS re-export restores the first replaced format and leaves other formats and legacy subfolders in place');

    const missingPaper = await makePaper('missing-format-second-rename', ['md']);
    const missingHit = await registry.lookup(missingPaper.pdfPath, { targetFormats: ['md', 'html', 'docx'] });
    assert.deepEqual(missingHit.missingFormats, ['html', 'docx']);
    const missingBefore = await snapshot(missingPaper);
    const parseCountBefore = parseCalls;
    const translationCountBefore = translationCalls;
    await withRenameFailure(fs.promises, (from, to) =>
      from.includes(`${path.sep}.Seed Study.pptor-`) && path.basename(from) === 'Seed Study.docx' && path.dirname(to) === missingPaper.libraryDir,
    async (failed) => {
      const result = await pipeline.run({
        files: [missingPaper.pdfPath],
        config: configFor(missingPaper.libraryDir, ['md', 'html', 'docx']),
        onProgress: () => {}
      });
      assert.equal(failed(), true);
      assert.equal(result.failed, 1);
      assert.equal(result.succeeded, 0);
      assert.equal(result.skipped, 0);
    });
    await assertSnapshotUnchanged(missingPaper, missingBefore);
    assert.equal(parseCalls, parseCountBefore, 'failed format completion fell through into parsing');
    assert.equal(translationCalls, translationCountBefore, 'failed format completion fell through into translation');
    assert.equal(fs.existsSync(path.join(missingPaper.libraryDir, 'Seed Study.html')), false);
    assert.equal(fs.existsSync(path.join(missingPaper.libraryDir, 'Seed Study.docx')), false);
    assert.equal((await listFilesRecursive(path.join(missingPaper.libraryDir, '.trash'))).length, 0);
    console.log('PASS failed missing-format completion is reported without skip or full retranslation');

    const noBundlePaper = await makePaper('missing-bundle', ['pdf']);
    const noBundleKey = (await registry.fingerprint(noBundlePaper.pdfPath)).key;
    await fsp.unlink(registry.inspectBundleFile(noBundleKey).path);
    const beforeMissingBundle = parseCalls;
    const unavailable = await pipeline.run({ files: [noBundlePaper.pdfPath], config: configFor(noBundlePaper.libraryDir, ['pdf', 'html']) });
    assert.equal(unavailable.failed, 1);
    assert.equal(unavailable.skipped, 0);
    assert.equal(parseCalls, beforeMissingBundle);
    assert.equal(translationCalls, translationCountBefore);
    console.log('PASS a missing rich snapshot stops completion without silently retranslating');

    const failedSegmentPaper = await makeUnregisteredPaper('failed-segment-persistence');
    const initialProgress = [];
    translateFailedIds = [0];
    parserWarnings = ['请检查原始公式'];
    const firstTranslation = await pipeline.runOne({
      pdfPath: failedSegmentPaper.pdfPath,
      config: configFor(failedSegmentPaper.libraryDir, ['md']),
      report: (event) => initialProgress.push(event),
      signal: { cancelled: false }
    });
    translateFailedIds = [];
    parserWarnings = [];
    assert.equal(firstTranslation.stats.failedSegments, 1);
    assert.deepEqual(firstTranslation.stats.parserWarnings, ['请检查原始公式']);
    assert.ok(initialProgress.some((event) => /1 段未能翻译/.test(event.message || '')));
    const { key: failedSegmentKey } = await registry.fingerprint(failedSegmentPaper.pdfPath);
    const firstRecordHit = await registry.lookup(failedSegmentPaper.pdfPath, { targetFormats: ['md'] });
    assert.equal(firstRecordHit.record.failedSegments, 1, 'registry did not persist the initial failed segment count');
    const firstBundle = await registry.getBundle(failedSegmentKey, firstRecordHit.record);
    assert.equal(firstBundle.failedSegments, 1, 'bundle did not persist the initial failed segment count');

    const parseCountBeforeSupplement = parseCalls;
    const translationCountBeforeSupplement = translationCalls;
    const supplement = await pipeline.run({
      files: [failedSegmentPaper.pdfPath],
      config: configFor(failedSegmentPaper.libraryDir, ['md', 'html']),
      onProgress: () => {}
    });
    assert.equal(supplement.ok, true);
    assert.equal(supplement.results[0].stats.failedSegments, 1, 'format completion dropped the recorded warning count');
    assert.equal(supplement.segmentFailures, 1, 'batch summary dropped the recorded warning count');
    assert.equal(supplement.parseWarningCount, 1);
    assert.equal(parseCalls, parseCountBeforeSupplement, 'format completion unexpectedly parsed again');
    assert.equal(translationCalls, translationCountBeforeSupplement, 'format completion unexpectedly translated again');
    const afterSupplement = await registry.lookup(failedSegmentPaper.pdfPath, { targetFormats: ['md', 'html'] });
    assert.equal(afterSupplement.record.failedSegments, 1, 'format completion overwrote registry failure metadata');
    assert.equal((await registry.getBundle(failedSegmentKey, afterSupplement.record)).failedSegments, 1);

    const { failedSegments: _discardedFailureCount, ...recordWithoutFailureCount } = afterSupplement.record;
    await registry.markDone(failedSegmentPaper.pdfPath, recordWithoutFailureCount);
    const recordFallbackHit = await registry.lookup(failedSegmentPaper.pdfPath, { targetFormats: ['md', 'html'] });
    assert.equal(recordFallbackHit.record.failedSegments, undefined);
    assert.equal((await registry.getBundle(failedSegmentKey, recordFallbackHit.record)).failedSegments, 1);
    const parseCountBeforeBundleFallback = parseCalls;
    const translationCountBeforeBundleFallback = translationCalls;
    const reformatted = await pipeline.run({
      files: [failedSegmentPaper.pdfPath],
      config: configFor(failedSegmentPaper.libraryDir, ['md', 'html']),
      reformat: true,
      onProgress: () => {}
    });
    assert.equal(reformatted.ok, true);
    assert.equal(reformatted.results[0].stats.failedSegments, 1, 'reformat did not fall back to the bundle failure count');
    assert.equal(reformatted.segmentFailures, 1);
    assert.equal(parseCalls, parseCountBeforeBundleFallback);
    assert.equal(translationCalls, translationCountBeforeBundleFallback);
    console.log('PASS failed-segment warning count persists through supplemental export and bundle fallback');

    const skipped = await pipeline.run({ files: [failedSegmentPaper.pdfPath], config: configFor(failedSegmentPaper.libraryDir, ['md', 'html']) });
    assert.equal(skipped.skipped, 1);
    assert.equal(skipped.segmentFailures, 1, 'skipping must retain the incomplete translation warning');
    assert.equal(skipped.parseWarningCount, 1, 'skipping must retain the parser warning');
    console.log('PASS repeated input retains the incomplete translation warning');

    const allFailedPaper = await makeUnregisteredPaper('all-segments-failed');
    translateFailedIds = [0, 1];
    await assert.rejects(pipeline.runOne({ pdfPath: allFailedPaper.pdfPath, config: configFor(allFailedPaper.libraryDir), report: () => {} }), /全部.*翻译失败/);
    translateFailedIds = [];
    assert.equal((await registry.lookup(allFailedPaper.pdfPath)).translated, false);
    assert.equal((await listFilesRecursive(allFailedPaper.libraryDir)).length, 0);
    console.log('PASS a wholly untranslated paper is not exported or registered');

    const conflictPaper = await makeUnregisteredPaper('nonforce-unrecorded-collision');
    const unrelated = path.join(conflictPaper.libraryDir, 'Seed Study.md');
    await fsp.writeFile(unrelated, 'unrecorded user file\n', 'utf8');
    const unrelatedHash = await hashFile(unrelated);
    baseNameOverride = 'Seed Study';
    await assert.rejects(runOne(conflictPaper, false), /已存在且未登记/);
    baseNameOverride = '';
    assert.equal(await hashFile(unrelated), unrelatedHash, 'non-force commit overwrote an unrecorded same-name output');
    assert.equal(fs.existsSync(path.join(conflictPaper.libraryDir, 'Seed Study.html')), false);
    console.log('PASS non-force commit refuses to overwrite an unrecorded same-name output');

    console.log('pipeline-commit-regression: all checks passed');
  } finally {
    fs.promises.rename = originalRename;
    if (parser && originalParse) parser.parse = originalParse;
    if (translator && originalTranslateSegments) translator.translateSegments = originalTranslateSegments;
    if (exporter && originalExportResults) exporter.exportResults = originalExportResults;
    if (exporter && originalExportFromMarkdown) exporter.exportFromMarkdown = originalExportFromMarkdown;
    if (text && originalUniqueBaseName) text.uniqueBaseName = originalUniqueBaseName;
    process.argv.splice(0, process.argv.length, ...originalArgv);
    if (originalDataDir === undefined) delete process.env.PPTOR_DATA_DIR;
    else process.env.PPTOR_DATA_DIR = originalDataDir;
    await fsp.rm(temp, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err.stack || err);
  process.exitCode = 1;
});
