// v0.13.0（MDH-M-004）CLI 应用模式长生成：有界缓冲 / 阶段提示 / 取消。
//
// 审计 MDH-M-004：commands/app.js 把 delta 全部拼进 `buffered`，请求结束后才一次性输出 →
// 长回答无反馈、无上限、内存增长；且无取消处理。安全动机要保留：拒答时必须整体撤回正文。
// 本套件钉死：
//   · 有界缓冲（默认 4 MiB；超限丢最早的 delta + truncatedByBuffer，最终提示「前部已省略」）；
//   · 阶段提示（连接中/生成中/安全复审中/完成|失败|拒答|已取消）只走 stderr、仅 TTY 且非 --json；
//   · 非 TTY / --json 的 stdout 保持纯净（--json 可解析、无阶段行、无 ANSI）；
//   · Ctrl+C / SIGINT → abort 请求、丢弃未复审正文、<1s 返回（exit 130）；
//   · 拒答（含已超限缓冲）不泄漏任何被撤正文；取消不泄漏未复审正文；SIGINT 监听器用完即摘。
// 零真实网络（注入 streamAppChat）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-cli-buffer-'));
process.env.MINGDAO_HOME = home;
process.on('exit', () => {
  try {
    fs.rmSync(home, { recursive: true, force: true });
  } catch {}
});

