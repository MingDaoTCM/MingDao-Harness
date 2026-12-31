// 缓存分口径 / 子代理共享前缀回归（v0.16.0 U-CACHE）。
//
// 用户点名项：子代理共享主代理 system 前缀（对齐 DSH 口径）+ 缓存命中率分口径展示
// （总 / 主代理 / 子代理），并保证旧记录向后兼容、无子代理场景数值/文案与之前逐字一致。
//
// 覆盖：
//   ① buildUsageEntry / summarizeCacheStats / costBreakdown / costMonthlyReport / formatCacheSummary：
//      含子账、无子账、旧记录、子账超总账/负数夹取、全零子账不写字段；
//   ② makeSpawnTask 消息：messages[0] 复用父 system、delegation 在 user 消息、readOnly 文案保留、
//      非只读子代理不窄于父 preset、readOnly preset 交集不回归、父 system 缺失/空回退旧行为；
//   ③ 子代理 usage 仍并入父回合总量、子账单独累计、perf.subagentUsage 输出、onUsage 第三参=本轮子代理增量；
//   ④ CLI/REPL 记账（recordUsage 落盘含子账字段）与 /cost（汇总/月度报告）「主代理」分口径文案，
//      无子代理时保持旧文案；
//   ⑤ Web onUsage/remaining 与 agent.js 子账接线（源码结构断言，零网络、不起服务器）。
//
// 运行：node test/cache-attribution.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);

const tmpHomes = [];
/** 切到一个全新的临时 MINGDAO_HOME（可预置 cache-stats.jsonl 行）；返回 home 路径。 */
function useHome(/** @type {string|null} */ rawLines = null) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-cache-attr-'));
  tmpHomes.push(h);
  if (rawLines != null) {
    const f = path.join(h, 'cache-stats.jsonl');
    fs.writeFileSync(f, rawLines);
    // listCacheStats 的缓存键是 mtimeMs+size；不同测试目录的同尺寸文件在毫秒内可能同名同大小，
    // 显式推进 mtime 避免读到上一个 home 的缓存条目。
    const t = new Date(Date.now() + 1000 * (tmpHomes.length + 1));
    fs.utimesSync(f, t, t);
  }
  process.env.MINGDAO_HOME = h;
  return h;
}

const { recordUsage, listCacheStats, summarizeCacheStats, costBreakdown, costMonthlyReport, formatCacheSummary, costBoxLines } = await load('cachestats.js');
const { makeSpawnTask, makeSubUsage, snapshotSubUsage, subUsageDelta } = await load('agent-tasks.js');
const { createAgent } = await load('agent.js');
const { createIO } = await load('ui.js');
const { beijingParts } = await load('pricing.js');
const { handleUpdateFamily } = await load('commands/update.js');

let passed = 0;
/** @type {{name: string, msg: string}[]} */
const failures = [];
/** @param {string} name @param {() => any} fn */
async function t(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (/** @type {any} */ e) {
    failures.push({ name, msg: String(e?.message || e) });
    console.error(`  ✗ ${name} —— ${String(e?.message || e)}`);
  }
}

const ident = (/** @type {any} */ s) => s;
const C = /** @type {any} */ ({ yellow: 'yellow', green: 'green', magenta: 'magenta', dim: 'dim', red: 'red' });
const FLASH = 'deepseek-v4-flash';

