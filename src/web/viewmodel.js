// 前端纯视图模型（v0.7.0 §1.2）：从 app.js 搬出的可直测计算层。
//
// 设计约束（与 smoke §148/§149/§151/§158 的行为断言一致）：
//   · 不读 DOM、不读窗口尺寸、不读 localStorage、不读写任何模块级可变状态；
//   · 只依赖入参（以及 util.js 的纯格式化函数），同样的输入永远得到同样的输出；
//   · 输出字段名就是 app.js 渲染层消费的字段名——改名会当场打破 smoke 的形状断言。
//
// 本文件只做"纯计算"，DOM 接线仍在 app.js。test/viewmodel.js 用 node 直跑，
// 并把搬家前的原实现当作"参照实现"逐组对拍，证明这次搬家没有改变行为。

// 本模块刻意不 import util.js：util.js 依赖 document，属于浏览器层；tsconfig.full 的
// exclude 不阻断"被 import 的文件"进入类型检查。这里只复制一个纯格式化函数并逐值对拍。
/**
 * tokens 数量缩写（与 util.js 的 fmtTok 逐字节一致；test/viewmodel.js 对数）。
 *
 * @param {number} n
 * @returns {string}
 */
function fmtTok(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(0) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return String(n);
}

/**
 * 左栏三档断点：≥1180 展开(240) / 900–1180 自动折叠(48) / <900 抽屉。
 * 右栏收起点见 app.js 的 layoutClassesFor（<1100）。
 *
 * @param {number|string} width 视口宽度；非数字/缺省按 0 处理
 * @returns {'wide'|'mid'|'drawer'}
 */
export function sideNavBreakpoint(width) {
  const w = Number(width) || 0;
  if (w >= 1180) return 'wide';
  if (w >= 900) return 'mid';
  return 'drawer';
}

/**
 * 左栏布局：把断点与用户折叠偏好收敛成渲染层直接消费的对象。
 *
 * @param {number|string} width 视口宽度
 * @param {boolean} pref 用户是否手动折叠（只对 wide 档生效）
 * @returns {{mode: 'wide'|'mid'|'drawer', collapsed: boolean, width: number, drawer: boolean}}
 */
export function sideNavLayout(width, pref) {
  const mode = sideNavBreakpoint(width);
  const collapsed = mode === 'mid' || (mode === 'wide' && !!pref);
  return { mode, collapsed, width: mode === 'drawer' ? 0 : (collapsed ? 48 : 240), drawer: mode === 'drawer' };
}

/**
 * 错误卡三段式的纯计算：原文 / 处置建议 / 归属标签 / 首行摘要。
 * 换行统一为 \n；处置建议行（💡 / 提示：/ 处置建议：）从原文中剥离；
 * 原文为空时退回整段 trim 后的文本，head 始终取第一行。
 *
 * @param {unknown} text 上游错误原文
 * @returns {{head: string, hint: string, raw: string, tag: '上游'|'内核'|'错误'}}
 */
export function errCardParts(text) {
  const rawText = String(text || '').replace(/\r\n?/g, '\n');
  const lines = rawText.split('\n');
  let hintIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(?:💡|提示[:：]|处置建议[:：])/.test(lines[i])) { hintIdx = i; break; }
  }
  const hint = hintIdx >= 0 ? lines[hintIdx].trim() : '';
  const raw = (hintIdx >= 0 ? lines.slice(0, hintIdx) : lines).join('\n').trim() || rawText.trim();
  const head = (lines[0] || '').trim();
  const tag = /上游|upstream/i.test(rawText) ? '上游' : /超时|timeout/i.test(rawText) ? '内核' : '错误';
  return { head, hint, raw, tag };
}

/**
 * 运行阶段收敛成五档（等首帧 / 解码中 / 执行工具 / 已中止 / 空闲）。
 *
 * @param {unknown} rawPhase 服务端 phase 文案
 * @param {boolean} isGenerating 是否生成中
 * @param {boolean|undefined} aborted 是否已中止
 * @returns {'等首帧'|'解码中'|'执行工具'|'已中止'|'空闲'}
 */
export function normalizeRunPhase(rawPhase, isGenerating, aborted) {
  if (aborted) return '已中止';
  if (!isGenerating) return '空闲';
  const p = String(rawPhase || '');
  if (/已中止|已停止|aborted|stalled/.test(p)) return '已中止';
  if (/解码/.test(p)) return '解码中';
  if (/执行工具|等待权限确认|待发请求|子\s?Agent|工具/.test(p)) return '执行工具';
  return '等首帧';
}

/**
 * 首帧耗时文案：非法/缺省显示 —。
 *
 * @param {unknown} ms 毫秒
 * @returns {string}
 */
export function fmtRunTtft(ms) {
  return ms == null || !Number.isFinite(Number(ms)) ? '—' : (Number(ms) / 1000).toFixed(1) + 's';
}

/**
 * 吞吐文案：非法/缺省显示 —。
 *
 * @param {unknown} v tokens/s
 * @returns {string}
 */
export function fmtRunTps(v) {
  return v == null || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(1);
}

/**
 * 工具调用次数文案：0 也必须显式写出来。
 *
 * @param {unknown} n
 * @returns {string}
 */
export function fmtRunTools(n) {
  const k = Math.max(0, Math.round(Number(n) || 0));
  return k === 0 ? '0 次工具调用' : k + ' 次工具调用';
}

/**
 * 费用只取 ≈¥ 金额部分（缓存命中/价格表提示不进一行状态条）。
 *
 * @param {unknown} cost
 * @returns {string} 无金额时返回空串
 */
export function fmtRunCost(cost) {
  const s = String(cost || '');
  // v0.13.0 U3-4：上游缺 usage / 缺价时成本是「未知」——绝不能被当成 ¥0 或「—」。
  if (s.includes('部分费用未知')) return '部分费用未知';
  if (s.includes('未知')) return '未知';
  const m = s.match(/≈¥[0-9.]+/);
  return m ? m[0] : '';
}

/**
 * 上下文占用文案：无数据 —；生成中用 ≈ 标明估算；done 带回精确 budget 时不带 ≈。
 *
 * @param {{contextTotal?: unknown, contextUsed?: unknown, contextApprox?: boolean}} st
 * @returns {string}
 */
export function fmtRunCtx(st) {
  const total = Number(st.contextTotal) || 0;
  const used = Math.max(0, Math.round(Number(st.contextUsed) || 0));
  if (!total && !used) return '—';
  const approx = st.contextApprox !== false;
  return (approx ? '≈ ' : '') + fmtTok(used) + ' / ' + (total ? fmtTok(total) : '?') + ' tokens';
}

/**
 * 常驻运行状态条的六字段视图（状态条与右栏「本轮运行」同源）。
 *
 * @param {{rawPhase?: unknown, aborted?: boolean, ttftMs?: unknown, tokensPerSec?: unknown,
 *          toolCalls?: unknown, contextTotal?: unknown, contextUsed?: unknown,
 *          contextApprox?: boolean, cost?: unknown}} st
 * @param {boolean} [isGenerating]
 * @returns {{phase: string, ttft: string, tps: string, ctx: string, tools: string, cost: string}}
 */
export function runStripView(st, isGenerating) {
  return {
    phase: normalizeRunPhase(st.rawPhase, isGenerating !== false, st.aborted),
    ttft: fmtRunTtft(st.ttftMs),
    tps: fmtRunTps(st.tokensPerSec),
    ctx: fmtRunCtx(st),
    tools: fmtRunTools(st.toolCalls),
    cost: fmtRunCost(st.cost) || '—',
  };
}

/**
 * 运行条的状态标签（v2 M2 §4.4）：● 状态 · 阶段 · 已用时长 · 本轮费用 · 上下文 62% · [停止]
 *
 * 「状态」是**粗档**（运行中 / 等待确认 / 停止中 / 已中止 / 空闲），阶段是 runStripView().phase 的细档。
 * 单独成函数的原因：状态标签要能被行为测试钉死（纯计算，不读 DOM、不读时钟）。
 *
 * v0.13.2 U4-2：`recovery` 是断流恢复态（'' / reconnecting / recovered / gap）——
 * 重连中 → 「重连中…」；收尾后 → 「已恢复」/「可能缺少中间步骤」。旧调用不传时行为不变。
 *
 * @param {{rawPhase?: unknown, aborted?: boolean, recovery?: unknown}} [st] 同一份 runState（与状态条六字段同源）
 * @param {boolean} [isGenerating] 本轮是否在途
 * @param {boolean} [stopping] 停止请求已发出但流未收尾
 * @returns {string}
 */
export function runStatusLabel(st, isGenerating, stopping) {
  if (stopping) return '停止中…';
  const s = st || {};
  if (isGenerating) {
    if (String(s.recovery || '') === 'reconnecting') return '重连中…';
    return String(s.rawPhase || '') === '等待权限确认' ? '等待确认' : '运行中';
  }
  if (String(s.recovery || '') === 'recovered') return '已恢复';
  if (String(s.recovery || '') === 'gap') return '可能缺少中间步骤';
  return s.aborted ? '已中止' : '空闲';
}

/**
 * 已用时长的显示文案（v2 M2 §4.4）：<1s 用 0.1s 精度，<1min 用秒，其余 m分s 秒。
 *
 * @param {unknown} ms 毫秒；非有限值/负数返回 —（不编造 0s）
 * @returns {string}
 */
export function fmtRunElapsed(ms) {
  if (ms == null || ms === '') return '—';
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1000) return (n / 1000).toFixed(1) + 's';
  const total = Math.round(n / 1000);
  if (total < 60) return total + 's';
  return Math.floor(total / 60) + 'm' + String(total % 60).padStart(2, '0') + 's';
}

/**
 * 上下文占用百分比（运行条上的「上下文 62%」）：没有 total 时返回 null（显示 —）。
 *
 * @param {{contextUsed?: unknown, contextTotal?: unknown}} [st]
 * @returns {number|null} 0–100 的整数
 */
export function runCtxPercent(st) {
  const s = st || {};
  const total = Number(s.contextTotal) || 0;
  if (!total) return null;
  const used = Math.max(0, Number(s.contextUsed) || 0);
  return Math.max(0, Math.min(100, Math.round((used / total) * 100)));
}

/**
 * 缓存命中口径的**唯一**说明文案：底部状态栏该段的 tooltip 与省钱仪表盘那行小字共用它。
 *
 * 为什么要写这么长一句：命中率 = hit/(hit+miss)，分母是**总 prompt**——
 * 端点侧有一段固定的未缓存尾段（缓存单元粒度，实测约 130~170 token），
 * 新会话首个请求、压缩后首轮同样必然整体 miss。于是 1~2K 的小 prompt 上它占百分之十几，
 * 用户拿 85% 去比别人的 99.5% 会误判成"省钱是假的"。
 * 数字全部来自真机实测（`node scripts/measure-cache.mjs`，deepseek-flash，非流式）：
 *   687 token → 74.5% · 1513 token → 84.6% · 2728 token（MDH 真实 system+tools）→ 93.8%
 *   · 16129 token → 99.2%（未命中仅 134 token）。
 *
 * @type {string}
 */
