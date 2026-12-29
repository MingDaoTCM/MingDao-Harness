// 批一百三十（v0.13.0 遗留低项 / 同步事务）：L-03 / MDH-L-007 / M-07 的变异守卫。
//
// 三条低/中项此前没有行为级回归与变异覆盖（本轮新增套件，未变异基线全绿）：
//   · L-03（报告1）：多步回合后续模型请求的 TTFT 被算成负值 → 每请求 requestFirstTokenAt、
//     请求级计时 + clamp≥0、turnProgress.ttftMs 仍保留回合首次值。
//     run → test/agent-ttft-request.js
//   · MDH-L-007（报告1）：messageCountCache 无界 → 有界 LRU 500 + 外部删除清键 +
//     GET /api/sessions 按当前文件集合 reconcile。
//     run → test/session-message-cache.js
//   · M-07（报告3）：改密 users→devices、push 会话→meta、delete 删文件→meta 两次写无事务 →
//     两阶段准备（tmp + 读回校验）+ 按序提交 + 逆序原字节补偿 + 公开降级状态。
//     run → test/sync-transaction.js
//
// 判据来自各套件断言原文（expect 关键词对不上就算逃逸）；每条 mutation 在 finally 里恢复原字节，
// 并由 mutator 先跑「未变异基线」——基线不绿则该条记为 baseline-red（本批不算抓到）。
//
// 用法：node test/mutate/batch130-residual-low.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const TTFT = () => M.suite('test/agent-ttft-request.js');
const CACHE = () => M.suite('test/session-message-cache.js');
const TXN = () => M.suite('test/sync-transaction.js');

// ─────────────────────────────────────────────────────────────────────────────
// src/agent.js —— L-03（6 条）
// ─────────────────────────────────────────────────────────────────────────────

// ① 请求级 TTFT 退回回合级 firstTokenAt：多步回合第 2 个请求又变负
M.mutate({
  name: '① L-03：onDelta 的 TTFT 退回回合级 firstTokenAt（第 2 个请求变负、lastTtftMs 不可用）',
  file: 'src/agent.js',
  from: '            const ttft = Math.max(0, requestFirstTokenAt - llmT0);',
  to: '            const ttft = firstTokenAt - llmT0; // 变异：回合首次时间戳 - 本次 llmT0',
  expect: ['第 2 个请求的 TTFT 应为本请求真实耗时'],
  run: TTFT,
});

// ② 不重置每请求首帧：第 2 个请求复用第 1 个请求的时间戳
M.mutate({
  name: '② L-03：每请求不重置 requestFirstTokenAt（第 2 个请求沿用上一请求首帧）',
  file: 'src/agent.js',
  from: [
    '      // L-03：每个模型请求各自重新计首帧（上一请求的时间戳绝不能带进这次请求的 TTFT）。',
    '      requestFirstTokenAt = null;',
  ].join('\n'),
  to: '      // 变异：不重置每请求首帧时间戳',
  expect: ['第 2 个请求的 TTFT 应为本请求真实耗时'],
  run: TTFT,
});

// ③ 账本 firstTokenMs 退回回合级：第 2 条 model.round 为负
M.mutate({
  name: '③ L-03：账本 model.round.firstTokenMs 退回回合级 firstTokenAt（第 2 条为负）',
  file: 'src/agent.js',
  from: '        firstTokenMs: requestFirstTokenAt == null ? null : Math.max(0, requestFirstTokenAt - llmT0),',
  to: '        firstTokenMs: firstTokenAt ? firstTokenAt - llmT0 : null, // 变异：回合级时间戳',
  expect: ['第 2 条 model.round.firstTokenMs 应等于第 2 个请求的 TTFT'],
  run: TTFT,
});

// ④ onDelta 的 clamp 被移除：时钟回拨时 lastTtftMs 为负
M.mutate({
  name: '④ L-03：onDelta 的 TTFT clamp 被移除（时钟回拨时 lastTtftMs 为负）',
  file: 'src/agent.js',
  from: '            const ttft = Math.max(0, requestFirstTokenAt - llmT0);',
  to: '            const ttft = requestFirstTokenAt - llmT0; // 变异：不 clamp，时钟回拨时为负',
  expect: ['时钟回拨时 lastTtftMs 必须 clamp 到 0'],
  run: TTFT,
});

