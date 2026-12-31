// 批一百一十三（v0.12.6，审计 H-06 / H-01 / M-11 / MDH-L-004 / M-10）：
// 把本版「发布链 + 依赖门禁 + 变异判定 + 状态机 + 文档」的每一处修复逐个改回缺陷，
// 对应守卫必须当场红，且失败输出里出现 `expect` 关键词。
//
// 覆盖（13 条）：
//   ① postversion 重新加 `--no-verify`（绕过 pre-commit 钩子）→ release-scripts 的行为测试红；
//   ② postversion 重新加 `|| true`（吞掉提交失败）→ 同上；
//   ③ 依赖门禁把**已过期**的例外当有效 → dependency-audit 红；
//   ④ 依赖门禁的 `ok` 恒为 true（未登记公告也放行）→ dependency-audit 红；
//   ⑤ 例外清单不再要求 owner 等必填字段 → dependency-audit 红；
//   ⑥ 变异判定把 `skipWhen` 的跳过算成抓到 → mutate-judge 红；
//   ⑦ 变异判定接受「退出 0 但输出含关键词」为抓到（旧误判）→ mutate-judge 红；
//   ⑧ 变异判定不再把「基线不绿」判为无效（套件本来就红也记抓到）→ mutate-judge 红；
//   ⑨ 状态机允许回退（已验证 → 已发布）→ release-state 红；
//   ⑩ applyTransition 不再追加状态记录（重跑不可区分）→ release-state 红；
//   ⑪ SECURITY.md 当前支持版本退回 0.6.x → release-scripts 文档守卫红；
//   ⑫ ARCHITECTURE.md 模块数退回 94 → release-scripts 文档守卫红；
//   ⑬ README 缓存命中倍率改回 1/10 → release-scripts 文档守卫红。
//
// 用法：node test/mutate/batch113-release-deps-mutation.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const RELEASE_SCRIPTS = () => M.suite('test/release-scripts.js');
const DEP_AUDIT = () => M.suite('test/dependency-audit.js');
const JUDGE = () => M.suite('test/mutate-judge.js');
const STATE = () => M.suite('test/release-state.js');

// ① postversion 绕过钩子
M.mutate({
  name: '① postversion 重新加 --no-verify（绕过 pre-commit 钩子）',
  file: 'package.json',
  from: '&& git commit -m \\"chore: release v$npm_package_version\\"',
  to: '&& git commit -m \\"chore: release v$npm_package_version\\" --no-verify',
  expect: ['postversion 必须因 pre-commit 钩子失败而非零退出'],
  run: RELEASE_SCRIPTS,
});

// ② postversion 吞掉提交失败
M.mutate({
  name: '② postversion 重新加 || true（吞掉提交失败）',
  file: 'package.json',
  from: '&& git commit -m \\"chore: release v$npm_package_version\\"',
  to: '&& git commit -m \\"chore: release v$npm_package_version\\" || true',
  expect: ['postversion 必须因 pre-commit 钩子失败而非零退出'],
  run: RELEASE_SCRIPTS,
});

// ③ 过期例外被放行
M.mutate({
  name: '③ 依赖门禁把已过期例外当有效（到期日失效）',
  file: 'scripts/dependency-audit.mjs',
  from: '      if (isExpired(ex.expires, now)) {',
  to: '      if (false) { // 变异：不检查到期日',
  expect: ['到期例外对应的公告仍在时必须失败（到期）'],
  run: DEP_AUDIT,
});

// ④ 未登记公告被放行
M.mutate({
  name: '④ 依赖门禁 ok 恒为 true（未登记公告也放行）',
  file: 'scripts/dependency-audit.mjs',
  from: '    ok: violations.length === 0,',
  to: '    ok: true, // 变异：忽略 violations',
  expect: ['production 公告未登记必须让门禁失败（未登记不允许通过）'],
  run: DEP_AUDIT,
});

// ⑤ 例外必填字段缺失
M.mutate({
  name: '⑤ 例外清单不再要求 owner 等必填字段',
  file: 'scripts/dependency-audit.mjs',
  from: "export const REQUIRED_EXCEPTION_FIELDS = ['package', 'scope', 'advisories', 'owner', 'expires', 'reachability'];",
  to: "export const REQUIRED_EXCEPTION_FIELDS = ['package', 'scope', 'advisories'];",
  expect: ['缺 owner 必须报错'],
  run: DEP_AUDIT,
});