export const CACHE_HIT_TITLE =
  '命中/总 prompt。新会话首个请求、压缩后首轮、以及端点固定未缓存尾段（约 130~170 token）都会拉低它；16K 上下文实测 99.2%。';

/**
 * 底部状态栏「缓存命中」段：百分比 + 绝对量（命中/prompt tokens）。
 *
 * 口径与 `summary.rate` **完全一致**（hit/(hit+miss)）——这里只做格式化，不重算、
 * 不引入拿不到的"前缀复用率"；rate 缺失（端点没回缓存字段）时只显示 —，
 * 绝不显示 0% 冒充"完全没命中"。
 *
 * @param {{rate?: unknown, hit?: unknown, prompt?: unknown}} [sum] `/api/cache-stats` 的 summary
 * @returns {{text: string, rate: string, pair: string}} text 供状态栏整段使用（如 `93.8%（120.0K/127.9K tok）`）
 */
export function cacheHitView(sum) {
  const s = sum || {};
  const rate = s.rate == null || s.rate === '' ? NaN : Number(s.rate);
  if (!Number.isFinite(rate)) return { text: '—', rate: '', pair: '' };
  const hit = Math.max(0, Math.round(Number(s.hit) || 0));
  const prompt = Math.max(0, Math.round(Number(s.prompt) || 0));
  const pct = (rate * 100).toFixed(1) + '%';
  const pair = prompt > 0 ? fmtTok(hit) + '/' + fmtTok(prompt) + ' tok' : '';
  return { text: pair ? pct + '（' + pair + '）' : pct, rate: pct, pair };
}

/**
 * 把一条 progress 事件并进运行状态（桩 SSE 与真实 SSE 走同一条路径）。
 * 只改传入的 st（调用方持有的状态对象），不读 DOM/全局。
 *
 * @param {Record<string, any>} st
 * @param {{phase?: unknown, ttftMs?: unknown, tokensPerSec?: unknown, toolCalls?: unknown, contentChars?: unknown}} ev
 * @param {unknown} baseUsed 上一轮已知 used tokens
 * @returns {Record<string, any>} 同一个 st
 */
export function applyRunProgress(st, ev, baseUsed) {
  st.rawPhase = String(ev.phase || '');
  st.phase = normalizeRunPhase(st.rawPhase, true, false);
  if (ev.ttftMs != null) st.ttftMs = Number(ev.ttftMs) || 0;
  st.tokensPerSec = ev.tokensPerSec != null ? Number(ev.tokensPerSec) : null;
  st.toolCalls = Number(ev.toolCalls) || 0;
  st.contentChars = Number(ev.contentChars) || 0;
  st.contextApprox = true;
  st.contextUsed = Math.max(0, Number(baseUsed) || 0) + Math.round(st.contentChars / 1.5);
  return st;
}

/**
 * 权限来源的人读标签。
 *
 * @param {unknown} source explicit / preset / config / cli / default
 * @returns {string}
 */
export function permissionSourceLabel(source) {
  return ({ explicit: '显式选择', preset: '预设', config: 'config 默认', cli: '命令行', default: '内置默认' })[String(source || '')] || '未知';
}

// —— 工具时间线：同一轮多个调用聚合成一张卡（默认前 3 步 + 失败步，整卡可折叠） ——
const TOOL_TL_DEFAULT_VISIBLE = 3;
const TOOL_OUTPUT_PREVIEW = 900;

/**
 * 工具参数的一行摘要（完整参数在展开区里用 JSON 显示）。
 *
 * @param {unknown} name 工具名
 * @param {Record<string, any>} [args]
 * @returns {string}
 */
export function toolArgsSummary(name, args) {
  const a = args || {};
  if (name === 'bash') return String(a.command || '');
  if (name === 'task') return String(a.question || a.prompt || a.description || '');
  return String(a.path || a.pattern || a.name || a.query || a.url || a.file || '');
}

/**
 * 工具结果的一行摘要（不是正文；正文在展开区）。
 *
 * @param {any} ev 工具事件
 * @returns {string}
 */
export function toolResultSummary(ev) {
  if (!ev || ev.result === undefined) return '执行中…';
  const r = ev.result || {};
  if (r.ok === false) return r.error ? String(r.error).split('\n')[0] : '失败';
  if (ev.name === 'bash') return r.timedOut ? '超时' : 'exit ' + (r.exitCode != null ? r.exitCode : 0);
  if (ev.name === 'skill') {
    const m = String(r.output || '').match(/^description:\s*(.+)$/m);
    return m ? m[1].slice(0, 100) : '已加载技能';
  }
  if (ev.name === 'write') return r.bytes != null ? r.bytes + ' 字节' : '已写入';
  if (ev.name === 'edit') return '已修改';
  if (ev.name === 'read') return r.lines != null ? r.lines + ' 行' : '读取完成';
  if (ev.name === 'todo') return '更新任务清单';
  const out = String(r.output || r.stdout || r.stderr || '');
  return out.split('\n')[0].slice(0, 120);
}

/**
 * 工具输出的完整文本（展开区用）。
 *
 * @param {any} ev 工具事件
 * @returns {string}
 */
export function toolOutputText(ev) {
  const r = (ev && ev.result) || {};
  if (ev && ev.name === 'skill') return String(r.output || '');
  if (r.diff) {
    const before = String(r.diff.before || '').split('\n');
    const after = String(r.diff.after || '').split('\n');
    const n = Math.max(before.length, after.length);
    const out = [];
    for (let i = 0; i < n; i++) {
      if (before[i] === after[i]) out.push(' ' + (before[i] || ''));
      else {
        if (before[i] !== undefined) out.push('- ' + before[i]);
        if (after[i] !== undefined) out.push('+ ' + after[i]);
      }
    }
    return out.join('\n');
  }
  if (ev && ev.name === 'bash') return [r.stdout, r.stderr].filter(Boolean).join('\n') || ('exit ' + (r.exitCode != null ? r.exitCode : 0));
  if (r.output != null) return String(r.output);
  if (r.error != null) return String(r.error);
  return ev && ev.result !== undefined ? JSON.stringify(r, null, 2) : '';
}

/**
 * 长输出折叠判据：给出完整文本、预览、行数与字节数（用户要知道被折了多少）。
 *
 * @param {unknown} text
 * @param {unknown} [limit]
 * @returns {{full: string, preview: string, lines: number, bytes: number, truncated: boolean}}
 */
export function toolOutputStats(text, limit) {
  const full = String(text == null ? '' : text);
  const max = Number(limit) || TOOL_OUTPUT_PREVIEW;
  const lines = full === '' ? 0 : full.split('\n').length;
  let bytes = full.length;
  try { bytes = new TextEncoder().encode(full).length; } catch { bytes = full.length; }
  const truncated = full.length > max || lines > 40;
  const preview = !truncated ? full : (full.length > max ? full.slice(0, max) : full.split('\n').slice(0, 40).join('\n'));
  return { full, preview, lines, bytes, truncated };
}

/**
 * 单步视图（失败高亮类名 / 状态图标 / 一行摘要 / 完整参数与输出）。
 *
 * @param {any} ev 工具事件
 * @param {boolean} [done] 覆盖完成判据
 * @returns {Record<string, any>}
 */
export function toolStepView(ev, done) {
  const isDone = done !== undefined ? Boolean(done) : ev.result !== undefined || ev.denied;
  const failed = Boolean(ev.denied) || (ev.result !== undefined && ev.result && ev.result.ok === false);
  const out = toolOutputStats(toolOutputText(ev));
  return {
    seq: ev.seq,
    name: String(ev.name || 'tool'),
    args: toolArgsSummary(ev.name, ev.args),
    argsJson: JSON.stringify(ev.args || {}, null, 2),
    durationMs: ev.durationMs != null ? Number(ev.durationMs) : null,
    dur: ev.durationMs != null ? fmtToolDur(ev.durationMs) : (isDone ? '—' : '执行中…'),
    done: isDone,
    failed,
    stIcon: !isDone ? '…' : failed ? '✖' : '✓',
    stCls: !isDone ? '' : failed ? 'bad' : 'ok',
    result: ev.denied ? String(ev.denied || '未授权') : toolResultSummary(ev),
    output: out,
    liClass: 'tl-step' + (failed ? ' fail' : ''),
  };
}

/**
 * 工具耗时文案：<1s 用 ms，其余保留一位小数秒。
 *
 * @param {unknown} ms
 * @returns {string}
 */
export function fmtToolDur(ms) {
  const n = Number(ms) || 0;
  return n < 1000 ? n + 'ms' : (n / 1000).toFixed(1) + 's';
}

/**
 * 时间线汇总：步数 / 失败数 / 总耗时 / 头行文案。
 *
 * @param {Array<{failed?: boolean, durationMs?: unknown}>} [items]
 * @returns {{count: number, failed: number, totalMs: number, countText: string, sumText: string}}
 */
export function toolTimelineSummary(items) {
  const list = items || [];
  const failed = list.filter((s) => s.failed).length;
  const totalMs = list.reduce((a, s) => a + (Number(s.durationMs) || 0), 0);
  const detail = list.length + ' 步' + (failed ? ' · ' + failed + ' 个失败' : '');
  return {
    count: list.length,
    failed,
    totalMs,
    countText: detail,
    sumText: totalMs ? fmtToolDur(totalMs) : '',
  };
}

/**
 * 默认可见步：前 3 步 + 所有失败步（失败步免展开可见）。
 *
 * @param {Array<{failed?: boolean}>} [items]
 * @param {boolean} [expanded]
 * @returns {number[]}
 */
export function toolTimelineVisibility(items, expanded) {
  const list = items || [];
  if (expanded) return list.map((_, i) => i);
  const keep = new Set();
  for (let i = 0; i < Math.min(TOOL_TL_DEFAULT_VISIBLE, list.length); i++) keep.add(i);
  list.forEach((s, i) => { if (s.failed) keep.add(i); });
  return [...keep].sort((a, b) => a - b);
}

/**
 * 轨迹耗时文案：<60s 用秒；<60m 用 m/s；否则 h/m。
 *
 * @param {unknown} ms
 * @returns {string}
 */
export function fmtTraceDur(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (total < 60) return total + 's';
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m < 60) return m + 'm' + (s ? s + 's' : '');
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return h + 'h' + (rm ? rm + 'm' : '');
}

/**
 * 子代理一行的视图：名称 · 轮次 · 工具次数 · 最后进展 · 状态（缺失字段如实显示 —，不编造）。
 *
 * @param {any} sub 子代理快照
 * @returns {Record<string, any>}
 */
