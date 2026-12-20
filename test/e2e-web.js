// WebUI 端到端测试：mock Provider + 真实 HTTP 服务器 + SSE 事件流。
// 覆盖：页面加载、state、聊天流（text/tool/done）、ask 权限模态（允许/拒绝）、会话列表。
// 运行：node test/e2e-web.js

import assert from 'node:assert/strict';

// v0.6.10（下游 PR #10 的同类问题）：源码里**不放密钥形态的字面量**——公开仓库会被密钥扫描命中，
// 也会让人误以为漏了真钥。测试只需要"能被规则认出的字符串"，运行时拼装等价。
const FAKE = (/** @type {string} */ p, /** @type {number} */ n = 20) => p + 'x'.repeat(n);
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Windows：detached 后台任务/杀毒等短暂占用目录会让 rmSync 抛 EBUSY——清理容错重试（评估 D5）
const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
const sleepMs = (ms) => Atomics.wait(sleepBuf, 0, 0, ms);
function safeRm(target) {
  if (!target) return;
  for (let i = 0; i < 3; i++) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch {
      sleepMs(150);
    }
  }
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {}
}

let passed = 0;
function ok(name) {
  passed += 1;
  console.log(`  ✓ web：${name}`);
}

// ---------- mock Provider ----------
let requestCount = 0;
let lastPayload = null;
let payloadLog = [];
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const parsed = JSON.parse(body);
    lastPayload = parsed;
    payloadLog.push(parsed);
    const sse = (payload) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
      res.end('data: [DONE]\n\n');
    };
    // v0.4.7（T10）：SLOWCHAT 标记 → 延迟 3 秒再回，用于「同一会话并发回合」的回归
    if (JSON.stringify(parsed?.messages || []).includes('SLOWCHAT')) {
      setTimeout(() => sse({ choices: [{ delta: { content: '慢回复完成' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } }), 3000);
      return;
    }
    if (!parsed.tools || !parsed.tools.length) {
      return sse({ choices: [{ delta: { content: '摘要' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
    }
    requestCount += 1;
    if (requestCount === 1) {
      return sse({
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: 'call_w', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: 'web.txt', content: 'web 成功\n' }) } },
              ],
              finish_reason: 'tool_calls',
            },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      });
    }
    sse({ choices: [{ delta: { content: '网页回复完成！' }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 10 } });
  });
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
const mockPort = mock.address().port;

// ---------- 隔离环境 ----------
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-web-'));
function writeConfig(permission) {
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({
      provider: 'custom',
      model: 'test-model',
      baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      permission,
      contextBudget: 32000,
    })
  );
}
writeConfig('auto');
fs.writeFileSync(path.join(home, 'credentials.json'), JSON.stringify({ custom: FAKE('sk-test-', 20) }), { mode: 0o600 });

// 启动 web 服务器（可反复调用；返回 {child, base}）。
// Windows 随机端口可能命中 Hyper-V 保留段（如 50770–50869）抛 EACCES/EADDRINUSE——捕获后换端口重试（评估 P2-2）
let webChild = null;
/**
 * 取一个可用的监听端口。两步走，优先第一步：
 *  ① 在 **20000–32000** 里随机挑一个并实测能否 bind——这段在三大平台的默认临时端口范围
 *     （Linux 32768–60999、macOS/Windows 49152–65535）**之外**，因此内核不会把它分配给
 *     本测试自己的出站连接。原写法 `40000+random*20000` 正落在临时范围内，这才是
 *     `EADDRINUSE 127.0.0.1:45730` 的根因。
 *  ② ①全失败时退回 `listen(0)`（系统分配），保证任何环境下都拿得到端口。
 * 两种情况都会「先 bind 验证再交还」，把端口被别的东西抢先占住的概率压到最低。
 */
async function probe(port) {
  return await new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}
async function freePort() {
  for (let i = 0; i < 8; i++) {
    const p = 20000 + Math.floor(Math.random() * 12000);
    if (await probe(p)) return p;
  }
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}
async function startWeb(workDir) {
  if (webChild) {
    webChild.kill('SIGTERM');
    await new Promise((r) => webChild.once('close', r));
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    // v0.6.0 修复（CI ubuntu-22 实测失败：`listen EADDRINUSE 127.0.0.1:45730`）：
    // 旧写法 `40000 + random*20000` 落在 **Linux 的临时端口范围 32768–60999** 内，
    // 而本测试自身要发大量 HTTP 请求——内核会把同一个端口分配给测试自己的**出站**连接，
    // 于是「随机挑一个空闲端口」变成「随机挑一个正在被自己占用的端口」，负载高时必现。
    // 改为与其它测试一致的做法：让系统在 listen(0) 时分配，再关闭交还给被测进程；
    // 并叠加「发现被占用就立刻换端口」，把残余的 TOCTOU 窗口也兜住。
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(root, 'src', 'cli.js'), 'web', String(port)], {
      cwd: workDir,
      env: { ...process.env, MINGDAO_HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    webChild = child;
    let log = '';
    child.stdout.on('data', (d) => (log += d));
    child.stderr.on('data', (d) => (log += d));
    let base = null;
    let exitedEarly = false;
    child.on('exit', (code) => {
      if (code !== null && code !== 0) exitedEarly = true;
    });
    const deadline = Date.now() + 20000; // 由 12s 放宽到 20s：CI 负载下 CLI 启动（挂载 Pack 等）可能更慢
    while (!base && !exitedEarly && Date.now() < deadline) {
      const m = log.match(/地址: http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        base = `http://127.0.0.1:${m[1]}`;
        break;
      }
      // 端口被占用时不必等满预算——立刻换一个端口重试（旧写法会白等 12s×3）
      if (/已占用|EADDRINUSE/.test(log)) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    if (base) return base;
    // 端口被保留/占用：杀掉换端口重试
    try {
      child.kill('SIGTERM');
    } catch {}
    await new Promise((r) => child.once('close', r));
  }
  assert.ok(false, 'web 服务器三次尝试均未在 20s 内就绪（端口冲突或启动超时）');
  return null;
}

// 读取一条聊天 SSE 流；遇到 ask 事件时调用 answerFn(id)（返回答案）
async function chatOnce(base, message, answerFn) {
  const payload = typeof message === 'string' ? { message } : message;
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
      let ev;
      try {
        ev = JSON.parse(line.slice(5));
      } catch {
        continue;
      }
      events.push(ev);
      if (ev.type === 'ask' && answerFn) {
        const answer = answerFn(ev);
        const pr = await fetch(base + '/api/permission', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: ev.id, answer, taskId: ev.taskId }),
        });
        assert.equal(pr.status, 200, '应答权限确认应返回 200');
      }
    }
  }
  return events;
}

const work1 = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-webwork-'));
let base = await startWeb(work1);

