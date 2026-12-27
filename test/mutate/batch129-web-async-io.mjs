// 批一百二十九（v0.13.2 报告1 M-14）：Web 请求路径异步 IO / 事件批量落盘的变异验证。
//
// 目标：把每一处修复逐个改回缺陷，`test/web-async-io.js` 必须当场红，且失败输出里出现该条
// `expect` 关键词（防止「红是红了，但不是你改坏的那条」；基线先绿）。
//
// 覆盖（14 条）：
//   a 事件批写（5）：批量 fsync 退化为逐条 / appendMessages 双写退回逐条 appendEvent /
//                   seq 不再连续 / 整批校验失效 / 写后回读被跳过；
//   b 异步读（3）：loadSessionAsync 退回 readFileSync / 退回同步 readEvents / 退回同步修补；
//   c 锁争用（1）：appendEventsAsync 跳过 withFileLock（不等跨进程追加锁）；
//   d 分页（1）：/api/session 忽略 limit（分页失效）；
//   路由接线（4）：/api/chat、/api/session、/api/events 退回同步入口；修补闭合事件退回逐条。
//
// 用法：node test/mutate/batch129-web-async-io.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const SUT = () => M.suite('test/web-async-io.js');

const EV = 'src/session-events.js';
const SESS = 'src/session.js';
const SERVER = 'src/web/server.js';
const ROUTES = 'src/web/routes/domains/sessions.js';

// ─────────────────────────── a. 事件批写 ───────────────────────────

// ① 整批一次 append/fsync 退化为逐条 append/fsync（N 条事件 → N 次 fsync）。
M.mutate({
  name: '① appendEvents 逐条 append/fsync（批量退化为 N 次 fsync）',
  file: EV,
  from: '      appendFilePrivateSync(file, payloadText); // 一次 append + 一次 fsync（整批）',
  to: "      for (const line of lines) appendFilePrivateSync(file, line + '\\n'); // 变异：逐条 append/fsync",
  expect: ['N 条事件只 fsync 一次（整批一次 fsync）'],
  run: SUT,
});

// ② appendMessages 双写退回逐条 appendEvent（N 条消息 → N+1 次锁/fsync）。
M.mutate({
  name: '② appendMessages 双写退回逐条 appendEvent（N 次事件锁）',
  file: SESS,
  from: ['    let r;', '    {', '      r = appendEvents(eventFile, batch);'].join('\n'),
  to: [
    '    let r;',
    '    {',
    '      // 变异：逐条 appendEvent（N 次锁/N 次 fsync）',
    '      r = { ok: true, error: null };',
    '      for (const ev of batch) {',
    '        const one = appendEvent(eventFile, ev);',
    '        if (!one.ok) r = one;',
    '      }',
  ].join('\n'),
  expect: ['appendMessages N 条消息双写只取一次事件追加锁'],
  run: SUT,
});

// ③ 批内 seq 不再逐条 +1（整批共用 base+1 → 重号）。
M.mutate({
  name: '③ 批量 seq 不再连续（整批共用同一个 seq）',
  file: EV,
  from: '    const seq = base + 1 + i;',
  to: '    const seq = base + 1; // 变异：整批共用同一个 seq',
  expect: ['批量追加必须一次分配连续 seq（1..N，无洞无重号）'],
  run: SUT,
});

// ④ 整批校验失效：非法 type 不再拒绝整批（会写入半批坏事件）。
M.mutate({
  name: '④ 批量校验失效（非法 type 不再拒绝整批）',
  file: EV,
  from: '    if (!EVENT_TYPE_SET.has(type)) return { ok: false, error: `未知事件类型：${String(type)}（批次第 ${i + 1} 条）` };',
  to: '    if (false && !EVENT_TYPE_SET.has(type)) return { ok: false, error: `未知事件类型：${String(type)}（批次第 ${i + 1} 条）` }; // 变异：不校验 type',
  expect: ['批次中非法 type 必须整批拒绝（ok:false）'],
  run: SUT,
});

// ⑤ 写后回读校验被跳过（批量追加不再确认最后一段字节确实落盘）。
M.mutate({
  name: '⑤ 批量追加跳过写后回读校验（回读次数 0）',
  file: EV,
  from: [
    '      let ok = false;',
    '      try {',
    '        const verifyText = readFileTailBytes(file, payloadBytes); // 一次回读：只读刚写入的字节',
    '        ok = verifyText === payloadText;',
    '      } catch {}',
  ].join('\n'),
  to: '      const ok = true; // 变异：跳过写后回读校验',
  expect: ['N 条事件只回读一次（写后逐字节校验）'],
  run: SUT,
});

// ⑥ 悬空修补的闭合事件退回逐条 appendEvent（N 个 closer → N 次锁/fsync）。
M.mutate({
  name: '⑥ repairEventLog 闭合事件退回逐条 appendEvent（N 次锁）',
  file: EV,
  from: '    const r = appendEvents(file, closers.map((closer) => ({ type: closer.type, data: closer.data, at: closer.time })));',
  to: '    const r = { ok: true, error: null }; for (const closer of closers) { const one = appendEvent(file, { type: closer.type, data: closer.data, at: closer.time }); if (!one.ok) r.ok = false; } // 变异：逐条闭合',
  expect: ['N 个闭合事件修补只取一次追加锁（批量修补）'],
  run: SUT,
});

