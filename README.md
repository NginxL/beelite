# 艾泽魔方 · AzerCube

极简的魔兽世界插件管理器：搜索、安装、更新、卸载，以及可选的 WTF 备份与恢复。支持 **macOS（Apple 芯片）** 和 **Windows x64**。

![插件搜索界面](docs/screenshots/search.png)

## 下载

前往 [Releases](https://github.com/NginxL/beelite/releases)：

| 平台 | 安装包 | 说明 |
| --- | --- | --- |
| macOS Apple 芯片 | `BeeLite-<版本>-arm64-mac.zip` | 解压后将 `BeeLite.app` 移入“应用程序” |
| Windows x64 | `BeeLite-<版本>-x64-win.exe` | 按安装向导操作；也提供免安装 ZIP |

> macOS 包为 ad-hoc 签名，未经过 Apple 公证；Windows 安装包未购买代码签名证书。首次运行时请确认下载来源。

## 快速开始

1. 打开应用，在顶部选择游戏版本。
2. 点击“选择目录”，选择 `_retail_`、`_forever_` 等版本目录，也可以选择其中的 `Interface` 或 `Interface/AddOns`。
3. 在“发现插件”中搜索并安装；在“我的插件”中更新、卸载、恢复或暂停更新。

没有账号、广告、社区和云服务。插件搜索与下载会请求插件数据源；WTF 备份、恢复和诊断报告默认只在本机处理。

## 跨设备保持一致

### 方式一：配置包（推荐，体积小）

1. 在旧设备打开“配置备份” → “导出迁移配置”，保存 JSON 文件。
2. 在新设备先安装应用并绑定各游戏版本目录。
3. 点击“导入迁移配置”，选择该 JSON，核对预览后确认。
4. 确认后才会合并暂停更新设置并写入操作记录；随后可选择自动补齐缺失插件。

配置包包含：插件编号、文件编号、名称和版本，暂停记录，以及来源目录、应用版本和平台。来源目录仅作记录，导入时不会直接使用。

不包含：插件目录列表、插件二进制与旧版本、回收站、原有操作记录、WTF、备份位置及未完成恢复。新设备会安装当前兼容版本；需要保留指定旧版本时使用方式二。

### 方式二：完整迁移（版本、回收站和 WTF 原样保留）

完全退出两台设备上的艾泽魔方和游戏，同步或复制整个游戏版本目录，至少包含：

- `Interface/AddOns/`
- `Interface/.beelite/manifest.json` 与需要保留的 `.beelite/trash/`
- `WTF/`（如需迁移角色和插件配置）

不要复制 `journal.json`、`staging/`、锁文件或 `.azercube-wtf-restore/`。复制完成后，在新设备重新绑定该版本目录。同一时间只让一台设备写入游戏目录，并等待同步盘完成同步。

## 数据位置

| 平台 | 应用设置、操作记录与策略 |
| --- | --- |
| macOS | `~/Library/Application Support/BeeLite/` |
| Windows | `%APPDATA%\BeeLite\` |

插件清单和回收站位于各游戏目录的 `Interface/.beelite/`。升级或覆盖安装应用不会删除这些数据。

## 开发

推荐 Node.js 24，最低 22.12。

```bash
npm ci
npm run typecheck
npm test
npm run build
```

打包：

```bash
npm run dist:mac     # macOS arm64，需要 Xcode 命令行工具及 Sparkle 原生依赖
npm run dist:win     # Windows x64 NSIS 安装包与 ZIP
npm run dist:win:dir # 仅生成解包目录，便于快速检查
```

Windows 交叉打包产物位于 `release/`。插件核心逻辑、ZIP 校验、事务恢复和 WTF 处理使用 TypeScript；Sparkle 原生更新桥仅用于 macOS。

## 文档

- [完整使用指南与历史版本说明](docs/USER_GUIDE.md)
- [发布流程](docs/RELEASING.md)
- [性能优化记录与后续候选](docs/PERFORMANCE.md)
- [客户端更新 E2E](docs/E2E.md)
- [第三方许可](THIRD_PARTY_NOTICES.md)

## 已知边界

- Windows 首版提供插件管理、WTF 备份/恢复与手动覆盖升级；应用内自动更新仍使用 macOS Sparkle 通道。Windows 实机的杀毒软件、网络盘和 exFAT 场景仍需逐步验收，首次恢复前请保留一份独立备份。
- 不自动同步多台设备，也不在冲突时合并两边的插件目录。
- 健康检查只读取一级插件目录和当前版本的顶层 TOC，不代替游戏内加载验证。
- 当前许可证未授予开源使用权。

## 许可证与商标

本项目暂未授予任何开源许可证（`UNLICENSED`），保留所有权利。第三方组件见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

World of Warcraft 是暴雪娱乐的商标；本项目与暴雪娱乐及 NewBeeBox 均无关联。
