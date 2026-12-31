// v0.16.0 C-1/O-2 回归：小团队并行编排（team 工具 + src/team-orchestration.js）。
//
// 覆盖（路线图阶段 1「3–5 角色小团队并行编排 + 约束校验」最小可用第一版）：
//   ① 常量与角色校验：2–5 角色、name 1–40 且唯一、task 非空 ≤4000、readOnly 可选布尔、非数组拒绝；
//   ② buildTeamRolePrompt：角色名/序号/任务原文/「你是团队一员」/「只汇报结果与依据，不要向用户提问」/
//      只读角色附加只读说明（不替换 system——system 前缀由 spawnTask 复用主代理原文）；
//   ③ runTeam：**并行** fan-out（假 spawnTask 延迟 + 并发计数 + 总耗时 < 各角色耗时之和）、
//      每个角色恰好一次、description/readOnly 透传、汇合保持输入顺序；
//      成功聚合（## [角色名] 分节 + 「请主代理综合各角色结论」）；
//      部分失败（ok:true + partial:true + 标明失败角色与原因）；全部失败（ok:false + error）；
//      单角色输出 ≤6000 / 总输出 ≤24000 截断并显式标注；onEvent 可选可观测且回调抛错不影响结果；
//   ④ dispatch('team') 接线（最小内核 ctx 含 spawnTask；无 spawnTask 返回清晰错误；task 既有行为不变）；
//   ⑤ 工具 schema：team 追加在 TOOLS 末尾（既有 read..fetch 索引 0–12 不变）、参数合法、可剥描述；
//   ⑥ 只读档边界：team 不在 READONLY_TIER_SET / READONLY_TOOLS（schemaTier 只读档不可见、不自动放行），
//      权限判定与 task 一致地走 permission 引擎（readonly 模式不自动放行）。
//
// 零外部依赖：不触网、不调用真实子代理/模型（全部假 spawnTask）；运行：node test/team-orchestration.js

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);

const TEAM = await load('team-orchestration.js');
const TOOLS = await load('tools/index.js');
const { READONLY_TIER_SET, visibleToolsFor } = await load('tools-flow.js');
const { evaluatePermission } = await load('permissions.js');

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
const failures = [];
async function t(/** @type {string} */ name, /** @type {() => any} */ fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push(name);
    console.error(`  ✗ ${name}\n    ${String(/** @type {any} */ (err)?.stack || err)}`);
  }
}

/** @param {number} n */
const makeRoles = (n) => Array.from({ length: n }, (_, i) => ({ name: `角色${i + 1}`, task: `任务${i + 1}` }));

// ── ① 常量 ────────────────────────────────────────────────────────────────
await t('常量：TEAM_MIN_ROLES=2 / TEAM_MAX_ROLES=5 / 任务与聚合上限', () => {
  assert.equal(TEAM.TEAM_MIN_ROLES, 2, 'TEAM_MIN_ROLES 必须为 2（允许正反方核对两角色）');
  assert.equal(TEAM.TEAM_MAX_ROLES, 5, 'TEAM_MAX_ROLES 必须为 5（小团队上限）');
  assert.equal(TEAM.TEAM_MAX_ROLE_NAME_CHARS, 40, '角色名上限必须为 40 字符');
  assert.equal(TEAM.TEAM_MAX_ROLE_TASK_CHARS, 4000, '单角色任务上限必须为 4000 字符');
  assert.equal(TEAM.TEAM_ROLE_OUTPUT_MAX_CHARS, 6000, '每角色输出上限必须为 6000 字符');
  assert.equal(TEAM.TEAM_TOTAL_OUTPUT_MAX_CHARS, 24000, '团队总输出上限必须为 24000 字符');
});

// ── ② normalizeTeamRoles ──────────────────────────────────────────────────
await t('normalizeTeamRoles：2 个与 5 个角色通过并归一化（trim / readOnly 默认 false）', () => {
  const two = TEAM.normalizeTeamRoles({
    roles: [
      { name: ' 正方 ', task: ' 支持方案 A ', readOnly: true },
      { name: '反方', task: '反驳方案 A' },
    ],
  });
  assert.equal(two.ok, true, '2 个角色必须通过校验');
  assert.equal(two.error, null, '通过校验时 error 必须为 null');
  assert.deepEqual(
    two.roles,
    [
      { name: '正方', task: '支持方案 A', readOnly: true },
      { name: '反方', task: '反驳方案 A', readOnly: false },
    ],
    'roles 必须 trim 并归一化 readOnly 默认 false'
  );
  const five = TEAM.normalizeTeamRoles({ roles: makeRoles(5) });
  assert.equal(five.ok, true, '5 个角色必须通过校验');
  assert.equal(five.roles.length, 5, '5 个角色归一化后应保留 5 项');
});

