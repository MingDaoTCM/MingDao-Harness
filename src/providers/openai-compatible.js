// OpenAI 兼容协议的 HTTP + SSE 流式客户端。
// DeepSeek、OpenAI、Qwen、GLM、Moonshot 以及绝大多数模型网关都走这一层。

/**
 * API 错误：Error 附带 HTTP 状态码与响应头（重试退避读 Retry-After 用）。
 * @typedef {Error & { status?: number, headers?: Headers }} ApiError
 */

import { redactSecrets } from '../redact.js';
import { isLocalBaseUrl } from '../model-caps.js';
import { guardedFetch } from './guarded-fetch.js';

// 部分网关/本地推理框架在拒绝请求（如 507 memory_refusal）时不回非 2xx，而是回
// 200 + {"error":{"code":507,"message":"memory_refusal"}}，或 SSE 首帧夹带 error 对象。
// 若不识别，会被当作「空输出」吞掉，误报成「模型本轮没有输出正文。」（MacBook 本地 mtplx 507 根因）。
function extractStreamError(/** @type {any} */ json) {
  const err = json?.error;
  if (!err) return null;
  const code = Number(err?.code || err?.status_code || err?.status || 0);
  const msg = String(err?.message || err?.type || '模型返回错误');
  /** @type {ApiError} */
  const e = new Error(`[流式响应错误${code ? ' ' + code : ''}] ${msg}`);
  if (code) e.status = code;
  if (isMemoryPressureError(e)) /** @type {any} */ (e).memoryPressure = true;
  return e;
}

// 本地引擎「内存/显存不足」的判据（纯函数，v0.6.18 §3.74）：
//   · HTTP 507（Insufficient Storage，llama.cpp / vLLM 的内存拒绝常用）；
//   · 真机原文 `insufficient memory … aborted before the allocator wall` /
//     `The engine shed its caches and stays up` / `memory_refusal`；
//   · 中文本地引擎常见措辞（内存不足 / 内存拒绝 / 显存不足）；
//   · 通用 OOM 措辞（CUDA out of memory / OOM）。
// **只认"内存类"**：400/401/429 与普通 5xx 一律不命中——否则会把重试/压缩用在无意义的场景上。
// 注意：这是**协议层**判据（有没有可能是内存问题）；「能不能压缩重试」还要叠加
// `isLocalBaseUrl` —— 云 API 的 507 不压缩重试（见 agent.js 的 describeUpstreamError）。
const MEMORY_PRESSURE_RE =
  /insufficient memory|memory_refusal|allocator wall|engine shed its caches and stays up|out of memory|\boom\b|cuda.*memory|gpu memory|显存(?:不足|不够)|内存(?:不足|拒绝|不够)/i;

/**
 * 这次错误是否属于「本地引擎内存/显存不足」（纯函数）。
 * @param {any} err
 * @returns {boolean}
 */
export function isMemoryPressureError(/** @type {any} */ err) {
  const status = Number(err?.status);
  if (status === 507) return true;
  const text = String(err?.message ?? err ?? '');
  if (!text) return false;
  if (MEMORY_PRESSURE_RE.test(text)) return true;
  return Boolean(err?.memoryPressure);
}

