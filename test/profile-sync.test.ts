import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UserError } from '../src/core/errors';
import {
  isExportSourceRoot,
  missingProfileAddons,
  normalizeProfileText,
  parseProfileSync,
  PROFILE_SYNC_LIMITS,
  serializeProfileSync,
} from '../src/core/profile-sync';
import type { ProfileSyncInput, ProfileSyncSnapshot } from '../src/shared/profile-sync-types';

function sample(): ProfileSyncInput {
  return {
    exportedAt: 1764000000000,
    appVersion: '0.3.1',
    platform: 'darwin',
    bindings: [
      { flavorId: 9, root: '/Applications/World of Warcraft/_forever_' },
      { flavorId: 2, root: 'C:\\Program Files (x86)\\World of Warcraft\\_retail_' },
    ],
    paused: [{ flavorId: 9, modId: '20' }],
    addons: [
      {
        flavorId: 9,
        modId: '20',
        fileId: '123456',
        name: 'Questie',
        version: '12.6.3',
        folders: ['Questie'],
      },
    ],
  };
}

function roundTrip(input: ProfileSyncInput = sample()): ProfileSyncSnapshot {
  return parseProfileSync(serializeProfileSync(input));
}

function assertUserError(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof UserError);
    assert.match(err.message, pattern);
    return true;
  });
}

test('macOS 来源与 Windows 路径均可解析，schema 固定为 1', () => {
  const snapshot = roundTrip();
  assert.equal(snapshot.schema, 1);
  assert.equal(snapshot.platform, 'darwin');
  assert.equal(snapshot.bindings[0].root, '/Applications/World of Warcraft/_forever_');
  assert.equal(snapshot.bindings[1].root, 'C:\\Program Files (x86)\\World of Warcraft\\_retail_');
  assert.equal(snapshot.addons[0].fileId, '123456');
});

test('重复 paused/addons 按 flavorId+modId 去重，同键后者生效且保留首个位置', () => {
  const input = sample();
  input.paused.push({ flavorId: 9, modId: '20' }, { flavorId: 2, modId: '20' });
  input.addons.push(
    { ...input.addons[0], version: '12.6.4' },
    { ...input.addons[0], flavorId: 2, version: '2.0.0', folders: ['QuestieRetails'] },
  );
  const snapshot = roundTrip(input);
  assert.equal(snapshot.paused.length, 2);
  assert.deepEqual(snapshot.paused[0], { flavorId: 9, modId: '20' });
  assert.equal(snapshot.addons.length, 2);
  assert.equal(snapshot.addons[0].version, '12.6.4');
  assert.equal(snapshot.addons[0].modId, '20');
  assert.equal(snapshot.addons[1].flavorId, 2);
});

test('损坏 JSON、未来 schema 与非法路径均报中文 UserError', () => {
  assertUserError(() => parseProfileSync('{'), /JSON/);
  assertUserError(() => parseProfileSync(JSON.stringify({ ...sample(), schema: 2 })), /schema/);
  assertUserError(
    () => serializeProfileSync({ ...sample(), bindings: [{ flavorId: 9, root: '../_forever_' }] }),
    /绝对路径/,
  );
  assertUserError(
    () => serializeProfileSync({ ...sample(), bindings: [{ flavorId: 9, root: '/Games/../_forever_' }] }),
    /\.\./,
  );
});

test('非法编号、文件编号与插件目录名被拒绝', () => {
  assertUserError(() => serializeProfileSync({ ...sample(), paused: [{ flavorId: 0, modId: '20' }] }), /flavorId/);
  assertUserError(() => serializeProfileSync({ ...sample(), paused: [{ flavorId: 9, modId: 'abc' }] }), /modId/);
  assertUserError(
    () => serializeProfileSync({ ...sample(), addons: [{ ...sample().addons[0], fileId: 'bad' }] }),
    /fileId/,
  );
  for (const folder of ['../evil', 'A/B', 'CON', 'Trailing.', 'bad?name', '.hidden']) {
    assertUserError(
      () => serializeProfileSync({ ...sample(), addons: [{ ...sample().addons[0], folders: [folder] }] }),
      /folders/,
    );
  }
});

