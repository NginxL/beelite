// 最小 Windows 解包产物校验：BeeLite.exe 为 x64 PE，app.asar 含主进程、preload 与迁移模块，
// 且未混入 macOS Sparkle 原生桥。只读取产物，不启动 Windows 程序。
import { createRequire } from 'node:module';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXE = path.join(ROOT, 'release', 'win-unpacked', 'BeeLite.exe');
const ASAR = path.join(ROOT, 'release', 'win-unpacked', 'resources', 'app.asar');
const require = createRequire(import.meta.url);

async function assertX64Pe(file) {
  const fh = await open(file, 'r');
  try {
    const dos = Buffer.alloc(64);
    const { bytesRead: dosRead } = await fh.read(dos, 0, dos.length, 0);
    if (dosRead !== 64 || dos.toString('ascii', 0, 2) !== 'MZ') throw new Error('BeeLite.exe 缺少 MZ DOS 头');
    const peOffset = dos.readUInt32LE(0x3c);
    if (!Number.isSafeInteger(peOffset) || peOffset < 64 || peOffset > 16 * 1024 * 1024) {
      throw new Error(`PE 头偏移异常：${peOffset}`);
    }
    const header = Buffer.alloc(24);
    const { bytesRead: peRead } = await fh.read(header, 0, header.length, peOffset);
    if (peRead !== header.length || header.toString('ascii', 0, 4) !== 'PE\0\0') {
      throw new Error('BeeLite.exe 缺少 PE 签名');
    }
    const machine = header.readUInt16LE(4);
    if (machine !== 0x8664) {
      const name = machine === 0xaa64 ? 'ARM64' : machine === 0x014c ? 'x86' : `0x${machine.toString(16)}`;
      throw new Error(`BeeLite.exe 应为 x64 PE，实际 ${name}`);
    }
  } finally {
    await fh.close();
  }
}

function normalizeAsarPath(p) {
  return p.replaceAll('\\', '/').replace(/^\/+/, '');
}

async function main() {
  for (const file of [EXE, ASAR]) {
    const st = await stat(file).catch(() => null);
    if (!st?.isFile()) throw new Error(`缺少产物：${path.relative(ROOT, file)}；请先运行 Windows dir 打包`);
  }
  await assertX64Pe(EXE);

  const asar = require('@electron/asar');
  const files = asar.listPackage(ASAR).map(normalizeAsarPath);
  const required = [
    'dist/app/main/main.js',
    'dist/app/preload/preload.js',
    'dist/app/core/profile-sync.js',
  ];
  for (const expected of required) {
    if (!files.includes(expected)) throw new Error(`app.asar 缺少 ${expected}`);
  }
  const sparkleNode = files.filter((name) => /(?:^|\/)beelite_sparkle\.node$/i.test(name));
  if (sparkleNode.length > 0) throw new Error(`app.asar 混入 Sparkle 原生模块：${sparkleNode.join(', ')}`);

  console.log(`[verify-win] 通过：x64 PE，app.asar 含 main/preload/profile-sync，无 beelite_sparkle.node（${files.length} 个条目）`);
}

main().catch((err) => {
  console.error(`[verify-win] ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
