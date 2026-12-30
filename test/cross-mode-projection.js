// v0.14.0（审计 H-02）：跨模式协议投影回归套件。
//
// 背景：应用模式成功回合把 Anthropic 协议块数组（thinking / server_tool_use / web_*_tool_result，
// 含回放必需的 signature）写进 assistant.content；同一会话切回 Agent 模式后请求走 OpenAI 兼容
// 协议（providers/openai-compatible.js 原样 JSON 序列化），数组块不在协议内 → 上游 400。
//
// 本套件钉死：
//   A. 纯函数：contentForAgent / projectHistoryForAgent / projectHistoryForAgentWithRestore
//      （只投影 assistant 数组、保留检索/阅读正文、不改入参、user 图文数组直通、restore 还原原始块）；
//   B. 真实 HTTP：临时 home + 真实 Web 服务器 + mock OpenAI 端点，载入含 rawBlocks 的会话后
//      以 Agent 模式发一轮 → 断言上游请求里 assistant.content 是字符串且含检索正文，没有协议块泄漏；
//      同时两种会话形态都覆盖（首条是 system / 首条不是 system）；
//   C. 磁盘真源不被投影改写：会话 .jsonl 里 assistant 仍是原始数组（signature 原样）；
//   D. restore：自动压缩重写会话文件前还原原始块（onCompact 用到的函数）。
//
// 应用模式下一轮仍收原始数组含 signature 由 test/app-mode-roundtrip.js 回归（本套件也断言磁盘未变）。
//
// 运行：node test/cross-mode-projection.js