export function subagentRowView(sub) {
  const s = sub || {};
  const toolCalls = s.toolCalls == null || !Number.isFinite(Number(s.toolCalls)) ? null : Math.max(0, Math.round(Number(s.toolCalls)));
  const modelRounds = s.modelRounds == null || !Number.isFinite(Number(s.modelRounds)) ? null : Math.max(0, Math.round(Number(s.modelRounds)));
  const ago = s.lastProgressAgoMs == null || !Number.isFinite(Number(s.lastProgressAgoMs)) ? null : Math.max(0, Math.round(Number(s.lastProgressAgoMs)));
  const running = Boolean(s.running);
  const failed = !running && (s.status === 'failed' || Boolean(s.result && s.result.ok === false));
  const status = running ? 'running' : failed ? 'failed' : 'done';
  const round = Math.max(0, Math.round(Number(s.round) || 0));
  return {
    key: 'sub:' + String(s.seq == null ? '?' : s.seq),
    seq: s.seq,
    round,
    roundText: round ? '第 ' + round + ' 轮' : '—',
    name: String(s.label || s.description || s.question || '子代理').slice(0, 80),
    question: String(s.question || ''),
    toolCalls,
    toolText: toolCalls == null ? '工具次数 —' : toolCalls + ' 次工具',
    modelRounds,
    roundsText: modelRounds == null ? '自身轮次 —' : modelRounds + ' 轮',
    progress: ago == null ? '最后进展 —' : '最后进展 ' + (ago < 1000 ? '<1s' : Math.round(ago / 1000) + 's') + ' 前',
    status,
    statusText: running ? '运行中' : failed ? '失败' : '完成',
    statusCls: running ? 'run' : failed ? 'bad' : 'ok',
    running,
    durationMs: s.durationMs == null ? null : Number(s.durationMs),
    result: s.result,
  };
}

/**
 * 一轮的完整视图（工具步 + 子代理 + 摘要文案）；对话流与右栏消费同一个对象。
 *
 * @param {{now?: unknown, round?: unknown, startedAt?: unknown, endedAt?: unknown,
 *          tools?: any[], subs?: any[]}} [round]
 * @returns {{round: number, tools: any[], subs: any[], toolCount: number, subCount: number,
 *           failed: number, durationMs: number, durationText: string, summary: string}}
 */
export function traceRoundView(round) {
  const r = round || {};
  const now = Number(r.now) || Date.now();
  const tools = (r.tools || []).map((t) => toolStepView(t, t.done));
  const subs = (r.subs || []).map(subagentRowView);
  const started = Number(r.startedAt) || 0;
  const ended = r.endedAt != null ? Number(r.endedAt) : now;
  const durationMs = started ? Math.max(0, ended - started) : 0;
  const durationText = started ? fmtTraceDur(durationMs) : '';
  const parts = ['本轮 ' + tools.length + ' 次工具调用'];
  if (subs.length) parts.push(subs.length + ' 个子代理');
  if (durationText) parts.push(durationText);
  return {
    round: Math.max(0, Math.round(Number(r.round) || 0)),
    tools,
    subs,
    toolCount: tools.length,
    subCount: subs.length,
    failed: tools.filter((t) => t.failed).length,
    durationMs,
    durationText,
    summary: parts.join(' · '),
  };
}

// ---------------------------------------------------------------------------
// 输入队列（v0.6.39）：生成中继续输入 → 排队，本轮结束后自动发出
//
// 为什么放在这里而不是直接写在 app.js：队列的**语义**（去重、上限、截断、何时排空）是纯逻辑，
// 必须能被单测钉住；DOM 渲染只是把它画出来。DSH 等 harness 的做法也是"输入先入队、在回合边界消费"。
// ---------------------------------------------------------------------------

/** 队列上限：防止用户连点把内存撑爆（也避免"一次发 50 条"把模型打爆）。 */
export const QUEUE_MAX = 20;
/** chip 上显示的最大字符数。 */
export const QUEUE_LABEL_MAX = 42;

/**
 * 把一条输入加入队列。
 * 空文本直接拒绝（不要让空 chip 出现在界面上）；满员拒绝并给出可读原因。
 * @param {Array<{id:string,text:string}>} queue
 * @param {string} text
 * @param {string} id
 * @returns {{ok:boolean, queue:Array<{id:string,text:string}>, reason?:string}}
 */
export function enqueueMessage(queue, text, id) {
  const list = Array.isArray(queue) ? queue : [];
  const t = String(text == null ? '' : text);
  if (!t.trim()) return { ok: false, queue: list, reason: 'empty' };
  if (list.length >= QUEUE_MAX) return { ok: false, queue: list, reason: 'full' };
  return { ok: true, queue: [...list, { id: String(id || ''), text: t }] };
}

/**
 * 从队列里移除指定 id。
 * @param {Array<{id:string,text:string}>} queue
 * @param {string} id
 * @returns {{queue:Array<{id:string,text:string}>, removed:({id:string,text:string}|null)}}
 */
export function dequeueMessage(queue, id) {
  const list = Array.isArray(queue) ? queue : [];
  const idx = list.findIndex((q) => String(q?.id) === String(id));
  if (idx < 0) return { queue: list, removed: null };
  return { queue: [...list.slice(0, idx), ...list.slice(idx + 1)], removed: list[idx] };
}

/**
 * chip 上的单行显示文本（换行压成空格，超长截断加省略号）。
 * @param {{text?:string}} item
 * @returns {string}
 */
