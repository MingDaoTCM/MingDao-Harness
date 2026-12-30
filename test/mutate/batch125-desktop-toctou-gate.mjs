// 批一百二十五（v0.13.2）：审计报告1 **M-05 桌面更新 TOCTOU** + **M-15 发布门禁机器化** 的变异守卫。
//
// M-05(a)（update-verify.js 状态机 + main.js update-downloaded）：
//   旧实现先 `await verifyDownloadedUpdate(info)`，只在"验签失败"分支才 `autoInstallOnAppQuit=false`
//   → 验签等待（联网取 .sig）期间用户退出，electron-updater 按默认 true 安装**尚未验签**的包。
//   修：入口、任何 await 之前立刻置 false（状态机 entered）；只有用户点「立即重启安装」（confirmed）才 true。
//   本批把入口顺序 / 状态机 / 拒绝与取消路径逐条改回缺陷 → `test/desktop-update-guard.js` 必须当场红。
//
// M-05(b)（deb-update.js root 侧复验脚本 + main.js 接线）：
//   旧实现只在 spawn 前由父进程 readFile 复验；`pkexec` 弹密码框的几十秒里同用户进程可替换 /tmp/.deb
//   → root 的 dpkg -i 装替换包。修：`pkexec /bin/sh -c <脚本> sh <deb> <feed sha512 hex> <dpkg>`，
//   root 侧把 .deb 复制到 root 专属 /tmp 目录、对**副本**算 sha512 与 feed 期望值比对，通过才对**同一副本** dpkg -i。
//   本批把「对副本算 / 装副本 / 不匹配先 exit 90 / 缺 sha512sum / 期望 hash 必填 / feed hash 传参」逐条改回缺陷
//   → `test/deb-update.js`（含真实执行 root 侧脚本的 ⑪i）必须当场红。
//
// M-15（desktop.yml tag 树=main 门禁 + verify-npm-tarball 全文件比对）：
//   旧 tag 门禁只校验 tag==v${version}；npm tarball 只比 5 个关键文件。
//   本批把「fetch origin main / merge-base --is-ancestor / diff 含 scripts / fetch-depth: 0」
//   与「全文件比对（缺失/多出/内容不同/重复 tar 条目/npm 12 输出）」逐条改回缺陷
//   → `test/release-gates-0.13.2.js` / `test/verify-npm-tarball.js` 必须当场红。
//
// 用法：node test/mutate/batch125-desktop-toctou-gate.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const GUARD = () => M.suite('test/desktop-update-guard.js');
const DEB = () => M.suite('test/deb-update.js');
const TGZ = () => M.suite('test/verify-npm-tarball.js');
const GATE = () => M.suite('test/release-gates-0.13.2.js');

// ─────────────────────────────────────────────────────────────────────────────
// A · M-05(a)：autoInstallOnAppQuit 的状态机与入口顺序
// ─────────────────────────────────────────────────────────────────────────────

// ① 入口不置 false（回到旧实现：验签 await 期间仍是默认 true → 退出可装未验签包）
M.mutate({
  name: '① update-downloaded 入口不再置 autoInstallOnAppQuit=false（回到先 await 验签再关的旧窗口）',
  file: 'desktop/main.js',
  from: "        let installGateState = nextUpdateInstallState('idle', 'download-complete');\n        autoUpdater.autoInstallOnAppQuit = autoInstallOnAppQuitForState(installGateState);\n",
  to: "        let installGateState = nextUpdateInstallState('idle', 'download-complete');\n",
  expect: ['任何 await 之前'],
  run: GUARD,
});

// ② 状态机让 entered 也允许退出时安装（验签等待期间放行）
M.mutate({
  name: "② autoInstallOnAppQuitForState('entered') 也返回 true（验签等待期间可退出安装）",
  file: 'desktop/update-verify.js',
  from: "  return state === 'confirmed';",
  to: "  return state === 'confirmed' || state === 'entered';",
  expect: ['entered 必须不允许退出时安装'],
  run: GUARD,
});

// ③ 状态机恒 true（所有状态都允许退出时安装）
M.mutate({
  name: '③ autoInstallOnAppQuitForState 恒 true（拒绝/取消后退出也装）',
  file: 'desktop/update-verify.js',
  from: "  return state === 'confirmed';",
  to: '  return true;',
  expect: ['必须不允许退出时安装'],
  run: GUARD,
});

// ④ entered + confirm 可直接到 confirmed（跳过验签）
M.mutate({
  name: '④ nextUpdateInstallState 允许 entered + confirm → confirmed（跳过验签）',
  file: 'desktop/update-verify.js',
  from: "  if (s === 'verified') {\n    if (e === 'confirm') return 'confirmed';",
  to: "  if (s === 'verified' || s === 'entered') {\n    if (e === 'confirm') return 'confirmed';",
  expect: ['entered + confirm 只有 verified 能到 confirmed'],
  run: GUARD,
});

