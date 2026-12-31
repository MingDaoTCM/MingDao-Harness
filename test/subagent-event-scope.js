// 子代理事件作用域（v0.13.0，审计 H-06）的独立回归套件。
//
// 缺陷：`spawnTask` 把父 `sessionRef` 原样传给子代理，子代理与父代理共用同一个 `.events.ndjson`；
// 子代理自动压缩后写出的 `compact` 会被 `replayToMessages` 当成整份消息基线替换 → 父会话的
// 事件重放 / `loadSession` 事件派生 / 轮次摘要 / 悬空修补全被污染。
//
// 方案（本版选「同一侧车 + scope 字段」，不拆侧车）：
//   · 子代理事件带 `scope:'subagent'` + `agentId`（同一子代理的全部事件共用，用于审计归组）；
//   · 主代理事件**不写** `scope`（保持旧 `{seq,time,type,data}` 形状）；旧事件没有 scope → 按 main 读；
//   · 重放（replayToMessages）/ 轮次摘要（deriveTurnSummaries）/ 悬空剔除（findDangling）只认 main，
//     子代理的 compact/turn/tool/usage/message.append 不进父会话状态机；
//   · 审计仍可读：readEvents / readAfter 原样带出 `scope`/`agentId` 与子代理 `compact` 基线。
//
// 覆盖：① scope 纯函数；② 写入/读取形状与审计可读；③ 重放只认 main（旧事件兼容 + 混合日志）；
//       ④ 摘要/悬空/修补过滤；⑤ 端到端（桩 provider：父回合 task → 子代理真实自动压缩）对拍。
//
// 约定：`expect` 关键词就是断言原文——变异批次 batch116 靠它确认「红的是不是这条」。
//
// 运行：node test/subagent-event-scope.js（不依赖网络）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-subagent-event-scope-'));
process.env.MINGDAO_HOME = path.join(base, 'home');
delete process.env.MINGDAO_EVENT_SOURCE;
delete process.env.MINGDAO_EVENT_LOG;
fs.mkdirSync(path.join(process.env.MINGDAO_HOME, 'sessions'), { recursive: true });

const E = await import(pathToFileURL(path.join(srcDir, 'session-events.js')).href);
const S = await import(pathToFileURL(path.join(srcDir, 'session.js')).href);
const A = await import(pathToFileURL(path.join(srcDir, 'agent.js')).href);
const { createIO } = await import(pathToFileURL(path.join(srcDir, 'ui.js')).href);
const P = await import(pathToFileURL(path.join(root, 'scripts', 'event-parity.mjs')).href);
E.setEventLogEnabled(true);

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