// ---------- 1. 页面与状态 ----------
{
  const html = await (await fetch(base + '/')).text();
  assert.ok(html.includes('MingDao'), '首页应包含标题');
  // 质检 Q2：SPA JS 已外置到 /app.js（CSP 收紧去 unsafe-inline），聊天接口引用随之移到 app.js
  assert.ok(html.includes('/app.js'), '首页应引用外部 app.js');
  const appjs = await (await fetch(base + '/app.js')).text();
  assert.ok(appjs.includes('/api/chat'), '前端应引用聊天接口');
  const st = await (await fetch(base + '/api/state')).json();
  assert.equal(st.ok, true);
  assert.equal(st.model, 'test-model');
  assert.ok(Array.isArray(st.sessions));
  ok('首页与 /api/state');
}

// ---------- 1.5 界面配置：模型与权限切换 ----------
{
  const cfg1 = await (await fetch(base + '/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ permission: 'readonly' }) })).json();
  assert.equal(cfg1.ok, true, '权限切换应成功');
  assert.equal(cfg1.permission, 'readonly');
  const st1 = await (await fetch(base + '/api/state')).json();
  assert.equal(st1.permission, 'readonly');
  // 模型列表按「已设 Key 的服务商」过滤：e2e 只配了 custom，故仅当前模型兜底条目
  assert.ok(Array.isArray(st1.models) && st1.models.length >= 1, '应返回可选模型列表');
  assert.ok(st1.models.some((m) => m.name === 'test-model'), '当前模型应兜底列出');
  assert.ok(st1.models.every((m) => m.providerLabel), '模型应带服务商分组标签');
  assert.ok(Array.isArray(st1.permissions) && st1.permissions.length === 3);
  assert.ok(typeof st1.contextBudget === 'number');
  const set2 = await (await fetch(base + '/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ routing: true, contextBudget: 50000 }) })).json();
  assert.equal(set2.ok, true);
  assert.equal(set2.routing, true);
  assert.equal(set2.contextBudget, 50000);
  // v0.11.0（安全审计 #1）：沙箱必须与 permission=auto **同口径**——无令牌只许收紧，降级需令牌。
  // 旧门禁在这里正面断言"无令牌改 sandbox 成功"，等于把缺陷（本机任意进程可关沙箱，
  // 且 readonly/safe 档放行网络 → 沙箱内命令可回环解除隔离）固化成契约。
  const sbxUp = await fetch(base + '/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sandbox: 'safe' }) });
  const sbxUpJ = await sbxUp.json();
  assert.equal(sbxUp.status, 200, '无令牌收紧沙箱（off → safe）应允许');
  assert.equal(sbxUpJ.sandbox, 'safe', '收紧后的沙箱档位应回显');
  const sbxDown = await fetch(base + '/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sandbox: 'off' }) });
  const sbxDownJ = await sbxDown.json();
  assert.equal(sbxDown.status, 403, '无令牌降级沙箱（safe → off）必须被拒，与 auto→403 对称');
  assert.equal(sbxDownJ.code, 'SANDBOX_DOWNGRADE_REQUIRES_TOKEN', '拒绝应带可见错误码');
  const badBudget = await fetch(base + '/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contextBudget: 100 }) });
  assert.equal(badBudget.status, 400, '预算过小应拒绝');
  const bad = await fetch(base + '/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'qwen3.7-max' }) });
  const badJ = await bad.json();
  assert.equal(bad.status, 400, '无 Key 的模型应拒绝');
  assert.ok(String(badJ.error).includes('API Key'));
  // v0.6.30（H-11）：无令牌 WebUI 不得把权限改成 auto（同机任意进程可 POST /api/chat 并自答确认）。
  const back = await fetch(base + '/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'test-model', permission: 'auto' }) });
  const backJ = await back.json();
  assert.equal(back.status, 403, '无令牌 WebUI 改 auto 必须被拒');
  assert.equal(backJ.code, 'PERMISSION_AUTO_REQUIRES_TOKEN', '拒绝应带可见错误码');
  ok('界面配置：权限切换 / 模型列表 / 无 Key 拒绝 / 无令牌 auto 拒绝 / 无令牌沙箱降级 403');

  // 后续聊天用例需要 auto：绕开被限制的改档入口，直接把 auto 写进 config.json 后重启
  // （H-11 只约束服务端改档入口，不禁止用户显式声明的配置）。
  writeConfig('auto');
  base = await startWeb(work1);
}

// ---------- 2. 聊天流：text + tool + done（auto 权限） ----------
{
  requestCount = 0;
  const events = await chatOnce(base, '创建 web.txt');
  const types = events.map((e) => e.type);
  assert.ok(types.includes('text'), '应有文本事件');
  assert.ok(types.includes('toolStart'), '应有工具开始事件（执行中卡片）');
  assert.ok(types.includes('turnStart'), '应有回合开始事件（持续思考指示）');
  assert.ok(types.includes('tool'), '应有工具事件');
  assert.ok(types.includes('usage'), '应有用量事件');
  assert.ok(types.includes('done'), '应有 done 事件');
  const startIdx = events.findIndex((e) => e.type === 'toolStart');
  const toolIdx = events.findIndex((e) => e.type === 'tool');
  assert.ok(startIdx > -1 && toolIdx > startIdx, '工具开始事件应在完成事件之前');

  // v0.6.0 C1：**WebUI 回合也必须进执行账本**。
  // 此前只有 CLI 路径有账本断言（smoke），WebUI 走的是同一条 agent.runTurn 但没有任何用例覆盖
  // ——有人重构 runTurn 时很容易让账本只在 CLI 生效而无人察觉。这里钉住这条跨特性链路。
  {
    const ledDir = path.join(home, 'ledger');
    const files = fs.existsSync(ledDir) ? fs.readdirSync(ledDir).filter((f) => f.endsWith('.jsonl')) : [];
    assert.ok(files.length >= 1, 'WebUI 回合应产生执行账本');
    const evs = fs
      .readFileSync(path.join(ledDir, files[0]), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return { type: 'corrupt' };
        }
      });
    const evTypes = evs.map((e) => e.type);
    for (const need of ['run.start', 'model.round', 'run.end']) {
      assert.ok(evTypes.includes(need), `WebUI 回合的账本应含 ${need}（实际：${evTypes.join(',')}）`);
    }
    // 账本默认即脱敏：不得出现明文密钥（桩环境的 key 是 sk-rc 之类，这里用通用断言）
    const raw = fs.readFileSync(path.join(ledDir, files[0]), 'utf8');
    assert.ok(!/sk-[A-Za-z0-9_-]{10,}/.test(raw), '账本不得包含明文密钥');
  }
  assert.equal(events[toolIdx].seq, events[startIdx].seq, '开始与完成事件应同 seq 配对');
  const doneEv = events.find((e) => e.type === 'done');
  assert.ok(doneEv.stats && doneEv.stats.deliverables.includes('web.txt'), 'done 应带交付物统计（web.txt）');
  assert.ok(doneEv.stats.toolCount >= 1, 'done 应带工具步数统计');
  const tool = events.find((e) => e.type === 'tool');
  assert.equal(tool.name, 'write');
  assert.equal(tool.result.ok, true);
  assert.ok(events.some((e) => e.type === 'text' && e.delta.includes('网页回复完成')), '应有流式最终文本');
  assert.equal(fs.readFileSync(path.join(work1, 'web.txt'), 'utf8'), 'web 成功\n');
  ok('聊天流：text/tool/done + 文件落盘');
}

// ---------- 3. ask 权限模态：拒绝 → 不执行 ----------
{
  writeConfig('ask');
  const work2 = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-webwork2-'));
  base = await startWeb(work2);
  requestCount = 0;
  const events = await chatOnce(base, '创建 web.txt', () => 'n');
  assert.ok(events.some((e) => e.type === 'ask'), '应收到权限确认事件');
  assert.ok(!fs.existsSync(path.join(work2, 'web.txt')), '拒绝后文件不应创建');
  assert.ok(events.some((e) => e.type === 'toolDenied'), '应有拒绝标记');
  ok('ask 权限模态：拒绝 → 工具不执行');
}

// ---------- 4. ask 权限模态：允许 → 执行 ----------
{
  const work3 = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-webwork3-'));
  base = await startWeb(work3);
  requestCount = 0;
  const events = await chatOnce(base, '创建 web.txt', () => 'y');
  assert.ok(events.some((e) => e.type === 'tool' && e.result.ok), '允许后工具应执行');
  assert.equal(fs.readFileSync(path.join(work3, 'web.txt'), 'utf8'), 'web 成功\n');
  assert.ok(events.some((e) => e.type === 'done'));
  ok('ask 权限模态：允许 → 工具执行');
}

// ---------- 5. 多会话并行 + 任务面板 + 中断路由 ----------
{
  writeConfig('auto');
  const workP = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-webpar-'));
  base = await startWeb(workP);
  requestCount = 0;
  const [e1, e2] = await Promise.all([chatOnce(base, '并行任务一'), chatOnce(base, '并行任务二')]);
  assert.ok(e1.some((e) => e.type === 'done') && e2.some((e) => e.type === 'done'), '两个任务都应完成');
  assert.ok(e1[0].taskId && e2[0].taskId && e1[0].taskId !== e2[0].taskId, '任务应有独立 taskId');
  const tp = await (await fetch(base + '/api/tasks')).json();
  assert.ok(tp.tasks.length >= 2, '任务面板应列出任务');
  const abortResp = await fetch(base + '/api/abort', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(abortResp.status, 200, '中断路由应可用');
  ok('多会话并行：并发完成 + taskId 独立 + 任务面板 + 中断路由');
}

// ---------- 3b. v0.4.7 回归：同一会话并发回合必须串行化（T10） ----------
{
  writeConfig('auto');
  const workS = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-websess-'));
  base = await startWeb(workS);
  requestCount = 0;
  // 先跑一轮拿到会话文件名
  const first = await chatOnce(base, '第一个问题');
  const doneEv = first.find((e) => e.type === 'done');
  assert.ok(doneEv && doneEv.session, '应返回会话文件名');
  const sessFile = doneEv.session;

  // 同一会话并发两个回合：一个必须被拒（此前两者各自 loadSession → 记录交错）
  const [a, b] = await Promise.all([
    chatOnce(base, { message: '慢的 SLOWCHAT', file: sessFile }),
    chatOnce(base, { message: '并发的', file: sessFile }),
  ]);
  const busy = [a, b].filter((evs) => evs.some((e) => e.type === 'error' && String(e.message).includes('已有任务在运行')));
  assert.equal(busy.length, 1, `同一会话并发时恰好一个应被拒（实际 ${busy.length} 个）`);

  // 会话文件里不得出现「两条连续 user 消息」这种交错特征
  const rawLines = fs
    .readFileSync(path.join(home, 'sessions', sessFile), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const roles = rawLines.map((m) => m.role);
  let consecutiveUser = false;
  for (let i = 1; i < roles.length; i++) if (roles[i] === 'user' && roles[i - 1] === 'user') consecutiveUser = true;
  assert.ok(!consecutiveUser, '会话记录不得出现连续 user 消息（并发交错特征）：' + JSON.stringify(roles));
  safeRm(workS, { recursive: true, force: true });
  ok('会话串行化：同一会话并发回合被拒 + 会话记录无交错（T10）');
}

// ---------- 6. 会话列表路由 ----------
{
  const st = await (await fetch(base + '/api/sessions')).json();
  assert.equal(st.ok, true);
  assert.ok(st.sessions.length >= 2, '应列出多个会话（含预览）');
  assert.ok(st.sessions.some((s) => s.label.includes('创建 web.txt')), '应能找到工具测试会话');
  assert.ok(st.sessions.some((s) => s.file.startsWith('摘要')), '自动标题应将会话重命名为「摘要」');
  ok('会话列表与预览 + 自动标题');
}

// ---------- 7. 草稿通道（VS Code 选中代码发送） ----------
{
  const post = await fetch(base + '/api/draft', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '来自 VS Code 的代码片段' }) });
  assert.equal(post.status, 200);
  const g1 = await (await fetch(base + '/api/draft')).json();
  assert.equal(g1.text, '来自 VS Code 的代码片段', '第一次读取应返回草稿');
  const g2 = await (await fetch(base + '/api/draft')).json();
  assert.equal(g2.text, '', '读取后应清除');
  ok('草稿通道：写入 / 一次读取 / 自动清除');
}

// ---------- 8. 调度 API（面板可视化后端） ----------
{
  const empty = await (await fetch(base + '/api/schedule')).json();
  assert.equal(empty.ok, true);
  assert.ok(Array.isArray(empty.jobs));
  const bad = await fetch(base + '/api/schedule', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'add', question: '' }) });
  assert.equal(bad.status, 400, '空任务应拒绝');
  const add = await (await fetch(base + '/api/schedule', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'add', question: '面板定时任务', every: '2s' }) })).json();
  assert.equal(add.ok, true);
  assert.ok(add.id);
  const listed = await (await fetch(base + '/api/schedule')).json();
  assert.ok(listed.jobs.some((j) => j.id === add.id));
  const pause = await (await fetch(base + '/api/schedule', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'pause', id: add.id }) })).json();
  assert.equal(pause.ok, true);
  const rm = await (await fetch(base + '/api/schedule', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'remove', id: add.id }) })).json();
  assert.equal(rm.ok, true);
  const after = await (await fetch(base + '/api/schedule')).json();
  assert.ok(!after.jobs.some((j) => j.id === add.id), '删除后应消失');
  ok('调度 API：列表 / 添加 / 暂停 / 删除');
}

