// Playwright 真浏览器 e2e 的全局装配（globalSetup）+ 供 spec 复用的工具。
//
// 两种形态：
//   · 子进程 `node helpers.mjs --mock-server`：只起 mock 端点——OpenAI 兼容
//     `/v1/chat/completions`（Agent 路径 / 增强提示词共用）、`/v1/models`，
//     以及应用模式 Anthropic `/approot/anthropic/v1/messages`；监听随机端口，
//     把端口打印到 stdout（父进程据此写 config.json / 拼 MINGDAO_APP_BASEURL）。
//   · 作为 Playwright globalSetup（default export）：起 mock 子进程 + WebUI 服务器，
//     写 .runtime.json（baseURL / home / work / pid）供 spec 读取；返回 teardown 杀进程清目录。
//
// spec 侧 `import { baseURL, gotoApp, ENHANCED_TEXT } from './helpers.mjs'`。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..', '..');
export const RUNTIME_FILE = path.join(__dirname, '.runtime.json');

// 增强提示词 mock 返回的固定改写结果（与输入明显不同，便于「应用/撤销」断言）。
export const ENHANCED_TEXT = '请把上面的任务拆解为三个可执行的步骤，并逐条说明输入、处理与输出';

// 源码里不放密钥形态字面量（公开仓库密钥扫描）；运行时拼装等价。
const FAKE = (p, n = 20) => p + 'x'.repeat(n);

function safeRm(target) {
  if (!target) return;
  for (let i = 0; i < 3; i++) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch {
      /* 短暂占用（杀毒/后台），重试 */
    }
  }
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {}
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = /** @type {import('node:net').AddressInfo} */ (srv.address()).port;
      srv.close(() => resolve(p));
    });
  });
}

// ---------- mock 端点（子进程内运行） ----------
function openaiSse(res, payload) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
  res.write('data: ' + JSON.stringify(payload) + '\n\n');
  res.end('data: [DONE]\n\n');
}

// 第一次真实 Agent 工具请求返回 write 工具调用（触发 ask 权限确认）；本地端点预检探针不计入。
let agentToolRequests = 0;

// 应用模式：慢速 Anthropic SSE，持续产文本直到客户端停止（或兜底 500 帧后收尾）。
function handleAppModeSse(res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
  const ev = (type, o) => {
    try {
      if (!res.writableEnded && !res.destroyed) res.write(`event: ${type}\ndata: ${JSON.stringify(o)}\n\n`);
    } catch {}
  };
  ev('message_start', { type: 'message_start', message: { usage: { input_tokens: 10 } } });
  ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  let n = 0;
  const timer = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      clearInterval(timer);
      return;
    }
    n += 1;
    ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '应用模式回答片段' + n } });
    if (n >= 500) {
      ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } });
      ev('message_stop', { type: 'message_stop' });
      res.end();
      clearInterval(timer);
    }
  }, 150);
  res.on('close', () => clearInterval(timer));
}

function startMockServer() {
  return http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://localhost');
    if (req.method !== 'POST') {
      if (u.pathname === '/v1/models' || u.pathname === '/models') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'test-model', object: 'model' }] }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end('{}');
      return;
    }
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      let parsed = {};
      try {
        parsed = JSON.parse(body || '{}');
      } catch {}
      if (u.pathname.endsWith('/anthropic/v1/messages')) {
        handleAppModeSse(res);
        return;
      }
      // OpenAI 兼容 /chat/completions：Agent（带工具）/ 增强提示词（tools:[]）/ 本地端点预检探针。
      const serialized = JSON.stringify(parsed?.messages || []);
      if (serialized.includes('mingdao_probe')) {
        openaiSse(res, {
          model: 'test-model',
          choices: [{ delta: { content: '探针' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 3, completion_tokens: 1 },
        });
        return;
      }
      const tools = Array.isArray(parsed.tools) ? parsed.tools : [];
      if (!tools.length) {
        openaiSse(res, {
          model: 'test-model',
          choices: [{ delta: { content: ENHANCED_TEXT }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        });
        return;
      }
      agentToolRequests += 1;
      if (agentToolRequests === 1) {
        openaiSse(res, {
          model: 'test-model',
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_e2e_pw',
                    type: 'function',
                    function: { name: 'write', arguments: JSON.stringify({ path: 'playwright-e2e.txt', content: 'pw 成功\n' }) },
                  },
                ],
                finish_reason: 'tool_calls',
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 10 },
        });
        return;
      }
      openaiSse(res, {
        model: 'test-model',
        choices: [{ delta: { content: 'Agent 回复完成！' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      });
    });
  });
}

