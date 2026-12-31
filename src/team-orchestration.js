// 小团队并行编排（v0.16.0，C-1 / O-2 最小可用第一版；路线图阶段 1「3–5 角色小团队」）。
//
// 背景（审计报告 C-1 / O-2）：此前只有单层子代理（`task` 工具）与线性 `schedule` 链，没有
// 「角色分工 → 并行扇出 → 结果汇合」的一等抽象；中医辨证/病历质控等场景需要 3–5 个角色
// （如采集 / 辨证 / 质控）并行独立工作，再由主代理综合。
//
// 本模块是**纯模块 + 依赖注入**（零网络 / 零 electron / 不碰全局）：
//   · `normalizeTeamRoles(args)`：严格校验角色（数量 2–5、name 1–40 字符且唯一、task 非空
//     ≤4000 字符、readOnly 可选布尔），返回 `{ ok, roles, error }`；错误信息可操作。
//   · `buildTeamRolePrompt(role, { index, total })`：构造交给子代理的 **user 提示**（角色名 /
//     序号 / 任务原文 / 汇报要求 / 只读说明）。注意**不是** system：v0.16.0 U-CACHE 起子代理的
//     system 前缀复用主代理原文（见 src/agent-tasks.js 的 spawnTask），这里不替换 system。
//   · `runTeam({ roles, spawnTask, maxRoles?, onEvent? })`：**并行** fan-out（`Promise.allSettled`，
//     每个角色一次 `spawnTask(prompt, { description: '团队角色 ' + name, readOnly })`），汇合
//     fan-in：结果保持输入角色顺序，每角色 `{ name, readOnly, ok, text|error, ms }`。
//     · 全部失败 → `{ ok:false, error }`；
//     · 部分失败 → `{ ok:true, output, data, partial:true }`，output 标明失败角色与缺口；
//     · 全部成功 → `{ ok:true, output, data, partial:false }`；
//     · 每角色输出 ≤6000 字符、总输出 ≤24000 字符，超出保留开头并显式标注截断（原文长度/上限）。
//   · `formatTeamResult(results)`：纯函数，供单测与 runTeam 共用（输出含 `## [角色名]` 分节与
//     「请主代理综合各角色结论」提示）。
//
// 明确的边界（诚实列入遗留，未在本版实现）：
//   · 不做 DAG / 角色间依赖或消息传递：所有角色同一批并行，彼此不等待、不通信；
//   · 不做跨轮角色持久记忆：每次 team 调用都是全新子代理上下文（子代理隔离由 spawnTask 负责）；
//   · 不新增 signal/abort 参数：沿用 spawnTask 现有的父子看门狗与父回合进度继承（v0.6.13）；
//   · 不做审批自动放行：`team` 是追加在 TOOLS 末尾的普通内置工具（非只读工具），外层
//     `permission.check('team', args)` 照常走权限引擎（ask 询问 / auto 放行 / readonly 询问或非交互拒绝）；
//     各子代理内部工具调用继续各自过权限（只读角色用 readonly-noask 子权限；可写角色走父
//     permission.check，标签「（子任务）」）。只读档（schemaTier=true）下 `team` 不可见、也不自动放行
//     （未加入 READONLY_TIER_SET / READONLY_TOOLS）——最小可用版的诚实边界。

/** 最少角色数：2 允许「正反方核对」；文档建议 3–5 角色。 */
export const TEAM_MIN_ROLES = 2;
/** 最多角色数：只做小团队（3–5 角色；不做数百子 Agent 的集群军备竞赛）。 */
export const TEAM_MAX_ROLES = 5;
/** 角色名长度上限（1–40 字符，且必须唯一）。 */
export const TEAM_MAX_ROLE_NAME_CHARS = 40;
/** 单角色任务说明上限（字符；超长请精简或拆分为多个角色）。 */
export const TEAM_MAX_ROLE_TASK_CHARS = 4000;
/** 每角色聚合输出上限（字符；保留开头并标注截断）。 */
export const TEAM_ROLE_OUTPUT_MAX_CHARS = 6000;
/** 团队总输出上限（字符；保留开头并标注截断）。 */
export const TEAM_TOTAL_OUTPUT_MAX_CHARS = 24000;
/** 失败原因上限（字符；避免异常堆栈把结果撑爆）。 */
export const TEAM_ROLE_ERROR_MAX_CHARS = 2000;

