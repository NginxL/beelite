import path from 'node:path';
import { UserError } from './errors';
import { isInvalidWindowsSegment } from './platform';

const RESERVED_TOP = new Set(['wtf', 'interface', 'addons', '.beelite']);

/** 大小写与 Unicode 规范化无关的比较键（macOS APFS 默认不区分大小写） */
export function foldKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

/** 单个路径段是否安全：非空、不是 . / ..、无分隔符、无控制字符、长度合理；Windows 同时保留设备名与非法字符规则。 */
export function isSafeSegment(seg: string, platform: NodeJS.Platform = process.platform): boolean {
  if (!seg || seg === '.' || seg === '..') return false;
  if (seg.includes('/') || seg.includes('\\')) return false;
  if (/[\u0000-\u001f\u007f]/.test(seg)) return false;
  if (platform === 'win32' && isInvalidWindowsSegment(seg)) return false;
  // NTFS 按 UTF-16 码元限制 255；APFS 等按 UTF-8 字节限制。中文插件名不能误用 255 字节规则。
  const length = platform === 'win32' ? seg.length : Buffer.byteLength(seg, 'utf8');
  if (length > 255) return false;
  return true;
}

/** 可作为 AddOns 一级插件目录的名称 */
export function isValidModuleName(name: string, platform: NodeJS.Platform = process.platform): boolean {
  return isSafeSegment(name, platform) && !name.startsWith('.') && !RESERVED_TOP.has(foldKey(name)) && !name.includes(':');
}

export function assertModuleName(name: string, platform: NodeJS.Platform = process.platform): string {
  if (!isValidModuleName(name, platform)) throw new UserError(`不安全的插件目录名：${JSON.stringify(name)}`);
  return name;
}

/** 将相对路径解析到 base 之下，并确认结果没有离开 base */
export function resolveInside(base: string, rel: string): string {
  const resolved = path.resolve(base, rel);
  const relCheck = path.relative(base, resolved);
  if (relCheck === '' || relCheck === '..' || relCheck.startsWith(`..${path.sep}`) || path.isAbsolute(relCheck)) {
    throw new UserError(`路径越界：${rel}`);
  }
  return resolved;
}