// ⑥ skipWhen 跳过被算成抓到
M.mutate({
  name: '⑥ 变异判定把 skipWhen 跳过算成抓到（skipped 计入通过）',
  file: 'test/mutate/lib.mjs',
  from: "    return { ok: false, outcome: 'skipped', via: 'skipWhen', skipped: true, baselineOk, why: '平台能力跳过（批次显式声明 skipWhen）' };",
  to: "    return { ok: true, outcome: 'skipped', via: 'skipWhen', skipped: true, baselineOk, why: '平台能力跳过（批次显式声明 skipWhen）' };",
  expect: ['skipWhen 跳过不得计入抓到'],
  run: JUDGE,
});

// ⑦ 退出 0 + 关键词被误判为抓到
M.mutate({
  name: '⑦ 变异判定接受「退出 0 但输出含关键词」为抓到（旧误判回归）',
  file: 'test/mutate/lib.mjs',
  from: '  if (status !== 0) {\n    if (!baseline) {',
  to: '  if (status !== 0 || expect.some((k) => text.includes(k))) {\n    if (!baseline) {',
  expect: ['退出 0 不得因输出含关键词就被算抓到'],
  run: JUDGE,
});

// ⑧ 基线不绿仍归功于变异
M.mutate({
  name: '⑧ 变异判定不再把基线不绿判为无效（套件本来就红也记抓到）',
  file: 'test/mutate/lib.mjs',
  from: '  if (baseline && baseline.status !== 0) {',
  to: '  if (false) { // 变异：忽略未变异基线',
  expect: ['基线红时不得把失败归功于变异'],
  run: JUDGE,
});

// ⑨ 状态机允许回退
M.mutate({
  name: '⑨ 状态机允许回退（已验证 → 已发布）',
  file: 'scripts/release-state.mjs',
  from: '  return ORDER[b] >= ORDER[a];',
  to: '  return true; // 变异：不阻止回退',
  expect: ['applyTransition 必须拒绝回退'],
  run: STATE,
});

// ⑩ 状态变更不再追加记录
M.mutate({
  name: '⑩ applyTransition 不再追加状态记录（重跑不可区分）',
  file: 'scripts/release-state.mjs',
  from: '  if (record.append !== false) next = appendRecord(next, normalized);',
  to: '  if (false) next = appendRecord(next, normalized); // 变异：不追加记录',
  expect: ['第二次推进必须追加第二条记录'],
  run: STATE,
});

// ⑪ SECURITY 支持版本退回 0.6.x
M.mutate({
  name: '⑪ SECURITY.md 当前支持版本退回 0.6.x（M-10 回归）',
  file: 'SECURITY.md',
  // v0.16.0（S-6）：SECURITY.md 支持版本改为 0.16.x；release-scripts 的断言改为同源纯函数
  // checkSecuritySupportedVersion（开发窗口/漂移消息）。重锚当前行与当前断言原文。
  from: '| **0.16.x** (current: **0.16.0**) | Yes |',
  to: '| **0.6.x** (current: **0.6.30**) | Yes |',
  expect: ['SECURITY.md 的当前支持版本必须含 package.json 当前 minor'],
  run: RELEASE_SCRIPTS,
});

// ⑫ ARCHITECTURE 模块数退回 94
M.mutate({
  name: '⑫ ARCHITECTURE.md 模块数退回 94（M-10 回归）',
  file: 'docs/ARCHITECTURE.md',
  from: '本文档覆盖 `src/` 全部 **118** 个模块（`find src -name \'*.js\' | wc -l` = 118）',
  to: '本文档覆盖 `src/` 全部 **94** 个模块（`find src -name \'*.js\' | wc -l` = 94）',
  expect: ['ARCHITECTURE.md 模块数（94）必须等于实际'],
  run: RELEASE_SCRIPTS,
});

// ⑬ README 缓存倍率改回 1/10
M.mutate({
  name: '⑬ README.md 缓存命中倍率改回 1/10（与 1/30 矛盾）',
  file: 'README.md',
  from: '缓存命中价按 `src/models.js` 的定价表为未命中输入价的 **1/30**',
  to: '缓存命中价按 `src/models.js` 的定价表为未命中输入价的 **1/10**',
  expect: ['README.md 缓存命中倍率不得再写 1/10'],
  run: RELEASE_SCRIPTS,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