// ===========================================================================
// ① 分口径统计：含子账 / 无子账 / 旧记录 / 边界夹取 / 向后兼容
// ===========================================================================
console.log('\n① 缓存分口径统计与向后兼容');
{
  await t('①a 无子代理：entry 不写 sub 字段、mainRate===rate、subRate===null、formatCacheSummary 三行逐字不变', () => {
    useHome();
    const r = recordUsage(FLASH, { prompt_tokens: 1000, completion_tokens: 100, prompt_cache_hit_tokens: 800, prompt_cache_miss_tokens: 200 }, { steps: 2, llmMs: 1000 });
    assert.equal(r.ok, true, 'recordUsage 应成功');
    const entries = listCacheStats(100);
    assert.equal(entries.length, 1);
    const e = entries[0];
    assert.ok(!('subPrompt' in e) && !('subCompletion' in e) && !('subHit' in e) && !('subMiss' in e) && !('subCalls' in e), '无子代理记录不得写 sub* 字段（旧契约逐字不变）');
    const sum = summarizeCacheStats(entries);
    assert.ok(Math.abs(sum.rate - 0.8) < 1e-9, '总命中率应仍为 80%');
    assert.equal(sum.mainRate, sum.rate, '无子代理 mainRate 必须等于总 rate');
    assert.equal(sum.subRate, null, '无子代理 subRate 必须为 null');
    assert.equal(sum.subCalls, 0, '无子代理 subCalls 必须为 0');
    assert.equal(sum.mainHit, sum.hit, '无子代理 mainHit 必须等于 hit');
    assert.equal(sum.mainMiss, sum.miss, '无子代理 mainMiss 必须等于 miss');
    assert.equal(sum.mainPrompt, sum.prompt, '无子代理 mainPrompt 必须等于 prompt');
    assert.equal(sum.mainCompletion, sum.completion, '无子代理 mainCompletion 必须等于 completion');
    const bd = costBreakdown();
    assert.equal(bd.mainRate, bd.rate, 'costBreakdown：无子代理 mainRate 必须等于总 rate');
    assert.equal(bd.subRate, null, 'costBreakdown：无子代理 subRate 必须为 null');
    assert.equal(bd.subCalls, 0);
    const lines = formatCacheSummary(sum);
    assert.deepEqual(
      lines,
      [
        '轮次  1 · ↑1.0k ↓100 tokens',
        '缓存命中率  80%',
        `实际费用  ≈¥${sum.cost.toFixed(5)} · 相比全未命中节省 ≈¥${sum.saved.toFixed(5)}`,
      ],
      '无子代理 formatCacheSummary 必须保持旧三行逐字不变'
    );
  });

  await t('①b 有子代理：sub* 字段落盘、总 rate 不变、mainRate/subRate 分口径正确（summarize/breakdown/monthly/format）', () => {
    useHome();
    recordUsage(
      FLASH,
      { prompt_tokens: 1000, completion_tokens: 100, prompt_cache_hit_tokens: 800, prompt_cache_miss_tokens: 200 },
      { subagentUsage: { prompt_tokens: 400, completion_tokens: 40, prompt_cache_hit_tokens: 200, prompt_cache_miss_tokens: 100, calls: 2 } }
    );
    const entries = listCacheStats(100);
    const e = entries[0];
    assert.deepEqual([e.subPrompt, e.subCompletion, e.subHit, e.subMiss, e.subCalls], [400, 40, 200, 100, 2], '有子代理时 entry 必须落盘 sub* 字段');
    const sum = summarizeCacheStats(entries);
    assert.ok(Math.abs(sum.rate - 0.8) < 1e-9, '总命中率 rate 仍是含子代理总口径 80%');
    assert.ok(Math.abs(sum.mainRate - 600 / 700) < 1e-9, `主代理命中率应为 600/700，实际 ${sum.mainRate}`);
    assert.ok(Math.abs(sum.subRate - 200 / 300) < 1e-9, `子代理命中率应为 200/300，实际 ${sum.subRate}`);
    assert.equal(sum.subCalls, 2, 'subCalls 应累计');
    assert.deepEqual([sum.mainPrompt, sum.mainCompletion, sum.mainHit, sum.mainMiss], [600, 60, 600, 100], '主代理分量=总-子');
    assert.deepEqual([sum.subPrompt, sum.subCompletion, sum.subHit, sum.subMiss], [400, 40, 200, 100]);
    const bd = costBreakdown();
    assert.ok(Math.abs(bd.rate - 0.8) < 1e-9, 'costBreakdown.rate 仍是总口径');
    assert.ok(Math.abs(bd.mainRate - 600 / 700) < 1e-9, 'costBreakdown 主代理命中率必须分口径');
    assert.ok(Math.abs(bd.subRate - 200 / 300) < 1e-9, 'costBreakdown 子代理命中率必须分口径');
    assert.equal(bd.subCalls, 2);
    assert.deepEqual([bd.mainPrompt, bd.mainCompletion, bd.mainHit, bd.mainMiss], [600, 60, 600, 100]);
    const now = beijingParts(new Date());
    const month = `${now.year}-${String(now.month).padStart(2, '0')}`;
    const m = costMonthlyReport(month).find((x) => x.month === month);
    assert.ok(m, '月度报告应含当前月份');
    assert.ok(Math.abs(m.rate - 0.8) < 1e-9, '月度 rate 仍是总口径');
    assert.ok(Math.abs(m.mainRate - 600 / 700) < 1e-9, '月度报告必须分主代理命中率');
    assert.ok(Math.abs(m.subRate - 200 / 300) < 1e-9, '月度报告必须分代理命中率');
    assert.equal(m.subCalls, 2);
    const text = formatCacheSummary(sum).join('\n');
    assert.ok(text.includes('主代理命中率 86%'), '/cache 摘要必须显示主代理命中率');
    assert.ok(text.includes('含子代理总命中率 80%'), '/cache 摘要必须显示含子代理总命中率');
    assert.ok(text.includes('子代理 2 次'), '/cache 摘要必须显示子代理次数');
    assert.ok(text.includes('子代理命中率 67%'), '/cache 摘要必须显示子代理命中率');
  });

  await t('①c 旧记录（无 sub 字段）可读：mainRate===rate、subRate===null、sub 累计为 0', () => {
    const line = (/** @type {number} */ at) => JSON.stringify({ at, model: FLASH, prompt: 100, completion: 10, hit: 80, miss: 20, cost: 0.001, saved: 0.0001 }) + '\n';
    const now = Date.now();
    useHome(line(now - 1000) + line(now));
    const entries = listCacheStats(100);
    assert.equal(entries.length, 2, '旧记录必须可读');
    const sum = summarizeCacheStats(entries);
    assert.ok(Math.abs(sum.rate - 0.8) < 1e-9);
    assert.equal(sum.mainRate, sum.rate, '旧记录 mainRate 必须等于总 rate');
    assert.equal(sum.subRate, null, '旧记录 subRate 必须为 null');
    assert.equal(sum.subCalls, 0, '旧记录 subCalls 必须为 0');
    assert.deepEqual([sum.mainHit, sum.mainMiss, sum.mainPrompt, sum.mainCompletion], [160, 40, 200, 20], '旧记录主代理=总量');
    assert.deepEqual([sum.subHit, sum.subMiss, sum.subPrompt, sum.subCompletion], [0, 0, 0, 0], '旧记录子账=0');
    const bd = costBreakdown();
    assert.equal(bd.mainRate, bd.rate, '旧记录 costBreakdown mainRate===rate');
    assert.equal(bd.subRate, null, '旧记录 costBreakdown subRate=null');
    assert.equal(bd.subCalls, 0);
  });

  await t('①d 边界：子账超总账/负数按 0 夹取（读侧与 buildUsageEntry 双侧）', () => {
    const now = Date.now();
    const raw = (/** @type {any} */ x) => JSON.stringify({ at: now, model: 'm', prompt: 100, completion: 10, hit: 50, miss: 50, ...x }) + '\n';
    useHome(raw({ subPrompt: 999, subCompletion: 999, subHit: 999, subMiss: 999, subCalls: -3 }));
    let sum = summarizeCacheStats(listCacheStats(100));
    assert.equal(sum.subPrompt, 100, '超总账 subPrompt 必须夹到总 prompt');
    assert.equal(sum.mainPrompt, 0, '夹取后主代理 prompt 不得为负');
    assert.equal(sum.subCompletion, 10, '超总账 subCompletion 必须夹到总 completion');
    assert.equal(sum.mainCompletion, 0);
    assert.equal(sum.subHit, 50, '超总账 subHit 必须夹到总 hit');
    assert.equal(sum.mainHit, 0, '夹取后主代理 hit 不得为负');
    assert.equal(sum.subMiss, 50, '超总账 subMiss 必须夹到总 miss');
    assert.equal(sum.mainMiss, 0);
    assert.equal(sum.subCalls, 0, '负 subCalls 必须夹成 0');
    assert.equal(sum.mainRate, null, '主代理 hit+miss=0 时 mainRate 为 null');
    assert.ok(Math.abs(sum.subRate - 0.5) < 1e-9, '子代理命中率仍按夹取后的 hit/miss 计算');

    useHome(raw({ subPrompt: -5, subCompletion: -1, subHit: -2, subMiss: -3, subCalls: -1 }));
    sum = summarizeCacheStats(listCacheStats(100));
    assert.deepEqual([sum.subPrompt, sum.subCompletion, sum.subHit, sum.subMiss, sum.subCalls], [0, 0, 0, 0, 0], '负数子账必须全部按 0 夹取');
    assert.deepEqual([sum.mainHit, sum.mainMiss, sum.mainPrompt, sum.mainCompletion], [50, 50, 100, 10], '负数子账不得污染主代理分量');

    useHome();
    recordUsage(
      FLASH,
      { prompt_tokens: 100, completion_tokens: 10, prompt_cache_hit_tokens: 60, prompt_cache_miss_tokens: 40 },
      { subagentUsage: { prompt_tokens: 999, completion_tokens: 999, prompt_cache_hit_tokens: 99, prompt_cache_miss_tokens: 99, calls: 1 } }
    );
    const e = listCacheStats(100)[0];
    assert.deepEqual([e.subPrompt, e.subCompletion, e.subHit, e.subMiss], [100, 10, 60, 40], 'buildUsageEntry 也必须把子账夹到总账以内');
    const s2 = summarizeCacheStats([e]);
    assert.equal(s2.mainHit, 0, 'buildUsageEntry 夹取后主代理 hit=0');
    assert.equal(s2.mainMiss, 0);
    assert.equal(s2.mainRate, null);
    assert.ok(Math.abs(s2.subRate - 0.6) < 1e-9);
  });

  await t('①e 全零子账（perf.subagentUsage 全 0）不得写 sub* 字段（无子代理场景逐字不变）', () => {
    useHome();
    recordUsage(
      FLASH,
      { prompt_tokens: 10, completion_tokens: 2, prompt_cache_hit_tokens: 5, prompt_cache_miss_tokens: 5 },
      { subagentUsage: { prompt_tokens: 0, completion_tokens: 0, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 0, calls: 0 } }
    );
    const e = listCacheStats(100)[0];
    assert.ok(!('subPrompt' in e) && !('subCalls' in e), '全零子账不得写 sub* 字段');
  });
}