// ---------- 9. 会话管理：重命名 / 删除 ----------
{
  requestCount = 0;
  await chatOnce(base, '会话管理测试消息');
  const st = await (await fetch(base + '/api/sessions')).json();
  const target = st.sessions.find((s) => s.label.includes('会话管理测试消息'));
  assert.ok(target, '应存在测试会话');
  const rename = await (await fetch(base + '/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'rename', file: target.file, title: '改名后的会话' }) })).json();
  assert.equal(rename.ok, true);
  assert.ok(rename.file.includes('改名后的会话'));
  const del = await (await fetch(base + '/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'delete', file: rename.file }) })).json();
  assert.equal(del.ok, true);
  const gone = await fetch(base + '/api/session?file=' + encodeURIComponent(rename.file));
  assert.equal(gone.status, 404, '删除后应不可载入');
  const badDel = await fetch(base + '/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'delete', file: '../credentials.json' }) });
  // S-01（v0.12.6）：旧实现先 `path.basename()` 再查存在性，`../credentials.json` 被 basename 成
  // `credentials.json` → 404，因此这条旧断言根本没覆盖到"输入本身就是 . / .."的情形。
  // 现在 delete/rename 统一先走 resolveSessionFile → 路径穿越明确 400（不是 404）。
  assert.equal(badDel.status, 400, '路径穿越应由 resolveSessionFile 严格拒绝（400）');
  // 旧实现里真正致命的两条：`..` = MINGDAO_HOME 本身（会被递归删除）；`.` = 整个 sessions 目录。
  for (const evil of ['..', '.']) {
    for (const action of ['delete', 'rename']) {
      const r = await fetch(base + '/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, file: evil, title: 'x' }) });
      assert.equal(r.status, 400, `${action} file=${JSON.stringify(evil)} 必须 400 拒绝`);
    }
  }
  assert.ok(fs.existsSync(home), 'S-01：MINGDAO_HOME 必须仍然存在（不得被 .. 删除）');
  assert.ok(fs.existsSync(path.join(home, 'sessions')), 'S-01：sessions 目录必须仍然存在（不得被 . 删除）');
  assert.ok(fs.existsSync(path.join(home, 'credentials.json')), 'S-01：credentials.json 必须仍然存在');
  ok('会话管理：重命名 / 删除 / 路径防护');
}

// ---------- 10. 模型与 API Key 管理 ----------
{
  const mc = await (await fetch(base + '/api/models-config')).json();
  assert.equal(mc.ok, true);
  assert.ok(Array.isArray(mc.providers) && mc.providers.some((p) => p.name === 'deepseek'), '应列出内置服务商');
  assert.ok(mc.providers.find((p) => p.name === 'custom').keyState === 'stored', 'custom 的 Key 应来自凭证库');
  assert.ok(mc.providers.find((p) => p.name === 'custom').keyMasked.includes('…'), 'Key 应脱敏显示');
  const add = await (await fetch(base + '/api/models-config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'addCustom', name: 'web-custom', label: '网页自定义', baseUrl: `http://127.0.0.1:${mockPort}/v1`, key: 'sk-web-custom' }) })).json();
  assert.equal(add.ok, true, add.error);
  const badAdd = await fetch(base + '/api/models-config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'addCustom', name: 'Bad Name!', label: 'x', baseUrl: 'https://x/v1' }) });
  assert.equal(badAdd.status, 400, '非法模型名应 400');
  const badUrl = await fetch(base + '/api/models-config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'addCustom', name: 'ok-name', label: 'x', baseUrl: 'ftp://x' }) });
  assert.equal(badUrl.status, 400, '非法 baseUrl 应 400');
  const dup = await fetch(base + '/api/models-config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'addCustom', name: 'web-custom', label: 'x', baseUrl: 'https://x/v1' }) });
  assert.equal(dup.status, 400, '重复添加应 400');
  const st = await (await fetch(base + '/api/state')).json();
  assert.ok(st.models.some((m) => m.name === 'web-custom' && m.custom), '模型下拉应包含自定义模型');
  const sw = await (await fetch(base + '/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'web-custom' }) })).json();
  assert.equal(sw.ok, true, sw.error);
  const up = await (await fetch(base + '/api/models-config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'updateCustom', name: 'web-custom', label: '改标签', baseUrl: `http://127.0.0.1:${mockPort}/v1` }) })).json();
  assert.equal(up.ok, true, up.error);
  const sk = await (await fetch(base + '/api/models-config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'setCustomKey', name: 'web-custom', key: FAKE('sk-new-key-', 20) }) })).json();
  assert.ok(sk.ok && sk.keyMasked.includes('…'), '应支持自定义模型设 Key');
  const pk = await (await fetch(base + '/api/models-config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'setProviderKey', provider: 'deepseek', key: FAKE('sk-ds-test-', 20) }) })).json();
  assert.ok(pk.ok && pk.keyMasked.includes('…'), '应支持服务商设 Key');
  const rk = await (await fetch(base + '/api/models-config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'removeProviderKey', provider: 'deepseek' }) })).json();
  assert.equal(rk.ok, true);
  const rm = await (await fetch(base + '/api/models-config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'removeCustom', name: 'web-custom' }) })).json();
  assert.equal(rm.ok, true, rm.error);
  assert.equal(rm.model, 'deepseek-flash', '删除当前自定义模型应回退默认（新名，见 models.js 的 DEFAULT_MODEL）');
  const back = await (await fetch(base + '/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'test-model' }) })).json();
  assert.equal(back.ok, true, back.error);
  const b1 = await (await fetch(base + '/api/models-config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'setBaseUrl', baseUrl: `http://127.0.0.1:${mockPort}/v1` }) })).json();
  assert.equal(b1.ok, true);
  const html = await (await fetch(base + '/')).text();
  const appjs2 = await (await fetch(base + '/app.js')).text();
  assert.ok(appjs2.includes('pkList') && appjs2.includes('cmAdd'), '前端应包含模型与 Key 管理面板（SPA JS 已外置）');
  ok('模型与 API Key：添加/修改/删除自定义模型 + 服务商 Key 管理');
}

// ---------- 10. 技能库 API：列表 / 安装 / 卸载 ----------
{
  const lib = await (await fetch(base + '/api/skill-library')).json();
  assert.equal(lib.ok, true);
  assert.ok(Array.isArray(lib.library) && lib.library.length >= 20, '技能库应返回 20+ 技能');
  assert.ok(lib.library.every((s) => s.name && s.description), '技能应含名称与描述');
  assert.ok(Array.isArray(lib.installed), '应返回已安装列表');
  const q = await (await fetch(base + '/api/skill-library?q=简历')).json();
  assert.ok(q.library.some((s) => s.name === 'resume'), '关键词查询应命中 resume');
  const ins = await (await fetch(base + '/api/skills', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'install', name: 'resume' }) })).json();
  assert.equal(ins.ok, true, ins.error);
  const lib2 = await (await fetch(base + '/api/skill-library')).json();
  assert.ok(lib2.library.find((s) => s.name === 'resume').installed, '安装后应标记已安装');
  const bad = await fetch(base + '/api/skills', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'install', name: 'nope' }) });
  assert.equal(bad.status, 400, '未知技能应 400');
  const un = await (await fetch(base + '/api/skills', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'uninstall', name: 'resume' }) })).json();
  assert.equal(un.ok, true, un.error);
  const lib3 = await (await fetch(base + '/api/skill-library')).json();
  assert.ok(!lib3.library.find((s) => s.name === 'resume').installed, '卸载后应标记未安装');
  const html = await (await fetch(base + '/')).text();
  assert.ok(html.includes('skillLibList'), '前端应包含技能库面板');
  ok('技能库 API：列表 / 搜索 / 安装 / 卸载');
}

// ---------- 11. 云同步 API：登录 / 状态 / 推送 / 退出 ----------
{
  const { runSyncServer } = await import(pathToFileURL(path.join(root, 'src', 'sync-server.js')).href);
  const syncDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-websync-'));
  const srv = runSyncServer({ port: 0, host: '127.0.0.1', dataDir: syncDir });
  await new Promise((r) => srv.once('listening', r));
  const syncUrl = `http://127.0.0.1:${srv.address().port}`;
  const login = await (await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'login', url: syncUrl, username: 'webuser', password: 'password123', deviceName: 'e2e-web' }) })).json();
  assert.equal(login.ok, true, login.error);
  const st = await (await fetch(base + '/api/sync')).json();
  assert.ok(st.loggedIn && st.username === 'webuser' && st.url === syncUrl, '状态应显示已登录');
  const push = await (await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'push' }) })).json();
  assert.equal(push.ok, true, push.error);
  assert.ok(typeof push.pushed === 'number', '应返回推送数量');
  const bad = await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'login', url: syncUrl, username: 'webuser', password: 'short' }) });
  assert.equal(bad.status, 400, '弱密码应 400');
  // 分享：webuser 创建 → bob 接受（用本机真实存在的会话名）
  const localSessions = fs.readdirSync(path.join(home, 'sessions')).filter((f) => f.endsWith('.jsonl') && !f.includes('.server-') && !f.includes('.remote-'));
  assert.ok(localSessions.length > 0, '应有可分享的本地会话');
  const shareName = localSessions[0];
  const sh = await (await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'share', name: shareName }) })).json();
  assert.equal(sh.ok, true, sh.error);
  assert.ok(/^[0-9a-f]{16}$/.test(sh.shareId), '分享码格式');
  const shares = await (await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'shares' }) })).json();
  assert.ok(shares.mine.some((s) => s.shareId === sh.shareId), '我的分享列表');
  // 改密码（旧密码错 → 400；正确 → ok）
  const pwBad = await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'passwd', oldPassword: 'wrong', newPassword: 'newpassword456' }) });
  assert.equal(pwBad.status, 400, '旧密码错误应 400');
  const pwOk = await (await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'passwd', oldPassword: 'password123', newPassword: 'newpassword456' }) })).json();
  assert.equal(pwOk.ok, true, pwOk.error);
  // bob 登录接受
  await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'logout' }) });
  const lb = await (await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'login', url: syncUrl, username: 'bobuser', password: 'password123', deviceName: 'bob-pc' }) })).json();
  assert.equal(lb.ok, true, lb.error);
  const acc = await (await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'accept', shareId: sh.shareId }) })).json();
  assert.equal(acc.ok, true, acc.error);
  assert.ok(fs.existsSync(path.join(home, 'sessions', acc.savedAs)), '接受后本地应有会话文件');
  // 换回 webuser（新密码）
  await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'logout' }) });
  const lw = await (await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'login', url: syncUrl, username: 'webuser', password: 'newpassword456', deviceName: 'e2e-web' }) })).json();
  assert.equal(lw.ok, true, '新密码登录应成功');
  // 冲突面板：构造备份 → 列表 → 三选一解决
  fs.writeFileSync(path.join(home, 'sessions', 'cf-demo.server-1000.jsonl'), '{"role":"user","content":"远端"}\n');
  fs.writeFileSync(path.join(home, 'sessions', 'cf-demo.remote-2000.jsonl'), '{"role":"user","content":"拉取"}\n');
  const cf = await (await fetch(base + '/api/sync-conflicts')).json();
  assert.ok(cf.conflicts.some((c) => c.base === 'cf-demo.jsonl' && c.entries.length === 2), '冲突列表');
  const rv = await (await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'resolveConflict', base: 'cf-demo.jsonl', choice: 'both' }) })).json();
  assert.equal(rv.ok, true, rv.error);
  const cf2 = await (await fetch(base + '/api/sync-conflicts')).json();
  assert.ok(!cf2.conflicts.some((c) => c.base === 'cf-demo.jsonl'), '解决后应消失');
  const out = await (await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'logout' }) })).json();
  assert.equal(out.ok, true);
  const html = await (await fetch(base + '/')).text();
  assert.ok(html.includes('syncLogin') && html.includes('syncAutoChk'), '前端应包含云同步面板');
  srv.close();
  safeRm(syncDir, { recursive: true, force: true });
  ok('云同步 API：登录 / 状态 / 推送 / 退出');
}