/**
 * @typedef {{ name: string, task: string, readOnly: boolean }} TeamRole
 * @typedef {{ name: string, readOnly: boolean, ok: boolean, text?: string, error?: string, ms: number }} TeamRoleResult
 * @typedef {{ type: string, [key: string]: any }} TeamEvent
 * @typedef {(prompt: string, opts?: { description?: string, readOnly?: boolean }) => any} TeamSpawnTask
 */

/**
 * 截断文本：保留开头，并在末尾显式标注原文长度与上限。
 * @param {any} value
 * @param {number} maxChars
 * @param {string} label
 * @returns {{ text: string, truncated: boolean }}
 */
function truncateText(value, maxChars, label) {
  const raw = typeof value === 'string' ? value : String(value ?? '');
  if (!(Number.isFinite(maxChars) && maxChars > 0) || raw.length <= maxChars) {
    return { text: raw, truncated: false };
  }
  const marker = `\n…[${label}已截断：原文共 ${raw.length} 字符，上限 ${maxChars} 字符]`;
  const keep = Math.max(0, maxChars - marker.length);
  if (keep <= 0) return { text: raw.slice(0, maxChars), truncated: true };
  return { text: raw.slice(0, keep) + marker, truncated: true };
}

/**
 * 解析可选的 maxRoles 覆盖（只能收紧，不能突破 TEAM_MAX_ROLES）。
 * @param {any} maxRoles
 * @returns {{ ok: boolean, max: number, error: string | null }}
 */
function resolveMaxRoles(maxRoles) {
  if (maxRoles === undefined || maxRoles === null) return { ok: true, max: TEAM_MAX_ROLES, error: null };
  const n = Number(maxRoles);
  if (!Number.isInteger(n) || n < TEAM_MIN_ROLES || n > TEAM_MAX_ROLES) {
    return {
      ok: false,
      max: TEAM_MAX_ROLES,
      error: `maxRoles 必须是 ${TEAM_MIN_ROLES}–${TEAM_MAX_ROLES} 的整数（当前：${String(maxRoles)}）。`,
    };
  }
  return { ok: true, max: n, error: null };
}

/**
 * 校验并归一化团队成员角色。
 *
 * 单一清晰 schema（不接受别名）：
 *   `{ roles: [{ name, task, readOnly? }] }`
 *   · 数量必须 2–5（maxRoles 可进一步收紧）；
 *   · name：必填字符串，trim 后 1–40 字符，且同一团队内唯一；
 *   · task：必填非空字符串，trim 后 ≤4000 字符；
 *   · readOnly：可选布尔（省略=false）；非布尔直接拒绝，不做隐式转换。
 *
 * @param {any} args
 * @param {{ maxRoles?: any }} [opts]
 * @returns {{ ok: boolean, roles: TeamRole[], error: string | null }}
 */