// ⑤ 账本 firstTokenMs 的 clamp 被移除：回拨场景账本为负
M.mutate({
  name: '⑤ L-03：账本 firstTokenMs 的 clamp 被移除（时钟回拨时账本为负）',
  file: 'src/agent.js',
  from: '        firstTokenMs: requestFirstTokenAt == null ? null : Math.max(0, requestFirstTokenAt - llmT0),',
  to: '        firstTokenMs: requestFirstTokenAt == null ? null : requestFirstTokenAt - llmT0, // 变异：不 clamp',
  expect: ['账本 firstTokenMs 必须 clamp 到 0'],
  run: TTFT,
});

// ⑥ turnProgress.ttftMs 每次请求都覆盖：回合首次值语义回归
M.mutate({
  name: '⑥ L-03：turnProgress.ttftMs 被后续请求覆盖（回合首次值语义回归）',
  file: 'src/agent.js',
  from: '            if (turnProgress.ttftMs == null) turnProgress.ttftMs = ttft;',
  to: '            turnProgress.ttftMs = ttft; // 变异：每次请求都覆盖（首值语义丢失）',
  expect: ['turnProgress.ttftMs 必须仍是回合首次请求的 TTFT'],
  run: TTFT,
});

// ─────────────────────────────────────────────────────────────────────────────
// src/web/routes/domains/sessions.js —— MDH-L-007（6 条）
// ─────────────────────────────────────────────────────────────────────────────

// ⑦ 去掉容量上限：超上限不淘汰 → 缓存无界增长
M.mutate({
  name: '⑦ L-007：去掉超上限淘汰循环（messageCountCache 重新变成无界 Map）',
  file: 'src/web/routes/domains/sessions.js',
  from: [
    '  while (messageCountCache.size > MESSAGE_COUNT_CACHE_LIMIT) {',
    '    const oldest = messageCountCache.keys().next().value;',
    '    if (oldest === undefined) break;',
    '    messageCountCache.delete(oldest);',
    '  }',
  ].join('\n'),
  to: '  // 变异：不淘汰（无界）',
  expect: ['超上限后容量仍应为 LIMIT'],
  run: CACHE,
});

// ⑧ 命中不刷新 LRU：访问旧键后仍按插入顺序淘汰它
M.mutate({
  name: '⑧ L-007：命中不刷新 LRU 队尾（访问过的旧键仍会被淘汰）',
  file: 'src/web/routes/domains/sessions.js',
  from: [
    '    if (hit && hit.mtimeMs === mtimeMs && hit.size === size) {',
    '      rememberMessageCount(key, hit); // 命中即刷新 LRU 队尾',
    '      return hit.messageCount;',
    '    }',
  ].join('\n'),
  to: [
    '    if (hit && hit.mtimeMs === mtimeMs && hit.size === size) {',
    '      return hit.messageCount; // 变异：命中不刷新 LRU 队尾',
    '    }',
  ].join('\n'),
  expect: ['命中必须把键移到队尾'],
  run: CACHE,
});

// ⑨ 读失败不清键：外部删除后旧键残留（可被同 mtime+size 重建误命中）
M.mutate({
  name: '⑨ L-007：外部删除/读取失败时不清旧键（旧键残留）',
  file: 'src/web/routes/domains/sessions.js',
  from: [
    '    // 同时清掉旧键：外部删除后再以相同 mtime+size 重建时，绝不能用旧计数命中。',
    '    messageCountCache.delete(key);',
    '    return 0;',
  ].join('\n'),
  to: ['    // 变异：不清旧键', '    return 0;'].join('\n'),
  expect: ['外部删除后旧键必须被清掉'],
  run: CACHE,
});

