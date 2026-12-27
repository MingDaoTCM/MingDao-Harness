// 批一百二十二（v0.13.1 桌面热修）：A 项 UOS Desktop 20 deb 更新安装失败 + B 项 macOS 本地 --dir 构建
// 「更新失败 ENOENT app-update.yml」。
//
// A（真机 UOS 20，非不可变）：v0.12.4 的「探到系统安装器 → 优先（pkexec 安装器）」被 v0.13.0 沿用；
//   pkexec 会清掉 DISPLAY/XAUTHORITY/WAYLAND_DISPLAY/DBUS_SESSION_BUS_ADDRESS 等 GUI 环境 →
//   `deepin-deb-installer` 退出码 1。用户以普通用户手动运行同一安装器安装成功 →
//   v0.13.1 规则：**探到系统安装器 → 一律以当前用户直接运行（cmd=installer，绝不套 pkexec，无论是否
//   immutable）；没有安装器才回退 pkexec dpkg -i；不可变且无安装器 → manual(immutable)**。
//   fallbackHint 不带 pkexec；失败弹窗给 `<installer> <path>` + 双击 .deb 提示；exit 0 仍 handedOff。
//
// B（真机 macOS）：`electron-builder --dir` 不生成 resources/app-update.yml → electron-updater 抛 raw ENOENT。
//   `desktop/updater-config.js::updaterConfigPresent()` + 两处守卫：setupAutoUpdate 缺 → 日志+return；
//   checkUpdatesFromMenu 在 deb 分支之后、electron-updater 之前 → 清晰对话框（标题/正文/版本/官网/日志）。
//
// 对应回归套件：test/deb-update.js（A）+ test/desktop-update-guard.js（B）。
// 用法：node test/mutate/batch122-desktop-hotfix.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const DEB = () => M.suite('test/deb-update.js');
const GUARD = () => M.suite('test/desktop-update-guard.js');

// ─────────────────────────────────────────────────────────────────────────────
// A · deb 安装计划（UOS 20 真机）
// ─────────────────────────────────────────────────────────────────────────────

// ① 系统安装器的 fallbackHint 又带 pkexec（与 cmd 不一致，用户复制就复现 UOS 20 退出码 1）
M.mutate({
  name: '① system-installer 的 fallbackHint 又套上 pkexec',
  file: 'desktop/deb-update.js',
  from: "      fallbackHint: installer + ' ' + p,",
  to: "      fallbackHint: 'pkexec ' + installer + ' ' + p,",
  expect: ['system-installer 的 fallbackHint 必须是 <installer> <deb>（不带 pkexec）'],
  run: DEB,
});

// ② v0.13.2（UOS 20 真机：v0.13.1 仍退出码 1）：系统安装器 args 又带上 installer 自身
//    Node spawn(cmd, args) → argv=[cmd,...args]；cmd 已是 installer 时 args 只能是 [p]。
//    多带 installer → argv=[installer, installer, deb]，安装器把自身当待装文件 → 退出码 1。
M.mutate({
  name: '② 系统安装器 args 又带上 installer 自身（[p] → [installer, p]，argv=[installer,installer,deb] → UOS 20 退出码 1）',
  file: 'desktop/deb-update.js',
  from: "      args: [p],",
  to: "      args: [installer, p],",
  expect: ['安装器 as user：args 只能是 [deb]'],
  run: DEB,
});

// ③ 不可变且无安装器的 reason 丢失（main.js 据此误报「需要手动安装」而非开发者模式）
M.mutate({
  name: '③ 不可变 manual 的 reason=immutable 丢失',
  file: 'desktop/deb-update.js',
  from: "      reason: 'immutable',",
  to: "      reason: '',",
  expect: ['原因必须可区分（据此提示开发者模式）'],
  run: DEB,
});

// ④ 没有安装器时的 pkexec dpkg 回退参数被改（不再是 dpkg -i）
M.mutate({
  name: '④ 无安装器回退的 dpkg 参数从 -i 改为 --install',
  file: 'desktop/deb-update.js',
  from: "  '\"$dpkgbin\" -i \"$copy\"',",
  to: "  '\"$dpkgbin\" --install \"$copy\"', // 变异：dpkg 参数 -i 改为 --install",
  expect: ['通过后必须对 **同一份 root 副本** dpkg -i'],
  run: DEB,
});