import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = await import(pathToFileURL(path.join(root, 'src', 'web', 'app-projection.js')).href);

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ 跨模式投影[${name}]`);
};

// ---------- A. 纯函数 ----------
/** 一轮典型的应用模式 assistant 原始块（搜索 + 阅读链接 + 深度思考 + 正文）。 */
const RAW_BLOCKS = [
  { type: 'thinking', thinking: '内部思考内容-THINK', signature: 'SIG-THINK' },
  {
    type: 'server_tool_use',
    id: 'S1',
    name: 'deepseek_web_search',
    input: { action: 'search', queries: ['检索查询词'] },
  },
  {
    type: 'web_search_tool_result',
    tool_use_id: 'S1',
    content: [
      { type: 'web_search_result', url: 'https://example.com/search-result', title: '搜索标题', snippet: '检索正文片段' },
    ],
  },
  {
    type: 'server_tool_use',
    id: 'R1',
    name: 'deepseek_read_url',
    input: { action: 'read_link', url: 'https://example.com/a' },
  },
  {
    type: 'web_fetch_tool_result',
    tool_use_id: 'R1',
    signature: 'SIGNED-PAGE-CONTENT',
    content: { type: 'web_fetch_result', url: 'https://example.com/a', content: { title: '页面 A' } },
  },
  { type: 'text', text: '第一轮答案-TEXT' },
];
const RAW_SNAPSHOT = JSON.stringify(RAW_BLOCKS);

{
  // contentForAgent：数组 → 纯文本，包含正文/思考/检索正文/阅读标题；非数组直通。
  const text = P.contentForAgent(RAW_BLOCKS);
  assert.equal(typeof text, 'string', 'assistant 数组 content 必须投影成字符串');
  assert.ok(!text.includes('[object Object]'), '投影不得出现 [object Object]');
  assert.ok(text.includes('第一轮答案-TEXT'), `投影必须包含正文，实际：${text}`);
  assert.ok(text.includes('内部思考内容-THINK'), '投影必须包含思考文本（模型可读）');
  assert.ok(text.includes('检索正文片段') && text.includes('搜索标题') && text.includes('https://example.com/search-result'), `投影必须包含检索正文/标题/URL，实际：${text}`);
  assert.ok(text.includes('页面 A'), '投影必须包含阅读链接的页面标题');
  assert.ok(!text.includes('SIGNED-PAGE-CONTENT') && !text.includes('server_tool_use') && !text.includes('web_search_tool_result'), '协议块类型/signature 不应泄漏进 Agent 文本');
  assert.equal(JSON.stringify(RAW_BLOCKS), RAW_SNAPSHOT, 'contentForAgent 不得修改传入数组');
  assert.equal(P.contentForAgent('已是字符串'), '已是字符串', '字符串 content 必须原样直通');
  assert.deepEqual(P.contentForAgent({ role: 'user', content: [{ type: 'text', text: 'x' }] }), { role: 'user', content: [{ type: 'text', text: 'x' }] }, '非数组 content 原样直通');
  ok('contentForAgent：数组→纯文本（含检索正文/思考/阅读标题）+ 非数组直通 + 不改入参');
}

{
  assert.equal(P.contentForAgent([]), '', '空数组应投影为空串（不产生非法 content）');
  assert.equal(P.contentForAgent([{ type: 'thinking', thinking: '仅思考' }]), '仅思考', '只有思考块也投影为文本');
  const weird = P.contentForAgent([{ type: 'unknown_future_block', data: { a: 1 } }]);
  assert.equal(weird, '', '未知块不产生 [object Object]（回退空串）');
  ok('contentForAgent：空数组/仅思考/未知块边界');
}

{
  // projectHistoryForAgent：返回新数组；只改 assistant 数组；user 图文数组与字符串消息原样保留。
  const messages = [
    { role: 'system', content: 'SYS' },
    { role: 'user', content: '上一轮问题' },
    { role: 'assistant', content: RAW_BLOCKS },
    { role: 'user', content: [{ type: 'text', text: '看图' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }] },
    { role: 'assistant', content: '旧的纯文本回复' },
  ];
  const before = JSON.stringify(messages);
  const projected = P.projectHistoryForAgent(messages);
  assert.notEqual(projected, messages, '必须返回新数组（不改原数组引用）');
  assert.equal(JSON.stringify(messages), before, 'projectHistoryForAgent 不得修改入参（磁盘真源）');
  assert.equal(projected[0], messages[0], 'system 消息原样复用');
  assert.equal(typeof projected[2].content, 'string', 'assistant 数组 content 投影为字符串');
  assert.ok(projected[2].content.includes('检索正文片段'), '投影后的 assistant 文本必须含检索正文');
  assert.equal(projected[2].role, 'assistant', '角色不变');
  assert.equal(projected[3], messages[3], 'user 图文数组必须原样保留（OpenAI 多模态）');
  assert.equal(projected[4].content, '旧的纯文本回复', '字符串 assistant 内容原样直通');
  assert.equal(P.projectHistoryForAgent(null), null, '非数组输入原样返回');
  ok('projectHistoryForAgent：新数组 + 只投影 assistant 数组 + user 图文/字符串直通 + 不改入参');
}

{
  // projectHistoryForAgentWithRestore：压缩重写前可还原原始协议块（含 signature）。
  const messages = [
    { role: 'system', content: 'SYS' },
    { role: 'user', content: '问题' },
    { role: 'assistant', content: RAW_BLOCKS },
    { role: 'assistant', content: '普通回复' },
  ];
  const before = JSON.stringify(messages);
  const h = P.projectHistoryForAgentWithRestore(messages);
  assert.equal(typeof h.messages[2].content, 'string', 'withRestore 同样投影请求副本');
  assert.ok(h.messages[2].content.includes('检索正文片段'), 'withRestore 投影文本含检索正文');
  // 模拟自动压缩：保留前面部分消息（含投影副本对象引用）+ 新增摘要消息，然后 restore 后落盘。
  const kept = [h.messages[0], { role: 'user', content: '摘要' }, h.messages[2], h.messages[3]];
  const restored = h.restore(kept);
  assert.equal(JSON.stringify(restored[2].content), JSON.stringify(RAW_BLOCKS), 'restore 必须把 assistant 还原成原始协议块（含 signature）');
  assert.equal(restored[2].content[1].id, 'S1', 'restore 后 server_tool_use id 保留');
  assert.equal(restored[3].content, '普通回复', '未被投影的消息不受 restore 影响');
  assert.equal(restored[1].content, '摘要', '压缩新增的摘要消息保留');
  assert.notEqual(restored[2], h.messages[2], 'restore 返回新对象，不就地改压缩后的请求消息');
  assert.equal('content' in h.messages[2] && typeof h.messages[2].content, 'string', 'restore 不得把请求副本改回数组');
  assert.equal(JSON.stringify(messages), before, 'withRestore 全程不改入参');
  assert.deepEqual(h.restore(null), null, 'restore 对非数组原样返回');
  ok('projectHistoryForAgentWithRestore：投影副本 + restore 还原原始块（压缩重写不丢真源）');
}

{
  // v0.15.0（RR-3）：真实 compactConversation 路径下 restore 仍还原保留段的 rawBlocks/signature。
  // 旧脆弱点：compact 的 next 组装靠 `cleanToolPairing(messages.slice(boundary))` 保留同对象引用，
  // restore 用 WeakMap<copy, rawContent> 按对象身份命中；一旦未来 compact 改成克隆消息（如修别的
  // bug 引入 structuredClone），restore 会静默失效 → 压缩重写后 rawBlocks/signature 变纯文本，
  // 破坏应用模式多轮回放。这条回归钉住「真实压缩链路 + restore」的端到端不变量。
  const C = await import(pathToFileURL(path.join(root, 'src', 'compact.js')).href);
  const CTX = await import(pathToFileURL(path.join(root, 'src', 'context.js')).href);
  const early = [];
  for (let i = 0; i < 6; i += 1) {
    early.push({ role: 'user', content: `早期问题 ${i} ${'x'.repeat(200)}` });
    early.push({ role: 'assistant', content: `早期回答 ${i} ${'y'.repeat(300)}` });
  }
  const messages = [
    { role: 'system', content: 'SYS' },
    ...early,
    { role: 'user', content: '最新问题' },
    { role: 'assistant', content: RAW_BLOCKS }, // 保留段的应用模式 assistant 数组块
  ];
  const h = P.projectHistoryForAgentWithRestore(messages);
  const provider = { chat: async () => ({ text: '{"summary":"早期内容摘要"}', usage: { prompt_tokens: 10, completion_tokens: 5 } }) };
  const out = await C.compactConversation({ messages: h.messages, budget: 500, count: CTX.approxTokens, provider, executorModel: 'stub', force: true });
  assert.ok(out && Array.isArray(out.messages), 'compactConversation 应产出结果');
  assert.ok(out.messages.length < messages.length, '压缩应裁剪掉早期消息（force 生效）');
  const restored = h.restore(out.messages);
  const tailAssistant = restored.find((/** @type {any} */ m) => m && m.role === 'assistant' && Array.isArray(m.content));
  assert.ok(tailAssistant, '压缩后保留段必须仍含应用模式 assistant 数组块（restore 命中同对象引用）');
  assert.equal(JSON.stringify(tailAssistant.content), JSON.stringify(RAW_BLOCKS), 'RR-3：真实 compact 路径 + restore 后 rawBlocks/signature 不丢');
  assert.equal(tailAssistant.content[1].id, 'S1', 'restore 后 server_tool_use id 保留');
  ok('RR-3：真实 compactConversation 压缩后 restore 仍还原保留段 rawBlocks/signature');
}

// ---------- B/C. 真实 Web 服务器 + mock OpenAI 端点 ----------
const FAKE = (/** @type {string} */ p, /** @type {number} */ n = 20) => p + 'x'.repeat(n);
function safeRm(target) {
  if (!target) return;
  for (let i = 0; i < 3; i++) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
    }
  }
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {}
}

/** @type {any[]} 真实 Agent 回合的请求体（过滤掉本地端点预检探针）。 */
const captured = [];
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    if (req.method !== 'POST') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
      return;
    }
    let parsed = null;
    try {
      parsed = JSON.parse(body || '{}');
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end('{}');
      return;
    }
    const serialized = JSON.stringify(parsed?.messages || []);
    // 本地端点预检探针（不是本回合的真实请求）：按普通文本快速结束，不进入断言样本。
    if (serialized.includes('mingdao_probe')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '探针' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }
    captured.push(parsed);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Agent 回复完成' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
const mockPort = mock.address().port;

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-crossmode-'));
fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-crossmode-work-'));
fs.writeFileSync(
  path.join(home, 'config.json'),
  JSON.stringify({
    provider: 'custom',
    model: 'test-model',
    baseUrl: `http://127.0.0.1:${mockPort}/v1`,
    permission: 'readonly',
    contextBudget: 32000,
  })
);
fs.writeFileSync(path.join(home, 'credentials.json'), JSON.stringify({ custom: FAKE('sk-test-', 20) }), { mode: 0o600 });