await t('normalizeTeamRoles：1 个 / 6 个 / 非数组必须拒绝且错误可操作', () => {
  const one = TEAM.normalizeTeamRoles({ roles: [{ name: '甲', task: 'a' }] });
  assert.equal(one.ok, false, '1 个角色必须被拒绝');
  assert.ok(/至少 2 个/.test(String(one.error)), '1 个角色的错误必须可操作（提示至少 2 个）');
  const six = TEAM.normalizeTeamRoles({ roles: makeRoles(6) });
  assert.equal(six.ok, false, '6 个角色必须被拒绝');
  assert.ok(/最多 5 个/.test(String(six.error)), '6 个角色的错误必须提示上限 5 个');
  for (const bad of [undefined, null, {}, { roles: 'x' }, { roles: 3 }, { roles: [] }, [{ name: '甲', task: 'a' }]]) {
    const r = TEAM.normalizeTeamRoles(bad);
    assert.equal(r.ok, false, `非数组/缺 roles 必须被拒绝：${String(JSON.stringify(bad))}`);
    assert.equal(typeof r.error, 'string', '拒绝时必须给出可操作 error 字符串');
    assert.ok(String(r.error).length > 0, '拒绝时 error 不得为空');
  }
});

await t('normalizeTeamRoles：重复名 / 空名 / 超长名 / 空任务 / 超长任务 / 非布尔 readOnly 必须拒绝', () => {
  const dup = TEAM.normalizeTeamRoles({
    roles: [
      { name: '审查', task: 'a' },
      { name: ' 审查 ', task: 'b' },
    ],
  });
  assert.equal(dup.ok, false, '重复角色名必须被拒绝（trim 后比较）');
  assert.ok(/重复/.test(String(dup.error)), '重复角色名错误应说明重复');
  for (const name of ['', '   ', 42, null]) {
    const r = TEAM.normalizeTeamRoles({
      roles: [
        { name, task: 'x' },
        { name: '乙', task: 'y' },
      ],
    });
    assert.equal(r.ok, false, `空/非法角色名必须被拒绝：${String(name)}`);
  }
  const longName = TEAM.normalizeTeamRoles({
    roles: [
      { name: 'x'.repeat(41), task: 'a' },
      { name: '乙', task: 'b' },
    ],
  });
  assert.equal(longName.ok, false, '超过 40 字符的角色名必须被拒绝');
  for (const task of ['', '   ', 42, null]) {
    const r = TEAM.normalizeTeamRoles({
      roles: [
        { name: '甲', task },
        { name: '乙', task: 'b' },
      ],
    });
    assert.equal(r.ok, false, `空/非法任务必须被拒绝：${String(task)}`);
  }
  const longTask = TEAM.normalizeTeamRoles({
    roles: [
      { name: '甲', task: 'x'.repeat(4001) },
      { name: '乙', task: 'b' },
    ],
  });
  assert.equal(longTask.ok, false, '超过 4000 字符的任务必须被拒绝');
  const exactTask = TEAM.normalizeTeamRoles({
    roles: [
      { name: '甲', task: 'x'.repeat(4000) },
      { name: '乙', task: 'b' },
    ],
  });
  assert.equal(exactTask.ok, true, '恰好 4000 字符的任务必须通过（边界包含）');
  const badReadOnly = TEAM.normalizeTeamRoles({
    roles: [
      { name: '甲', task: 'a', readOnly: 'yes' },
      { name: '乙', task: 'b' },
    ],
  });
  assert.equal(badReadOnly.ok, false, '非布尔的 readOnly 必须被拒绝');
});