try {
  // -------------------------------------------------------------------------
  // ① scope 纯函数：旧事件无 scope → main；只有 scope:'subagent' 才算子代理
  // -------------------------------------------------------------------------
  {
    assert.equal(E.EVENT_SCOPE_MAIN, 'main', '公开常量 EVENT_SCOPE_MAIN 必须是 main');
    assert.equal(E.EVENT_SCOPE_SUBAGENT, 'subagent', '公开常量 EVENT_SCOPE_SUBAGENT 必须是 subagent');
    assert.equal(E.eventScope({ type: 'turn.start', data: {} }), 'main', '旧事件没有 scope 时必须按 main 读');
    assert.equal(E.eventScope({ scope: 'main', type: 'turn.start', data: {} }), 'main', '显式 scope:main 即 main');
    assert.equal(E.eventScope({ scope: 'subagent', type: 'compact', data: {} }), 'subagent', 'scope:subagent 必须识别为子代理');
    assert.equal(E.eventScope({ scope: 'unknown' }), 'main', '未知 scope 必须保守按 main 处理');
    assert.equal(E.eventScope(null), 'main', 'eventScope(null) 不得抛异常');
    assert.equal(E.isMainEvent({ type: 'message.append', data: {} }), true, 'isMainEvent：旧事件无 scope → true');
    assert.equal(E.isMainEvent({ scope: 'subagent' }), false, 'isMainEvent：subagent → false');
    ok('① eventScope：旧事件无 scope 视为 main；只有 scope:subagent 才不是 main');
  }

  // -------------------------------------------------------------------------
  // ② 写入/读取：main 保持旧形状；子代理事件带 scope + agentId；审计可读；非法 scope 拒绝
  // -------------------------------------------------------------------------
  {
    const shapeFile = path.join(base, 'shape.events.ndjson');
    const r1 = E.appendEvent(shapeFile, {
      type: 'message.append',
      data: { message: { role: 'user', content: 'm1' } },
      at: 1700000000000,
    });
    assert.equal(r1.ok, true, `main 事件 append 必须成功：${r1.error}`);
    const r2 = E.appendEvent(shapeFile, {
      type: 'compact',
      data: { messages: [{ role: 'system', content: '子代理系统' }, { role: 'user', content: '子代理基线' }] },
      scope: 'subagent',
      agentId: 'sub-a',
      at: 1700000000001,
    });
    assert.equal(r2.ok, true, `子代理 compact append 必须成功：${r2.error}`);
    const r3 = E.appendEvent(shapeFile, { type: 'usage', data: { usage: { prompt_tokens: 1 } }, scope: 'subagent', at: 1700000000002 });
    assert.equal(r3.ok, true, `子代理 usage（无 agentId）append 必须成功：${r3.error}`);
    const bad = E.appendEvent(shapeFile, { type: 'turn.start', data: {}, scope: 'weird' });
    assert.equal(bad.ok, false, '未知 scope 必须被 appendEvent 拒绝（不得落盘）');
    assert.equal(bad.seq, undefined, '被拒绝的 append 不得分配 seq');

    const read = E.readEvents(shapeFile);
    assert.equal(read.ok, true, '事件文件必须可读');
    assert.equal(read.skipped, 0, '合法事件不得计入 skipped');
    assert.equal(read.events.length, 3, '非法 scope 的事件不得落盘（仍是 3 条）');
    assert.deepEqual(
      read.events[0],
      { seq: 1, time: 1700000000000, type: 'message.append', data: { message: { role: 'user', content: 'm1' } } },
      'main 事件必须保持旧的 {seq,time,type,data} 形状（不得新增 scope 键）'
    );
    assert.equal(Object.prototype.hasOwnProperty.call(read.events[0], 'scope'), false, 'main 事件不得带 scope 键');
    assert.equal(read.events[1].scope, 'subagent', '子代理事件读回后必须保留 scope:subagent');
    assert.equal(read.events[1].agentId, 'sub-a', '子代理事件读回后必须保留 agentId');
    assert.deepEqual(
      read.events[1].data.messages.map((m) => m.content),
      ['子代理系统', '子代理基线'],
      '子代理 compact 的 data.messages 必须原样可读（审计基线）'
    );
    assert.equal(read.events[2].scope, 'subagent', '第二条子代理事件同样带 scope');
    assert.equal(read.events[2].agentId, undefined, '未给 agentId 时不得造出空 agentId 字段');
    ok('② main 事件保持旧形状（无 scope 键）；子代理事件带 scope + agentId 写读往返');

    const after = E.readAfter(shapeFile, 0);
    assert.equal(after.ok, true, 'readAfter 必须成功');
    assert.equal(after.events.length, 3, 'readAfter 必须带出全部事件（含子代理事件）');
    assert.equal(after.events.filter((e) => e.scope === 'subagent').length, 2, 'readAfter（审计/事件 API 路径）必须能读到 2 条子代理事件');
    assert.equal(after.lastSeq, 3, 'readAfter 的 lastSeq 必须覆盖子代理事件');
    ok('③ 审计可读：readEvents / readAfter 都带出子代理事件的 scope、agentId 与 compact 基线');
  }

  // -------------------------------------------------------------------------
  // ③ 重放只认 main：旧格式（无 scope）仍是 main 基线；子代理 compact 不得替换父基线
  // -------------------------------------------------------------------------
  {
    const oldMain = [
      { seq: 1, time: 1, type: 'session.start', data: { session: 'x.jsonl', format: 2 } },
      { seq: 2, time: 2, type: 'message.append', data: { message: { role: 'user', content: '旧 u1' } } },
      { seq: 3, time: 3, type: 'message.append', data: { message: { role: 'assistant', content: '旧 a1' } } },
      { seq: 4, time: 4, type: 'compact', data: { messages: [{ role: 'system', content: '旧 S' }, { role: 'user', content: '旧摘要基线' }] } },
      { seq: 5, time: 5, type: 'message.append', data: { message: { role: 'assistant', content: '旧 a2' } } },
    ];
    assert.deepEqual(
      E.replayToMessages(oldMain).map((m) => m.content),
      ['旧 S', '旧摘要基线', '旧 a2'],
      '旧格式（无 scope）的 compact/message.append 必须仍按 main 重放'
    );
    ok('④ 向后兼容：旧格式（无 scope）的 compact 仍作为 main 基线生效');
  }

  {
    const mixed = [
      { seq: 1, time: 1, type: 'session.start', data: { format: 2 } },
      { seq: 2, time: 2, type: 'message.append', data: { message: { role: 'user', content: '父 u1' } } },
      { seq: 3, time: 3, type: 'message.append', data: { message: { role: 'assistant', content: '父 a1' } } },
      { seq: 4, time: 4, type: 'turn.start', data: {}, scope: 'subagent', agentId: 'sub-a' },
      { seq: 5, time: 5, type: 'message.append', data: { message: { role: 'user', content: '子代理内部 prompt' } }, scope: 'subagent', agentId: 'sub-a' },
      {
        seq: 6,
        time: 6,
        type: 'compact',
        data: { messages: [{ role: 'system', content: '子代理系统' }, { role: 'user', content: '子代理摘要基线' }] },
        scope: 'subagent',
        agentId: 'sub-a',
      },
      { seq: 7, time: 7, type: 'tool.start', data: { callId: 'sub-x', name: 'read' }, scope: 'subagent', agentId: 'sub-a' },
      { seq: 8, time: 8, type: 'tool.end', data: { callId: 'sub-x', name: 'read', ok: true }, scope: 'subagent', agentId: 'sub-a' },
      { seq: 9, time: 9, type: 'turn.end', data: { status: 'done' }, scope: 'subagent', agentId: 'sub-a' },
      { seq: 10, time: 10, type: 'message.append', data: { message: { role: 'user', content: '父 u2' } } },
      { seq: 11, time: 11, type: 'message.append', data: { message: { role: 'assistant', content: '父 a2' } } },
    ];
    const replayed = E.replayToMessages(mixed);
    assert.deepEqual(
      replayed.map((m) => m.content),
      ['父 u1', '父 a1', '父 u2', '父 a2'],
      '子代理 compact 不得替换父会话重放基线（重放必须等于父快照 + 后续父消息）'
    );
    assert.equal(replayed.some((m) => String(m.content).includes('子代理')), false, '子代理内部消息不得混入父会话重放');
    ok('⑤ 子代理 compact 不替换父基线：混合日志重放仍是父快照 + 后续父消息');
  }

  {
    const onlySubAppend = [
      { seq: 1, time: 1, type: 'message.append', data: { message: { role: 'user', content: '父消息' } } },
      { seq: 2, time: 2, type: 'message.append', data: { message: { role: 'user', content: '子代理消息' } }, scope: 'subagent', agentId: 's' },
    ];
    assert.deepEqual(
      E.replayToMessages(onlySubAppend).map((m) => m.content),
      ['父消息'],
      '子代理 message.append 不得混入父会话重放'
    );
    ok('⑥ 子代理 message.append 不进父会话重放');
  }

  {
    const mainThenSubCompact = [
      { seq: 1, time: 1, type: 'message.append', data: { message: { role: 'user', content: '父 u1' } } },
      { seq: 2, time: 2, type: 'compact', data: { messages: [{ role: 'system', content: '父 S' }, { role: 'user', content: '父摘要' }] } },
      {
        seq: 3,
        time: 3,
        type: 'compact',
        data: { messages: [{ role: 'system', content: '子 S' }, { role: 'user', content: '子摘要' }] },
        scope: 'subagent',
        agentId: 's',
      },
      { seq: 4, time: 4, type: 'message.append', data: { message: { role: 'assistant', content: '父 a1' } } },
    ];
    assert.deepEqual(
      E.replayToMessages(mainThenSubCompact).map((m) => m.content),
      ['父 S', '父摘要', '父 a1'],
      'main compact 仍必须生效，紧随其后的子代理 compact 不得覆盖 main 基线'
    );
    ok('⑦ main compact 之后混入子代理 compact：main 基线不被覆盖');
  }

  // -------------------------------------------------------------------------
  // ④ 轮次摘要 / 悬空 / 修补只认 main
  // -------------------------------------------------------------------------
  {
    const events = [
      { seq: 1, time: 1, type: 'turn.start', data: {} },
      { seq: 2, time: 2, type: 'step.start', data: {} },
      { seq: 3, time: 3, type: 'tool.start', data: { callId: 'm1', name: 'read' } },
      { seq: 4, time: 4, type: 'usage', data: { usage: { prompt_tokens: 11 } } },
      { seq: 5, time: 5, type: 'turn.end', data: { status: 'done' } },
      { seq: 6, time: 6, type: 'turn.start', data: {}, scope: 'subagent', agentId: 'sub-a' },
      { seq: 7, time: 7, type: 'step.start', data: {}, scope: 'subagent', agentId: 'sub-a' },
      { seq: 8, time: 8, type: 'step.start', data: {}, scope: 'subagent', agentId: 'sub-a' },
      { seq: 9, time: 9, type: 'tool.start', data: { callId: 's1', name: 'read' }, scope: 'subagent', agentId: 'sub-a' },
      { seq: 10, time: 10, type: 'usage', data: { usage: { prompt_tokens: 999 } }, scope: 'subagent', agentId: 'sub-a' },
      { seq: 11, time: 11, type: 'step.start', data: {}, scope: 'subagent', agentId: 'sub-a' },
      { seq: 12, time: 12, type: 'turn.end', data: { status: 'stalled' }, scope: 'subagent', agentId: 'sub-a' },
    ];
    const sums = E.deriveTurnSummaries(events);
    assert.equal(sums.length, 1, 'deriveTurnSummaries 只统计 main 轮次（子代理 turn.start 不得新增轮次）');
    assert.equal(sums[0].steps, 1, '子代理 step.start 不得计入父轮次 steps');
    assert.equal(sums[0].toolCalls, 1, '子代理 tool.start 不得计入父轮次 toolCalls');
    assert.equal(sums[0].usage?.prompt_tokens, 11, '子代理 usage 不得覆盖父轮次 usage');
    assert.equal(sums[0].status, 'done', '子代理 turn.end 不得改写父轮次 status');
    ok('⑧ deriveTurnSummaries：子代理 turn/step/tool/usage 不进父会话轮次摘要');
  }

  {
    const events = [
      { seq: 1, time: 1, type: 'turn.start', data: {}, scope: 'subagent', agentId: 's' },
      { seq: 2, time: 2, type: 'tool.start', data: { callId: 'sub-tool', name: 'read' }, scope: 'subagent', agentId: 's' },
      { seq: 3, time: 3, type: 'approval.asked', data: { requestId: 'sub-ask' }, scope: 'subagent', agentId: 's' },
    ];
    const d = E.findDangling(events);
    assert.deepEqual(
      [d.asks.length, d.tools.length, d.turns.length],
      [0, 0, 0],
      '子代理悬空 turn/tool/approval 不得被当成父会话悬空事件'
    );
    ok('⑨ findDangling 只认 main：子代理悬空 turn/tool/ask 不算父会话悬空');
  }

  {
    const repairFile = path.join(base, 'repair.events.ndjson');
    E.appendEvent(repairFile, { type: 'session.start', data: { session: 'repair.jsonl', format: 2 } });
    E.appendEvent(repairFile, { type: 'turn.start', data: { model: 'x' } }); // main 悬空（应被修补）
    E.appendEvent(repairFile, { type: 'turn.start', data: {}, scope: 'subagent', agentId: 'sub-r' });
    E.appendEvent(repairFile, { type: 'tool.start', data: { callId: 'sub-r-tool', name: 'read' }, scope: 'subagent', agentId: 'sub-r' });
    E.appendEvent(repairFile, { type: 'approval.asked', data: { requestId: 'sub-r-ask' }, scope: 'subagent', agentId: 'sub-r' });
    const before = E.readEvents(repairFile).events;
    const res = E.repairEventLog(repairFile, { reason: '测试：只修 main 悬空' });
    assert.equal(res.ok, true, `repairEventLog 必须成功：${res.error}`);
    assert.equal(res.repaired, 1, '只应为 main 悬空 turn 合成 1 条闭合事件（子代理悬空不得被修补）');
    assert.deepEqual(
      [res.dangling.asks.length, res.dangling.tools.length, res.dangling.turns.length],
      [0, 0, 1],
      '修复器报告的悬空只含 main（子代理的 turn/tool/ask 不算）'
    );
    const after = E.readEvents(repairFile).events;
    assert.equal(after.length, before.length + 1, '只追加 1 条 main 闭合事件');
    const added = after.slice(before.length);
    assert.equal(added[0].type, 'turn.end', '追加的必须是 main 悬空 turn 的 turn.end');
    assert.equal(E.eventScope(added[0]), 'main', '修补合成的闭合事件必须是 main 作用域（不得给子代理写 main 事件）');
    assert.equal(Object.prototype.hasOwnProperty.call(added[0], 'scope'), false, 'main 闭合事件保持旧形状（无 scope 键）');
    assert.equal(after.filter((e) => e.scope === 'subagent').length, 3, '子代理事件必须原样保留（审计可读）');
    assert.deepEqual(E.findDangling(after).turns, [], '修复后 main 不再有悬空 turn');
    ok('⑩ repairEventLog：只为 main 悬空合成闭合事件，子代理悬空原样保留、不污染父会话');
  }

  // -------------------------------------------------------------------------
  // ⑤ 端到端：桩 provider，父回合 task → 子代理真实自动压缩 → 共享侧车按 scope 区分
  //    （不跑真模型；子代理确实走到 runTurnInner 的 emitEvent('compact') 分支）
  // -------------------------------------------------------------------------
  {
    const workDir = path.join(base, 'work');
    fs.mkdirSync(workDir, { recursive: true });
    const bigLines = [];
    for (let i = 0; i < 220; i += 1) bigLines.push(`line ${i}: ` + 'alpha beta gamma delta epsilon zeta eta theta '.repeat(2));
    fs.writeFileSync(path.join(workDir, 'big.txt'), bigLines.join('\n'));
    const bigPrompt = '请仔细阅读 big.txt 并汇报。' + '要点说明：'.repeat(120) + ' alpha beta gamma delta '.repeat(250);

    const sessionFile = path.join(process.env.MINGDAO_HOME, 'sessions', 'scope-e2e.jsonl');
    const messages = [
      { role: 'system', content: '你是父代理（测试桩）' },
      { role: 'user', content: '派一个子代理去读 big.txt 并汇报' },
    ];
    S.appendMessages(sessionFile, messages);

    let parentReqs = 0;
    let subReqs = 0;
    let summaryReqs = 0;
    const provider = {
      async chat(req) {
        const sys = String(req.messages?.[0]?.content || '');
        if (sys.includes('会话压缩器')) {
          summaryReqs += 1;
          return {
            text: JSON.stringify({ summary: '子代理已读 big.txt（压缩摘要）' }),
            reasoning: '',
            finish: 'stop',
            usage: { prompt_tokens: 100, completion_tokens: 20 },
            toolCalls: null,
          };
        }
        // v0.16.0 U-CACHE：子代理共享父 system，识别 user 里的 delegation；子代理压缩后 delegation 会被摘要替换，
        // 故同时用子代理专属工具调用 id（sub-read-*）识别压缩后的子代理请求（仅测试桩判据）。
        const isSubReq = (req.messages || []).some((/** @type {any} */ m) => (m?.role === 'user' && String(m?.content || '').includes('<subagent_delegation>')) || (m?.role === 'tool' && String(m?.tool_call_id || '').startsWith('sub-read-')));
        if (isSubReq) {
          subReqs += 1;
          if (subReqs <= 2) {
            return {
              text: '',
              reasoning: '',
              finish: 'tool_calls',
              usage: { prompt_tokens: 200, completion_tokens: 20 },
              toolCalls: [
                { id: `sub-read-${subReqs}`, type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: 'big.txt' }) } },
              ],
            };
          }
          return { text: '子代理结论', reasoning: '', finish: 'stop', usage: { prompt_tokens: 200, completion_tokens: 20 }, toolCalls: null };
        }
        parentReqs += 1;
        if (parentReqs === 1) {
          return {
            text: '',
            reasoning: '',
            finish: 'tool_calls',
            usage: { prompt_tokens: 100, completion_tokens: 20 },
            toolCalls: [
              {
                id: 'task-1',
                type: 'function',
                function: {
                  name: 'task',
                  arguments: JSON.stringify({ description: '读大文件', prompt: bigPrompt, readOnly: true }),
                },
              },
            ],
          };
        }
        return { text: '父代理完成', reasoning: '', finish: 'stop', usage: { prompt_tokens: 100, completion_tokens: 20 }, toolCalls: null };
      },
    };

    const agent = A.createAgent({
      provider,
      permission: { mode: 'auto', async check() { return true; } },
      io: createIO({ quiet: true }),
      modelName: 'deepseek-v4-flash',
      workingDir: workDir,
      cfg: { permission: 'auto', autoCompact: true, contextBudget: 5000, maxRounds: 1, ledger: false },
      maxSteps: 8,
      sessionRef: { file: sessionFile, name: 'scope-e2e.jsonl' },
    });

    const initialLen = messages.length;
    const warns = [];
    const origWarn = console.warn;
    console.warn = (...args) => {
      warns.push(args.map(String).join(' '));
    };
    try {
      await agent.runTurn(messages);
    } finally {
      console.warn = origWarn;
    }
    // 把本回合新增的父消息按 CLI/Web 的同一路径落盘（双写 message.append 到共享侧车）
    S.appendMessages(sessionFile, messages.slice(initialLen));

    assert.equal(parentReqs, 2, '夹具前提：父回合恰好 2 次模型请求（task 调用 + 收尾）');
    assert.ok(subReqs >= 3, `夹具前提：子代理至少 3 次模型请求（2 次 read + 收尾），实际 ${subReqs}`);
    assert.ok(summaryReqs >= 1, `夹具前提：子代理必须真实触发过自动压缩（摘要请求 ≥1），实际 ${summaryReqs}`);

    const evFile = E.eventFileFor(sessionFile);
    const read = E.readEvents(evFile);
    assert.equal(read.ok, true, '端到端事件文件必须可读');
    assert.equal(read.skipped, 0, '端到端事件文件不得有坏行');
    const subEvents = read.events.filter((e) => E.eventScope(e) === 'subagent');
    const mainEvents = read.events.filter((e) => E.eventScope(e) === 'main');
    const subCompacts = subEvents.filter((e) => e.type === 'compact');
    assert.ok(subCompacts.length >= 1, `端到端：子代理必须在共享侧车写出至少 1 条带 scope 的 compact（实际 ${subCompacts.length}）`);
    assert.equal(mainEvents.filter((e) => e.type === 'compact').length, 0, '父回合没有压缩：main 事件中不得出现 compact');
    assert.ok(
      subEvents.every((e) => e.scope === 'subagent' && typeof e.agentId === 'string' && e.agentId.startsWith('sub-')),
      '端到端：每条子代理事件都必须带 scope:subagent 与 sub-* 的 agentId'
    );
    assert.equal(new Set(subEvents.map((e) => e.agentId)).size, 1, '端到端：一次 spawnTask 的子代理事件必须共用同一 agentId');
    ok('⑪ 端到端：父回合派子代理并触发自动压缩 → 子代理事件带 scope:subagent + agentId 写入共享侧车');

    const replayed = E.replayToMessages(read.events);
    assert.deepEqual(replayed, messages, '子代理 compact 后事件重放仍必须等于父会话消息快照（不被子代理内容替换）');
    assert.equal(
      replayed.some((m) => String(m.content).includes('子代理系统') || String(m.content).includes('子代理摘要')),
      false,
      '父会话重放不得出现子代理 compact 基线 / 摘要'
    );
    ok('⑫ 端到端：子代理 compact 后父会话重放仍以父快照为基线（与父消息数组逐条一致）');

    const parity = P.parityOf(sessionFile);
    assert.equal(parity.status, 'pass', `端到端：event-parity 对拍必须 pass（实际 ${parity.status}：${parity.reason}）`);
    const loaded = S.loadSession(sessionFile, { eventSource: 'events' });
    assert.deepEqual(loaded.messages, messages, 'loadSession 事件派生必须与父消息数组一致');
    assert.equal(
      warns.filter((w) => w.includes('事件源对拍不一致')).length,
      0,
      'loadSession 不得因事件源对拍不一致而回退消息数组（不得出现对拍警告）'
    );
    ok('⑬ 端到端：event-parity = pass、loadSession 采用事件派生且零对拍回退告警');

    const audit = E.readAfter(evFile, 0).events;
    const auditSub = audit.filter((e) => e.scope === 'subagent');
    assert.equal(auditSub.length, subEvents.length, 'readAfter 必须带出全部子代理审计事件');
    assert.ok(
      auditSub.some((e) => e.type === 'compact' && Array.isArray(e.data?.messages) && e.data.messages.length >= 1),
      '审计侧必须仍能读到子代理 compact 的完整基线'
    );
    assert.ok(
      auditSub.some((e) => e.type === 'turn.start') && auditSub.some((e) => e.type === 'tool.start') && auditSub.some((e) => e.type === 'usage'),
      '审计侧必须仍能读到子代理 turn/tool/usage 事件'
    );
    ok('⑭ 端到端：审计侧（readEvents / readAfter）可读到子代理 compact/turn/tool/usage，并按 scope+agentId 归组');

    const sums = E.deriveTurnSummaries(read.events);
    assert.equal(sums.length, 1, '端到端：父会话只应派生 1 个 main turn（子代理 turn 不得新增轮次）');
    assert.equal(sums[0].steps, 2, '端到端：父回合 main steps 必须是 2（子代理 steps 不计入）');
    assert.equal(sums[0].toolCalls, 1, '端到端：父回合 main toolCalls 必须是 1（task；子代理 read 不计入）');
    ok('⑮ 端到端：deriveTurnSummaries 只派生 main 轮次（子代理 steps / read 调用不计入）');

    assert.ok(mainEvents.every((e) => !('scope' in e)), '端到端：main 事件不得带 scope 键（保持旧事件形状）');
    assert.ok(
      mainEvents.some((e) => e.type === 'turn.start') && mainEvents.some((e) => e.type === 'turn.end'),
      '端到端：父回合的 main turn.start / turn.end 必须完整'
    );
    ok('⑯ 端到端：main 事件保持旧 {seq,time,type,data} 形状；子代理事件按 scope 独立可辨');
  }

  // -------------------------------------------------------------------------
  // ⑥ event-parity 分类只看 main：子代理 compact 不能把真正的父会话重放回归洗成 incomplete
  // -------------------------------------------------------------------------
  {
    const parityHome = path.join(base, 'parity-home');
    const parityDir = path.join(parityHome, 'sessions');
    fs.mkdirSync(parityDir, { recursive: true });
    const parityFile = path.join(parityDir, 'p.jsonl');
    fs.writeFileSync(
      parityFile,
      [
        JSON.stringify({ role: 'user', content: 'u' }),
        JSON.stringify({ role: 'assistant', content: '文件里的父消息' }),
      ].join('\n') + '\n'
    );
    const parityEv = E.eventFileFor(parityFile);
    E.appendEvent(parityEv, { type: 'session.start', data: { session: 'p.jsonl', format: 2 } });
    E.appendEvent(parityEv, { type: 'message.append', data: { message: { role: 'user', content: 'u' } } });
    E.appendEvent(parityEv, { type: 'message.append', data: { message: { role: 'assistant', content: '事件里的父消息（不一致）' } } });
    E.appendEvent(parityEv, {
      type: 'compact',
      data: { messages: [{ role: 'system', content: '子代理系统' }, { role: 'user', content: '子代理摘要' }] },
      scope: 'subagent',
      agentId: 'sub-p',
    });
    const parityWarns = [];
    const origWarn2 = console.warn;
    console.warn = (...args) => {
      parityWarns.push(args.map(String).join(' '));
    };
    let parity;
    try {
      parity = P.parityOf(parityFile);
    } finally {
      console.warn = origWarn2;
    }
    assert.equal(
      parity.status,
      'fail',
      '子代理 compact 不得把父会话重放不一致误判成 incomplete（main 没有 compact/messages.replace → 必须 fail）'
    );
    assert.ok(
      parityWarns.some((w) => w.includes('事件源对拍不一致')),
      '（夹具前提）父会话重放不一致必须产生可见的 loadSession 对拍告警'
    );
    assert.equal(parity.reason.includes('第 2 条不同'), true, '父会话重放不一致的 fail 原因必须带 diffMessages 的差异说明');
    ok('⑰ event-parity 分类只看 main：子代理 compact 不能把父会话重放不一致洗成 incomplete');
  }

  // -------------------------------------------------------------------------
  // ⑦ 旧 ndjson 文件（直接写盘、无 scope 字段）向后兼容
  // -------------------------------------------------------------------------
  {
    const legacyFile = path.join(base, 'legacy.events.ndjson');
    fs.writeFileSync(
      legacyFile,
      [
        JSON.stringify({ seq: 1, time: 1, type: 'session.start', data: { session: 'legacy.jsonl', format: 2 } }),
        JSON.stringify({ seq: 2, time: 2, type: 'message.append', data: { message: { role: 'user', content: '旧 u' } } }),
        JSON.stringify({ seq: 3, time: 3, type: 'compact', data: { messages: [{ role: 'system', content: '旧 S' }, { role: 'user', content: '旧摘要' }] } }),
        JSON.stringify({ seq: 4, time: 4, type: 'message.append', data: { message: { role: 'assistant', content: '旧 a' } } }),
      ].join('\n') + '\n'
    );
    const read = E.readEvents(legacyFile);
    assert.equal(read.ok, true, '旧格式 ndjson 必须可读');
    assert.equal(read.skipped, 0, '旧格式 ndjson 不得被计入 skipped');
    assert.equal(read.events.every((e) => !('scope' in e)), true, '旧 ndjson 读回不得凭空多出 scope 字段');
    assert.equal(read.events.every((e) => E.eventScope(e) === 'main'), true, '旧格式事件必须全部按 main 处理');
    assert.deepEqual(
      E.replayToMessages(read.events).map((m) => m.content),
      ['旧 S', '旧摘要', '旧 a'],
      '旧格式事件（无 scope）必须按 main 正常重放（compact 生效）'
    );
    ok('⑱ 旧 ndjson 文件兼容：无 scope 字段照常读、照常按 main 重放');
  }
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}

console.log(`\n子代理事件作用域：${passed} 项全部通过`);