// ⑤ rejected + confirm 可放行（拒绝后还能确认安装）
M.mutate({
  name: '⑤ nextUpdateInstallState 允许 rejected + confirm → confirmed（拒绝不彻底）',
  file: 'desktop/update-verify.js',
  from: "  if (s === 'verified') {\n    if (e === 'confirm') return 'confirmed';",
  to: "  if (s === 'verified' || s === 'rejected') {\n    if (e === 'confirm') return 'confirmed';",
  expect: ['rejected + confirm 只有 verified 能到 confirmed'],
  run: GUARD,
});

// ⑥ 取消分支只 return、不转移状态/不按状态机赋值（"稍后"后还能残留 true）
M.mutate({
  name: '⑥ 用户点「稍后」的分支不再转 cancelled、不按状态机赋值（只 return）',
  file: 'desktop/main.js',
  from: "            if (r.response !== 0) {\n              installGateState = nextUpdateInstallState(installGateState, 'cancel');\n              autoUpdater.autoInstallOnAppQuit = autoInstallOnAppQuitForState(installGateState);\n              return;\n            }",
  to: '            if (r.response !== 0) {\n              return;\n            }',
  expect: ['必须转移为 cancelled'],
  run: GUARD,
});

// ⑦ 确认路径不经状态机 confirm / 平台判定（true 不再只属于 confirmed；v0.14.1 重锚到新确认分支）
M.mutate({
  name: '⑦ 放行分支不经状态机 confirm 直接置 true',
  file: 'desktop/main.js',
  from: "            installGateState = nextUpdateInstallState(installGateState, 'confirm');\n            autoUpdater.autoInstallOnAppQuit = autoInstallOnAppQuitForConfirm(installGateState, process.platform);",
  to: '            autoUpdater.autoInstallOnAppQuit = true;',
  expect: ['不得再出现无条件的 autoInstallOnAppQuit = true'],
  run: GUARD,
});

// ⑧ 拒绝分支不再显式关 autoInstallOnAppQuit（入口顺序若被改，拒绝就不覆盖"退出时安装"）
M.mutate({
  name: '⑧ 拒绝分支的 autoInstallOnAppQuit=false 被改成自赋值（拒绝分支显式关闭消失）',
  file: 'desktop/main.js',
  from: '          autoUpdater.autoInstallOnAppQuit = false;',
  to: '          autoUpdater.autoInstallOnAppQuit = autoUpdater.autoInstallOnAppQuit;',
  expect: ['拒绝分支必须显式关掉 autoInstallOnAppQuit'],
  run: GUARD,
});

// ─────────────────────────────────────────────────────────────────────────────
// B · M-05(b)：root 侧按 feed sha512 复验 root 副本再安装
// ─────────────────────────────────────────────────────────────────────────────

// ⑨ 期望 sha512 的 base64→hex 转换错（直接把 base64 当 hex 传给 sha512sum → 永远不匹配 / 装不上）
M.mutate({
  name: '⑨ sha512Base64ToHex 返回 base64 而非 hex（sha512sum 永远对不上）',
  file: 'desktop/deb-update.js',
  from: '  return buf.toString(\'hex\');',
  to: '  return buf.toString(\'base64\');',
  expect: ['128 位 hex'],
  run: DEB,
});

// ⑩ 非法期望 sha512 不再 fail-closed（返回一串 hash 让 root 侧"比一下"）
M.mutate({
  name: "⑩ sha512Base64ToHex 对非法输入返回 '0'.repeat(128) 而非空串（不再 fail-closed）",
  file: 'desktop/deb-update.js',
  from: '  if (buf.length !== 64) return \'\';',
  to: "  if (buf.length !== 64) return '0'.repeat(128);",
  expect: ['非法期望 sha512 必须返回空串'],
  run: DEB,
});

// ⑪ root 侧 sha512 不匹配仍继续 dpkg -i（TOCTOU 修复被绕过）
M.mutate({
  name: '⑪ 特权侧脚本 sha512 不匹配分支不再 exit 90（继续 dpkg -i 替换包）',
  file: 'desktop/deb-update.js',
  from: "  'if [ \"$got\" != \"$want\" ]; then',",
  to: "  'if false; then',",
  expect: ['副本 sha512 必须与 argv 里 feed 的期望值逐字比较'],
  run: DEB,
});