// ===========================================================================
// ② makeSpawnTask：共享主代理 system 前缀 + delegation 在 user 消息
// ===========================================================================
console.log('\n② 子代理共享前缀（makeSpawnTask 消息与工具集）');
{
  const PARENT_SYS = 'PARENT_SYSTEM_共享前缀原文';
  /**
   * @param {{ parentSystem?: any, deps?: any, usage?: any, subUsage?: any, subResultUsage?: any, cfg?: any }} [o]
   */
  function rig(o = {}) {
    const usage = o.usage || { prompt_tokens: 0, completion_tokens: 0 };
    const subUsage = o.subUsage || makeSubUsage();
    const captured = /** @type {any} */ ({});
    const deps = /** @type {any} */ ({
      createIO: () => ({ turnProgress: null }),
      READONLY_TOOLS_SET: new Set(['read', 'grep']),
      permission: { check: async () => true },
      subagentModel: () => 'executor',
      cfg: o.cfg || { presetTools: ['read', 'write'] },
      modelName: 'm',
      provider: {},
      workingDir: '/w',
      budget: 100,
      maxOutput: 50,
      undo: { backups: new Map() },
      SUBAGENT_MAX_STEPS: 24,
      mcp: null,
      sessionRef: null,
      createAgent: (/** @type {any} */ opts) => {
        captured.opts = opts;
        return { runTurn: async (/** @type {any} */ messages) => { captured.messages = messages; return { text: '完成', usage: o.subResultUsage || { prompt_tokens: 3, completion_tokens: 2 } }; } };
      },
      io: { print() {} },
      style: ident,
      C,
      EVENT_SCOPE_SUBAGENT: 'subagent',
      nextSubagentEventId: () => 'sub-1',
      getCurrentTurnBudget: () => null,
      getCurrentTurnMaxOutput: () => null,
      getCurrentTurnProgress: () => null,
      getCurrentUsage: () => usage,
      getCurrentSystem: () => (o.parentSystem === undefined ? PARENT_SYS : o.parentSystem),
      getCurrentSubUsage: () => subUsage,
      ...(o.deps || {}),
    });
    return { spawn: makeSpawnTask(deps), captured, usage, subUsage };
  }

  await t('②a 共享前缀：messages[0] 等于父 system 原文；delegation/职责/任务在 user 消息，readOnly 文案保留', async () => {
    const r1 = rig();
    await r1.spawn('做点事', { description: 'D' });
    assert.deepEqual(r1.captured.messages[0], { role: 'system', content: PARENT_SYS }, '子代理 messages[0] 必须复用主代理 system 原文（不得替换）');
    const u1 = r1.captured.messages[1];
    assert.equal(u1.role, 'user');
    assert.ok(u1.content.includes('<subagent_delegation>') && u1.content.includes('</subagent_delegation>'), 'delegation 必须包在 <subagent_delegation> 中');
    assert.ok(u1.content.includes('<subagent_task>') && u1.content.includes('做点事'), '用户任务必须清晰分隔并包含原文');
    assert.ok(!u1.content.includes('不得写入、执行命令或出网'), '非只读子代理不得出现只读限制文案');
    assert.ok(!r1.captured.opts.cfg.presetTools || JSON.stringify(r1.captured.opts.cfg.presetTools) === JSON.stringify(['read', 'write']), '非只读子代理工具集不得比父更窄（继承 cfg）');

    const r2 = rig();
    await r2.spawn('调研', { readOnly: true });
    assert.deepEqual(r2.captured.messages[0], { role: 'system', content: PARENT_SYS }, '只读子代理也必须共享父 system 原文（前缀命中仅 system 部分）');
    const u2 = r2.captured.messages[1];
    assert.ok(u2.content.includes('不得写入、执行命令或出网'), '只读说明必须保留在 delegation 中');
    assert.ok(u2.content.includes('只能使用 read/ls/glob/grep/skill/git 工具'), '只读工具范围说明必须保留');
    assert.deepEqual(r2.captured.opts.cfg.presetTools, ['read'], '只读子代理 presetTools 必须与父 preset 取交集（不回归 H-08）');
  });

  await t('②b 回退旧行为：getCurrentSystem 缺失 / 返回空时沿用独立 system + 原始 user prompt', async () => {
    const rMissing = rig({ deps: { getCurrentSystem: undefined } });
    await rMissing.spawn('回退任务');
    assert.equal(rMissing.captured.messages[0].role, 'system');
    assert.ok(String(rMissing.captured.messages[0].content).includes('你是主智能体 MingDao 派出的子代理'), '缺失 getCurrentSystem 时必须回退旧 system 文案');
    assert.deepEqual(rMissing.captured.messages[1], { role: 'user', content: '回退任务' }, '回退路径 user 消息必须是原始 prompt');

    const rEmpty = rig({ parentSystem: '' });
    await rEmpty.spawn('空 system 任务');
    assert.ok(String(rEmpty.captured.messages[0].content).includes('你是主智能体 MingDao 派出的子代理'), 'getCurrentSystem 返回空时必须回退旧 system 文案');
    assert.deepEqual(rEmpty.captured.messages[1], { role: 'user', content: '空 system 任务' }, '空 system 回退路径 user 消息保持原样');
  });

  await t('②c 子账累计：子代理 usage 并入父 usage，同时单独累计到子账（不往 usage 加字段）', async () => {
    const usage = { prompt_tokens: 10, completion_tokens: 5 };
    const subUsage = makeSubUsage();
    const r = rig({ usage, subUsage, subResultUsage: { prompt_tokens: 7, completion_tokens: 3, prompt_cache_hit_tokens: 4, prompt_cache_miss_tokens: 3 } });
    await r.spawn('做事');
    assert.equal(usage.prompt_tokens, 17, '子代理 prompt 必须并入父 usage');
    assert.equal(usage.completion_tokens, 8, '子代理 completion 必须并入父 usage');
    assert.equal(usage.prompt_cache_hit_tokens, 4, '子代理命中必须并入父 usage');
    assert.equal(usage.prompt_cache_miss_tokens, 3);
    assert.deepEqual(subUsage, { prompt_tokens: 7, completion_tokens: 3, prompt_cache_hit_tokens: 4, prompt_cache_miss_tokens: 3, calls: 1 }, '子账必须单独累计（calls=1）');
    assert.equal('calls' in usage, false, '不得往 usage 对象加 calls 字段（避免影响既有 deepEqual）');
    assert.equal('subagentUsage' in usage, false, '不得往 usage 对象加 subagentUsage 字段');
    // 子账快照/差值辅助（onUsage 第三参与 perf 快照共用）
    const start = snapshotSubUsage(subUsage);
    subUsage.prompt_tokens += 5;
    subUsage.calls += 1;
    assert.equal(start.prompt_tokens, 7, 'snapshotSubUsage 必须是快照（后续累加不得改写它）');
    assert.equal(start.calls, 1);
    assert.deepEqual(subUsageDelta(subUsage, start), { prompt_tokens: 5, completion_tokens: 0, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 0, calls: 1 }, 'subUsageDelta 必须是当前-起点差值');
  });
}

