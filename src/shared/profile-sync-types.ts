// 跨设备“配置与插件清单”迁移包的纯数据结构。
// 绑定 root 只用于展示来源；暂停项和插件项在导入时按 flavorId + modId 与本机绑定关联。

export interface ProfileSyncBinding {
  flavorId: number;
  /** 来源设备上的绝对路径，不参与目标设备的路径解析。 */
  root: string;
}

export interface ProfileSyncPaused {
  flavorId: number;
  modId: string;
}

export interface ProfileSyncAddon {
  flavorId: number;
  modId: string;
  fileId: string;
  name: string;
  version: string;
  folders: string[];
}

export interface ProfileSyncSnapshot {
  schema: 1;
  /** Unix epoch 毫秒。 */
  exportedAt: number;
  appVersion: string;
  /** 导出设备的 Node.js 平台名，例如 darwin / win32。 */
  platform: string;
  bindings: ProfileSyncBinding[];
  paused: ProfileSyncPaused[];
  addons: ProfileSyncAddon[];
}

/** 序列化时 schema 可省略，由导出函数固定写为 1。 */
export type ProfileSyncInput = Omit<ProfileSyncSnapshot, 'schema'> & {
  schema?: 1;
};

export interface ProfileSyncExportResult {
  file: string;
  bindings: number;
  paused: number;
  addons: number;
  /** 某个目录离线、清单或策略读取失败时，其余数据仍可导出。 */
  warnings: string[];
}

export interface ProfileSyncMissingAddon extends ProfileSyncAddon {
  /** 本机当前绑定的目标根目录；仅作为 IPC 期望值，不作为界面传入的任意写入路径。 */
  root: string;
}

export interface ProfileSyncPreviewResult extends Omit<ProfileSyncImportResult, 'pausedAdded'> {
  token: string;
  /** 快照中可映射到本机绑定目录的暂停记录数（含本机已存在项）。 */
  pausedCandidates: number;
}

export interface ProfileSyncImportResult {
  /** 快照与本机当前绑定成功关联的游戏版本。 */
  mappedFlavorIds: number[];
  /** 快照中存在、但本机尚未绑定的游戏版本；这些项未导入。 */
  skippedFlavorIds: number[];
  pausedAdded: number;
  /** 已绑定目录中尚未托管的插件，按快照顺序排列。 */
  missing: ProfileSyncMissingAddon[];
  /** 已存在的托管插件数量。 */
  installedCount: number;
  /** 某些目录的清单无法读取；这些版本未参与差异计算。 */
  errors: string[];
}
