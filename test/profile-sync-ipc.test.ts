// 迁移 IPC：预览不写策略、确认后占用插件并记录历史、更新冲突时整次拒绝、导出清理与覆盖。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HistoryEntry } from '../src/shared/types';
import { writeFileAtomic } from '../src/core/layout';
import type { ManagerOptions } from '../src/core/manager';
import { addonEntries, cleanup, FakeSource, makeGameRoot, makeManager, makeZip, tmpDir } from './helpers';
import { createHarness, recordOf, type Harness } from './ipc-harness';

const F = 9;
const zipOf = (folder: string, v: string) => makeZip(addonEntries(folder, v));

async function setup() {
  const base = await realpath(await tmpDir());
  const A = await makeGameRoot(path.join(base, 'A'));
  const src = new FakeSource();
  src.set('100', F, { name: 'M', fileId: '1', zip: zipOf('ModM', 'v1') });
  const manager = makeManager(src);
  await manager.install(A, F, '100');
  src.set('100', F, { name: 'M', fileId: '2', zip: zipOf('ModM', 'v2') });

  let releaseDownload: (() => void) | null = null;
  let downloadStarted: (() => void) | null = null;
  const started = new Promise<void>((resolve) => { downloadStarted = resolve; });
  const download: NonNullable<ManagerOptions['download']> = async (url, dest, opts) => {
    if (releaseDownload === null) {
      downloadStarted?.();
      await new Promise<void>((resolve) => { releaseDownload = resolve; });
    }
    return src.download(url, dest);
  };
  const h = createHarness({ settingsFile: path.join(base, 'settings.json'), source: src, download });
  await h.policy.reload();
  await h.settings.bind(F, A);
  return {
    base, A, h, src,
    release: () => releaseDownload?.(),
    started,
  };
}

function migration(): string {
  return JSON.stringify({
    schema: 1,
    exportedAt: 1764000000000,
    appVersion: '0.3.1',
    platform: 'darwin',
    bindings: [{ flavorId: F, root: '/Applications/World of Warcraft/_forever_' }],
    paused: [{ flavorId: F, modId: '100' }],
    addons: [{ flavorId: F, modId: '100', fileId: '1', name: 'M', version: 'v1', folders: ['ModM'] }],
  });
}

async function writeMigration(base: string, h: Harness): Promise<void> {
  const file = path.join(base, 'migration.json');
  await writeFile(file, migration());
  h.stub.pick = file;
}

async function history(h: Harness, A: string): Promise<HistoryEntry[]> {
  return (await h.api.historyList(F, A)).entries;
}

test('迁移：预览不写策略，确认后合并暂停、写操作记录且 token 不可重用', async () => {
  const { base, A, h } = await setup();
  try {
    await writeMigration(base, h);
    const preview = await h.api.profileSyncPreview();
    assert.ok(preview);
    assert.equal(preview!.pausedCandidates, 1);
    await assert.rejects(readFile(path.join(base, 'addon-policy.json'), 'utf8'), /ENOENT/, '预览不得创建策略文件');

    const applied = await h.api.profileSyncApply(preview!.token);
    assert.equal(applied.pausedAdded, 1);
    assert.equal(await h.policy.isPaused(F, A, '100'), true);
    const entries = await history(h, A);
    assert.equal(entries.filter((e) => e.kind === 'pause' && e.modId === '100' && e.status === 'succeeded').length, 1);
    await assert.rejects(h.api.profileSyncApply(preview!.token), /过期或已使用/);
  } finally {
    await cleanup(base);
  }
});

test('迁移：单项更新进行中时拒绝导入，策略和暂停历史保持不变', async () => {
  const { base, A, h, started, release } = await setup();
  try {
    const updating = h.api.update('100', F, false, await recordOf(A, '100'), A);
    await started;
    await writeMigration(base, h);
    const preview = await h.api.profileSyncPreview();
    await assert.rejects(h.api.profileSyncApply(preview!.token), /迁移设置未写入/);
    assert.equal(h.policy.current().isPaused(F, A, '100'), false);
    assert.equal((await history(h, A)).some((e) => e.kind === 'pause'), false);
    release();
    await updating;
  } finally {
    release();
    await cleanup(base);
  }
});

test('迁移：大批量暂停按目录写一条汇总，不淘汰旧操作记录', async () => {
  const { base, A, h } = await setup();
  try {
    await h.history.recordMany(Array.from({ length: 200 }, (_, i) => ({
      start: { flavorId: F, root: A, kind: 'pause' as const, modId: String(900000 + i), name: `Old${i}` },
      outcome: { status: 'succeeded' as const, message: 'old' },
    })));
    const data = JSON.parse(migration());
    data.paused = Array.from({ length: 600 }, (_, i) => ({ flavorId: F, modId: String(100000 + i) }));
    data.addons = [];
    const file = path.join(base, 'large-sync.json');
    await writeFile(file, JSON.stringify(data));
    h.stub.pick = file;
    const preview = await h.api.profileSyncPreview();
    const result = await h.api.profileSyncApply(preview!.token);
    assert.equal(result.pausedAdded, 600);
    assert.equal(h.history.status().dropped, 0);
    const entries = await history(h, A);
    assert.equal(entries.length, 201);
    assert.ok(entries.some((e) => e.name === '迁移暂停设置' && /600 个插件/.test(e.message)));
    assert.ok(entries.some((e) => e.name === 'Old199'));
  } finally {
    await cleanup(base);
  }
});

test('导出：异常展示字段被规范化，离线目录只警告；保存框确认覆盖后原子替换', async () => {
  const { base, A, h } = await setup();
  try {
    const manifestPath = path.join(A, 'Interface', '.beelite', 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    manifest.projects['100'].name = `Bad\t${'中'.repeat(200)}`;
    manifest.projects['100'].version = 'v\t1';
    await writeFileAtomic(manifestPath, JSON.stringify(manifest));
    await h.settings.bind(2, path.join(base, 'offline-retail'));

    const existing = path.join(base, 'existing.json');
    await writeFile(existing, 'old');
    h.stub.savePick = existing;
    const result = await h.api.profileSyncExport();
    assert.ok(result);
    assert.ok(result!.warnings.some((w) => w.includes('正式服')), JSON.stringify(result!.warnings));
    const raw = JSON.parse(await readFile(existing, 'utf8'));
    assert.equal(raw.addons.length, 1);
    assert.equal(raw.addons[0].folders.length, 0);
    assert.doesNotMatch(raw.addons[0].name, /\t/);
    assert.doesNotMatch(raw.addons[0].version, /\t/);
    assert.ok(Buffer.byteLength(raw.addons[0].name, 'utf8') <= 256);
    assert.match(h.stub.saveDialogs[0].defaultPath ?? '', /BeeLite-profile-\d{4}-\d{2}-\d{2}-\d{6}\.json/);
  } finally {
    await cleanup(base);
  }
});