// ===========================================================================
// ③ 子代理用量并入总账 + perf.subagentUsage + onUsage 第三参（真实 createAgent 循环）
// ===========================================================================
console.log('\n③ createAgent 接线：总 usage 不变 / perf 子账 / onUsage 第三参');
{
  await t('③ 父回合派子代理：总 usage 含子代理、perf.subagentUsage 为子账、onUsage 第三参=本轮子代理增量、非只读子代理 tools 与父一致', async () => {
    const PARENT_SYS = '父系统提示_FIXED';
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-cache-attr-work-'));
    tmpHomes.push(workDir);
    const P1 = { prompt_tokens: 10, completion_tokens: 1, prompt_cache_hit_tokens: 5, prompt_cache_miss_tokens: 5 };
    const SUB = { prompt_tokens: 20, completion_tokens: 2, prompt_cache_hit_tokens: 15, prompt_cache_miss_tokens: 5 };
    const P2 = { prompt_tokens: 7, completion_tokens: 1, prompt_cache_hit_tokens: 3, prompt_cache_miss_tokens: 4 };
    const P3 = { prompt_tokens: 8, completion_tokens: 2 };
    const calls = /** @type {{messages: any[], tools: string[], isSub: boolean}[]} */ ([]);
    let parentPhase = 0;
    const provider = {
      async chat(/** @type {any} */ { messages, tools }) {
        const isSub = messages.some((m) => m?.role === 'user' && String(m?.content || '').includes('<subagent_delegation>'));
        calls.push({ messages: JSON.parse(JSON.stringify(messages)), tools: (tools || []).map((/** @type {any} */ x) => String(x?.function?.name || '')), isSub });
        if (isSub) return { text: '子代理结论', reasoning: '', finish: 'stop', usage: { ...SUB }, toolCalls: null };
        parentPhase += 1;
        if (parentPhase === 1) {
          return {
            text: '', reasoning: '', finish: 'tool_calls', usage: { ...P1 },
            toolCalls: [{ id: 't1', type: 'function', function: { name: 'task', arguments: JSON.stringify({ description: '调研', prompt: '调研子任务', readOnly: false }) } }],
          };
        }
        if (parentPhase === 2) {
          // 第 2 步（末步）：再要一次工具调用 → 不执行、跳出本轮进入自动续跑（触发 onUsage 逐轮入账）
          return { text: '', reasoning: '', finish: 'tool_calls', usage: { ...P2 }, toolCalls: [{ id: 'dummy', type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: 'x' }) } }] };
        }
        return { text: '父回合收尾', reasoning: '', finish: 'stop', usage: { ...P3 }, toolCalls: null };
      },
    };
    const onUsageCalls = /** @type {{m: string, d: any, s: any}[]} */ ([]);
    const agent = createAgent({
      provider,
      permission: { mode: 'auto', async check() { return true; } },
      io: createIO({ quiet: true }),
      modelName: FLASH,
      workingDir: workDir,
      cfg: { permission: 'auto', autoCompact: false, maxRounds: 2, ledger: false },
      maxSteps: 2,
      onUsage: (/** @type {string} */ m, /** @type {any} */ d, /** @type {any} */ s) => onUsageCalls.push({ m, d, s }),
    });
    const res = await agent.runTurn([{ role: 'system', content: PARENT_SYS }, { role: 'user', content: '派子代理' }]);
    assert.equal(res.text, '父回合收尾', '父回合应正常收尾');
    assert.equal(calls.filter((c) => c.isSub).length, 1, '应恰好派发 1 个子代理请求');
    assert.equal(calls.filter((c) => !c.isSub).length, 3, '父回合应恰好 3 次模型请求（task / 续跑前 / 收尾）');
    const subCall = calls.find((c) => c.isSub);
    assert.ok(subCall, '应有子代理请求');
    assert.equal(subCall.messages[0].content, PARENT_SYS, '子代理 messages[0] 必须等于父 system 原文（可命中主代理已缓存前缀）');
    assert.ok(calls.every((c) => c.messages[0].content === PARENT_SYS), '父/子所有请求的 system 原文必须一致');
    assert.ok(String(subCall.messages[1].content).includes('<subagent_delegation>') && String(subCall.messages[1].content).includes('调研子任务'), 'delegation 与任务必须在 user 消息中');
    assert.ok(calls.filter((c) => !c.isSub).every((c) => !(c.messages || []).some((m) => m?.role === 'user' && String(m?.content || '').includes('<subagent_delegation>'))), '父消息不得混入 delegation');
    assert.deepEqual(subCall.tools, calls.find((c) => !c.isSub).tools, '非只读子代理 tools 必须与父一致（不得比父更窄）');
    assert.deepEqual(res.usage, { prompt_tokens: 45, completion_tokens: 6, prompt_cache_hit_tokens: 23, prompt_cache_miss_tokens: 14 }, '父回合 res.usage 仍为含子代理总量');
    assert.equal('calls' in res.usage, false);
    assert.equal('subagentUsage' in res.usage, false);
    assert.deepEqual(res.perf.subagentUsage, { prompt_tokens: 20, completion_tokens: 2, prompt_cache_hit_tokens: 15, prompt_cache_miss_tokens: 5, calls: 1 }, 'perf.subagentUsage 必须是子代理子账');
    assert.equal(onUsageCalls.length, 1, '自动续跑轮边界应回调 onUsage 一次');
    assert.deepEqual(onUsageCalls[0].d, { prompt_tokens: 37, completion_tokens: 4, prompt_cache_hit_tokens: 23, prompt_cache_miss_tokens: 14 }, 'onUsage 第二参仍是本轮含子代理总量增量');
    assert.deepEqual(onUsageCalls[0].s, { prompt_tokens: 20, completion_tokens: 2, prompt_cache_hit_tokens: 15, prompt_cache_miss_tokens: 5, calls: 1 }, 'onUsage 第三参必须是本轮子代理增量');
  });
}