// ⑫ root 侧对原始 /tmp 文件算 sha512（不是对副本）
M.mutate({
  name: '⑫ 特权侧脚本对 /tmp 原文件算 sha512（不是对 root 副本）',
  file: 'desktop/deb-update.js',
  from: "  'got=$(sha512sum -- \"$copy\") || { echo \"mingdao-update: sha512sum 计算失败，拒绝安装\" >&2; exit 91; }',",
  to: "  'got=$(sha512sum -- \"$deb\") || { echo \"mingdao-update: sha512sum 计算失败，拒绝安装\" >&2; exit 91; }',",
  expect: ['必须对 **副本** 算 sha512sum'],
  run: DEB,
});

// ⑬ root 侧 dpkg -i 装 /tmp 原文件（不是 root 副本）
M.mutate({
  name: '⑬ 特权侧脚本 dpkg -i 的是 /tmp 原文件（不是 root 副本）',
  file: 'desktop/deb-update.js',
  from: '  \'"$dpkgbin" -i "$copy"\',',
  to: '  \'"$dpkgbin" -i "$deb"\',',
  expect: ['同一份 root 副本'],
  run: DEB,
});

// ⑭ copy 直接指向 /tmp 原文件（不复制到 root 专属目录 → 同用户可换）
M.mutate({
  name: '⑭ 特权侧脚本 copy 直接指向 /tmp 原文件（不复制到 root 专属目录）',
  file: 'desktop/deb-update.js',
  from: "  'copy=\"$d/update.deb\"',",
  to: "  'copy=\"$deb\"',",
  expect: ['sha512 匹配 → 脚本 exit 0'],
  run: DEB,
});

// ⑮ root 临时目录改用 $TMPDIR（调用方可影响的路径 → 副本可被替换）
M.mutate({
  name: '⑮ root 临时目录改用 $TMPDIR（调用方可影响 → 副本可被替换）',
  file: 'desktop/deb-update.js',
  from: "  'd=$(mktemp -d /tmp/mingdao-deb-verify.XXXXXX) || { echo \"mingdao-update: 无法创建 root 临时目录，拒绝安装\" >&2; exit 91; }',",
  to: "  'd=$(mktemp -d \"${TMPDIR:-/tmp}/mingdao-deb-verify.XXXXXX\") || { echo \"mingdao-update: 无法创建 root 临时目录，拒绝安装\" >&2; exit 91; }',",
  expect: ['TMPDIR'],
  run: DEB,
});

// ⑯ 不再探测 sha512sum（没有 sha512sum 也继续 → 复验静默失败/无法完成）
M.mutate({
  name: '⑯ 特权侧脚本不再探测 sha512sum（缺 sha512sum 时也继续）',
  file: 'desktop/deb-update.js',
  from: "  'if ! command -v sha512sum >/dev/null 2>&1; then',",
  to: "  'if false; then',",
  expect: ['必须探测 sha512sum'],
  run: DEB,
});

// ⑰ 自动 pkexec 安装不再要求 expectedSha512（缺 hash 也生成安装命令）
M.mutate({
  name: '⑰ installPlan 自动 pkexec 分支缺 expectedSha512 不再抛错（跳过 root 侧复验）',
  file: 'desktop/deb-update.js',
  from: '  if (!manual && !shaHex) {',
  to: '  if (false) {',
  expect: ['缺 expectedSha512 必须抛错'],
  run: DEB,
});

// ⑱ main.js 不把 feed 的 sha512 交给 installPlan（期望哈希缺失 → 自动安装抛错/失去 root 复验）
M.mutate({
  name: '⑱ main.js 不再把 feed 的 sha512 传给 installPlan（expectedSha512）',
  file: 'desktop/main.js',
  from: '      expectedSha512: feed.sha512,',
  to: '      expectedSha512: \'\',',
  expect: ['expectedSha512'],
  run: DEB,
});

// ⑲ spawn 不再捕获 stderr（root 侧复验失败原因丢失：退出码 90/91 只剩数字）
M.mutate({
  name: '⑲ spawn 不再捕获 root 侧 stderr（{ stdio: ignore } → 失败原因丢失）',
  file: 'desktop/main.js',
  from: "        child = spawn(plan.cmd, plan.args, { stdio: ['ignore', 'ignore', 'pipe'] });",
  to: "        child = spawn(plan.cmd, plan.args, { stdio: 'ignore' });",
  expect: ['argv 数组'],
  run: DEB,
});

// ─────────────────────────────────────────────────────────────────────────────
// C · M-15：tag 树=main 门禁 + npm tarball 全文件比对
// ─────────────────────────────────────────────────────────────────────────────