// ─────────────────────────── b. 异步 load / 异步修补 ───────────────────────────

// ⑦ loadSessionAsync 退回同步整文件读（fs.readFileSync 阻塞事件循环）。
M.mutate({
  name: '⑦ loadSessionAsync 退回 readFileSync（同步整文件读）',
  file: SESS,
  from: "  const raw = await fs.promises.readFile(file, 'utf8');",
  to: "  const raw = fs.readFileSync(file, 'utf8'); // 变异：退回同步整文件读",
  expect: ['loadSessionAsync 不得同步读会话文件（readFileSync 计数必须为 0）'],
  run: SUT,
});

// ⑧ loadSessionAsync 的事件侧车退回同步 readEvents（异步读被同步穿透）。
M.mutate({
  name: '⑧ loadSessionAsync 退回同步 readEvents（事件读阻塞）',
  file: SESS,
  from: '      parsed = await readEventsAsync(eventFile);',
  to: '      parsed = readEvents(eventFile); // 变异：退回同步事件读',
  expect: ['loadSessionAsync 不得同步读事件侧车（readEvents 必须走异步版）'],
  run: SUT,
});

// ⑨ loadSessionAsync 的悬空修补退回同步 repairSessionEvents（锁等待冻结）。
M.mutate({
  name: '⑨ loadSessionAsync 退回同步 repairSessionEvents（异步修补被穿透）',
  file: SESS,
  from: '  await repairSessionEventsAsync(file, cfg, parsed && parsed.ok ? parsed : null);',
  to: '  repairSessionEvents(file, cfg, parsed && parsed.ok ? parsed : null); // 变异：退回同步修补',
  expect: ['loadSessionAsync 必须 await repairSessionEventsAsync（异步修补）'],
  run: SUT,
});

// ─────────────────────────── c. 异步等锁（锁争用） ───────────────────────────

// ⑩ appendEventsAsync 跳过 withFileLock：不等跨进程追加锁（锁争用下数据竞争）。
M.mutate({
  name: '⑩ appendEventsAsync 跳过 withFileLock（不等跨进程追加锁）',
  file: EV,
  from: ['    return await withFileLock(', '      `${file}.lock`,', '      async () => {'].join('\n'),
  to: ['    return await (async (lockPath, fn) => fn())(', '      `${file}.lock`,', '      async () => {'].join('\n'),
  expect: ['appendEventsAsync 必须真的等过持锁者'],
  run: SUT,
});

// ─────────────────────────── d. 长会话分页 ───────────────────────────

// ⑪ /api/session 忽略 limit：分页失效（仍返回全部消息）。
M.mutate({
  name: '⑪ /api/session 忽略 limit（长会话分页失效）',
  file: ROUTES,
  from: '        messages: truncated ? allMessages.slice(-limit) : allMessages,',
  to: '        messages: allMessages, // 变异：忽略 limit（分页失效）',
  expect: ['limit=2 必须只返回最后 2 条消息'],
  run: SUT,
});

// ─────────────────────────── 请求路径接线 ───────────────────────────

// ⑫ /api/chat 退回同步 loadSession。
M.mutate({
  name: '⑫ /api/chat 退回同步 loadSession（请求路径同步全量读）',
  file: SERVER,
  from: "        const loaded = await loadSessionAsync(path.join(home, 'sessions', path.basename(body.file)), cfg);",
  to: "        const loaded = loadSession(path.join(home, 'sessions', path.basename(body.file)), cfg); // 变异：退回同步 loadSession",
  expect: ['Web /api/chat 必须 await loadSessionAsync（请求路径不得同步 loadSession）'],
  run: SUT,
});

// ⑬ /api/session 退回同步 loadSession。
M.mutate({
  name: '⑬ /api/session 退回同步 loadSession（读路径同步全量读）',
  file: ROUTES,
  from: "      const loaded = await loadSessionAsync(path.join(home, 'sessions', path.basename(file)), deps.cfg);",
  to: "      const loaded = loadSession(path.join(home, 'sessions', path.basename(file)), deps.cfg); // 变异：退回同步 loadSession",
  expect: ['Web /api/session 读路径必须 await loadSessionAsync'],
  run: SUT,
});

// ⑭ /api/events 退回同步 readAfter（尾窗/全量解析同步穿透）。
M.mutate({
  name: '⑭ /api/events 退回同步 readAfter（游标读取阻塞）',
  file: ROUTES,
  from: '    const read = await readAfterAsync(eventFileFor(full), after);',
  to: '    const read = readAfter(eventFileFor(full), after); // 变异：退回同步 readAfter',
  expect: ['Web /api/events 必须 await readAfterAsync'],
  run: SUT,
});

const okAll = M.report();
process.exit(okAll ? 0 : 1);