const appMod = await import(new URL('../src/commands/app.js', import.meta.url).href);
const {
  APP_STREAM_BUFFER_MAX_BYTES,
  createBoundedTextBuffer,
  tailByBytes,
  formatAppStage,
  handleApp,
} = appMod;

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ 长生成[${name}]`);
};
const eq = (/** @type {any} */ a, /** @type {any} */ b, /** @type {string} */ msg) => assert.deepEqual(a, b, msg);

const PC_OK = { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test', envHint: 'DEEPSEEK_API_KEY' };
const CFG = { provider: 'deepseek', model: 'deepseek-flash' };

/**
 * 跑一次 handleApp，收集 stdout / stderr / 退出码。
 * @param {any[]} argv
 * @param {any} [overrides]
 */
async function runApp(argv, overrides = {}) {
  const prev = process.exitCode;
  process.exitCode = 0;
  let stdout = '';
  let stderr = '';
  const out = {
    /** @param {string} text */
    write: (text) => {
      stdout += text;
    },
    /** @param {string} [text] */
    print: (text = '') => {
      stdout += `${text}\n`;
    },
  };
  const started = Date.now();
  const ret = await handleApp('app', argv, {
    cfg: CFG,
    resolveProviderConfig: () => PC_OK,
    checkCostGuard: () => null,
    deleteAppFile: async () => ({ ok: true }),
    out,
    stderr: (/** @type {string} */ text) => {
      stderr += text;
    },
    ...overrides,
  });
  const elapsedMs = Date.now() - started;
  const exitCode = Number(process.exitCode || 0);
  process.exitCode = prev;
  return { ret, exitCode, stdout, stderr, elapsedMs };
}

/** 构造一个按序发 delta 的假 streamAppChat（可自定义结尾）。 */
function fakeStream(/** @type {string[]} */ texts, /** @type {any} */ tail = {}) {
  return async (/** @type {any} */ opts) => {
    for (const t of texts) opts.onDelta?.({ type: 'text', text: t });
    opts.onDelta?.({ type: 'stop', reason: tail.stopReason || 'end_turn' });
    return {
      ok: true,
      text: texts.join(''),
      thinking: '',
      title: '',
      searches: [],
      citations: [],
      fetches: [],
      usage: { input_tokens: 10, output_tokens: 5 },
      stopReason: 'end_turn',
      ...tail,
    };
  };
}

// ===========================================================================
// ① 有界缓冲纯函数：上限 / 丢最早 / 截断标记 / 多字节安全 / 已知 0 与未知
// ===========================================================================
{
  assert.equal(APP_STREAM_BUFFER_MAX_BYTES, 4 * 1024 * 1024, '默认上限必须是显式的 4 MiB');
  const b = createBoundedTextBuffer(10);
  b.append('abcdef');
  eq([b.truncated, b.droppedBytes, b.text()], [false, 0, 'abcdef'], '未超限：不截断、原文完整');
  b.append('ghijkl');
  eq([b.truncated, b.droppedBytes, b.text()], [true, 6, 'ghijkl'], '超限：丢最早的 delta（abcdef），保留最新 ghijkl，标 truncated');
  b.append('mnop');
  eq([b.truncated, b.text(), b.droppedBytes], [true, 'ghijklmnop', 6], '继续追加：仍 ≤ 上限、尾部保留、累计丢弃字节');
  b.reset();
  eq([b.truncated, b.droppedBytes, b.text(), b.bytes], [false, 0, '', 0], 'reset 清空内容并复位截断标记（取消/拒答用）');

  // 单个 delta 本身超限 → 只保留末尾，不切断多字节字符 / 代理对。
  const c = createBoundedTextBuffer(5);
  c.append('你好abc');
  eq([c.truncated, c.droppedBytes], [true, 6], '单 delta 超限：截断标记 + 丢弃字节数（你好=6B 丢，留 abc=3B）');
  assert.equal(Buffer.byteLength(c.text(), 'utf8') <= 5, true, '保留内容必须 ≤ 上限字节');
  assert.equal(c.text().endsWith('abc'), true, '必须保留最新尾部');
  eq(tailByBytes('你好abc', 4), 'abc', 'tailByBytes：按字节取尾且不切断「好」');
  eq(tailByBytes('ab', 10), 'ab', 'tailByBytes：未超限原样返回');
  eq(tailByBytes('你好', 2), '', 'tailByBytes：上限小于一个字符字节 → 空串');
  assert.equal(tailByBytes('😀😀', 4), '😀', 'tailByBytes：不切断代理对（4 字节 emoji）');
  ok('① 有界缓冲：默认 4 MiB；超限丢最早 delta + truncated/droppedBytes；reset；tailByBytes 多字节安全');
}

// ===========================================================================
// ② 阶段文案 + TTY 阶段输出（连接中 → 生成中 → 安全复审中 → 完成）
// ===========================================================================
{
  assert.match(formatAppStage('connecting'), /连接中/);
  assert.match(formatAppStage('generating', { chars: 12, elapsedMs: 1500 }), /生成中.*已收 12 字符.*1\.5s.*安全复审完成后显示/);
  assert.match(formatAppStage('reviewing', { chars: 12, elapsedMs: 1500 }), /安全复审中.*已收 12 字符/);
  assert.match(formatAppStage('done', { chars: 12, elapsedMs: 1500 }), /完成/);
  assert.match(formatAppStage('failed', { chars: 0, elapsedMs: 0 }), /失败/);
  assert.match(formatAppStage('refused'), /拒答/);
  assert.match(formatAppStage('cancelled'), /已取消/);
  ok('② 阶段文案：连接中/生成中(字符数+耗时+安全复审完成后显示)/安全复审中/完成/失败/拒答/已取消');

  const r = await runApp(['长生成'], {
    isTTY: true,
    streamAppChat: fakeStream(['你好', '世界']),
  });
  eq(r.exitCode, 0, '正常完成 exit 0');
  assert.match(r.stderr, /连接中/, 'TTY：必须先打「连接中」');
  assert.match(r.stderr, /生成中（已收 2 字符/, 'TTY：「生成中」带已收字符数与耗时');
  assert.match(r.stderr, /安全复审中/, 'TTY：拿到 stop 后显示「安全复审中」');
  assert.match(r.stderr, /完成（已收 4 字符/, 'TTY：完成阶段带字符数/耗时');
  assert.equal(r.stdout.includes('连接中') || r.stdout.includes('生成中') || r.stdout.includes('安全复审中'), false, '阶段提示绝不进 stdout（不污染正文）');
  assert.equal(r.stdout.includes('你好世界'), true, '最终正文仍在 stdout');
  // 阶段顺序：connecting < generating < reviewing < done
  const idx = ['… 连接中', '生成中（已收', '安全复审中（', '✓ 完成（'].map((s) => r.stderr.indexOf(s));
  eq(idx.every((v, i) => v >= 0 && (i === 0 || v > idx[i - 1])), true, '阶段顺序必须是 连接中 → 生成中 → 安全复审中 → 完成');
  ok('③ TTY 阶段输出：连接中→生成中→安全复审中→完成（带字符/耗时），全部走 stderr，stdout 无阶段行');
}

// ===========================================================================
// ④ 非 TTY / --json：stdout 纯净、不发阶段
// ===========================================================================
{
  const r = await runApp(['长生成'], { isTTY: false, streamAppChat: fakeStream(['非 TTY 正文']) });
  eq(r.exitCode, 0);
  eq(r.stderr, '', '非 TTY：默认不发阶段行（脚本友好）');
  assert.equal(r.stdout.includes('非 TTY 正文'), true);
  eq(r.stdout.includes('安全复审中'), false, '非 TTY：stdout 无阶段行');

  const j = await runApp(['长生成', '--json'], { isTTY: true, streamAppChat: fakeStream(['JSON 正文']) });
  eq(j.exitCode, 0);
  eq(j.stderr, '', '--json（即使 TTY）：不发阶段行，保持机器可读');
  const payload = JSON.parse(j.stdout);
  eq(payload.text, 'JSON 正文', '--json stdout 必须仍是纯 JSON（可解析）');
  eq(Object.keys(payload).sort(), ['citations', 'fetches', 'searches', 'stopReason', 'text', 'thinking', 'title', 'usage'], '--json 成功形状仍是旧 8 字段（无截断时不加字段）');
  ok('④ 非 TTY 不发阶段；--json（TTY 下也）不发阶段、stdout 可解析且 8 字段形状不回归');
}

// ===========================================================================
// ⑤ 阶段节流：短时间多个 delta 只打一次「生成中」，不刷屏
// ===========================================================================
{
  const texts = Array.from({ length: 20 }, (_, i) => `块${i}`);
  const r = await runApp(['长生成'], { isTTY: true, streamAppChat: fakeStream(texts) });
  eq(r.exitCode, 0);
  const genLines = r.stderr.split('\n').filter((l) => l.includes('生成中'));
  eq(genLines.length, 1, '同一秒内 20 个 delta 只打 1 次「生成中」（节流 ≥1s）');
  ok('⑤ 阶段节流：20 个 delta 只打 1 行「生成中」，长流不刷屏');
}

// ===========================================================================
// ⑥ 超限截断（非 --json）：提示「前部已省略」+ 只输出尾部；不输出头部
// ===========================================================================
{
  const A = 'A'.repeat(40);
  const B = 'B'.repeat(40);
  const C = 'C'.repeat(40);
  const r = await runApp(['长生成'], {
    isTTY: false,
    bufferMaxBytes: 60,
    streamAppChat: fakeStream([A, B, C]),
  });
  eq(r.exitCode, 0);
  assert.match(r.stdout, /内容过长：前部已省略/, '超限必须提示「内容过长：前部已省略」');
  assert.match(r.stdout, /缓冲上限 60 字节/, '提示里带显式缓冲上限');
  assert.equal(r.stdout.includes(A), false, '最早的 A 块必须被丢弃（不输出）');
  assert.equal(r.stdout.includes(C), true, '最新尾部 C 必须保留');
  assert.equal(r.stdout.includes('A'.repeat(20)), false, '头部内容不得残留在输出里');
  ok('⑥ 超限（非 JSON）：stdout 提示「内容过长：前部已省略」+ 保留末尾、丢弃最早块');
}

// ===========================================================================
// ⑦ --json 不走 delta 缓冲：即使 bufferMaxBytes 很小也保持纯 JSON、无人读提示/阶段
// （JSON 的 text 来自 streamAppChat 聚合结果，不走 onDelta→buffer；截断只作用于人读流式路径。）
// ===========================================================================
{
  const r = await runApp(['长生成', '--json'], {
    isTTY: true,
    bufferMaxBytes: 20,
    streamAppChat: fakeStream(['X'.repeat(30), 'Y'.repeat(30), 'Z'.repeat(30)]),
  });
  eq(r.exitCode, 0, '--json 正常退出 0');
  eq(r.stderr, '', '--json 不往 stderr 写阶段（即使 TTY）');
  const payload = JSON.parse(r.stdout);
  eq(payload.text, 'X'.repeat(30) + 'Y'.repeat(30) + 'Z'.repeat(30), '--json 的完整 text 保留（不受 delta 缓冲上限影响）');
  eq(r.stdout.includes('内容过长'), false, '--json stdout 不得混入人读截断提示（纯 JSON 契约）');
  eq(payload.truncatedByBuffer, undefined, '--json 无 delta 截断标记（不走缓冲）');
  eq(Object.keys(payload).sort(), ['citations', 'fetches', 'searches', 'stopReason', 'text', 'thinking', 'title', 'usage'], '--json 成功形状仍是旧 8 字段');
  ok('⑦ --json 不走 delta 缓冲：bufferMaxBytes 再小也纯 JSON（可解析、无提示/阶段行、完整 text）');
}

// ===========================================================================
// ⑧ 拒答（含已超限缓冲）：不泄漏被撤正文（头部/尾部/提示都不打）；仍非零退出
// ===========================================================================
{
  const r = await runApp(['长生成'], {
    isTTY: true,
    bufferMaxBytes: 40,
    streamAppChat: async (/** @type {any} */ opts) => {
      for (const t of ['A'.repeat(30), 'B'.repeat(30), '不得显示的原正文']) opts.onDelta?.({ type: 'text', text: t });
      opts.onDelta?.({ type: 'stop', reason: 'refusal' });
      return {
        ok: false,
        outcome: 'refused',
        stopReason: 'refusal',
        error: '安全拒答：服务端撤回了本次回答',
        text: '不得显示的原正文',
        thinking: '',
        title: '',
        searches: [],
        citations: [],
        fetches: [],
        usage: { output_tokens: 2 },
      };
    },
  });
  assert.notEqual(r.exitCode, 0, '拒答必须非零退出');
  eq(r.stdout.includes('不得显示的原正文'), false, '拒答不得泄漏被撤正文');
  eq(r.stdout.includes('AAAA'), false, '拒答不得泄漏已缓冲的头部');
  eq(r.stdout.includes('BBBB'), false, '拒答不得泄漏已缓冲的尾部');
  eq(r.stdout.includes('前部已省略'), false, '拒答不输出截断提示（不暗示有内容）');
  assert.match(r.stdout, /拒答/, '必须给出固定拒答文案');
  assert.match(r.stderr, /已拒答/, 'TTY 阶段：拒答终态可见');
  eq(r.stderr.includes('不得显示的原正文'), false, '阶段行也不得泄漏正文');
  ok('⑧ 拒答（且已超限截断）：stdout/stderr 均不泄漏被撤正文或截断提示；固定拒答文案 + 非零退出');
}

// ===========================================================================
// ⑨ 取消（SIGINT）：abort 信号送达、<1s 返回、exit 130、丢弃未复审正文、监听器摘除
// ===========================================================================
{
  const baseListeners = process.listenerCount('SIGINT');
  /** @type {AbortSignal|null} */
  let seenSignal = null;
  const r = await runApp(['长生成'], {
    isTTY: true,
    streamAppChat: async (/** @type {any} */ opts) => {
      seenSignal = opts.signal;
      opts.onDelta?.({ type: 'text', text: '未通过复审的正文' });
      setTimeout(() => {
        process.emit('SIGINT');
      }, 20);
      return await new Promise((resolve) => {
        opts.signal.addEventListener('abort', () => {
          resolve({ ok: false, outcome: 'failed', error: 'Aborted', text: '未通过复审的正文', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: null, stopReason: '' });
        });
      });
    },
  });
  assert.ok(seenSignal, 'streamAppChat 必须收到 signal');
  eq(seenSignal.aborted, true, 'SIGINT 必须 abort 传入 streamAppChat 的信号');
  eq(r.exitCode, 130, '取消退出码必须是 130（非 0）');
  assert.equal(r.elapsedMs < 1000, true, `SIGINT 后必须在 1s 内返回（实际 ${r.elapsedMs}ms）`);
  eq(r.stdout.includes('未通过复审的正文'), false, '取消不得输出未通过安全复审的正文');
  assert.match(r.stdout, /已取消/, '必须给出取消说明');
  assert.match(r.stderr, /已取消/, 'TTY：取消阶段可见');
  eq(process.listenerCount('SIGINT'), baseListeners, 'SIGINT 监听器用完必须摘除（不能泄漏到后续命令）');
  ok('⑨ 取消（SIGINT）：abort 送达、<1s 返回、exit 130、未复审正文不输出、SIGINT 监听器摘除');
}

// ===========================================================================
// ⑩ 取消（传输层不响应 abort 的最坏情况）：宽限期后仍 <1s 返回（不能卡死）
// ===========================================================================
{
  const baseListeners = process.listenerCount('SIGINT');
  const r = await runApp(['长生成'], {
    isTTY: false,
    cancelGraceMs: 60,
    streamAppChat: async (/** @type {any} */ opts) => {
      opts.onDelta?.({ type: 'text', text: '永不落地的正文' });
      setTimeout(() => process.emit('SIGINT'), 10);
      return await new Promise(() => {}); // 故意忽略 signal / 永不 settle
    },
  });
  eq(r.exitCode, 130, '传输层不响应 abort 时仍按取消收尾（exit 130）');
  assert.equal(r.elapsedMs < 1000, true, `最坏情况也必须 <1s 返回（实际 ${r.elapsedMs}ms）`);
  eq(r.stdout.includes('永不落地的正文'), false, '取消不输出未复审正文（即使传输层卡住）');
  assert.match(r.stdout, /已取消/);
  eq(process.listenerCount('SIGINT'), baseListeners, 'SIGINT 监听器摘除');
  ok('⑩ 最坏情况：streamAppChat 忽略 abort 永不 settle → 宽限期后仍 <1s 返回、exit 130、不泄漏正文');
}

// ===========================================================================
// ⑪ 取消（--json）：纯 JSON outcome:'cancelled'，无正文
// ===========================================================================
{
  const r = await runApp(['长生成', '--json'], {
    isTTY: true,
    streamAppChat: async (/** @type {any} */ opts) => {
      opts.onDelta?.({ type: 'text', text: '不得输出的 JSON 正文' });
      setTimeout(() => process.emit('SIGINT'), 10);
      return await new Promise((resolve) => {
        opts.signal.addEventListener('abort', () => resolve({ ok: false, outcome: 'failed', error: 'Aborted', text: '不得输出的 JSON 正文', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: null, stopReason: '' }));
      });
    },
  });
  eq(r.exitCode, 130);
  const payload = JSON.parse(r.stdout);
  eq([payload.ok, payload.outcome], [false, 'cancelled'], '--json 取消：ok:false + outcome:cancelled');
  assert.equal(r.stdout.includes('不得输出的 JSON 正文'), false, '取消不得输出正文');
  eq('text' in payload, false, '取消 JSON 不带被撤正文的 text 字段');
  eq(r.stderr, '', '--json 取消不写阶段行');
  ok('⑪ 取消（--json）：纯 JSON {ok:false,outcome:"cancelled"}、不含正文、stderr 无阶段');
}

// ===========================================================================
// ⑫ 流内失败（非拒答）：阶段「失败」+ 保留已产出正文；截断仍提示
// ===========================================================================
{
  const r = await runApp(['长生成'], {
    isTTY: true,
    streamAppChat: async (/** @type {any} */ opts) => {
      opts.onDelta?.({ type: 'text', text: '半截正文' });
      return {
        ok: false,
        outcome: 'failed',
        error: '上游生成失败',
        text: '半截正文',
        thinking: '',
        title: '',
        searches: [],
        citations: [],
        fetches: [],
        usage: null,
        stopReason: '',
      };
    },
  });
  assert.notEqual(r.exitCode, 0, '流内失败必须非零退出');
  assert.match(r.stderr, /失败/, '阶段：失败');
  assert.match(r.stdout, /半截正文/, '非拒答的流内失败仍保留半截正文（既有语义）');
  assert.match(r.stdout, /上游生成失败/, '错误原因可见');
  ok('⑫ 流内失败：阶段「失败」可见、半截正文保留、错误原因 + 非零退出（不回归）');
}

// ===========================================================================
// ⑬ 流内失败 + 超限：截断提示与失败原因都在，头部不输出
// ===========================================================================
{
  const r = await runApp(['长生成'], {
    isTTY: false,
    bufferMaxBytes: 30,
    streamAppChat: async (/** @type {any} */ opts) => {
      for (const t of ['H'.repeat(20), 'T'.repeat(20), '末']) opts.onDelta?.({ type: 'text', text: t });
      return { ok: false, outcome: 'failed', error: '流内错误', text: 'H'.repeat(20) + 'T'.repeat(20) + '末', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: null, stopReason: '' };
    },
  });
  assert.notEqual(r.exitCode, 0);
  assert.match(r.stdout, /内容过长：前部已省略/, '失败路径也要提示前部已省略');
  eq(r.stdout.includes('H'.repeat(20)), false, '头部 H 块不得输出');
  assert.match(r.stdout, /流内错误/, '失败原因仍要可见');
  ok('⑬ 流内失败 + 超限：提示「前部已省略」+ 丢弃头部 + 保留尾部 + 失败原因');
}

// ===========================================================================
// ⑭ 外部 AbortSignal 取消 + 预取消（不挂起）：同一取消语义
// ===========================================================================
{
  const ac = new AbortController();
  const r = await runApp(['长生成'], {
    isTTY: false,
    signal: ac.signal,
    streamAppChat: async (/** @type {any} */ opts) => {
      opts.onDelta?.({ type: 'text', text: '外部取消正文' });
      setTimeout(() => ac.abort(), 10);
      return await new Promise((resolve) => {
        opts.signal.addEventListener('abort', () => resolve({ ok: false, outcome: 'failed', error: 'Aborted', text: '外部取消正文', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: null, stopReason: '' }));
      });
    },
  });
  eq(r.exitCode, 130, '外部 AbortSignal 取消 → exit 130');
  eq(r.stdout.includes('外部取消正文'), false, '外部取消不输出正文');
  assert.match(r.stdout, /已取消/);

  // 预取消：signal 已 aborted → 直接按取消收尾（不发起可用请求）
  const pre = new AbortController();
  pre.abort();
  let called = 0;
  const r2 = await runApp(['长生成'], {
    isTTY: false,
    signal: pre.signal,
    streamAppChat: async () => {
      called += 1;
      return { ok: true, text: '不应输出', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: null, stopReason: 'end_turn' };
    },
  });
  eq([r2.exitCode, r2.stdout.includes('不应输出')], [130, false], '已预取消的 signal → 取消且不输出正文');
  assert.equal(r2.elapsedMs < 1000, true, '预取消 <1s 返回');
  ok(`⑭ 外部 AbortSignal 取消 + 预取消：同一取消语义（exit 130、不输出正文、<1s；stream 调用 ${called} 次）`);
}

// 清理
try {
  fs.rmSync(home, { recursive: true, force: true });
} catch {}

console.log(`✅ test/cli-app-buffer.js：${passed} 项通过（MDH-M-004：有界缓冲/truncatedByBuffer/阶段提示/TTY 判定/SIGINT 取消/拒答不泄漏）`);
process.exit(0);
