// 批一百一十八（v0.13.0，审计 M-02 报告1：/api/schedule 的 permission:"auto" 提权）。
//
// 对应回归套件：test/schedule-permission.js（18 项：纯函数闸门 / 无令牌 403 / 有令牌与基线 auto 放行 /
// 非法枚举 400 / 任务记录来源与授权依据 / worker 端复核 / schedule 模型层校验）。
// 每条都把修复改回缺陷，套件必须当场红；expect 是失败断言原文里的关键词。
//
// 覆盖：
//   ① route 不再拦 auto（把闸门 if 改 false）
//   ② resolveExplicitPermission 不再豁免「基线本来就是 auto」
//   ③ resolveExplicitPermission 不再豁免「有访问令牌」
//   ④ resolveExplicitPermission 无令牌也放行 auto
//   ⑤ route 不校验 permission 枚举（非法值不再带 INVALID_PERMISSION 400）
//   ⑥ schedule 模型层不校验 permission 枚举（CLI/直接 API 可写入非法值）
//   ⑦ worker 端不复核来源（auto 一律放行）
//   ⑧ worker 端忽略 token 授权
//   ⑨ worker 端忽略当前 config 基线 auto
//   ⑩ 任务记录不写 permissionGrant（worker 无法区分 token 授权）
//   ⑪ 任务记录把来源一律标 cli（Web 创建的任务被当成本机 CLI 信任）
//   ⑫ 基线 auto 的授权依据误记成 token
//   ⑬ worker 缺省来源按不可信处理（会打断 CLI `run-worker --permission auto`，ledger-source ⑦）
//   ⑭ route 不把 permission/来源传给调度任务（落盘任务丢失权限）
//
// 用法：node test/mutate/batch118-schedule-perm.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const SCHEDPERM = () => M.suite('test/schedule-permission.js');
const ROUTE = 'src/web/routes/domains/schedule.js';
const GATE = 'src/web/permission-gate.js';
const SCHED = 'src/schedule.js';
const WORKER = 'src/tasks/worker.js';

// ① 路由不再拦 auto：无令牌 POST action=add permission=auto 变成 200（M-02 原缺陷）。
M.mutate({
  name: '① /api/schedule 路由不再拦请求体 auto（闸门失效）',
  file: ROUTE,
  from: '          if (!gate.allowed) {',
  to: '          if (false) { // 变异：不拦请求体 auto',
  expect: ['add auto 必须 403'],
  run: SCHEDPERM,
});

// ② 纯函数不再豁免「config 基线本来就是 auto」：用户写进文件的 auto 也被拒（过严 → 旧契约回归）。
M.mutate({
  name: '② 提权闸门不再豁免「config 基线本来就是 auto」',
  file: GATE,
  from: "  if ((permissionModeOf(baselineMode) ?? 'ask') === 'auto') return { allowed: true, mode, code: null, reason: null };",
  to: '  // 变异：基线 auto 不再豁免（无令牌一律要求令牌）',
  expect: ['config 基线已 auto 时请求体 auto 不算提权'],
  run: SCHEDPERM,
});

// ③ 纯函数不再豁免「有访问令牌」：有令牌的 auto 也被拒（过严）。
M.mutate({
  name: '③ 提权闸门不再豁免「有访问令牌」',
  file: GATE,
  from: '  if (authEnabled === true) return { allowed: true, mode, code: null, reason: null };',
  to: '  // 变异：有令牌也不放行',
  expect: ['有令牌时 auto 应允许'],
  run: SCHEDPERM,
});

// ④ 纯函数无令牌也放行 auto：M-02 的原始缺陷形态（闸门形同虚设）。
M.mutate({
  name: '④ 提权闸门无令牌也放行 auto（allowed 恒 true）',
  file: GATE,
  from: ['  return {', '    allowed: false,', '    mode,'].join('\n'),
  to: ['  return {', '    allowed: true, // 变异：无令牌也放行', '    mode,'].join('\n'),
  expect: ['add auto 必须 403'],
  run: SCHEDPERM,
});

// ⑤ 路由不校验枚举：'root' 之类会落进模型层报错（400 但缺 INVALID_PERMISSION 错误码），对象形态也一样。
M.mutate({
  name: '⑤ 路由不校验 permission 枚举（非法值不再返回 INVALID_PERMISSION）',
  file: ROUTE,
  from: "        const explicitPermission = hasExplicitPerm && ['ask', 'auto', 'readonly'].includes(String(permRaw)) ? String(permRaw) : null;",
  to: '        const explicitPermission = hasExplicitPerm ? String(permRaw) : null; // 变异：不校验枚举',
  expect: ['INVALID_PERMISSION'],
  run: SCHEDPERM,
});

// ⑥ schedule 模型层不校验枚举：CLI / 直接 addSchedule 可把非法 permission 落盘。
M.mutate({
  name: '⑥ addSchedule 模型层不校验 permission 枚举（非法值照落盘）',
  file: SCHED,
  from: "  if (permission != null && permission !== '' && !['ask', 'auto', 'readonly'].includes(permissionMode)) {",
  to: '  if (false) { // 变异：模型层不校验 permission 枚举',
  expect: ['非法 permission 必须被模型层拒绝'],
  run: SCHEDPERM,
});

