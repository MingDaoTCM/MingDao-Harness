// v0.13.2 H-07：生成中切换会话 / 新建对话的回合上下文隔离 + 「停止并切换」守卫回归套件。
//
// 审计 H-07：发送请求与 done 回写都读同一个全局 currentSession；A 会话生成中切到 B 后，
// A 的 done 把全局 currentSession 改回 A —— 界面还显示 B，随后在 B 发送，消息就写进了 A。
//
// 本套件零网络、不启动浏览器：
//   ① viewmodel 的纯函数（单一真源）：不可变 turnContext / 视图代次归属 / done 的会话回写决策 /
//      生成中切换确认决策；
//   ② 从 app.js 抽真实 guardSessionSwitch（+ 假 DOM/假 confirm）跑「生成中切换」的确认→停止→等待 →
//      确认取消 / 停止中 / 停止超时 四个分支；
//   ③ 用真实 turnContext + donePlan 演练 A→B 切换：A 的晚到 done 不改 B 的 currentSession；
//      B 发送的 turn.session 是 B；切回 A 时真实 renderSessionWindowMessages 渲染出 A 的完成内容；
//   ④ app.js 接线绊线：请求体只取 turn.session、done 不再无条件 currentSession=ev.session、
//      晚到帧入口归属闸门、切换/新建都过 guard 且 viewEpoch+1、删除当前会话在生成中被挡住。
//
// 运行：node test/ui-h07-session-switch.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as VM from '../src/web/viewmodel.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const appSrc = fs.readFileSync(path.join(root, 'src', 'web', 'app.js'), 'utf8');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ui-h07[${name}]`);
};

/** 取两个锚点之间的源码（锚点缺失直接 assert 失败，避免空切片假绿）。 */
function between(src, from, to, label) {
  const a = src.indexOf(from);
  assert.ok(a >= 0, `（前置）应能定位源码起点：${label || from}`);
  const b = src.indexOf(to, a + from.length);
  assert.ok(b > a, `（前置）应能定位源码终点：${label || to}`);
  return src.slice(a, b);
}

// ===========================================================================
// ① 纯函数：不可变 turnContext + 视图代次归属
// ===========================================================================
{
  const msg = { id: 'm-A' };
  const ctrl = { abort() {} };
  const turn = VM.createTurnContext({ session: 'A.jsonl', msg, abortController: ctrl, viewEpoch: 3 });
  assert.equal(turn.session, 'A.jsonl', 'turnContext 记下本轮发起时的会话');
  assert.equal(turn.msg, msg, 'turnContext 持有本轮 msg 节点（所有 SSE 帧只更新它）');
  assert.equal(turn.abortController, ctrl, 'turnContext 持有本轮 AbortController');
  assert.equal(turn.viewEpoch, 3, 'turnContext 记下发起时的视图代次');
  assert.equal(Object.isFrozen(turn), true, 'turnContext 必须冻结（不可变，事件不得改写归属）');
  assert.throws(() => { /** @type {any} */ (turn).session = 'B.jsonl'; }, TypeError, '冻结后改 session 必须抛错（不可变）');
  assert.equal(turn.session, 'A.jsonl', '改不动 → 仍是原会话');

  const fresh = VM.createTurnContext({ session: null, msg: null, viewEpoch: 0 });
  assert.equal(fresh.session, null, '新对话首轮 turn.session=null（归属只能靠 viewEpoch）');
  assert.equal(fresh.msg, null, '缺 msg 归一为 null');
  assert.equal(fresh.viewEpoch, 0, 'viewEpoch 缺省归 0');
  assert.equal(VM.createTurnContext().session, null, '无参不抛错');
  assert.equal(VM.createTurnContext({ viewEpoch: 'abc' }).viewEpoch, 0, '坏 viewEpoch 归 0（不变成 NaN）');
  ok('① createTurnContext：冻结不可变 / 捕获 session·msg·abortController·viewEpoch / 缺省安全');
}

{
  const turn = VM.createTurnContext({ session: 'A.jsonl', viewEpoch: 7 });
  assert.equal(VM.turnViewIsCurrent(turn, { viewEpoch: 7 }), true, '同代次 → 仍是本轮视图');
  assert.equal(VM.turnViewIsCurrent(turn, { viewEpoch: 8 }), false, '切走（viewEpoch+1）→ 不是本轮视图');
  assert.equal(VM.turnViewIsCurrent(turn, { viewEpoch: 7 }), true, '同一上下文多次判定结果稳定（不可变）');
  assert.equal(VM.turnViewIsCurrent(null, { viewEpoch: 7 }), false, '没有 turnContext → 不归属任何视图');
  assert.equal(VM.turnViewIsCurrent(turn, null), false, '缺 view 参数 → 不归属');
  ok('② turnViewIsCurrent：同代次归属 / 切走即不归属 / null 安全');
}

