// 批一百零七（v0.12.4 UOS 真机 + v0.13.1 UOS Desktop 20 真机修正）：
// v0.12.4：UOS Desktop 25 Professional，`/usr/bin/dpkg` 实为软链 →
// `/usr/libexec/deepin-immutable-ctl/immutable-adapter.sh`，未开开发者模式时装不了任何 .deb。
// v0.13.1：UOS Desktop 20（**非不可变**）被「探到安装器 → pkexec 安装器」改走
// `pkexec deepin-deb-installer <deb>` → 退出码 1（pkexec 清 DISPLAY/XAUTHORITY 等 GUI 环境）；
// 用户以普通用户手动运行 `deepin-deb-installer <deb>` 安装成功 → 规则改为：
// **只要探到系统安装器 → 就用它，且以当前用户直接运行（cmd=installer，绝不套 pkexec）**；
// 没有安装器才回退 pkexec dpkg -i；不可变且无安装器 → manual(immutable)。
//
// 本批把「识别不可变系统 / 系统安装器 as user（不套 pkexec）/ 安装器退出 0 只算已交付」逐条改回缺陷。
//
// 覆盖（9 条）：adapter 识别、installer 被忽略、installer 又套 pkexec、manual(immutable)、
//   kind 标记、handedOff、开发者模式文案、main.js 安装器探测、main.js 不可变识别。
//
// 用法：node test/mutate/batch107-uos-install.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const DEB = () => M.suite('test/deb-update.js');

// ① adapter 识别失效（UOS 会被当成普通 Debian，继续走必然失败的 dpkg）
M.mutate({
  name: '① isImmutableDpkg 不再识别 immutable-adapter',
  file: 'desktop/deb-update.js',
  from: "  return /immutable-adapter|deepin-immutable-ctl/i.test(String(realPath || ''));",
  to: "  return false;",
  expect: ['UOS/Deepin adapter 必须识别为不可变系统'],
  run: DEB,
});

// ② 探到系统安装器却忽略它（不可变 → manual；非不可变 → pkexec dpkg / manual）
M.mutate({
  name: '② installPlan 忽略 systemInstaller（有安装器也不走 system-installer）',
  file: 'desktop/deb-update.js',
  from: "  if (installer) {",
  to: "  if (installer && false) {",
  expect: ['UOS 20（非不可变）探到系统安装器时必须走 system-installer'],
  run: DEB,
});

// ③ v0.13.0 真机回归：系统安装器又被套回 pkexec（pkexec 清 GUI 环境 → 退出码 1）
M.mutate({
  name: '③ 系统安装器又被套回 pkexec（cmd=pkexec，恢复 UOS 20 退出码 1 的缺陷）',
  file: 'desktop/deb-update.js',
  from: "      cmd: installer,\n      args: [installer, p],",
  to: "      cmd: pk || 'pkexec',\n      args: [installer, p],",
  expect: ['系统安装器必须以当前用户直接运行（不套 pkexec）'],
  run: DEB,
});

// ④ 不可变系统不标记 manual（spawn 一个必然失败的 adapter）
M.mutate({
  name: '④ 不可变系统的 manual(immutable) 分支被删除',
  file: 'desktop/deb-update.js',
  from: "  if (adapter) {",
  to: "  if (adapter && false) {",
  expect: ['不可变且无安装器必须 manual'],
  run: DEB,
});

// ⑤ 安装器计划不带 kind（后续 handedOff/文案全都失配）
M.mutate({
  name: '⑤ 安装器计划丢掉 kind=system-installer',
  file: 'desktop/deb-update.js',
  from: "      kind: 'system-installer',",
  to: "      kind: 'pkexec',",
  expect: ['UOS 20（非不可变）探到系统安装器时必须走 system-installer'],
  run: DEB,
});

// ⑥ 安装器退出 0 被当成"安装完成"（用户会在安装器还没装完时重启）
M.mutate({
  name: '⑥ explainInstallExit(0,system-installer) 不再标记 handedOff',
  file: 'desktop/deb-update.js',
  from: "    if (kind === 'system-installer') {\n      return { ok: true, handedOff: true, title: '已交给系统安装器', message: '已用系统 deb 安装器打开更新包，请在系统安装器里按提示完成安装', hint: '' };\n    }",
  to: "    if (kind === 'system-installer') {\n      return { ok: true, title: '安装完成', message: '安装完成，重启后生效', hint: '' };\n    }",
  expect: ['安装器退出 0 必须标记 handedOff'],
  run: DEB,
});

// ⑦ 不可变失败文案不再给开发者模式路径（UOS 唯一可行解法之一）
M.mutate({
  name: '⑦ immutable 失败提示丢掉"开发者模式"',
  file: 'desktop/deb-update.js',
  from: "      hint: '请到「控制中心 → 通用 → 开发者模式」开启后重启，再用系统 deb 安装器或终端安装；也可以直接用系统安装器打开该文件。',",
  to: "      hint: '请重试或到官网下载。',",
  expect: ['必须给开发者模式路径'],
  run: DEB,
});

// ⑧ main.js 不再探测发行版安装器
M.mutate({
  name: '⑧ main.js 删掉系统安装器探测循环',
  file: 'desktop/main.js',
  from: "    for (const name of ['deepin-deb-installer', 'uos-deb-installer', 'kylin-deb-installer']) {",
  to: "    for (const name of [] /* 变异：不探测安装器 */) {",
  expect: ['遍历探测'],
  run: DEB,
});

// ⑨ main.js 不再识别不可变系统
M.mutate({
  name: '⑨ main.js 删掉 isImmutableDpkg 调用',
  file: 'desktop/main.js',
  from: "    const immutable = isImmutableDpkg(dpkgRealPath);",
  to: "    const immutable = false;",
  expect: ['必须识别不可变系统 adapter'],
  run: DEB,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