// ── ③ buildTeamRolePrompt ─────────────────────────────────────────────────
await t('buildTeamRolePrompt：角色名/序号/任务原文/团队与汇报要求/只读说明（不替换 system）', () => {
  const rp = TEAM.buildTeamRolePrompt({ name: '质控', task: '检查处方配伍禁忌', readOnly: true }, { index: 2, total: 3 });
  for (const kw of [
    '质控',
    '2/3',
    '检查处方配伍禁忌',
    '你是团队一员',
    '只汇报结果与依据，不要向用户提问',
    '本次为只读角色',
    '不得写入文件、执行命令或出网',
  ]) {
    assert.ok(rp.includes(kw), `只读角色提示必须包含「${kw}」`);
  }
  const wp = TEAM.buildTeamRolePrompt({ name: '采集', task: '采集十问', readOnly: false }, { index: 1, total: 3 });
  assert.ok(wp.includes('采集') && wp.includes('采集十问') && wp.includes('1/3'), '可写角色提示必须含角色名/任务/序号');
  assert.ok(wp.includes('你是团队一员'), '可写角色提示也必须声明团队身份');
  assert.ok(!wp.includes('本次为只读角色'), '可写角色提示不得含只读说明');
  assert.ok(!wp.includes('system'), '团队提示只是 user 提示，不得替换/包含 system');
});

// ── ④ runTeam：并行 fan-out / 汇合 ────────────────────────────────────────
await t('runTeam：并行 fan-out（所有角色被调用、同时进行、总耗时小于各角色耗时之和）', async () => {
  const roles = [
    { name: '甲', task: '任务甲', readOnly: true },
    { name: '乙', task: '任务乙' },
    { name: '丙', task: '任务丙' },
  ];
  /** @type {{ prompt: string, opts: any }[]} */
  const calls = [];
  let active = 0;
  let maxActive = 0;
  const spawnTask = async (/** @type {string} */ prompt, /** @type {any} */ opts) => {
    calls.push({ prompt, opts });
    active += 1;
    maxActive = Math.max(maxActive, active);
    await sleep(70);
    active -= 1;
    return `结论-${opts.description}`;
  };
  const t0 = Date.now();
  const r = await TEAM.runTeam({ roles, spawnTask });
  const elapsed = Date.now() - t0;
  assert.equal(calls.length, 3, '所有角色都必须被调用（每个角色恰好一次 spawnTask）');
  assert.equal(maxActive, 3, '3 个角色必须并行执行（最大并发应为 3）');
  assert.ok(elapsed < 70 * 3 - 30, `并行总耗时必须小于各角色耗时之和（实际 ${elapsed}ms，串行应 ≥210ms）`);
  assert.equal(r.ok, true, '全部成功时 ok 必须为 true');
  assert.equal(r.partial, false, '全部成功时 partial 必须为 false');
  const byDesc = new Map(calls.map((c) => [c.opts.description, c]));
  assert.ok(
    byDesc.has('团队角色 甲') && byDesc.has('团队角色 乙') && byDesc.has('团队角色 丙'),
    'description 必须是「团队角色 <角色名>」'
  );
  assert.equal(byDesc.get('团队角色 甲').opts.readOnly, true, 'readOnly 必须透传给 spawnTask');
  assert.equal(byDesc.get('团队角色 乙').opts.readOnly, false, '可写角色的 readOnly 必须为 false');
  for (const role of roles) {
    const c = byDesc.get('团队角色 ' + role.name);
    assert.ok(c.prompt.includes(role.name), `角色「${role.name}」的 prompt 必须含角色名`);
    assert.ok(c.prompt.includes(role.task), `角色「${role.name}」的 prompt 必须含任务原文`);
    assert.ok(c.prompt.includes('不要向用户提问'), `角色「${role.name}」的 prompt 必须含「不要向用户提问」`);
  }
  assert.ok(byDesc.get('团队角色 甲').prompt.includes('本次为只读角色'), '只读角色的 prompt 必须附只读说明');
  assert.ok(!byDesc.get('团队角色 乙').prompt.includes('本次为只读角色'), '可写角色的 prompt 不得附只读说明');
  const out = String(r.output);
  for (const role of roles) {
    assert.ok(out.includes(`## [${role.name}]`), `聚合输出必须按角色分节（## [${role.name}]）`);
    assert.ok(out.includes(`结论-团队角色 ${role.name}`), `聚合输出必须包含角色「${role.name}」的结论`);
  }
  assert.ok(out.includes('请主代理综合各角色结论'), '聚合输出必须含「请主代理综合各角色结论」提示');
  assert.equal(r.data.results.length, 3, 'data.results 必须包含全部角色结果');
  assert.ok(
    r.data.results.every((/** @type {any} */ x) => x.ok === true && typeof x.text === 'string' && x.ms >= 0),
    '每角色结果必须为 { name, readOnly, ok, text, ms }'
  );
  assert.deepEqual(roles[1], { name: '乙', task: '任务乙' }, 'runTeam 不得修改入参 roles');
});