// ===========================================================================
// ② 纯函数：done 晚到的会话回写决策（H-07 根因所在）
// ===========================================================================
{
  // 场景 A：A 生成中已切到 B（epoch 已+1）→ A 的 done 绝不能把 currentSession 改回 A。
  const turnA = VM.createTurnContext({ session: 'A.jsonl', viewEpoch: 1 });
  const late = VM.turnDonePlan(turnA, 'A.jsonl', { currentSession: 'B.jsonl', viewEpoch: 2 });
  assert.equal(late.render, false, 'A 的 done 晚到、当前视图是 B → 不渲染');
  assert.equal(late.currentView, false, 'A 的 done 晚到 → 不是当前视图');
  assert.equal(late.session, 'B.jsonl', 'A 的 done 晚到 → currentSession 仍是 B（绝不改回 A，这就是 H-07 的修复）');
  assert.notEqual(late.session, 'A.jsonl', '晚到 done 不得把全局 currentSession 写回旧会话');

  // 场景 B：还在 A 视图（epoch 未变）→ done 正常写回；自动标题改名后的会话名也采用。
  const own = VM.turnDonePlan(turnA, 'A-renamed.jsonl', { currentSession: 'A.jsonl', viewEpoch: 1 });
  assert.equal(own.render, true, '仍在 A 视图 → done 正常渲染');
  assert.equal(own.currentView, true, '仍在 A 视图 → currentView=true');
  assert.equal(own.session, 'A-renamed.jsonl', '仍在 A 视图 → 采用 done.session（自动改名 / 新会话文件名）');

  // 场景 C：新对话首轮（turn.session=null）——没切走 → 拿到服务端新文件名。
  const turnNew = VM.createTurnContext({ session: null, viewEpoch: 5 });
  const newDone = VM.turnDonePlan(turnNew, '2026-12-27T10-00-00-abcd.jsonl', { currentSession: null, viewEpoch: 5 });
  assert.equal(newDone.render, true, '新对话首轮仍在同一视图 → 渲染 done');
  assert.equal(newDone.session, '2026-12-27T10-00-00-abcd.jsonl', '新对话 done → currentSession 取服务端文件名');
  // 新对话生成中点了「新对话」/切走（epoch+1，currentSession 仍 null 或已是别会话）→ 不得回写。
  const newAway = VM.turnDonePlan(turnNew, '2026-12-27T10-00-00-abcd.jsonl', { currentSession: null, viewEpoch: 6 });
  assert.equal(newAway.render, false, '新对话已切走（即使 currentSession 仍 null）→ 不渲染（epoch 判别）');
  assert.equal(newAway.session, null, '新对话已切走 → currentSession 保持 null，不认领旧轮文件');
  const newAwayB = VM.turnDonePlan(turnNew, '2026-12-27T10-00-00-abcd.jsonl', { currentSession: 'B.jsonl', viewEpoch: 6 });
  assert.equal(newAwayB.session, 'B.jsonl', '新对话已切到 B → currentSession 仍 B');

  // 场景 D：A→B→切回 A（epoch 已不同，但当前会话就是本轮所属 A）→ 只更新改名，不渲染正文。
  const back = VM.turnDonePlan(turnA, 'A-renamed.jsonl', { currentSession: 'A.jsonl', viewEpoch: 9 });
  assert.equal(back.render, true, '切回本轮所属的同一个会话 → 允许更新文件名');
  assert.equal(back.currentView, false, '但已不是发起时的视图代次（currentView=false；正文由服务端先落盘、loadSession 快照可见）');
  assert.equal(back.session, 'A-renamed.jsonl', '切回 A → 采用 done.session 更新改名后的文件名');
  const other = VM.turnDonePlan(turnA, 'A-renamed.jsonl', { currentSession: 'C.jsonl', viewEpoch: 9 });
  assert.equal(other.render, false, '切到另一个会话 C → 不渲染');
  assert.equal(other.session, 'C.jsonl', '切到 C → 不改 C');
  const noName = VM.turnDonePlan(turnA, null, { currentSession: 'A.jsonl', viewEpoch: 1 });
  assert.equal(noName.session, 'A.jsonl', 'done 没带 session → 保持当前值（不写 null 清掉会话）');
  ok('③ turnDonePlan：A 切 B 后 A 的 done 不改 B / 同视图改名 / 新对话按 epoch / 切回 A 仅更名');
}