export function queueLabel(item) {
  const t = String(item?.text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  return t.length > QUEUE_LABEL_MAX ? t.slice(0, QUEUE_LABEL_MAX - 1) + '…' : t;
}

/**
 * 本轮是否可以排空队列。
 * 关键：**用户主动中止（aborted）时不排空**——中止的语义是"停下"，此时接着发下一条会违背用户意图；
 * 而"任务完成""出错"都应当继续把用户已经写好的下一条发出去（用户已经表达了意图）。
 * @param {{queue?:Array<any>, generating?:boolean, aborted?:boolean}} st
 * @returns {boolean}
 */
export function shouldDrainQueue(st) {
  const q = Array.isArray(st?.queue) ? st.queue : [];
  return q.length > 0 && !st?.generating && !st?.aborted;
}

/**
 * 队列的渲染模型（含序号、截断文本）。
 * @param {Array<{id:string,text:string}>} queue
 * @returns {Array<{id:string,index:number,label:string,text:string}>}
 */
export function queueView(queue) {
  const list = Array.isArray(queue) ? queue : [];
  return list.map((q, i) => ({ id: String(q?.id || ''), index: i + 1, label: queueLabel(q), text: String(q?.text ?? '') }));
}

// ---------------------------------------------------------------------------
// 插话（v0.6.40）：生成中 Cmd/Ctrl+Enter → **插入当前轮**，不是排到下一轮
//
// 与 next-turn 队列（上面的 enqueueMessage 一族）是**两条车道**：
//   · next-turn：本轮全部结束后，才按每轮 1 条依次发出（drainQueue）；
//   · next-step：每个 step 边界**全量取走**（drainSteer），作为新的 user 消息插进当前请求；
//     模型本次没有工具调用、本来要收尾时，只要 next-step 非空就继续下一步（shouldContinueAfterModel）。
// 纯逻辑仍放在这里：上限、字节口径、全量取走、是否继续，都必须被单测钉住。
// ---------------------------------------------------------------------------

/** 插话队列上限（Octop 的 STEER_DEPTH_CAP 同值）：一次最多积 8 条，多则拒绝。 */
export const STEER_MAX = 8;
/** 单条插话文本上限：200KB（UTF-8 字节，不是字符数——中文一字 3 字节）。 */
export const STEER_TEXT_MAX = 200 * 1024;

/**
 * 文本的 UTF-8 字节数（浏览器与 Node 同一口径；TextEncoder 不可用时退回字符数）。
 * @param {unknown} text
 * @returns {number}
 */
export function steerBytes(text) {
  const t = String(text == null ? '' : text);
  try {
    return new TextEncoder().encode(t).length;
  } catch {
    return t.length;
  }
}

/**
 * 把一条输入加入**插话**队列（下一步注入本轮）。
 * 空文本 / 超长（>200KB）/ 满员（≥8 条）都拒绝并给出可读 reason；超长先于满员判定，
 * 这样"又能插但太长"始终得到 413 而不是 429。
 * @param {Array<{id:string,text:string,at?:number}>} steer
 * @param {string} text
 * @param {string} id
 * @param {number} [at] 入队时刻（由调用方注入，保持本函数纯净；缺省 0）
 * @returns {{ok:boolean, steer:Array<{id:string,text:string,at?:number}>, reason?:string}}
 */
export function enqueueSteer(steer, text, id, at) {
  const list = Array.isArray(steer) ? steer : [];
  const t = String(text == null ? '' : text);
  if (!t.trim()) return { ok: false, steer: list, reason: 'empty' };
  if (steerBytes(t) > STEER_TEXT_MAX) return { ok: false, steer: list, reason: 'too-long' };
  if (list.length >= STEER_MAX) return { ok: false, steer: list, reason: 'full' };
  return { ok: true, steer: [...list, { id: String(id || ''), text: t, at: Number(at) || 0 }] };
}

/**
 * **全量取走**插话队列（每个 step 边界消费一次，不是每条一步）。
 * 取走后原队列变空；对空队列再调用返回空 taken（幂等，不抛）。
 * @param {Array<{id:string,text:string,at?:number}>} steer
 * @returns {{steer:Array<{id:string,text:string,at?:number}>, taken:Array<{id:string,text:string,at?:number}>}}
 */
export function drainSteer(steer) {
  const list = Array.isArray(steer) ? steer : [];
  return { steer: [], taken: [...list] };
}

/**
 * 插话 chip 的渲染模型（与 queueView 同形，另带 kind/icon 供 UI 用不同配色区分）。
 * @param {Array<{id:string,text:string,at?:number}>} steer
 * @returns {Array<{id:string,index:number,label:string,text:string,kind:'steer',icon:'⚡'}>}
 */
export function steerView(steer) {
  const list = Array.isArray(steer) ? steer : [];
  return list.map((s, i) => ({
    id: String(s?.id || ''),
    index: i + 1,
    label: queueLabel(s),
    text: String(s?.text ?? ''),
    kind: /** @type {'steer'} */ ('steer'),
    icon: /** @type {'⚡'} */ ('⚡'),
  }));
}

/**
 * 模型本次没有工具调用、本来要收尾时，是否应当**继续下一步**（而不是结束本轮）。
 * 有插话就继续；用户中止 / 无进展看门狗触发时不继续（"停下"优先于插话）。
 * @param {{steer?:Array<any>, aborted?:boolean, stalled?:boolean}} st
 * @returns {boolean}
 */
export function shouldContinueAfterModel(st) {
  const list = Array.isArray(st?.steer) ? st.steer : [];
  return list.length > 0 && !st?.aborted && !st?.stalled;
}

// ---------------------------------------------------------------------------
// SSE 序号连续性（v0.6.41 §1.1 切片 B1 的客户端一半）
//
// 服务端每帧带 `streamSeq`（**每个 task** 从 1 单调 +1）与 `id:` 行；客户端持流游标 lastSeq。
// 丢帧（跳号）时**不逐帧续接**，而是按 DSH 的 resync 语义整窗重取快照——
// 否则界面会停在"少了几段正文/几个工具结果"的错误状态且无人知晓。
// 三个函数都是纯函数：判定表、救援顺序、给用户的一行文案都必须被单测钉住。
// ---------------------------------------------------------------------------

/**
 * SSE 帧序号连续性判定（客户端游标 lastSeq，首帧前为 0）。
 *
 * 判定表：
 *   incomingSeq == null（旧服务端 / 无 streamSeq 帧） → `ignore`（**只跳过序号判定，业务照常处理**）
 *   lastSeq === 0 且 incomingSeq === 1          → `accept`（首帧基线）
 *   lastSeq === 0 且 incomingSeq !== 1          → `resync`（连开头都缺了，gap = incomingSeq-1）
 *   incomingSeq === lastSeq + 1                 → `accept`
 *   incomingSeq <= lastSeq                      → `ignore`（重复/乱序旧帧，不重复渲染）
 *   incomingSeq > lastSeq + 1                   → `resync`（gap = incomingSeq - lastSeq - 1）
 *
 * `ok` 只表示"连续性没坏"：`accept`/`ignore` 都是 true，只有 `resync` 是 false。
 * @param {{lastSeq?:number, incomingSeq?:number|null}} [frame]
 * @returns {{ok:boolean, gap:number, action:'accept'|'resync'|'ignore'}}
 */
export function seqContinuity({ lastSeq, incomingSeq } = {}) {
  const incoming = incomingSeq == null ? null : Number(incomingSeq);
  if (incoming === null || !Number.isInteger(incoming)) {
    // 旧服务端兼容：没有 streamSeq（或它不是整数）→ 不参与连续性判断，业务照常。
    return { ok: true, gap: 0, action: 'ignore' };
  }
  const rawLast = Number(lastSeq);
  const last = Number.isInteger(rawLast) && rawLast > 0 ? rawLast : 0;
  if (last === 0) {
    // 首帧必须是 1：否则说明客户端错过的不是"中间几帧"，而是流开头。
    return incoming === 1
      ? { ok: true, gap: 0, action: 'accept' }
      : { ok: false, gap: Math.max(0, incoming - 1), action: 'resync' };
  }
  if (incoming === last + 1) return { ok: true, gap: 0, action: 'accept' };
  if (incoming <= last) return { ok: true, gap: 0, action: 'ignore' };
  return { ok: false, gap: incoming - last - 1, action: 'resync' };
}

/**
 * 跳号后怎么救（v0.6.41 B1 只有两态）：
 *   · 有会话文件 → `snapshot`：复用「加载会话」整窗重取/重渲染（DSH `resync()` 语义）；
 *   · 没有会话文件（新会话首轮，服务端还没落盘）→ `none`：不重建空窗口，调用方插可见提示。
 *
 * 为什么没有 `events`：`GET /api/events` 返回的是**会话事件**（`message.append` / `tool.start`），
 * 不是 SSE 帧（`text` / `toolStart`），塞进现有 SSE 分派器渲染不出来——事件→UI 的投影留到 B2。
 * `hasTask` 只为调用方/B2 预留，B1 的判断不依赖它（没有会话快照就没有可重取的窗口）。
 * @param {{gap?:number, hasSession?:boolean, hasTask?:boolean}} [ctx]
 * @returns {{mode:'snapshot'|'none', reason:string}}
 */
export function resyncPlan({ gap, hasSession } = {}) {
  const g = Math.max(0, Math.floor(Number(gap) || 0));
  if (hasSession) return { mode: 'snapshot', reason: `会话文件可用：整窗重取快照（跳过 ${g} 条事件）` };
  return { mode: 'none', reason: `没有可重取的会话快照（新会话尚未落盘）：只提示、不重建窗口（跳过 ${g} 条事件）` };
}

/**
 * 重取成功后插进对话流的一行**低调**提示（不是 errline，不吓人）。
 * @param {{gap?:number}} [ctx]
 * @returns {string} gap<=0 / 非法值 → 空串（不插提示）
 */
export function seqBanner({ gap } = {}) {
  const g = Math.floor(Number(gap));
  if (!Number.isFinite(g) || g <= 0) return '';
  return `已跳过 ${g} 条事件，正在重新同步…`;
}

// ---------------------------------------------------------------------------
// v0.8.1：新建对话空态的「示例任务」池（办公 / 生活 / 编程三类，每次进空态随机抽）。
//
// 为什么放在 viewmodel.js：抽签/去重都是纯计算，放这里才能 node 直测（不读 DOM）。
// 约束：每条 ≤26 个字——示例按钮是圆角 chip，超长会换行并把空态整体顶高（用户反馈的
// "布局被文案破坏"）；编程类只保留 1 条与本仓库相关的（解释 src/agent.js），其余用通用任务，
// 避免空态只对开发者有意义（v0.8.1 用户反馈）。
// ---------------------------------------------------------------------------

/**
 * 示例任务池：三类，每类 ≥4 条，每条 ≤26 字。
 * `category` 是稳定机器名（office/life/code），前端若要显示中文标签请另建映射，不要改这里的值。
 * @type {ReadonlyArray<{text: string, category: 'office'|'life'|'code'}>}
 */
export const EXAMPLE_PROMPTS = Object.freeze([
  { text: '把这周的会议记录整理成待办清单', category: 'office' },
  { text: '写一封项目延期说明邮件给客户', category: 'office' },
  { text: '把季度数据提炼成汇报要点', category: 'office' },
  { text: '整理今天收到的需求并排优先级', category: 'office' },
  { text: '起草一份周报，突出完成项', category: 'office' },
  { text: '帮我列一周低脂晚餐菜单并生成购物清单', category: 'life' },
  { text: '周末两天城市周边游怎么安排', category: 'life' },
  { text: '家里大扫除按房间列个清单', category: 'life' },
  { text: '把这些食材做成三道家常菜', category: 'life' },
  { text: '规划每天 20 分钟运动计划', category: 'life' },
  { text: '解释 src/agent.js 的主循环', category: 'code' },
  { text: '用 Python 写一个批量重命名文件的脚本', category: 'code' },
  { text: '帮我排查这个报错并给出修复建议', category: 'code' },
  { text: '给这段代码补上单元测试', category: 'code' },
  { text: '把这段代码改写成另一种语言', category: 'code' },
]);

/**
 * 从示例池里抽 `count` 条：**每类先随机取 1 条**（保证办公/生活/编程都出现），再随机打散顺序；
 * 不足 `count` 时从剩余条目里去重随机补齐（类别不足 3 类时即降级为纯随机去重）。
 * 同一批内绝不重复。`rng` 可注入（测试用固定随机源复现同一结果）。
 * @param {{count?: number, rng?: () => number}} [opts]
 * @returns {Array<{text: string, category: string}>}
 */
export function pickExamples({ count = 3, rng = Math.random } = {}) {
  const want = Number(count);
  const n = Number.isFinite(want) && want > 0 ? Math.floor(want) : 3;
  const rand = typeof rng === 'function' ? rng : Math.random;
  /** 取 [0, len) 的整数；对注入的越界 rng（返回 1 / 负数）也安全。 */
  const at = (/** @type {number} */ len) => Math.min(len - 1, Math.max(0, Math.floor(Number(rand()) * len) || 0));
  /** @type {Array<{text: string, category: string}>} */
  const chosen = [];
  /** @type {Set<string>} */
  const used = new Set();
  // ① 按类别首次出现顺序，每类先取 1 条（三类覆盖是硬要求，不能纯随机抽签碰运气）。
  /** @type {Map<string, Array<{text: string, category: string}>>} */
  const byCat = new Map();
  for (const p of EXAMPLE_PROMPTS) {
    const arr = byCat.get(p.category);
    if (arr) arr.push({ text: p.text, category: p.category });
    else byCat.set(p.category, [{ text: p.text, category: p.category }]);
  }
  for (const items of byCat.values()) {
    if (chosen.length >= n) break;
    const pick = items[at(items.length)];
    chosen.push(pick);
    used.add(pick.text);
  }
  // ② count 大于类别数（或池子类别不足 3）→ 从剩余里去重补齐；池子抽干就提前返回。
  while (chosen.length < n) {
    const rest = EXAMPLE_PROMPTS.filter((p) => !used.has(p.text));
    if (!rest.length) break;
    const pick = rest[at(rest.length)];
    chosen.push({ text: pick.text, category: pick.category });
    used.add(pick.text);
  }
  // ③ 打散顺序（Fisher–Yates，同一 rng）：顺序本身也不该每次一样。
  for (let i = chosen.length - 1; i > 0; i -= 1) {
    const j = at(i + 1);
    const tmp = chosen[i];
    chosen[i] = chosen[j];
    chosen[j] = tmp;
  }
  return chosen;
}

// ===========================================================================
// v0.13.0 U1：可访问性纯函数（源码层审计 / 读屏播报判定，不读 DOM、不读时钟）
// ===========================================================================

/** HTML 空元素：没有闭合标签（解析时不能压栈）。 */
const VOID_HTML_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

/**
 * 极简 HTML 实体解码（只覆盖文案里会出现的几种；不追求完整解析器）。
 * @param {string} s
 * @returns {string}
 */
function decodeBasicEntities(s) {
  return String(s).replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos|nbsp));/g, (all, dec, hex, name) => {
    if (dec) return String.fromCodePoint(Number(dec));
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    /** @type {Record<string, string>} */
    const map = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return map[name] || all;
  });
}

/**
 * 表单控件可访问名称审计（v0.13.0 U1-2）。
 *
 * 解析一段 HTML 里每个 `input` / `select` / `textarea`，按浏览器可计算名称的简化子集判定：
 * `aria-label` → `aria-labelledby`（引用的 id 必须真实存在）→ `<label for="id">` → 包裹 `<label>`。
 * 只做源码层静态审计，不执行 DOM / 脚本（node 可直接跑，也可给源码断言用）。
 *
 * @param {string} html
 * @returns {{total: number, named: Array<{tag: string, id: string, name: string, via: string}>, unnamed: Array<{tag: string, id: string, placeholder: string, index: number}>}}
 */