// ===========================================================================
// ④ CLI/REPL 记账与 /cost 分口径文案
// ===========================================================================
console.log('\n④ CLI/REPL 记账与 /cost 文案');
{
  await t('④a recordUsage 落盘含 sub* 字段；formatCacheSummary（/cache、REPL /cost 共用）含「主代理」分口径', () => {
    useHome();
    recordUsage(
      FLASH,
      { prompt_tokens: 1000, completion_tokens: 100, prompt_cache_hit_tokens: 800, prompt_cache_miss_tokens: 200 },
      { subagentUsage: { prompt_tokens: 400, completion_tokens: 40, prompt_cache_hit_tokens: 200, prompt_cache_miss_tokens: 100, calls: 1 } }
    );
    const entries = listCacheStats(100);
    const e = entries[0];
    assert.deepEqual([e.subPrompt, e.subCompletion, e.subHit, e.subMiss, e.subCalls], [400, 40, 200, 100, 1], 'recordUsage 落盘必须带子账字段');
    const text = formatCacheSummary(summarizeCacheStats(entries)).join('\n');
    assert.ok(text.includes('主代理命中率'), '/cache/REPL 摘要必须显示主代理命中率');
    assert.ok(text.includes('含子代理总命中率'), '/cache/REPL 摘要必须显示含子代理总命中率');
    const replSrc = fs.readFileSync(path.join(srcDir, 'commands', 'repl.js'), 'utf8');
    assert.ok(replSrc.includes('costBoxLines(bd)'), 'REPL /cost 必须使用 costBoxLines（分口径展示的单一来源）');
    // v0.16.0 结构收口：/cost 文案抽到 cachestats#costBoxLines；行为断言分口径与无子代理旧文案。
    const bdSub = { totalCost: 0.1, today: 0.1, totalSaved: 0.01, rate: 0.8, mainRate: 600 / 700, subRate: 200 / 300, subCalls: 2, subHit: 200, subMiss: 100, batchCost: 0, byModel: [] };
    const linesSub = costBoxLines(bdSub);
    assert.ok(linesSub.some((l) => l.includes('主代理命中率  86%')), 'REPL /cost 必须显示主代理命中率');
    assert.ok(linesSub.some((l) => l.includes('含子代理总口径')), 'REPL /cost 必须标明含子代理总口径');
    assert.ok(linesSub.some((l) => l.includes('子代理 2 次') && l.includes('子代理命中率 67%')), 'REPL /cost 必须显示子代理次数与命中率');
    const bdNo = { ...bdSub, subCalls: 0, subRate: null, mainRate: 0.8 };
    const linesNo = costBoxLines(bdNo);
    assert.ok(linesNo.some((l) => l.includes('缓存命中率  80%')), 'REPL /cost 无子代理时必须保持旧文案');
    assert.ok(!linesNo.some((l) => l.includes('主代理')), 'REPL /cost 无子代理时不得出现主代理分口径');
  });

  await t('④b CLI /cost（汇总与月度报告）含「主代理」分口径；无子代理时保持旧文案', async () => {
    const now = beijingParts(new Date());
    const month = `${now.year}-${String(now.month).padStart(2, '0')}`;
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-cache-attr-out-'));
    tmpHomes.push(outDir);
    const cwd0 = process.cwd();
    const origLog = console.log;
    /** 捕获 handleUpdateFamily 的 console.log 输出 */
    async function capture(fn) {
      const log = [];
      try {
        console.log = (/** @type {any[]} */ ...a) => log.push(a.map(String).join(' '));
        await fn();
      } finally {
        console.log = origLog;
      }
      return log.join('\n');
    }
    const reportFile = path.join(outDir, `mingdao-cost-report-${month}.md`);
    try {
      process.chdir(outDir);
      // 有子代理记录
      useHome();
      recordUsage(
        FLASH,
        { prompt_tokens: 1000, completion_tokens: 100, prompt_cache_hit_tokens: 800, prompt_cache_miss_tokens: 200 },
        { subagentUsage: { prompt_tokens: 400, completion_tokens: 40, prompt_cache_hit_tokens: 200, prompt_cache_miss_tokens: 100, calls: 1 } }
      );
      const out = await capture(() => handleUpdateFamily('cost', []));
      assert.ok(out.includes('主代理命中'), '/cost 汇总输出必须含「主代理命中」分口径文案');
      assert.ok(out.includes('含子代理总命中'), '/cost 汇总输出必须含「含子代理总命中」分口径文案');
      fs.rmSync(reportFile, { force: true });
      await capture(() => handleUpdateFamily('cost', ['report', month]));
      const md = fs.readFileSync(reportFile, 'utf8');
      assert.ok(md.includes('主代理命中率'), '月度报告必须显示主代理命中率');
      assert.ok(md.includes('含子代理总口径'), '月度报告必须标明含子代理总口径');
      assert.ok(md.includes('子代理 1 次'), '月度报告必须显示子代理次数');
      // 无子代理：旧文案
      fs.rmSync(reportFile, { force: true });
      useHome();
      recordUsage(FLASH, { prompt_tokens: 1000, completion_tokens: 100, prompt_cache_hit_tokens: 800, prompt_cache_miss_tokens: 200 }, {});
      const out2 = await capture(() => handleUpdateFamily('cost', []));
      assert.ok(out2.includes('命中 80%'), '无子代理 /cost 汇总必须保持旧文案「命中 80%」');
      assert.ok(!out2.includes('主代理'), '无子代理 /cost 汇总不得出现主代理分口径');
      await capture(() => handleUpdateFamily('cost', ['report', month]));
      const md2 = fs.readFileSync(reportFile, 'utf8');
      assert.ok(/缓存命中率 80%/.test(md2), '无子代理月度报告必须保持旧文案「缓存命中率 80%」');
      assert.ok(!md2.includes('主代理'), '无子代理月度报告不得出现主代理分口径');
    } finally {
      process.chdir(cwd0);
      console.log = origLog;
    }
  });
}