test('数组、文件夹、文本和 JSON 总大小限制生效', () => {
  const root = (i: number) => `/Games/${i}/_forever_`;
  assertUserError(
    () => serializeProfileSync({ ...sample(), bindings: Array.from({ length: 101 }, (_, i) => ({ flavorId: i + 1, root: root(i) })) }),
    /bindings.*100/,
  );
  assertUserError(
    () => serializeProfileSync({ ...sample(), paused: Array.from({ length: 2001 }, (_, i) => ({ flavorId: 9, modId: String(i + 1) })) }),
    /paused.*2000/,
  );
  assertUserError(
    () => serializeProfileSync({
      ...sample(),
      addons: Array.from({ length: 5001 }, (_, i) => ({ ...sample().addons[0], modId: String(i + 1) })),
    }),
    /addons.*5000/,
  );
  assertUserError(
    () => serializeProfileSync({
      ...sample(),
      addons: [{ ...sample().addons[0], folders: Array.from({ length: 65 }, (_, i) => `Folder${i}`) }],
    }),
    /folders.*64/,
  );
  assertUserError(
    () => serializeProfileSync({ ...sample(), addons: [{ ...sample().addons[0], name: '名'.repeat(100) }] }),
    /name.*256/,
  );
  const padded = `${JSON.stringify(sample())}${' '.repeat(PROFILE_SYNC_LIMITS.maxJsonBytes + 1)}`;
  assertUserError(() => parseProfileSync(padded), /4 MiB/);
});

test('缺失插件按 flavorId+modId 计算并保持快照顺序', () => {
  const input = sample();
  input.addons = [
    { ...input.addons[0], modId: '100', folders: ['A'] },
    { ...input.addons[0], modId: '200', folders: ['B'] },
    { ...input.addons[0], flavorId: 2, modId: '300', folders: ['C'] },
    { ...input.addons[0], flavorId: 2, modId: '400', folders: ['D'] },
  ];
  const snapshot = roundTrip(input);
  const installed = new Map<number, ReadonlySet<string>>([
    [9, new Set(['100'])],
    [2, new Set(['400'])],
  ]);
  assert.deepEqual(missingProfileAddons(snapshot, installed).map((a) => `${a.flavorId}:${a.modId}`), ['9:200', '2:300']);
});

test('返回数据只含约定字段，不携带 logo、时间、历史或 WTF 信息', () => {
  const snapshot = roundTrip();
  assert.deepEqual(Object.keys(snapshot).sort(), ['schema', 'exportedAt', 'appVersion', 'platform', 'bindings', 'paused', 'addons'].sort());
  for (const b of snapshot.bindings) assert.deepEqual(Object.keys(b).sort(), ['flavorId', 'root']);
  for (const p of snapshot.paused) assert.deepEqual(Object.keys(p).sort(), ['flavorId', 'modId']);
  for (const a of snapshot.addons) {
    assert.deepEqual(Object.keys(a).sort(), ['flavorId', 'modId', 'fileId', 'name', 'version', 'folders'].sort());
    assert.equal('logo' in a, false);
    assert.equal('installedAt' in a, false);
  }
  assert.equal('history' in snapshot, false);
  assert.equal('wtf' in snapshot, false);
  assert.equal('restore' in snapshot, false);
});

test('未知嵌套字段和 __proto__ 注入被拒绝，且不污染原型', () => {
  const withLogo = sample();
  const addon = { ...withLogo.addons[0], logo: 'https://example.invalid/logo.png' };
  assertUserError(() => serializeProfileSync({ ...withLogo, addons: [addon] }), /addons 条目/);

  const raw = `${JSON.stringify(sample()).slice(0, -1)},"__proto__":{"polluted":"yes"}}`;
  assertUserError(() => parseProfileSync(raw), /顶层/);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('导出规范化：清理控制字符与孤立代理项，并按 UTF-8 字节截断', () => {
  const text = normalizeProfileText(` Questie\t\u0000${'中'.repeat(200)}\uD800`, PROFILE_SYNC_LIMITS.maxNameBytes, 'fallback');
  assert.equal(/[\u0000-\u001f\u007f]/.test(text), false);
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text), false);
  assert.ok(Buffer.byteLength(text, 'utf8') <= PROFILE_SYNC_LIMITS.maxNameBytes);
  assert.ok(text.endsWith('…'));
  assert.equal(normalizeProfileText(undefined, 64, '99'), '99');
  assert.equal(isExportSourceRoot('/Applications/World of Warcraft/_retail_'), true);
  assert.equal(isExportSourceRoot('relative/path'), false);
});