// ===========================================================================
// ③ 纯函数：生成中切换 / 新建的确认决策
// ===========================================================================
{
  const free = VM.switchGuardDecision({ generating: false, stopping: false });
  assert.equal(free.action, 'switch', '未生成 → 直接切换（不打扰用户）');
  const confirm = VM.switchGuardDecision({ generating: true, stopping: false });
  assert.equal(confirm.action, 'confirm', '生成中 → 必须先确认「停止并切换」');
  assert.ok(/停止/.test(confirm.message) && /切换/.test(confirm.message), '确认文案必须讲清「停止当前回合并切换」');
  assert.ok(confirm.message.includes('停止当前回合并切换'), '确认文案必须逐字出现「停止当前回合并切换」');
  const stopping = VM.switchGuardDecision({ generating: true, stopping: true });
  assert.equal(stopping.action, 'blocked', '已在停止中 → 不弹第二次确认、不直接切（等停止完成再点）');
  assert.ok(/停止中/.test(stopping.message), '停止中必须给出可读原因');
  assert.equal(VM.switchGuardDecision().action, 'switch', '缺参按未生成处理');
  ok('④ switchGuardDecision：未生成直接切 / 生成中必须确认 / 正在停止则挡回');
}

// ===========================================================================
// ④ 真实 guardSessionSwitch（app.js 切片 + 假 confirm/停止，跑四个分支）
// ===========================================================================
const guardSrc = between(appSrc, 'async function guardSessionSwitch(){', '// —— 输入框上方工作状态条', 'guardSessionSwitch');
/**
 * 把真实 guardSessionSwitch 跑在注入的 env 上（env 的 generating/stopping 用 getter 保持"活"）。
 * @param {{generating?: boolean, stopping?: boolean, confirm?: boolean, idle?: boolean, stopSetsIdle?: boolean}} p
 */
async function runGuard(p) {
  const o = p || {};
  const st = { generating: o.generating !== false, stopping: o.stopping === true };
  /** @type {any[]} */
  const calls = [];
  const env = {
    get generating() { return st.generating; },
    get stopping() { return st.stopping; },
    switchGuardBusy: false,
    switchGuardDecision: VM.switchGuardDecision,
    switchGuardBusyGet: () => env.switchGuardBusy,
    renderBanner: (/** @type {any} */ b) => calls.push({ kind: 'banner', b }),
    uiConfirm: async (/** @type {any} */ m) => { calls.push({ kind: 'confirm', m }); return o.confirm !== false; },
    stopTurnFromButton: async () => {
      calls.push({ kind: 'stop' });
      if (o.stopSetsIdle !== false) st.generating = false;
    },
    waitForTurnIdle: async () => { calls.push({ kind: 'wait' }); return o.idle !== false; },
  };
  const runner = new Function('env', 'with(env){ return (async()=>{ ' + guardSrc + '\n return await guardSessionSwitch(); })(); }');
  const result = await runner(env);
  return { result, calls, st, env };
}
{
  const r = await runGuard({ generating: true, confirm: true });
  assert.equal(r.result, true, '生成中确认「停止并切换」→ 守卫放行');
  assert.equal(r.calls[0].kind, 'confirm', '生成中必须先弹确认（不能无确认直接切）');
  assert.ok(r.calls[0].m.includes('停止当前回合并切换'), '确认框文案必须含「停止当前回合并切换」');
  assert.ok(r.calls.some((c) => c.kind === 'stop'), '确认后必须调用停止唯一出口 stopTurnFromButton');
  assert.ok(r.calls.some((c) => c.kind === 'wait'), '停止后必须等回合真正收尾（generating=false）');
  assert.equal(r.st.generating, false, '放行时本轮已收尾 → 切到 B 后 B 的发送不会被当作排队');
  assert.equal(r.env.switchGuardBusy, false, '守卫结束必须释放 busy（不能锁死之后的所有切换）');
  ok('⑤ guardSessionSwitch：确认 → stopTurnFromButton → 等收尾 → 放行（busy 释放）');
}
{
  const r = await runGuard({ generating: true, confirm: false });
  assert.equal(r.result, false, '用户取消「停止并切换」→ 不切换');
  assert.equal(r.calls.some((c) => c.kind === 'stop'), false, '取消时不得 abort 当前回合');
  assert.equal(r.st.generating, true, '取消后本轮继续生成');
  assert.equal(r.calls.some((c) => c.kind === 'wait'), false, '取消后不等待');
  ok('⑥ guardSessionSwitch：无确认（取消）→ 不切、不停止、原轮继续');
}
{
  const r = await runGuard({ generating: false });
  assert.equal(r.result, true, '未生成 → 直接放行，不弹确认');
  assert.equal(r.calls.length, 0, '未生成时不得弹确认/停止/等待（零打扰）');
  ok('⑦ guardSessionSwitch：未生成直接放行（不弹确认）');
}
{
  const r = await runGuard({ generating: true, stopping: true });
  assert.equal(r.result, false, '已在停止中 → 不放行（等停止完成再点）');
  assert.equal(r.calls.some((c) => c.kind === 'confirm'), false, '停止中不弹第二次确认');
  assert.ok(r.calls.some((c) => c.kind === 'banner' && /停止中/.test(String(c.b && c.b.text))), '停止中必须给出可见提示');
  ok('⑧ guardSessionSwitch：停止中 → 挡回 + 可见提示（不弹第二次确认）');
}
{
  const r = await runGuard({ generating: true, confirm: true, idle: false, stopSetsIdle: false });
  assert.equal(r.result, false, '停止后迟迟未收尾（超时）→ 不放行，避免旧轮还在跑就切走');
  assert.ok(r.calls.some((c) => c.kind === 'banner' && /仍在停止中/.test(String(c.b && c.b.text))), '超时必须明确说「仍在停止中，暂不切换」');
  assert.equal(r.env.switchGuardBusy, false, '超时分支也必须释放 busy');
  ok('⑨ guardSessionSwitch：停止超时 → 不切 + 提示 + 释放 busy');
}