export function auditFormLabels(html) {
  const src = String(html == null ? '' : html).replace(/<!--[\s\S]*?-->/g, '');
  /** @typedef {{tag: string, forId: string, openStart: number, contentStart: number, text?: string}} LabelNode */
  /** @type {LabelNode[]} */
  const labelNodes = [];
  /** @type {Array<{tag: string, id: string, type: string, ariaLabel: string, ariaLabelledBy: string, placeholder: string, index: number, label?: LabelNode}>} */
  const controls = [];
  /** @type {LabelNode[]} */
  const stack = [];
  /** @type {Set<string>} */
  const ids = new Set();

  /**
   * @param {string} attrs
   * @param {string} name
   * @returns {string}
   */
  const attrOf = (attrs, name) => {
    const re = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'=<>`]+))', 'i');
    const mm = attrs.match(re);
    if (!mm) return '';
    const raw = mm[1] != null ? mm[1] : mm[2] != null ? mm[2] : mm[3] || '';
    return decodeBasicEntities(raw).trim();
  };
  /** @param {string} s @returns {string} */
  const stripTags = (s) => decodeBasicEntities(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

  const tagRe = /<(\/?)([A-Za-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
  let m;
  while ((m = tagRe.exec(src))) {
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const attrs = m[3] || '';
    if (closing) {
      for (let j = stack.length - 1; j >= 0; j -= 1) {
        if (stack[j].tag !== tag) continue;
        const open = stack[j];
        stack.length = j;
        if (tag === 'label') {
          open.text = stripTags(src.slice(open.contentStart, m.index));
          labelNodes.push(open);
        }
        break;
      }
      continue;
    }
    const id = attrOf(attrs, 'id');
    if (id) ids.add(id);
    if (tag === 'label') {
      /** @type {LabelNode} */
      const node = { tag, forId: attrOf(attrs, 'for'), openStart: m.index, contentStart: m.index + m[0].length };
      if (!(m[4] === '/' || VOID_HTML_TAGS.has(tag))) stack.push(node);
      continue;
    }
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      let enclosing;
      for (let j = stack.length - 1; j >= 0; j -= 1) {
        if (stack[j].tag === 'label') { enclosing = stack[j]; break; }
      }
      controls.push({
        tag,
        id,
        type: attrOf(attrs, 'type'),
        ariaLabel: attrOf(attrs, 'aria-label'),
        ariaLabelledBy: attrOf(attrs, 'aria-labelledby'),
        placeholder: attrOf(attrs, 'placeholder'),
        index: m.index,
        label: enclosing,
      });
    }
    if (!(m[4] === '/' || VOID_HTML_TAGS.has(tag))) {
      stack.push({ tag, forId: '', openStart: m.index, contentStart: m.index + m[0].length });
    }
  }
  // 未闭合的 <label> 兜底：取到片段结尾（真实 index.html 都是闭合的；防御坏输入）。
  for (const node of stack) {
    if (node.tag !== 'label' || node.text != null) continue;
    node.text = stripTags(src.slice(node.contentStart));
    labelNodes.push(node);
  }
  /** @type {Map<string, string>} */
  const labelsByFor = new Map();
  for (const l of labelNodes) {
    if (l.forId && l.text && !labelsByFor.has(l.forId)) labelsByFor.set(l.forId, l.text);
  }
  /** @type {Array<{tag: string, id: string, name: string, via: string}>} */
  const named = [];
  /** @type {Array<{tag: string, id: string, placeholder: string, index: number}>} */
  const unnamed = [];
  for (const c of controls) {
    let name = '';
    let via = '';
    if (c.ariaLabel) { name = c.ariaLabel; via = 'aria-label'; }
    if (!name && c.ariaLabelledBy) {
      const targets = c.ariaLabelledBy.split(/\s+/).filter((x) => ids.has(x));
      if (targets.length) { name = targets.join(' '); via = 'aria-labelledby'; }
    }
    if (!name && c.id && labelsByFor.has(c.id)) { name = labelsByFor.get(c.id) || ''; via = 'label-for'; }
    if (!name && c.label && c.label.text) { name = c.label.text; via = 'label-wrapped'; }
    if (name) named.push({ tag: c.tag, id: c.id, name, via });
    else unnamed.push({ tag: c.tag, id: c.id, placeholder: c.placeholder, index: c.index });
  }
  return { total: controls.length, named, unnamed };
}

/**
 * 运行条读屏播报（v0.13.0 U1-3）：只在「开始 / 阶段变化 / 停止 / 完成 / 失败 / 中止」时产出文本。
 *
 * 运行条每秒刷新一次（秒表走秒），但 `renderWorkStatus` 把上一次的返回值原样传回这里即可：
 * 同样的生成态 / 阶段 → 返回空 text（不写 live 区）→ 读屏不会逐秒播报。
 * 纯函数：不读 DOM、不读时钟；`key` 是状态指纹，`text` 非空才应该写进 announcer。
 *
 * v0.13.2 U4-2：`recovery`（'' / reconnecting / recovered / gap）可选——断流重连时读屏只播
 * 「连接中断，重连中…」，恢复/缺口在收尾时各播一次；旧调用不传时逐字保持原行为。
 *
 * @param {{generating?: boolean, aborted?: boolean, phase?: string, stopping?: boolean, outcome?: string, recovery?: string}|null} prev 上一次返回值（可为 null）
 * @param {{generating?: boolean, aborted?: boolean, phase?: string, stopping?: boolean, outcome?: string, recovery?: string}} snap 本次快照
 * @returns {{key: string, text: string, generating: boolean, aborted: boolean, phase: string, stopping: boolean, recovery: string}}
 */
export function runA11yAnnouncement(prev, snap) {
  const p = prev || {};
  const s = snap || {};
  const generating = Boolean(s.generating);
  const aborted = Boolean(s.aborted);
  const phase = String(s.phase || '空闲');
  const stopping = Boolean(s.stopping);
  const outcome = String(s.outcome || '');
  const recovery = String(s.recovery || '');
  let text = '';
  if (generating && !p.generating) {
    text = aborted ? '本轮已中止' : '本轮开始，阶段：' + phase;
  } else if (generating && p.generating) {
    if (aborted && !p.aborted) text = '本轮已中止';
    else if (stopping && !p.stopping) text = '正在停止本轮';
    else if (recovery === 'reconnecting' && p.recovery !== 'reconnecting') text = '连接中断，重连中…';
    else if (!aborted && !stopping && phase !== p.phase) text = '阶段：' + phase;
  } else if (!generating && p.generating) {
    if (aborted) text = p.aborted ? '' : '本轮已中止';
    else if (recovery === 'recovered') text = '本轮已恢复';
    else if (recovery === 'gap') text = '本轮可能缺少中间步骤';
    else if (outcome === 'error') text = '本轮失败';
    else text = '本轮完成';
  } else if (!generating && aborted && !p.aborted) {
    text = '本轮已中止';
  }
  return {
    key: [generating ? 'g' : 'i', aborted ? 'a' : '', stopping ? 's' : '', phase, outcome, recovery].join('|'),
    text,
    generating,
    aborted,
    phase,
    stopping,
    recovery,
  };
}

// ============================================================================
// v0.13.0 U2 / U3：窄屏入口与应用模式展示（纯函数：不读 DOM、不读时钟、不读存储）
// ============================================================================

/**
 * `<meta name="theme-color">` 的取值：与 index.html 的初始值一致（暗色 #0E0F11）。
 * U2-4：切换主题时由 app.js 写回 meta（system 偏好已先解析成 dark/light 再传入）。
 * @param {unknown} theme
 * @returns {string}
 */
export function themeColorFor(theme) {
  return theme === 'light' ? '#FFFFFF' : '#0E0F11';
}

/**
 * 本轮费用标签（U3-4）：已确认金额 → 「本轮已确认费用」；未知/无数据 → 「本轮费用」。
 * 未知时值本身显示「未知 / 部分费用未知」（由 fmtRunCost 负责），不会显示虚假的 ¥0。
 * @param {unknown} cost
 * @returns {'本轮已确认费用'|'本轮费用'}
 */
export function runCostLabel(cost) {
  const s = String(cost || '');
  if (s.includes('未知')) return '本轮费用';
  return fmtRunCost(s) ? '本轮已确认费用' : '本轮费用';
}

/**
 * costBreakdown（src/pricing.js#buildAppCostBreakdown）→ 六行明细视图（U3-5）。
 *
 * - 六行固定：Token / 搜索 / 抓取 / 文件 / ASR / TTS；
 * - 金额是 `null` / 缺失 → 「未完整计价」（**绝不**显示 ¥0）；已知 0（未发生该项）才显示 ¥0.0000；
 * - Token 不适用（非 token 计价）→ 「不适用」；
 * - complete=false 时 total 为「未完整计价」，note 说明哪些行缺价/未知。
 *
 * @param {any} bd buildAppCostBreakdown 的返回值
 * @returns {{rows: Array<{key: string, label: string, count: string, value: string, unknown: boolean}>, complete: boolean, unknown: boolean, partial: boolean, total: string, missing: string[], note: string}|null}
 */
export function costBreakdownView(bd) {
  if (!bd || typeof bd !== 'object') return null;
  const amounts = bd.amounts && typeof bd.amounts === 'object' ? bd.amounts : {};
  const tokens = bd.tokens && typeof bd.tokens === 'object' ? bd.tokens : null;
  /** @param {unknown} v */
  const yuan = (v) => (typeof v === 'number' && Number.isFinite(v) ? '¥' + v.toFixed(4) : '');
  /** @type {Array<{key: string, label: string, count: string, value: string, unknown: boolean}>} */
  const rows = [];
  /** @param {string} key @param {string} label @param {string} count @param {string} value */
  const push = (key, label, count, value) => {
    const known = typeof value === 'string' && value !== '';
    rows.push({ key, label, count, value: known ? value : '未完整计价', unknown: !known });
  };
  const tokenApplicable = !(tokens && tokens.applicable === false);
  const tokenCount = tokenApplicable
    ? '↑' + fmtTok(Math.max(0, Number(tokens && tokens.input) || 0)) + ' ↓' + fmtTok(Math.max(0, Number(tokens && tokens.output) || 0))
    : '不适用';
  push('tokens', 'Token', tokenCount, tokenApplicable ? yuan(amounts.tokens) : '不适用');
  push('webSearch', '搜索', bd.webSearchRequests == null ? '次数未知' : Math.max(0, Number(bd.webSearchRequests) || 0) + ' 次', yuan(amounts.webSearch));
  push('webFetch', '抓取', bd.webFetchRequests == null ? '次数未知' : Math.max(0, Number(bd.webFetchRequests) || 0) + ' 次', yuan(amounts.webFetch));
  push('filePages', '文件', bd.filePages == null ? '页数未知' : Math.max(0, Number(bd.filePages) || 0) + ' 页', yuan(amounts.filePages));
  push('asr', 'ASR', bd.asrSeconds == null ? '时长未知' : Math.max(0, Number(bd.asrSeconds) || 0) + ' 秒', yuan(amounts.asr));
  push('tts', 'TTS', bd.ttsBilledChars == null ? '字符未知' : Math.max(0, Number(bd.ttsBilledChars) || 0) + ' 字符', yuan(amounts.tts));

  const missing = rows.filter((r) => r.unknown).map((r) => r.key);
  const complete = bd.complete === true;
  const anyKnown = rows.some((r) => !r.unknown && r.value !== '不适用');
  let note = '';
  if (complete) {
    note = '已按价目表完整计价' + (bd.pricedAt ? '（' + String(bd.pricedAt) + '）' : '') + '；未使用的项目按 ¥0.0000 计。';
  } else {
    const names = rows.filter((r) => r.unknown).map((r) => r.label).join('、') || '部分项目';
    note = '未完整计价：' + names + ' 缺价或用量未知——这些行不会按 ¥0 计入。' + (bd.usageUnknown === true ? ' 上游未返回 usage（用量未知）。' : '');
  }
  return {
    rows,
    complete,
    unknown: bd.usageUnknown === true || !complete,
    partial: !complete && anyKnown,
    total: complete ? yuan(bd.total) : '未完整计价',
    missing,
    note,
  };
}

/**
 * 应用模式「数据去向条」纯视图（U3-2）。数据来自 /api/state 的 appMode / appModeGate：
 *   appModeGate = {enabled, appModel, configured, fellBack, recipient, code, reason, ...}
 * 状态四态：disabled（全局硬关）/ nokey（缺 Key）/ on（本轮开）/ off（全局开、本轮关）。
 *
 * @param {{enabled?: unknown, on?: unknown, model?: unknown, configured?: unknown, fellBack?: unknown, recipient?: unknown, recipientOfficial?: unknown, recipientError?: unknown, keyReady?: unknown}} [p]
 * @returns {{state: 'disabled'|'nokey'|'on'|'off', segments: Array<{k: string, v: string, kind: 'on'|'off'|'warn'|'muted'}>, recipient: string, reason: string, attachHint: string}}
 */
export function appDestView(p) {
  const x = p || {};
  const enabled = x.enabled === true;
  const on = enabled && x.on === true;
  const model = String(x.model || 'deepseek-flash');
  const configured = String(x.configured || '');
  const fellBack = x.fellBack === true;
  const recipientRaw = String(x.recipient || 'DeepSeek 应用接口');
  // v0.14.0（审计 M-11）：数据接收方直接展示 resolveAppEndpoint 的实际 origin（官方/自定义由
  // gate 的 recipientOfficial 精确判定，不再用 /deepseek/ 正则猜——`evil.api.deepseek.com` 之类
  // 子域不得被标成官方）。旧调用方只给 recipient 字符串时按前缀兼容。
  const recipient = recipientRaw;
  const recipientError = String(x.recipientError || '');
  const keyReady = x.keyReady !== false;
  const state = !enabled ? 'disabled' : !keyReady ? 'nokey' : on ? 'on' : 'off';
  /** @type {Array<{k: string, v: string, kind: 'on'|'off'|'warn'|'muted'}>} */
  const segments = [
    { k: '全局配置', v: enabled ? '开' : '关', kind: enabled ? 'on' : 'off' },
    { k: '本轮', v: !enabled ? '不可用' : on ? '开' : '关', kind: on ? 'on' : enabled ? 'off' : 'warn' },
    { k: '实际模型', v: enabled ? model + (fellBack ? '（已回落）' : '') : '—', kind: fellBack ? 'warn' : 'off' },
  ];
  let reason = '';
  if (!enabled) {
    segments.push({ k: '数据去向', v: '未启用（不会调用 DeepSeek 应用接口）', kind: 'muted' });
    reason = '本轮开关已禁用：全局配置 appApi.enabled=false（硬总开关）——可在 设置 → 应用模式 中开启（保存后立即生效，无需重启）。';
  } else if (!keyReady) {
    segments.push({ k: '数据去向', v: '缺 API Key，暂不会发送', kind: 'warn' });
    reason = '未配置 DeepSeek API Key：请到「设置 › 模型与端点」填入 Key；未配置时应用模式请求会以缺 Key 失败。';
  } else if (recipientError) {
    // 端点地址被 fail-closed 拒绝：数据去向条必须说清「不会发送」及原因，而不是继续声称发往官方。
    segments.push({ k: '数据去向', v: '应用接口地址未通过校验（不会发送）', kind: 'warn' });
    reason = '应用接口地址被拒绝：' + recipientError + '——请检查 设置 → 应用模式 的 baseUrl 或环境变量 MINGDAO_APP_BASEURL。';
  } else {
    segments.push({ k: '数据去向', v: '数据将发送至 ' + recipient, kind: 'muted' });
    if (fellBack) reason = '配置的 ' + (configured || '原模型') + ' 不支持应用工具，实际模型已回落为 ' + model + '；可在回落 banner 点「恢复原模型」。';
  }
  // v0.14.0（审计 M-11）：文本附件随本轮消息发送；图片经 Files API 上传（默认保留 1 小时，
  // 对话结束后自动删除），再以 document(file) 块随本轮请求发送。
  const attachHint = on ? '应用模式下文本附件会随消息发送；图片经 Files API 上传（默认保留 1 小时，对话结束后自动删除），再随本轮消息发送。' : '';
  return { state, segments, recipient, reason, attachHint };
}

// ============================================================================
// v0.13.2 U4：长流 / 长会话 / 恢复（纯函数；不读 DOM、不读时钟、不读存储）
//   U4-1 消息窗口（>200 条虚拟化：只渲染最后 N 条 + 「加载更早」滚动锚点）
//   U4-2 SSE 断流恢复（指数退避 + 按 event seq 读 /api/events + 恢复判定）
//   U4-3 流式渲染节流（50–100ms 一帧）
//   U4-4 回到底部（跟随态 + 「有新内容 ↓」胶囊）
// ============================================================================

/** U4-1：首屏只渲染最近多少条消息（1000 条消息时 DOM 仍然只增长到这一窗）。 */
export const MSG_WINDOW_DEFAULT = 60;
/** U4-1：「加载更早」每次往前补多少条。 */
export const MSG_WINDOW_BATCH = 60;

/**
 * U4-1 消息窗口切片：只渲染最后 `shown` 条；返回起始下标、可见条数与「还有多少条更早」。
 * 纯函数：调用方（loadSession）只遍历 `[start, total)`，DOM 节点数 = O(shown) 而非 O(total)。
 *
 * @param {unknown} total 会话消息总数
 * @param {unknown} [shown] 当前窗口上限（默认 MSG_WINDOW_DEFAULT）
 * @returns {{total: number, start: number, count: number, hiddenEarlier: number, canLoadEarlier: boolean, nextBatch: number}}
 */
export function msgWindowView(total, shown) {
  const n = Math.max(0, Math.floor(Number(total) || 0));
  const cap = Math.max(1, Math.floor(Number(shown) || MSG_WINDOW_DEFAULT));
  const count = Math.min(n, cap);
  const start = n - count;
  return {
    total: n,
    start,
    count,
    hiddenEarlier: start,
    canLoadEarlier: start > 0,
    nextBatch: Math.min(start, MSG_WINDOW_BATCH),
  };
}

/**
 * U4-1「加载更早」后的滚动锚点：把先前第一条可见消息钉在原位（只加滚动高度差）。
 * prevTop/prevHeight 为插入前 `main` 的 scrollTop / scrollHeight，nextHeight 为插入后 scrollHeight。
 *
 * @param {{prevTop?: unknown, prevHeight?: unknown, nextHeight?: unknown}} [m]
 * @returns {number} 新的 scrollTop
 */
export function scrollTopAfterPrepend(m) {
  const x = m || {};
  const top = Math.max(0, Number(x.prevTop) || 0);
  const prevH = Math.max(0, Number(x.prevHeight) || 0);
  const nextH = Math.max(0, Number(x.nextHeight) || 0);
  // 只在向上 append（高度变大）时补差值；高度没变/变小就保持原 scrollTop（不能把视口往上甩）。
  return Math.max(0, top + Math.max(0, nextH - prevH));
}

/** U4-2：断流后最多重连（退避 + 重放）几次。 */
export const RECONNECT_MAX_ATTEMPTS = 5;
/** U4-2：指数退避基数（ms）与封顶（ms）。 */
export const RECONNECT_BASE_MS = 400;
export const RECONNECT_MAX_MS = 8000;

/**
 * U4-2 指数退避：attempt=1 → 400ms，之后 ×2，封顶 8000ms。
 * 最多 5 次 = 400 / 800 / 1600 / 3200 / 6400，总等待约 12.4s（有上限，不会无限重连）。
 *
 * @param {unknown} attempt 1 起的重试序号
 * @returns {number} 毫秒
 */
export function reconnectDelay(attempt) {
  const n = Math.max(1, Math.floor(Number(attempt) || 1));
  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * Math.pow(2, n - 1));
}

