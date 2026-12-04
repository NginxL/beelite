// 跨设备迁移界面：配置包导出 / 导入预览、确认后应用，以及按清单补齐缺失插件。
import type { ProfileSyncMissingAddon } from '../shared/types';
import { confirmDialog, toast } from './dom.js';
import { errMsg } from './format.js';
import { api, emit, flavorName, refreshLocal } from './state.js';

let busy = false;

export function profileSyncBusy(): boolean {
  return busy;
}

function setBusy(value: boolean): void {
  busy = value;
  emit('backup');
}

export async function exportProfileConfig(): Promise<void> {
  if (busy) return;
  setBusy(true);
  try {
    const result = await api().profileSyncExport();
    if (!result) return;
    const summary = `已导出 ${result.addons} 个插件清单和 ${result.paused} 条暂停设置`;
    if (result.warnings.length) {
      toast(`${summary}\n部分目录被跳过：\n${result.warnings.slice(0, 5).join('\n')}`, 'warn', 15000, true);
    } else toast(summary, 'success', 7000);
  } catch (err) {
    toast(errMsg(err), 'error', 9000);
  } finally {
    setBusy(false);
  }
}

export async function importProfileConfig(): Promise<void> {
  if (busy) return;
  setBusy(true);
  try {
    const preview = await api().profileSyncPreview();
    if (!preview) return;
    const details: string[] = [
      `已关联 ${preview.mappedFlavorIds.length} 个已绑定版本；将合并 ${preview.pausedCandidates} 条暂停记录（已存在的不重复写入）。`,
      `本机已有 ${preview.installedCount} 个插件，缺少 ${preview.missing.length} 个。`,
    ];
    if (preview.skippedFlavorIds.length) {
      details.push(`以下版本尚未在本机绑定，已跳过：${preview.skippedFlavorIds.map(flavorName).join('、')}。请先绑定后重新导入。`);
    }
    if (preview.errors.length) details.push(`部分目录未能读取：${preview.errors.slice(0, 3).join('；')}`);

    const addonPreview = preview.missing.slice(0, 8).map((a) => `${flavorName(a.flavorId)} · 编号 ${a.modId}（包内名称：${a.name}）`);
    if (preview.missing.length > addonPreview.length) addonPreview.push(`另有 ${preview.missing.length - addonPreview.length} 个…`);
    const confirmed = await confirmDialog({
      title: '确认导入迁移配置',
      message: `${details.join('\n')}\n\n确认后才会写入暂停设置并记录操作历史。${preview.missing.length ? `随后将依次安装 ${preview.missing.length} 个缺失插件的当前兼容版本；单个失败不会阻止后续项目。` : ''}`,
      detail: addonPreview,
      confirmText: preview.missing.length ? `导入并安装 ${preview.missing.length} 个插件` : '确认导入',
      cancelText: '取消',
      focus: 'cancel',
    });
    if (!confirmed) return;

    const result = await api().profileSyncApply(preview.token);
    await refreshLocal();
    if (result.missing.length === 0) {
      toast(`导入完成：新增 ${result.pausedAdded} 条暂停设置，没有需要补齐的插件`, result.errors.length ? 'warn' : 'success', 9000);
      return;
    }
    await installMissing(result.missing);
  } catch (err) {
    toast(errMsg(err), 'error', 9000);
  } finally {
    setBusy(false);
  }
}

async function installMissing(items: readonly ProfileSyncMissingAddon[]): Promise<void> {
  let succeeded = 0;
  let failed = 0;
  const failures: string[] = [];
  for (const item of items) {
    try {
      const result = await api().install(item.modId, item.flavorId, item.root);
      if (result.ok) succeeded++;
      else {
        failed++;
        failures.push(`编号 ${item.modId}：${result.message}`);
      }
    } catch (err) {
      failed++;
      failures.push(`编号 ${item.modId}：${errMsg(err)}`);
    }
  }
  await refreshLocal();
  if (failed === 0) {
    toast(`迁移完成：${succeeded} 个缺失插件已安装`, 'success', 8000);
    return;
  }
  const detail = failures.slice(0, 5).join('\n');
  toast(`插件补齐结束：成功 ${succeeded} 个，未完成 ${failed} 个。\n${detail}${failures.length > 5 ? '\n…' : ''}`, 'warn', 15000, true);
}