// ⑩ GET /api/sessions 不再 reconcile：外部删除的键一直留在表里
M.mutate({
  name: '⑩ L-007：GET /api/sessions 不再按当前文件集合 reconcile（外部删除的键残留）',
  file: 'src/web/routes/domains/sessions.js',
  from: [
    '    // v0.13.0（MDH-L-007）：按当前 sessions 目录真实文件集合清理消息计数缓存——',
    '    // 外部删除/批量改名不留下的旧键（LRU 上限之外的又一道治理）。',
    '    // v0.14.0（M-05）：列表请求路径全程异步——readdir/stat/计数读/头部预览都用 fs.promises。',
    '    await reconcileMessageCountCacheAsync(home);',
  ].join('\n'),
  to: '    // 变异：不做 reconcile（旧键残留）',
  expect: ['GET /api/sessions 必须 reconcile 掉外部删除的缓存键'],
  run: CACHE,
});

// ⑪ reconcile 不按 home 过滤：homeA 的 reconcile 误删 homeB 的缓存键
M.mutate({
  name: '⑪ L-007：reconcile 不按 home 过滤（误删其他 home 的缓存键）',
  file: 'src/web/routes/domains/sessions.js',
  from: '    if (path.dirname(key) !== dir) continue;',
  to: '    // 变异：不按 home 过滤（跨 home 误删）',
  expect: ['只应清理 homeA 中已删除的 1 个键'],
  run: CACHE,
});

// ⑫ LRU 淘汰方向反了：超上限删最新键而不是最旧键
M.mutate({
  name: '⑫ L-007：LRU 淘汰方向相反（删最新键而不是最旧键）',
  file: 'src/web/routes/domains/sessions.js',
  from: '    const oldest = messageCountCache.keys().next().value;',
  to: '    const oldest = [...messageCountCache.keys()].pop(); // 变异：淘汰最新键',
  expect: ['真正最旧的键（第二旧）必须被淘汰'],
  run: CACHE,
});

// ─────────────────────────────────────────────────────────────────────────────
// src/sync-server.js —— M-07（9 条）
// ─────────────────────────────────────────────────────────────────────────────

// ⑬ 失败后跳过补偿：已提交的 users 不再按原字节回滚
M.mutate({
  name: '⑬ M-07：事务失败后跳过回滚循环（已提交的 users 不回滚，改密留下半完成）',
  file: 'src/sync-server.js',
  from: ['    for (let i = committed.length - 1; i >= 0; i -= 1) {', '      const s = committed[i];'].join('\n'),
  to: ['    for (let i = committed.length - 1; i >= 0; i -= 1) {', '      break; // 变异：跳过补偿，不回滚已提交文件', '      const s = committed[i];'].join('\n'),
  expect: ['users.json 必须恢复为原字节'],
  run: TXN,
});

// ⑭ doPush 退回无事务两次写：meta 第二写失败时会话文件已落盘
M.mutate({
  name: '⑭ M-07：doPush 退回无事务两次写（meta 失败时新会话文件不回滚）',
  file: 'src/sync-server.js',
  from: ['    commitStateTransaction([', '      { file, raw: content },', "      { file: metaFile(username), kind: 'meta', obj: meta },", '    ]);'].join('\n'),
  to: ['    atomicWriteFileSync(file, content, { mode: 0o600 }); // 变异：回到无事务两次写', '    writeMeta(username, meta);'].join('\n'),
  expect: ['push 第二写失败必须公开 SYNC_TX_FAILED'],
  run: TXN,
});

// ⑮ doDelete 退回无事务：先删文件再写 meta，meta 失败时文件已删
M.mutate({
  name: '⑮ M-07：doDelete 退回无事务（meta 写失败时已删的会话文件不恢复）',
  file: 'src/sync-server.js',
  from: ['    commitStateTransaction([', '      { file, unlink: true },', "      { file: metaFile(username), kind: 'meta', obj: meta },", '    ]);'].join('\n'),
  to: ['    fs.unlinkSync(file); // 变异：删文件与 meta 不再同事务', '    writeMeta(username, meta);'].join('\n'),
  expect: ['delete 第二写失败必须公开 SYNC_TX_FAILED'],
  run: TXN,
});

