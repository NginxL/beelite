// 配置迁移包：严格 JSON 形状、大小与字段校验、稳定去重，以及本机缺失插件计算。
// 本模块不读写文件、不访问网络，也不把来源 root 当作目标路径使用。
import { FILE_ID_RE } from './file-id';
import { isValidModuleName } from './paths';
import { UserError } from './errors';
import type {
  ProfileSyncAddon,
  ProfileSyncBinding,
  ProfileSyncInput,
  ProfileSyncPaused,
  ProfileSyncSnapshot,
} from '../shared/profile-sync-types';

export const PROFILE_SYNC_LIMITS = Object.freeze({
  maxJsonBytes: 4 * 1024 * 1024,
  maxBindings: 100,
  maxPaused: 2000,
  maxAddons: 5000,
  maxFoldersPerAddon: 64,
  maxRootBytes: 4096,
  maxAppVersionBytes: 64,
  maxPlatformBytes: 32,
  maxNameBytes: 256,
  maxVersionBytes: 256,
});

const TOP_LEVEL_KEYS = ['schema', 'exportedAt', 'appVersion', 'platform', 'bindings', 'paused', 'addons'] as const;
const INPUT_KEYS = ['exportedAt', 'appVersion', 'platform', 'bindings', 'paused', 'addons'] as const;
const BINDING_KEYS = ['flavorId', 'root'] as const;
const PAUSED_KEYS = ['flavorId', 'modId'] as const;
const ADDON_KEYS = ['flavorId', 'modId', 'fileId', 'name', 'version', 'folders'] as const;
const MOD_ID_RE = /^\d{1,12}$/;

function bad(message: string): never {
  throw new UserError(`配置迁移包无效：${message}`, 'profile-sync-invalid');
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function exactObject(v: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (!isPlainObject(v)) bad(`${label}必须是普通对象`);
  const actual = Reflect.ownKeys(v);
  if (actual.length !== keys.length || actual.some((k) => typeof k !== 'string' || !keys.includes(k))) {
    bad(`${label}含缺失或额外字段`);
  }
  return v;
}

function exactArray(v: unknown, max: number, label: string): unknown[] {
  if (!Array.isArray(v)) bad(`${label}必须是数组`);
  if (v.length > max) bad(`${label}超过 ${max} 项上限`);
  // JSON 数组没有额外自有属性；这里同时拒绝调用方构造的稀疏数组与自定义属性。
  const ownKeys = Reflect.ownKeys(v);
  if (ownKeys.length !== v.length + 1) bad(`${label}不是紧凑数组`);
  for (let i = 0; i < v.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(v, String(i))) bad(`${label}存在空洞`);
  }
  return v;
}

function hasValidUnicode(s: string): boolean {
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
}

function text(v: unknown, maxBytes: number, label: string, nonEmpty: boolean): string {
  if (typeof v !== 'string') bad(`${label}必须是字符串`);
  if (nonEmpty && v.length === 0) bad(`${label}不能为空`);
  if (Buffer.byteLength(v, 'utf8') > maxBytes) bad(`${label}超过 ${maxBytes} 字节上限`);
  if (!hasValidUnicode(v)) bad(`${label}含无效的 Unicode 字符`);
  if (/[\u0000-\u001f\u007f]/.test(v)) bad(`${label}含控制字符`);
  return v;
}

function flavorId(v: unknown): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) bad('flavorId 必须是正整数');
  return v;
}

function modId(v: unknown): string {
  if (typeof v !== 'string' || !MOD_ID_RE.test(v)) bad('modId 必须是 1–12 位数字');
  return v;
}

/** 导出旧版本或异常 manifest 时清理自由文本；严格校验只用于不可信的导入文件。 */
export function normalizeProfileText(value: unknown, maxBytes: number, fallback = ''): string {
  let text = typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;
  text = text
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const mark = '…';
  const budget = Math.max(0, maxBytes - Buffer.byteLength(mark, 'utf8'));
  let out = '';
  let used = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (used + size > budget) break;
    out += ch;
    used += size;
  }
  return out + mark;
}

/** 来源路径只用于展示；无法通过严格格式校验的旧记录在导出时跳过并警告。 */
export function isExportSourceRoot(value: unknown): value is string {
  try {
    sourceRoot(value);
    return true;
  } catch {
    return false;
  }
}

function sourceRoot(v: unknown): string {
  const root = text(v, PROFILE_SYNC_LIMITS.maxRootBytes, 'bindings.root', true);
  const posix = root.startsWith('/');
  const drive = /^[A-Za-z]:[\\/]/.test(root);
  const unc = /^(?:\\\\[^\\/]+[\\/][^\\/]+|\/\/[^/]+\/[^/]+)/.test(root);
  if (!posix && !drive && !unc) bad('bindings.root 必须是 macOS 或 Windows 的绝对路径');
  if (root.split(/[\\/]+/).some((seg) => seg === '.' || seg === '..')) {
    bad('bindings.root 不能包含 . 或 .. 路径段');
  }
  return root;
}

function parseBinding(v: unknown): ProfileSyncBinding {
  const o = exactObject(v, BINDING_KEYS, 'bindings 条目');
  return { flavorId: flavorId(o.flavorId), root: sourceRoot(o.root) };
}

