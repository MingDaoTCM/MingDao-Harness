// v0.13.2 U4 长流 / 长会话 / 恢复 回归套件（docs/PLAN-v0.13.0.md §U4）。
//
// 覆盖（零网络、不启动浏览器；真实逻辑优先抽 app.js 源码片段 + 最小假 DOM/假时钟跑）：
//   ① U4-1 消息窗口纯函数（1000 条只渲染最后 60 条 + 「加载更早」边界 + 滚动锚点）
//   ② U4-1 假 DOM 跑真实 renderSessionWindowMessages：1000 条 → 60 个消息节点，且是**最新尾段**
//   ③ U4-2 退避 / 恢复判定纯函数（指数退避封顶、已恢复 / 重连中 / 可能缺少中间步骤）
//   ④ U4-2 假时钟 + 假 fetch 跑真实 recoverStreamAfterDrop（/api/events?after= 游标、URL 不带 token）
//   ⑤ U4-2 运行条状态标签 + 读屏播报（重连中… / 已恢复 / 可能缺少中间步骤）
//   ⑥ U4-3 流式节流（50–100ms）+ document.hidden 暂停轮询 + 长代码预览限行
//   ⑦ U4-4 回到底部策略：纯函数 + 假 DOM（上滚不抢滚、有新内容 ↓ 胶囊、点击恢复跟随）
//   ⑧ U4-5 设置保存契约：脏检查、保存失败不关弹窗 + 行内错误、await 成功才关弹窗
//
// 运行：node test/ui-u4.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as VM from '../src/web/viewmodel.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const webDir = path.join(root, 'src', 'web');
const appSrc = fs.readFileSync(path.join(webDir, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ui-u4[${name}]`);
};

/** 取两个锚点之间的源码（锚点缺失时 assert 失败，避免空切片假绿）。 */
function between(src, from, to, label) {
  const a = src.indexOf(from);
  const b = src.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `（前置）应能定位源码切片：${label || from}`);
  return src.slice(a, b);
}

// ===========================================================================
// ① U4-1 消息窗口纯函数
// ===========================================================================
{
  const w = VM.msgWindowView(1000, 60);
  assert.equal(w.start, 940, '窗口只渲染最后 shown 条（1000 条 / shown=60 → start=940）');
  assert.equal(w.count, 60, '1000 条消息的窗口 count 必须是 60（不随消息数线性增长）');
  assert.equal(w.hiddenEarlier, 940, 'hiddenEarlier 必须是还没渲染的 940 条');
  assert.equal(w.canLoadEarlier, true, '1000 条时必须有「加载更早」');
  assert.equal(w.nextBatch, 60, 'nextBatch 一次补 60 条');
  assert.equal(VM.msgWindowView(60, 60).canLoadEarlier, false, '60 条以内没有更早的消息（不显示加载更早）');
  assert.equal(VM.msgWindowView(0, 60).count, 0, '空会话窗口为空');
  assert.equal(VM.msgWindowView(0, 60).canLoadEarlier, false, '空会话不得显示加载更早');
  assert.equal(VM.msgWindowView(200, 60).start, 140, '200 条时也只渲染最后 60 条');
  assert.equal(VM.msgWindowView(1000, 120).start, 880, 'shown 增大到 120 → start=880（加载更早后的窗口）');
  assert.equal(VM.msgWindowView(1000).start, 940, '缺省 shown 使用 MSG_WINDOW_DEFAULT=60');
  assert.equal(VM.msgWindowView(1000, 60).count < 1000, true, '窗口 count 必须小于总数（不是全量渲染）');
  ok('① U4-1 窗口切片：1000 条 → 最后 60 条 / canLoadEarlier / nextBatch=60');

  // 滚动锚点：prepend 前 scrollTop=0 / scrollHeight=1000；prepend 后 scrollHeight=1600 → 600（原第一条不动）。
  assert.equal(VM.scrollTopAfterPrepend({ prevTop: 0, prevHeight: 1000, nextHeight: 1600 }), 600,
    '加载更早后滚动锚点：scrollTop 必须加上 scrollHeight 的差值（首条可见消息不跳动）');
  assert.equal(VM.scrollTopAfterPrepend({ prevTop: 300, prevHeight: 1000, nextHeight: 1000 }), 300,
    '加载更早后滚动锚点：高度不变时 scrollTop 原样');
  assert.equal(VM.scrollTopAfterPrepend({ prevTop: 5, prevHeight: 1000, nextHeight: 900 }), 5,
    '加载更早后滚动锚点：高度变小不得出现负 scrollTop');
  assert.equal(VM.scrollTopAfterPrepend(null), 0, '加载更早后滚动锚点：缺参归 0 不抛错');
  ok('② U4-1 滚动锚点：加载更早后 scrollTop 加高度差（不跳动）');

  // 边界：窗口切片不越界、不返回负数。
  const neg = VM.msgWindowView(-5, 60);
  assert.equal(neg.count, 0, '负数/坏 total 归 0');
  assert.equal(neg.start, 0, '负数/坏 total 的 start 归 0');
  assert.equal(VM.msgWindowView(5, 0).count, 5, 'shown=0 坏值按默认窗口算（至少显示全部短会话）');
  ok('③ U4-1 窗口边界：负 total / 坏 shown 不越界不抛错');
}

// ===========================================================================
// ② U4-1 假 DOM：真实 renderSessionWindowMessages 在 1000 条消息下只建 60 个消息节点
// ===========================================================================
{
  const winSrc = between(appSrc, 'function renderSessionWindowMessages(messages, shown){', '// ==== /U4-1 窗口渲染 ====', 'U4-1 窗口渲染');
  /** @type {any[]} */
  const created = [];
  const addUser = (content, ts) => { const el = { role: 'user', content, ts }; created.push(el); return el; };
  const newAiMsg = (ts) => { const el = { role: 'assistant', ts, _content: { innerHTML: '' } }; created.push(el); return el; };
  const aiContent = (el) => el._content;
  const renderMarkdown = (s) => String(s);
  const appHistoryHtml = (c) => String(c);
  const fn = new Function('msgWindowView', 'addUser', 'newAiMsg', 'aiContent', 'renderMarkdown', 'appHistoryHtml',
    winSrc + '\nreturn renderSessionWindowMessages;'
  )(VM.msgWindowView, addUser, newAiMsg, aiContent, renderMarkdown, appHistoryHtml);

  const msgs = Array.from({ length: 1000 }, (_, i) => (i % 2 === 0
    ? { role: 'user', content: 'u' + i, ts: 't' + i }
    : { role: 'assistant', content: 'a' + i, ts: 't' + i }));
  const win = fn(msgs, VM.MSG_WINDOW_DEFAULT);
  assert.equal(created.length, 60, '1000 条消息：DOM 只渲染 60 个消息节点（节点数不随消息数线性增长）');
  assert.equal(win.start, 940, '窗口渲染从下标 940 开始');
  assert.equal(created[0].content, msgs[940].content, '窗口第一条 = 第 940 条消息（更早的不建 DOM）');
  assert.equal(created[created.length - 1]._content.innerHTML, msgs[999].content, '窗口必须包含最新（活跃）尾段：最后一条消息在 DOM 里');
  assert.ok(created.length < msgs.length / 10, '窗口节点数必须远小于消息总数');

  // 60 条消息渲染 60 个；1000 条也是 60 个 → 节点数不随消息数增长。
  created.length = 0;
  fn(msgs.slice(0, 60), VM.MSG_WINDOW_DEFAULT);
  assert.equal(created.length, 60, '60 条消息渲染 60 个节点');
  assert.equal(created.length, 60, '1000 条消息与 60 条消息渲染的节点数相同（不随消息数增长）');
  ok('④ U4-1 假 DOM：1000 条 → 60 个节点（不是 1000），且是含最新尾段的窗口');

  // 接线断言：loadSession 必须走窗口渲染（不是旧的 for 全量循环）；「加载更早」按钮/锚点已接上。
  const loadSrc = between(appSrc, 'async function loadSession(file){', '\n\n// §138：', 'loadSession');
  assert.ok(/const win=renderSessionWindowMessages\(sessionMessages, sessionShownCount\);/.test(loadSrc),
    'loadSession 必须按窗口渲染（调用 renderSessionWindowMessages(sessionMessages, sessionShownCount)）');
  assert.ok(/sessionShownCount=MSG_WINDOW_DEFAULT;/.test(loadSrc), 'loadSession 必须把窗口重置为 MSG_WINDOW_DEFAULT');
  assert.ok(/syncLoadEarlierButton\(\);/.test(loadSrc), 'loadSession 必须接上「加载更早」按钮');
  assert.ok(/eventCursor=Number\(j\.lastEventSeq\)\|\|0;/.test(loadSrc), 'loadSession 必须记下事件游标 lastEventSeq（/api/events after 用）');
  assert.ok(!/for\(const m of j\.messages\|\|\[\]\)/.test(loadSrc), 'loadSession 不得再全量遍历 j.messages 建 DOM');
  assert.ok(/function loadEarlierMessages\(\)\{/.test(appSrc) && /scrollTopAfterPrepend\(\{prevTop, prevHeight, nextHeight:scroller\.scrollHeight\}\)/.test(appSrc),
    '「加载更早」必须用 scrollTopAfterPrepend 保持滚动锚点');
  assert.ok(/id='loadEarlierBtn'/.test(appSrc) || /id="loadEarlierBtn"/.test(appSrc), '必须有动态「加载更早」按钮');
  ok('⑤ U4-1 接线：loadSession 走窗口 + 加载更早按钮 + 滚动锚点 + 事件游标');
}

// ===========================================================================
// ③ U4-2 退避 / 恢复判定纯函数
// ===========================================================================
{
  assert.equal(VM.RECONNECT_MAX_ATTEMPTS, 5, '重连必须有上限：最多 5 次');
  assert.equal(VM.reconnectDelay(1), 400, '第 1 次退避 400ms');
  assert.equal(VM.reconnectDelay(2), 800, '第 2 次退避 800ms（×2）');
  assert.equal(VM.reconnectDelay(3), 1600, '第 3 次退避 1600ms（×2）');
  assert.equal(VM.reconnectDelay(4), 3200, '第 4 次退避 3200ms（×2）');
  assert.equal(VM.reconnectDelay(5), 6400, '第 5 次退避 6400ms（×2）');
  assert.equal(VM.reconnectDelay(6), 8000, '退避必须封顶 8000ms（不无限增长）');
  assert.equal(VM.reconnectDelay(100), 8000, '大 attempt 仍然封顶 8000ms');
  assert.equal(VM.reconnectDelay(0), 400, '坏 attempt 按 1 处理');
  assert.equal(VM.reconnectDelay(2) / VM.reconnectDelay(1), 2, '退避是指数增长（相邻 ×2）');
  ok('⑥ U4-2 指数退避：400/800/1600/3200/6400，封顶 8000ms，最多 5 次');

  const since = 1_000_000;
  const userMsg = { role: 'user', content: '帮我查一下' };
  const asstMsg = { role: 'assistant', content: '好的，结论是 42。' };
  const evTurn = [{ type: 'turn.start', time: since + 10 }, { type: 'step.start', time: since + 20 }];

  const recovered = VM.recoveryVerdict({ events: evTurn, snapshotMessages: [userMsg, asstMsg], userText: '帮我查一下', rawText: '好的，结论', since, attempt: 1, maxAttempts: 5 });
  assert.equal(recovered.state, 'recovered', '快照已含本轮 assistant 正文且无丢失工具步 → 已恢复');
  assert.equal(recovered.lostSteps, 0, '无 tool.start → lostSteps=0');

  const retry = VM.recoveryVerdict({ events: [], snapshotMessages: [userMsg], userText: '帮我查一下', rawText: '', since, attempt: 1, maxAttempts: 5 });
  assert.equal(retry.state, 'retry', '快照里还没本轮 assistant、还有重试额度 → retry');
  assert.equal(retry.textRecovered, false, '还没拿到正文 → textRecovered=false');

  const gapAtMax = VM.recoveryVerdict({ events: [], snapshotMessages: [userMsg], userText: '帮我查一下', rawText: '', since, attempt: 5, maxAttempts: 5 });
  assert.equal(gapAtMax.state, 'gap', '重试到上限仍没有本轮 assistant → 可能缺少中间步骤（gap）');

  const stillRetry = VM.recoveryVerdict({ events: [], snapshotMessages: [userMsg], userText: '帮我查一下', rawText: '', since, attempt: 4, maxAttempts: 5 });
  assert.equal(stillRetry.state, 'retry', '第 4/5 次仍可重试');

  const toolLost = VM.recoveryVerdict({
    events: [{ type: 'tool.start', time: since + 5 }],
    snapshotMessages: [userMsg, asstMsg], userText: '帮我查一下', rawText: '好的，结论', since, attempt: 1, maxAttempts: 5,
  });
  assert.equal(toolLost.state, 'gap', '正文回来但事件里有 tool.start 丢失 → 可能缺少中间步骤（gap）');
  assert.equal(toolLost.lostSteps, 1, 'lostSteps 统计本轮 tool.start 的数量');

  const oldTool = VM.recoveryVerdict({
    events: [{ type: 'tool.start', time: since - 5000 }],
    snapshotMessages: [userMsg, asstMsg], userText: '帮我查一下', rawText: '好的，结论', since, attempt: 1, maxAttempts: 5,
  });
  assert.equal(oldTool.state, 'recovered', '本轮开始（since）之前的 tool.start 不得算丢失（旧轮次事件不算）');
  assert.equal(oldTool.lostSteps, 0, '旧轮次 tool.start 不进 lostSteps');

  const wrongUser = VM.recoveryVerdict({ events: [], snapshotMessages: [{ role: 'user', content: '别的问题' }, asstMsg], userText: '帮我查一下', rawText: '好的，结论', since, attempt: 1, maxAttempts: 5 });
  assert.equal(wrongUser.state, 'retry', '快照最后一条 assistant 不属于本次 user 消息 → 不得算已恢复');

  const wrongText = VM.recoveryVerdict({ events: [], snapshotMessages: [userMsg, { role: 'assistant', content: '完全不同的回答' }], userText: '帮我查一下', rawText: '好的，结论', since, attempt: 1, maxAttempts: 5 });
  assert.equal(wrongText.state, 'retry', '流式已收到的正文与快照对不上 → 不得算已恢复');

  const noRaw = VM.recoveryVerdict({ events: [], snapshotMessages: [userMsg, asstMsg], userText: '帮我查一下', rawText: '', since, attempt: 1, maxAttempts: 5 });
  assert.equal(noRaw.state, 'recovered', '还没收到任何正文时（rawText 空）以快照为准 → 已恢复');
  ok('⑦ U4-2 恢复判定：已恢复 / retry / gap（tool 丢失、到达上限、旧事件不计）');
}

// ===========================================================================
// ④ U4-2 假时钟 + 假 fetch 跑真实 recoverStreamAfterDrop
// ===========================================================================
{
  const recSrc = between(appSrc, 'async function recoverStreamAfterDrop(opts){', '// ==== /U4-2 ====', 'U4-2 恢复编排');
  assert.ok(!/token/i.test(recSrc), '恢复请求 URL 不得带 token（token 仍只走 X-MingDao-Token 头）');
  assert.ok(/\/api\/events\?file=\x27\+encodeURIComponent\(o\.file\)\+\x27&after=\x27\+cursor/.test(recSrc),
    '恢复必须按 /api/events?file=&after=<event 游标> 重放事件');
  assert.ok(/\/api\/session\?file=\x27\+encodeURIComponent\(o\.file\)/.test(recSrc), '恢复必须取 /api/session 快照');
  assert.ok(/\/api\/events\?file=/.test(appSrc), 'app.js 必须引用 /api/events?file=');
  assert.ok(/X-MingDao-Token/.test(appSrc), 'token 仍走 X-MingDao-Token 头（fetch 包装）');
  const recover = new Function('reconnectDelay', 'recoveryVerdict', 'RECONNECT_MAX_ATTEMPTS',
    recSrc + '\nreturn recoverStreamAfterDrop;')(VM.reconnectDelay, VM.recoveryVerdict, VM.RECONNECT_MAX_ATTEMPTS);

  const since = 2_000_000;
  const userMsg = { role: 'user', content: '你好' };
  const asstMsg = { role: 'assistant', content: '你好，世界' };

  // —— 第 1 次就补齐：sleep 记录到 400ms 一次；游标推进到 lastSeq；事件 + 快照各取一次 ——
  {
    const urls = [];
    const sleeps = [];
    const fetchFn = async (u) => {
      urls.push(u);
      if (u.startsWith('/api/events')) return { ok: true, json: async () => ({ ok: true, seqKind: 'event', lastSeq: 17, events: [{ seq: 16, time: since + 5, type: 'turn.start' }] }) };
      return { ok: true, json: async () => ({ ok: true, messages: [userMsg, asstMsg] }) };
    };
    const rec = await recover({ file: 'abc.jsonl', afterEventSeq: 0, userText: '你好', rawText: '你好，世', since, sleep: async (ms) => { sleeps.push(ms); }, fetchFn });
    assert.equal(rec.state, 'recovered', '首次重试拿到快照 → recovered');
    assert.equal(rec.attempts, 1, '首次重试就恢复 → attempts=1');
    assert.equal(rec.eventCursor, 17, '恢复后事件游标必须推进到 lastSeq（17）');
    assert.deepEqual(sleeps, [400], '首次重试前只等 400ms（指数退避第 1 档）');
    assert.ok(urls[0].includes('/api/events?file=abc.jsonl&after=0'), '/api/events 必须带 file 与 after=<游标>');
    assert.ok(urls[1].includes('/api/session?file=abc.jsonl'), '恢复必须用同一个 file 取会话快照');
    assert.ok(!urls.join(' ').toLowerCase().includes('token'), '恢复请求 URL 绝不带 token');
  }

  // —— 第 1 次只有 user 消息（还没落 assistant）→ 等 800ms 再来；第 2 次补齐 ——
  {
    const sleeps = [];
    let sessionCalls = 0;
    const urls = [];
    const fetchFn = async (u) => {
      urls.push(u);
      if (u.startsWith('/api/events')) return { ok: true, json: async () => ({ ok: true, lastSeq: 20, events: [] }) };
      sessionCalls += 1;
      return { ok: true, json: async () => ({ ok: true, messages: sessionCalls === 1 ? [userMsg] : [userMsg, asstMsg] }) };
    };
    const rec = await recover({ file: 'abc.jsonl', afterEventSeq: 17, userText: '你好', rawText: '你好', since, sleep: async (ms) => { sleeps.push(ms); }, fetchFn });
    assert.equal(rec.state, 'recovered', '第 2 次重试补齐 → recovered');
    assert.equal(rec.attempts, 2, '第 2 次才补齐 → attempts=2');
    assert.deepEqual(sleeps, [400, 800], '两次重试的退避必须是 400ms / 800ms（指数增长）');
    assert.equal(rec.eventCursor, 20, '游标必须推进到最新 lastSeq（20）');
    const evUrls = urls.filter((u) => u.startsWith('/api/events'));
    assert.ok(evUrls[0].includes('&after=17'), 'events 的 after 必须从上次游标 17 开始');
    assert.ok(evUrls[1].includes('&after=20'), '第 2 次重试的 events after 必须用上一轮更新后的游标 20（按 seq 重放）');
  }

  // —— 一直补不齐（只有 user 快照 + tool.start 事件）→ 5 次后 gap（有上限，不无限重连） ——
  {
    const sleeps = [];
    const fetchFn = async (u) => {
      if (u.startsWith('/api/events')) return { ok: true, json: async () => ({ ok: true, lastSeq: 30, events: [{ seq: 30, time: since + 1, type: 'tool.start' }] }) };
      return { ok: true, json: async () => ({ ok: true, messages: [userMsg] }) };
    };
    const rec = await recover({ file: 'abc.jsonl', afterEventSeq: 17, userText: '你好', rawText: '', since, sleep: async (ms) => { sleeps.push(ms); }, fetchFn });
    assert.equal(rec.state, 'gap', '5 次都补不齐 → gap（可能缺少中间步骤）');
    assert.equal(rec.attempts, 5, '最多重连 5 次（有上限）');
    assert.deepEqual(sleeps, [400, 800, 1600, 3200, 6400], '5 次重试退避 = 400/800/1600/3200/6400');
    assert.equal(rec.lostSteps, 1, 'gap 时带出丢失的 tool.start 数量（1）');
  }

  // —— 新会话首轮（没有 file）：不猜、不发事件请求；到上限 gap ——
  {
    const sleeps = [];
    let calls = 0;
    const fetchFn = async () => { calls += 1; return { ok: true, json: async () => ({ ok: true, messages: [] }) }; };
    const rec = await recover({ file: null, afterEventSeq: 0, userText: '你好', rawText: '', since, sleep: async (ms) => { sleeps.push(ms); }, fetchFn });
    assert.equal(rec.state, 'gap', '没有会话文件（新会话首轮）→ 只能退避到上限后 gap');
    assert.equal(calls, 0, '没有 file 时不得瞎猜 URL 发请求');
    assert.equal(sleeps.length, 5, '没有 file 也走满 5 次退避（有上限）');
  }
  ok('⑧ U4-2 恢复编排：假时钟跑 400/800/1600/3200/6400 · after 游标 · 无 token · 上限 gap');
}

// ===========================================================================
// ⑤ U4-2 运行条状态 + 读屏播报
// ===========================================================================
{
  assert.equal(VM.runStatusLabel({ recovery: 'reconnecting' }, true, false), '重连中…', '断流重连中：运行条状态必须是「重连中…」');
  assert.equal(VM.runStatusLabel({ recovery: 'recovered' }, false, false), '已恢复', '补齐后运行条状态必须是「已恢复」');
  assert.equal(VM.runStatusLabel({ recovery: 'gap' }, false, false), '可能缺少中间步骤', '补不齐时运行条状态必须是「可能缺少中间步骤」');
  assert.equal(VM.runStatusLabel({ rawPhase: '空闲', recovery: '' }, false, false), '空闲', '无恢复态时状态标签保持「空闲」');
  assert.equal(VM.runStatusLabel({ rawPhase: '解码中' }, true, false), '运行中', '旧调用（不带 recovery）行为不变');
  assert.equal(VM.runStatusLabel({ rawPhase: '等待权限确认' }, true, false), '等待确认', '等待确认语义不变');
  assert.equal(VM.runStatusLabel({ recovery: 'reconnecting' }, true, true), '停止中…', '停止中优先于重连中');

  // 读屏：重连中播一次；恢复/缺口收尾各播一次；同态刷新不重复。
  let p = VM.runA11yAnnouncement(null, { generating: true, aborted: false, phase: '解码中', stopping: false, outcome: '', recovery: '' });
  p = VM.runA11yAnnouncement(p, { generating: true, aborted: false, phase: '解码中', stopping: false, outcome: '', recovery: 'reconnecting' });
  assert.ok(p.text.includes('重连中'), `断流重连必须播「重连中…」（实际：${p.text}）`);
  const pAgain = VM.runA11yAnnouncement(p, { generating: true, aborted: false, phase: '解码中', stopping: false, outcome: '', recovery: 'reconnecting' });
  assert.equal(pAgain.text, '', '重连中同态刷新不得重复播报');
  const pRec = VM.runA11yAnnouncement(p, { generating: false, aborted: false, phase: '空闲', stopping: false, outcome: 'done', recovery: 'recovered' });
  assert.equal(pRec.text, '本轮已恢复', '恢复成功收尾必须播「本轮已恢复」');
  const pGap = VM.runA11yAnnouncement(p, { generating: false, aborted: false, phase: '空闲', stopping: false, outcome: 'error', recovery: 'gap' });
  assert.equal(pGap.text, '本轮可能缺少中间步骤', '补不齐收尾必须播「本轮可能缺少中间步骤」');
  ok('⑨ U4-2 运行条与读屏：重连中… / 已恢复 / 可能缺少中间步骤（同态不重复播报）');

  assert.ok(/runState\.recovery='reconnecting'/.test(appSrc), 'app.js 必须把运行条恢复态置为 reconnecting');
  assert.ok(/runState\.recovery='recovered'/.test(appSrc), 'app.js 必须把运行条恢复态置为 recovered');
  assert.ok(/runState\.recovery='gap'/.test(appSrc), 'app.js 必须把运行条恢复态置为 gap');
  assert.ok(/recovery:String\(runState\.recovery\|\|''\)/.test(appSrc), 'announceRunStatus 必须把 recovery 交给读屏 announcer');
  assert.ok(/recoverStreamAfterDrop\(\{/.test(appSrc), 'send() 断流时必须调用 recoverStreamAfterDrop');
  assert.ok(/if\(!sawDone && !sawError && !runState\.aborted && !killedByWatchdog\) await recoverTurn\(\);/.test(appSrc),
    '提前 EOF（无 done 无 error）必须走恢复（recoverTurn）');
  assert.ok(/if\(!abortedByUser && !sawError && !sawDone\)\{/.test(appSrc), 'fetch 失败/流异常（非用户中止、非已收 done）必须走恢复');
  ok('⑩ U4-2 接线：提前 EOF 与 fetch 异常都进 recoverTurn；runState.recovery 三态写入');
}

// ===========================================================================
// ⑥ U4-3 流式节流 + document.hidden 暂停轮询 + 长代码预览限行
// ===========================================================================
{
  assert.ok(VM.STREAM_RENDER_MIN_MS >= 50 && VM.STREAM_RENDER_MIN_MS <= 100, '流式重渲染节流必须在 50–100ms 之间');
  assert.equal(VM.streamPaintDelay(0, 12345), 0, '还没画过（last=0）立刻可以画');
  assert.equal(VM.streamPaintDelay(10000, 10010, 80), 70, '距上次 10ms → 还要等 70ms（80ms 节流）');
  assert.equal(VM.streamPaintDelay(10000, 10080, 80), 0, '满 80ms → 不必再等');
  assert.equal(VM.streamPaintDelay(10000, 10500, 80), 0, '超过间隔 → 立即可以画');
  assert.equal(VM.streamPaintDelay(10000, 10010), 70, '缺省最小间隔 = STREAM_RENDER_MIN_MS（80）');
  assert.ok(/streamPaintDelay\(lastPaintAt, Date\.now\(\), STREAM_RENDER_MIN_MS\)/.test(appSrc),
    '流式 update 必须用 streamPaintDelay 做 50–100ms 节流（不只是 rAF）');
  assert.ok(/paintTimer=setTimeout\(\(\)=>\{ paintTimer=null; schedule\(\); \}, wait\)/.test(appSrc), '节流必须用 setTimeout 补足等待时间');
  assert.ok(/requestAnimationFrame\(paintActive\)/.test(appSrc), '节流后仍用 rAF 对齐绘制帧');
  assert.ok(/if\(paintTimer\)\{ clearTimeout\(paintTimer\); paintTimer=null; \}/.test(appSrc), '回合收尾必须清掉未触发的节流计时器');
  ok('⑪ U4-3 流式节流：80ms（50–100）+ rAF + 收尾清计时器');

  // document.hidden 时暂停两处轮询（数据源/周期不变），回前台补一次。
  const utp = between(appSrc, 'async function updateTasksPanel(){', 'setInterval(updateTasksPanel, 2000);', 'updateTasksPanel');
  assert.ok(/if\(typeof document!==\x27undefined\x27&&document\.hidden\) return;/.test(utp),
    'updateTasksPanel 必须在标签页隐藏时暂停轮询（document.hidden 时 return）');
  const hiddenAt = utp.indexOf('document.hidden');
  const tasksAt = utp.indexOf("fetch('/api/tasks')");
  assert.ok(hiddenAt > 0 && hiddenAt < tasksAt, 'document.hidden 的早退必须发生在 /api/tasks 请求之前');
  const rcb = between(appSrc, 'async function refreshCostBadge(){', 'refreshCostBadge(); setInterval(refreshCostBadge, 15000);', 'refreshCostBadge');
  assert.ok(/if\(typeof document!==\x27undefined\x27&&document\.hidden\) return;/.test(rcb),
    'refreshCostBadge 必须在标签页隐藏时暂停轮询（document.hidden 时 return）');
  assert.ok(rcb.indexOf('document.hidden') < rcb.indexOf("fetch('/api/cache-stats'"), 'document.hidden 的早退必须发生在 /api/cache-stats 请求之前');
  assert.ok(/document\.addEventListener\(\x27visibilitychange\x27,\(\)=>\{ if\(!document\.hidden\)\{ updateTasksPanel\(\); refreshCostBadge\(\); \} \}\);/.test(appSrc),
    '回前台（visibilitychange）必须立刻补一次任务/费用刷新');
  assert.ok(/setInterval\(updateTasksPanel, 2000\);/.test(appSrc) && /setInterval\(refreshCostBadge, 15000\);/.test(appSrc),
    '既有轮询周期不变（2s / 15s；不新增轮询定时器）');
  ok('⑫ U4-3 隐藏暂停：document.hidden 时两处轮询早退，visibilitychange 回前台补一次');

  // 长代码预览限行分批（300 行）+「显示剩余」按钮（不是一口气建 1000+ 行 DOM）。
  assert.ok(/const PV_CODE_MAX_LINES = 300;/.test(appSrc), '长代码预览必须有限行常量 PV_CODE_MAX_LINES=300');
  assert.ok(/let shown = Math\.min\(lines\.length, PV_CODE_MAX_LINES\);/.test(appSrc), '代码预览只渲染前 300 行（limit 分批）');
  assert.ok(/只显示前 \x27 \+ shown \+ \x27 行 \/ 共 \x27 \+ lines\.length \+ \x27 行（代码预览限行）/.test(appSrc), '限行时必须明示「只显示前 N 行 / 共 M 行」');
  assert.ok(/显示剩余 /.test(appSrc) && /b\.onclick = \(\) => \{ shown = lines\.length; draw\(\); \};/.test(appSrc), '限行后必须有「显示剩余 N 行」按钮可补全');
  ok('⑬ U4-3 长代码预览限行：前 300 行 + 明示行数 + 显示剩余按钮');
}

// ===========================================================================
// ⑦ U4-4 回到底部：纯函数 + 假 DOM（真实 U4-4 源码块）
// ===========================================================================
{
  assert.equal(VM.chatScrollDistance({ scrollHeight: 1000, scrollTop: 300, clientHeight: 400 }), 300, '离底部距离 = scrollHeight - scrollTop - clientHeight');
  assert.equal(VM.chatScrollDistance({ scrollHeight: 500, scrollTop: 500, clientHeight: 400 }), 0, '滚过头不得返回负距离');
  assert.equal(VM.chatScrollDistance(null), 0, '缺参归 0 不抛错');
  assert.equal(VM.CHAT_FOLLOW_THRESHOLD_PX, 90, '跟随底部阈值 90px');

  const follow = VM.scrollChipView({ distance: 0, following: true, unread: false });
  assert.equal(follow.hidden, true, '跟随底部时不得显示回底胶囊');
  const followUnread = VM.scrollChipView({ distance: 0, following: true, unread: true });
  assert.equal(followUnread.hidden, true, '跟随底部时即使有 unread 也不显示胶囊');
  const far = VM.scrollChipView({ distance: 500, following: false, unread: false });
  assert.equal(far.hidden, false, '用户上滚超过 300px → 显示回底按钮');
  assert.equal(far.text, '↓', '没有新内容时回底按钮仍是 ↓');
  const newContent = VM.scrollChipView({ distance: 50, following: false, unread: true });
  assert.equal(newContent.hidden, false, '非跟随时有新内容 → 必须出现胶囊（哪怕只上滚了 50px）');
  assert.equal(newContent.text, '有新内容 ↓', '有新内容时胶囊文案必须是「有新内容 ↓」');
  assert.ok(newContent.label.includes('新内容'), '有新内容时 aria-label 必须说明「新内容」');
  const scrolledUpQuiet = VM.scrollChipView({ distance: 120, following: false, unread: false });
  assert.equal(scrolledUpQuiet.hidden, true, '上滚不到 300px 且没有新内容 → 不显示胶囊');
  ok('⑭ U4-4 滚动胶囊纯函数：跟随隐藏 / 上滚 >300 显示 ↓ / 有新内容显示「有新内容 ↓」');

  // 假 DOM 跑真实 U4-4 源码块（含 initChatScroll 的 scroll 监听与按钮接线）。
  const block = between(appSrc, '// ==== v0.13.2 U4-4', '// ==== /U4-4 ====', 'U4-4 滚动策略块');
  const scroller = {
    scrollHeight: 2000, scrollTop: 1900, clientHeight: 100, listeners: {},
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    dispatch(type) { for (const fn of this.listeners[type] || []) fn(); },
    scrollTo(o) { this.scrollToArg = o; this.scrollTop = o.top; },
  };
  const btn = {
    hidden: true, textContent: '↓', _label: '', _cls: new Set(),
    classList: { toggle(c, on) { if (on) btn._cls.add(c); else btn._cls.delete(c); }, contains(c) { return btn._cls.has(c); } },
    setAttribute(k, v) { if (k === 'aria-label') btn._label = v; },
  };
  const document = {
    querySelector(sel) { if (sel === 'main') return scroller; if (sel === '#scrollBottomBtn') return btn; return null; },
  };
  const $ = (s) => document.querySelector(s);
  const api = new Function('document', '$', 'scrollChipView', 'chatScrollDistance', 'CHAT_FOLLOW_THRESHOLD_PX',
    block + '\nreturn { scrollBottom, syncScrollChip, resetChatScroll, followChatBottom, clearChatUnread, state: () => ({ follow: chatFollowBottom, unread: chatUnread }) };'
  )(document, $, VM.scrollChipView, VM.chatScrollDistance, VM.CHAT_FOLLOW_THRESHOLD_PX);

  assert.equal(api.state().follow, true, '初始为跟随底部');
  assert.equal(btn.hidden, true, '初始在底部 → 胶囊隐藏');

  // 用户上滚：scrollTop 从 1900 → 500（离底部 1400px）→ 不跟随 + 显示 ↓。
  scroller.scrollTop = 500;
  scroller.dispatch('scroll');
  assert.equal(api.state().follow, false, '上滚超过阈值 → 不再跟随底部');
  assert.equal(btn.hidden, false, '上滚超过 300px → 出现回底按钮');
  assert.equal(btn.textContent, '↓', '还没新内容时是 ↓');

  // 新内容到达（scrollBottom）：不得抢滚，只点亮「有新内容 ↓」胶囊。
  api.scrollBottom();
  assert.equal(scroller.scrollTop, 500, '用户上滚后 scrollBottom 不得抢滚（scrollTop 必须原地不动）');
  assert.equal(api.state().unread, true, '非跟随时新内容必须标记 unread');
  assert.equal(btn.hidden, false, '有新内容时胶囊必须可见');
  assert.equal(btn.textContent, '有新内容 ↓', '有新内容时胶囊文案必须变成「有新内容 ↓」');
  assert.ok(btn._label.includes('新内容'), '胶囊 aria-label 必须同步成「新内容」');

  // 再滚到接近底部（≤90px）→ 自动恢复跟随并清 unread。
  scroller.scrollTop = 1930;
  scroller.dispatch('scroll');
  assert.equal(api.state().follow, true, '滚回底部 90px 内 → 自动恢复跟随');
  assert.equal(api.state().unread, false, '回到底部后清掉 unread');
  assert.equal(btn.hidden, true, '回底后胶囊隐藏');

  // 点胶囊 / followChatBottom：回底 + 恢复跟随。
  scroller.scrollTop = 100;
  scroller.dispatch('scroll');
  api.scrollBottom(); // unread
  assert.equal(btn.textContent, '有新内容 ↓', '再次上滚 + 新内容 → 胶囊再次出现');
  btn.onclick(); // initChatScroll 接上的 onclick = followChatBottom
  assert.equal(api.state().follow, true, '点胶囊必须恢复跟随');
  assert.equal(api.state().unread, false, '点胶囊清掉 unread');
  assert.equal(btn.hidden, true, '点胶囊后胶囊隐藏');
  assert.ok(scroller.scrollToArg && scroller.scrollToArg.top === scroller.scrollHeight, '点胶囊必须滚到底（scrollTo top=scrollHeight）');
  assert.equal(scroller.scrollTop, 2000, '点胶囊后 scrollTop 到 scrollHeight');
  api.scrollBottom();
  assert.equal(scroller.scrollTop, 2000, '恢复跟随后新内容仍自动滚到底');

  // resetChatScroll：进入新会话时重置跟随态。
  scroller.scrollTop = 0; scroller.dispatch('scroll');
  api.scrollBottom();
  assert.equal(api.state().follow, false, '上滚到顶 → 不跟随');
  api.resetChatScroll();
  assert.equal(api.state().follow, true, 'resetChatScroll 必须重置为跟随');
  assert.equal(api.state().unread, false, 'resetChatScroll 清 unread');
  ok('⑮ U4-4 假 DOM：上滚不抢滚 / 有新内容 ↓ 胶囊 / 点胶囊回底并继续跟随 / 回底自动跟随');
}

// ===========================================================================
// ⑧ U4-5 设置保存契约：脏检查 + 失败不关弹窗 + 行内错误 + await 成功才关
// ===========================================================================
{
  const saveSrc = between(appSrc, '// ==== v0.13.2 U4-5', "$('#modelSel').addEventListener('change'", 'U4-5 设置保存契约');
  assert.ok(/await applyConfig\(payload\)/.test(saveSrc), '保存按钮必须 await applyConfig(payload) 的结果');
  assert.ok(/if\(ok\)\{[\s\S]*closeSettingsPanel\(\); \/\/ 只有保存成功才关弹窗/.test(saveSrc), '只有保存成功（ok）才 closeSettingsPanel（失败不关弹窗）');
  assert.ok(!/applyConfig\(payload\); closeSettingsPanel\(\);/.test(appSrc), '旧的「applyConfig 后立刻关弹窗」必须删除');
  assert.ok(/function settingsDirty\(\)\{ return JSON\.stringify\(readSettingsForm\(\)\)!==cfgBaseline; \}/.test(appSrc), '必须有 settingsDirty 脏检查（表单 vs 打开时基线）');
  assert.ok(/if\(btn&&btn\.disabled\) return;/.test(saveSrc), '无改动时保存按钮 disabled → 不发空请求');
  assert.ok(/showCfgSaveMsg\('✖ 保存失败：'\+err\+'（设置未保存）', 'err'\)/.test(appSrc), '保存失败必须写弹窗内行内错误（#cfgSaveMsg）');
  assert.ok(/if\(ok\)\{[\s\S]*closeSettingsPanel\(\); \/\/ 只有保存成功才关弹窗[\s\S]*\}else if\(btn\)\{[\s\S]*btn\.disabled=false;/.test(saveSrc), '保存失败后弹窗保持打开且保存按钮可重试');
  assert.ok(/id="cfgSaveMsg"/.test(html) && /id="cfgSaveMsg"[^>]*role="status"/.test(html), 'index.html 必须有弹窗内行内消息 #cfgSaveMsg（role=status）');
  assert.ok(/cfgModalEl\.addEventListener\('change', syncSettingsDirty\)/.test(saveSrc), '设置字段 change 必须刷新脏检查');
  ok('⑯ U4-5 源码契约：脏检查 / await applyConfig / 只有成功才关弹窗 / 行内错误 #cfgSaveMsg');

  // 假 DOM 跑真实 U4-5 源码块（含 cfgSave onclick 与 applyConfig）。
  const mkMsg = () => {
    const cls = new Set();
    return {
      textContent: '', hidden: true, _cls: cls,
      classList: {
        toggle(c, on) { if (on === undefined) { if (cls.has(c)) cls.delete(c); else cls.add(c); } else if (on) cls.add(c); else cls.delete(c); },
        add(c) { cls.add(c); }, remove(c) { cls.delete(c); }, contains(c) { return cls.has(c); },
      },
    };
  };
  const fields = {
    '#toFirstToken': { value: '' }, '#toStreamIdle': { value: '' }, '#toTotal': { value: '' },
    '#sbxSel': { value: 'off' }, '#routeChk': { checked: false }, '#budgetInput': { value: '128000' },
    '#autoStartChk': { checked: true }, '#notifyChk': { checked: true },
  };
  const cfgMsg = mkMsg();
  const cfgSaveMsg = mkMsg();
  const saveBtn = { disabled: false, textContent: '保存', onclick: null };
  const cfgModalEl = { hidden: true, listeners: {}, addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); } };
  const $ = (s) => {
    if (s === '#cfgModal') return cfgModalEl;
    if (s === '#cfgSave') return saveBtn;
    if (s === '#cfgMsg') return cfgMsg;
    if (s === '#cfgSaveMsg') return cfgSaveMsg;
    return fields[s] || null;
  };
  let fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });
  let fetchCalls = 0;
  const fetchStub = (u, init) => { fetchCalls += 1; return fetchImpl(u, init); };
  let closeCalls = 0;
  let reloadCalls = 0;
  const banners = [];
  const api = new Function('$', 'fetch', 'closeSettingsPanel', 'reloadModels', 'renderBanner', 'setTimeout', 'clearTimeout',
    saveSrc + '\nreturn { settingsDirty, readSettingsForm, beginSettingsEdit, syncSettingsDirty, applyConfig };'
  )($, fetchStub, () => { closeCalls += 1; }, () => { reloadCalls += 1; }, (b) => { banners.push(b); }, () => 0, () => {});

  // 打开设置：基线 = 当前表单 → 无改动、保存按钮置灰。
  cfgModalEl.hidden = false;
  api.beginSettingsEdit();
  assert.equal(saveBtn.disabled, true, '没改动时保存按钮必须 disabled（脏检查）');
  assert.equal(api.settingsDirty(), false, '刚打开时 settingsDirty=false');
  await saveBtn.onclick();
  assert.equal(fetchCalls, 0, '没改动点保存不得发 /api/config 请求（脏检查）');
  assert.equal(closeCalls, 0, '没改动点保存不发请求也不走失败分支');

  // 改一个字段 → 变脏、保存按钮可用。
  fields['#budgetInput'].value = '64000';
  cfgModalEl.listeners.change[0]();
  assert.equal(api.settingsDirty(), true, '改 budgetInput 后 settingsDirty=true');
  assert.equal(saveBtn.disabled, false, '有改动后保存按钮必须可用');

  // 保存失败：不关弹窗 + 行内错误（不自动消失；按钮可重试）。
  fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({ error: 'contextBudget 太小' }) });
  await saveBtn.onclick();
  assert.equal(closeCalls, 0, '保存失败不得关闭设置弹窗');
  assert.equal(cfgSaveMsg.hidden, false, '保存失败必须显示弹窗内行内错误');
  assert.ok(cfgSaveMsg.textContent.includes('保存失败'), '行内错误必须写明「保存失败」');
  assert.ok(cfgSaveMsg.textContent.includes('contextBudget 太小'), '行内错误必须带服务端原因');
  assert.equal(saveBtn.disabled, false, '保存失败后保存按钮必须恢复可用（可改完重试）');
  assert.equal(saveBtn.textContent, '保存', '保存失败后按钮文案必须恢复为「保存」');
  assert.equal(cfgModalEl.hidden, false, '保存失败后弹窗必须仍然打开');

  // 改字段清掉旧错误；再保存成功 → 才关弹窗。
  fields['#budgetInput'].value = '65000';
  cfgModalEl.listeners.change[0]();
  assert.equal(cfgSaveMsg.textContent, '', '改字段后必须清掉上一次的红色错误');
  fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });
  await saveBtn.onclick();
  assert.equal(closeCalls, 1, '保存成功才关弹窗（closeSettingsPanel 恰好 1 次）');
  assert.ok(reloadCalls >= 1, '保存成功必须 reloadModels 刷新状态');
  assert.equal(api.settingsDirty(), false, '保存成功后基线更新 → 不再脏');

  // 网络异常（fetch throw）：返回 false、行内报错、不关弹窗。
  cfgModalEl.hidden = false;
  api.beginSettingsEdit();
  fields['#budgetInput'].value = '70000';
  cfgModalEl.listeners.change[0]();
  fetchImpl = async () => { throw new Error('Failed to fetch'); };
  const r = await api.applyConfig(api.readSettingsForm());
  assert.equal(r, false, 'fetch 抛错时 applyConfig 必须返回 false（不冒泡成 unhandled rejection）');
  assert.ok(cfgSaveMsg.textContent.includes('网络错误'), '网络异常也必须写行内错误（网络错误）');
  assert.ok(cfgMsg.textContent.includes('✖'), '顶栏 #cfgMsg 也写错误（弹窗关着时的兜底）');
  assert.equal(closeCalls, 1, '网络异常不得关弹窗（close 计数不变）');
  ok('⑰ U4-5 行为：无改动不发请求 / 失败不关弹窗+行内错误 / 改字段清错 / 成功才关 / 网络异常返回 false');
}

console.log(`✅ test/ui-u4.js：${passed} 组通过（U4-1 虚拟化 + U4-2 断线恢复 + U4-3 节流/隐藏暂停/限行 + U4-4 回到底部 + U4-5 设置保存契约）`);