// ⑤ 缺 pkexec 时不再标 manual（会 spawn 一个必然 ENOENT 的命令）
M.mutate({
  name: '⑤ 缺 pkexec/缺 dpkg 时 manual 恒 false',
  file: 'desktop/deb-update.js',
  from: "  const manual = reason !== '';",
  to: "  const manual = false;",
  expect: ['探测不到 pkexec 时必须标记手动安装'],
  run: DEB,
});

// ⑥ 失败弹窗不再给出「<installer> <path>」可复制命令（UOS 20 用户照着就能装）
M.mutate({
  name: '⑥ 失败弹窗的 <installer> <path> 可复制命令被删',
  file: 'desktop/main.js',
  from: '            `${systemInstaller} ${filePath}\\n` +',
  to: '            `${filePath}\\n` +',
  expect: ['失败对话框必须给出可复制的 <installer> <path> 命令（不套 pkexec）'],
  run: DEB,
});

// ─────────────────────────────────────────────────────────────────────────────
// B · app-update.yml 守卫（macOS --dir 开发构建 ENOENT）
// ─────────────────────────────────────────────────────────────────────────────

// ⑦ updaterConfigPresent 恒 true（缺配置也当有 → 仍走 electron-updater 抛 raw ENOENT）
M.mutate({
  name: '⑦ updaterConfigPresent 恒 true（缺 app-update.yml 也放行）',
  file: 'desktop/updater-config.js',
  from: '    return !!existsSync(p);',
  to: '    return true;',
  expect: ['缺 app-update.yml（--dir 开发构建）必须判 false'],
  run: GUARD,
});

// ⑧ updaterConfigPresent 恒 false（正式安装包也被判不支持自动更新）
M.mutate({
  name: '⑧ updaterConfigPresent 恒 false（正式包被误判成不支持）',
  file: 'desktop/updater-config.js',
  from: '    return !!existsSync(p);',
  to: '    return false;',
  expect: ['正式安装包带 app-update.yml → true'],
  run: GUARD,
});

// ⑨ 配置文件名写错（探测 app-update.yaml → 正式包也判缺配置）
M.mutate({
  name: "⑨ APP_UPDATE_CONFIG_FILE 写错成 app-update.yaml",
  file: 'desktop/updater-config.js',
  from: "export const APP_UPDATE_CONFIG_FILE = 'app-update.yml';",
  to: "export const APP_UPDATE_CONFIG_FILE = 'app-update.yaml';",
  expect: ['配置文件名单一来源应是 app-update.yml'],
  run: GUARD,
});

// ⑩ appUpdateConfigPath 不再拼 resourcesPath（只返回文件名 → 永远探不到）
M.mutate({
  name: '⑩ appUpdateConfigPath 不再拼 <resourcesPath>（只返回文件名）',
  file: 'desktop/updater-config.js',
  from: "  return base ? path.join(base, APP_UPDATE_CONFIG_FILE) : '';",
  to: "  return base ? APP_UPDATE_CONFIG_FILE : '';",
  expect: ['路径必须是 <resourcesPath>/app-update.yml'],
  run: GUARD,
});

// ⑪ setupAutoUpdate 的缺配置守卫整段被删（electron-updater 仍在初始化 → raw ENOENT）
M.mutate({
  name: '⑪ setupAutoUpdate 的 app-update.yml 守卫整段被删',
  file: 'desktop/main.js',
  from: "  if (!updaterConfigPresent()) {\n    updLog('本构建缺少 app-update.yml（本地 --dir 开发构建），跳过自动更新；正式安装包才支持自动更新');\n    return;\n  }\n",
  to: '',
  expect: ['setupAutoUpdate 的 app-update.yml 守卫必须在 isPackaged/NO_AUTOUPDATE 早退之后'],
  run: GUARD,
});

// ⑫ setupAutoUpdate 的守卫忘了 return（记了日志仍落进 electron-updater 初始化）
M.mutate({
  name: '⑫ setupAutoUpdate 的 app-update.yml 守卫缺 return',
  file: 'desktop/main.js',
  from: "    updLog('本构建缺少 app-update.yml（本地 --dir 开发构建），跳过自动更新；正式安装包才支持自动更新');\n    return;\n  }",
  to: "    updLog('本构建缺少 app-update.yml（本地 --dir 开发构建），跳过自动更新；正式安装包才支持自动更新');\n  }",
  expect: ['缺配置分支必须 return'],
  run: GUARD,
});