/**
 * U4-2 恢复判定（纯函数）：每次退避重试后，拿「`/api/events?after=` 重放的事件」+「会话快照」判定：
 *
 *   · recovered：快照最后一条 assistant 与本次发送的 user 消息对应（用户文本对得上；流式已收到的
 *     正文前缀也能对上），且本轮事件里没有丢失的 tool 步骤 → 「已恢复」；
 *   · gap：正文虽然回来了但事件里出现过 tool.start（工具步骤无法逐帧重放 → 「可能缺少中间步骤」）；
 *     或重试到上限仍没有拿到本轮 assistant 消息 → 「可能缺少中间步骤」；
 *   · retry：还没拿到最终消息且还有重试额度 → 继续退避。
 *
 * `since` 是本次回合开始时刻（epoch ms）：只统计它之后的 tool.start，避免把前几轮的事件算进来。
 * `events` 里 `seq` 是**会话事件游标**（event seq，跨轮单调），不是 SSE 的 streamSeq。
 *
 * @param {{events?: any[], snapshotMessages?: any[], userText?: unknown, rawText?: unknown, since?: unknown, attempt?: unknown, maxAttempts?: unknown}} [input]
 * @returns {{state: 'recovered'|'retry'|'gap', lostSteps: number, textRecovered: boolean}}
 */
export function recoveryVerdict(input) {
  const s = input || {};
  const evs = Array.isArray(s.events) ? s.events : [];
  const msgs = Array.isArray(s.snapshotMessages) ? s.snapshotMessages : [];
  const since = Number(s.since) || 0;
  const fresh = evs.filter((e) => {
    if (!e) return false;
    const t = Number(e.time);
    return !since || !t || t >= since;
  });
  const lostSteps = fresh.filter((e) => e && e.type === 'tool.start').length;

  let lastUser = -1;
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i] && msgs[i].role === 'user') { lastUser = i; break; }
  }
  const last = msgs.length ? msgs[msgs.length - 1] : null;
  let textRecovered = false;
  if (last && last.role === 'assistant' && lastUser >= 0 && lastUser < msgs.length - 1) {
    const content = String(last.content ?? '');
    const userText = String(s.userText ?? '');
    const rawText = String(s.rawText ?? '');
    const userOk = !userText || String(msgs[lastUser].content ?? '') === userText || String(msgs[lastUser].content ?? '').includes(userText);
    const textOk = !rawText || !content || content.includes(rawText) || rawText.includes(content);
    textRecovered = userOk && textOk;
  }

  const max = Math.max(1, Math.floor(Number(s.maxAttempts) || 1));
  const attempt = Math.max(1, Math.floor(Number(s.attempt) || 1));
  if (textRecovered && lostSteps === 0) return { state: 'recovered', lostSteps, textRecovered: true };
  if (textRecovered) return { state: 'gap', lostSteps, textRecovered: true };
  if (attempt >= max) return { state: 'gap', lostSteps, textRecovered: false };
  return { state: 'retry', lostSteps, textRecovered: false };
}

// —— U4-3：流式渲染节流 ——
/** 流式正文重渲染的最小间隔（ms）：rAF 之上再按时间节流，避免每帧重建 Markdown。 */
export const STREAM_RENDER_MIN_MS = 80;

/**
 * 距离下一次允许重渲染还要等多少毫秒（配合 requestAnimationFrame 使用）。
 * @param {unknown} lastPaintAt 上一次 renderMarkdown 的时刻（epoch ms；0 表示还没画过）
 * @param {unknown} now 当前时刻（epoch ms）
 * @param {unknown} [minMs] 最小间隔（默认 STREAM_RENDER_MIN_MS）
 * @returns {number}
 */
export function streamPaintDelay(lastPaintAt, now, minMs) {
  const last = Number(lastPaintAt) || 0;
  const t = Number(now) || 0;
  const min = minMs === undefined || minMs === null ? STREAM_RENDER_MIN_MS : Math.max(0, Number(minMs) || 0);
  if (!last) return 0;
  return Math.max(0, last + min - t);
}

// —— U4-4：回到底部（自动滚动策略） ——
/** 离底部多少 px 以内算「跟随底部」。 */
export const CHAT_FOLLOW_THRESHOLD_PX = 90;
/** 离底部超过多少 px 时即使没有新内容也显示回底按钮。 */
export const CHAT_CHIP_FAR_PX = 300;