export function normalizeTeamRoles(args, opts = {}) {
  const maxRes = resolveMaxRoles(opts?.maxRoles);
  if (!maxRes.ok) return { ok: false, roles: [], error: maxRes.error };
  const max = maxRes.max;
  const rawRoles = args && typeof args === 'object' && !Array.isArray(args) ? args.roles : undefined;
  if (!Array.isArray(rawRoles)) {
    return {
      ok: false,
      roles: [],
      error: `team 需要 roles 数组（[{ name, task, readOnly? }]），${TEAM_MIN_ROLES}–${max} 个角色。`,
    };
  }
  if (rawRoles.length < TEAM_MIN_ROLES) {
    return {
      ok: false,
      roles: [],
      error: `团队角色数至少 ${TEAM_MIN_ROLES} 个（当前 ${rawRoles.length} 个）；建议 ${TEAM_MIN_ROLES}–${TEAM_MAX_ROLES} 个角色，${TEAM_MIN_ROLES} 个适合正反方核对。`,
    };
  }
  if (rawRoles.length > max) {
    return {
      ok: false,
      roles: [],
      error: `团队角色数最多 ${max} 个（当前 ${rawRoles.length} 个）；请合并职责，或分成多轮 team 调用。`,
    };
  }
  /** @type {TeamRole[]} */
  const roles = [];
  /** @type {Map<string, number>} */
  const seen = new Map();
  for (let i = 0; i < rawRoles.length; i++) {
    const entry = rawRoles[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, roles: [], error: `roles[${i}] 必须是对象 { name, task, readOnly? }。` };
    }
    if (typeof entry.name !== 'string' || !entry.name.trim()) {
      return {
        ok: false,
        roles: [],
        error: `roles[${i}].name 必填：1–${TEAM_MAX_ROLE_NAME_CHARS} 个字符的角色名（唯一），如「采集」「辨证」「质控」。`,
      };
    }
    const name = entry.name.trim();
    if (name.length > TEAM_MAX_ROLE_NAME_CHARS) {
      return {
        ok: false,
        roles: [],
        error: `roles[${i}].name 过长（${name.length} 字符，上限 ${TEAM_MAX_ROLE_NAME_CHARS}）；请用简短角色名。`,
      };
    }
    if (seen.has(name)) {
      const first = (seen.get(name) ?? 0) + 1;
      return {
        ok: false,
        roles: [],
        error: `角色名重复：「${name}」（第 ${first} 个与第 ${i + 1} 个角色）；角色名必须唯一，便于汇合时区分结论。`,
      };
    }
    seen.set(name, i);
    if (typeof entry.task !== 'string' || !entry.task.trim()) {
      return { ok: false, roles: [], error: `roles[${i}].task 必填：非空字符串（角色「${name}」的完整任务说明）。` };
    }
    const task = entry.task.trim();
    if (task.length > TEAM_MAX_ROLE_TASK_CHARS) {
      return {
        ok: false,
        roles: [],
        error: `roles[${i}].task 过长（${task.length} 字符，上限 ${TEAM_MAX_ROLE_TASK_CHARS}）；请精简任务说明或拆分为多个角色。`,
      };
    }
    if (entry.readOnly !== undefined && typeof entry.readOnly !== 'boolean') {
      return {
        ok: false,
        roles: [],
        error: `roles[${i}].readOnly 必须是布尔值（true=只读角色，false 或省略=可写角色）。`,
      };
    }
    roles.push({ name, task, readOnly: entry.readOnly === true });
  }
  return { ok: true, roles, error: null };
}

/**
 * 构造交给某个团队角色的 **user 提示**（不含 system——system 前缀由 spawnTask 复用主代理原文）。
 * 内容：角色名/序号/任务原文/「只汇报结果与依据，不要向用户提问」/「你是团队一员」；只读角色附只读说明。
 * @param {TeamRole} role
 * @param {{ index: number, total: number }} [meta]
 * @returns {string}
 */
export function buildTeamRolePrompt(role, meta = { index: 1, total: 1 }) {
  const name = String(role?.name ?? '');
  const task = String(role?.task ?? '');
  const index = Number(meta?.index) > 0 ? Number(meta.index) : 1;
  const total = Number(meta?.total) > 0 ? Number(meta.total) : 1;
  const readOnly = role?.readOnly === true;
  const roleScope = readOnly
    ? '本次为只读角色：只能使用只读工具调研/核对，不得写入文件、执行命令或出网。'
    : '本次为可写角色：如需修改文件或执行命令，仍受主代理的权限与领域约束，请谨慎操作并如实汇报。';
  const lines = [
    `你是团队一员（第 ${index}/${total} 名角色：${name}）。`,
    '团队正在并行分工完成同一项任务：你只负责自己的分工，不要等待或代替其他角色。',
    roleScope,
    '',
    '你的任务：',
    '<team_role_task>',
    task,
    '</team_role_task>',
    '',
    '汇报要求：',
    '1. 只汇报结果与依据，不要向用户提问；',
    '2. 结论先行，列出关键依据（文件路径/命令/数据）与风险、未决项；',
    '3. 只对自己的角色负责，不臆测其他角色的结论；',
    `4. 汇报尽量精炼（≤${TEAM_ROLE_OUTPUT_MAX_CHARS} 字符），超出会被截断。`,
  ];
  return lines.join('\n');
}