// ---------- 12. 附件：文本内联 / 视觉门控 / 视觉模型图文数组 ----------
{
  requestCount = 0;
  const ev1 = await chatOnce(base, { message: '总结这份文件', attachments: [{ type: 'text', name: 'notes.txt', content: '要点一\n要点二' }] });
  assert.ok(ev1.some((e) => e.type === 'done'), '文本附件聊天应完成');
  const lu1 = lastPayload.messages.find((m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('[文件 notes.txt]'));
  assert.ok(lu1 && lu1.content.includes('要点一'), '文本附件应内联进模型消息');
  // 非视觉模型 + 图片 → error 事件（test-model 无视觉能力）
  const ev2 = await chatOnce(base, { message: '看图', attachments: [{ type: 'image', name: 'a.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }] });
  assert.ok(ev2.some((e) => e.type === 'error' && String(e.message).includes('不支持图片')), '非视觉模型应拒绝图片');
  // 视觉自定义模型（vision:true）→ 图文数组透传
  const addV = await (await fetch(base + '/api/models-config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'addCustom', name: 'web-vision', label: '视觉', baseUrl: `http://127.0.0.1:${mockPort}/v1`, key: FAKE('sk-web-vision-', 20), vision: true }) })).json();
  assert.equal(addV.ok, true, addV.error);
  const swV = await (await fetch(base + '/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'web-vision' }) })).json();
  assert.equal(swV.ok, true, swV.error);
  requestCount = 0;
  const ev3 = await chatOnce(base, { message: '描述这张图', attachments: [{ type: 'image', name: 'a.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }] });
  assert.ok(ev3.some((e) => e.type === 'done'), '视觉模型聊天应完成');
  const lu3 = payloadLog.find((pl) => pl.messages && pl.messages.some((m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url')));
  assert.ok(lu3, '视觉模型应收到图文数组（在请求日志中）');
  const backM = await (await fetch(base + '/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'test-model' }) })).json();
  assert.equal(backM.ok, true, backM.error);
  await fetch(base + '/api/models-config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'removeCustom', name: 'web-vision' }) });
  const html = await (await fetch(base + '/')).text();
  assert.ok(html.includes('attachBtn') && html.includes('fileInput'), '前端应包含上传入口');
  ok('附件：文本内联 / 视觉门控 / 视觉模型图文数组');
}

// ---------- 13. 工作空间头部下拉：新建（目录自动创建）/ 切换（服务端 cwd 跟随） ----------
{
  const newDir = path.join(os.tmpdir(), 'mingdao-ws-' + Date.now());
  const add0 = await (await fetch(base + '/api/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'add', name: '原空间', dir: work1 }) })).json();
  assert.equal(add0.ok, true, add0.error);
  const add = await (await fetch(base + '/api/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'add', name: '自动创建测试', dir: newDir }) })).json();
  assert.equal(add.ok, true, add.error);
  assert.ok(fs.existsSync(newDir), '不存在的目录应自动创建');
  const set = await (await fetch(base + '/api/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'set', name: '自动创建测试' }) })).json();
  assert.equal(set.ok, true, set.error);
  // v0.6.3（P0-3）：工作空间登记/切换返回的是 **realpath 归一化后的规范路径**——
  // 围栏按真实路径判定，返回同一个口径，避免"检查的是 A、用的是 B"。
  // macOS 上 os.tmpdir() 本身就是符号链接（/var/… → /private/var/…），故这里比较规范路径。
  assert.equal(set.dir, fs.realpathSync(newDir));
  const st = await (await fetch(base + '/api/state')).json();
  assert.equal(st.workspace, '自动创建测试', 'state 应显示当前工作空间');
  assert.equal(st.workingDir, fs.realpathSync(newDir), '服务端 workingDir 应跟随切换（同为规范路径）');
  const back = await (await fetch(base + '/api/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'set', name: '原空间' }) })).json();
  assert.equal(back.ok, true, back.error);
  const st2 = await (await fetch(base + '/api/state')).json();
  assert.equal(st2.workingDir, fs.realpathSync(work1), '应能切回原目录（同为规范路径）');
  const html = await (await fetch(base + '/')).text();
  assert.ok(html.includes('wsSel'), '前端应包含工作空间下拉');
  safeRm(newDir, { recursive: true, force: true });
  ok('工作空间：头部下拉 / 目录自动创建 / 服务端切换');
}

// ---------- 14. WebUI 访问令牌与 Host 校验（P1-3/P1-4） ----------
{
  // v0.6.19（§3.76）：不再用 `40000 + random*20000`（正落在内核临时端口段，会被自己的出站连接抢走），
  // 改用与 startWeb 相同的 freePort()：先 bind 探测、必要时 listen(0) 由内核分配。
  const authPort = await freePort();
  const child = spawn(
    process.execPath,
    [path.join(root, 'src', 'cli.js'), 'web', String(authPort), '--auth-token', 'tok-test-123'],
    { cwd: work1, env: { ...process.env, MINGDAO_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  let tbase = null;
  for (let i = 0; i < 60 && !tbase; i++) {
    const m = log.match(/地址: http:\/\/127\.0\.0\.1:(\d+)/);
    if (m) tbase = `http://127.0.0.1:${m[1]}`;
    else await new Promise((r) => setTimeout(r, 200));
  }
  assert.ok(tbase, '带令牌的 web 服务器应在 12s 内就绪：' + log.slice(-300));
  // 端口以子进程实际打印的地址为准（不再假设自己挑的那个数字一定就是它）。
  const authPortActual = Number(new URL(tbase).port);
  assert.ok(Number.isInteger(authPortActual) && authPortActual > 0, '必须能从就绪日志解析出实际监听端口：' + tbase);
  // 壳页面公开（不含数据，SPA 需先加载才能读取 ?token=）
  const shell = await fetch(tbase + '/');
  assert.equal(shell.status, 200, '壳页面应无需令牌即可加载');
  // 数据接口：无令牌 401；query / header 两种携带方式均放行；错误令牌 401
  const noTok = await fetch(tbase + '/api/state');
  assert.equal(noTok.status, 401, '无令牌访问数据接口应 401');
  const byQuery = await fetch(tbase + '/api/state?token=tok-test-123');
  assert.equal(byQuery.status, 200, '?token= 应放行');
  const byHeader = await fetch(tbase + '/api/state', { headers: { 'X-MingDao-Token': 'tok-test-123' } });
  assert.equal(byHeader.status, 200, 'X-MingDao-Token 头应放行');
  const badTok = await fetch(tbase + '/api/state?token=wrong');
  assert.equal(badTok.status, 401, '错误令牌应 401');
  // 权限应答接口同样受令牌保护（taskId 不可枚举）
  const permNoTok = await fetch(tbase + '/api/permission', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'x', answer: 'y', taskId: 't1' }),
  });
  assert.equal(permNoTok.status, 401, '/api/permission 无令牌应 401');
  // Host 白名单（DNS rebinding）：伪造 Host 即使带对令牌也应 403（用原生 http 精确控制 Host 头）
  const badHostStatus = await new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port: authPortActual, path: '/api/state', headers: { Host: `evil.example:${authPortActual}`, 'X-MingDao-Token': 'tok-test-123' } },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      }
    );
    req.on('error', () => resolve(0));
    req.end();
  });
  assert.equal(badHostStatus, 403, '伪造 Host 应 403');
  child.kill('SIGTERM');
  await new Promise((r) => child.once('close', r));
  ok('访问控制：token 认证（query/header/401）+ Host 白名单（DNS rebinding 403）');
}

// ---------- 15. 带上文开关：最近会话日志默认不注入，withJournal 显式注入 ----------
{
  fs.writeFileSync(
    path.join(home, 'journal.jsonl'),
    JSON.stringify({ at: Date.now(), workspace: null, firstUser: '上次做了游戏', outcome: '完成网页游戏', turns: 3 }) + '\n'
  );
  // 注意：会话结束后的自动标题请求也会打到 mock（tools 为空），需在 payloadLog 切片里找聊天请求的 system 消息
  requestCount = 0;
  const mark1 = payloadLog.length;
  await chatOnce(base, '检查系统提示');
  const sys1 = payloadLog.slice(mark1).find((pl) => String(pl.messages?.[0]?.content).includes('工作准则'));
  assert.ok(sys1 && !String(sys1.messages[0].content).includes('recent_sessions'), '默认系统提示不应注入最近会话日志');
  requestCount = 0;
  const mark2 = payloadLog.length;
  await chatOnce(base, { message: '检查系统提示', withJournal: true });
  const sys2 = payloadLog.slice(mark2).find((pl) => String(pl.messages?.[0]?.content).includes('工作准则'));
  assert.ok(sys2 && String(sys2.messages[0].content).includes('recent_sessions') && String(sys2.messages[0].content).includes('上次做了游戏'), 'withJournal 应注入最近会话日志');
  ok('带上文开关：默认全新上下文 / withJournal 显式注入');
}

// ---------- 15b. v0.4.0 Agent Preset：body.preset 应用白名单 + 系统提示段（真实 HTTP 路径） ----------
{
  // 项目级预设放 work1 的 .mingdao/presets/（startWeb 用 work1 作 cwd）
  fs.mkdirSync(path.join(work1, '.mingdao', 'presets'), { recursive: true });
  fs.writeFileSync(
    path.join(work1, '.mingdao', 'presets', 'web-mini.json'),
    JSON.stringify({ name: 'web-mini', label: '网页迷你', systemPrompt: 'WEB_PRESET_MARKER_032', tools: ['read', 'grep'], permission: 'auto' })
  );
  requestCount = 0;
  const mark = payloadLog.length;
  await chatOnce(base, { message: '带预设提问', preset: 'web-mini' });
  const sys = payloadLog.slice(mark).find((pl) => String(pl.messages?.[0]?.content).includes('WEB_PRESET_MARKER_032'));
  assert.ok(sys, '预设系统提示段应注入（到达服务端）');
  const toolsSent = (sys.tools || []).map((/** @type {any} */ t) => t.function.name);
  assert.ok(toolsSent.includes('read') && toolsSent.includes('grep'), '白名单工具应可见');
  assert.ok(!toolsSent.includes('write') && !toolsSent.includes('bash'), '白名单外工具不得下发');
  // 不存在的预设 → banner 提示且不崩溃
  requestCount = 0;
  const evs = await chatOnce(base, { message: '坏预设提问', preset: 'no-such-preset' });
  assert.ok(evs.some((e) => e.type === 'banner' && String(e.text || '').includes('预设')), '不存在预设应发 banner');
  ok('WebUI 预设：白名单真实生效 / 系统提示段到达服务端 / 缺失预设 banner');
}

// ---------- 16. 自动压缩端到端（P3-1）：超预算会话 → 摘要注入 + 会话文件重写 ----------
{
  requestCount = 0;
  let sessFile = null;
  const longMsg = '这是一段用于撑大上下文的中文长文本。'.repeat(600); // ≈ 1 万字 ≈ 7.5K tokens/条
  for (let i = 0; i < 6; i++) {
    requestCount = 0;
    const payload = sessFile ? { message: `第${i}轮：${longMsg}`, file: sessFile } : { message: `第${i}轮：${longMsg}` };
    const evs = await chatOnce(base, payload);
    const done = evs.find((e) => e.type === 'done');
    assert.ok(done, `第${i}轮应完成`);
    sessFile = done.session;
  }
  const raw = fs.readFileSync(path.join(home, 'sessions', sessFile), 'utf8');
  assert.ok(raw.includes('conversation_summary'), '压缩后会话文件应含摘要消息');
  assert.ok(!raw.includes('第0轮：'), '最早消息应已被摘要替代（会话文件重写生效）');
  ok('自动压缩端到端：超预算触发 / 摘要注入 / 会话文件重写');
}

// ---------- 17. 会话级工作空间（P3-4）：并行任务互不串目录 ----------
{
  const wsA = path.join(os.tmpdir(), 'mingdao-wsa-' + Date.now());
  const wsB = path.join(os.tmpdir(), 'mingdao-wsb-' + Date.now());
  fs.mkdirSync(wsA, { recursive: true });
  fs.mkdirSync(wsB, { recursive: true });
  const addA = await (await fetch(base + '/api/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'add', name: '空间A', dir: wsA }) })).json();
  const addB = await (await fetch(base + '/api/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'add', name: '空间B', dir: wsB }) })).json();
  assert.equal(addA.ok && addB.ok, true, '两个工作空间应登记成功');
  await fetch(base + '/api/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'set', name: '空间A' }) });
  // 新会话在 A 中执行（mock 首请求 write web.txt → 写入会话工作空间）
  requestCount = 0;
  const evs1 = await chatOnce(base, '在 A 工作空间干活');
  const sess = evs1.find((e) => e.type === 'done').session;
  assert.ok(fs.existsSync(path.join(wsA, 'web.txt')), '新会话应写入创建时的工作空间 A');
  // 全局切到 B（不带 file）→ 继续同一会话：任务仍应写 A，而不是 B
  await fetch(base + '/api/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'set', name: '空间B' }) });
  safeRm(path.join(wsA, 'web.txt'), { force: true });
  requestCount = 0;
  const evs2 = await chatOnce(base, { message: '继续上次的会话', file: sess });
  assert.equal(evs2.find((e) => e.type === 'done').session, sess, '应继续同一会话');
  assert.ok(fs.existsSync(path.join(wsA, 'web.txt')), '继续会话仍写入其记录的工作空间 A');
  assert.ok(!fs.existsSync(path.join(wsB, 'web.txt')), '全局切换 B 不应影响已有会话');
  // 载入接口返回会话工作空间名
  const sj = await (await fetch(base + '/api/session?file=' + encodeURIComponent(sess))).json();
  assert.equal(sj.workspace, '空间A', '载入接口应返回会话工作空间名');
  // 显式切换（带 file）→ 会话工作空间跟随
  const setWithFile = await (await fetch(base + '/api/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'set', name: '空间B', file: sess }) })).json();
  assert.equal(setWithFile.ok, true, setWithFile.error);
  const sj2 = await (await fetch(base + '/api/session?file=' + encodeURIComponent(sess))).json();
  assert.equal(sj2.workspace, '空间B', '显式切换后会话工作空间应跟随');
  safeRm(wsA, { recursive: true, force: true });
  safeRm(wsB, { recursive: true, force: true });
  ok('会话级工作空间：新会话记录 / 继续不串目录 / 载入返回 / 显式切换跟随');
}

// ---------- 18. 目录浏览器 /api/fs-browse（工作空间目录选择器） ----------
{
  // 质检 A3：浏览根 = 家目录 + 启动目录 + 当前工作空间根——浏览目录建在当前工作空间内
  const wsInfo = await (await fetch(base + '/api/workspaces')).json();
  const dir = path.join(wsInfo.cwd, 'browse-子目录');
  fs.mkdirSync(path.join(dir, '子目录甲'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.hidden-dir'), { recursive: true });
  const r = await (await fetch(base + '/api/fs-browse?dir=' + encodeURIComponent(dir))).json();
  assert.equal(r.ok, true, '应能浏览目录');
  assert.equal(r.path, dir, '应返回当前路径');
  assert.ok(Array.isArray(r.entries), '应返回条目列表');
  assert.ok(r.entries.some((e) => e.name === '子目录甲' && e.path === path.join(dir, '子目录甲')), '应包含普通子目录');
  assert.ok(!r.entries.some((e) => e.name.startsWith('.')), '应过滤隐藏目录');
  const bad = await (await fetch(base + '/api/fs-browse?dir=relative%2Fpath')).json();
  assert.ok(bad.error, '相对路径应被拒绝');
  const notDir = await (await fetch(base + '/api/fs-browse?dir=' + encodeURIComponent(path.join(dir, '子目录甲')) + '%2Fnope')).json();
  assert.ok(notDir.error, '不存在目录应报错');
  // 越界拒绝（质检 A3）：浏览家目录之外且非工作空间根之外的目录应 403。
  // 用系统级目录（Linux/macOS：/etc；Windows：%SystemDrive%\Windows）——
  // 此前用 os.tmpdir() 在 Windows 上 Temp 位于用户目录内（恰是白名单根），断言必红（workbuddy 报告）。
  const outSide = process.platform === 'win32' ? path.join(path.parse(os.homedir()).root, 'Windows') : '/etc';
  const outsideR = await (await fetch(base + '/api/fs-browse?dir=' + encodeURIComponent(outSide))).json();
  assert.ok(outsideR.error && String(outsideR.error).includes('可浏览范围'), '越界目录应被拒绝');

  // v0.4.7（T1）：围栏不得被「登记工作空间」一步自行解除。
  // 修复前：POST /api/workspaces {action:add,dir:'/'} → 再 set → state.workingDir='/' 成为浏览根 → 全盘可枚举；
  // 且 add 会对任意绝对路径 mkdirSync(recursive)（任意位置建目录的写原语）。
  const post = (body) =>
    fetch(base + '/api/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const rootDir = process.platform === 'win32' ? path.parse(os.homedir()).root : '/';
  const regRoot = await post({ action: 'add', name: 'evil-root', dir: rootDir, create: false });
  assert.ok(regRoot.error && String(regRoot.error).includes('不在允许范围'), '登记系统根目录应被拒绝（否则浏览围栏可自行解除）');
  const regOutside = await post({ action: 'add', name: 'evil-outside', dir: outSide, create: false });
  assert.ok(regOutside.error, '登记允许范围之外的目录应被拒绝');
  // 登记合法目录仍应成功，且 set 到越界目录同样被拒
  const okDir = path.join(wsInfo.cwd, 'ok-子目录');
  fs.mkdirSync(okDir, { recursive: true });
  const regOk = await post({ action: 'add', name: 'ok-ws', dir: okDir });
  assert.equal(regOk.ok, true, '允许范围内登记应成功：' + JSON.stringify(regOk));
  const setBad = await post({ action: 'set', name: 'ok-ws', dir: rootDir });
  assert.ok(setBad.error && String(setBad.error).includes('不在允许范围'), 'set 到越界目录应被拒绝（防绕过）');
  const outsideAfter = await (await fetch(base + '/api/fs-browse?dir=' + encodeURIComponent(outSide))).json();
  assert.ok(outsideAfter.error, '越界浏览仍应被拒绝（围栏未被解除）');
  await post({ action: 'remove', name: 'ok-ws' });
  safeRm(okDir, { recursive: true, force: true });

  safeRm(dir, { recursive: true, force: true });
  ok('fs-browse：目录树浏览 / 隐藏目录过滤 / 相对路径与非法路径拒绝 / 越界拒绝 / 登记闸门（T1）');
}

// ---------- 18b. v0.4.7 回归：WebUI 边角（非法 JSON / HEAD / updateCustom / session-finalize） ----------
{
  const jpost = (path_, body, raw) =>
    fetch(base + path_, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: raw !== undefined ? raw : JSON.stringify(body),
    });

  // 非法 JSON 必须 400（此前被静默当 {} → 200，且 /api/config 这类会顺手重写配置）
  const badJson = await jpost('/api/config', null, 'not json at all');
  assert.equal(badJson.status, 400, '非法 JSON 请求体应返回 400');
  const badJsonBody = await badJson.json();
  assert.ok(String(badJsonBody.error).includes('JSON'), '错误信息应说明是 JSON 解析问题');

  // HEAD 是安全方法：不得因缺少 Content-Type 被判 415
  const headR = await fetch(base + '/api/state', { method: 'HEAD' });
  assert.notEqual(headR.status, 415, 'HEAD 不应被当作写方法拒绝（此前 415）');

  // updateCustom 不得 upsert（名字打错不该静默创建新模型）
  const upd = await (await jpost('/api/models-config', { action: 'updateCustom', name: 'no-such-model-xyz', baseUrl: 'https://example.com/v1' })).json();
  assert.ok(upd.error && String(upd.error).includes('不存在'), 'updateCustom 对不存在的模型应报错而非创建');

  // session-finalize 缺文件应 404，且不得回显服务端绝对路径
  const sfR = await jpost('/api/session-finalize', { file: 'no-such-session-xyz.jsonl' });
  assert.equal(sfR.status, 404, '会话文件不存在应返回 404（此前 500）');
  const sfBody = await sfR.json();
  assert.ok(!String(sfBody.error).includes(os.homedir()), '错误信息不得回显服务端绝对路径');
  ok('WebUI 边角：非法 JSON 400 / HEAD 放行 / updateCustom 不 upsert / session-finalize 404 且不泄露路径');
}

// ---------- 19. /api/state 首次使用引导字段（桌面版自动初始化配套） ----------
{
  const st = await (await fetch(base + '/api/state')).json();
  assert.equal(typeof st.keyReady, 'boolean', 'state 应返回 keyReady 布尔字段');
  assert.equal(st.keyReady, true, 'e2e 环境已配置 mock 密钥，keyReady 应为 true');
  ok('state.keyReady：首次使用引导字段（无 Key → 前端显示 ⚙ 设置横幅）');
}

webChild.kill('SIGTERM');
await new Promise((r) => webChild.once('close', r));
mock.close();
for (const d of [work1]) safeRm(d, { recursive: true, force: true });
safeRm(home, { recursive: true, force: true });
console.log(`\nWebUI 端到端测试全部通过：${passed} 项 ✓`);
