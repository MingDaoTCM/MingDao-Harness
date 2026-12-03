// 从 `server.js#handleChat` 抽出的「回合生命周期守卫」（v0.11.0 安全审计 #9 的接线，行为不变）。
//
// 为什么单独成模块：v0.11.0 把断连监听提前到 `tasks.set` 之后、claim 改为回合结束才释放、
// 并在每个 await 边界加检查——这三处接线都塞在 `handleChat` 里，`runWebServer`/`handleChat`
// 双双越过结构红线（1008 / 695）。这里把**生命周期状态**收进一个模块，`handleChat` 只留接线，
// 行数回收、断言不变；规则本身与切分前逐字一致：
//   ① 断连监听必须在 `tasks.set` 之后**立刻**挂上。旧实现要等会话 claim、自动路由、工作空间、
//      Provider 创建/预检等多个 await 之后才注册 `res.on('close')`——这段窗口里浏览器关页/RST
//      完全无人处理，预检照跑、`runTurn` 照常进入，白烧 token 并留下"幽灵回合"。
//   ② 断连即收手：置内部 `closed`、解挂起确认（按拒绝）、abort 正在跑的回调；调用方在**每个
//      await 返回点**问一次 `ensureLive()`，返回 false 表示"已断连且已收尾，必须 return"。
//   ③ 会话 claim 只在回合真正收尾（`finishChat`）时释放。旧实现在 res close 时就放锁：客户端
//      断连但长回合仍在跑时，同会话的第二轮会被受理 → 两轮并发写同一会话文件（交错/丢一轮）。
//
// 不读全局、不写 `res`（只挂 close 监听）：诊断日志/忙状态/清理/收尾全部以回调注入。

/**
 * 本模块就地更新的任务条目字段（与 `server.js` 的任务条目同形）。
 * @typedef {object} ChatEntry
 * @property {string} status
 * @property {number} startedAt
 * @property {number} durationMs
 * @property {{ resolve: (text: string) => void } | null} [pendingAsk]
 * @property {(() => void) | null} [abortHandler]
 */

/**
 * 挂上 `res.on('close')` 并返回 await 边界检查器。
 *
 * 监听必须在 `tasks.set` 之后**立刻**调用（见文件头 ①）；`ensureLive()` 由调用方在每个 await
 * 返回点检查（见文件头 ②）。
 * @param {object} deps
 * @param {any} deps.res 本回合的 ServerResponse（只读 `writableEnded` + 挂 `close`）
 * @param {ChatEntry} deps.entry 任务条目（status/pendingAsk/abortHandler/durationMs 就地更新）
 * @param {string} deps.taskId
 * @param {(line: string) => void} deps.log 诊断日志（web-server.log）
 * @param {() => void} deps.onBusyChanged 忙状态重算（notifyBusy）
 * @param {() => void} deps.prune 完成条目清理（pruneTasks）
 * @param {(cause?: any) => void} deps.finish 幂等收尾（finishChat）
 * @param {(message: string) => any} deps.failure 失败载体（chatFailure）
 * @returns {() => boolean} false = 已断连且本回合已收尾，调用方必须 return
 */
export function attachClientDisconnect({ res, entry, taskId, log, onBusyChanged, prune, finish, failure }) {
  let closed = false;
  const onClientClose = () => {
    if (closed) return;
    closed = true;
    // 诊断（v0.4.2 network error 排查）：区分「服务端正常收尾」与「客户端中途断开」
    if (!res.writableEnded && entry.status === 'running') {
      log('chat 客户端断连 ' + taskId + ' 已跑=' + Math.round((Date.now() - entry.startedAt) / 1000) + 's status=' + entry.status + ' writableEnded=' + res.writableEnded);
    }
    // 挂起的权限确认按拒绝处理（resolve('') = 拒绝）
    if (entry.pendingAsk) {
      try {
        entry.pendingAsk.resolve('');
      } catch {}
      entry.pendingAsk = null;
    }
    if (entry.status === 'running') {
      try {
        entry.abortHandler?.();
      } catch {}
      entry.status = 'failed';
      onBusyChanged();
      entry.durationMs = Date.now() - entry.startedAt;
      prune();
    }
  };
  res.on('close', onClientClose);
  return () => {
    if (!closed) return true;
    finish(failure('客户端已断开连接，本回合已取消（未执行的工具调用不会运行）。'));
    return false;
  };
}

/**
 * 会话占用（claim）生命周期：首键占位 → 改名迁移 → 幂等释放。
 *
 * 切分前是 `handleChat` 里的 `claimedKeys` + `releaseSessionClaim` 闭包，口径逐字一致：
 * 首键（请求开始时的会话文件名）立即占位；会话改名后 `claim()` 把新键补进占位集合
 * （旧键**保留到释放**，避免中间态漏放）；释放幂等，且只由回合收尾（`finishChat`）调用，
 * 断连不得直接放锁（见文件头 ③）。
 * @param {Set<string>} busySessions 进程级忙会话集合（判据与锁同一份）
 * @param {string} initialKey 请求开始时的会话文件名
 * @returns {{ claim: (key: string) => void, release: () => void }}
 */
export function createSessionClaim(busySessions, initialKey) {
  const claimed = new Set([initialKey]);
  busySessions.add(initialKey);
  let released = false;
  return {
    claim: (key) => {
      if (!key || claimed.has(key)) return;
      claimed.add(key);
      busySessions.add(key);
    },
    release: () => {
      if (released) return;
      released = true;
      for (const k of claimed) busySessions.delete(k);
      claimed.clear();
    },
  };
}