/** 会话行：带 system 首条（走 `session.messages[0]?.role==='system'` 分支）。 */
const SESS_WITH_SYSTEM = 'raw-system-first.jsonl';
/** 会话行：无 system 首条（server 走 `[system, ...session.messages]` 组装分支）。 */
const SESS_NO_SYSTEM = 'raw-no-system.jsonl';
const RAW_LINE = JSON.stringify({ role: 'assistant', content: RAW_BLOCKS, ts: '2026-01-01T00:00:00.000Z' });
fs.writeFileSync(
  path.join(home, 'sessions', SESS_WITH_SYSTEM),
  [JSON.stringify({ role: 'system', content: 'OLD-SYSTEM-PROMPT', ts: '2026-01-01T00:00:00.000Z' }), JSON.stringify({ role: 'user', content: '上一轮问题', ts: '2026-01-01T00:00:01.000Z' }), RAW_LINE, JSON.stringify({ role: 'user', content: '这一轮在 Agent 模式继续', ts: '2026-01-01T00:00:02.000Z' })].join('\n') + '\n'
);
fs.writeFileSync(
  path.join(home, 'sessions', SESS_NO_SYSTEM),
  [JSON.stringify({ role: 'user', content: '无 system 的历史问题', ts: '2026-01-01T00:00:01.000Z' }), RAW_LINE, JSON.stringify({ role: 'user', content: '这一轮在 Agent 模式继续', ts: '2026-01-01T00:00:02.000Z' })].join('\n') + '\n'
);