/**
 * 汇总角色结果（纯函数）：成功/失败计数、失败角色及原因、各角色耗时之和。
 * @param {any} results
 * @returns {{ total: number, succeeded: number, failed: number, failedRoles: { name: string, error: string }[], sumMs: number }}
 */
export function summarizeTeamResult(results) {
  const list = Array.isArray(results) ? results : [];
  /** @type {{ name: string, error: string }[]} */
  const failedRoles = [];
  let succeeded = 0;
  let sumMs = 0;
  for (const r of list) {
    if (r && r.ok === true) succeeded += 1;
    else failedRoles.push({ name: String(r?.name ?? '未命名角色'), error: String(r?.error ?? '未知错误') });
    const m = Number(r?.ms);
    if (Number.isFinite(m) && m > 0) sumMs += m;
  }
  return { total: list.length, succeeded, failed: list.length - succeeded, failedRoles, sumMs };
}

/**
 * 把角色结果格式化成给主代理的聚合输出（纯函数；不修改入参）。
 *
 * 语义：
 *   · 顶部给出成功/失败计数、失败角色名单与「请主代理综合各角色结论」提示（**放在开头**，
 *     这样总输出被截断时关键提示仍保留）；
 *   · 每个角色一个 `## [角色名]` 分节（保持入参顺序）；失败角色在分节内写明失败原因；
 *   · 每角色正文 ≤6000 字符、总输出 ≤24000 字符，超出保留开头并显式标注截断。
 *
 * @param {any} results
 * @returns {string}
 */
export function formatTeamResult(results) {
  const list = Array.isArray(results) ? results : [];
  const sum = summarizeTeamResult(list);
  const failedNames = sum.failedRoles.map((f) => `「${f.name}」`).join('、');
  const parts = [
    [
      `【团队并行结果】共 ${sum.total} 个角色：成功 ${sum.succeeded} 个，失败 ${sum.failed} 个。`,
      sum.failed > 0 ? `⚠ 失败角色：${failedNames}（其结论缺失，不得臆造；综合时请说明缺口）。` : '',
      '请主代理综合各角色结论，核对依据与分歧后再作答；不要直接照搬单一角色结论。',
    ]
      .filter(Boolean)
      .join('\n'),
  ];
  for (const r of list) {
    if (!r || r.ok !== true) {
      const name = String(r?.name ?? '未命名角色');
      const err = truncateText(r?.error ?? '未知错误', TEAM_ROLE_ERROR_MAX_CHARS, '失败原因').text;
      parts.push(`## [${name}]\n\n> 该角色失败：${err}`);
      continue;
    }
    const name = String(r.name ?? '未命名角色');
    const body = truncateText(r.text ?? '', TEAM_ROLE_OUTPUT_MAX_CHARS, '角色输出').text;
    const shown = body.trim() ? body : '（该角色未返回内容）';
    const tag = r.readOnly === true ? '（只读角色）\n\n' : '';
    parts.push(`## [${name}]\n\n${tag}${shown}`);
  }
  return truncateText(parts.join('\n\n'), TEAM_TOTAL_OUTPUT_MAX_CHARS, '团队结果').text;
}

/**
 * 并行执行一个小团队：fan-out（每个角色一次 spawnTask）→ fan-in（按输入顺序汇合）。
 *
 * @param {{
 *   roles?: any,
 *   spawnTask?: TeamSpawnTask | any,
 *   maxRoles?: any,
 *   onEvent?: (ev: TeamEvent) => any,
 * }} input
 * @returns {Promise<{ ok: boolean, output?: string, data?: any, partial?: boolean, error?: string }>}
 */