await t('runTeam：汇合顺序保持输入角色顺序（先完成者不插队）', async () => {
  const delays = /** @type {Record<string, number>} */ ({ 甲: 55, 乙: 10, 丙: 30 });
  const spawnTask = async (/** @type {string} */ prompt, /** @type {any} */ opts) => {
    await sleep(delays[opts.description.replace('团队角色 ', '')]);
    return opts.description;
  };
  const r = await TEAM.runTeam({
    roles: [
      { name: '甲', task: 'a' },
      { name: '乙', task: 'b' },
      { name: '丙', task: 'c' },
    ],
    spawnTask,
  });
  assert.equal(r.ok, true, '汇合顺序用例应成功');
  const idx = ['## [甲]', '## [乙]', '## [丙]'].map((h) => String(r.output).indexOf(h));
  assert.ok(idx[0] >= 0 && idx[0] < idx[1] && idx[1] < idx[2], `聚合输出必须保持输入角色顺序（实际索引 ${idx}）`);
  assert.deepEqual(
    r.data.results.map((/** @type {any} */ x) => x.name),
    ['甲', '乙', '丙'],
    'data.results 必须保持输入角色顺序'
  );
});

await t('runTeam：部分失败 → ok:true + partial:true + output 标明失败角色与原因', async () => {
  const calls = [];
  const spawnTask = async (/** @type {string} */ prompt, /** @type {any} */ opts) => {
    calls.push(opts.description);
    if (opts.description === '团队角色 乙') {
      await sleep(5);
      throw new Error('乙 角色超时');
    }
    return `${opts.description} 的结论`;
  };
  const r = await TEAM.runTeam({
    roles: [
      { name: '甲', task: 'a' },
      { name: '乙', task: 'b' },
      { name: '丙', task: 'c' },
    ],
    spawnTask,
  });
  assert.equal(calls.length, 3, '某个角色失败后其余角色仍必须全部被调用');
  assert.equal(r.ok, true, '部分失败时 ok 必须为 true');
  assert.equal(r.partial, true, '部分失败时 partial 必须为 true');
  const out = String(r.output);
  assert.ok(out.includes('## [甲]') && out.includes('## [丙]'), '成功角色必须分节呈现');
  assert.ok(out.includes('## [乙]'), '失败角色必须出现在聚合输出中');
  assert.ok(out.includes('乙 角色超时'), '聚合输出必须包含失败原因');
  assert.ok(out.includes('该角色失败'), '失败角色分节必须显式标明失败');
  assert.ok(out.includes('失败角色：「乙」'), '聚合输出头部必须点名失败角色');
  assert.ok(out.includes('请主代理综合各角色结论'), '部分失败时仍须含综合提示');
  assert.equal(r.data.failed, 1, 'data.failed 必须为 1');
  assert.equal(r.data.failedRoles[0].name, '乙', 'data.failedRoles 必须记录失败角色名');
  const failedRes = r.data.results.find((/** @type {any} */ x) => x.name === '乙');
  assert.equal(failedRes.ok, false, '失败角色结果 ok 必须为 false');
  assert.ok(String(failedRes.error).includes('乙 角色超时'), '失败角色结果必须带 error');
});

