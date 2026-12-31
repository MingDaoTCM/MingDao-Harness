// 批一百四十八（v0.16.0）：team-orchestration 工作流（C-1 / O-2 小团队并行编排最小可用）的变异守卫。
//
// 对应回归套件：test/team-orchestration.js（17 项）。
//
// 覆盖（本批 36 条）：
//   · 角色数上下限常量（2 / 5）与 normalizeTeamRoles 的 2–5 校验；
//   · 角色名校验（空/非字符串、超 40 字符、trim 后重复）、任务校验（空/非字符串、超 4000 字符）、
//     readOnly 必须为布尔；
//   · buildTeamRolePrompt：只读说明、汇报要求（「只汇报结果与依据，不要向用户提问」）；
//   · runTeam 并行 fan-out（全部角色被调用 / allSettled 不让单角色失败拖垮全队）、
//     description 与 readOnly 透传、汇合保持输入顺序、部分失败 partial 标记、全部失败分支与失败明细；
//   · 单角色输出 ≤6000 / 总输出 ≤24000 截断（runTeam 与 formatTeamResult 两处）、分节标题
//     `## [角色名]`、失败分节标注、头部失败角色名单、「请主代理综合各角色结论」提示；
//   · 参数校验（spawnTask 缺失、maxRoles 收紧 / 非法）；
//   · dispatch('team') 接线（case / runTeamTool 透传 spawnTask）、team schema（name / maxItems /
//     required）与「追加在 TOOLS 末尾（既有索引不变）」；
//   · 只读档边界：team 不得混入 READONLY_TIER_SET（带 schemaTier 只读档不可见、不自动放行）。
//
// 用法：node test/mutate/batch148-team-orchestration.mjs
//      （或经 node test/mutate/run.mjs batch148 --allow-dirty 跑）
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const TEAM = () => M.suite('test/team-orchestration.js');
const SRC = 'src/team-orchestration.js';
const TOOLS = 'src/tools/index.js';

// ── 常量与角色数上下限 ─────────────────────────────────────────────────────
M.mutate({
  name: '① TEAM_MIN_ROLES 改成 3（2 角色正反方核对被误杀）',
  file: SRC,
  from: 'export const TEAM_MIN_ROLES = 2;',
  to: 'export const TEAM_MIN_ROLES = 3;',
  expect: ['TEAM_MIN_ROLES 必须为 2'],
  run: TEAM,
});

M.mutate({
  name: '② TEAM_MAX_ROLES 改成 4（5 角色小团队被误杀）',
  file: SRC,
  from: 'export const TEAM_MAX_ROLES = 5;',
  to: 'export const TEAM_MAX_ROLES = 4;',
  expect: ['TEAM_MAX_ROLES 必须为 5'],
  run: TEAM,
});

M.mutate({
  name: '③ normalizeTeamRoles 不再拒绝 1 个角色（单角色伪装成团队）',
  file: SRC,
  from: '  if (rawRoles.length < TEAM_MIN_ROLES) {',
  to: '  if (rawRoles.length < 1) { // 变异：下限失守',
  expect: ['1 个角色必须被拒绝'],
  run: TEAM,
});

M.mutate({
  name: '④ normalizeTeamRoles 不再拒绝 6 个角色（角色数上限失守）',
  file: SRC,
  from: '  if (rawRoles.length > max) {',
  to: '  if (rawRoles.length > 99) { // 变异：上限失守',
  expect: ['6 个角色必须被拒绝'],
  run: TEAM,
});

// ── 角色字段校验 ───────────────────────────────────────────────────────────
M.mutate({
  name: '⑤ 角色名校验被跳过（空名/非字符串可进入团队）',
  file: SRC,
  from: "    if (typeof entry.name !== 'string' || !entry.name.trim()) {",
  to: '    if (false) { // 变异：跳过角色名校验',
  expect: ['空/非法角色名必须被拒绝'],
  run: TEAM,
});

M.mutate({
  name: '⑥ 角色名长度上限被取消（>40 字符仍通过）',
  file: SRC,
  from: '    if (name.length > TEAM_MAX_ROLE_NAME_CHARS) {',
  to: '    if (false) { // 变异：跳过角色名长度上限',
  expect: ['超过 40 字符的角色名必须被拒绝'],
  run: TEAM,
});