// ⑯ doChangePassword 退回无事务两次写：devices 写失败时 users 已改
M.mutate({
  name: '⑯ M-07：doChangePassword 退回无事务两次写（devices 失败时 users 不回滚）',
  file: 'src/sync-server.js',
  from: [
    '    commitStateTransaction([',
    "      { file: usersFile(), kind: 'users', obj: users },",
    "      { file: devicesFile(), kind: 'devices', obj: devices },",
    '    ]);',
  ].join('\n'),
  to: ['    writeUsers(users); // 变异：改密两次写无事务', '    writeDevices(devices);'].join('\n'),
  expect: ['应公开 SYNC_TX_FAILED'],
  run: TXN,
});

// ⑰ 删除读回校验（字节比对 + JSON 解析）：被截断的 tmp 会被当成成功提交
M.mutate({
  name: '⑰ M-07：删除 tmp 读回校验（字节比对 + JSON 解析）——被截断的写入也能提交',
  file: 'src/sync-server.js',
  from: [
    '      const back = fs.readFileSync(tmp);',
    '      if (!back.equals(data)) {',
    '        throw new Error(`临时文件读回校验失败（${path.basename(tmp)}：期望 ${data.length} 字节，读回 ${back.length} 字节）`);',
    '      }',
    "      if (typeof e.raw !== 'string') {",
    '        try {',
    "          JSON.parse(back.toString('utf8'));",
    '        } catch {',
    '          throw new Error(`临时文件读回不是合法 JSON（${path.basename(tmp)}）`);',
    '        }',
    '      }',
  ].join('\n'),
  to: '      // 变异：删除读回校验（字节比对 + JSON 解析）',
  expect: ['读回校验注入点应命中一次', '读回校验失败应 500'],
  run: TXN,
});

// ⑱ 失败后不清理 tmp：未消费的临时文件留在磁盘上
M.mutate({
  name: '⑱ M-07：事务失败后不清理未消费的 tmp 文件（.txn-* 残留）',
  file: 'src/sync-server.js',
  from: [
    '    for (const tmp of tmpPaths) {',
    '      try {',
    '        fs.unlinkSync(tmp);',
    '      } catch (/** @type {any} */ e3) {',
    '        // 临时文件清不掉只影响磁盘占用；留一行 warn，绝不静默（也便于排查权限问题）。',
    "        console.warn(new Date().toISOString(), 'txn-tmp-cleanup-failed', path.basename(tmp), String(e3?.message || e3));",
    '      }',
    '    }',
  ].join('\n'),
  to: '    // 变异：不清理未消费的 tmp 文件',
  expect: ['失败后不得留下 .txn-* 临时文件'],
  run: TXN,
});

// ⑲ 回滚失败仍上报健康：rollback:'ok' / degraded:false（把半完成状态藏起来）
M.mutate({
  name: '⑲ M-07：回滚失败仍上报 rollback:"ok" / degraded:false（隐藏半完成降级状态）',
  file: 'src/sync-server.js',
  from: "        { code: 'SYNC_TX_ROLLBACK_FAILED', failedFile: failedName, committed: committedNames, rollback: 'failed', degraded: true }",
  to: "        { code: 'SYNC_TX_ROLLBACK_FAILED', failedFile: failedName, committed: committedNames, rollback: 'ok', degraded: false } // 变异：回滚失败仍报健康",
  expect: ['rollback 必须标 failed'],
  run: TXN,
});

// ⑳ doPair 旧口令升级：users 在事务外先写 → devices 失败时 users 不回滚
M.mutate({
  name: '⑳ M-07：doPair 旧口令升级把 users 移出事务（devices 失败时 users 不回滚）',
  file: 'src/sync-server.js',
  from: "      txEntries.push({ file: usersFile(), kind: 'users', obj: usersNow });",
  to: '      writeUsers(usersNow); // 变异：users 先独立写，不与 devices 同事务',
  expect: ['pair 第二写失败：应公开被回滚的 users.json'],
  run: TXN,
});

// ㉑ 失败日志被删：回滚动作不再留痕（公开降级状态的日志面缺失）
M.mutate({
  name: '㉑ M-07：删除 txn-failed 日志（失败/回滚不再留痕）',
  file: 'src/sync-server.js',
  from: "    log('txn-failed', failedName, `已回滚 ${committed.length} 个已提交文件`, String(errAny?.message || err));",
  to: '    // 变异：失败不留日志',
  expect: ['服务端日志必须公开 txn-failed'],
  run: TXN,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