await t('runTeam：全部失败 → ok:false 且 error 列出角色与原因（含同步 throw）', async () => {
  const spawnTask = (/** @type {string} */ prompt, /** @type {any} */ opts) => {
    if (opts.description === '团队角色 乙') throw new Error('乙 预算耗尽');
    throw new Error('甲 模型报错');
  };
  const r = await TEAM.runTeam({
    roles: [
      { name: '甲', task: 'a' },
      { name: '乙', task: 'b' },
    ],
    spawnTask,
  });
  assert.equal(r.ok, false, '全部失败时 ok 必须为 false');
  assert.equal(typeof r.error, 'string', '全部失败时必须返回 error 字符串');
  assert.ok(String(r.error).includes('甲') && String(r.error).includes('乙'), '全部失败的 error 必须列出失败角色');
  assert.ok(String(r.error).includes('甲 模型报错') && String(r.error).includes('乙 预算耗尽'), '全部失败的 error 必须包含各角色失败原因');
  assert.equal(r.output, undefined, '全部失败时不返回聚合 output');
  assert.equal(r.data.results.length, 2, '全部失败时 data.results 仍应保留各角色失败记录');
});

// ── ⑤ runTeam：截断 ────────────────────────────────────────────────────────
await t('截断：单角色输出保留开头并标注（≤6000 字符）', async () => {
  const r = await TEAM.runTeam({
    roles: [
      { name: '长', task: 't' },
      { name: '短', task: 't' },
    ],
    spawnTask: async (/** @type {string} */ prompt, /** @type {any} */ opts) =>
      opts.description === '团队角色 长' ? 'x'.repeat(7000) : '短结论',
  });
  assert.equal(r.ok, true, '截断用例应成功');
  const longRes = r.data.results.find((/** @type {any} */ x) => x.name === '长');
  assert.ok(longRes.text.length <= TEAM.TEAM_ROLE_OUTPUT_MAX_CHARS, `单角色输出必须截断到 ≤6000 字符（实际 ${longRes.text.length}）`);
  assert.ok(longRes.text.startsWith('x'), '单角色截断必须保留开头');
  assert.ok(longRes.text.includes('角色输出已截断'), '单角色截断必须显式标注「角色输出已截断」');
  assert.ok(longRes.text.includes('原文共 7000 字符'), '单角色截断必须标注原文长度');
  assert.equal(r.data.results.find((/** @type {any} */ x) => x.name === '短').text, '短结论', '未超限角色输出不得被改写');
});

await t('截断：总输出 ≤24000 字符且保留开头与综合提示', async () => {
  const roles = ['一', '二', '三', '四', '五'].map((n) => ({ name: '角色' + n, task: '任务' }));
  const r = await TEAM.runTeam({ roles, spawnTask: async () => 'y'.repeat(6000) });
  assert.equal(r.ok, true, '5 角色全部成功');
  assert.equal(r.data.results.length, 5, '5 角色结果齐全');
  assert.ok(r.data.results.every((/** @type {any} */ x) => x.text.length === 6000), '每个角色输出恰为 6000 时不得被提前截断');
  assert.ok(String(r.output).length <= TEAM.TEAM_TOTAL_OUTPUT_MAX_CHARS, `总输出必须 ≤24000 字符（实际 ${String(r.output).length}）`);
  assert.ok(String(r.output).includes('团队结果已截断'), '总输出截断必须显式标注「团队结果已截断」');
  assert.ok(String(r.output).startsWith('【团队并行结果】'), '总输出截断必须保留开头（头部摘要）');
  assert.ok(String(r.output).includes('请主代理综合各角色结论'), '总输出截断后仍必须保留「请主代理综合各角色结论」提示');
  assert.ok(String(r.output).includes('## [角色一]'), '总输出截断必须保留至少第一个角色分节');
});

