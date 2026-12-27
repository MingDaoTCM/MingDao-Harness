// 自动更新配置（app-update.yml）存在性判定（v0.13.1，真机：本地 --dir 构建报 ENOENT app-update.yml）。
//
// 背景：`electron-builder --dir` 只产出未打包目录，**不生成** `resources/app-update.yml`
// （那是正式安装包/发布产物才有的自动更新 feed 配置）。本地开发构建点「检查更新」时，
// electron-updater 会去读 `<resourcesPath>/app-update.yml` 并抛 raw ENOENT
// （`.../Contents/Resources/app-update.yml`）。
// 这里把「当前构建有没有自动更新配置」做成不依赖 electron 的纯函数（可单测），
// main.js 在 electron-updater 初始化之前先问它：缺配置 → 跳过自动更新 / 弹清晰对话框。
//
// 诚实边界：`app-update.yml` 存在 ≠ 更新链路可用（还要 feed/网络/签名）；这里只回答"配置文件在不在"。
import fs from 'node:fs';
import path from 'node:path';

/** 自动更新配置文件名（electron-builder 写进 `<resourcesPath>`）。 */
export const APP_UPDATE_CONFIG_FILE = 'app-update.yml';

/**
 * `<resourcesPath>/app-update.yml` 的绝对路径；resourcesPath 为空返回 ''。
 * @param {unknown} resourcesPath
 * @returns {string}
 */
export function appUpdateConfigPath(resourcesPath) {
  const base = typeof resourcesPath === 'string' ? resourcesPath.trim() : '';
  return base ? path.join(base, APP_UPDATE_CONFIG_FILE) : '';
}

/**
 * 当前构建是否带自动更新配置（app-update.yml）。
 * 容错：路径缺失 / 探测抛错 → false（fail-closed：不把"读不到"当"有"）。
 * 测试可注入 `existsSync`（避免依赖真实 Electron 的 process.resourcesPath）。
 * @param {{resourcesPath?: string, existsSync?: (p: string) => boolean}} [opts]
 * @returns {boolean}
 */
export function updaterConfigPresent({ resourcesPath = process.resourcesPath, existsSync = fs.existsSync } = {}) {
  const p = appUpdateConfigPath(resourcesPath);
  if (!p) return false;
  try {
    return !!existsSync(p);
  } catch {
    return false;
  }
}
