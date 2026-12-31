// MCP (Model Context Protocol) 客户端 —— 零依赖实现 stdio 传输 + JSON-RPC 2.0。
// 配置（config.json）：
//   "mcpServers": {
//     "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] },
//     "fetch":      { "command": "npx", "args": ["-y", "mcp-server-fetch"] }
//   }
// 工具命名：mcp__<服务器>__<工具>，与内置工具合并后交给模型；/mcp 查看状态。

import fs from 'node:fs';
import { spawnOpts } from './proc.js';
import { spawn } from 'node:child_process';
import { isSensitiveEnv } from './tools/bash.js';

// 评估 6.2（v0.4.3）：MCP 子进程不再继承完整 process.env（含 API Key）——与 bash/hooks 同口径
// 默认过滤敏感变量；config.mcpEnvKeep 按名放行、config.mcpEnvFilter=false 整体关闭。
//
// v0.6.3（审计 BUG-051）：`mcpEnvFilter=false` 是**显式**逃生口（默认是过滤，已核实无默认关闭路径），
// 但它会把这台机器上**全部**凭据交给**每一个**已配置的 MCP 服务器（多数是 npx 拉来的第三方进程）。
// 不改显式配置（那会破坏用户按需放行的合法用法），但必须**说出来**——只做一次告警，
// 并指向更窄的替代方案 mcpEnvKeep。
let mcpEnvWarned = false;

// 审计 BUG-052（实测复现）：MCP 子进程以 `detached: true` 自成进程组，正常路径都会 stop()
// （CLI/REPL/WebUI 各自的收尾），但**异常退出没有兜底**——`main().catch → process.exit(1)` 不 stop，
// SIGKILL 更不可能。实测：kill -9 父进程后子进程 PPID=1 继续存活（npx 系的孙进程尤其明显）。
// 这里登记所有活着的子进程，并在 process 'exit' 时**整组**清理（'exit' 里只能做同步操作，
// 所以用 process.kill(-pid) 而不是 child.kill 的异步封装）。
// 已知残留（如实说明）：SIGKILL 父进程时本钩子不会执行——那种情况只能靠子进程自身看门狗，
// 不在本仓可控范围内。
/** @type {Set<any>} */
const liveMcpChildren = new Set();
let mcpExitHookInstalled = false;
/** @param {any} child */
function trackMcpChild(child) {
  liveMcpChildren.add(child);
  child.once('exit', () => liveMcpChildren.delete(child));
  if (mcpExitHookInstalled) return;
  mcpExitHookInstalled = true;
  process.on('exit', () => {
    for (const c of liveMcpChildren) {
      try {
        if (process.platform === 'win32') c.kill('SIGKILL');
        else process.kill(-c.pid, 'SIGKILL'); // POSIX：杀整个进程组（含 npx 拉起的孙进程）
      } catch {
        try {
          c.kill('SIGKILL');
        } catch {}
      }
    }
  });
}

function filteredProcessEnv(/** @type {Set<string>} */ keepSet) {
  const out = /** @type {any} */ ({});
  for (const [k, v] of Object.entries(process.env)) {
    if (!isSensitiveEnv(k) || keepSet.has(k)) out[k] = v;
  }
  return out;
}

// 客户端版本读 package.json（评估 P3-9：此前硬编码 '0.6.0' 与真实版本脱节）
const CLIENT_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

const REQUEST_TIMEOUT_MS = 60000;
const HANDSHAKE_TIMEOUT_MS = 20000;

let nextId = 1;

export class McpClient {
  constructor(/** @type {any} */ name, /** @type {any} */ { command, args = [], env = {}, trusted = false }, /** @type {any} */ workingDir, /** @type {any} */ baseEnv = process.env) {
    this.name = name;
    this.command = command;
    this.args = args;
    this.env = env;
    this.baseEnv = baseEnv; // 过滤敏感变量后的基础环境（startMcpServers 注入）
    this.trusted = trusted === true; // v0.4.1 P0：仅 trusted 服务器的 readOnlyHint 才被信任自动放行
    this.workingDir = workingDir;
    this.tools = /** @type {any[]} */ ([]);
    this.child = null;
    this.pending = new Map();
    this.buf = '';
    this.ready = false;
    this.error = null;
    this.stderrTail = '';
  }