async function freePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

let webChild = null;
async function startWeb() {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(root, 'src', 'cli.js'), 'web', String(port)], {
    cwd: work,
    env: { ...process.env, MINGDAO_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  webChild = child;
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const m = log.match(/地址: http:\/\/127\.0\.0\.1:(\d+)/);
    if (m) return `http://127.0.0.1:${m[1]}`;
    if (child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`web 服务器未在 20s 内就绪：${log.slice(-600)}`);
}

/** @param {string} base @param {any} payload */
async function chatOnce(base, payload) {
  const resp = await fetch(base + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(resp.status, 200, 'chat 应返回 200');
  const events = [];
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      try {
        events.push(JSON.parse(line.slice(5)));
      } catch {}
    }
  }
  return events;
}

/** 断言上游请求里的 assistant 消息全部是字符串，且含检索正文；user/system 不受影响。 */
function assertAgentPayload(payload, label) {
  const msgs = payload?.messages;
  assert.ok(Array.isArray(msgs), `${label}：上游请求必须带 messages 数组`);
  const assistants = msgs.filter((/** @type {any} */ m) => m.role === 'assistant');
  assert.ok(assistants.length >= 1, `${label}：请求里应包含历史 assistant 消息`);
  for (const a of assistants) {
    assert.equal(typeof a.content, 'string', `${label}：assistant.content 必须是字符串（OpenAI 协议），实际类型 ${Array.isArray(a.content) ? 'array' : typeof a.content}`);
  }
  const joined = assistants.map((a) => a.content).join('\n');
  assert.ok(joined.includes('检索正文片段'), `${label}：assistant 历史必须包含检索正文，实际：${joined}`);
  assert.ok(joined.includes('第一轮答案-TEXT'), `${label}：assistant 历史必须包含上一轮正文`);
  assert.ok(joined.includes('页面 A'), `${label}：assistant 历史必须包含阅读链接标题`);
  const rawTypes = ['server_tool_use', 'web_search_tool_result', 'web_fetch_tool_result', 'SIGNED-PAGE-CONTENT'];
  for (const t of rawTypes) {
    assert.ok(!joined.includes(t), `${label}：请求里的 assistant 文本不得泄漏协议块标记 ${t}`);
  }
  const users = msgs.filter((/** @type {any} */ m) => m.role === 'user');
  assert.ok(users.length >= 1 && users.every((/** @type {any} */ m) => typeof m.content === 'string' || Array.isArray(m.content)), `${label}：user 消息形态正常`);
  const sys = msgs[0];
  assert.equal(sys.role, 'system', `${label}：请求首条必须是 system`);
  assert.equal(typeof sys.content, 'string', `${label}：system.content 必须是字符串`);
  return joined;
}

/** 读会话 .jsonl 里的原始 assistant 协议块（磁盘真源）。 */
function rawAssistantOnDisk(name) {
  const lines = fs.readFileSync(path.join(home, 'sessions', name), 'utf8').split('\n').filter(Boolean);
  const parsed = lines.map((l) => JSON.parse(l));
  return parsed.find((m) => m.role === 'assistant' && Array.isArray(m.content));
}

