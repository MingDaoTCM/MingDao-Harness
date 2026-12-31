// 长驻进程护栏（v0.16.0，审计 S-2 / X-2）：全局 `unhandledRejection` 不再让整个进程退出。
//
// 背景：Node ≥15 默认对未处理的 Promise 拒绝 `throw`（等价 uncaughtException）→ 进程整体退出。
// 长驻进程（Web 服务 / 桌面壳 / 调度守护）里任一遗漏的 `.catch()` 都会让用户看到「应用突然没了」，
// 且没有留下任何可诊断线索。本模块安装「记录 + 计数 + 限频告警 + 不退出」护栏：
//   · **只接管 `unhandledRejection`**；`uncaughtException` 维持 Node 默认（同步崩溃仍退出，
//     因为同步异常后内存/状态可能已损坏，静默续跑比退出更危险）；
//   · 每个进程只装一个监听器（多入口重复调用不会叠加、不会重复打印）；
//   · 首次 `maxBurst`（默认 3）条必打；之后同一窗口（默认 60s）内抑制，窗口过去后补一条
//     「已抑制 N 条」并继续告警，避免日志被同一缺陷刷爆；
//   · 只写 stderr（`console.error`），不写 stdout——CLI 的 JSON/管道输出不受污染；
//   · 可通过 `proc` / `log` 注入，便于单测（不会污染测试进程的全局监听器）。
//
// 安全边界：这里**不**尝试恢复业务状态、不吞掉错误内容、不改变调用方 `.catch()` 语义；
// 它只是把「进程直接死掉」换成「留痕 + 继续服务」。

/** 进程级注册表键（Symbol 避免与业务属性冲突；同一进程多入口共享）。 */
const GUARD_KEY = Symbol.for('mingdao.processGuards.v1');

/**
 * 把任意 rejection reason 格式化成一行可读文本（截断，避免把大对象/超长堆栈写入日志）。
 * @param {any} reason
 * @param {number} [maxLen]
 * @returns {string}
 */
export function formatRejectionReason(reason, maxLen = 1600) {
  let text;
  if (reason instanceof Error) {
    text = `${reason.name || 'Error'}: ${reason.message || ''}`;
    const stack = String(reason.stack || '');
    const firstFrame = stack.split('\n').find((l) => /^\s+at /.test(l));
    if (firstFrame) text += ` (${firstFrame.trim()})`;
  } else if (typeof reason === 'string') {
    text = reason;
  } else {
    try {
      text = JSON.stringify(reason);
    } catch {
      text = String(reason);
    }
  }
  const len = Number.isFinite(Number(maxLen)) && Number(maxLen) > 0 ? Number(maxLen) : 1600;
  return text.length > len ? `${text.slice(0, len)}…（已截断）` : text;
}

/**
 * 安装（或复用）长驻进程护栏。
 *
 * @param {{
 *   label?: string,
 *   log?: (line: string) => void,
 *   maxBurst?: number,
 *   windowMs?: number,
 *   proc?: any,
 * }} [opts]
 * @returns {{ installed: boolean, label: string, dispose: () => void }}
 */
