// 上下文自动压缩（P3-1，复审建议第一优先）：
// 长会话超出预算、静默裁剪即将丢弃早期段落时，先用 executor 模型把被裁段落压成摘要，
// 以单条 user 消息注入（替代「失忆」）；被裁段落不足最小阈值时仍走普通裁剪（省一次模型调用）。
// 摘要失败绝不阻塞会话：任何异常回退普通裁剪。
//
// 触发条件：总 token 数 > 预算，且被裁段落（不含 system）≥ MIN_DROP_MESSAGES 条、≥ MIN_DROP_TOKENS tokens。
// 注入格式：system → 摘要(user) → 保留段（保留段头部经 cleanToolPairing 清洗孤儿 tool 消息）。

import { messageTokens, cleanToolPairing, clampText } from './context.js';
import crypto from 'node:crypto';

const MIN_DROP_MESSAGES = 3; // 至少裁掉 3 条才值得压缩
const MIN_DROP_TOKENS = 2000; // 被裁段落 token 数低于此值不值得一次模型调用
// B1/B2（评估建议）：达到预算 80% 即提前压缩、压到 60%——滞回缓冲带避免在预算线附近
// 反复触发裁剪/压缩，让摘要成为稳定前缀、后续轮次全程缓存命中；压缩触发频率也大幅下降。
const DEFAULT_TRIGGER_RATIO = 0.8;
/** v0.6.3（BUG-036）：triggerRatio 越界只告警一次，避免每回合刷屏 */
let triggerWarned = false;
const TARGET_RATIO = 0.6;
const SUMMARY_MAX_CHARS = 1600; // 摘要上限（约几百 token，远小于被裁段落）
const INPUT_MAX_CHARS = 30000; // 摘要输入上限（防超长工具输出撑爆摘要请求）
const TOOL_OUTPUT_CAP = 300; // 摘要输入中每条工具结果截断长度

// ---------- v0.16.0（审计 X-5）：摘要封装的**结构化定位**，不再用 substring 找旧摘要 ----------
// 事故：旧实现用 `content.includes('<conversation_summary>')` 定位既有摘要。用户消息只要恰好
// 包含这个字面量（解释格式、贴日志、讨论压缩），就会被误认成摘要：`1..sumIdx` 段既不进摘要
// 也不保留 → 静默丢上下文。
// 新格式在 `<conversation_summary>` 前加一行带随机后缀的标记 `<!-- mdh-summary:v1:<token> -->`；
// 定位**只认**「固定摘要头 + 随机标记 + 完整闭合」且首尾锚定的整条 user 消息。
// 旧格式（无标记，v0.6.x–v0.15.x 写出的会话文件）仍按「固定摘要头 + 完整闭合」识别，
// 保证既有会话的增量压缩不回归。
export const SUMMARY_MARKER_PREFIX = 'mdh-summary:v1:';
const SUMMARY_HEADER = '（以下是本会话早期内容的自动压缩摘要，细节已省略；如摘要与你的最新要求冲突，以最新指令为准）';
const SUMMARY_OPEN = '<conversation_summary>\n';
const SUMMARY_CLOSE = '\n</conversation_summary>';

/** 生成一条本次压缩独有的随机标记（不可预测 → 用户文本无法冒充既有摘要）。 */
export function makeSummaryMarker() {
  return `${SUMMARY_MARKER_PREFIX}${crypto.randomBytes(9).toString('base64url')}`;
}

/**
 * 解析一条消息内容是否为「本模块写出的摘要封装」；是则返回 `{ summary, marker, legacy }`，否则 null。
 * 首尾严格锚定：必须从固定摘要头开始、以完整闭合标签结束。
 * `marker` 是去掉 `mdh-summary:v1:` 前缀后的随机 token（旧格式为 null）。
 * @param {any} content
 * @returns {{ summary: string, marker: string|null, legacy: boolean } | null}
 */
export function parseSummaryMessage(content) {
  if (typeof content !== 'string') return null;
  if (!content.startsWith(SUMMARY_HEADER + '\n')) return null;
  let rest = content.slice(SUMMARY_HEADER.length + 1);
  /** @type {string|null} */
  let marker = null;
  if (rest.startsWith('<!-- ')) {
    const nl = rest.indexOf(' -->\n');
    if (nl < 0) return null;
    const raw = rest.slice('<!-- '.length, nl);
    if (!raw.startsWith(SUMMARY_MARKER_PREFIX)) return null;
    marker = raw.slice(SUMMARY_MARKER_PREFIX.length);
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(marker)) return null;
    rest = rest.slice(nl + ' -->\n'.length);
  }
  if (!rest.startsWith(SUMMARY_OPEN) || !rest.endsWith(SUMMARY_CLOSE)) return null;
  const summary = rest.slice(SUMMARY_OPEN.length, rest.length - SUMMARY_CLOSE.length);
  return { summary, marker, legacy: marker === null };
}