function parsePaused(v: unknown): ProfileSyncPaused {
  const o = exactObject(v, PAUSED_KEYS, 'paused 条目');
  return { flavorId: flavorId(o.flavorId), modId: modId(o.modId) };
}

function parseAddon(v: unknown): ProfileSyncAddon {
  const o = exactObject(v, ADDON_KEYS, 'addons 条目');
  const fileIdValue = o.fileId;
  if (typeof fileIdValue !== 'string' || !FILE_ID_RE.test(fileIdValue)) {
    bad('addons.fileId 必须是 1–15 位数字');
  }
  const folders = exactArray(o.folders, PROFILE_SYNC_LIMITS.maxFoldersPerAddon, 'addons.folders');
  const parsedFolders = folders.map((folder, i) => {
    if (typeof folder !== 'string' || !isValidModuleName(folder, 'win32')) {
      bad(`addons.folders[${i}] 不是可移植的插件目录名`);
    }
    return folder;
  });
  return {
    flavorId: flavorId(o.flavorId),
    modId: modId(o.modId),
    fileId: fileIdValue,
    name: text(o.name, PROFILE_SYNC_LIMITS.maxNameBytes, 'addons.name', false),
    version: text(o.version, PROFILE_SYNC_LIMITS.maxVersionBytes, 'addons.version', false),
    folders: parsedFolders,
  };
}

/** 同键条目保留首次出现的位置，值以最后一条为准。 */
function dedupeByKey<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const byKey = new Map<string, T>();
  for (const item of items) byKey.set(keyOf(item), item);
  return [...byKey.values()];
}

function identity(flavor: number, mod: string): string {
  return `${flavor}\n${mod}`;
}

function normalize(input: unknown, allowMissingSchema: boolean): ProfileSyncSnapshot {
  const allowed = allowMissingSchema && isPlainObject(input) && !Object.prototype.hasOwnProperty.call(input, 'schema')
    ? INPUT_KEYS
    : TOP_LEVEL_KEYS;
  const o = exactObject(input, allowed, '顶层');
  if (Object.prototype.hasOwnProperty.call(o, 'schema') && o.schema !== 1) {
    bad('schema 仅支持 1，较新版本的数据需先升级应用');
  }
  const schema: 1 = 1;
  const exportedAt = o.exportedAt;
  if (typeof exportedAt !== 'number' || !Number.isSafeInteger(exportedAt) || exportedAt < 0) {
    bad('exportedAt 必须是非负安全整数（Unix 毫秒）');
  }
  const appVersion = text(o.appVersion, PROFILE_SYNC_LIMITS.maxAppVersionBytes, 'appVersion', true);
  const platform = text(o.platform, PROFILE_SYNC_LIMITS.maxPlatformBytes, 'platform', true);

  const bindingValues = exactArray(o.bindings, PROFILE_SYNC_LIMITS.maxBindings, 'bindings');
  const pausedValues = exactArray(o.paused, PROFILE_SYNC_LIMITS.maxPaused, 'paused');
  const addonValues = exactArray(o.addons, PROFILE_SYNC_LIMITS.maxAddons, 'addons');
  const bindings = bindingValues.map(parseBinding);
  const paused = dedupeByKey(pausedValues.map(parsePaused), (p) => identity(p.flavorId, p.modId));
  const addons = dedupeByKey(addonValues.map(parseAddon), (a) => identity(a.flavorId, a.modId));

  return { schema, exportedAt, appVersion, platform, bindings, paused, addons };
}

/** 校验并规范化调用方数据，输出带 schema=1 的紧凑 JSON。 */
export function serializeProfileSync(input: ProfileSyncInput | unknown): string {
  const snapshot = normalize(input, true);
  let json: string;
  try {
    json = JSON.stringify(snapshot, null, 1);
  } catch (err) {
    throw new UserError(`生成配置迁移包失败：${err instanceof Error ? err.message : String(err)}`, 'profile-sync-invalid');
  }
  if (Buffer.byteLength(json, 'utf8') > PROFILE_SYNC_LIMITS.maxJsonBytes) {
    bad('JSON 文本超过 4 MiB 上限');
  }
  return json;
}

/** 严格解析迁移包；未知字段、错误类型、非法路径与超限数据均抛出中文 UserError。 */
export function parseProfileSync(textValue: string): ProfileSyncSnapshot {
  if (typeof textValue !== 'string') bad('JSON 文本必须是字符串');
  if (Buffer.byteLength(textValue, 'utf8') > PROFILE_SYNC_LIMITS.maxJsonBytes) bad('JSON 文本超过 4 MiB 上限');
  let raw: unknown;
  try {
    raw = JSON.parse(textValue);
  } catch {
    bad('不是有效的 JSON');
  }
  return normalize(raw, false);
}

/** 返回本机尚未托管的插件；只按 flavorId + modId 判断，保持快照中的顺序并避免重复输出。 */
export function missingProfileAddons(
  snapshot: ProfileSyncSnapshot,
  installed: ReadonlyMap<number, ReadonlySet<string>>,
): ProfileSyncAddon[] {
  const missing: ProfileSyncAddon[] = [];
  const seen = new Set<string>();
  for (const addon of snapshot.addons) {
    const key = identity(addon.flavorId, addon.modId);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!installed.get(addon.flavorId)?.has(addon.modId)) missing.push(addon);
  }
  return missing;
}