export async function chat(/** @type {any} */ { baseUrl, apiKey, model, messages, tools, temperature, maxTokens, signal, onDelta, onActivity, includeUsage = true, responseFormat, reasoningEffort, fetchImpl, lookup, allowPrivate, maxRedirects }) {
  const url = String(baseUrl).replace(/\/+$/, '') + '/chat/completions';
  // v0.13.0（M-04）：本地/显式内网模型豁免首跳（及同源重定向）的私网判定；默认按 baseUrl 判定。
  const allowPrivateHop = allowPrivate === true || (allowPrivate === undefined && isLocalBaseUrl(baseUrl));
  const payload = /** @type {Record<string, any>} */ ({ model, messages });
  if (temperature != null) payload.temperature = temperature;
  if (tools && tools.length) {
    payload.tools = tools;
    payload.tool_choice = 'auto';
  }
  if (maxTokens) payload.max_tokens = maxTokens;
  if (responseFormat) payload.response_format = responseFormat;
  if (reasoningEffort === 'off') payload.thinking = { type: 'disabled' }; // /think off：显式关闭思考（官方 thinking_mode）
  else if (reasoningEffort) payload.reasoning_effort = reasoningEffort; // 思考强度（官方 thinking_mode）
  payload.stream = true;
  // 流式响应默认不带 usage，显式请求以便展示 token/费用统计
  // （部分网关不支持该字段，可在 config.json 设 "includeUsage": false 关闭）
  if (includeUsage) payload.stream_options = { include_usage: true };

  let res;
  try {
    // v0.13.0（M-04）：运行时逐跳 SSRF 复检 + 跨源剥离凭据头（见 providers/guarded-fetch.js）。
    // 不再裸调 `fetch(url)`：undici 默认 redirect:'follow' 会跟着 302 到内网/元数据且不带复检。
    res = await guardedFetch(url, {
      method: 'POST',
      // 审计（桌面版「第二问挂起」修复）：Node 全局 fetch(undici) 默认连接保活，
      // 与部分网关/NAT 组合下复用已断开的 keep-alive 连接会静默挂起——首个请求正常、
      // 后续请求无响应，重启进程恢复。显式 Connection: close 每次新建连接，可靠性优先
      // （模型请求本身是长流式调用，建连开销占比可忽略）。
      // v0.6.0 C4：内网/本机端点（vLLM、Ollama、OneAPI…）通常不校验密钥。此前无论有没有
      // Key 都发 `Authorization: Bearer `（空凭证），部分网关会因此直接 401——反而把
      // 「不需要 Key」的部署挡在门外。故没有 Key 时**不发这个头**。
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        Connection: 'close',
      },
      body: JSON.stringify(payload),
      signal,
    }, { fetchImpl, lookup, allowPrivate: allowPrivateHop, maxHops: maxRedirects });
  } catch (err) {
    /** @type {ApiError} */
    const e = new Error(`网络请求失败：${(/** @type {any} */ (err))?.message || err}`);
    e.status = 0;
    throw e;
  }

  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    let detail = raw.slice(0, 400);
    try {
      const j = JSON.parse(raw);
      if (j?.error?.message) detail = j.error.message;
    } catch {}
    // 本地模型内存不足（507 memory_refusal）：给可操作降级提示而非裸状态码（v0.4.2 本地模型 507 修复）
    const hint = res.status === 507 ? '（本地模型内存不足：请压缩上下文、减少并发子任务，或重启模型服务释放内存）' : '';
    /** @type {ApiError} */
    const e = new Error(`[${model}] API 错误 ${res.status}: ${detail}${hint}`);
    e.status = res.status;
    e.headers = res.headers; // 重试退避读取 Retry-After 用
    if (isMemoryPressureError(e)) /** @type {any} */ (e).memoryPressure = true;
    throw e;
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream')) {
    // v0.6.3（M-17）：**不能只看 content-type**。反代/网关把 SSE 标成 application/json 是常见做法，
    // 此时 res.json() 必然失败 → 整段正文丢失（用户看到"空回复"，且没有任何提示）。
    // 读成文本后按内容嗅探：以 `data:` 开头的行就是 SSE 帧，走流式解析；否则按 JSON 解析。
    const raw = await res.text().catch(() => '');
    const looksSse = /^\s*data:/m.test(raw);
    if (looksSse) {
      return parseStream(new Response(raw).body, onDelta, onActivity);
    }
    let json = null;
    try {
      json = JSON.parse(raw);
    } catch {
      /* 落到下面的统一错误 */
    }
    if (!json) {
      // v0.13.0（M-04）：错误回显先脱敏再截断（网关可能把密钥/内网响应片段回显进这里）。
      throw new Error(
        `[${model}] 响应解析失败（content-type=${contentType || '（无）'}，且正文既不是 JSON 也不像 SSE 帧；前 120 字：${redactSecrets(raw.slice(0, 120))}）`
      );
    }
    return parseNonStream(json, onDelta);
  }
  return parseStream(res.body, onDelta, onActivity);
}

export function parseNonStream(/** @type {any} */ json, /** @type {any} */ onDelta) {
  const se = extractStreamError(json);
  if (se) throw se;
  const choice = json?.choices?.[0];
  const msg = choice?.message ?? {};
  if (msg.content) onDelta?.({ text: msg.content });
  if (msg.reasoning_content) onDelta?.({ reasoning: msg.reasoning_content });
  const toolCalls = msg.tool_calls?.length ? msg.tool_calls : null;
  return {
    text: msg.content ?? '',
    reasoning: msg.reasoning_content ?? '',
    toolCalls,
    usage: json?.usage ?? null,
    finish: choice?.finish_reason ?? null,
  };
}