// ⑳ tag 门禁去掉 merge-base --is-ancestor（不在 main 上的 tag 也能发）
M.mutate({
  name: '⑳ tag 门禁去掉 merge-base --is-ancestor 断言（不在 main 上的 tag 也放行）',
  file: '.github/workflows/desktop.yml',
  from: '          if ! git merge-base --is-ancestor "$TAG_SHA" origin/main; then\n',
  to: '          if false; then\n',
  expect: ['必须断言 tag commit 是 origin/main 的祖先'],
  run: GATE,
});

// ㉑ tag 门禁 diff 路径漏掉 scripts（发布脚本漂移不算漂移）
M.mutate({
  name: '㉑ tag 门禁的发布路径漏掉 scripts（-- src test packs scripts → -- src test packs）',
  file: '.github/workflows/desktop.yml',
  from: '          if ! git diff --exit-code origin/main.."$TAG_SHA" -- src test packs scripts; then',
  to: '          if ! git diff --exit-code origin/main.."$TAG_SHA" -- src test packs; then',
  expect: ['必须断言 src/test/packs/scripts 在 origin/main 与 tag 之间零差异'],
  run: GATE,
});

// ㉒ tag 门禁不 fetch origin main（拿打包机本地 main 当依据 → 假绿）
M.mutate({
  name: '㉒ tag 门禁不 fetch origin main（拿打包机本地 main 当依据）',
  file: '.github/workflows/desktop.yml',
  from: '          git fetch --no-tags origin main\n',
  to: '\n',
  expect: ['fetch origin main'],
  run: GATE,
});

// ㉓ test job 的 checkout 回到浅克隆（merge-base/diff 无共同祖先 → 门禁假失败）
M.mutate({
  name: '㉓ test job 的 checkout 去掉 fetch-depth: 0（浅克隆下 merge-base/diff 假失败）',
  file: '.github/workflows/desktop.yml',
  from: '          fetch-depth: 0\n',
  to: '\n',
  expect: ['fetch-depth: 0'],
  run: GATE,
});

// ㉔ 全文件比对忽略内容 hash 不一致（只比"文件存在" → 漂移漏网）
M.mutate({
  name: '㉔ compareTarballToTag 忽略内容 hash 差异（只比文件名存在）',
  file: 'scripts/verify-npm-tarball.mjs',
  from: '    if (tarballFiles[rel] !== tagFiles[rel]) {',
  to: '    if (false && tarballFiles[rel] !== tagFiles[rel]) {',
  expect: ['内容不同'],
  run: TGZ,
});

// ㉕ 全文件比对不检查「tag 有、tarball 缺」（缺文件漏网）
M.mutate({
  name: '㉕ compareTarballToTag 不检查 tag 有而 tarball 缺失的文件',
  file: 'scripts/verify-npm-tarball.mjs',
  from: '  for (const rel of gKeys) {\n    if (!Object.prototype.hasOwnProperty.call(tarballFiles, rel)) {',
  to: '  for (const rel of gKeys) {\n    if (false) {',
  expect: ['tag 有、tarball 没有'],
  run: TGZ,
});

// ㉖ 全文件比对不检查 tarball 多出的文件（publish 用脏工作树漏网）
M.mutate({
  name: '㉖ compareTarballToTag 不检查 tarball 多出的文件（publish 用脏工作树漏网）',
  file: 'scripts/verify-npm-tarball.mjs',
  from: '  for (const rel of tKeys) {\n    if (!Object.prototype.hasOwnProperty.call(tagFiles, rel)) {',
  to: '  for (const rel of tKeys) {\n    if (false) {',
  expect: ['tarball 有、tag 没有'],
  run: TGZ,
});

// ㉗ tar 条目重复不报（可疑 tarball / 重放条目漏网）
M.mutate({
  name: '㉗ normalizeTarEntries 不再报重复条目',
  file: 'scripts/verify-npm-tarball.mjs',
  from: '    if (seen.has(rel)) {\n      problems.push(`tar 里出现重复条目：${rel}`);\n      continue;\n    }',
  to: '    if (false) {\n      continue;\n    }',
  expect: ['重复条目必须报问题'],
  run: TGZ,
});

// ㉘ npm 12 的 --json 对象形态不再支持（expected 清单变空 → 假红/失效）
M.mutate({
  name: '㉘ parsePackListJson 不再支持 npm 12 的对象形态输出',
  file: 'scripts/verify-npm-tarball.mjs',
  from: '  const meta = Array.isArray(parsed) ? parsed[0] : parsed && typeof parsed === \'object\' ? Object.values(parsed)[0] : null;',
  to: '  const meta = Array.isArray(parsed) ? parsed[0] : null;',
  expect: ['对象形态'],
  run: TGZ,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
