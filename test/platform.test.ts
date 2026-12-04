import { test } from 'node:test';
import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { defaultWowRoots, isInvalidWindowsSegment, pathContains, rootKey, sameRoot } from '../src/core/platform';
import { isSafeSegment, resolveInside } from '../src/core/paths';
import { openNoFollow, readFileNoFollow, writeFileAtomic } from '../src/core/layout';
import { createTargetLock, releaseTargetLock, strictIo, writeDurable } from '../src/core/wtf-restore-io';
import { RestoreRegistry } from '../src/core/wtf-restore-registry';
import { DiagnosticsService } from '../src/core/diagnostics';

test('Windows 路径键：盘符大小写、斜杠、尾部分隔符与 UNC 规范化', () => {
  const p = path.win32;
  assert.equal(rootKey('C:\\Games\\World of Warcraft\\_retail_\\', p), rootKey('c:/games/world of warcraft/_retail_', p));
  assert.equal(rootKey('\\\\SERVER\\Share\\WoW\\_classic_\\', p), rootKey('//server/share/wow/_classic_', p));
  assert.notEqual(rootKey('C:\\WoW\\_retail_', p), rootKey('D:\\WoW\\_retail_', p));
  assert.equal(sameRoot('C:\\WoW\\_retail_\\', 'c:/wow/_retail_', p), true);
});

test('目录包含按路径段判断，跨盘符与同级前缀不误判', () => {
  const p = path.win32;
  assert.equal(pathContains('C:\\Games\\WoW', 'C:\\Games\\WoW\\_retail_\\Interface', p), true);
  assert.equal(pathContains('C:\\Games\\WoW', 'C:\\Games\\WoW2\\_retail_', p), false);
  assert.equal(pathContains('C:\\Games\\WoW', 'D:\\Games\\WoW', p), false);
  assert.equal(pathContains('\\\\server\\share\\WoW', '\\\\server\\share\\WoW\\_retail_', p), true);
});

test('Windows 文件名校验：非法字符、设备名、结尾点/空格与 ADS', () => {
  for (const name of ['AUX', 'CON', 'PRN.txt', 'COM1', 'LPT9', 'bad?name', 'bad|name', 'trailing.', 'trailing ', 'zone:ads']) {
    assert.equal(isInvalidWindowsSegment(name), true, name);
    assert.equal(isSafeSegment(name, 'win32'), false, name);
  }
  for (const name of ['Questie', 'Details!', 'WeakAuras', 'My Addon', 'Addon_1.2', 'CONFIGURE', '中文插件'.repeat(50)]) {
    assert.equal(isInvalidWindowsSegment(name), false, name);
    assert.equal(isSafeSegment(name, 'win32'), true, name);
  }
  assert.equal(isSafeSegment('中'.repeat(86), 'win32'), true, 'Windows 按 UTF-16 长度而非 UTF-8 字节数');
  assert.equal(isSafeSegment('a'.repeat(256), 'win32'), false);
});

test('resolveInside 只拒绝真正的父目录逃逸，允许以两个点开头的普通目录名', () => {
  const base = path.resolve('game', 'Interface');
  assert.equal(resolveInside(base, 'AddOns/..foo/Addon.toc'), path.join(base, 'AddOns', '..foo', 'Addon.toc'));
  assert.throws(() => resolveInside(base, '../outside'), /路径越界/);
  assert.throws(() => resolveInside(base, '..'), /路径越界/);
});