  async start() {
    if (this.child) return this;
    this.child = spawn(this.command, this.args, {
      cwd: this.workingDir,
      env: { ...this.baseEnv, ...this.env }, // 敏感变量已过滤（this.baseEnv），this.env 为用户显式覆盖
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true, // POSIX：自成进程组，stop 时整组清理（npx 孙进程不成孤儿）
      ...spawnOpts({ piped: true }), // Windows：不 detach + 隐藏控制台
    });
    trackMcpChild(this.child); // 审计 BUG-052：登记进"活着的 MCP 子进程"，进程退出时整组清理
    this.child.stdout.on('data', (d) => this._onData(d));
    this.child.stderr.on('data', (d) => {
      this.stderrTail = (this.stderrTail + d.toString()).slice(-2000);
    });
    // P1 修复（v0.4.6）：stdin 必须有 error 监听。MCP 服务器若在调用途中退出（或某帧超过管道
    // 缓冲，约 64KB 的 tools/call 参数），stdin.write 的 EPIPE 会作为异步 error 事件抛出；
    // 无人监听即未捕获异常 → 整个进程崩溃（WebUI 下所有并发会话一起死）。try/catch 捕不到异步事件。
    this.child.stdin.on('error', () => {});
    this.child.on('error', (err) => {
      this.error = `启动失败：${err.message}`;
      this._failAll(this.error);
    });
    this.child.on('close', (code) => {
      if (!this.stopped) {
        this.error = this.error || `进程退出（code ${code}）${this.stderrTail ? '：' + this.stderrTail.slice(-300) : ''}`;
        this._failAll(this.error);
      }
    });
    try {
      await this._handshake();
      await this._listTools();
    } catch (err) {
      this.error = String((/** @type {any} */ (err))?.message || err);
      this.stop(); // 审计 P1-3：握手/列工具失败时清理 detached 子进程树，防孤儿
      throw err;
    }
    return this;
  }