// ⑬ 缺配置日志的文案被改（用户反馈/log 里看不出是 --dir 开发构建）
M.mutate({
  name: '⑬ setupAutoUpdate 缺配置日志丢掉「本构建缺少 app-update.yml（本地 --dir 开发构建），跳过自动更新」',
  file: 'desktop/main.js',
  from: "本构建缺少 app-update.yml（本地 --dir 开发构建），跳过自动更新；正式安装包才支持自动更新",
  to: '跳过自动更新',
  expect: ['缺配置时必须记一行含「本构建缺少 app-update.yml（本地 --dir 开发构建），跳过自动更新」的日志'],
  run: GUARD,
});

// ⑭ checkUpdatesFromMenu 的守卫被 `false &&` 禁用（点「检查更新」又落进 electron-updater raw ENOENT）
M.mutate({
  name: '⑭ checkUpdatesFromMenu 的 app-update.yml 守卫被 false && 禁用',
  file: 'desktop/main.js',
  from: "  if (!updaterConfigPresent()) {\n    updLog('stage=confirm 此构建不支持自动更新（缺少 app-update.yml；本地 --dir 开发构建）');",
  to: "  if (false && !updaterConfigPresent()) {\n    updLog('stage=confirm 此构建不支持自动更新（缺少 app-update.yml；本地 --dir 开发构建）');",
  expect: ['checkUpdatesFromMenu：deb 分支必须在 app-update.yml 守卫之前'],
  run: GUARD,
});

// ⑮ 缺配置对话框标题退回泛化的「检查更新」（用户看不出「此构建不支持」）
M.mutate({
  name: '⑮ 缺配置对话框标题退回「检查更新」',
  file: 'desktop/main.js',
  from: "      title: '此构建不支持自动更新',",
  to: "      title: '检查更新',",
  expect: ['缺配置对话框标题必须是「此构建不支持自动更新」'],
  run: GUARD,
});

// ⑯ 缺配置对话框正文丢失「本地开发构建（缺少 app-update.yml）→ 用正式安装包/官网」
M.mutate({
  name: '⑯ 缺配置对话框正文退回模糊的「请到官网下载」',
  file: 'desktop/main.js',
  from: "      message: '当前是本地开发构建（缺少 app-update.yml），不能自动更新；请使用正式安装包，或到官网下载最新安装包',",
  to: "      message: '请到官网下载最新安装包',",
  expect: ['缺配置对话框正文必须说明本地开发构建 + 请使用正式安装包/官网下载'],
  run: GUARD,
});

// ⑰ checkUpdatesFromMenu 的缺配置分支忘了 return（弹完框仍继续 ensureUpdateEndpoint/electron-updater）
M.mutate({
  name: '⑰ checkUpdatesFromMenu 的缺配置分支缺 return（弹框后仍继续 electron-updater）',
  file: 'desktop/main.js',
  from: '    }));\n    return;\n  }\n  try {',
  to: '    }));\n  }\n  try {',
  expect: ['缺配置分支处理完必须 return'],
  run: GUARD,
});

// ⑱ electron-builder files 白名单漏掉新模块 updater-config.js（打包版主进程 ERR_MODULE_NOT_FOUND）
M.mutate({
  name: '⑱ electron-builder files 白名单删掉 updater-config.js（静态 import 漏打包）',
  file: 'desktop/electron-builder.yml',
  from: '  - updater-config.js\n',
  to: '',
  expect: ['electron-builder.yml files 白名单必须包含 updater-config.js'],
  run: GUARD,
});

// ⑲ main.js 不再静态 import updaterConfigPresent（守卫会 ReferenceError 或失联）
M.mutate({
  name: '⑲ main.js 删掉 updaterConfigPresent 的静态 import',
  file: 'desktop/main.js',
  from: "import { updaterConfigPresent } from './updater-config.js';\n",
  to: '',
  expect: ['main.js 必须静态 import updaterConfigPresent（来自 ./updater-config.js）'],
  run: GUARD,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