// ⑦ worker 端不复核来源：webui / legacy 的 auto 一律放行（M-02 的 worker 侧原缺陷）。
M.mutate({
  name: '⑦ worker 端不复核 auto 来源（autoAllowed 恒 true）',
  file: WORKER,
  from: "    const autoAllowed = origin === 'cli' || String(permissionGrant || '') === 'token' || cfgMode === 'auto';",
  to: '    const autoAllowed = true; // 变异：worker 端不复核来源，auto 一律放行',
  expect: ['来源的 auto 无令牌时必须降级只读'],
  run: SCHEDPERM,
});

// ⑧ worker 端忽略 token 授权：有令牌创建的 auto 任务执行时被降级 readonly。
M.mutate({
  name: '⑧ worker 端忽略 token 授权（有令牌的 auto 也被降级）',
  file: WORKER,
  from: "    const autoAllowed = origin === 'cli' || String(permissionGrant || '') === 'token' || cfgMode === 'auto';",
  to: "    const autoAllowed = origin === 'cli' || cfgMode === 'auto'; // 变异：忽略 token 授权",
  expect: ['token 授权应放行'],
  run: SCHEDPERM,
});

// ⑨ worker 端忽略当前 config 基线 auto：基线仍 auto 时也降级（过严 / 旧契约回归）。
M.mutate({
  name: '⑨ worker 端忽略当前 config 基线 auto（基线 auto 也被降级）',
  file: WORKER,
  from: "    const autoAllowed = origin === 'cli' || String(permissionGrant || '') === 'token' || cfgMode === 'auto';",
  to: "    const autoAllowed = origin === 'cli' || String(permissionGrant || '') === 'token'; // 变异：忽略当前基线 auto",
  expect: ['当前基线 auto 应放行'],
  run: SCHEDPERM,
});

// ⑩ 任务记录不写 permissionGrant：token 授权在 worker 端无从复核 → auto 被降级。
M.mutate({
  name: '⑩ 调度任务不记录 permissionGrant（worker 无法区分 token 授权）',
  file: SCHED,
  from: "    permissionGrant: permissionMode === 'auto' ? String(permissionGrant || '') || null : null,",
  to: '    permissionGrant: null, // 变异：不记录授权依据',
  expect: ['授权依据须记 token'],
  run: SCHEDPERM,
});

// ⑪ 任务来源一律标成 cli：Web 创建的 readonly 任务被冒称 CLI 可信来源（来源字段失真，worker 复核被绕过）。
M.mutate({
  name: '⑪ 调度任务来源一律标 cli（Web 创建的权限被当成本机 CLI 信任）',
  file: SCHED,
  from: "    permissionOrigin: permission ? String(permissionOrigin || 'cli') : null,",
  to: "    permissionOrigin: permission ? 'cli' : null, // 变异：所有任务都标成可信 cli",
  expect: ['Web 创建的任务来源必须记 webui'],
  run: SCHEDPERM,
});

// ⑫ 基线 auto 的授权依据误记成 token：worker 端在基线改回 ask 后会误信旧任务。
M.mutate({
  name: '⑫ 基线 auto 的授权依据误记成 token（基线失效后旧 job 仍被放行）',
  file: ROUTE,
  from: "        const permissionGrant = explicitPermission === 'auto' ? (authEnabled === true ? 'token' : 'config-baseline') : null;",
  to: "        const permissionGrant = explicitPermission === 'auto' ? 'token' : null; // 变异：基线授权也记成 token",
  expect: ['授权依据须记 config-baseline'],
  run: SCHEDPERM,
});

// ⑬ worker 缺省来源按不可信处理：直接 `run-worker --permission auto`（CLI / ledger-source ⑦）被降级。
M.mutate({
  name: '⑬ worker 缺省来源不可信（打断 CLI run-worker --permission auto）',
  file: WORKER,
  from: "  const origin = String(permissionOrigin || 'cli');",
  to: "  const origin = String(permissionOrigin || 'legacy'); // 变异：缺省来源按不可信处理",
  expect: ['缺省来源（null）按 CLI 直连放行'],
  run: SCHEDPERM,
});

// ⑭ 路由不把 permission / 来源传给调度任务：显式 readonly 也落盘成 null（收紧被吃掉）。
M.mutate({
  name: '⑭ 路由不把 permission/来源传给调度任务（显式收紧丢失）',
  file: ROUTE,
  from: [
    '        schedulePermOpts = explicitPermission',
    "          ? { permission: explicitPermission, permissionOrigin: 'webui', permissionGrant }",
    '          : {};',
  ].join('\n'),
  to: '        schedulePermOpts = {}; // 变异：不把 permission/来源传给调度任务',
  expect: ['落盘 permission 必须是 readonly'],
  run: SCHEDPERM,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