// ===========================================================================
// ⑤ A→B 切换演练：真实 turnContext + donePlan（晚到 done 不改 B / B 发送写 B / 切回 A 见完成内容）
// ===========================================================================
{
  // 状态模拟：A 会话生成中（viewEpoch=0）。真实 guard 放行后执行切换。
  const state = { currentSession: 'A.jsonl', viewEpoch: 0, generating: true };
  const nodeA = { _id: 'msg-A' };
  const turnA = VM.createTurnContext({ session: state.currentSession, msg: nodeA, abortController: new AbortController(), viewEpoch: state.viewEpoch });

  // A 生成中：确认「停止并切换」→ 停止 → 等收尾 → 放行（真实 guard 切片）。
  const g = await runGuard({ generating: true, confirm: true });
  assert.equal(g.result, true, 'A 生成中确认「停止并切换」→ 守卫放行');
  state.generating = g.st.generating;

  // 执行切换到 B：新视图代次 + currentSession=B。
  const switchToB = () => { state.viewEpoch += 1; state.currentSession = 'B.jsonl'; };
  switchToB();
  assert.equal(state.currentSession, 'B.jsonl', '切换后当前会话 = B');
  assert.equal(VM.turnViewIsCurrent(turnA, { viewEpoch: state.viewEpoch }), false, 'A 的 turnContext 已不归属当前视图');

  // A 的 done 晚到（真实 donePlan）：绝不改回 A。
  const donePlan = VM.turnDonePlan(turnA, 'A.jsonl', { currentSession: state.currentSession, viewEpoch: state.viewEpoch });
  assert.equal(donePlan.render, false, 'A 的 done 晚到 → 不渲染到 B 的视图');
  assert.equal(donePlan.session, 'B.jsonl', 'A 的 done 晚到 → 不改 currentSession（仍是 B）');
  state.currentSession = donePlan.session;
  assert.equal(state.currentSession, 'B.jsonl', '晚到 done 处理后当前会话仍是 B');

  // B 发送：新 turnContext 的 session 取自当前 B；请求体 file 应是 B。
  const turnB = VM.createTurnContext({ session: state.currentSession, msg: { _id: 'msg-B' }, abortController: new AbortController(), viewEpoch: state.viewEpoch });
  assert.equal(turnB.session, 'B.jsonl', 'B 发送的新 turnContext.session = B（消息写入 B）');
  assert.equal(VM.turnViewIsCurrent(turnB, { viewEpoch: state.viewEpoch }), true, 'B 的新 turnContext 归属当前视图');
  assert.equal(turnB.session === turnA.session, false, 'B 轮与 A 轮归属不同会话（上下文互相隔离）');

  // 切回 A（新代次）：服务端已先落盘 → loadSession 快照里应有 A 的完成内容，真实窗口渲染能看见。
  state.viewEpoch += 1; state.currentSession = 'A.jsonl';
  const winSrc = between(appSrc, 'function renderSessionWindowMessages(messages, shown){', '// ==== /U4-1 窗口渲染 ====', 'renderSessionWindowMessages');
  /** @type {any[]} */
  const created = [];
  const addUser = (/** @type {any} */ content, /** @type {any} */ ts) => { const el = { role: 'user', content, ts }; created.push(el); return el; };
  const newAiMsg = (/** @type {any} */ ts) => { const el = { role: 'assistant', ts, _content: { innerHTML: '' } }; created.push(el); return el; };
  const aiContent = (/** @type {any} */ el) => el._content;
  const fn = new Function('msgWindowView', 'addUser', 'newAiMsg', 'aiContent', 'renderMarkdown', 'appHistoryHtml',
    winSrc + '\nreturn renderSessionWindowMessages;'
  )(VM.msgWindowView, addUser, newAiMsg, aiContent, (/** @type {any} */ s) => String(s), (/** @type {any} */ c) => String(c));
  fn([
    { role: 'user', content: '问 A', ts: 't1' },
    { role: 'assistant', content: 'A 的完成内容', ts: 't2' },
  ], VM.MSG_WINDOW_DEFAULT);
  assert.equal(created.length, 2, '切回 A：窗口渲染 A 的 user + assistant 两条');
  assert.ok(created[1]._content.innerHTML.includes('A 的完成内容'), '切回 A 可见 A 的完成内容（服务端 done 前已落盘，快照可取）');
  assert.equal(state.currentSession, 'A.jsonl', '切回后当前会话 = A');
  assert.equal(VM.turnDonePlan(turnA, 'A.jsonl', { currentSession: state.currentSession, viewEpoch: state.viewEpoch }).render, true,
    '切回 A 后旧 turnContext 的 done 可更新文件名（但正文以快照为准）');
  ok('⑩ A→B 演练：A 晚到 done 不改 B / B 发送写 B / 切回 A 快照可见 A 完成内容');
}