let base = null;
try {
  base = await startWeb();

  // 会话一：首条是 system（走 session.messages 直用分支）。
  {
    captured.length = 0;
    const events = await chatOnce(base, { message: '这一轮在 Agent 模式继续', file: SESS_WITH_SYSTEM });
    const doneEv = events.find((e) => e.type === 'done');
    assert.ok(doneEv && doneEv.ok !== false, `chat 应正常完成，事件：${events.map((e) => e.type).join(',')}`);
    assert.equal(captured.length, 1, `应恰好捕获 1 个真实 Agent 请求（实际 ${captured.length}）`);
    const joined = assertAgentPayload(captured[0], 'system 首条会话');
    assert.ok(joined.includes('内部思考内容-THINK'), '思考文本也应进入 Agent 文本');
    ok('真实请求（会话首条为 system）：assistant.content 全为字符串且含检索正文/思考/阅读标题');
  }

  // 会话二：无 system 首条（走 [system, ...session.messages] 组装分支）。
  {
    captured.length = 0;
    const events = await chatOnce(base, { message: '这一轮在 Agent 模式继续', file: SESS_NO_SYSTEM });
    const doneEv = events.find((e) => e.type === 'done');
    assert.ok(doneEv && doneEv.ok !== false, `chat 应正常完成，事件：${events.map((e) => e.type).join(',')}`);
    assert.equal(captured.length, 1, `应恰好捕获 1 个真实 Agent 请求（实际 ${captured.length}）`);
    assertAgentPayload(captured[0], '无 system 首条会话');
    assert.ok(captured[0].messages[0].content.includes('MingDao'), '无 system 首条时首条是服务端新组装的 system 提示');
    ok('真实请求（会话无 system 首条）：同样投影为字符串 + 自动补 system');
  }

  // 磁盘真源未被投影改写：会话文件里 assistant 仍是原始块数组（含 signature）。
  {
    for (const name of [SESS_WITH_SYSTEM, SESS_NO_SYSTEM]) {
      const raw = rawAssistantOnDisk(name);
      assert.ok(raw, `${name}：磁盘上应仍有 assistant 数组消息`);
      assert.ok(Array.isArray(raw.content), `${name}：磁盘 assistant.content 必须保持原始数组`);
      const fetchBlock = raw.content.find((/** @type {any} */ b) => b.type === 'web_fetch_tool_result');
      assert.equal(fetchBlock?.signature, 'SIGNED-PAGE-CONTENT', `${name}：磁盘上 signature 必须原样保留`);
      const searchBlock = raw.content.find((/** @type {any} */ b) => b.type === 'web_search_tool_result');
      assert.equal(searchBlock?.content?.[0]?.snippet, '检索正文片段', `${name}：磁盘上检索原始块必须保留`);
      assert.ok(raw.content.some((/** @type {any} */ b) => b.type === 'thinking' && b.signature === 'SIG-THINK'), `${name}：thinking 块与 signature 必须保留`);
    }
    ok('磁盘真源不变：会话 .jsonl 中 assistant 仍为原始块数组（含 signature），应用模式下一轮回放不受影响');
  }

  // 同会话继续第二轮 Agent：仍投影（证明不是只在首轮生效）。
  {
    captured.length = 0;
    const events = await chatOnce(base, { message: 'Agent 模式第二轮', file: SESS_WITH_SYSTEM });
    assert.ok(events.some((e) => e.type === 'done'), '第二轮应完成');
    assert.equal(captured.length, 1, '第二轮应恰好捕获 1 个真实请求');
    const joined = assertAgentPayload(captured[0], '同会话第二轮');
    assert.ok(joined.includes('Agent 回复完成'), '第二轮请求应包含上一轮生成的 assistant 文本');
    assert.ok(rawAssistantOnDisk(SESS_WITH_SYSTEM), '第二轮后磁盘原始块仍在');
    ok('同会话连续第二轮 Agent：历史投影持续生效，原始块仍在磁盘');
  }
} finally {
  try {
    webChild?.kill('SIGTERM');
    await new Promise((r) => (webChild ? webChild.once('close', r) : r(undefined)));
  } catch {}
  try {
    await new Promise((r) => mock.close(r));
  } catch {}
  safeRm(home);
  safeRm(work);
}

console.log(`\n跨模式协议投影测试全部通过：${passed} 项 ✓`);
