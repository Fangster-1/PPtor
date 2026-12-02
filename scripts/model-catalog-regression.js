'use strict';

const assert = require('node:assert/strict');
const translator = require('../src/main/core/translator');
const modelCatalog = require('../src/main/core/model-catalog');

const originalListModels = translator.listModels;
const originalFetch = global.fetch;

function installListModels(handler) {
  translator.listModels = handler;
}

function api(overrides = {}) {
  return {
    baseUrl: 'https://api.example.invalid/v1',
    apiKey: 'isolated-placeholder',
    model: 'model-a',
    ...overrides
  };
}

async function main() {
  try {
    modelCatalog.reset();
    const missing = await modelCatalog.check({});
    assert.equal(missing.status, 'unknown');
    assert.match(missing.message, /未配置/);
    assert.equal(modelCatalog.isBlocked(), false);

    modelCatalog.reset();
    installListModels(async () => ['model-a', 'model-b']);
    const valid = await modelCatalog.check(api());
    assert.equal(valid.status, 'valid');
    assert.equal(valid.model, 'model-a');
    assert.equal(modelCatalog.isBlocked(), false);
    assert.equal(modelCatalog.blockResult(), null);

    modelCatalog.reset();
    installListModels(async () => ['other-model']);
    const invalid = await modelCatalog.check(api({ model: 'retired-model' }));
    assert.equal(invalid.status, 'invalid');
    assert.match(invalid.message, /retired-model/);
    assert.equal(modelCatalog.isBlocked(), true);
    assert.deepEqual(modelCatalog.blockResult(), {
      code: 'MODEL_NAME_INVALID',
      message: invalid.message
    });

    modelCatalog.reset();
    installListModels(async () => ['deepseek-chat']);
    const alias = await modelCatalog.check(api({
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-flash'
    }));
    assert.equal(alias.status, 'valid');
    assert.equal(alias.resolvedModel, 'deepseek-chat');

    modelCatalog.reset();
    installListModels(async () => []);
    const empty = await modelCatalog.check(api());
    assert.equal(empty.status, 'unknown');
    assert.match(empty.message, /空模型列表/);

    modelCatalog.reset();
    installListModels(async () => { throw new Error('HTTP 503：service unavailable'); });
    const failed = await modelCatalog.check(api());
    assert.equal(failed.status, 'unknown');
    assert.match(failed.message, /HTTP 503/);
    assert.equal(modelCatalog.isBlocked(), false);

    modelCatalog.reset();
    installListModels(async () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    });
    const timeout = await modelCatalog.check(api(), { timeoutMs: 5000 });
    assert.equal(timeout.status, 'unknown');
    assert.match(timeout.message, /超时/);

    modelCatalog.reset();
    let releaseOld;
    installListModels(request => request.model === 'old-model'
      ? new Promise(resolve => { releaseOld = () => resolve(['old-model']); })
      : Promise.resolve(['new-model']));
    const oldCheck = modelCatalog.check(api({ model: 'old-model' }));
    const newCheck = modelCatalog.check(api({ model: 'new-model' }));
    await newCheck;
    assert.equal(modelCatalog.current().status, 'valid');
    assert.equal(modelCatalog.current().model, 'new-model');
    releaseOld();
    await oldCheck;
    assert.equal(modelCatalog.current().model, 'new-model', 'a late result must not overwrite the newer model');

    installListModels(originalListModels);

    global.fetch = (_url, options) => new Promise((resolve, reject) => {
      const error = () => {
        const value = new Error('aborted');
        value.name = 'AbortError';
        reject(value);
      };
      if (options?.signal?.aborted) error();
      else options?.signal?.addEventListener('abort', error, { once: true });
    });
    await assert.rejects(
      translator.listModels(api(), { timeoutMs: 1000 }),
      error => error?.name === 'AbortError'
    );

    console.log('Model catalog regression passed: valid/invalid/alias/unknown, stale result, 1s timeout.');
  } finally {
    translator.listModels = originalListModels;
    global.fetch = originalFetch;
    modelCatalog.reset();
  }
}

main().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