M.mutate({
  name: '⑦ 角色名查重被取消（trim 后重名仍通过）',
  file: SRC,
  from: '    if (seen.has(name)) {',
  to: '    if (false) { // 变异：不查重名',
  expect: ['重复角色名必须被拒绝'],
  run: TEAM,
});

M.mutate({
  name: '⑧ 空任务校验被跳过（空/空白 task 可进入团队）',
  file: SRC,
  from: "    if (typeof entry.task !== 'string' || !entry.task.trim()) {",
  to: '    if (false) { // 变异：跳过空任务校验',
  expect: ['空/非法任务必须被拒绝'],
  run: TEAM,
});

M.mutate({
  name: '⑨ 任务长度上限被取消（>4000 字符仍通过）',
  file: SRC,
  from: '    if (task.length > TEAM_MAX_ROLE_TASK_CHARS) {',
  to: '    if (false) { // 变异：跳过任务长度上限',
  expect: ['超过 4000 字符的任务必须被拒绝'],
  run: TEAM,
});

M.mutate({
  name: '⑩ readOnly 接受非布尔值（类型严格性失守）',
  file: SRC,
  from: "    if (entry.readOnly !== undefined && typeof entry.readOnly !== 'boolean') {",
  to: '    if (false) { // 变异：接受非布尔 readOnly',
  expect: ['非布尔的 readOnly 必须被拒绝'],
  run: TEAM,
});

// ── buildTeamRolePrompt ────────────────────────────────────────────────────
M.mutate({
  name: '⑪ 只读角色的只读限制说明被弱化（只读角色不再被禁止写入/执行/出网）',
  file: SRC,
  from: "    ? '本次为只读角色：只能使用只读工具调研/核对，不得写入文件、执行命令或出网。'",
  to: "    ? '本次为只读角色：可自由读写与执行命令。' // 变异：只读说明被弱化",
  expect: ['不得写入文件、执行命令或出网'],
  run: TEAM,
});

M.mutate({
  name: '⑫ 提示里删掉「只汇报结果与依据，不要向用户提问」',
  file: SRC,
  from: "    '1. 只汇报结果与依据，不要向用户提问；',",
  to: "    '1. 请汇报结果与依据；', // 变异：删除不要向用户提问",
  expect: ['不要向用户提问'],
  run: TEAM,
});

// ── runTeam 并行 fan-out / 汇合 ─────────────────────────────────────────────
M.mutate({
  name: '⑬ 只派发第一个角色（fan-out 不再是全体角色并行）',
  file: SRC,
  from: '  const settled = await Promise.allSettled(\n    roles.map(async (role, i) => {',
  to: '  const settled = await Promise.allSettled(\n    roles.slice(0, 1).map(async (role, i) => { // 变异：只派第一个角色',
  expect: ['所有角色都必须被调用'],
  run: TEAM,
});

M.mutate({
  name: '⑭ Promise.allSettled 退回 Promise.all（单角色失败拖垮整个团队）',
  file: SRC,
  from: '  const settled = await Promise.allSettled(',
  to: '  const settled = await Promise.all(',
  expect: ['乙 角色超时'],
  run: TEAM,
});

M.mutate({
  name: '⑮ spawnTask 的 description 不再带角色名（「团队角色 <name>」约定失效）',
  file: SRC,
  from: "      const raw = await spawnTask(prompt, { description: '团队角色 ' + role.name, readOnly: role.readOnly });",
  to: "      const raw = await spawnTask(prompt, { description: '子任务', readOnly: role.readOnly }); // 变异：description 不再带角色名",
  expect: ['团队角色 <角色名>'],
  run: TEAM,
});

M.mutate({
  name: '⑯ spawnTask 的 readOnly 透传被写死为 false（只读角色变成可写）',
  file: SRC,
  from: "      const raw = await spawnTask(prompt, { description: '团队角色 ' + role.name, readOnly: role.readOnly });",
  to: "      const raw = await spawnTask(prompt, { description: '团队角色 ' + role.name, readOnly: false }); // 变异：只读标记不透传",
  expect: ['readOnly 必须透传给 spawnTask'],
  run: TEAM,
});