// 解析 SSE 流：处理跨 chunk 断行、增量 content / reasoning_content / tool_calls。
// onActivity：每收到一个有效 SSE 数据帧即回调（含 usage-only 帧），供上层做「首 token 等待/流式空闲」超时仲裁——
// 长上下文 prefill 时服务端可能 200s+ 无正文，靠「有帧到达」而非「有正文」判定存活，避免误杀慢 prefill。
//
// v0.6.29（minimax M-8/M-9）：
//   · 多行 `data:` 是 SSE 规范的一部分（同一事件的多行以 `\n` 连接，空行才派发）。此前逐行解析，
//     多行 JSON 帧必然 `JSON.parse` 失败并被静默 `return`——正文/usage 直接消失，且没有任何日志。
//   · 坏帧**不得静默丢**：至少 warn 一次并在返回值里计数（`badFrames`）；「降级必须可见」是本项目纪律。
//   · 任何异常路径（read 抛错 / error 帧 / JSON 坏帧后上抛）都必须在 finally 里 cancel reader，
//     否则长驻 WebUI 会累积半开的 HTTP 连接（M-9）。
export async function parseStream(/** @type {any} */ body, /** @type {any} */ onDelta, /** @type {any} */ onActivity) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let content = '';
  let reasoning = '';
  const calls = new Map(); // key -> {id, name, args}（优先用 id，无 id 时按 index，再兜底自增）
  const indexKeys = new Map(); // index -> key（id 只在首片出现，后续分片按 index 找回同一条目）
  let autoKey = 0;
  let usage = null;
  let /** @type {any} */ finish = null;
  let doneFlag = false;
  let badFrames = 0;
  let badFrameWarned = false;

  // 事件缓冲：SSE 规范里 `data:` 可以出现多行，空行才把整个事件派发出去。
  /** @type {string[]} */
  const dataLines = [];

  /** 坏帧只 warn 一次（首个），其余只计数——避免每帧刷屏，同时保证「丢了什么」可见。 */
  const noteBadFrame = (/** @type {string} */ data, /** @type {any} */ err) => {
    badFrames += 1;
    if (badFrameWarned) return;
    badFrameWarned = true;
    // 坏帧内容可能本身含密钥/正文：先脱敏再截断，告警不能成为新的泄露面。
    let preview = String(data).replace(/\s+/g, ' ').slice(0, 120);
    try {
      preview = redactSecrets(preview);
    } catch {}
    console.warn(`[MingDao] SSE 坏帧已忽略（首个；后续只计数，累计 ${badFrames}）：${preview}（${String(err?.message || err)}）`);
  };

  /** 派发当前 data: 缓冲；返回 true 表示收到 [DONE]（调用方据此停止本块的逐行消费）。 */
  const dispatchEvent = () => {
    if (!dataLines.length) return false;
    const data = dataLines.join('\n'); // SSE 规范：事件内多行 data 以 \n 连接
    dataLines.length = 0;
    if (data === '[DONE]') {
      finish = /** @type {any} */ finish || 'stop';
      doneFlag = true;
      return true;
    }
    let json;
    try {
      json = JSON.parse(data);
    } catch (e) {
      noteBadFrame(data, e);
      return false;
    }
    // 200 流里夹带 error 帧（本地内存拒绝等）：立即上抛，不当作空输出吞掉
    const se = extractStreamError(json);
    if (se) throw se;
    // 注意：DeepSeek/OpenAI 流式最后一块常是 usage-only（choices 为空），必须先取 usage 再判 choices
    if (json.usage) usage = json.usage;
    const choice = json?.choices?.[0];
    if (!choice) return false;
    const d = choice.delta ?? {};
    if (d.content && !doneFlag) {
      content += d.content;
      onDelta?.({ text: d.content });
    }
    if (d.reasoning_content && !doneFlag) {
      reasoning += d.reasoning_content;
      onDelta?.({ reasoning: d.reasoning_content });
    }
    if (Array.isArray(d.tool_calls)) {
      for (const tc of d.tool_calls) {
        let key;
        if (tc.id) key = `id:${tc.id}`;
        else if (tc.index != null && indexKeys.has(tc.index)) key = indexKeys.get(tc.index);
        else key = `idx-${tc.index != null ? tc.index : autoKey++}`;
        if (tc.index != null) indexKeys.set(tc.index, key);
        let cur = calls.get(key);
        if (!cur) {
          cur = { id: tc.id ?? '', name: '', args: '' };
          calls.set(key, cur);
        }
        if (tc.id) cur.id = tc.id;
        // tool_calls 的 `name` 必须与 `arguments` **对称**地拼接（审计 BUG-038，实测复现）。
        // 此前是「保留最长的那个」，于是把**分片下发**的 name（`get_` + `weather`）当成两个
        // 完整候选，保留较长的 `weather` —— 名字错了就查不到 schema，工具调用必失败
        // （而同一个网关的分片 arguments 走 `+=`，所以只有 name 这一半是坏的）。
        // 规则同时覆盖三种下发形态：分片拼接 / 重复下发完整名（跳过）/ 后到的完整名更长（取它）。
        const nm = tc.function?.name;
        if (nm) {
          if (!cur.name) cur.name = nm;
          else if (nm === cur.name || cur.name.endsWith(nm)) {
            // 重复下发同一个名字（或它的尾部）：忽略
          } else if (nm.startsWith(cur.name)) cur.name = nm; // 后到的是完整名
          else cur.name += nm; // 分片：接上
        }
        if (tc.function?.arguments) cur.args += tc.function.arguments;
      }
    }
    if (choice.finish_reason) finish = choice.finish_reason;
    return false;
  };

  /** 追加一行 data: 值；兼容「不发空行、每行都是完整 JSON」的网关。 */
  const pushData = (/** @type {string} */ value) => {
    if (!value) return; // 空 data 行是心跳，不是坏帧
    if (dataLines.length) {
      const pending = dataLines.join('\n');
      let complete = false;
      try {
        JSON.parse(pending);
        complete = true;
      } catch {}
      // 上一行已经是完整事件 → 先派发，避免把两个事件拼成一个坏帧。
      // （[DONE] 由下面的立即派发分支处理，不依赖这里。）
      if (complete) dispatchEvent();
    }
    if (value === '[DONE]') {
      // [DONE] 不可能跨行：立即派发，保证其后紧跟的 usage 尾帧（部分网关不发空行）仍能解析。
      dataLines.push(value);
      dispatchEvent();
      return;
    }
    dataLines.push(value);
  };

  /** 消费一行原始文本；返回 true 表示 [DONE]（供内层循环提前收口）。 */
  const consumeLine = (/** @type {string} */ lineRaw) => {
    const line = lineRaw.trim();
    if (!line) return dispatchEvent(); // 空行 = 事件边界
    if (!line.startsWith('data:')) return false; // event/id/retry/注释：不影响 data 缓冲
    pushData(line.slice(5).trim());
    return false;
  };

  // P1-6（v0.4.5）：[DONE] 后不再无限等待网关关流——此前外层 for 继续 read 至流关闭，
  // 部分网关/代理在 [DONE] 后不主动断开会挂到 streamIdleMs(120s)。但部分网关在 [DONE] 之后
  // 才发 usage-only 终包（且末帧常不带换行），直接退出会丢 usage。因此进入「有界排空」：
  // 继续读残余帧，每次 read 用短超时兜底，超时或流关闭即停止——usage 尾帧仍被捕获，
  // 正常流在 [DONE] 后立即关流，Promise.race 随即以 done 返回，不增加延迟。
  const DRAIN_TIMEOUT_MS = 500;
  const readDrain = async () => {
    let t;
    const timer = new Promise((resolve) => {
      t = setTimeout(() => resolve({ done: false, value: null, timedOut: true }), DRAIN_TIMEOUT_MS);
    });
    try {
      return await Promise.race([reader.read(), timer]);
    } finally {
      clearTimeout(t);
    }
  };
  try {
    for (;;) {
      const { done, value } = await (doneFlag ? readDrain() : reader.read());
      if (done) break;
      if (value == null) {
        // 排空超时：不再等，取消 reader 释放连接（防火墙/网关持流不关的场景）
        try { await reader.cancel(); } catch {}
        break;
      }
      buf += decoder.decode(value, { stream: true });
      // v0.11.0 patch（审计 P2）：**收到字节即视为「上游已受理」**，不能只在完整行（含 `\n`）被
      // 消费后才回调。否则末帧不带换行就断流（网关在尾部 ECONNRESET）时，上层 sawFrame 仍为 false，
      // 会把「上游已产出并可能已计费的一帧」误判成「未收帧」→ 重发**非幂等 POST**（重复计费）。
      // 该回调只刷新上层「活着」判据（首 token/流式空闲），不代表整帧可解析。
      if (value.byteLength > 0) onActivity?.();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        // 有帧到达即视为「活着」：prefill 阶段服务端可能先发 usage-only/空帧，正文迟迟不来，
        // 靠帧到达刷新上层流式空闲计时器（首 token 等待则仍由「无任何帧」触发）
        if (line.trim()) onActivity?.();
        if (consumeLine(line)) break;
      }
    }
  } finally {
    // M-9：成功/失败/中断/坏帧一律释放连接。cancel 是幂等的，重复调用无害；
    // 但**绝不能**只在正常路径调用——那正是连接泄漏的来源。
    try { await reader.cancel(); } catch {}
  }
  // 收尾：残行（网关最后一帧不带换行）与多字节字符冲刷——decode 残余并入 buf 统一走行解析，
  // 不再直接拼进 content（此前尾字节绕过 doneFlag/行解析，流中途截断时正文混入杂质）
  buf += decoder.decode();
  if (buf.trim()) consumeLine(buf); // [DONE] 后残留 usage 尾帧仍吸收（正文/推理已被 doneFlag 拦截）
  dispatchEvent(); // 末尾事件缺少空行分隔时也必须派发（不能静默丢最后一帧）

  // D4（审计 v0.6.29 C-04）：无 id 的兜底 id 必须**同一次响应内唯一**。
  // 旧实现 `call_${name}` 按工具名派生，同一响应里两个同名并行调用（read a / read b）
  // 会得到同一个 id；下一轮请求体里两个 tool_call 共用一个 tool 响应 → 严格网关直接 400，
  // 且该会话会带着损坏历史永久 400。这里用「name + 排序后的序号 + 本次解析的随机/时间戳后缀」
  // 生成，并用 usedIds 兜底防撞（显式 id 与另一条兜底 id 恰好同名的情况）。
  const fallbackIdNonce = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const usedIds = new Set();
  const toolCalls = [...calls.entries()]
    .sort((a, b) => {
      const na = Number(String(a[0]).replace(/^idx-/, ''));
      const nb = Number(String(b[0]).replace(/^idx-/, ''));
      // 无 id 的 idx-N 按数字排序（审计 P2-5：idx-10 应在 idx-2 之后而非之前）
      if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
      return String(a[0]).localeCompare(String(b[0]));
    })
    .map(([, c], idx) => {
      let id = c.id;
      if (!id) {
        const base = `call_${c.name || 'x'}_${idx}_${fallbackIdNonce}`;
        id = base;
        let n = 1;
        while (usedIds.has(id)) id = `${base}_${n++}`;
      }
      usedIds.add(id);
      return {
        id,
        type: 'function',
        function: { name: c.name, arguments: c.args || '{}' },
      };
    })
    .filter((c) => c.function.name);

  // v0.6.3（M-16）：网关**提前关流**（既没 [DONE] 也没 finish_reason）此前被当成正常完成，
  // 半个回答被当完整交付、无任何告警——空完成与真完成在账本/界面上完全一样。
  // 判据：既没拿到 [DONE]（doneFlag），也没有 finish_reason，却已经有正文/工具调用。
  //
  // v0.11.0 patch（审计 P1）：**坏帧必须有消费者**。此前坏帧只 warn + 计数，`badFrames` 无人读，
  // 「前半段 + 一个吞掉后半段的坏帧 + finish_reason:stop」仍被判成功（PoC：text='前半段',
  // finish='stop', truncated=false, badFrames=1）——半截回答被当完整交付。坏帧意味着**有内容
  // 已确认丢失**，与提前关流同属「回答不完整」，必须置 truncated，让上层/账本/退出码看见。
  const truncated = badFrames > 0 || (!doneFlag && finish == null && (content.length > 0 || reasoning.length > 0 || calls.size > 0));
  return { text: content, reasoning, toolCalls: toolCalls.length ? toolCalls : null, usage, finish, truncated, badFrames };
}