/**
 * 滚动容器离底部还有多少 px（负值/坏值归 0）。
 * @param {{scrollHeight?: unknown, scrollTop?: unknown, clientHeight?: unknown}} [sc]
 * @returns {number}
 */
export function chatScrollDistance(sc) {
  const x = sc || {};
  return Math.max(0, (Number(x.scrollHeight) || 0) - (Number(x.scrollTop) || 0) - (Number(x.clientHeight) || 0));
}

/**
 * U4-4 「回到底部」胶囊视图：用户上滚后不抢滚；有新内容时显示「有新内容 ↓」。
 * @param {{distance?: unknown, following?: unknown, unread?: unknown, farPx?: unknown}} [p]
 * @returns {{hidden: boolean, text: string, label: string}}
 */
export function scrollChipView(p) {
  const x = p || {};
  const distance = Math.max(0, Number(x.distance) || 0);
  const following = x.following !== false;
  const unread = x.unread === true;
  const farPx = Math.max(0, Number(x.farPx) || CHAT_CHIP_FAR_PX);
  const show = !following && (unread || distance > farPx);
  return {
    hidden: !show,
    text: unread ? '有新内容 ↓' : '↓',
    label: unread ? '有新内容，回到最新消息' : '回到最新消息',
  };
}

// ===========================================================================
// v0.13.2 H-07：生成中切换会话 / 新建的回合上下文隔离（审计 H-07）
//
// 背景：发请求、done 回写都读同一个全局 currentSession；A 会话生成中切到 B 后，A 的 done
// 会把全局 currentSession 改回 A，界面却还显示 B —— 随后在 B 发送，消息就写进了 A。
//
// 修法（本节的纯函数是单一真源，app.js 只做 DOM 接线）：
//   · 每轮在 send() 里建一个**冻结**的 turnContext = { session, msg, abortController, viewEpoch }；
//     本轮所有请求/恢复/回写都只读它，不再重新读全局 currentSession。
//   · viewEpoch 是"会话视图代次"：每次真正切换/新建/重载会话 +1。缓存它即可判断
//     "当前视图还是本轮发起时的那个视图吗"（新对话的第一轮 session=null，只能靠 epoch 判别）。
//   · 生成中切换/新建必须先确认「停止并切换」，abort 并等回合收尾后才切；不确认不切。
// ===========================================================================

/**
 * 建一轮的不可变上下文。缺字段归一为 null / 0，冻结后任何人都改不了它。
 * @param {{session?: any, msg?: any, abortController?: any, viewEpoch?: any}} [p]
 */
export function createTurnContext(p) {
  const t = p || {};
  const epoch = Number(t.viewEpoch);
  return Object.freeze({
    session: t.session == null || t.session === '' ? null : String(t.session),
    msg: t.msg || null,
    abortController: t.abortController || null,
    viewEpoch: Number.isFinite(epoch) ? epoch : 0,
  });
}

/**
 * 当前视图是否仍是本轮发起时的那个视图（决定流式帧/进度是否还能往 DOM 里写）。
 * 注意：切到 B 再切回 A 时 epoch 已变（视图是新载入的快照），旧轮不再向它渲染增量。
 * @param {any} turn
 * @param {{viewEpoch?: any}} [view]
 */
export function turnViewIsCurrent(turn, view) {
  if (!turn) return false;
  return Number(view && view.viewEpoch) === turn.viewEpoch;
}

/**
 * done 晚到时的唯一判定：要不要渲染/更新这个视图？currentSession 应该写什么？
 *   - 视图仍是本轮视图 → 渲染；currentSession 取 done 的 session（新会话拿到文件名、自动改名生效）。
 *   - 已切到别的会话 → **不渲染、不改 currentSession**（只记日志）。
 *   - 用户切回了**本轮所属的同一个会话**（当前视图就是它）→ 允许更新文件名（自动标题改名）；
 *     正文已由服务端先落盘，切回时 loadSession 快照可见。
 *   - 新对话（turn.session=null）切走后已无从判定"切回"→ 一律不渲染、不改。
 * @param {any} turn
 * @param {any} evSession done 事件里的 session（可为空）
 * @param {{currentSession?: any, viewEpoch?: any}} [state]
 * @returns {{render: boolean, currentView: boolean, session: string|null}}
 */
export function turnDonePlan(turn, evSession, state) {
  const s = state || {};
  const cur = s.currentSession == null || s.currentSession === '' ? null : String(s.currentSession);
  const next = evSession == null || evSession === '' ? null : String(evSession);
  const currentView = turnViewIsCurrent(turn, { viewEpoch: s.viewEpoch });
  const backOnTurnSession = Boolean(turn && turn.session && cur === turn.session);
  const render = currentView || backOnTurnSession;
  return {
    render,
    currentView,
    session: render && next != null ? next : cur,
  };
}

/**
 * 生成中切换 / 新建会话的确认决策。
 *   - 未生成 → 直接切；
 *   - 生成中 → 必须确认「停止并切换」；
 *   - 已在停止中 → 不弹第二次确认，提示稍候（避免把"停止中"误当成"已停止"直接切）。
 * @param {{generating?: any, stopping?: any}} [p]
 * @returns {{action: 'switch'|'confirm'|'blocked', title: string, message: string}}
 */
export function switchGuardDecision(p) {
  const x = p || {};
  if (!x.generating) return { action: 'switch', title: '', message: '' };
  if (x.stopping) {
    return { action: 'blocked', title: '', message: '本轮正在停止中，请稍候再切换会话（停止完成后可再点一次）。' };
  }
  return {
    action: 'confirm',
    title: '停止并切换',
    message:
      '本轮仍在生成。停止当前回合并切换到所选会话？\n' +
      '停止后，已输出的内容会保留；未完成的部分不再继续（可回到原会话发送「继续」）。',
  };
}

/**
 * M-08：应用模式附件闸门（UI 侧，发送前检查附件）。
 * v0.14.0（审计 M-11）：**不再拦截图片**——图片由服务端上传 Files API 后以 document 块随本轮
 * 发送（默认 1 小时过期、对话结束后删除）；文本附件仍随消息发送。保留 images/texts 计数供 UI
 * 文案/测试使用；大小/MIME/张数校验仍由 attachments.js#buildUserContent 在服务端做。
 * @param {any[]} [attachments]
 * @returns {{ok: boolean, images: number, texts: number, error: string}}
 */
export function appModeAttachmentGate(attachments) {
  const list = Array.isArray(attachments) ? attachments : [];
  const images = list.filter((a) => a && a.type === 'image').length;
  return { ok: true, images, texts: list.length - images, error: '' };
}

// ============================================================================
// v0.14.0 §6.2「增强（优化）提示词」：状态机 + 纯视图 + 应用计划（app.js 只做 DOM/网络糖衣）。
// 目标：只改写输入，不自动发送、不写会话；可对比、可撤销；失败不影响原文。
//   · 输入快照：enhanceSnapshot（选区非空 → 只优化选区；否则整段）
//   · 状态机：enhanceReduce（idle → requesting → done → applied → undo / error / cancel；过期响应不得覆盖）
//   · 应用计划：enhanceApplyPlan（输入未变 → 替换整段或原选区；输入已变 → 用户显式点击才整段覆盖）
//   · 纯视图：enhanceButtonView（空输入 disabled / 请求中 aria-busy 可取消）、enhancePanelView（面板/按钮/提示）
// ============================================================================

/** 增强提示词初始状态（idle）。 */
export function enhanceInitialState() {
  return {
    phase: 'idle', // idle | requesting | done | applied | error
    seq: 0, // 请求序号：过期响应不得覆盖新结果
    snapshot: null, // { value, text, start, end, whole }
    before: '', // 优化前（发给模型的那段文本）
    after: '', // 优化后（模型清洗后的结果）
    model: '', // 实际使用的模型
    local: false, // 是否本地模型（显示「由本地模型优化」）
    error: '', // 行内错误文案
    errorCode: '', // no-key / timeout / rate-limit / busy / upstream / …
    undo: null, // 应用后保留的撤销快照 { value, start, end }，下次编辑清除
  };
}

/**
 * 记录本次要优化的文本快照：选区非空 → 只优化选区；否则整段输入。
 * @param {{value?: any, selectionStart?: any, selectionEnd?: any}} [p]
 * @returns {{value: string, text: string, start: number, end: number, whole: boolean}}
 */
export function enhanceSnapshot(p) {
  const x = p || {};
  const value = String(x.value == null ? '' : x.value);
  const len = value.length;
  let start = Number.isInteger(x.selectionStart) ? Number(x.selectionStart) : 0;
  let end = Number.isInteger(x.selectionEnd) ? Number(x.selectionEnd) : 0;
  if (start < 0) start = 0;
  if (start > len) start = len;
  if (end < start) end = start;
  if (end > len) end = len;
  const selected = value.slice(start, end);
  if (selected.trim().length > 0) {
    return { value, text: selected, start, end, whole: false };
  }
  return { value, text: value, start: 0, end: len, whole: true };
}

/**
 * 应用计划（点「替换输入」时）：
 *   · 输入未变（当前值 === 请求快照整段值）：整段 → 直接换成优化后；选区 → 只替换原选区；
 *   · 输入已变：**不自动覆盖**——只有用户显式点击「替换输入」才整段覆盖（提示「输入已变化，可点击替换覆盖」）；
 *   · 返回 { ok, value, cursor, mode }；cursor 为替换段末（应用后光标落点）。
 * @param {{snapshot?: any, currentInput?: any, enhanced?: any}} [p]
 * @returns {{ok: boolean, value: string, cursor: number, mode: 'all'|'selection'|'overwrite'|'noop'}}
 */
export function enhanceApplyPlan(p) {
  const x = p || {};
  const enhanced = String(x.enhanced == null ? '' : x.enhanced);
  const currentInput = String(x.currentInput == null ? '' : x.currentInput);
  const snap = x.snapshot;
  if (!enhanced || !snap || typeof snap !== 'object') {
    return { ok: false, value: currentInput, cursor: currentInput.length, mode: 'noop' };
  }
  const value = String(snap.value == null ? '' : snap.value);
  const len = value.length;
  let start = Number.isInteger(snap.start) ? Number(snap.start) : 0;
  let end = Number.isInteger(snap.end) ? Number(snap.end) : len;
  if (start < 0) start = 0;
  if (start > len) start = len;
  if (end < start) end = start;
  if (end > len) end = len;
  if (currentInput === value) {
    const next = currentInput.slice(0, start) + enhanced + currentInput.slice(end);
    const whole = start === 0 && end === value.length;
    return { ok: true, value: next, cursor: start + enhanced.length, mode: whole ? 'all' : 'selection' };
  }
  return { ok: true, value: enhanced, cursor: enhanced.length, mode: 'overwrite' };
}

/**
 * 增强按钮视图：空输入 disabled；请求中不禁用（aria-busy + 文案「优化中…（点此取消）」可再点取消）。
 * @param {{input?: any, busy?: any}} [p]
 * @returns {{disabled: boolean, busy: boolean, label: string, ariaBusy: string, ariaLabel: string, title: string}}
 */