M.mutate({
  name: '⑰ 部分失败时 partial 恒 false（主代理/调用方无法识别结果不完整）',
  file: SRC,
  from: '  const partial = summary.failed > 0;',
  to: '  const partial = false; // 变异：部分失败不再标记 partial',
  expect: ['部分失败时 partial 必须为 true'],
  run: TEAM,
});

M.mutate({
  name: '⑱ 全部失败仍走成功分支（ok:false 契约失守）',
  file: SRC,
  from: '  if (summary.succeeded === 0) {',
  to: '  if (false) { // 变异：全部失败仍走成功分支',
  expect: ['全部失败时 ok 必须为 false'],
  run: TEAM,
});

M.mutate({
  name: '⑲ 全部失败的 error 不再列出失败角色与原因',
  file: SRC,
  from: "    const detail = summary.failedRoles.map((f) => `${f.name}（${f.error}）`).join('；');",
  to: "    const detail = ''; // 变异：全部失败不列角色与原因",
  expect: ['全部失败的 error 必须列出失败角色'],
  run: TEAM,
});

// ── 截断 / 聚合输出格式 ─────────────────────────────────────────────────────
M.mutate({
  name: '⑳ runTeam 不再截断单角色输出（>6000 字符原样进入结果）',
  file: SRC,
  from: "      const text = truncateText(raw, TEAM_ROLE_OUTPUT_MAX_CHARS, '角色输出').text;",
  to: "      const text = String(raw ?? ''); // 变异：runTeam 不再截断单角色输出",
  expect: ['单角色输出必须截断到 ≤6000 字符'],
  run: TEAM,
});

M.mutate({
  name: '㉑ 总输出不再截断（>24000 字符原样返回）',
  file: SRC,
  from: "  return truncateText(parts.join('\\n\\n'), TEAM_TOTAL_OUTPUT_MAX_CHARS, '团队结果').text;",
  to: "  return parts.join('\\n\\n'); // 变异：总输出不截断",
  expect: ['总输出必须 ≤24000 字符'],
  run: TEAM,
});

M.mutate({
  name: '㉒ 成功分节标题不再是 Markdown `## [角色名]`（改成 ### 角色名）',
  file: SRC,
  from: "    parts.push(`## [${name}]\\n\\n${tag}${shown}`);",
  to: "    parts.push(`### ${name}\\n\\n${tag}${shown}`); // 变异：分节标题不再是 ## [角色名]",
  expect: ['聚合输出必须按角色分节'],
  run: TEAM,
});

M.mutate({
  name: '㉓ 失败分节不再显式标明「该角色失败」',
  file: SRC,
  from: "      parts.push(`## [${name}]\\n\\n> 该角色失败：${err}`);",
  to: "      parts.push(`## [${name}]\\n\\n${err}`); // 变异：失败分节不再标明失败",
  expect: ['失败角色分节必须显式标明失败'],
  run: TEAM,
});

M.mutate({
  name: '㉔ 聚合输出头部不再点名失败角色（部分失败缺口不可见）',
  file: SRC,
  from: "      sum.failed > 0 ? `⚠ 失败角色：${failedNames}（其结论缺失，不得臆造；综合时请说明缺口）。` : '',",
  to: "      '', // 变异：头部不再点名失败角色",
  expect: ['聚合输出头部必须点名失败角色'],
  run: TEAM,
});

M.mutate({
  name: '㉕ 聚合输出删掉「请主代理综合各角色结论」提示',
  file: SRC,
  from: "      '请主代理综合各角色结论，核对依据与分歧后再作答；不要直接照搬单一角色结论。',",
  to: "      '请主代理核对依据与分歧后再作答；不要直接照搬单一角色结论。', // 变异：删掉综合提示",
  expect: ['请主代理综合各角色结论'],
  run: TEAM,
});

M.mutate({
  name: '㉖ formatTeamResult 不再截断单角色输出（纯函数直测失守）',
  file: SRC,
  from: "    const body = truncateText(r.text ?? '', TEAM_ROLE_OUTPUT_MAX_CHARS, '角色输出').text;",
  to: "    const body = String(r.text ?? ''); // 变异：formatTeamResult 不再截断单角色输出",
  expect: ['formatTeamResult 必须对单角色输出做上限截断并标注'],
  run: TEAM,
});

