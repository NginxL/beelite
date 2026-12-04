import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installFakeDom } from './fake-dom.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
installFakeDom(null);
const S = await import(path.join(here, '..', 'dist', 'web', 'renderer', 'state.js'));

const F = 9;
const root = '/Games/WoW/_forever_';
const target = { flavorId: F, root };

function local(ids) {
  const managed = ids.map((id) => ({ modId: `M${id}`, name: `M${id}`, folders: [], fileId: '1', installedAt: 0 }));
  let findCalls = 0;
  const originalFind = managed.find;
  managed.find = function (...args) { findCalls++; return originalFind.apply(this, args); };
  return {
    value: { flavorId: F, profile: { flavorId: F, root, addonsPath: path.join(root, 'Interface', 'AddOns') }, dir: null, managed, unmanaged: [], recovery: [], cleanup: null, error: null },
    findCalls: () => findCalls,
  };
}

test('渲染索引：大量项目与暂停项 O(1) 查询，快照替换后正确失效', () => {
  const first = local(Array.from({ length: 500 }, (_, i) => i));
  S.state.local = first.value;
  for (let i = 0; i < 500; i++) assert.equal(S.findManaged(`M${i}`)?.modId, `M${i}`);
  assert.equal(first.findCalls(), 0, '不应逐行线性 find 整个 managed 数组');

  const pausedAll = Array.from({ length: 2000 }, (_, i) => {
    const modId = `M${i % 500}`;
    return { flavorId: F, root: i < 1000 && i % 2 === 0 ? root : '/other', modId };
  });
  let someCalls = 0;
  const originalSome = pausedAll.some;
  pausedAll.some = function (...args) { someCalls++; return originalSome.apply(this, args); };
  S.state.watch = { instance: 'w', rev: 1, entries: [], pausedAll, policyError: null };
  for (let i = 0; i < 500; i++) assert.equal(S.isPaused(`M${i}`), i % 2 === 0);
  assert.equal(someCalls, 0, '暂停判断不应每行扫描 pausedAll');

  S.state.activity = {
    instance: 'a', rev: 1,
    tasks: [{ taskId: 't1', modId: 'M7', flavorId: F, root, phase: 'downloading', received: 1, total: 10 }],
    reservations: [{ flavorId: F, root, modId: 'M8', kind: 'policy' }],
    batches: [{ batchId: 'b1', flavorId: F, root, stage: 'running' }],
  };
  assert.equal(S.isReserved(target, 'M8'), true);
  assert.equal(S.updatingAll(target), true);
  assert.equal(S.rowTask('M7')?.taskId, 't1');

  const next = local([999]);
  S.state.local = next.value;
  assert.equal(S.findManaged('M999')?.modId, 'M999');
  S.state.watch = { ...S.state.watch, rev: 2, pausedAll: [] };
  assert.equal(S.isPaused('M1'), false);
  S.state.activity = { ...S.state.activity, rev: 2, tasks: [], reservations: [], batches: [] };
  assert.equal(S.isReserved(target, 'M8'), false);
  assert.equal(S.updatingAll(target), false);
});