export function enhanceButtonView(p) {
  const x = p || {};
  const input = String(x.input == null ? '' : x.input);
  const busy = x.busy === true;
  const hasText = input.trim().length > 0;
  return {
    disabled: !busy && !hasText,
    busy,
    label: busy ? '优化中…（点此取消）' : '✨ 增强提示词',
    ariaBusy: busy ? 'true' : 'false',
    ariaLabel: '增强提示词（只改写输入，不发送）',
    title: busy ? '正在优化提示词——再次点击取消（Esc 也可取消）' : '增强提示词（只改写输入，不发送）· ⌘/Ctrl+I',
  };
}

/**
 * 增强面板纯视图（#enhancePanel）。所有字段都由状态 + 当前输入推导：
 *   · open / busy / pill / title / status / counts；
 *   · dirty：输入已与请求快照不同 → 提示「输入已变化，可点击替换覆盖」（不自动覆盖）；
 *   · actions：apply（仅 done 可用；applied 后禁用并显示「已替换」）、retry（请求中禁用）、
 *     undo（applied 后或仍有撤销快照时可见；编辑后禁用）、close、settings（仅 no-key/no-provider 错误时可见）。
 * @param {{state?: any, input?: any}} [p]
 */
export function enhancePanelView(p) {
  const x = p || {};
  const s = x.state && typeof x.state === 'object' ? x.state : enhanceInitialState();
  const phase = ['requesting', 'done', 'applied', 'error'].includes(s.phase) ? s.phase : 'idle';
  const open = phase !== 'idle';
  const busy = phase === 'requesting';
  const input = String(x.input == null ? '' : x.input);
  const before = String(s.before || '');
  const after = String(s.after || '');
  const snap = s.snapshot;
  const snapshotValue = snap && typeof snap === 'object' && typeof snap.value === 'string' ? snap.value : null;
  // applied 之后输入框里本来就是「优化后」文本（与请求快照不同是预期结果），不算「输入已变化」；
  // 编辑后的提示由「继续编辑后不再可撤销」承担，不再提示「替换输入」（此时主按钮已禁用）。
  const dirty = phase !== 'applied' && snapshotValue != null && input !== snapshotValue;
  const undoable = !!s.undo && phase !== 'requesting';
  const hasResult = (phase === 'done' || phase === 'applied') && after.length > 0;
  const model = String(s.model || '');
  const count = (/** @type {string} */ t) => Array.from(t).length;
  let status = '';
  if (busy) status = '正在优化提示词…可再次点击「增强提示词」或按 Esc 取消。';
  else if (phase === 'error') status = String(s.error || '优化失败，请重试。');
  else if (dirty) status = '输入已变化，可点击「替换输入」覆盖当前输入（不会自动覆盖）。';
  else if (phase === 'applied') status = undoable ? '已替换输入；可点击「撤销」恢复原文。' : '已替换输入；继续编辑后不再可撤销。';
  else if (phase === 'done') {
    status = s.local
      ? `由本地模型优化${model ? '（' + model + '）' : ''}；确认后点「替换输入」；不会自动发送。`
      : `已优化${model ? '（' + model + '）' : ''}；确认后点「替换输入」；不会自动发送。`;
  }
  return {
    open,
    phase,
    busy,
    dirty,
    before,
    after,
    model,
    local: s.local === true,
    pill: busy ? '优化中…' : phase === 'error' ? '优化失败' : phase === 'applied' ? '已替换' : '✨ 已优化',
    title:
      busy
        ? '正在优化提示词 · 仅改写，不发送'
        : phase === 'error'
          ? '增强提示词失败 · 原文未改动'
          : phase === 'applied'
            ? '增强提示词结果 · 已替换输入'
            : '增强提示词结果 · 仅改写，不发送',
    status,
    counts: hasResult ? `原 ${count(before)} 字 → ${count(after)} 字` : '',
    error: phase === 'error' ? String(s.error || '优化失败，请重试。') : '',
    errorCode: phase === 'error' ? String(s.errorCode || '') : '',
    actions: {
      apply: { visible: phase !== 'error', disabled: phase !== 'done', label: phase === 'applied' ? '已替换' : '替换输入' },
      retry: { visible: true, disabled: busy, label: busy ? '优化中…' : '重新优化' },
      undo: { visible: undoable || phase === 'applied', disabled: !undoable, label: '撤销' },
      close: { visible: true, disabled: false, label: '关闭' },
      settings: {
        visible: phase === 'error' && (s.errorCode === 'no-key' || s.errorCode === 'no-provider'),
        disabled: false,
        label: '去设置填 Key',
      },
    },
  };
}

/**
 * 增强提示词状态机（纯函数，app.js 只把 DOM/网络事件翻译成 action）。
 *
 * action：
 *   { type:'start', snapshot }            → requesting（保留 undo；seq+1）
 *   { type:'success', text, model, local }→ done（仅 requesting 接受；空输出 → error empty-output）
 *   { type:'failure', error, errorCode }  → error（仅 requesting 接受）
 *   { type:'cancel' }                     → idle（仅 requesting；seq+1；保留 undo）
 *   { type:'apply', undo }                → applied（仅 done；记录撤销快照）
 *   { type:'undo' }                       → done（若有 after）或 idle；清除 undo
 *   { type:'edit' }                       → 清除 undo（applied 后保留撤销直到下次编辑）
 *   { type:'close' }                      → idle（seq+1）
 * 过期响应（seq 不匹配）由 app.js 在派发前丢弃；reducer 自身也拒绝非 requesting 的 success/failure。
 * @param {any} state
 * @param {any} action
 */
export function enhanceReduce(state, action) {
  const s = state && typeof state === 'object' ? state : enhanceInitialState();
  const a = action && typeof action === 'object' ? action : {};
  const nextSeq = (Number(s.seq) || 0) + 1;
  switch (a.type) {
    case 'start': {
      const raw = a.snapshot;
      const snap =
        raw && typeof raw === 'object'
          ? {
              value: String(raw.value == null ? '' : raw.value),
              text: String(raw.text == null ? '' : raw.text),
              start: Number.isInteger(raw.start) ? Number(raw.start) : 0,
              end: Number.isInteger(raw.end) ? Number(raw.end) : 0,
              whole: raw.whole !== false,
            }
          : { value: '', text: '', start: 0, end: 0, whole: true };
      return {
        ...s,
        phase: 'requesting',
        seq: nextSeq,
        snapshot: snap,
        before: snap.text,
        after: '',
        model: '',
        local: false,
        error: '',
        errorCode: '',
      };
    }
    case 'success': {
      if (s.phase !== 'requesting') return s; // 过期/非请求中：不得覆盖
      const text = String(a.text == null ? '' : a.text);
      if (!text) {
        return {
          ...s,
          phase: 'error',
          after: '',
          error: String(a.error || '模型返回了空结果，请重试或换一个模型'),
          errorCode: 'empty-output',
        };
      }
      return {
        ...s,
        phase: 'done',
        after: text,
        model: String(a.model || ''),
        local: a.local === true,
        error: '',
        errorCode: '',
      };
    }
    case 'failure': {
      if (s.phase !== 'requesting') return s;
      return {
        ...s,
        phase: 'error',
        after: '',
        error: String(a.error || '优化失败，请重试。'),
        errorCode: String(a.errorCode || ''),
      };
    }
    case 'cancel': {
      if (s.phase !== 'requesting') return s;
      return { ...enhanceInitialState(), seq: nextSeq, undo: s.undo || null };
    }
    case 'apply': {
      if (s.phase !== 'done' || !s.after) return s;
      const undo = a.undo && typeof a.undo === 'object' ? a.undo : s.undo || null;
      return { ...s, phase: 'applied', undo };
    }
    case 'undo': {
      if (!s.undo || s.phase === 'requesting') return s;
      if (!s.after) return { ...enhanceInitialState(), seq: nextSeq };
      return { ...s, phase: 'done', undo: null };
    }
    case 'edit': {
      if (!s.undo) return s;
      return { ...s, undo: null };
    }
    case 'close': {
      return { ...enhanceInitialState(), seq: nextSeq };
    }
    default:
      return s;
  }
}

/**
 * 应用模式固定状态 chip（v0.14.0 §6.3）：#enhanceBar 右侧。
 * 文案固定三态：
 *   · 应用模式未开启（appApi.enabled 硬总开关关闭）
 *   · 应用模式 · DeepSeek 官方（开启且接收方是 DeepSeek 应用接口）
 *   · 应用模式 · 自建网关（开启且接收方是自定义端点）
 * 点击展开说明（联网搜索 / 深度思考 / 阅读链接）与「去设置」；本轮开关只影响 tone（on/idle）。
 * @param {{enabled?: any, on?: any, model?: any, configured?: any, fellBack?: any, recipient?: any, recipientOfficial?: any, keyReady?: any}} [p]
 */
export function appModeChipView(p) {
  const x = p || {};
  const enabled = x.enabled === true;
  const on = x.on === true;
  const model = String(x.model || 'deepseek-flash');
  const recipient = String(x.recipient || 'DeepSeek 应用接口');
  const configured = String(x.configured || '');
  const fellBack = x.fellBack === true;
  const keyReady = x.keyReady !== false;
  if (!enabled) {
    return {
      state: 'off',
      on: false,
      label: '应用模式未开启',
      tone: 'muted',
      ariaLabel: '应用模式状态：未开启（点击查看说明与去设置）',
      title: '应用模式 · 未开启：可在 设置 → 运行与权限 打开总开关',
      detail:
        '当前未开启应用模式（设置 → 运行与权限 → 应用模式总开关）。开启后可在输入区用 🔍「应用模式」调用联网搜索 / 深度思考 / 阅读链接（服务端执行，一轮只 1 次请求，会产生搜索/抓取费用）。',
    };
  }
  // v0.14.0（审计 M-11）：官方/自建网关由 resolveAppGate 的 recipientOfficial（实际 origin 精确
  // 白名单比较）判定；旧调用方只传 recipient 字符串时按前缀/URL 兼容，不再用 /deepseek/ 子串。
  const official = x.recipientOfficial === true
    || (x.recipientOfficial !== false && /^DeepSeek 应用接口/.test(recipient) && !/自定义端点|自建|gateway/i.test(recipient));
  const gateway = !official;
  const label = gateway ? '应用模式 · 自建网关' : '应用模式 · DeepSeek 官方';
  const parts = [
    `应用模式·${gateway ? '自建网关' : 'DeepSeek 官方'}：联网搜索 / 深度思考 / 阅读链接由服务端执行（一轮只 1 次请求），当前${on ? '本轮已开启' : '本轮未开启'}。`,
    `实际模型：${model}${fellBack ? `（配置的 ${configured || '原模型'} 不受支持，已回落）` : ''}；数据接收方：${recipient}。`,
    keyReady ? '' : '当前缺 API Key，请先到设置填写。',
  ];
  return {
    state: gateway ? 'gateway' : 'official',
    on,
    label,
    tone: on ? 'on' : 'idle',
    ariaLabel: `应用模式状态：${label}${on ? '（本轮开）' : '（本轮关）'}——点击查看说明`,
    title: `${label} · 本轮：${on ? '开' : '关'} · 实际模型：${model}${fellBack ? '（已回落）' : ''} · 数据接收方：${recipient}${keyReady ? '' : ' · 缺 API Key'}`,
    detail: parts.filter(Boolean).join(''),
  };
}