await t('formatTeamResult：纯函数直测（分节/失败标注/截断/不改入参/空输出占位）', () => {
  const input = [
    { name: '甲', readOnly: false, ok: true, text: '甲结论', ms: 5 },
    { name: '乙', readOnly: true, ok: false, error: '乙失败原因', ms: 3 },
  ];
  const snapshot = JSON.stringify(input);
  const out = TEAM.formatTeamResult(input);
  for (const kw of ['## [甲]', '甲结论', '## [乙]', '该角色失败：乙失败原因', '失败角色', '请主代理综合各角色结论']) {
    assert.ok(out.includes(kw), `formatTeamResult 输出必须包含「${kw}」`);
  }
  assert.equal(JSON.stringify(input), snapshot, 'formatTeamResult 不得修改入参');
  const longOut = TEAM.formatTeamResult([{ name: '长', readOnly: false, ok: true, text: 'z'.repeat(7000), ms: 1 }]);
  assert.ok(longOut.includes('角色输出已截断') && longOut.includes('原文共 7000 字符'), 'formatTeamResult 必须对单角色输出做上限截断并标注');
  const fiveLong = TEAM.formatTeamResult(
    [1, 2, 3, 4, 5].map((i) => ({ name: 'R' + i, readOnly: false, ok: true, text: 'w'.repeat(6000), ms: 1 }))
  );
  assert.ok(
    fiveLong.length <= TEAM.TEAM_TOTAL_OUTPUT_MAX_CHARS && fiveLong.includes('团队结果已截断'),
    'formatTeamResult 必须对总输出做上限截断并标注'
  );
  const empty = TEAM.formatTeamResult([{ name: '空', readOnly: false, ok: true, text: '', ms: 1 }]);
  assert.ok(empty.includes('## [空]') && empty.includes('（该角色未返回内容）'), '空输出角色必须有可读占位');
});

// ── ⑥ runTeam：onEvent / 参数校验 ─────────────────────────────────────────
await t('onEvent：可选回调可观测（start/role-start/role-end/team-end），回调抛错不影响结果', async () => {
  /** @type {any[]} */
  const events = [];
  const r = await TEAM.runTeam({
    roles: [
      { name: '甲', task: 'a' },
      { name: '乙', task: 'b' },
    ],
    spawnTask: async (/** @type {string} */ prompt, /** @type {any} */ opts) => {
      if (opts.description === '团队角色 乙') throw new Error('乙挂了');
      return '甲好';
    },
    onEvent: (/** @type {any} */ ev) => {
      events.push(ev);
    },
  });
  assert.equal(r.ok, true, '可写 onEvent 不应影响结果');
  const types = events.map((e) => e.type);
  assert.equal(types[0], 'team-start', '首个事件必须是 team-start');
  assert.equal(types.at(-1), 'team-end', '最后事件必须是 team-end');
  assert.equal(types.filter((x) => x === 'role-start').length, 2, '每个角色必须发出 role-start');
  assert.equal(types.filter((x) => x === 'role-end').length, 2, '每个角色必须发出 role-end');
  const endEv = events.find((e) => e.type === 'team-end');
  assert.equal(endEv.partial, true, 'team-end 必须报告 partial');
  assert.deepEqual(endEv.failed, ['乙'], 'team-end 必须报告失败角色名');
  const failRole = events.find((e) => e.type === 'role-end' && e.ok === false);
  assert.equal(failRole.name, '乙', '失败角色的 role-end 必须带 name');
  assert.ok(String(failRole.error).includes('乙挂了'), '失败角色的 role-end 必须带 error');
  const r2 = await TEAM.runTeam({
    roles: [
      { name: '甲', task: 'a' },
      { name: '乙', task: 'b' },
    ],
    spawnTask: async () => '好',
    onEvent: () => {
      throw new Error('回调炸了');
    },
  });
  assert.equal(r2.ok, true, 'onEvent 抛错不得影响团队执行');
});

await t('runTeam：spawnTask 缺失 / 角色非法 / maxRoles 收紧 均返回清晰错误且不调用 spawnTask', async () => {
  const validRoles = [
    { name: '甲', task: 'a' },
    { name: '乙', task: 'b' },
  ];
  const noSpawn = await TEAM.runTeam({ roles: validRoles });
  assert.equal(noSpawn.ok, false, 'spawnTask 缺失时 ok 必须为 false');
  assert.ok(/不支持子代理|spawnTask 不可用/.test(String(noSpawn.error)), 'spawnTask 缺失时必须给出清晰错误');
  const badRoles = await TEAM.runTeam({ roles: [{ name: '甲', task: 'a' }], spawnTask: async () => 'x' });
  assert.equal(badRoles.ok, false, '角色数非法时 ok 必须为 false');
  assert.ok(/至少 2 个/.test(String(badRoles.error)), '角色数非法时必须返回可操作的校验错误');
  let called = 0;
  const tight = await TEAM.runTeam({
    roles: [
      { name: '甲', task: 'a' },
      { name: '乙', task: 'b' },
      { name: '丙', task: 'c' },
    ],
    maxRoles: 2,
    spawnTask: async () => {
      called += 1;
      return 'x';
    },
  });
  assert.equal(tight.ok, false, 'maxRoles 收紧到 2 时 3 个角色必须被拒绝');
  assert.ok(/最多 2 个/.test(String(tight.error)), 'maxRoles 收紧的错误必须提示上限 2 个');
  assert.equal(called, 0, '参数校验失败时不得调用 spawnTask');
  const invalidMax = await TEAM.runTeam({ roles: validRoles, maxRoles: 99, spawnTask: async () => 'x' });
  assert.equal(invalidMax.ok, false, '非法 maxRoles 必须被拒绝');
  assert.ok(/maxRoles/.test(String(invalidMax.error)), '非法 maxRoles 的错误必须点名 maxRoles');
  const badSpawn = await TEAM.runTeam({ roles: validRoles, spawnTask: 'not-a-function' });
  assert.equal(badSpawn.ok, false, '非函数 spawnTask 必须被拒绝');
});

