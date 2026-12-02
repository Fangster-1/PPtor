'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pptor-model-gate-'));
  process.argv.push('--smoke');
  process.env.PPTOR_DATA_DIR = path.join(temp, 'data');
  const originalLoad = Module._load;
  let pipelineCalls = 0;

  Module._load = function (request, parent, isMain) {
    if (request === '../core/pipeline' && /job-manager\.js$/.test(parent?.filename || '')) {
      return {
        run: async () => {
          pipelineCalls += 1;
          return { ok: true, papers: [], results: [], files: [], succeeded: 1, failed: 0, segmentFailures: 0, parseWarningCount: 0 };
        }
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    const config = require('../src/main/config');
    config.initStore();
    config.saveConfig({
      translate: {
        apiKey: 'isolated-gate-placeholder',
        baseUrl: 'https://example.invalid/v1',
        model: 'model-a'
      }
    });
    const source = path.join(temp, 'source.pdf');
    fs.writeFileSync(source, 'isolated');

    let catalog = { status: 'invalid', model: 'retired-model', message: '当前模型名“retired-model”不在接口返回的模型列表中，请重新配置模型' };
    const manager = require('../src/main/ipc/job-manager').createJobManager({
      askViaPet: async () => 'skip',
      getCacheReady: () => Promise.resolve(),
      getModelCatalog: () => catalog
    });

    const blocked = await manager.start({ files: [source] });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'MODEL_NAME_INVALID');
    assert.match(blocked.message, /retired-model/);

    const reformat = await manager.start({ files: [source], reformat: true });
    assert.notEqual(reformat.code, 'MODEL_NAME_INVALID', 'local reformat must not be blocked');
    assert.equal(pipelineCalls, 1);

    catalog = { status: 'valid', model: 'model-a' };
    const allowed = await manager.start({ files: [source] });
    assert.notEqual(allowed.code, 'MODEL_NAME_INVALID');
    assert.equal(pipelineCalls, 2);

    config.saveConfig({ translate: { apiKey: '' } });
    catalog = { status: 'invalid', model: 'retired-model', message: '当前模型名已失效' };
    const noKey = await manager.start({ files: [source] });
    assert.equal(noKey.code, 'NO_API_KEY', 'missing API key keeps priority over model-name blocking');

    console.log('Model gate regression passed: invalid translation blocked, reformat/local work allowed, valid model restored, NO_API_KEY priority.');
  } finally {
    Module._load = originalLoad;
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