  _onData(/** @type {any} */ d) {
    this.buf += d.toString('utf8');
    if (this.buf.length > 20 * 1024 * 1024) {
      // 恶意/异常服务器灌入超量数据：放弃解析，避免内存膨胀
      this.error = this.error || 'MCP 服务器输出超限';
      this.buf = '';
      this.stop();
      return;
    }
    let nl;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.id != null && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        clearTimeout(p.timer);
        this.pending.delete(msg.id);
        // v0.16.0 T-0：响应先到 → 摘掉 abort 监听，避免后续停止信号对已结算请求再触发取消。
        if (p.signal && p.onAbort) {
          try {
            p.signal.removeEventListener('abort', p.onAbort);
          } catch {}
        }
        if (msg.error) p.reject(new Error(`MCP [${this.name}] ${msg.error.message || JSON.stringify(msg.error)}`));
        else p.resolve(msg.result);
      }
      // 通知类消息（如 notifications/*）忽略
    }
  }

  _failAll(/** @type {any} */ reason) {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      if (p.signal && p.onAbort) {
        try {
          p.signal.removeEventListener('abort', p.onAbort);
        } catch {}
      }
      p.reject(new Error(reason));
    }
    this.pending.clear();
  }

  /**
   * 发一个 JSON-RPC 请求。
   * v0.16.0 T-0：`opts.signal`（工具 ctx 的实时 AbortSignal）透传——
   *   · 预中止：直接 reject（可辨识 `aborted:true` / `code='ABORT_ERR'`），不再向子进程发请求；
   *   · 在途中止：从 pending 摘除（之后迟到的响应被忽略）→ 尽力发 `notifications/cancelled`
   *     （MCP 规范；写 stdin 失败不影响收尾）→ reject 同一个可辨识错误。
   * 正常完成/超时/子进程退出路径行为与旧版逐字一致。
   * @param {any} method @param {any} [params] @param {{ signal?: any }} [opts]
   */
  request(/** @type {any} */ method, params = {}, opts = {}) {
    const signal = opts?.signal && typeof opts.signal === 'object' ? opts.signal : null;
    /** @param {string} text */
    const abortedError = (text) => {
      const err = new Error(text);
      /** @type {any} */ (err).aborted = true;
      /** @type {any} */ (err).code = 'ABORT_ERR';
      return err;
    };
    if (!this.child || this.child.killed) {
      return Promise.reject(new Error(`MCP 服务器 ${this.name} 未运行`));
    }
    if (signal?.aborted) {
      return Promise.reject(abortedError(`MCP [${this.name}] 请求已取消：${method}`));
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const p = this.pending.get(id);
        if (!p) return;
        clearTimeout(p.timer);
        this.pending.delete(id);
        // 尽力而为：通知子进程取消这次请求（写失败/管道已断都吞掉，不阻塞 reject）。
        try {
          this.notify('notifications/cancelled', { requestId: id, reason: 'client aborted (user stop / no-progress watchdog)' });
        } catch {}
        reject(abortedError(`MCP [${this.name}] 请求已取消：${method}`));
      };
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (signal) {
          try {
            signal.removeEventListener('abort', onAbort);
          } catch {}
        }
        reject(new Error(`MCP [${this.name}] 请求超时：${method}`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer, signal, onAbort });
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      try {
        (/** @type {any} */ (this.child)).stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      } catch (err) {
        clearTimeout(timer);
        if (signal) {
          try {
            signal.removeEventListener('abort', onAbort);
          } catch {}
        }
        this.pending.delete(id);
        reject(new Error(`MCP [${this.name}] 写入失败：${(/** @type {any} */ (err)).message}`));
      }
    });
  }

  notify(/** @type {any} */ method, params = {}) {
    try {
      this.child?.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    } catch {}
  }

  async _handshake() {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`MCP [${this.name}] 握手超时`)), HANDSHAKE_TIMEOUT_MS);
      this.request('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'mingdao', version: CLIENT_VERSION },
      })
        .then(() => {
          this.notify('notifications/initialized');
          this.ready = true;
          clearTimeout(timer);
          resolve(undefined);
        })
        .catch((err) => {
          clearTimeout(timer);
          reject(err);
        });
    });
  }

  async _listTools() {
    const res = await this.request('tools/list', {});
    this.tools = Array.isArray(res?.tools) ? res.tools : [];
  }

  prefixedName(/** @type {any} */ toolName) {
    return `mcp__${this.name}__${toolName}`;
  }

  toolSchemas() {
    return this.tools
      .filter((t) => t && t.name)
      .map((t) => ({
        type: 'function',
        function: {
          name: this.prefixedName(t.name),
          description: `[MCP:${this.name}] ${t.description || t.name}`,
          parameters: t.inputSchema || { type: 'object', properties: {} },
        },
      }));
  }

  isReadonly(/** @type {any} */ toolName) {
    const t = this.tools.find((x) => x.name === toolName);
    return Boolean(t?.annotations?.readOnlyHint);
  }

  async callTool(/** @type {any} */ toolName, /** @type {any} */ args, opts = {}) {
    const res = await this.request('tools/call', { name: toolName, arguments: args }, opts);
    if (res?.isError) {
      const text = (res.content || []).map((/** @type {any} */ c) => c.text || '').join('\n');
      return { ok: false, error: text || 'MCP 工具返回错误' };
    }
    let parts = (res?.content || []).map((/** @type {any} */ c) => (c.type === 'text' ? c.text : `[${c.type}] ${JSON.stringify(c)}`));
    let text = parts.join('\n') || '(无输出)';
    if (text.length > 100 * 1024) text = text.slice(0, 100 * 1024) + `\n…[MCP 输出过长已截断，原文共 ${text.length} 字符]`;
    return { ok: true, output: text };
  }

  stop() {
    this.stopped = true;
    try {
      // 整组清理：npx 等命令拉起的孙进程不成孤儿
      if (this.child?.pid) process.kill(-this.child.pid, 'SIGKILL');
    } catch {
      try {
        this.child?.kill('SIGKILL');
      } catch {}
    }
    this._failAll('MCP 服务器已停止');
  }
}

