'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const projectRoot = path.resolve(__dirname, '..');
const runtimeFiles = [
  'src/main/main.js',
  'src/main/ipc/index.js',
  'src/main/ipc/broadcast.js',
  'src/main/ipc/ask-gateway.js',
  'src/main/ipc/job-manager.js',
  'src/main/config.js',
  'src/main/menu.js',
  'src/main/preload.js',
  'src/main/tray-dot.js',
  'src/main/tray.js',
  'src/main/pet/window.js',
  'src/main/core/pipeline.js',
  'src/main/core/registry.js',
  'src/main/core/bundles.js',
  'src/main/core/extract.js',
  'src/main/core/errors.js',
  'src/main/core/llm-client.js',
  'src/main/core/translator.js',
  'src/main/core/parser.js',
  'src/main/core/async.js',
  'src/main/core/context.js',
  'src/main/paths.js'
];

function check(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}: ${err.message}`);
    process.exitCode = 1;
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}: ${err.message}`);
    process.exitCode = 1;
  }
}

for (const file of runtimeFiles) {
  check(`syntax ${file}`, () => execFileSync(process.execPath, ['--check', path.join(projectRoot, file)], { stdio: 'pipe' }));
}

const pipelineSource = fs.readFileSync(path.join(projectRoot, 'src/main/core/pipeline.js'), 'utf8');
const mainSource = fs.readFileSync(path.join(projectRoot, 'src/main/main.js'), 'utf8');
const ipcSource = fs.readFileSync(path.join(projectRoot, 'src/main/ipc/index.js'), 'utf8');
const preloadSource = fs.readFileSync(path.join(projectRoot, 'src/main/preload.js'), 'utf8');
check('connectivity starts only after renderer-ready handshake and shares the main status source', () => {
  assert.match(mainSource, /const startConnectivityChecks/);
  assert.match(mainSource, /setTimeout\(startConnectivityChecks, 8000\)/);
  assert.match(ipcSource, /connectivity:rendererReady/);
  assert.match(preloadSource, /connectivityReady/);
  assert.match(mainSource, /runCheck: \(opts\) => getConfig\(\)\.translate\.multimodal === true/);
  assert.match(mainSource, /assertVisionCapability\(getConfig\(\)\.translate\)\.then\(\(\) => \(\{ ok: true \}\)\)/);
  assert.match(mainSource, /checkConnectivity\(getConfig\(\)\.translate, opts\)/);
  assert.match(mainSource, /createConnectivityTracker/);
  assert.match(mainSource, /myId !== requestId/);
  assert.match(mainSource, /getConnectivityStatus/);
  assert.match(ipcSource, /testModelConnectivity\(\{ force: true \}\)/);
  assert.match(mainSource, /testModelConnectivity: \(options\) => controller\.testModelConnectivity\(options\)/);
  assert.match(mainSource, /getConnectivityStatus: \(\) => controller\.getConnectivityStatus\(\)/);
});
check('pipeline guards missing PDF output', () => {
  assert.match(pipelineSource, /PDF 导出未准备好打印内容/);
  assert.match(pipelineSource, /PDF 导出未生成文件/);
});
check('pipeline has atomic staging commit (flat library output)', () => {
  assert.match(pipelineSource, /pptor-\$\{process\.pid\}/);
  assert.match(pipelineSource, /commitStagedFiles/);
  assert.match(pipelineSource, /path\.join\(libraryDir, path\.basename\(file\.path\)\)/);
  assert.doesNotMatch(pipelineSource, /path\.join\(libraryDir, baseName\)\s*;?\s*\/\/ 子目录/);
});
check('pipeline does not copy source PDF into output', () => {
  assert.doesNotMatch(pipelineSource, /copyFile\(pdfPath/);
});
check('pipeline separates indeterminate parse from exact translation progress', () => {
  const { makeReporter } = require(path.join(projectRoot, 'src/main/core/pipeline.js'));
  const events = [];
  const report = makeReporter((event) => events.push(event), { index: 0, total: 1, fileName: 'paper.pdf' });
  report({ stage: 'parse', message: 'MinerU running' });
  report({ stage: 'translate', message: '1/2', percent: 50 });
  assert.equal(events[0].phasePercent, null);
  assert.equal(events[0].phaseIndeterminate, true);
  assert.equal(events[1].phasePercent, 50);
  assert.equal(events[1].phaseIndeterminate, false);
  assert.ok(events[1].percent > events[0].percent);
});
check('pipeline reports preflight record checking with a deadline', () => {
  assert.match(pipelineSource, /stage: 'prepare', percent: 50, message: '正在检查翻译记录/);
  assert.match(pipelineSource, /读取文件「\$\{fileName\}」的翻译记录/);
});
(async () => {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'pptor-runtime-'));
  try {
    await checkAsync('preflight deadline stops a stalled operation', async () => {
      const { withDeadline } = require(path.join(projectRoot, 'src/main/core/async.js'));
      await assert.rejects(
        withDeadline(() => new Promise(() => {}), { timeoutMs: 25, label: '测试文件读取' }),
        /测试文件读取超时/
      );
    });

    await checkAsync('preflight deadline responds to cancellation', async () => {
      const { withDeadline } = require(path.join(projectRoot, 'src/main/core/async.js'));
      const handlers = new Set();
      const signal = {
        cancelled: false,
        addCancelHandler(handler) {
          handlers.add(handler);
          return () => handlers.delete(handler);
        },
        cancel() {
          this.cancelled = true;
          for (const handler of [...handlers]) handler();
        }
      };
      const pending = withDeadline(() => new Promise(() => {}), {
        timeoutMs: 1000,
        signal,
        label: '测试文件读取'
      });
      setTimeout(() => signal.cancel(), 25);
      await assert.rejects(pending, /已取消/);
    });

    await checkAsync('standalone selftest leaves caller config, registry, and cache untouched', async () => {
      const sentinelRoot = path.join(temp, 'selftest-sentinel');
      const sentinels = new Map([
        [path.join(sentinelRoot, 'config', 'settings.json'), '{"sentinel":"settings"}\n'],
        [path.join(sentinelRoot, 'config', 'translated.json'), '{"sentinel":"registry"}\n'],
        [path.join(sentinelRoot, 'cache', 'translate-cache.json'), '{"sentinel":"translation-cache"}\n'],
        [path.join(sentinelRoot, 'cache', 'translations', 'sentinel.bundle.gz'), 'synthetic bundle sentinel\n']
      ]);
      for (const [file, content] of sentinels) {
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(file, content, 'utf8');
      }
      const digest = async (file) => crypto.createHash('sha256').update(await fsp.readFile(file)).digest('hex');
      const before = new Map(await Promise.all([...sentinels.keys()].map(async (file) => [file, await digest(file)])));
      execFileSync(process.execPath, [path.join(projectRoot, 'scripts/selftest.js'), '--smoke'], {
        cwd: projectRoot,
        env: { ...process.env, PPTOR_DATA_DIR: sentinelRoot },
        stdio: 'pipe',
        timeout: 120000
      });
      const after = new Map(await Promise.all([...sentinels.keys()].map(async (file) => [file, await digest(file)])));
      assert.deepEqual(after, before, 'selftest wrote into the supplied data/cache root');
    });

    check('smoke isolation path is outside project output', () => {
      const smokePath = path.join(os.tmpdir(), 'pptor-smoke', String(process.pid));
      const projectPrefix = `${path.resolve(projectRoot).toLowerCase()}${path.sep}`;
      assert.equal(path.resolve(smokePath).toLowerCase().startsWith(projectPrefix), false);
    });

    check('paths isolates smoke data at module load and ignores the override during normal startup', () => {
      const Module = require('node:module');
      const pathsPath = path.join(projectRoot, 'src/main/paths.js');
      const pathsId = require.resolve(pathsPath);
      const originalLoad = Module._load;
      const originalArgv = process.argv.slice();
      const hadDataDir = Object.prototype.hasOwnProperty.call(process.env, 'PPTOR_DATA_DIR');
      const originalDataDir = process.env.PPTOR_DATA_DIR;
      const originalCache = require.cache[pathsId];
      const app = { isPackaged: false, getPath() { throw new Error('isolated paths must not query Electron paths'); } };

      const withFreshPaths = (extraArgs, dataDir, inspect) => {
        try {
          const argv = originalArgv.filter((arg) => arg !== '--smoke');
          process.argv.splice(0, process.argv.length, ...argv, ...extraArgs);
          process.env.PPTOR_DATA_DIR = dataDir;
          delete require.cache[pathsId];
          Module._load = function (request, parent, isMain) {
            if (parent && parent.filename === pathsId && request === 'electron') return { app };
            return originalLoad.call(this, request, parent, isMain);
          };
          inspect(require(pathsId));
        } finally {
          Module._load = originalLoad;
          process.argv.splice(0, process.argv.length, ...originalArgv);
          if (hadDataDir) process.env.PPTOR_DATA_DIR = originalDataDir;
          else delete process.env.PPTOR_DATA_DIR;
          delete require.cache[pathsId];
          if (originalCache) require.cache[pathsId] = originalCache;
        }
      };

      const smokeRoot = path.join(temp, 'smoke-data');
      withFreshPaths(['--smoke'], smokeRoot, (paths) => {
        assert.equal(paths.isSmoke(), true);
        assert.equal(paths.root(), path.resolve(smokeRoot));
        assert.equal(paths.configFile(), path.join(smokeRoot, 'config', 'settings.json'));
        assert.equal(paths.cacheDir(), path.join(smokeRoot, 'cache'));
        assert.equal(paths.dataFile('translated.json'), path.join(smokeRoot, 'config', 'translated.json'));
        assert.ok(fs.existsSync(path.join(smokeRoot, 'config')));
        assert.ok(fs.existsSync(path.join(smokeRoot, 'cache')));
      });

      const ordinaryRoot = path.join(temp, 'ignored-normal-data');
      withFreshPaths([], ordinaryRoot, (paths) => {
        assert.equal(paths.isSmoke(), false);
        assert.notEqual(paths.root(), path.resolve(ordinaryRoot));
      });
    });

    await checkAsync('pipeline removes failed PDF staging directory', async () => {
      const Module = require('node:module');
      const pipelinePath = path.join(projectRoot, 'src/main/core/pipeline.js');
      const originalLoad = Module._load;
      const sourcePdf = path.join(temp, 'source.pdf');
      await fsp.writeFile(sourcePdf, 'pdf', 'utf8');
      const makeStubs = () => ({
        './parser': { parse: async () => ({ markdown: '# source', images: [], meta: {} }) },
        './chunker': {
          splitMarkdown: () => [{ id: 0, content: 'Text', trailing: '', translatable: true }],
          reassemble: () => '# 译文'
        },
        './translator': { translateSegments: async () => new Map([[0, '译文']]), flushCache: async () => {} },
        './exporter': {
          exportResults: async ({ outDir, baseName, pendingPdf }) => {
            await fsp.mkdir(outDir, { recursive: true });
            const pdfPath = path.join(outDir, `${baseName}.pdf`);
            pendingPdf.html = '<html><body>译文</body></html>';
            pendingPdf.path = pdfPath;
            return { outDir, translatedMarkdown: '# 译文', files: [{ path: pdfPath, pending: true }] };
          }
        },
        './text': {
          detectEnglishPaper: () => ({ isEnglish: true, cjkRatio: 0, reason: '' }),
          extractTitle: () => '标题',
          uniqueDirName: () => '标题',
          uniqueBaseName: () => '标题'
        },
        './registry': { markDone: async () => {}, lookup: async () => ({ translated: false }) }
      });
      Module._load = function (request, parent, isMain) {
        if (parent && parent.filename === pipelinePath) {
          const stubs = makeStubs();
          if (Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
        }
        return originalLoad.call(this, request, parent, isMain);
      };
      delete require.cache[require.resolve(pipelinePath)];
      const { runOne } = require(pipelinePath);
      const config = {
        parser: { mode: 'cloud' },
        translate: { chunkTokens: 1200 },
        output: { libraryDir: path.join(temp, 'failed-lib'), formats: ['pdf'], layout: 'generic', content: 'mono' }
      };
      try {
        await assert.rejects(
          runOne({ pdfPath: sourcePdf, config, report: () => {}, signal: { cancelled: false }, printPdf: async () => {} }),
          /PDF 导出未生成文件/
        );
        assert.deepEqual(await fsp.readdir(config.output.libraryDir), []);
      } finally {
        Module._load = originalLoad;
        delete require.cache[require.resolve(pipelinePath)];
      }
    });

    await checkAsync('pipeline cancels before atomic commit', async () => {
      const Module = require('node:module');
      const pipelinePath = path.join(projectRoot, 'src/main/core/pipeline.js');
      const originalLoad = Module._load;
      const sourcePdf = path.join(temp, 'source-cancel.pdf');
      await fsp.writeFile(sourcePdf, 'pdf', 'utf8');
      const config = {
        parser: { mode: 'cloud' },
        translate: { chunkTokens: 1200 },
        output: { libraryDir: path.join(temp, 'cancel-lib'), formats: ['pdf'], layout: 'generic', content: 'mono' }
      };
      Module._load = function (request, parent, isMain) {
        if (parent && parent.filename === pipelinePath) {
          if (request === './parser') return { parse: async () => ({ markdown: '# source', images: [], meta: {} }) };
          if (request === './chunker') return { splitMarkdown: () => [{ id: 0, content: 'Text', trailing: '', translatable: true }], reassemble: () => '# 译文' };
          if (request === './translator') return { translateSegments: async () => new Map([[0, '译文']]), flushCache: async () => {} };
          if (request === './exporter') return { exportResults: async ({ outDir, baseName, pendingPdf }) => {
            await fsp.mkdir(outDir, { recursive: true });
            pendingPdf.html = '<html></html>';
            pendingPdf.path = path.join(outDir, `${baseName}.pdf`);
            return { files: [{ path: pendingPdf.path, pending: true }], outDir, translatedMarkdown: '# 译文' };
          } };
          if (request === './text') return { detectEnglishPaper: () => ({ isEnglish: true, cjkRatio: 0 }), extractTitle: () => '标题', uniqueDirName: () => '标题', uniqueBaseName: () => '标题' };
          if (request === './registry') return { markDone: async () => {}, lookup: async () => ({ translated: false }) };
        }
        return originalLoad.call(this, request, parent, isMain);
      };
      delete require.cache[require.resolve(pipelinePath)];
      const { runOne } = require(pipelinePath);
      const signal = { cancelled: false };
      try {
        await assert.rejects(
          runOne({
            pdfPath: sourcePdf,
            config,
            report: () => {},
            signal,
            printPdf: async (_html, pdfPath) => {
              await fsp.writeFile(pdfPath, 'pdf', 'utf8');
              signal.cancelled = true;
            }
          }),
          /已取消/
        );
        assert.deepEqual(await fsp.readdir(config.output.libraryDir), []);
      } finally {
        Module._load = originalLoad;
        delete require.cache[require.resolve(pipelinePath)];
      }
    });

    await checkAsync('pipeline commits a complete paper into the library root', async () => {
      const Module = require('node:module');
      const pipelinePath = path.join(projectRoot, 'src/main/core/pipeline.js');
      const originalLoad = Module._load;
      const sourcePdf = path.join(temp, 'source-complete.pdf');
      await fsp.writeFile(sourcePdf, 'pdf', 'utf8');
      Module._load = function (request, parent, isMain) {
        if (parent && parent.filename === pipelinePath) {
          if (request === './parser') return { parse: async () => ({ markdown: '# source', images: [], meta: {} }) };
          if (request === './chunker') return {
            splitMarkdown: () => [{ id: 0, content: 'Text', trailing: '', translatable: true }],
            reassemble: () => '# 中文标题\n\n译文正文'
          };
          if (request === './translator') return { translateSegments: async () => new Map([[0, '译文正文']]), flushCache: async () => {} };
          if (request === './exporter') return { exportResults: async ({ outDir, baseName }) => {
            await fsp.mkdir(outDir, { recursive: true });
            const md = path.join(outDir, `${baseName}.md`);
            const html = path.join(outDir, `${baseName}.html`);
            await fsp.writeFile(md, '# 中文标题\n\n译文正文', 'utf8');
            await fsp.writeFile(html, '<h1>中文标题</h1>', 'utf8');
            return { files: [{ path: md }, { path: html }], embeddedMarkdown: '# 中文标题\n\n译文正文' };
          } };
          if (request === './text') return { detectEnglishPaper: () => ({ isEnglish: true, cjkRatio: 0 }), extractTitle: () => '中文标题', uniqueBaseName: () => '中文标题' };
          if (request === './registry') return {
            lookup: async () => ({ translated: false }), markDone: async () => {}, fingerprint: async () => ({ key: 'complete' }), saveBundle: async () => {}
          };
        }
        return originalLoad.call(this, request, parent, isMain);
      };
      delete require.cache[require.resolve(pipelinePath)];
      const { runOne } = require(pipelinePath);
      const libraryDir = path.join(temp, 'complete-lib');
      try {
        const result = await runOne({
          pdfPath: sourcePdf,
          config: { parser: {}, translate: { chunkTokens: 1200, model: 'test', targetLang: 'zh' }, output: { libraryDir, formats: ['md', 'html'], layout: 'generic', content: 'mono' } },
          report: () => {}, signal: { cancelled: false }
        });
        assert.equal(result.outDir, libraryDir);
        assert.deepEqual((await fsp.readdir(libraryDir)).sort(), ['中文标题.html', '中文标题.md']);
        assert.ok(result.files.every((file) => path.dirname(file.path) === libraryDir));
      } finally {
        Module._load = originalLoad;
        delete require.cache[require.resolve(pipelinePath)];
      }
    });

    await checkAsync('config normalizes mono/docx formats', () => {
      const config = require(path.join(projectRoot, 'src/main/config.js'));
      assert.deepEqual(config.normalizeFormats(['bilingual', 'word', 'md', 'md']), ['docx', 'md']);
      assert.equal(config.deepMerge(config.DEFAULTS, { output: { content: 'bilingual' } }).output.content, 'bilingual');
    });

    await checkAsync('config migrates removed siliconflow provider to custom without losing the active key', async () => {
      const isolated = path.join(temp, 'config-siliconflow-migration');
      const configDir = path.join(isolated, 'config');
      const file = path.join(configDir, 'settings.json');
      await fsp.mkdir(configDir, { recursive: true });
      await fsp.writeFile(file, JSON.stringify({
        translate: {
          provider: 'siliconflow', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct',
          apiKey: 'legacy-key', providerKeys: { siliconflow: 'legacy-key', custom: 'stale-key' }
        },
        parser: { mode: 'cloud' }, output: { content: 'mono', formats: ['pdf'] }
      }), 'utf8');
      const source = "const c=require('./src/main/config');c.initStore();process.stdout.write(JSON.stringify(c.getConfig().translate));";
      const raw = execFileSync(process.execPath, ['-e', source, '--', '--smoke'], {
        cwd: projectRoot, env: { ...process.env, PPTOR_DATA_DIR: isolated }, encoding: 'utf8'
      });
      const translate = JSON.parse(raw);
      assert.equal(translate.provider, 'custom');
      assert.equal(translate.apiKey, 'legacy-key');
      assert.equal(translate.providerKeys.custom, 'legacy-key');
      assert.equal(Object.hasOwn(translate.providerKeys, 'siliconflow'), false);
      const persisted = JSON.parse(await fsp.readFile(file, 'utf8'));
      assert.equal(Object.hasOwn(persisted.translate.providerKeys || {}, 'siliconflow'), false);
    });

    await checkAsync('config save normalizes an isolated smoke store', async () => {
      const isolated = path.join(temp, 'config-smoke');
      const source = [
        "const c=require('./src/main/config');",
        'c.initStore();',
        "const r=c.saveConfig({output:{content:'bilingual',formats:['word']}});",
        "process.stdout.write(JSON.stringify({content:r.output.content,formats:r.output.formats}));"
      ].join('');
      const raw = execFileSync(process.execPath, ['-e', source, '--', '--smoke'], {
        cwd: projectRoot,
        env: { ...process.env, PPTOR_DATA_DIR: isolated },
        encoding: 'utf8'
      });
      assert.deepEqual(JSON.parse(raw), { content: 'bilingual', formats: ['docx'] });
      assert.equal(fs.existsSync(path.join(isolated, 'config', 'settings.json')), true);
    });

    await checkAsync('config init avoids an unnecessary startup write', async () => {
      const isolated = path.join(temp, 'config-noop');
      const configDir = path.join(isolated, 'config');
      await fsp.mkdir(configDir, { recursive: true });
      const file = path.join(configDir, 'settings.json');
      const content = JSON.stringify({
        translate: {
          targetLang: 'zh',
          apiKey: '',
          apiKeyEnc: 'already-encrypted',
          modelLibraryVersion: 1,
          activeModelId: 'deepseek',
          modelProfiles: [{ id: 'deepseek', label: 'DeepSeek Flash', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash', credentialId: 'credential-deepseek-main' }],
          credentialsEnc: {}
        },
        parser: { mode: 'cloud', mineruTokenEnc: 'already-encrypted' },
        output: { content: 'mono', formats: ['pdf'] }
      });
      await fsp.writeFile(file, content, 'utf8');
      const before = await fsp.stat(file);
      await new Promise((resolve) => setTimeout(resolve, 20));
      execFileSync(process.execPath, ['-e', "require('./src/main/config').initStore()", '--', '--smoke'], {
        cwd: projectRoot,
        env: { ...process.env, PPTOR_DATA_DIR: isolated },
        stdio: 'pipe'
      });
      const after = await fsp.stat(file);
      assert.equal(after.mtimeMs, before.mtimeMs);
      assert.equal(await fsp.readFile(file, 'utf8'), content);
    });

    await checkAsync('undecryptable credentials surface a re-enter hint', async () => {
      const isolated = path.join(temp, 'config-decrypt-fail');
      const configDir = path.join(isolated, 'config');
      await fsp.mkdir(configDir, { recursive: true });
      const file = path.join(configDir, 'settings.json');
      const enc = Buffer.from('not-decryptable-on-this-machine').toString('base64');
      await fsp.writeFile(file, JSON.stringify({
        translate: {
          targetLang: 'zh',
          apiKey: '',
          apiKeyEnc: enc,
          modelLibraryVersion: 1,
          activeModelId: 'deepseek',
          modelProfiles: [{ id: 'deepseek', label: 'DeepSeek Flash', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash', credentialId: 'credential-deepseek-main' }],
          providerKeysEnc: { deepseek: enc },
          credentialsEnc: { 'credential-deepseek-main': enc }
        },
        parser: { mode: 'cloud', mineruTokenEnc: enc },
        output: { content: 'mono', formats: ['pdf'] }
      }), 'utf8');
      const probe = `
        const c = require('./src/main/config');
        c.initStore();
        const out = {
          status: c.getCredentialDecryptStatus(),
          pub: c.publicConfig().credentialDecrypt
        };
        const { createJobManager } = require('./src/main/ipc/job-manager');
        const m = createJobManager({ askViaPet: async () => 'skip', getCacheReady: async () => {}, getModelCatalog: () => null });
        m.start({ files: ['x.pdf'] }).then(gate => {
          out.gate = gate;
          c.saveModelProfile({ id: 'deepseek', label: 'DeepSeek Flash', provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash', credentialId: 'credential-deepseek-main', activate: true }, 'new-key-123456');
          out.afterSave = c.getCredentialDecryptStatus();
          console.log('CRED_PROBE ' + JSON.stringify(out));
        });
      `;
      const stdout = execFileSync(process.execPath, ['-e', probe, '--', '--smoke'], {
        cwd: projectRoot,
        env: { ...process.env, PPTOR_DATA_DIR: isolated },
        stdio: 'pipe'
      }).toString();
      const line = stdout.split(/\r?\n/).find(l => l.startsWith('CRED_PROBE '));
      assert.ok(line, 'probe prints result');
      const out = JSON.parse(line.slice('CRED_PROBE '.length));
      assert.equal(out.status.tokenFailed, true);
      assert.equal(out.status.apiKeyFailed, true);
      assert.equal(out.pub.tokenFailed, true);
      assert.equal(out.pub.apiKeyFailed, true);
      assert.equal(out.gate.code, 'NO_API_KEY');
      assert.match(out.gate.message, /无法在本机解密/);
      assert.equal(out.afterSave.apiKeyFailed, false, 're-entering a key clears the hint');
    });

    await checkAsync('translator aborts an in-flight request promptly', async () => {
      const translator = require(path.join(projectRoot, 'src/main/core/translator.js'));
      await translator.initCache(path.join(temp, 'cache'));
      const oldFetch = global.fetch;
      global.fetch = (_url, options) => new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
      const handlers = new Set();
      const signal = {
        cancelled: false,
        addCancelHandler(handler) {
          handlers.add(handler);
          return () => handlers.delete(handler);
        },
        cancel() {
          this.cancelled = true;
          for (const handler of [...handlers]) handler();
        }
      };
      try {
        const pending = translator.translateSegments(
          [{ id: 1, content: 'This request must be cancelled.', translatable: true }],
          { baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'test', model: 'test', sourceLang: 'en', targetLang: 'zh', maxRetries: 0 },
          { signal }
        );
        setTimeout(() => signal.cancel(), 25);
        await assert.rejects(pending, /已取消/);
      } finally {
        global.fetch = oldFetch;
      }
    });

    await checkAsync('translator testApi resolves model aliases without a scope error', async () => {
      const translator = require(path.join(projectRoot, 'src/main/core/translator.js'));
      const oldFetch = global.fetch;
      let requestBody = null;
      global.fetch = async (_url, options) => {
        requestBody = JSON.parse(options.body);
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ choices: [{ message: { content: '快速的棕色狐狸。' } }] })
        };
      };
      try {
        const result = await translator.testApi({
          baseUrl: 'https://api.deepseek.com/v1', apiKey: 'test', model: 'deepseek-flash'
        });
        assert.equal(result.ok, true);
        assert.equal(requestBody.model, 'deepseek-chat');
      } finally {
        global.fetch = oldFetch;
      }
    });

    await checkAsync('MinerU polling retries transient network failures and preserves their cause', async () => {
      const parser = require(path.join(projectRoot, 'src/main/core/parser.js'));
      const pdf = path.join(temp, 'network-retry.pdf');
      await fsp.writeFile(pdf, '%PDF-1.4 test');
      const oldFetch = global.fetch;
      const progress = [];
      let polls = 0;
      let uploads = 0;
      const json = (value) => ({ ok: true, status: 200, text: async () => JSON.stringify(value) });
      global.fetch = async (url, options = {}) => {
        if (String(url).includes('/file-urls/batch')) {
          return json({ code: 0, data: { batch_id: 'network-retry', file_urls: ['https://upload.test/paper.pdf'] } });
        }
        if (options.method === 'PUT') {
          uploads += 1;
          if (uploads <= 3) {
            const cause = Object.assign(new Error('upload socket closed'), { code: 'ECONNRESET' });
            throw Object.assign(new TypeError('fetch failed'), { cause });
          }
          return { ok: true, status: 200 };
        }
        if (String(url).includes('/extract-results/batch/')) {
          polls += 1;
          const cause = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
          throw Object.assign(new TypeError('fetch failed'), { cause });
        }
        throw new Error(`unexpected URL ${url}`);
      };
      try {
        await assert.rejects(
          parser.parse({
            pdfPath: pdf,
            workDir: path.join(temp, 'network-retry-work'),
            parserConfig: { mode: 'cloud', mineruToken: 'test-token' },
            onProgress: (event) => progress.push(event),
            signal: { cancelled: false }
          }),
          /查询 MinerU 解析进度失败[\s\S]*ECONNRESET/
        );
        assert.equal(uploads, 4);
        assert.equal(polls, 4);
        assert.equal(progress.filter((event) => event.message.includes('上传连接暂时中断')).length, 3);
        assert.equal(progress.filter((event) => event.message.includes('网络连接暂时中断')).length, 3);
      } finally {
        global.fetch = oldFetch;
      }
    });

    await checkAsync('translator sends only text and strips embedded image payloads', async () => {
      const translator = require(path.join(projectRoot, 'src/main/core/translator.js'));
      await translator.initCache(path.join(temp, 'text-only-cache'));
      const oldFetch = global.fetch;
      let request;
      global.fetch = async (_url, options) => {
        request = JSON.parse(options.body);
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ choices: [{ message: { content: '译文 [[PPTOR_IMAGE_0001]]' } }] })
        };
      };
      try {
        const dataUri = 'data:image/png;base64,' + 'A'.repeat(4096);
        const result = await translator.translateSegments(
          [{ id: 2, content: `Figure ![sample](${dataUri})`, translatable: true }],
          { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'test', model: 'deepseek-flash', sourceLang: 'en', targetLang: 'zh', thinking: 'off', maxRetries: 0 },
          { signal: { cancelled: false } }
        );
        const user = request.messages.find((message) => message.role === 'user');
        assert.equal(typeof user.content, 'string');
        assert.doesNotMatch(user.content, /data:image|AAAA/);
        assert.match(user.content, /PPTOR_IMAGE_0001/);
        assert.deepEqual(request.thinking, { type: 'disabled' });
        assert.equal(request.tool_choice, 'none');
        assert.ok(request.max_tokens >= 768 && request.max_tokens <= 4096);
        assert.match(result.get(2), new RegExp(dataUri));
      } finally {
        global.fetch = oldFetch;
      }
    });

    await checkAsync('translator cache stays under the byte budget', async () => {
      const translator = require(path.join(projectRoot, 'src/main/core/translator.js'));
      await translator.initCache(path.join(temp, 'bounded-cache'));
      const oldFetch = global.fetch;
      const largeTranslation = 'x'.repeat(390000);
      global.fetch = async (_url, _options) => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ choices: [{ message: { content: largeTranslation } }] })
      });
      try {
        const segments = Array.from({ length: 100 }, (_, id) => ({
          id,
          content: `segment ${id}`,
          translatable: true
        }));
        const result = await translator.translateSegments(
          segments,
          { baseUrl: 'http://cache.test/v1', apiKey: 'test', model: 'test', sourceLang: 'en', targetLang: 'zh', concurrency: 10, maxRetries: 0 },
          { signal: { cancelled: false } }
        );
        const stats = translator.cacheStats();
        assert.equal(result.size, 100);
        assert.ok(stats.bytes <= stats.maxBytes, `cache bytes ${stats.bytes} exceed ${stats.maxBytes}`);
        assert.ok(stats.entries < 100, 'large entries should be LRU-evicted by the byte budget');
      } finally {
        global.fetch = oldFetch;
      }
    });

    await checkAsync('model library CRUD and activation cycle', async () => {
      const isolated = path.join(temp, 'config-model-library');
      const source = [
        "const c=require('./src/main/config');",
        'c.initStore();',
        'const list=c.listModelProfiles();',
        "const mimoP=list.profiles.find(p=>p.provider==='mimo');",
        "const act=c.activateModelProfile(mimoP.id);",
        "const saved=c.saveModelProfile({label:'Custom Test',provider:'custom',baseUrl:'https://custom.test/v1',model:'custom-v1',apiKey:'test-secret-key'});",
        'const listAfter=c.listModelProfiles();',
        "const rm=c.removeModelProfile(saved.profile.id);",
        'const cfg=c.getConfig();',
        "process.stdout.write(JSON.stringify({list,act,saved,listAfter,rm,activeModel:cfg.translate.model,activeBaseUrl:cfg.translate.baseUrl}));"
      ].join('');
      const raw = execFileSync(process.execPath, ['-e', source, '--', '--smoke'], {
        cwd: projectRoot,
        env: { ...process.env, PPTOR_DATA_DIR: isolated },
        encoding: 'utf8'
      });
      const data = JSON.parse(raw);

      assert.ok(data.list.profiles.some(p => p.provider === 'deepseek'));
      assert.ok(data.list.profiles.some(p => p.provider === 'zhipu'));
      assert.ok(data.list.profiles.some(p => p.provider === 'mimo'));

      assert.equal(data.act.ok, true);
      assert.equal(data.activeModel, 'mimo-v2.6-flash');
      assert.equal(data.activeBaseUrl, 'https://api.xiaomimimo.com/v1');

      assert.equal(data.saved.ok, true);
      assert.ok(data.listAfter.profiles.some(p => p.id === data.saved.profile.id));

      assert.equal(data.rm.ok, true);
    });

    await checkAsync('translator resolves Xiaomi MiMo alias and verifies theme color tokens', async () => {
      const translator = require(path.join(projectRoot, 'src/main/core/translator.js'));
      assert.equal(translator.resolveModelAlias('mimo-2.6-flash'), 'mimo-v2.6-flash');
      assert.equal(translator.resolveModelAlias('mimo-v2.6-flash'), 'mimo-v2.6-flash');
      assert.equal(typeof translator.verifyModelCall, 'function');

      const styleCss = await fsp.readFile(path.join(projectRoot, 'src/renderer/style.css'), 'utf8');
      assert.match(styleCss, /--accent:\s*#515AAD;/i);
      assert.doesNotMatch(styleCss, /#5b4dff/i);
    });
  } finally {
    await fsp.rm(temp, { recursive: true, force: true });
  }

  if (process.exitCode) process.exit(process.exitCode);
  console.log('Runtime regression passed.');
})().catch((err) => {
  console.error(`FATAL ${err.stack || err.message}`);
  process.exitCode = 1;
});