export async function runTeam(input) {
  const req = /** @type {any} */ (input && typeof input === 'object' ? input : {});
  const rawRoles = req.roles;
  const spawnTask = req.spawnTask;
  const maxRoles = req.maxRoles;
  const onEvent = req.onEvent;
  if (typeof spawnTask !== 'function') {
    return { ok: false, error: '当前环境不支持子代理（spawnTask 不可用），无法派发团队角色。' };
  }
  const normalized = normalizeTeamRoles({ roles: rawRoles }, { maxRoles });
  if (!normalized.ok) return { ok: false, error: normalized.error ?? '团队角色参数非法。' };
  const roles = normalized.roles;
  const total = roles.length;
  /** @param {TeamEvent} ev */
  const emit = (ev) => {
    if (typeof onEvent !== 'function') return;
    try {
      const r = onEvent(ev);
      if (r && typeof r.then === 'function') r.then(() => {}, () => {});
    } catch {
      /* onEvent 只是可观测钩子：回调抛错绝不能影响团队执行 */
    }
  };
  const startedAt = Date.now();
  const starts = roles.map(() => Date.now());
  emit({ type: 'team-start', total, names: roles.map((r) => r.name) });
  // 关键：Promise.allSettled 一轮同时发起全部角色（并行 fan-out）；单个角色失败不拖垮其他角色。
  const settled = await Promise.allSettled(
    roles.map(async (role, i) => {
      emit({ type: 'role-start', name: role.name, index: i + 1, total, readOnly: role.readOnly });
      const prompt = buildTeamRolePrompt(role, { index: i + 1, total });
      const raw = await spawnTask(prompt, { description: '团队角色 ' + role.name, readOnly: role.readOnly });
      const text = truncateText(raw, TEAM_ROLE_OUTPUT_MAX_CHARS, '角色输出').text;
      /** @type {TeamRoleResult} */
      const result = { name: role.name, readOnly: role.readOnly, ok: true, text, ms: Math.max(0, Date.now() - starts[i]) };
      return result;
    })
  );
  /** @type {TeamRoleResult[]} */
  const results = settled.map((s, i) => {
    const role = roles[i];
    if (s.status === 'fulfilled') {
      const r = s.value;
      emit({ type: 'role-end', name: r.name, index: i + 1, total, ok: true, ms: r.ms });
      return r;
    }
    const reason = /** @type {any} */ (s.reason);
    const error = truncateText(reason?.message ?? reason ?? '未知错误', TEAM_ROLE_ERROR_MAX_CHARS, '失败原因').text;
    const ms = Math.max(0, Date.now() - starts[i]);
    /** @type {TeamRoleResult} */
    const failed = { name: role.name, readOnly: role.readOnly, ok: false, error, ms };
    emit({ type: 'role-end', name: role.name, index: i + 1, total, ok: false, error, ms });
    return failed;
  });
  const summary = summarizeTeamResult(results);
  const totalMs = Date.now() - startedAt;
  /** @type {any} */
  const data = {
    results,
    total: summary.total,
    succeeded: summary.succeeded,
    failed: summary.failed,
    failedRoles: summary.failedRoles,
    sumMs: summary.sumMs,
    totalMs,
    caps: { roleOutput: TEAM_ROLE_OUTPUT_MAX_CHARS, totalOutput: TEAM_TOTAL_OUTPUT_MAX_CHARS },
  };
  const partial = summary.failed > 0;
  emit({ type: 'team-end', total, ok: summary.succeeded > 0, partial, failed: summary.failedRoles.map((f) => f.name), ms: totalMs });
  if (summary.succeeded === 0) {
    const detail = summary.failedRoles.map((f) => `${f.name}（${f.error}）`).join('；');
    const error = truncateText(`团队全部角色失败（${summary.total} 个）：${detail}`, TEAM_TOTAL_OUTPUT_MAX_CHARS, '错误信息').text;
    return { ok: false, error, data };
  }
  const output = formatTeamResult(results);
  return { ok: true, output, data, partial };
}