test('Windows 默认游戏目录使用 ProgramFiles 环境变量并去重', () => {
  const roots = defaultWowRoots('win32', { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files', ProgramW6432: 'C:\\Program Files' });
  assert.deepEqual(roots, ['C:\\Program Files (x86)\\World of Warcraft', 'C:\\Program Files\\World of Warcraft']);
  assert.deepEqual(defaultWowRoots('darwin', {}), ['/Applications/World of Warcraft']);
});

test('POSIX rootKey 保留大小写；显式 ignoreCase 仍可用于保守的包含保护', () => {
  const p = path.posix;
  assert.notEqual(rootKey('/Games/WoW/_retail_', p), rootKey('/games/wow/_retail_', p));
  assert.equal(rootKey('/Games/WoW/_retail_', p, true), rootKey('/games/wow/_retail_', p, true));
  assert.equal(rootKey('/Games/Café', p), '/Games/Café'.normalize('NFC'));
});

async function tempDir(): Promise<string> {
  return realpath(await mkdtemp(path.join(os.tmpdir(), 'beelite-platform-')));
}

test('openNoFollow 在 Windows 分支读取普通文件并拒绝链接；writeFileAtomic 接受 mode', async (t) => {
  const base = await tempDir();
  t.after(() => rm(base, { recursive: true, force: true }));
  const file = path.join(base, 'meta.json');
  await writeFile(file, '{"ok":true}');

  const fh = await openNoFollow(file, constants.O_RDONLY, undefined, 'win32');
  try {
    assert.equal(await fh.readFile('utf8'), '{"ok":true}');
  } finally {
    await fh.close();
  }

  if (process.platform !== 'win32') {
    const link = path.join(base, 'meta-link.json');
    await symlink(file, link);
    await assert.rejects(openNoFollow(link, constants.O_RDONLY, undefined, 'win32'), (err: NodeJS.ErrnoException) => err.code === 'ELOOP');
    await assert.rejects(openNoFollow(link, constants.O_RDONLY, undefined, 'darwin'), (err: NodeJS.ErrnoException) => err.code === 'ELOOP');
    await assert.rejects(readFileNoFollow(link), /符号链接/);
  }

  const atomic = path.join(base, 'atomic.json');
  await writeFileAtomic(atomic, '{}', undefined, 0o600);
  assert.equal(await lstat(atomic).then((st) => st.isFile()), true);
  if (process.platform !== 'win32') assert.equal((await stat(atomic)).mode & 0o777, 0o600);
});

/** 把 POSIX 目录同步替换为永久 EPERM；Windows 注入路径应完全跳过它。 */
async function withPosixDirFailure<T>(fn: () => Promise<T>): Promise<T> {
  const original = strictIo.syncDir;
  strictIo.syncDir = async () => {
    throw Object.assign(new Error('directory fsync EPERM'), { code: 'EPERM' });
  };
  try {
    return await fn();
  } finally {
    strictIo.syncDir = original;
  }
}

test('win32 跳过目录 fsync：锁与持久写入不被 EPERM 阻断，释放按 released 完成', async (t) => {
  const base = await tempDir();
  t.after(() => rm(base, { recursive: true, force: true }));
  await withPosixDirFailure(async () => {
    const lockPath = path.join(base, 'RESTORE.lock');
    const lock = await createTargetLock(lockPath, 'a'.repeat(16), 'b'.repeat(32), 'win32');
    const released = await releaseTargetLock(lock, 'win32');
    assert.deepEqual(released, { status: 'released', note: null });

    const file = path.join(base, 'registry.json');
    await writeDurable(file, Buffer.from('{"ok":true}'), '测试登记', { platform: 'win32' });
    assert.equal(await lstat(file).then((st) => st.isFile()), true);
  });
});

test('win32 下 RestoreRegistry 可保存登记；标记释放不产生警告', async (t) => {
  const base = await tempDir();
  t.after(() => rm(base, { recursive: true, force: true }));
  await withPosixDirFailure(async () => {
    const registry = new RestoreRegistry(
      path.join(base, 'wtf-restore-registry.json'),
      () => 'alive',
      {},
      { ms: 1, tries: 1 },
      'win32',
    );
    const result = await registry.mutate((draft) => {
      draft.dirty = true;
      return 'saved';
    });
    assert.equal(result.value, 'saved');
    assert.equal(result.saved, true);
    assert.equal(result.warning, null);
    const loaded = await registry.load();
    assert.deepEqual(loaded.entries, []);
    assert.deepEqual(loaded.receipts, []);
  });
});

test('win32 诊断保存跳过 parent fsync 与对应失败钩子，文件仍完整写入', async (t) => {
  const base = await tempDir();
  t.after(() => rm(base, { recursive: true, force: true }));
  const userData = path.join(base, 'userData');
  const out = path.join(base, 'out');
  await mkdir(userData);
  await mkdir(out);
  const svc = new DiagnosticsService({
    appVersion: '0.3.1',
    platform: 'win32',
    settingsFile: path.join(userData, 'settings.json'),
    historyFile: path.join(userData, 'operation-history.json'),
    historyInstance: 'platform-test',
    protectedExtras: async () => [],
    health: async () => {
      throw new Error('flavorId=null 时不应执行健康检查');
    },
    hooks: {
      step: async (name) => {
        if (name === 'save-parent-sync') throw new Error('Windows 不应执行目录同步步骤');
      },
    },
  });
  const preview = await svc.preview({ flavorId: null, mode: 'replace', owner: 'owner' });
  assert.equal(preview.status, 'ready');
  if (preview.status !== 'ready') return;
  const target = path.join(out, 'diagnostics.json');
  const saved = await svc.save(preview.token, 'owner', async () => target);
  assert.equal(saved.status, 'saved');
  assert.equal(await lstat(target).then((st) => st.size), preview.bytes);
});
