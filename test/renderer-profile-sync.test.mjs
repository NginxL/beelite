// 迁移界面：取消确认不应用；确认后才调用 apply，并按预览编号补装缺失插件。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clickModalButton, installFakeDom, openModals } from './fake-dom.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const H = require(path.join(here, '..', 'build-test', 'test', 'ipc-harness.js'));
const { addonEntries, cleanup, FakeSource, makeGameRoot, makeManager, makeZip, tmpDir } = require(path.join(here, '..', 'build-test', 'test', 'helpers.js'));

const F = 9;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dom = installFakeDom(null);
const web = path.join(here, '..', 'dist', 'web', 'renderer');
const S = await import(path.join(web, 'state.js'));
const PS = await import(path.join(web, 'profile-sync.js'));

test('迁移预览：取消不写策略；确认后应用并安装缺失插件', async () => {
  const base = await realpath(await tmpDir());
  const A = await makeGameRoot(path.join(base, 'A'));
  const src = new FakeSource();
  const zip = (folder) => makeZip(addonEntries(folder, 'v1'));
  src.set('100', F, { name: 'M', fileId: '1', zip: zip('ModM') });
  src.set('300', F, { name: 'RealName', fileId: '1', zip: zip('ModP') });
  const manager = makeManager(src);
  await manager.install(A, F, '100');
  const h = H.createHarness({ settingsFile: path.join(base, 'settings.json'), source: src });
  try {
    await h.settings.bind(F, A);
    globalThis.window.beelite = h.api;
    S.state.flavorId = F;
    await S.refreshLocal();
    dom.modalRoot().replaceChildren();

    const migration = {
      schema: 1, exportedAt: Date.now(), appVersion: '0.3.1', platform: 'darwin',
      bindings: [{ flavorId: F, root: '/Applications/World of Warcraft/_forever_' }],
      paused: [{ flavorId: F, modId: '100' }],
      addons: [
        { flavorId: F, modId: '100', fileId: '1', name: 'M', version: 'v1', folders: [] },
        { flavorId: F, modId: '300', fileId: '1', name: 'UntrustedName', version: 'v1', folders: [] },
      ],
    };
    const file = path.join(base, 'sync.json');
    await writeFile(file, JSON.stringify(migration));
    h.stub.pick = file;

    const cancelled = PS.importProfileConfig();
    while (openModals(dom).length === 0) await sleep(5);
    assert.match(openModals(dom)[0].textContent, /编号 300（包内名称：UntrustedName）/);
    clickModalButton(dom, '取消');
    await cancelled;
    assert.equal(H.ipcCalls.some((c) => c.channel === 'profileSync:apply'), false);
    assert.equal(await h.policy.isPaused(F, A, '100'), false);

    await sleep(200);
    const confirmed = PS.importProfileConfig();
    while (openModals(dom).length === 0) await sleep(5);
    clickModalButton(dom, '导入并安装 1 个插件');
    await confirmed;
    assert.ok(H.ipcCalls.some((c) => c.channel === 'profileSync:apply'));
    assert.ok(H.ipcCalls.some((c) => c.channel === 'addon:install' && c.args[0] === '300'));
    assert.equal(await h.policy.isPaused(F, A, '100'), true);
    assert.ok(S.state.local.managed.some((p) => p.modId === '300'));
  } finally {
    await cleanup(base);
  }
});