// ── ⑦ dispatch 接线 ───────────────────────────────────────────────────────
await t('dispatch(team)：最小内核 ctx 走通；无 spawnTask 返回结构化失败；task 既有行为不变', async () => {
  /** @type {{ prompt: string, opts: any }[]} */
  const calls = [];
  const kernelCtx = {
    cwd: process.cwd(),
    spawnTask: async (/** @type {string} */ prompt, /** @type {any} */ opts) => {
      calls.push({ prompt, opts });
      return `结论-${opts.description}`;
    },
  };
  const r = await TOOLS.dispatch(
    'team',
    {
      roles: [
        { name: '甲', task: '查资料' },
        { name: '乙', task: '复核结论', readOnly: true },
      ],
    },
    kernelCtx
  );
  assert.equal(r.ok, true, `dispatch team 必须返回 ok:true：${JSON.stringify(r)}`);
  assert.equal(typeof r.output, 'string', 'dispatch team 必须返回 output 字符串');
  assert.ok(String(r.output).includes('## [甲]') && String(r.output).includes('## [乙]'), 'dispatch team 的 output 必须含各角色分节');
  assert.ok(String(r.output).includes('请主代理综合各角色结论'), 'dispatch team 的 output 必须含综合提示');
  assert.equal(r.partial, false, 'dispatch team 全部成功时 partial 必须为 false');
  assert.equal(calls.length, 2, 'dispatch team 必须为每个角色调用一次 spawnTask');
  const roCall = calls.find((c) => c.opts.description === '团队角色 乙');
  assert.equal(roCall.opts.readOnly, true, 'dispatch team 必须透传 readOnly');
  const noSpawn = await TOOLS.dispatch(
    'team',
    {
      roles: [
        { name: '甲', task: 'a' },
        { name: '乙', task: 'b' },
      ],
    },
    { cwd: process.cwd(), cfg: {} }
  );
  assert.equal(noSpawn.ok, false, '没有 spawnTask 时 dispatch team 必须返回 ok:false');
  assert.ok(/不支持子代理|spawnTask 不可用/.test(String(noSpawn.error)), '没有 spawnTask 时 dispatch team 必须返回清晰错误');
  const bad = await TOOLS.dispatch('team', { roles: [{ name: '甲', task: 'a' }] }, kernelCtx);
  assert.equal(bad.ok, false, '非法角色经 dispatch 必须返回 ok:false');
  // task 既有行为不变
  let taskPrompt = null;
  const tr = await TOOLS.dispatch(
    'task',
    { description: '调研', prompt: '做点什么', readOnly: true },
    {
      spawnTask: async (/** @type {string} */ p) => {
        taskPrompt = p;
        return '子代理汇报';
      },
    }
  );
  assert.equal(tr.ok, true, 'task 既有行为必须不变（ok:true）');
  assert.equal(taskPrompt, '做点什么', 'task 必须原样透传 prompt');
  assert.equal(tr.output, '子代理汇报', 'task 必须原样返回子代理文本');
});

