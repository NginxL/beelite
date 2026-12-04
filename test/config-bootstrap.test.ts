import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { cleanup, FakeSource, tmpDir } from './helpers';
import { createHarness } from './ipc-harness';

test('启动配置：bootstrap 不等待远端，后台 config 仍读取完整配置', async () => {
  const base = await tmpDir();
  try {
    const src = new FakeSource();
    let remoteCalls = 0;
    (src as unknown as { getConfig: () => Promise<unknown> }).getConfig = async () => {
      remoteCalls++;
      return { flavors: [], categories: [] };
    };
    const h = createHarness({ settingsFile: path.join(base, 'settings.json'), source: src });
    const cfg = await h.api.bootstrapConfig!();
    assert.equal(cfg.configPending, true);
    assert.equal(cfg.configError, null);
    assert.ok(cfg.flavors.length >= 7);
    assert.deepEqual(cfg.categories, []);
    assert.equal(remoteCalls, 0, 'bootstrap 不触发网络 / 数据源请求');

    const remote = await h.api.getConfig();
    assert.equal(remote.configPending, undefined);
    assert.equal(remoteCalls, 1);
  } finally {
    await cleanup(base);
  }
});