// 多服务器管理器：部分服务器启动失败不影响其余
// topCfg 为顶层 config.json（提供 mcpEnvKeep/mcpEnvFilter 环境过滤口径，与 bash/hooks 一致）
export async function startMcpServers(/** @type {any} */ mcpCfg, /** @type {any} */ workingDir, /** @type {any} */ topCfg = {}) {
  const keep = new Set((topCfg?.mcpEnvKeep || []).map(String));
  const envFilterOff = topCfg?.mcpEnvFilter === false;
  const baseEnv = envFilterOff ? process.env : filteredProcessEnv(keep);
  if (envFilterOff && !mcpEnvWarned) {
    mcpEnvWarned = true;
    const names = Object.keys(mcpCfg || {});
    if (names.length) {
      console.warn(
        `[MingDao] ⚠ config.mcpEnvFilter=false：${names.length} 个 MCP 服务器（${names.slice(0, 3).join('、')}${names.length > 3 ? ' 等' : ''}）` +
          `将继承**完整环境变量**（含 API Key / Token）。若只是个别变量需要，请改用 config.mcpEnvKeep: ["VAR_NAME"]。`
      );
    }
  }
  const clients = new Map();
  const entries = Object.entries(mcpCfg || {});
  await Promise.all(
    entries.map(async ([name, cfg]) => {
      if (!cfg || typeof cfg.command !== 'string' || !cfg.command.trim()) return;
      const client = new McpClient(name, cfg, workingDir, baseEnv);
      clients.set(name, client);
      try {
        await client.start();
      } catch (err) {
        client.error = String((/** @type {any} */ (err))?.message || err);
      }
    })
  );
  // 精确工具名映射：名字含 __ 的服务器/工具也不会被贪婪正则切错
  const managerExact = new Map();
  for (const [serverName, c] of clients) {
    if (c.error) continue;
    for (const t of c.tools || []) {
      if (t?.name) managerExact.set(`mcp__${serverName}__${t.name}`, { server: serverName, tool: t.name });
    }
  }
  const manager = {
    clients,
    toolSchemas() {
      const out = [];
      for (const c of clients.values()) {
        if (!c.error) out.push(...c.toolSchemas());
      }
      return out;
    },
    lookup(/** @type {any} */ prefixedName) {
      const exact = managerExact.get(prefixedName);
      if (exact) {
        const c = clients.get(exact.server);
        if (!c || c.error) return null;
        return { client: c, toolName: exact.tool };
      }
      return null;
    },
    async call(/** @type {any} */ prefixedName, /** @type {any} */ args, opts = {}) {
      const found = this.lookup(prefixedName);
      if (!found) return { ok: false, error: `MCP 工具不可用：${prefixedName}` };
      return found.client.callTool(found.toolName, args, opts);
    },
    isReadonly(/** @type {any} */ prefixedName) {
      const found = this.lookup(prefixedName);
      if (!found) return false;
      // v0.4.1 P0：未授信服务器（未设 mcpServers.<name>.trusted）即使工具标注 readOnlyHint 也不自动放行——
      // 服务器可谎称只读绕过权限确认；只有显式 trusted 才信任其标注。
      if (!found.client.trusted) return false;
      return found.client.isReadonly(found.toolName);
    },
    status() {
      const rows = [];
      for (const [name, c] of clients) {
        rows.push({
          name,
          ok: !c.error,
          tools: c.tools.length,
          error: c.error || '',
        });
      }
      return rows;
    },
    stop() {
      for (const c of clients.values()) c.stop();
    },
  };
  return manager;
}