// ── ⑧ 工具 schema ─────────────────────────────────────────────────────────
await t('工具 schema：team 追加在末尾（既有索引不变）、参数合法、可剥描述', () => {
  const schemas = TOOLS.buildToolSchemas(new Set(), []);
  const names = schemas.map((/** @type {any} */ s) => s.function.name);
  assert.deepEqual(
    names.slice(0, 13),
    ['read', 'write', 'edit', 'ls', 'glob', 'grep', 'bash', 'skill', 'task', 'todo', 'undo', 'git', 'fetch'],
    '既有工具索引 0–12 必须逐字不变（team 只能追加）'
  );
  assert.equal(names.at(-1), 'team', 'team 必须追加在工具列表末尾');
  assert.equal(names.filter((n) => n === 'team').length, 1, 'team 工具必须恰好注册一次');
  const team = schemas.find((/** @type {any} */ s) => s.function.name === 'team');
  assert.ok(team, 'buildToolSchemas 必须包含 team schema');
  const params = team.function.parameters;
  assert.equal(params.type, 'object', 'team schema 必须是 object');
  assert.deepEqual(params.required, ['roles'], 'team schema 必须要求 roles');
  const rp = params.properties.roles;
  assert.equal(rp.type, 'array', 'roles 必须是 array');
  assert.equal(rp.minItems, 2, 'roles.minItems 必须为 2');
  assert.equal(rp.maxItems, 5, 'roles.maxItems 必须为 5');
  assert.deepEqual(rp.items.required, ['name', 'task'], '角色项必须要求 name 与 task');
  assert.equal(rp.items.properties.name.type, 'string', '角色 name 必须为 string');
  assert.equal(rp.items.properties.task.type, 'string', '角色 task 必须为 string');
  assert.equal(rp.items.properties.readOnly.type, 'boolean', '角色 readOnly 必须为 boolean');
  assert.ok(team.function.description.includes('2–5'), 'team 描述必须写明 2–5 个角色并行');
  assert.ok(team.function.description.includes('权限'), 'team 描述必须说明有副作用角色仍需权限/约束');
  const stripped = TOOLS.buildToolSchemas(new Set(['team']), []);
  const teamStripped = stripped.find((/** @type {any} */ s) => s.function.name === 'team');
  assert.equal(teamStripped.function.description, '', '已用 team 的 schema 描述应被剥离（既有省钱行为）');
  assert.equal(teamStripped.function.parameters.properties.roles.type, 'array', '剥描述后 team 参数结构必须保留');
  assert.equal(TOOLS.toolSchemas().length, schemas.length, 'toolSchemas 与 buildToolSchemas 工具数应一致（无第三方注册时）');
});

// ── ⑨ 只读档边界与权限判定 ────────────────────────────────────────────────
await t('只读档边界：team 不进 READONLY_TIER_SET / READONLY_TOOLS（只读档不可见、不自动放行）', () => {
  assert.equal(
    READONLY_TIER_SET.has('team'),
    false,
    'team 不得加入 READONLY_TIER_SET（只读档可见集保持既有 9 个工具）'
  );
  assert.equal(TOOLS.READONLY_TOOLS.has('team'), false, 'team 不得属于 READONLY_TOOLS（非只读自动放行工具）');
  const visible = visibleToolsFor(TOOLS.buildToolSchemas(new Set(), []), { readOnlyPhase: true }).map(
    (/** @type {any} */ s) => s.function.name
  );
  assert.ok(!visible.includes('team'), '只读档（schemaTier=true）下 team 不可见（诚实边界：需在任务回合/全量工具下使用）');
  assert.ok(visible.includes('task'), '只读档既有可见集不变（task 仍可见）');
  const auto = evaluatePermission('auto', 'team', { roles: [] });
  const ask = evaluatePermission('ask', 'team', { roles: [] });
  const readonly = evaluatePermission('readonly', 'team', { roles: [] });
  assert.equal(auto.decision, 'allow', 'auto 模式下 team 由权限引擎放行');
  assert.equal(ask.decision, 'ask', 'ask 模式下 team 必须走权限确认');
  assert.deepEqual(readonly, evaluatePermission('readonly', 'task', {}), 'readonly 模式下 team 与 task 权限判定保持一致（不自动放行）');
});

if (failures.length) {
  console.error(`\n✗ team-orchestration 失败 ${failures.length} 项：${failures.join('、')}`);
  process.exit(1);
}
console.log(`\n✓ team-orchestration：全部 ${passed} 项通过`);
