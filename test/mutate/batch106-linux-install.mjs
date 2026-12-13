// 批一百零六（v0.12.2，Linux deb 更新真机事故：pkexec 退出码 127 = 找不到 dpkg）：
// 用户真机日志——下载/校验/复验全过后 `pkexec dpkg -i` 退出码 **127**，界面只说"安装未完成"。
// 根因：只探测 pkexec、把裸名 `dpkg` 交给 pkexec 的 PATH 查找；系统没有 dpkg（非 Debian 系）或
// dpkg 不在 pkexec 的 PATH 里，都表现为 127。本批把每处修复改回缺陷，`test/deb-update.js` 必须当场红。
//
// 覆盖（8 条）：绝对路径优先 / no-dpkg 直接 manual / reason 可区分 / 126 与 127 分开解释 /
//   退出码原样显示 / os-release 去引号 / 发行版判定 / main.js 双探测接线。
//
// 用法：node test/mutate/batch106-linux-install.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const DEB = () => M.suite('test/deb-update.js');

// ① 忽略探测到的 dpkg 绝对路径（回到裸名 → pkexec PATH 查找 → 127）
M.mutate({
  name: '① installPlan 忽略 dpkgPath（裸名 dpkg 交给 pkexec 查找）',
  file: 'desktop/deb-update.js',
  from: "  const dpkgArg = hasDpkg ? (dp || 'dpkg') : 'dpkg';",
  to: "  const dpkgArg = 'dpkg';",
  expect: ['探测到 dpkg 绝对路径时必须用绝对路径'],
  run: DEB,
});

// ② 探到 dpkg 缺失也照样自动安装（spawn 一个必然 127 的命令）
M.mutate({
  name: '② installPlan 忽略 dpkgAvailable（没有 dpkg 也自动装）',
  file: 'desktop/deb-update.js',
  from: "  const hasDpkg = dpkgAvailable !== false;",
  to: "  const hasDpkg = true;",
  expect: ['没有 dpkg 必须 manual'],
  run: DEB,
});

// ③ 原因不再区分 no-dpkg / no-pkexec
M.mutate({
  name: '③ installPlan 的 reason 不再区分 no-dpkg（无法给 AppImage 建议）',
  file: 'desktop/deb-update.js',
  from: "  const reason = !hasPkexec ? 'no-pkexec' : (!hasDpkg ? 'no-dpkg' : '');",
  to: "  const reason = !hasPkexec ? 'no-pkexec' : (!hasDpkg ? 'unknown' : '');",
  expect: ['原因要能区分'],
  run: DEB,
});

// ④ 127 并入通用文案（真机看到的"安装未完成"）
M.mutate({
  name: '④ explainInstallExit 127 并入通用文案（不再说 dpkg 找不到）',
  file: 'desktop/deb-update.js',
  from: "  if (n === 127) {",
  to: "  if (n === 127 && false) {",
  expect: ['127 必须直说 dpkg 找不到'],
  run: DEB,
});

// ⑤ 126 并入通用文案（授权失败没有下一步指引）
M.mutate({
  name: '⑤ explainInstallExit 126 并入通用文案（授权失败无指引）',
  file: 'desktop/deb-update.js',
  from: "  if (n === 126) {",
  to: "  if (n === 126 && false) {",
  expect: ['126 要引导重新授权'],
  run: DEB,
});

// ⑥ os-release 不去引号（诊断里出现 "Ubuntu 24.04" 带引号，用户对不上自己的系统）
M.mutate({
  name: '⑥ parseOsRelease 不剥引号',
  file: 'desktop/deb-update.js',
  from: "    const value = m[2].replace(/^[\"']|[\"']$/g, '');",
  to: "    const value = m[2];",
  expect: ['引号必须剥掉'],
  run: DEB,
});

// ⑦ 发行版判定恒 true（非 Debian 系也建议 sudo dpkg -i）
M.mutate({
  name: '⑦ isDebianFamily 恒 true（Arch 也被判成 Debian 系）',
  file: 'desktop/deb-update.js',
  from: "  return /debian|ubuntu/.test(fam);",
  to: "  return true;",
  expect: ['Arch 不属于 Debian 系'],
  run: DEB,
});

// ⑧ main.js 不再探测 dpkg（回到只探测 pkexec 的旧实现）
M.mutate({
  name: '⑧ main.js 删掉 whichTool(\'dpkg\') 探测（127 根因复现）',
  file: 'desktop/main.js',
  from: "    const dpkgPath = await whichTool('dpkg');",
  to: "    const dpkgPath = '';",
  expect: ['dpkg'],
  run: DEB,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