/** 组装摘要消息：固定头 + 随机标记 + 围栏。摘要正文里的闭合标签被中和，保证下次仍能被结构化识别。 */
function buildSummaryMessage(/** @type {string} */ summary) {
  const safe = String(summary ?? '').replace(/<\s*\/?\s*conversation_summary\b/gi, (m) => '&lt;' + m.slice(1));
  return `${SUMMARY_HEADER}\n<!-- ${makeSummaryMarker()} -->\n${SUMMARY_OPEN}${safe}${SUMMARY_CLOSE}`;
}

const SUMMARY_SYSTEM =
  '你是 MingDao Harness 的会话压缩器。把对话记录压成紧凑中文摘要（≤500 字，要点列表）：' +
  '保留用户目标与关键要求、已完成的步骤与结论、修改/创建的文件、未完成事项、重要约定与决策；' +
  '省略已完成的中间过程与细节。只输出 JSON：{"summary": "摘要内容"}。';

export async function summarizeConversation(/** @type {any} */ provider, /** @type {any} */ model, /** @type {any} */ convoText, /** @type {any} */ signal) {
  const base = {
    model,
    messages: [
      { role: 'system', content: SUMMARY_SYSTEM },
      { role: 'user', content: convoText },
    ],
    tools: [],
    temperature: 0.2,
  };
  const withSignal = signal ? { signal } : {};
  // 结构化输出（审计 MiniMax §3.3-D）：压缩是 30K 输入 × pro 价的大开销，与标题/记忆/路由
  // 一致改 json_object + maxTokens 2048→1024（1600 字摘要足够）；网关不支持时回退纯文本。
  // v0.6.5（审计 BUG-037）：摘要请求接 signal —— 压缩是链路里**最慢的一次真实请求**
  // （总超时远程 600s / 本地 1800s），此前完全没有中断通道，Ctrl+C 只能干等它返回。
  let text = '';
  let usage = null;
  try {
    const res = await provider.chat({ ...base, ...withSignal, maxTokens: 1024, responseFormat: { type: 'json_object' } });
    const j = JSON.parse(String(res?.text || '').trim());
    text = String(j?.summary || '').trim();
    usage = res?.usage || null;
  } catch {}
  if (signal?.aborted) return { text: null, usage }; // 已中断：不再发起第二次（那次也必然被 abort）
  if (!text) {
    try {
      const res = await provider.chat({ ...base, ...withSignal, maxTokens: 1024 });
      text = String(res?.text || '').trim();
      usage = res?.usage || null;
    } catch {}
  }
  if (!text) return { text: null, usage };
  return { text: text.slice(0, SUMMARY_MAX_CHARS), usage };
}