// ===========================================================================
// ⑥ app.js 接线绊线（防止修复被悄悄回退）
// ===========================================================================
{
  const sendStart = appSrc.indexOf('async function send(){');
  const sendEnd = appSrc.indexOf('\nlet curTaskId=null;', sendStart);
  assert.ok(sendStart > 0 && sendEnd > sendStart, '（前置）应能切出 send() 函数体');
  const sendSrc = appSrc.slice(sendStart, sendEnd);

  assert.ok(/const turn=createTurnContext\(\{session:turnSession, msg, abortController:turnCtrl, viewEpoch:turnViewEpoch\}\);/.test(sendSrc),
    'send() 必须为本轮建不可变 turnContext（session/msg/abortController/viewEpoch）');
  assert.ok(/const payload=\{message:text,file:turn\.session\};/.test(sendSrc),
    '请求体 file 必须取本轮 turn.session（不是全局 currentSession）');
  assert.equal(/file:currentSession/.test(sendSrc), false, 'send() 内不得再出现 file:currentSession（请求归属只能来自 turnContext）');
  assert.equal(/currentSession\s*=\s*ev\.session/.test(appSrc), false,
    '不得再有 currentSession=ev.session 的无条件回写（H-07 根因；done 必须走 turnDonePlan）');
  assert.ok(/const donePlan=turnDonePlan\(turn, ev\.session, \{currentSession, viewEpoch\}\);/.test(appSrc),
    'done 回写必须走 turnDonePlan(turn, ev.session, {currentSession, viewEpoch}) 单源判定');
  assert.ok(/currentSession=donePlan\.session;/.test(appSrc), 'done 只写 turnDonePlan 算出的 session');
  assert.ok(/if\(!turnViewIsCurrent\(turn,\{viewEpoch\}\)\)\{/.test(appSrc),
    'onEvent 入口必须有归属闸门：晚到帧只记日志不渲染（不写 DOM/全局状态）');
  assert.ok(/H-07 done 晚到/.test(appSrc), '晚到 done 必须走单列分支并记日志');
  assert.ok(/hasSession: !!turn\.session/.test(sendSrc), 'resync 的 hasSession 必须取 turn.session');
  assert.ok(/await loadSession\(turn\.session\)/.test(sendSrc), 'resync 重取必须 loadSession(turn.session)（不读全局）');
  assert.ok(/file: turn\.session\|\|null/.test(sendSrc), '断流恢复 /api/events 的 file 必须取 turn.session');
  ok('⑪ 接线：turnContext 冻结本轮 / 请求与恢复只读 turn.session / done 走 turnDonePlan / 晚到帧闸门');
}
{
  const newChatSrc = between(appSrc, "$('#newChat').onclick=async()=>{", "$('#sessMgrBtn').onclick", 'newChat handler');
  assert.ok(/if\(!\(await guardSessionSwitch\(\)\)\) return;/.test(newChatSrc), '新建对话必须先过 guardSessionSwitch（生成中确认停止并切换）');
  assert.ok(/viewEpoch\+=1;/.test(newChatSrc), '新建对话必须 viewEpoch+=1（旧轮归属失效）');
  const sessSrc = between(appSrc, "$('#sessions').onchange=async e=>{", "\n\n// ====", 'sessions onchange');
  assert.ok(/if\(!\(await guardSessionSwitch\(\)\)\)\{ e\.target\.value=currentSession\|\|''; return; \}/.test(sessSrc),
    '会话切换必须先过 guardSessionSwitch；取消时下拉复位到当前会话');
  assert.ok(/viewEpoch\+=1;/.test(sessSrc), '切换会话必须 viewEpoch+=1');
  assert.ok(/if\(generating&&currentSession===s\.file\)\{ uiAlert\(/.test(appSrc),
    '删除当前会话在生成中必须被挡住（先停止本轮）');
  assert.ok(/viewEpoch\+=1; currentSession=null;/.test(appSrc), '删除当前会话后要推进 viewEpoch（旧轮 done 不再认领）');
  ok('⑫ 接线：新建/切换都过 guard + viewEpoch+1；取消复位；生成中删除当前会话被挡');
}
{
  const guardBody = between(appSrc, 'async function guardSessionSwitch(){', '// —— 输入框上方工作状态条', 'guardSessionSwitch');
  assert.ok(/await uiConfirm\(d\.message\)/.test(guardBody), '生成中切换必须弹确认（uiConfirm），不能静默切');
  assert.ok(/await stopTurnFromButton\(\)/.test(guardBody), '确认后必须走既有停止唯一出口 stopTurnFromButton');
  assert.ok(/await waitForTurnIdle\(12000\)/.test(guardBody), '停止后必须等回合收尾（waitForTurnIdle），不能只发 abort 就切');
  assert.ok(/switchGuardBusy/.test(guardBody), '必须有并发守卫（连点/多入口不重复弹确认）');
  assert.ok(/async function waitForTurnIdle\(maxMs\)\{/.test(appSrc), '必须有 waitForTurnIdle 实现');
  ok('⑬ 接线：guard = uiConfirm + stopTurnFromButton + waitForTurnIdle + 并发 busy');
}

// ===========================================================================
// ⑦ 源码层面确认：保留「切会话 → B 发送写入 B」的请求归属语义
// ===========================================================================
{
  assert.ok(/const turnSession=currentSession, turnViewEpoch=viewEpoch;/.test(appSrc),
    'send() 必须在发起时捕获 turnSession + turnViewEpoch（之后不读全局）');
  assert.ok(/const turn=createTurnContext\(/.test(appSrc) && /payload=\{message:text,file:turn\.session\}/.test(appSrc),
    '请求体 file = turn.session（B 界面发送必写 B，不会拿到旧轮的 A）');
  assert.ok(/turnViewIsCurrent\(turn,\{viewEpoch\}\)/.test(appSrc), '视图归属用 viewEpoch 与 turn.viewEpoch 比较（新对话也能判别）');
  assert.ok(/if\(v===\(currentSession\|\|''\)\) return;/.test(appSrc), '点当前会话不触发守卫/切换（避免误弹确认）');
  ok('⑭ 请求归属：turnSession 捕获 → payload.file=turn.session（B 发送写 B）');
}

console.log(`\n✅ test/ui-h07-session-switch.js：${passed} 组 / 全部通过`);
process.exit(0);
