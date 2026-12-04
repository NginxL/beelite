// 平台差异集中处理：路径键、目录包含关系、游戏默认安装位置与用户可见的文件管理器名称。
// 路径函数允许注入 path.win32，以便在 macOS/Linux 上测试 Windows 规则；生产调用使用宿主机 path。
import path from 'node:path';

export type PathImpl = typeof path;

/**
 * 用于比较绑定目录的稳定键：绝对化、斜杠、尾部分隔符与 Unicode NFC 规范化。
 * 只有 Windows 键默认忽略大小写；macOS/POSIX 保留大小写，调用方需要保守比较时可显式传入 ignoreCase。
 */
export function rootKey(root: string, p: PathImpl = path, ignoreCase = p === path.win32): string {
  const resolved = p.resolve(root).normalize('NFC');
  const parsed = p.parse(resolved);
  const trimmed = resolved.length > parsed.root.length && resolved.endsWith(p.sep)
    ? resolved.slice(0, -1)
    : resolved;
  return ignoreCase ? trimmed.toLowerCase() : trimmed;
}

export function sameRoot(a: string, b: string, p: PathImpl = path): boolean {
  return rootKey(a, p) === rootKey(b, p);
}

/** candidate 是否等于 base 或位于 base 之下；按路径段比较，避免 `/Foo2` 被误认为 `/Foo` 的子目录。 */
export function pathContains(base: string, candidate: string, p: PathImpl = path): boolean {
  const rel = p.relative(p.resolve(base), p.resolve(candidate));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel));
}

/** Windows 不允许的单段文件名（含保留设备名、结尾点/空格与 ADS 冒号形式）。 */
export function isInvalidWindowsSegment(seg: string): boolean {
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(seg)) return true;
  if (/[. ]$/.test(seg)) return true;
  const stem = seg.split('.', 1)[0];
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem);
}

export function fileManagerName(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return '资源管理器';
  if (platform === 'linux') return '文件管理器';
  return '访达';
}

/** 常见安装位置只作为选择目录对话框的起点，绝不自动绑定。 */
export function defaultWowRoots(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform === 'darwin') return ['/Applications/World of Warcraft'];
  if (platform === 'win32') {
    const bases = [env['ProgramFiles(x86)'], env.ProgramFiles, env.ProgramW6432]
      .filter((v): v is string => !!v && v.length > 0);
    return [...new Set(bases.map((base) => path.win32.join(base, 'World of Warcraft')))];
  }
  return [];
}

export function isDefaultWowDirectory(root: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  const p = platform === 'win32' ? path.win32 : path;
  return defaultWowRoots(platform, env).some((base) => pathContains(base, root, p));
}