export async function compactConversation(/** @type {any} */ { messages, budget, count, provider, executorModel, triggerRatio, force = false, signal }) {
  if (!messages.length) return null;
  // 各消息 token 与总量；低于触发线（默认预算 80%）无需压缩
  const sizes = [];
  let total = 0;
  for (const m of messages) {
    const t = messageTokens(m, count);
    sizes.push(t);
    total += t;
  }
  // P1 修复（v0.4.6）：触发线不得低于目标保留比。若 trigger < TARGET_RATIO，会出现
  // 「total 已越过触发线、却仍 ≤ budget×TARGET_RATIO」的区间——此时下面的保留循环不会 break，
  // boundary 保持 messages.length，于是除 system 外整段会话（含最新用户指令）被全部压成摘要，
  // 且 WebUI 的 onCompact 会把结果 rewriteSession 永久写回会话文件（真·失忆）。
  // config.compactTrigger 是文档化的 0–1 可调项，「想更早压缩」的自然用法正好命中。
  // v0.6.3（BUG-036）：**上限也要夹**。原实现只 `Math.max(..., TARGET_RATIO)`，于是
  // `config.compactTrigger` 配成 >1（或手滑多打一个 0）时，`total <= budget*trigger` 恒真 →
  // 自动压缩**永久失效**（force 分支之外永不触发）→ 长会话一路涨到窗口上限才由服务端报错。
  // 上限定在 1（= 用满预算才压）并**明确告警**，而不是静默失效。
  let triggerIn = Number(triggerRatio);
  if (Number.isFinite(triggerIn) && triggerIn > 1) {
    if (!triggerWarned) {
      triggerWarned = true;
      console.warn(`[MingDao] ⚠ compactTrigger=${triggerIn} 超出有效范围（0–1），已按 1 处理——否则自动压缩永不触发，长会话会一直涨到窗口上限。`);
    }
    triggerIn = 1;
  }
  const trigger = Number.isFinite(triggerIn) ? Math.max(triggerIn, TARGET_RATIO) : DEFAULT_TRIGGER_RATIO;
  // force（v0.3.2 边缘检测）：逼近窗口时即便启发式计数低估（total 未达触发线）也强制压缩——
  // 非 DeepSeek 模型启发式计数误差可达 ±2 倍，等它越过触发线时真实 prompt 可能已到窗口边缘。
  if (total <= budget * trigger && !force) return null;
  // 保留边界：保留段（boundary..end）≤ budget×TARGET_RATIO（system 恒保留）
  let keepTokens = sizes[0] ?? 0;
  let boundary = messages.length;
  for (let i = messages.length - 1; i >= 1; i--) {
    if (keepTokens + sizes[i] > budget * TARGET_RATIO) {
      boundary = i + 1;
      break;
    }
    keepTokens += sizes[i];
  }
  // 兜底（v0.4.6）：保留循环没 break = 除 system 外的消息在计数上都装得进保留区
  // （system 提示词通常占绝对多数，容易走到这里）。此时若沿用 boundary=messages.length，
  // 结果就是「system + 摘要」——除 system 外整段会话（含最新用户指令）全部消失，
  // WebUI 的 onCompact 还会把它 rewriteSession 永久写回会话文件。改为保留最后一段原文
  // （MIN_KEEP_TAIL 条，至少覆盖最近一轮问答），只压缩更早的部分。
  const MIN_KEEP_TAIL = 2;
  if (boundary >= messages.length) {
    boundary = messages.length - MIN_KEEP_TAIL;
  }
  if (boundary <= 1) return null; // 没有可压缩的前缀（会话太短）：放弃，交回普通裁剪
  const droppedCount = boundary - 1; // 不含 system
  if (!force && droppedCount < MIN_DROP_MESSAGES) return null;
  let droppedTokens = 0;
  for (let i = 1; i < boundary; i++) droppedTokens += sizes[i];
  if (!force && droppedTokens < MIN_DROP_TOKENS) return null;

  // 被裁段落 → 文本（工具结果截断；tool_calls 带名称标注）
  const convoText = messages
    .slice(1, boundary)
    .map((/** @type {any} */ m) => {
      if (m.role === 'tool') {
        return `工具结果(${m.tool_call_id ?? ''}): ${clampText(String(m.content ?? ''), TOOL_OUTPUT_CAP)}`;
      }
      const head = m.role === 'user' ? '用户' : m.role === 'assistant' ? 'MingDao' : String(m.role);
      const calls =
        Array.isArray(m.tool_calls) && m.tool_calls.length
          ? ` [调用: ${m.tool_calls.map((/** @type {any} */ tc) => `${tc.function?.name ?? ''}(${String(tc.function?.arguments ?? '').slice(0, 200)})`).join('; ')}]`
          : '';
      return `${head}: ${String(m.content ?? '')}${calls}`;
    })
    .join('\n')
    .slice(0, INPUT_MAX_CHARS);

  // —— 增量压缩（Kimi P2-D）：已压缩过的会话只压「旧摘要之后的新增段」，与旧摘要合并（摘要的摘要），
  // 不再反复把早期内容送进摘要输入——第 N 次压缩输入从 O(历史) 降为 O(增量)。 ——
  // v0.16.0（审计 X-5）：用 parseSummaryMessage 结构化定位（首尾锚定 + 随机标记），
  // 不再 `includes('<conversation_summary>')`——用户消息里恰好含该字面量时不得被当成旧摘要。
  let sumIdx = -1;
  /** @type {{ summary: string, marker: string|null, legacy: boolean } | null} */
  let oldParsed = null;
  for (let i = 1; i < messages.length; i++) {
    const m = messages[i];
    if (!m || m.role !== 'user') continue;
    const parsed = parseSummaryMessage(m.content);
    if (parsed) {
      sumIdx = i;
      oldParsed = parsed;
      break;
    }
  }
  let incremental = false;
  let summary = null;
  let usage = null;
  if (sumIdx > 0 && sumIdx + 1 < boundary) {
    incremental = true;
    const oldSummary = oldParsed ? oldParsed.summary : '';
    const newText = messages
      .slice(sumIdx + 1, boundary)
      .map((/** @type {any} */ msg) => {
        if (msg.role === 'tool') {
          return `工具结果(${msg.tool_call_id ?? ''}): ${clampText(String(msg.content ?? ''), TOOL_OUTPUT_CAP)}`;
        }
        const head = msg.role === 'user' ? '用户' : msg.role === 'assistant' ? 'MingDao' : String(msg.role);
        return `${head}: ${String(msg.content ?? '')}`;
      })
      .join('\n')
      .slice(0, INPUT_MAX_CHARS);
    try {
      const r = await summarizeConversation(
        provider,
        executorModel,
        `【既有摘要】\n${oldSummary.slice(0, SUMMARY_MAX_CHARS)}\n\n【新增对话记录】\n${newText}`,
        signal
      );
      summary = r.text;
      usage = r.usage;
    } catch {
      return null;
    }
    if (!summary) return null;
  } else {
    try {
      const r = await summarizeConversation(provider, executorModel, convoText, signal);
      summary = r.text;
      usage = r.usage;
    } catch {
      return null; // 摘要失败：退回普通裁剪
    }
    if (!summary) return null;
  }

  // 组装：system + 摘要(user) + 保留段（清洗保留段头部因裁剪而孤立的 tool 消息）
  const kept = cleanToolPairing(messages.slice(boundary));
  const next = [
    messages[0],
    {
      role: 'user',
      content: buildSummaryMessage(summary),
    },
    ...kept,
  ];
  return { messages: next, droppedCount: incremental ? boundary - (sumIdx + 1) : droppedCount, droppedTokens, summary, usage, incremental };
}