// ===========================================================================
// ⑤ Web onUsage/remaining 与 agent.js 接线（源码结构断言）
// ===========================================================================
console.log('\n⑤ Web onUsage / remaining 接线');
{
  await t('⑤ server.js / agent.js / agent-tasks.js 分口径接线结构断言', () => {
    const serverSrc = fs.readFileSync(path.join(srcDir, 'web', 'server.js'), 'utf8');
    assert.ok(serverSrc.includes('const onUsage = (/** @type {string} */ modelName, /** @type {any} */ delta, /** @type {any} */ subDelta) =>'), 'Web onUsage 必须接收第三参 subDelta');
    assert.ok(serverSrc.includes('recordSubDelta(recorded, subDelta)'), 'Web onUsage 必须累计子代理增量（子账）');
    assert.ok(serverSrc.includes('recordUsageAsync(modelName, delta, /** @type {any} */ (subPerf))'), '逐轮入账必须随记录传子代理 perf（主/子分口径）');
    assert.ok(serverSrc.indexOf('finalUsagePerf(r.perf, recorded)') > 0, '最终 recordUsageAsync 必须传含子代理剩余量的 perf');
    assert.ok(serverSrc.includes('prompt_tokens: Math.max(0, (total?.prompt_tokens || 0) - (recorded.sub.prompt_tokens || 0))'), 'remaining 子代理量必须 = 子账总量 − 已逐轮入账子账');
    assert.ok(serverSrc.includes('completion_tokens: Math.max(0, (total?.completion_tokens || 0) - (recorded.sub.completion_tokens || 0))'), 'remaining 子代理 completion 也要减已入账');
    assert.ok(serverSrc.includes('prompt_cache_hit_tokens: Math.max(0, (total?.prompt_cache_hit_tokens || 0) - (recorded.sub.prompt_cache_hit_tokens || 0))'), 'remaining 子代理命中量也要减已入账');
    assert.ok(serverSrc.includes('calls: Math.max(0, (total?.calls || 0) - (recorded.sub.calls || 0))'), 'remaining 子代理 calls 也要减已入账');

    const agentSrc = fs.readFileSync(path.join(srcDir, 'agent.js'), 'utf8');
    assert.ok(agentSrc.includes('getCurrentSystem: () => currentSystemPrompt'), 'agent.js 必须把父 system 传给 spawnTask');
    assert.ok(agentSrc.includes('getCurrentSubUsage: () => currentSubUsage'), 'agent.js 必须把每回合子账累加器传给 spawnTask');
    // v0.16.0 结构收口：perf 快照迁至 agent-loop.js 的 makeTurnPerf，标量经 getter 活读（agent.js 传 getSubUsage）。
    const loopSrc = fs.readFileSync(path.join(srcDir, 'agent-loop.js'), 'utf8');
    assert.ok(agentSrc.includes('getSubUsage: () => snapshotSubUsage(subUsage)'), 'perf 子账必须活读快照（getSubUsage → snapshotSubUsage(subUsage)）');
    assert.ok(loopSrc.includes('subagentUsage: getSubUsage()'), 'perf() 必须输出 subagentUsage 子账');
    assert.ok(agentSrc.includes('subUsageDelta(subUsage, roundSubStart)'), 'onUsage 第三参必须是本轮子代理增量');
    assert.ok(agentSrc.includes("currentSystemPrompt = messages?.[0]?.role === 'system'"), 'runTurnInner 必须捕获 messages[0] 的 system 原文');
    assert.ok(agentSrc.includes("currentSubUsage = null; currentSystemPrompt = ''"), 'finally 必须清空子账与父 system 缓存');

    const tasksSrc = fs.readFileSync(path.join(srcDir, 'agent-tasks.js'), 'utf8');
    assert.ok(tasksSrc.includes('getCurrentSystem') && tasksSrc.includes('getCurrentSubUsage'), 'makeSpawnTask 必须接收 getCurrentSystem / getCurrentSubUsage');
    assert.ok(tasksSrc.includes('<subagent_delegation>') && tasksSrc.includes('<subagent_task>'), 'delegation 必须作为 user 消息 runtime-context 且与任务分隔');
    assert.ok(tasksSrc.includes('currentSubUsage.calls += 1'), '子账必须累计 calls');
  });

  await t('⑤b WebUI 徽标/省钱仪表盘分口径文案接线（无子代理保持旧文案）', () => {
    const appSrc = fs.readFileSync(path.join(srcDir, 'web', 'app.js'), 'utf8');
    assert.ok(appSrc.includes(' · 含子代理总命中 ') && appSrc.includes(' · 主代理命中 '), 'WebUI 费用徽标必须分口径显示主代理 / 含子代理总命中');
    assert.ok(appSrc.includes(' · 命中 '), 'WebUI 费用徽标无子代理时保持旧文案「命中」');
    assert.ok(appSrc.includes('含子代理总命中率 ') && appSrc.includes('主代理命中率 '), '省钱仪表盘必须分口径显示主代理 / 含子代理总命中率');
    assert.ok(appSrc.indexOf("const hasSub=Number(bd.subCalls||0)>0||bd.subRate!=null;") > 0, '费用徽标分口径必须以子代理数据为条件');
  });
}

// 清理
try {
  for (const h of tmpHomes) fs.rmSync(h, { recursive: true, force: true });
} catch {}

console.log(`\ncache-attribution：${passed} 项通过 / ${failures.length} 项失败`);
if (failures.length) {
  for (const f of failures) console.error(`  ✗ ${f.name}：${f.msg}`);
  process.exit(1);
}
process.exit(0);