// ---------- mock 子进程入口 ----------
if (process.argv.includes('--mock-server')) {
  const server = startMockServer();
  server.listen(0, '127.0.0.1', () => {
    const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    process.stdout.write(`MOCK_READY port=${port}\n`);
  });
  const shutdown = () => {
    try {
      server.close();
    } catch {}
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

// ---------- runtime 读取（spec 侧） ----------
let cachedRuntime = null;
export function runtime() {
  if (!cachedRuntime) {
    cachedRuntime = JSON.parse(fs.readFileSync(RUNTIME_FILE, 'utf8'));
  }
  return cachedRuntime;
}
export function baseURL() {
  return runtime().baseURL;
}

/** 打开 WebUI 首页并等待 init 完成（/api/state 回填后页面上出现 test-model）。 */
export async function gotoApp(page) {
  await page.goto(baseURL() + '/');
  await page.waitForSelector('#input', { timeout: 20000 });
  await page.waitForFunction(
    () => document.body && document.body.innerText.includes('test-model'),
    { timeout: 20000 },
  );
}

// ---------- globalSetup ----------
export async function globalSetup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-pw-home-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-pw-work-'));

  // 1. 起 mock 子进程（随机端口）
  const mock = spawn(process.execPath, [path.join(__dirname, 'helpers.mjs'), '--mock-server'], {
    env: { ...process.env, MINGDAO_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let mockLog = '';
  mock.stdout.on('data', (d) => (mockLog += d));
  mock.stderr.on('data', (d) => (mockLog += d));
  let mockPort = null;
  const mockDeadline = Date.now() + 15000;
  while (!mockPort && Date.now() < mockDeadline) {
    const m = mockLog.match(/MOCK_READY port=(\d+)/);
    if (m) {
      mockPort = Number(m[1]);
      break;
    }
    if (mock.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  if (!mockPort) throw new Error('mock 端点未在 15s 内就绪：' + mockLog.slice(-600));

  // 2. 写隔离配置（Agent/enhance 走 OpenAI mock；应用模式走 appApi + MINGDAO_APP_BASEURL）
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({
      provider: 'custom',
      model: 'test-model',
      baseUrl: `http://127.0.0.1:${mockPort}/v1`,
      permission: 'ask',
      contextBudget: 32000,
      appApi: { enabled: true, model: 'deepseek-flash', safetyLevel: 'high', maxTokens: 8192, maxTurns: 8, cleanupFiles: true },
    }),
  );
  fs.writeFileSync(
    path.join(home, 'credentials.json'),
    JSON.stringify({ custom: FAKE('sk-test-', 20), deepseek: FAKE('sk-test-ds-', 20) }),
    { mode: 0o600 },
  );

  // 3. 起 WebUI 服务器（与 e2e-local / cross-mode-projection 同一启动方式）
  let baseURL = null;
  let webChild = null;
  for (let attempt = 0; attempt < 3 && !baseURL; attempt++) {
    const port = await freePort();
    const child = spawn(process.execPath, [path.join(root, 'src', 'cli.js'), 'web', String(port)], {
      cwd: work,
      env: { ...process.env, MINGDAO_HOME: home, MINGDAO_APP_BASEURL: `http://127.0.0.1:${mockPort}/approot` },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    webChild = child;
    let log = '';
    child.stdout.on('data', (d) => (log += d));
    child.stderr.on('data', (d) => (log += d));
    const deadline = Date.now() + 20000;
    while (!baseURL && Date.now() < deadline) {
      const m = log.match(/地址: http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        baseURL = `http://127.0.0.1:${m[1]}`;
        break;
      }
      if (/已占用|EADDRINUSE/.test(log)) break;
      if (child.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    if (baseURL) break;
    try {
      child.kill('SIGTERM');
    } catch {}
    await new Promise((r) => child.once('close', r));
  }
  if (!baseURL) throw new Error('WebUI 服务器三次尝试均未在 20s 内就绪（端口冲突或启动超时）');

  // 4. 写运行时信息供 spec 读取
  fs.writeFileSync(
    RUNTIME_FILE,
    JSON.stringify({ baseURL, home, work, mockPort, mockPid: mock.pid, webPid: webChild.pid }),
  );

  return async () => {
    // teardown 可能跑在另一进程：靠 runtime 文件里的 pid 杀进程 + 清目录
    let rt = {};
    try {
      rt = JSON.parse(fs.readFileSync(RUNTIME_FILE, 'utf8'));
    } catch {}
    for (const pid of [rt.webPid, rt.mockPid]) {
      if (!pid) continue;
      try {
        process.kill(pid, 'SIGTERM');
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 500));
    safeRm(rt.home);
    safeRm(rt.work);
    try {
      fs.rmSync(RUNTIME_FILE, { force: true });
    } catch {}
  };
}

// Playwright globalSetup 要求文件导出「单个函数」（default 导出）。
export default globalSetup;