M.mutate({
  name: '㉗ onEvent 不再发出 team-end 事件（可观测性缺失）',
  file: SRC,
  from: "  emit({ type: 'team-end', total, ok: summary.succeeded > 0, partial, failed: summary.failedRoles.map((f) => f.name), ms: totalMs });",
  to: "  // 变异：不再发出 team-end 事件",
  expect: ['最后事件必须是 team-end'],
  run: TEAM,
});

// ── 参数校验 ───────────────────────────────────────────────────────────────
M.mutate({
  name: '㉘ spawnTask 缺失校验被跳过（返回「全部角色失败」而非清晰错误）',
  file: SRC,
  from: "  if (typeof spawnTask !== 'function') {",
  to: '  if (false) { // 变异：不校验 spawnTask',
  expect: ['spawnTask 缺失时必须给出清晰错误'],
  run: TEAM,
});

M.mutate({
  name: '㉙ runTeam 忽略 maxRoles（无法收紧角色数上限）',
  file: SRC,
  from: '  const normalized = normalizeTeamRoles({ roles: rawRoles }, { maxRoles });',
  to: '  const normalized = normalizeTeamRoles({ roles: rawRoles }); // 变异：忽略 maxRoles',
  expect: ['maxRoles 收紧到 2 时 3 个角色必须被拒绝'],
  run: TEAM,
});

M.mutate({
  name: '㉚ maxRoles 范围校验被跳过（非法 maxRoles 被接受）',
  file: SRC,
  from: '  if (!Number.isInteger(n) || n < TEAM_MIN_ROLES || n > TEAM_MAX_ROLES) {',
  to: '  if (false) { // 变异：不校验 maxRoles 范围',
  expect: ['非法 maxRoles 必须被拒绝'],
  run: TEAM,
});

// ── dispatch 接线 / 工具 schema ─────────────────────────────────────────────
M.mutate({
  name: '㉛ runTeamTool 不再把 ctx.spawnTask 传给 runTeam（team 工具永远派不出角色）',
  file: TOOLS,
  from: '  return runTeam({ roles: args?.roles, spawnTask: ctx.spawnTask });',
  to: '  return runTeam({ roles: args?.roles }); // 变异：不传 spawnTask',
  expect: ['dispatch team 必须返回 ok:true'],
  run: TEAM,
});

M.mutate({
  name: '㉜ dispatch 漏接 case team（team 工具变成未知工具）',
  file: TOOLS,
  from: "    case 'team':\n      return runTeamTool(args, toolCtx);\n",
  to: '',
  expect: ['dispatch team 必须返回 ok:true'],
  run: TEAM,
});

M.mutate({
  name: '㉝ team 工具名被改掉（schema 注册名不再是 team）',
  file: TOOLS,
  from: "      name: 'team',",
  to: "      name: 'team2', // 变异：工具名改掉",
  expect: ['team 必须追加在工具列表末尾'],
  run: TEAM,
});

M.mutate({
  name: '㉞ team schema 的 maxItems 放宽到 9（与 2–5 角色约定不一致）',
  file: TOOLS,
  from: '      maxItems: 5,',
  to: '      maxItems: 9, // 变异：schema 不再限制 5 个角色',
  expect: ['roles.maxItems 必须为 5'],
  run: TEAM,
});

M.mutate({
  name: '㉟ team schema 不再要求 roles 参数',
  file: TOOLS,
  from: "  required: ['roles'],",
  to: '  required: [], // 变异：team schema 不再要求 roles',
  expect: ['team schema 必须要求 roles'],
  run: TEAM,
});

// ── 只读档边界 ─────────────────────────────────────────────────────────────
M.mutate({
  name: '㊱ team 混入 READONLY_TIER_SET（只读档可见集漂移，且与 lead 范围约定冲突）',
  file: 'src/tools-flow.js',
  from: "export const READONLY_TIER_SET = new Set([...READONLY_TOOLS, ...NET_TOOLS, 'todo', 'task']);",
  to: "export const READONLY_TIER_SET = new Set([...READONLY_TOOLS, ...NET_TOOLS, 'todo', 'task', 'team']); // 变异：team 混入只读档",
  expect: ['team 不得加入 READONLY_TIER_SET'],
  run: TEAM,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