export function installProcessGuards(opts = {}) {
  const label = String(opts.label || 'mingdao');
  const maxBurst = Number.isFinite(Number(opts.maxBurst)) && Number(opts.maxBurst) >= 1 ? Math.floor(Number(opts.maxBurst)) : 3;
  const windowMs = Number.isFinite(Number(opts.windowMs)) && Number(opts.windowMs) > 0 ? Number(opts.windowMs) : 60_000;
  const proc = opts.proc || process;
  const log = typeof opts.log === 'function'
    ? opts.log
    : (/** @type {string} */ line) => {
        try {
          console.error(line);
        } catch {}
      };
  if (!proc || typeof proc.on !== 'function' || typeof proc.removeListener !== 'function') {
    return { installed: false, label, dispose: () => {} };
  }
  // 同一进程：只装一个监听器；重复调用只登记 label/记录，不叠加监听器。
  let reg = proc[GUARD_KEY];
  if (!reg || typeof reg !== 'object') {
    reg = {
      // label → 安装次数：同一入口可能被重复安装（如同进程多次 runWebServer / 嵌入测试），
      // 必须按引用计数 dispose——一次 dispose 不能把仍在运行的其它入口的护栏拆掉。
      labels: /** @type {Map<string, number>} */ (new Map()),
      count: 0,
      suppressed: 0,
      lastLoggedAt: 0,
      loggedInWindow: 0,
      log,
      maxBurst,
      windowMs,
      listener: null,
    };
    proc[GUARD_KEY] = reg;
  }
  // 后来的入口以最新参数为准（先装的入口通常最先到达，窗口/阈值取更保守值）。
  reg.log = log;
  reg.maxBurst = Math.min(reg.maxBurst || maxBurst, maxBurst);
  reg.windowMs = Math.min(reg.windowMs || windowMs, windowMs);
  reg.labels.set(label, (reg.labels.get(label) || 0) + 1);

  if (!reg.listener) {
    reg.listener = (/** @type {any} */ reason) => {
      const now = Date.now();
      const r = /** @type {any} */ (proc[GUARD_KEY]);
      if (!r) return;
      r.count += 1;
      const who = [...r.labels.keys()].join(',') || 'mingdao';
      const withinWindow = r.loggedInWindow > 0 && now - r.lastLoggedAt < r.windowMs;
      if (withinWindow && r.loggedInWindow >= r.maxBurst) {
        r.suppressed += 1;
        return; // 限频：不退出、不刷屏
      }
      if (!withinWindow && r.loggedInWindow >= r.maxBurst && r.suppressed > 0) {
        const suppressed = r.suppressed;
        r.suppressed = 0;
        r.loggedInWindow = 0;
        try {
          r.log(`[MingDao] [unhandledRejection]（${who}）过去 ${Math.round(r.windowMs / 1000)}s 内另有 ${suppressed} 条未处理拒绝已抑制；继续告警`);
        } catch {}
      } else if (!withinWindow) {
        r.loggedInWindow = 0;
        r.suppressed = 0;
      }
      r.lastLoggedAt = now;
      r.loggedInWindow += 1;
      const line = `[MingDao] [unhandledRejection] #${r.count}（${who}，未退出）：${formatRejectionReason(reason)}`;
      try {
        r.log(line);
      } catch {}
    };
    try {
      // 注意：只监听 unhandledRejection。uncaughtException 保持 Node 默认（同步崩溃应退出）。
      proc.on('unhandledRejection', reg.listener);
    } catch {
      return { installed: false, label, dispose: () => {} };
    }
  }
  return {
    installed: true,
    label,
    dispose: () => {
      const r = /** @type {any} */ (proc[GUARD_KEY]);
      if (!r || !r.listener) return;
      const left = (r.labels.get(label) || 0) - 1;
      if (left > 0) r.labels.set(label, left);
      else r.labels.delete(label);
      // 仍有其他入口（或同一入口的另一次安装）在用 → 保留监听器，只剩最后一个才拆。
      if (r.labels.size > 0) return;
      try {
        proc.removeListener('unhandledRejection', r.listener);
      } catch {}
      r.listener = null;
      try {
        delete proc[GUARD_KEY];
      } catch {}
    },
  };
}

/**
 * 读取当前进程的护栏统计（测试/诊断用）。未安装时返回 `{ installed: false, count: 0, … }`。
 * @param {any} [proc]
 */
export function processGuardStats(proc = process) {
  const r = proc ? proc[GUARD_KEY] : null;
  if (!r || typeof r !== 'object') return { installed: false, labels: [], count: 0, suppressed: 0, lastLoggedAt: 0 };
  return {
    installed: Boolean(r.listener),
    labels: /** @type {string[]} */ ([...r.labels.keys()]),
    count: r.count,
    suppressed: r.suppressed,
    lastLoggedAt: r.lastLoggedAt,
  };
}
