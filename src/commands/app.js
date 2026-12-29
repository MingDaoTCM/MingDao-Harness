// `mingdao app` 命令族（v0.8.0）：DeepSeek「应用全家桶」的 CLI 入口。
//
// 为什么单独一条命令、而不是塞进 Agent 工具循环：服务端工具（web_search / read_url）与
// 客户端工具**互斥**，两者同时声明会被上游拒绝；而这条路径的价值恰恰是「一次请求内多步完成」，
// 省掉「模型 → 工具 → 再发一次全上下文」的往返（会话越长省得越多）。
// 动作类 Agent 回合仍走 tools + OpenAI 兼容路径，`src/agent.js` 一行未改。
//
// 三个模式：
//   mingdao app "问题" [--search] [--think] [--no-url] [--file <路径>] [--json] [--out <文件>] [--voice stella|tide]
//   mingdao app --asr <音频文件>                                    只转写，不对话
//   mingdao app --tts "文本" [--voice …] [--out out.pcm]            只合成
//
// 退出码：0 = 成功；1 = 参数 / 配置 / 密钥 / 请求 / 语音 / 文件读写失败。
// **失败绝不静默 exit 0**：半截回答（流内 error）会先把已产出的正文/思考打出来，再说明原因并退非零。
//
// 零运行时依赖；网络与文件 IO 全部经 `overrides` 注入，单测不触网、不写用户目录。

import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, normalizeAppApi } from '../config.js';
import { resolveProviderConfig, resolveAppProviderConfig } from '../providers/index.js';
import {
  APP_DEFAULT_MODEL,
  TTS_SAMPLE_RATE,
  apiRoot,
  appLatestReminder,
  streamAppChat,
  uploadAppFile,
  deleteAppFile,
  transcribeAudio,
  synthesizeSpeech,
  supportsAppTools,
  withLatestReminder,
} from '../deepseek-app.js';
// v0.8.2（T06，**依赖 T01/T06 落地**）：单一模型能力解析将由 deepseek-app.js 导出
// `resolveAppModel(cfg)`（CLI / Web / 配置归一同一结论）。用命名空间引用以便在它落地前后
// 都能安全加载（ESM 对不存在的具名导入会在模块求值时报错，命名空间不会）。
import * as deepseekApp from '../deepseek-app.js';
import { recordUsage } from '../cachestats.js';
import { checkCostGuard } from '../cost-guard.js';
import {
  APP_REFUSAL_MESSAGE,
  DOC_MAX_FILES,
  appUsageRecord,
  appServerToolUseCounts,
  asrContainerOf,
  checkAsrSize,
  checkAsrAudio,
  checkDocumentsBudget,
  checkTtsBudget,
  ttsBilledChars,
} from '../app-protocol.js';
import { C, sanitizeTerminal, style } from '../ui.js';

const HELP = `用法：
  mingdao app "问题" [--search] [--think] [--no-url] [--file <路径>] [--json] [--out <文件>] [--voice stella|tide]
  mingdao app --asr <音频文件>                     只转写，不对话
  mingdao app --tts "文本" [--voice …] [--out out.pcm]  只合成（默认写 ./out.pcm）

说明：
  --search   开启服务端联网搜索（含「边想边搜」）
  --think    开启深度思考
  --no-url   关闭服务端阅读链接（默认开）
  --file     可多次；按扩展名决定 purpose：PDF/Word/PPT/图片 → rich_layout_recognition，
             其余（md/txt/csv/未知扩展名）→ user_data；上传后统一以 document(file) 块拼进最后一条
             user 消息（图片也走 document 引用）。富解析单文件 ≤100 MiB、user_data 原文件
             ≤32 MiB、最多 20 个；解析文本合计 ≤8 MiB 由服务端校验。超限在读取/上传前本地失败。
  --json     输出 {text, thinking, title, searches, citations, fetches, usage, stopReason}
  --voice    stella|tide，聊天后把正文合成裸 PCM（24kHz 单声道 16-bit 小端）
  --out      PCM 输出路径（默认 ./out.pcm）
  --asr      只转写（仅 16-bit PCM WAV / Ogg Opus，≤8 MiB、≤120 秒；WAV 采样率仅
             8000/16000/22050/24000/32000/44100/48000 Hz，单/双声道；超限本地失败）
  --tts      只合成（≤10000 计费字符：汉字 2、其它 1；请求体 ≤64 KiB；超限本地失败）

安全拒答：上游返回拒答（stop_reason=refusal）时，已流出的正文会被撤回——终端只打印固定拒答
文案、退出码非零、被撤下的正文不落盘；--json 输出 outcome:"refused" 且不含被撤回的正文。

配置（可选）：config.json 的 appApi 提供默认值（model/search/readUrl/thinking/safetyLevel/title/
maxTokens/timeoutMs/idleTimeoutMs），未配置时命令默认 search=false、readUrl=true、thinking=false、
safetyLevel=high、maxTokens=8192、timeoutMs=600000、idleTimeoutMs=60000。
输出达到上限（stop_reason=max_tokens）时，人读模式会提示「回答可能不完整」，--json 带 truncated:true。
应用模式端点只由 appApi.baseUrl（默认 https://api.deepseek.com）或 MINGDAO_APP_BASEURL 决定，
不受全局 baseUrl 影响。上传文件默认在 DeepSeek 服务端保留 1 小时，并在对话结束后删除
（appApi.cleanupFiles=false 可关闭删除；删除失败会打印含 file_id 的告警）。
未配置 API Key 时先运行 mingdao init 或 mingdao key set deepseek。`;

/**
 * 长生成的有界缓冲默认上限：4 MiB（UTF-8 字节，v0.13.0 审计 MDH-M-004）。
 *
 * 流式正文在安全复审通过前**不能**直接打到 stdout（拒答要整体撤回），所以仍先缓冲；但旧实现
 * 无上限（长回答内存无界增长、无任何反馈）。现在超限时丢弃**最早**的 delta 并置
 * `truncatedByBuffer`，最终输出「内容过长：前部已省略」+ 末尾内容；拒答/取消仍整体丢弃。
 * 可用 `MINGDAO_APP_STREAM_BUFFER_BYTES` 或 `overrides.bufferMaxBytes` 覆盖（正整数）。
 */
export const APP_STREAM_BUFFER_MAX_BYTES = 4 * 1024 * 1024;

/** 需要服务端「版面解析」的文件扩展名（PDF/Word/PPT/图片）——其余走 user_data。 */
const RICH_LAYOUT_EXTS = new Set(['pdf', 'doc', 'docx', 'ppt', 'pptx', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tiff']);

/**
 * 常见扩展名 → MIME（只影响 multipart 的 Content-Type，未知扩展名回落 octet-stream）。
 * v0.14.0（审计 M-11）：导出给 Web 应用模式（`web/app-files.js`）复用——CLI/Web 同一张表，
 * 不复制第二份口径。
 */
export const MIME_BY_EXT = /** @type {Record<string, string>} */ ({
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
});

/** 音频扩展名 → MIME（ASR 上传用）。 */
const AUDIO_MIME_BY_EXT = /** @type {Record<string, string>} */ ({
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac',
  webm: 'audio/webm',
});

/**
 * 取小写扩展名（不含点）；无扩展名返回空串。
 * @param {string} filename
 * @returns {string}
 */
export function extOf(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return ext.startsWith('.') ? ext.slice(1) : ext;
}

/**
 * 上传文件删除失败时的可见告警文案（v0.14.0 / 审计 M-11）：CLI stderr 与 Web banner 共用同一句，
 * **必须含 file_id**（用户据此手动清理或等待过期），绝不静默吞掉（H-05 口径）。
 * @param {string} fileId
 * @param {any} [error]
 * @returns {string}
 */
export function appFileCleanupWarning(fileId, error) {
  return `⚠ 上传文件清理失败（file_id=${fileId}）：${error || '未知原因'}——该文件仍保存在 DeepSeek 服务端，请手动删除或等待其过期。`;
}

/**
 * 按扩展名选 Files API 的 `purpose`。
 * 规则：PDF/Word/PPT/图片 → `rich_layout_recognition`（服务端版面解析）；其余 → `user_data`。
 * @param {string} filename
 * @returns {'rich_layout_recognition'|'user_data'}
 */
export function purposeForFile(filename) {
  return RICH_LAYOUT_EXTS.has(extOf(filename)) ? 'rich_layout_recognition' : 'user_data';
}

/**
 * 上传后用哪种内容块引用文件：**一律 `document`**（v0.8.2 / DS-16）。
 *
 * 审计 M-03：此前图片按 `{type:'image', source:{type:'file'}}` 引用，而上游 Files API 的
 * 文件引用只接受 document 块——图片会 400 或静默失效。图片仍按图片 MIME 上传（服务端做版面/视觉
 * 解析），但引用块必须是 document；具体语义由服务端按文件类型识别。
 * @param {string} filename
 * @returns {'document'}
 */
export function blockTypeForFile(filename) {
  // 保留 filename 参数（调用方/回归套件按此签名调用；判定不再依赖扩展名）。
  void filename;
  return 'document';
}

/**
 * 把 OpenAI 兼容的 baseUrl 还原成应用接口的 API 根（CLI 侧入口）。
 *
 * **单一来源**：规则必须与 `deepseek-app.js#apiRoot()` 完全一致——那里是真正拼
 * `{root}/anthropic/v1/messages` 的地方。此前这里自己实现了一遍「先剥尾部 `/v1`」，
 * 于是 `https://api.deepseek.com/anthropic/v1` 被先剥成 `.../anthropic`，apiRoot 再也认不出
 * anthropic 前缀，最终拼成 `/anthropic/anthropic/v1/messages`（404；审计 P2 PoC）。
 * 现在只做委托：两处规则永远同步，新增写法只改 apiRoot 一处即可。
 *
 * 为什么必须做：`models.js` 里 DeepSeek 预设的 baseUrl 是 `https://api.deepseek.com/v1`
 * （OpenAI 兼容层在其后拼 `/chat/completions`），而应用接口的路径是
 * `{root}/anthropic/v1/messages` 与 `{root}/v1/tools/asr`——直接拿带 `/v1` 的 baseUrl 会拼成
 * `/v1/anthropic/v1/messages`（404）。
 * @param {string} baseUrl
 * @returns {string}
 */
export function normalizeAppBaseUrl(baseUrl) {
  return apiRoot(baseUrl);
}

/**
 * 解析本次请求用的模型：`cfg.appApi.model` 有值（哪怕非法 → 归一化回落）时优先，
 * 否则用 `cfg.model`，再否则用应用接口默认模型。
 *
 * v0.8.2（T06 / DS-24）：**单一能力解析**。若 `deepseek-app.js` 已导出 `resolveAppModel(cfg)`
 * （T01/T06 落地后），直接委托它——CLI / Web / 配置归一必须对同一输入给出同一有效模型；
 * 尚未导出时，用共享能力判据 `supportsAppTools` 归一：未支持应用工具的模型（含任意
 * `deepseek-flash` 伪冒子串）一律回落 `APP_DEFAULT_MODEL`，不再把不兼容模型发上去（上游会 400）。
 * @param {any} cfg
 * @returns {string}
 */
export function resolveAppModel(cfg) {
  const single = /** @type {any} */ (deepseekApp).resolveAppModel;
  if (typeof single === 'function') return String(single(cfg));
  const raw = cfg && typeof cfg === 'object' ? cfg.appApi : undefined;
  const hasModel =
    Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw) && Object.prototype.hasOwnProperty.call(raw, 'model');
  const configured = hasModel
    ? normalizeAppApi(raw).model
    : cfg && typeof cfg === 'object' && typeof cfg.model === 'string'
      ? cfg.model.trim()
      : '';
  const model = configured || APP_DEFAULT_MODEL;
  return supportsAppTools(model) ? model : APP_DEFAULT_MODEL;
}

/**
 * CLI 侧的模型解析**结果**（含“是否发生回落”，审计 M-9）：与 Web 同源，委托
 * `deepseek-app.js#resolveAppModelInfo`；老内核无该导出时降级为“无回落信息”。
 * @param {any} cfg
 * @returns {{model: string, configured: string, fellBack: boolean}}
 */
export function resolveAppModelInfo(cfg) {
  const single = /** @type {any} */ (deepseekApp).resolveAppModelInfo;
  if (typeof single === 'function') return single(cfg);
  const model = resolveAppModel(cfg);
  return { model, configured: model, fellBack: false };
}

/**
 * 把问题与已上传文件拼成 Messages 的 `messages`。
 * 有文件时用内容块数组（text 块 + document(file) 块，**图片也是 document**，见
 * blockTypeForFile）；没有文件时保持纯字符串（与官方示例一致）。
 * @param {string} question
 * @param {Array<{type: 'document', fileId: string, name?: string}>} files
 * @returns {Array<{role: 'user', content: string|any[]}>}
 */
export function buildAppMessages(question, files) {
  const text = String(question || '').trim();
  if (!Array.isArray(files) || files.length === 0) {
    return [{ role: 'user', content: text }];
  }
  /** @type {any[]} */
  const content = [];
  if (text) content.push({ type: 'text', text });
  for (const f of files) {
    content.push({ type: f.type, source: { type: 'file', file_id: f.fileId } });
  }
  return [{ role: 'user', content }];
}

/**
 * 解析 `mingdao app` 的参数（纯函数，便于逐条钉边界）。
 *
 * 返回对象的 `error` 非空表示参数非法（调用方按用法错误退 1，不得继续发起请求）。
 * @param {any[]} argv 命令名之后的参数（`app` 本身不在内）
 * @returns {{help: boolean, error: string, question: string, search: boolean, think: boolean, readUrl: boolean, json: boolean, files: string[], out: string|null, voice: 'stella'|'tide'|null, asr: string|null, tts: string|null}}
 */
export function parseAppArgs(argv) {
  const args = Array.isArray(argv) ? argv.map((a) => String(a)) : [];
  const out = {
    help: false,
    error: '',
    question: '',
    search: false,
    think: false,
    readUrl: true,
    json: false,
    files: /** @type {string[]} */ ([]),
    out: /** @type {string|null} */ (null),
    voice: /** @type {'stella'|'tide'|null} */ (null),
    asr: /** @type {string|null} */ (null),
    tts: /** @type {string|null} */ (null),
  };
  /** @type {string[]} */
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
      out.help = true;
      continue;
    }
    const m = /^--([a-z][a-z-]*)(?:=(.*))?$/.exec(arg);
    if (!m) {
      // 单个 `-` 视为普通文本；其余 `-x` / `--x` 一律当未知参数报错（拼错不能被静默忽略）。
      if (arg.startsWith('-') && arg !== '-') {
        out.error = `未知参数：${arg}`;
        return out;
      }
      positional.push(arg);
      continue;
    }
    const flag = m[1];
    /** @param {string} name @returns {string|null} 取一个值；缺失时写 error 并返回 null */
    const takeValue = (name) => {
      if (m[2] !== undefined) return m[2];
      const next = args[i + 1];
      if (next === undefined) {
        out.error = `${name} 需要一个值`;
        return null;
      }
      i += 1;
      return String(next);
    };
    if (flag === 'search') out.search = true;
    else if (flag === 'think') out.think = true;
    else if (flag === 'no-url') out.readUrl = false;
    else if (flag === 'json') out.json = true;
    else if (flag === 'file') {
      const v = takeValue('--file');
      if (v === null) return out;
      out.files.push(v);
    } else if (flag === 'out') {
      const v = takeValue('--out');
      if (v === null) return out;
      out.out = v;
    } else if (flag === 'voice') {
      const v = takeValue('--voice');
      if (v === null) return out;
      if (v !== 'stella' && v !== 'tide') {
        out.error = `--voice 只能是 stella 或 tide（收到 ${v}）`;
        return out;
      }
      out.voice = v;
    } else if (flag === 'asr') {
      const v = takeValue('--asr');
      if (v === null) return out;
      out.asr = v;
    } else if (flag === 'tts') {
      const v = takeValue('--tts');
      if (v === null) return out;
      out.tts = v;
    } else {
      out.error = `未知参数：--${flag}`;
      return out;
    }
  }
  out.question = positional.join(' ').trim();
  return out;
}

/**
 * 一行搜索提示：`🔍 a · b（命中 N 条）`。
 * @param {{queries?: any[], kind?: string, results?: any[]}} event
 * @returns {string}
 */
export function formatSearchEvent(event) {
  const queries = Array.isArray(event?.queries) ? event.queries.map((q) => String(q)) : [];
  const results = Array.isArray(event?.results) ? event.results : [];
  const label = queries.length ? queries.join(' · ') : '（未提供查询词）';
  return `🔍 ${label}（命中 ${results.length} 条）`;
}

/**
 * 一行阅读提示（只在拿到结果帧时打，避免「发起读取」和「读取完成」各打一行）。
 * @param {{url?: string, title?: string, error?: string}} event
 * @returns {string}
 */
export function formatFetchEvent(event) {
  const target = String(event?.title || event?.url || '').trim() || '（未知地址）';
  const failed = event?.error ? `（失败：${event.error}）` : '';
  return `🌐 阅读：${target}${failed}`;
}

/**
 * 引用汇总（去重后编号）：`[1] 标题 — URL`。
 * @param {any[]} citations
 * @returns {string[]}
 */
export function formatCitationSummary(citations) {
  /** @type {string[]} */
  const lines = [];
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {any[]} */
  const uniq = [];
  for (const c of Array.isArray(citations) ? citations : []) {
    const key = `${String(c?.url || '')}\u0000${String(c?.title || '')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(c);
  }
  if (!uniq.length) return lines;
  lines.push('引用：');
  uniq.forEach((c, i) => {
    const title = String(c?.title || '').trim() || '（无标题）';
    const url = String(c?.url || '').trim();
    lines.push(`[${i + 1}] ${title}${url ? ` — ${url}` : ''}`);
  });
  return lines;
}

/**
 * 服务端标题行。
 * @param {string} title
 * @returns {string}
 */
export function formatTitleLine(title) {
  return `标题：${String(title || '').trim()}`;
}

/**
 * 把聚合结果拆成「--json 的结构化对象」+「人类可读的尾部行」。
 * `json` 的键与 `--json` 文档一致：text/thinking/title/searches/citations/fetches/usage/stopReason。
 * @param {any} result
 * @returns {{json: {text: string, thinking: string, title: string, searches: any[], citations: any[], fetches: any[], usage: any, stopReason: string}, lines: string[]}}
 */
export function formatAppResult(result) {
  const r = result && typeof result === 'object' ? result : {};
  const citations = Array.isArray(r.citations) ? r.citations : [];
  const json = {
    text: String(r.text || ''),
    thinking: String(r.thinking || ''),
    title: String(r.title || ''),
    searches: Array.isArray(r.searches) ? r.searches : [],
    citations,
    fetches: Array.isArray(r.fetches) ? r.fetches : [],
    usage: r.usage ?? null,
    stopReason: String(r.stopReason || ''),
  };
  /** @type {string[]} */
  const lines = [];
  lines.push(...formatCitationSummary(citations));
  if (json.title) lines.push(formatTitleLine(json.title));
  return { json, lines };
}

/**
 * 把流式增量渲染到指定 write（正文直接输出、思考用暗色前缀、搜索/阅读各占一行）。
 * 说明：服务端对一次搜索会先发 `server_tool_use`（无结果）再发结果块，这里把前者暂存、
 * 等后者到达时合成**一行**（命中数才有意义）；流结束时用 `flush()` 兜底打出 0 命中。
 * @param {(text: string) => void} write
 * @returns {((event: any) => void) & {flush: () => void}}
 */
export function createDeltaPrinter(write) {
  let thinkingStarted = false;
  let textStarted = false;
  let atLineStart = true;
  /** @type {{queries: string[]}|null} */
  let pendingSearch = null;
  /** @param {string} text */
  const emit = (text) => {
    if (!text) return;
    write(text);
    atLineStart = text.endsWith('\n');
  };
  const startNewLine = () => {
    if (!atLineStart) {
      write('\n');
      atLineStart = true;
    }
  };
  /** @type {((event: any) => void) & {flush: () => void}} */
  const onDelta = (event) => {
    if (!event || typeof event !== 'object') return;
    if (event.type === 'thinking') {
      const text = sanitizeTerminal(String(event.text || ''));
      if (!text) return;
      if (!thinkingStarted) {
        startNewLine();
        emit(style('思考：', C.dim));
        thinkingStarted = true;
      }
      emit(style(text, C.dim));
      return;
    }
    if (event.type === 'text') {
      const text = sanitizeTerminal(String(event.text || ''));
      if (!text) return;
      if (!textStarted) {
        if (thinkingStarted) startNewLine();
        textStarted = true;
      }
      emit(text);
      return;
    }
    if (event.type === 'search') {
      const results = Array.isArray(event.results) ? event.results : [];
      const queries = Array.isArray(event.queries) ? event.queries.map((/** @type {any} */ q) => String(q)) : [];
      if (!results.length) {
        pendingSearch = { queries };
        return;
      }
      pendingSearch = null;
      startNewLine();
      emit(`${formatSearchEvent({ queries, results })}\n`);
      return;
    }
    if (event.type === 'fetch' && event.action === 'result') {
      startNewLine();
      emit(`${formatFetchEvent(event)}\n`);
    }
    // title/usage/stop 不在这里打：标题按要求在正文后单独一行（见 formatAppResult）。
  };
  onDelta.flush = () => {
    if (!pendingSearch) return;
    startNewLine();
    emit(`${formatSearchEvent({ queries: pendingSearch.queries, results: [] })}\n`);
    pendingSearch = null;
  };
  return onDelta;
}

/**
 * 取字符串的**末尾**至多 `maxBytes` 个 UTF-8 字节（不切断多字节字符 / 代理对）。v0.13.0。
 * @param {string} text
 * @param {number} maxBytes
 * @returns {string}
 */
export function tailByBytes(text, maxBytes) {
  const s = String(text ?? '');
  const limit = Number(maxBytes);
  if (!Number.isFinite(limit) || limit <= 0) return '';
  if (Buffer.byteLength(s, 'utf8') <= limit) return s;
  let total = 0;
  let i = s.length;
  while (i > 0) {
    let j = i - 1;
    const code = s.charCodeAt(j);
    // UTF-16 代理对：低位代理前还有高位代理，作为一个码点整体计入/整体丢弃。
    if (code >= 0xdc00 && code <= 0xdfff && j > 0) j -= 1;
    const chBytes = Buffer.byteLength(s.slice(j, i), 'utf8');
    if (total + chBytes > limit) break;
    total += chBytes;
    i = j;
  }
  return s.slice(i);
}

/**
 * 有界文本缓冲（v0.13.0，MDH-M-004）：超过 `maxBytes`（UTF-8）时丢弃**最早**的已缓冲内容，
 * 并标记 `truncated` / `droppedBytes`。绝不丢掉最新内容（尾部更有信息量），也不写入 stdout。
 * @param {number} [maxBytes]
 */
export function createBoundedTextBuffer(maxBytes = APP_STREAM_BUFFER_MAX_BYTES) {
  const rawLimit = Number(maxBytes);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : APP_STREAM_BUFFER_MAX_BYTES;
  /** @type {string[]} */
  let chunks = [];
  let bytes = 0;
  let droppedBytes = 0;
  let truncated = false;
  /** @param {string} text */
  const append = (text) => {
    if (!text) return;
    let s = String(text);
    let b = Buffer.byteLength(s, 'utf8');
    if (b > limit) {
      // 单个 delta 本身超限：只保留它的末尾（同样先标记截断）。
      const keep = tailByBytes(s, limit);
      droppedBytes += b - Buffer.byteLength(keep, 'utf8');
      chunks = [];
      bytes = 0;
      s = keep;
      b = Buffer.byteLength(s, 'utf8');
      truncated = true;
    }
    chunks.push(s);
    bytes += b;
    // 超限时从最老的整块开始丢（O(1) 均摊；不切多字节字符）。
    while (bytes > limit && chunks.length > 1) {
      const head = chunks.shift();
      if (head === undefined) break;
      const hb = Buffer.byteLength(head, 'utf8');
      bytes -= hb;
      droppedBytes += hb;
      truncated = true;
    }
    if (bytes > limit && chunks.length === 1) {
      const keep = tailByBytes(/** @type {string} */ (chunks[0]), limit);
      droppedBytes += bytes - Buffer.byteLength(keep, 'utf8');
      bytes = Buffer.byteLength(keep, 'utf8');
      chunks[0] = keep;
      truncated = true;
    }
  };
  return {
    append,
    /** @returns {string} */
    text: () => chunks.join(''),
    /** 清空内容并复位截断标记（取消/拒答时整体丢弃用，调用方无需再输出）。 */
    reset: () => {
      chunks = [];
      bytes = 0;
      droppedBytes = 0;
      truncated = false;
    },
    get bytes() {
      return bytes;
    },
    get truncated() {
      return truncated;
    },
    get droppedBytes() {
      return droppedBytes;
    },
    get limit() {
      return limit;
    },
  };
}

/**
 * 长生成阶段文案（v0.13.0；只写 stderr，永不写 stdout）。
 * @param {'connecting'|'generating'|'reviewing'|'done'|'failed'|'refused'|'cancelled'} stage
 * @param {{chars?: number, elapsedMs?: number}} [info]
 * @returns {string}
 */
export function formatAppStage(stage, info = {}) {
  const chars = Number(info.chars) || 0;
  const secs = (Math.max(0, Number(info.elapsedMs) || 0) / 1000).toFixed(1);
  if (stage === 'connecting') return '… 连接中';
  if (stage === 'generating') return `… 生成中（已收 ${chars} 字符 · ${secs}s；安全复审完成后显示）`;
  if (stage === 'reviewing') return `… 安全复审中（已收 ${chars} 字符 · ${secs}s）`;
  if (stage === 'done') return `✓ 完成（已收 ${chars} 字符 · ${secs}s）`;
  if (stage === 'failed') return `✗ 失败（已收 ${chars} 字符 · ${secs}s）`;
  if (stage === 'refused') return `⛔ 已拒答：已撤回本轮生成的正文（${secs}s）`;
  if (stage === 'cancelled') return `■ 已取消（已中止请求，未输出未经复审的正文 · ${secs}s）`;
  return '';
}

/**
 * 命令依赖注入点（单测用；生产路径全部走真实实现）。
 * @typedef {Object} AppOverrides
 * @property {() => any} [loadConfig]
 * @property {(cfg: any, model: string) => any} [resolveProviderConfig]
 * @property {{write: (text: string) => void, print: (text?: string) => void}} [out]
 * @property {any} [streamAppChat]
 * @property {any} [uploadAppFile]
 * @property {any} [deleteAppFile] 清理上传文件（默认 deepseek-app.js 的 DELETE /files/{id}）
 * @property {any} [transcribeAudio]
 * @property {any} [synthesizeSpeech]
 * @property {(file: string) => any} [readFile] 注入读文件（同步/异步均可；v0.8.2 起默认实现是异步有界读）
 * @property {(file: string) => any} [statFile] 只量体积不读取（可选；缺省用 fs.promises.stat）
 * @property {(file: string, data: any) => void} [writeFile]
 * @property {(model: string, usage: any, perf?: any) => any} [recordUsage] 用量记账（默认 cache-stats）
 * @property {(model?: string) => any} [checkCostGuard] 发送前费用护栏（默认 cost-guard.js）
 * @property {any} [cfg] 直接注入配置（跳过 loadConfig）
 * @property {number} [bufferMaxBytes] 长生成有界缓冲上限（默认 APP_STREAM_BUFFER_MAX_BYTES=4 MiB）
 * @property {(text: string) => void} [stderr] 阶段提示输出（默认 process.stderr.write；仅 TTY 非 --json）
 * @property {boolean} [isTTY] 注入 TTY 判定（测试用；默认看 process.stderr.isTTY）
 * @property {AbortSignal} [signal] 外部取消信号（测试/SIGINT 注入用）
 * @property {number} [cancelGraceMs] 取消后等待传输层落地的宽限（默认 800ms，保证 <1s 返回）
 */

/** @param {any} err @returns {string} */
function describeError(err) {
  return String(/** @type {any} */ (err)?.message || err);
}

/**
 * 统一的失败出口：说明原因 + 置非零退出码（**绝不静默 exit 0**）。
 * @param {{print: (text?: string) => void}} out
 * @param {string} message
 */
function fail(out, message) {
  out.print(`[错误] ${message}`);
  process.exitCode = 1;
}

/** @param {any} data @returns {number} */
function byteLengthOf(data) {
  const n = Number(data?.byteLength);
  if (Number.isFinite(n) && n >= 0) return n;
  const len = Number(data?.length);
  return Number.isFinite(len) && len >= 0 ? len : 0;
}

/**
 * 清理本次上传到 DeepSeek Files 的文件（v0.12.6，审计 H-05）。
 *
 * 对话成功 / 失败 / 拒答 / 上传中途失败后都要删；删除失败**必须可见**（stderr 一定打印，
 * 人读模式 stdout 再打一行）且带 `file_id`，供用户手动清理——绝不静默吞掉。
 * `--json` 时 stdout 保持纯 JSON，告警只走 stderr（console.warn）。
 * @param {{ids: string[], baseUrl: string, apiKey: string, out: {print: (text?: string) => void}, json: boolean, deleteImpl?: any}} p
 * @returns {Promise<void>}
 */
async function cleanupUploadedFiles({ ids, baseUrl, apiKey, out, json, deleteImpl = deleteAppFile }) {
  for (const fileId of ids) {
    /** @type {any} */
    let r;
    try {
      r = await deleteImpl({ baseUrl, apiKey, fileId });
    } catch (err) {
      r = { ok: false, error: describeError(err) };
    }
    if (r?.ok) continue;
    const warning = appFileCleanupWarning(fileId, r?.error);
    console.warn(`[MingDao] ${warning}`);
    if (!json) out.print(style(warning, C.yellow));
  }
}

/**
 * 应用模式对话（模式 ③）的流式执行与输出：有界缓冲 / 阶段提示 / SIGINT 取消 / 成本 breakdown。
 *
 * v0.13.0 从 handleApp 抽出（审计 MDH-M-004 的实现让 handleApp 超过 500 行结构红线；纯搬移，
 * 行为等价）。输出与退出码语义全部保持：拒答撤回、取消 exit 130、--json 纯 JSON、截断提示。
 * @param {any} ctx
 * @returns {Promise<boolean>}
 */
async function runAppChatStream(ctx) {
  const {
    parsed, out, overrides, model, modelInfo, appCfg, baseUrl, apiKey, messages, thinking, search, readUrl,
    attachments, measuredFiles, recordCostUsage, speakToFile,
  } = ctx;

  // —— 长生成（v0.13.0，MDH-M-004）：有界缓冲 + TTY 阶段提示 + SIGINT 取消 ——
  // 流式正文在安全复审通过前**不能**直接打到 stdout（拒答要整体撤回），所以仍先进本地缓冲；
  // 但现在是**有界**的：超过上限丢弃最早的 delta 并标 truncatedByBuffer（见 createBoundedTextBuffer）。
  const bufferLimitRaw = Number(overrides.bufferMaxBytes ?? process.env.MINGDAO_APP_STREAM_BUFFER_BYTES);
  const bufferMaxBytes = Number.isFinite(bufferLimitRaw) && bufferLimitRaw > 0 ? Math.floor(bufferLimitRaw) : APP_STREAM_BUFFER_MAX_BYTES;
  const buffer = createBoundedTextBuffer(bufferMaxBytes);
  /** @param {string} text */
  const bufferWrite = (text) => {
    buffer.append(text);
  };

  // 阶段提示只写 stderr；只在 TTY 且非 --json 时输出（非 TTY / --json 的 stdout 保持纯净契约）。
  const stderrWrite = overrides.stderr || ((/** @type {string} */ text) => process.stderr.write(text));
  const progressOn = !parsed.json && (overrides.isTTY !== undefined ? overrides.isTTY === true : Boolean(process.stderr.isTTY));
  let receivedChars = 0;
  let stage = '';
  let lastStageAt = 0;
  const requestStartAt = Date.now();
  /**
   * @param {'connecting'|'generating'|'reviewing'|'done'|'failed'|'refused'|'cancelled'} next
   * @param {{force?: boolean}} [opts]
   */
  const reportStage = (next, opts = {}) => {
    if (!progressOn) return;
    const now = Date.now();
    // 生成中：首帧立即打，之后最多 1 秒一次（长流不刷屏）；其余阶段变化立即打。
    if (next === 'generating' && stage === 'generating' && !opts.force && now - lastStageAt < 1000) return;
    if (next === stage && !opts.force) return;
    const line = formatAppStage(next, { chars: receivedChars, elapsedMs: now - requestStartAt });
    if (!line) return;
    stage = next;
    lastStageAt = now;
    stderrWrite(`[MingDao] ${line}\n`);
  };
  const deltaPrinter = parsed.json ? null : createDeltaPrinter(bufferWrite);
  /** @type {((event: any) => void)|undefined} */
  const onDelta = deltaPrinter
    ? (event) => {
        if (event && typeof event === 'object') {
          if ((event.type === 'text' || event.type === 'thinking') && event.text) receivedChars += String(event.text).length;
          if (event.type === 'text' || event.type === 'thinking' || event.type === 'search' || event.type === 'fetch' || event.type === 'citation') reportStage('generating');
          else if (event.type === 'stop') reportStage('reviewing', { force: true });
        }
        deltaPrinter(event);
      }
    : undefined;
  // 输出缓冲（仅非拒答/非取消路径）：超限时先提示「前部已省略」，再打保留的末尾。
  const emitBuffered = () => {
    const text = buffer.text();
    const truncatedByBuffer = buffer.truncated;
    const omittedBytes = buffer.droppedBytes;
    if (truncatedByBuffer && text && !parsed.json) {
      out.print(style(`⚠ 内容过长：前部已省略（${omittedBytes} 字节，缓冲上限 ${buffer.limit} 字节），以下为末尾内容。`, C.yellow));
    }
    if (text) out.write(text);
    return { text, truncatedByBuffer, omittedBytes };
  };
  /** @param {any} res @returns {any} */
  const chatCostExtra = (res) => ({
    model,
    // 与 cachestats 的 token 计价同一峰谷锚点（requestStartAt），避免 breakdown 与 entry.cost 漂移。
    date: new Date(requestStartAt),
    serverToolUse: appServerToolUseCounts(res),
    // 文件解析按页计费：富解析文件（PDF/Office/图片）的页数 API 拿不到 → null（未知）；
    // 只有 user_data（纯文本/表格/电子书，不计页费）或没带文件 → 0（已知 0 元）。
    filePages: measuredFiles.some((/** @type {any} */ entry) => purposeForFile(entry.file) === 'rich_layout_recognition') ? null : 0,
  });

  reportStage('connecting');

  // —— 取消（SIGINT，v0.13.0）：abort 请求；未复审正文全部丢弃；1s 内返回（宽限 800ms）——
  const ac = new AbortController();
  let cancelled = false;
  const onSigint = () => {
    if (cancelled) return;
    cancelled = true;
    try { ac.abort(); } catch {}
  };
  const externalSignal = overrides.signal;
  const onExternalAbort = () => onSigint();
  if (externalSignal) {
    if (externalSignal.aborted) onSigint();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  process.on('SIGINT', onSigint);

  /** @type {any} */
  let result;
  const graceRaw = Number(overrides.cancelGraceMs);
  const graceMs = Number.isFinite(graceRaw) && graceRaw >= 0 ? graceRaw : 800;
  /** @type {any} */
  const cancelledResult = { ok: false, outcome: 'cancelled', error: '已取消（Ctrl+C）', text: '', thinking: '', title: '', searches: [], citations: [], fetches: [], usage: null, stopReason: '' };
  /** @type {ReturnType<typeof setTimeout>|null} */
  let cancelTimer = null;
  try {
    const chatPromise = Promise.resolve().then(() =>
      (overrides.streamAppChat || streamAppChat)({
        baseUrl,
        apiKey,
        model,
        messages,
        thinking,
        search,
        readUrl,
        safetyLevel: appCfg.safetyLevel,
        title: appCfg.title,
        // v0.14.0（M-01）：默认下发 max_tokens（appApi.maxTokens，默认 8192）。
        maxTokens: appCfg.maxTokens,
        // v0.14.0（M-02）：总超时与流空闲超时（appApi 可配；空闲 abort 错误可读）。
        timeoutMs: appCfg.timeoutMs,
        idleTimeoutMs: appCfg.idleTimeoutMs,
        hasFiles: attachments.length > 0,
        onDelta,
        signal: ac.signal,
      }),
    );
    // 取消后最多等 graceMs 让传输层落地（真 fetch abort 通常毫秒级）；超时直接按取消收尾，保证 <1s。
    const cancelFallback = new Promise((resolve) => {
      const settle = () => {
        // 不能 unref：传输层若忽略 abort 且无其它 handle，未 ref 的定时器会让事件循环提前退出。
        cancelTimer = setTimeout(() => resolve(cancelledResult), graceMs);
      };
      if (ac.signal.aborted) settle();
      else ac.signal.addEventListener('abort', settle, { once: true });
    });
    result = await Promise.race([chatPromise, cancelFallback]);
  } catch (err) {
    process.removeListener('SIGINT', onSigint);
    externalSignal?.removeEventListener?.('abort', onExternalAbort);
    if (cancelled) {
      buffer.reset();
      reportStage('cancelled');
      if (parsed.json) out.print(JSON.stringify({ ok: false, outcome: 'cancelled', error: '已取消（Ctrl+C）' }, null, 2));
      else out.print(style('已取消：请求已中止，未输出未经安全复审的正文。', C.yellow));
      process.exitCode = 130;
      return true;
    }
    emitBuffered();
    if (parsed.json) out.print(JSON.stringify({ ok: false, error: `应用接口调用失败：${describeError(err)}` }, null, 2));
    else fail(out, `应用接口调用失败：${describeError(err)}`);
    return true;
  } finally {
    process.removeListener('SIGINT', onSigint);
    externalSignal?.removeEventListener?.('abort', onExternalAbort);
    if (cancelTimer) {
      clearTimeout(cancelTimer);
      cancelTimer = null;
    }
  }
  if (deltaPrinter) deltaPrinter.flush();

  // —— 取消终态：绝不输出未通过安全复审的缓冲正文；非零退出（130）——
  if (cancelled || result?.outcome === 'cancelled') {
    const cancelRes = result || cancelledResult;
    // 上游可能已计费：有 usage 就照常入账（缺 usage 则 usageUnknown，未知 ≠ 0）。
    recordCostUsage(cancelRes?.usage, requestStartAt, chatCostExtra(cancelRes));
    buffer.reset();
    reportStage('cancelled');
    if (parsed.json) out.print(JSON.stringify({ ok: false, outcome: 'cancelled', error: '已取消（Ctrl+C）' }, null, 2));
    else out.print(style('已取消：请求已中止，未输出未经安全复审的正文。', C.yellow));
    process.exitCode = 130;
    return true;
  }
  // 生成已结束：若流内没有 stop 事件，这里补一次「安全复审中」阶段。
  reportStage('reviewing');
  // 用量入账（成功/拒答/流内失败都记：上游可能已经计费；记账失败只 warn）。
  // v0.13.0（H-03）：带 tool 计数/文件页数 → perf.costBreakdown（token + 工具成本明细）。
  recordCostUsage(result?.usage, requestStartAt, chatCostExtra(result));
  // 审计 M-9：--json 不能打印提示行（会破坏机器可读），回落信息作为字段返回（只在真回落时出现，
  // 未回落时 JSON 形状与旧版完全一致）。
  const fallbackJson = modelInfo.fellBack ? { model, fellBackFrom: modelInfo.configured } : {};

  // —— 拒答（T02）：撤回已流出的正文，只打印固定安全拒答文案，退出码非零 ——
  const refused = result?.outcome === 'refused' || result?.stopReason === 'refusal' || result?.refused === true;
  if (refused) {
    buffer.reset(); // 被撤下的正文/思考不得出现在终端
    reportStage('refused');
    if (parsed.json) {
      // 机器可读终态：含 outcome:'refused'，**不含**被拒答的 text/thinking。
      out.print(
        JSON.stringify(
          {
            ok: false,
            outcome: 'refused',
            error: String(result?.error || APP_REFUSAL_MESSAGE),
            stopReason: 'refusal',
            ...fallbackJson,
            usage: result?.usage ?? null,
          },
          null,
          2,
        ),
      );
    } else {
      out.print(APP_REFUSAL_MESSAGE);
    }
    process.exitCode = 1;
    return true;
  }

  // 非拒答：一次性写出缓冲内容（含半截正文），再走既有成功/失败输出。
  const emitted = emitBuffered();
  const outputOpen = emitted.text.length > 0 && !emitted.text.endsWith('\n');
  const truncatedJson = emitted.truncatedByBuffer ? { truncatedByBuffer: true, omittedBytes: emitted.omittedBytes } : {};

  const ok = result?.ok === true;
  const shaped = formatAppResult(result || {});
  // v0.14.0（M-01）：`stop_reason='max_tokens'` 仍是成功（正文可读），但必须明确提示可能不完整；
  // `--json` 只在截断时追加 `truncated:true`（正常输出保持既有 8 字段形状不变）。
  const truncatedByLength = ok && (result?.truncatedByLength === true || result?.stopReason === 'max_tokens');
  if (parsed.json) {
    if (ok) {
      out.print(JSON.stringify({ ...shaped.json, ...fallbackJson, ...truncatedJson, ...(truncatedByLength ? { truncated: true } : {}) }, null, 2));
    } else {
      out.print(
        JSON.stringify(
          {
            ok: false,
            error: String(result?.error || '应用接口失败'),
            text: shaped.json.text,
            thinking: shaped.json.thinking,
            title: shaped.json.title,
            stopReason: shaped.json.stopReason,
            // 传输层的机器可读终态（T01：truncated/failed）；旧实现没有该字段时不硬塞。
            ...(result?.outcome ? { outcome: String(result.outcome) } : {}),
            ...fallbackJson,
            ...truncatedJson,
          },
          null,
          2
        )
      );
    }
  } else {
    if (outputOpen) out.write('\n');
    for (const line of shaped.lines) out.print(line);
    if (truncatedByLength) out.print(style('⚠ 达到输出上限（max_tokens），回答可能不完整。', C.yellow));
  }

  // 流内 error / 上游拒绝：已产出的正文与思考已经打出来了（半截回答要让用户看见），
  // 这里只补充原因并按非零退出；绝不能因为「有部分正文」就当成功。
  if (!ok) {
    reportStage('failed');
    if (parsed.json) {
      // --json 已输出纯 JSON（含 ok:false/error/outcome）；绝不再追加 `[错误]` 行污染契约。
      process.exitCode = 1;
    } else {
      fail(out, `应用接口失败：${String(result?.error || '未知错误')}`);
    }
    return true;
  }

  // —— 可选：聊天后把正文合成 PCM（--voice 但没给 --tts 时） ——
  if (parsed.voice) {
    const spoke = await speakToFile(shaped.json.text);
    if (!spoke) {
      reportStage('failed');
      return true;
    }
  }
  reportStage('done');
  process.exitCode = 0;
  return true;
}

/**
 * `mingdao app` 命令入口。
 * @param {string} cmd 分发到的命令名（不是 `app` 时返回 false，按普通提问继续）
 * @param {any[]} args 命令名之后的参数
 * @param {AppOverrides} [overrides] 依赖注入（单测用；省略即真实网络/文件系统）
 * @returns {Promise<boolean>} true = 已处理
 */
export async function handleApp(cmd, args, overrides = {}) {
  if (cmd !== 'app') return false;
  const out =
    overrides.out || {
      /** @param {string} text */
      write: (text) => process.stdout.write(text),
      /** @param {string} [text] */
      print: (text = '') => process.stdout.write(`${text}\n`),
    };
  const parsed = parseAppArgs(Array.isArray(args) ? args : []);
  if (parsed.help) {
    out.print(HELP);
    process.exitCode = 0;
    return true;
  }
  if (parsed.error) {
    fail(out, parsed.error);
    return true;
  }

  // —— 配置与凭证 ——
  /** @type {any} */
  let cfg;
  try {
    cfg = overrides.cfg !== undefined ? overrides.cfg : (overrides.loadConfig || loadConfig)() || {};
  } catch (err) {
    fail(out, `读取配置失败：${describeError(err)}`);
    return true;
  }
  const appCfg = normalizeAppApi(cfg?.appApi);
  // 审计 M-9（v0.11.1）：回落 flash 不能静默——拿回落事实，稍后给用户一行可见提示
  // （--json 模式不能往 stdout 打提示行，改为在 JSON 里带 model/fellBackFrom）。
  const modelInfo = resolveAppModelInfo(cfg);
  const model = modelInfo.model;
  const resolveConfig = overrides.resolveProviderConfig || resolveProviderConfig;
  /** @type {any} */
  let appProvider;
  try {
    // v0.12.6（审计 H-03）：应用模式端点只由 appApi.baseUrl / MINGDAO_APP_BASEURL / 官方默认根决定；
    // 全局 cfg.baseUrl（如 openai）不再参与。origin 不在允许列表 → fail-closed、零网络。
    appProvider = resolveAppProviderConfig(cfg, { model, resolveProviderConfig: resolveConfig });
  } catch (err) {
    fail(out, `解析服务商配置失败：${describeError(err)}`);
    return true;
  }
  if (!appProvider?.ok) {
    fail(out, String(appProvider?.error || '应用接口端点校验失败（fail-closed，未发送请求）'));
    return true;
  }
  const baseUrl = normalizeAppBaseUrl(appProvider.baseUrl);
  const apiKey = String(appProvider.apiKey || '');
  if (!apiKey) {
    out.print(style('未找到 API Key：应用全家桶接口需要鉴权（x-api-key / Bearer）。', C.red));
    out.print('  · 运行 mingdao key set deepseek 保存密钥，或');
    out.print('  · 运行 mingdao init 重新配置，或');
    out.print(`  · 设置环境变量 ${appProvider.envHint || 'DEEPSEEK_API_KEY'}（或 MINGDAO_API_KEY）。`);
    process.exitCode = 1;
    return true;
  }
  if (!baseUrl) {
    fail(out, '缺少 API 地址（baseUrl）：请运行 mingdao init 重新配置。');
    return true;
  }
  // 审计 M-9：回落一行可见提示（--json 的可见性放到 JSON 字段，避免污染机器可读 stdout）。
  if (modelInfo.fellBack && !parsed.json) {
    out.print(
      style(
        `提示：应用模式仅支持 ${APP_DEFAULT_MODEL}（服务端工具要求），本次已从 ${modelInfo.configured} 回落。`,
        C.dim,
      ),
    );
  }

  // v0.8.2（T05）：文件 IO 一律异步；默认实现不再 `readFileSync` 整文件读。
  // 预算校验先于读取/上传（见下面的 measureFile + checkDocumentsBudget/checkAsrSize）。
  const readFile = overrides.readFile;
  const writeFile = overrides.writeFile || ((/** @type {string} */ file, /** @type {any} */ data) => fs.writeFileSync(file, data));
  const recordUsageFn = overrides.recordUsage || recordUsage;
  const costGuardFn = overrides.checkCostGuard || checkCostGuard;

  /**
   * 量一个文件的体积（**不整读**）：生产路径用 `fs.promises.stat`；注入 `readFile` 时只能先
   * 拿到字节再量（测试用虚拟字节/小夹具），但此时仍保证「转换/上传之前」失败。
   * @param {string} file
   * @returns {Promise<{bytes: number, data?: any}>}
   */
  const measureFile = async (file) => {
    if (typeof overrides.statFile === 'function') {
      const st = await overrides.statFile(file);
      const size = typeof st === 'number' ? st : Number(st?.size);
      return { bytes: Number.isFinite(size) ? size : 0 };
    }
    if (readFile) {
      const data = await readFile(file);
      return { bytes: byteLengthOf(data), data };
    }
    const st = await fs.promises.stat(file);
    return { bytes: Number(st.size) };
  };

  /**
   * 异步取字节（注入 readFile 时复用 measureFile 已取到的数据，避免重复读）。
   * @param {string} file
   * @param {{data?: any}} [measured]
   * @returns {Promise<any>}
   */
  const readBytesOf = async (file, measured) => {
    if (measured && measured.data !== undefined) return measured.data;
    if (readFile) return await readFile(file);
    return await fs.promises.readFile(file);
  };

  /**
   * 发送前的费用护栏（与 Agent 路径同一判据）：日上限超限 → 本地拒绝并说明，零网络调用。
   * 护栏读失败/未配置时返回 null（放行）——护栏不得成为命令的新单点故障。
   * @returns {boolean} true = 已拦截（调用方直接结束）
   */
  const blockedByCostGuard = () => {
    try {
      const guard = costGuardFn(model);
      // 超限即拒绝（`block` 档直接拦；`downgrade` 档在应用模式无法降级——服务端工具只在
      // flash 家族可用，换模型会 400——同样按拒绝处理并说明）。
      if (guard && (guard.blocked || guard.downgrade)) {
        const base = String(guard.message || '今日费用已达上限，已暂停执行。');
        fail(out, guard.downgrade ? `${base}（应用模式不支持自动降级，本次请求已拒绝。）` : base);
        return true;
      }
      // 非阻断提示（warn 线/无价格数据/用量未知）写 stderr：--json 的 stdout 必须仍是纯 JSON。
      if (guard && guard.message) console.warn(`[MingDao] ${guard.message}`);
    } catch (err) {
      console.warn(`[MingDao] 费用护栏检查失败（忽略，继续）：${describeError(err)}`);
    }
    return false;
  };

  /**
   * 用量入账（cache-stats）：应用接口的 usage 是 Anthropic 字段，先归一成 prompt/completion。
   * **记账失败只 warn**——不得吞掉已经产出的回答，也不得把成功改成失败。
   *
   * 审计 P1（v0.11.0 patch）：`usage == null`（服务端没回用量）此前直接 return，这次真实调用
   * 在账本里**完全不存在**——日费用护栏既看不到金额也看不到「用量未知」信号（静默失明）。
   * 现在照样落一条记录：`usageUnknown: true`（cachestats 支持该字段，todayCost 会汇总成
   * 「今日 N 次用量未知」），金额记 null——「未知 ≠ 0」，绝不假装没花钱。
   * @param {any} usage
   * @param {number} requestStartAt
   * @param {{model?: string, serverToolUse?: {searchRequests?: any, fetchRequests?: any}|null, filePages?: number|null, asrSeconds?: number|null, ttsBilledChars?: number|null, tokenUsageApplicable?: boolean, date?: Date, prices?: any}|null} [extra] 成本 breakdown 额外输入（v0.13.0 H-03）
   */
  const recordCostUsage = (usage, requestStartAt, extra = null) => {
    // v0.12.6（MDH-M-003）：与 Web 共用 appUsageRecord——缺 usage / 空对象 / 部分字段统一
    // usageUnknown:true（金额未知，不是 0）；完整 usage 仍按原口径计价。
    // v0.13.0（H-03）：extra 传入 → 同时产出 perf.costBreakdown（token + 工具成本明细）。
    const rec = appUsageRecord(usage, requestStartAt, extra);
    try {
      const written = recordUsageFn(model, rec.usage, rec.perf);
      if (written && written.ok === false) {
        console.warn(`[MingDao] 应用模式用量记账失败（不影响输出）：${written.error || '未知原因'}`);
      }
    } catch (err) {
      console.warn(`[MingDao] 应用模式用量记账失败（不影响输出）：${describeError(err)}`);
    }
  };

  /**
   * 合成语音并写入 PCM 文件。
   * v0.8.2（T05）：文本/请求体预算在**合成请求之前**本地校验（超限零网络调用）。
   * @param {string} text
   * @returns {Promise<{target: string, bytes: number}|null>} 成功返回写入路径与字节数
   */
  const speakToFile = async (text) => {
    const budget = checkTtsBudget(text, { voice: parsed.voice || 'stella' });
    if (!budget.ok) {
      fail(out, budget.error);
      return null;
    }
    const target = parsed.out || './out.pcm';
    const ttsStartedAt = Date.now();
    /** @type {any} */
    let r;
    try {
      r = await (overrides.synthesizeSpeech || synthesizeSpeech)({
        baseUrl,
        apiKey,
        text,
        voice: parsed.voice || 'stella',
      });
    } catch (err) {
      fail(out, `语音合成失败：${describeError(err)}`);
      return null;
    }
    if (!r?.ok || !r?.pcm) {
      fail(out, `语音合成失败：${r?.error || '未返回音频数据'}`);
      return null;
    }
    // v0.13.0（H-03）：TTS 按计费字符收费（汉字 2、其它 1）——此前写了 PCM 却**没有任何费用记录**。
    // 优先用 deepseek-app 返回的 billedChars；注入的假实现没给就按同一 ttsBilledChars() 现算。
    const ttsBilled = Number.isFinite(Number(r.billedChars)) ? Number(r.billedChars) : ttsBilledChars(text);
    recordCostUsage(null, ttsStartedAt, {
      model,
      ttsBilledChars: ttsBilled,
      tokenUsageApplicable: false,
      filePages: 0,
    });
    try {
      writeFile(target, r.pcm);
    } catch (err) {
      fail(out, `写入 ${target} 失败：${describeError(err)}`);
      return null;
    }
    if (!parsed.json) {
      out.print(`✓ 已写入 ${target}（裸 PCM ${TTS_SAMPLE_RATE}Hz 单声道 16-bit 小端）`);
    }
    return { target, bytes: r.pcm.length };
  };

  // —— 模式 ①：--asr 只转写，不对话 ——
  if (parsed.asr) {
    const audioName = path.basename(parsed.asr);
    // 先看容器：不支持的扩展名在读文件/上传之前就失败（DS-17：零网络、零读取）。
    if (!asrContainerOf(parsed.asr)) {
      fail(
        out,
        `不支持的音频格式（${audioName}）：DeepSeek ASR 只接受 16-bit PCM WAV（.wav）或 Ogg Opus（.ogg/.opus）——本次未读取文件、未发起转写请求。`,
      );
      return true;
    }
    if (blockedByCostGuard()) return true;
    /** @type {{bytes: number, data?: any}} */
    let measured;
    try {
      measured = await measureFile(parsed.asr);
    } catch (err) {
      fail(out, `读取文件失败（${parsed.asr}）：${describeError(err)}`);
      return true;
    }
    const sizeCheck = checkAsrSize(measured.bytes, audioName);
    if (!sizeCheck.ok) {
      fail(out, sizeCheck.error);
      return true;
    }
    /** @type {any} */
    let audio;
    try {
      audio = await readBytesOf(parsed.asr, measured);
    } catch (err) {
      fail(out, `读取文件失败（${parsed.asr}）：${describeError(err)}`);
      return true;
    }
    const bytesView = audio instanceof Uint8Array ? audio : new Uint8Array(audio);
    // 扩展名之外还要验证实际编码与时长（DS-18/DS-19 的时长断言就钉在这里）。
    const audioCheck = checkAsrAudio(parsed.asr, bytesView);
    if (!audioCheck.ok) {
      fail(out, audioCheck.error);
      return true;
    }
    const startedAt = Date.now();
    /** @type {any} */
    let r;
    try {
      r = await (overrides.transcribeAudio || transcribeAudio)({
        baseUrl,
        apiKey,
        audio: bytesView,
        filename: audioName,
        mime: AUDIO_MIME_BY_EXT[extOf(parsed.asr)] || 'application/octet-stream',
      });
    } catch (err) {
      fail(out, `语音转写失败：${describeError(err)}`);
      return true;
    }
    // v0.14.0（审计 L-02）：ASR 失败**不写成本记录**（与 TTS 一致）——此前在判 r?.ok 前就记账，
    // 失败时 durationMs 缺失 → 写出一条 usageUnknown/未完整计价记录，污染「今日未完整计价次数」。
    // 若将来确认官方失败也计费，应改成 perf.failed:true 且不计入未完整计价，而不是现在这样混记。
    if (!r?.ok) {
      fail(out, `语音转写失败：${r?.error || '未知错误'}`);
      return true;
    }
    // v0.13.0（H-03）：ASR 按秒计费（不足 1 秒进 1）；保留官方 duration_ms 并接进 breakdown。
    // 没有 token 用量是 ASR 的常态（不是「用量未知」）；成功但 duration_ms 缺失时才标 unknown。
    const asrDurationRaw = Number(r?.durationMs ?? r?.duration_ms);
    const asrSeconds = Number.isFinite(asrDurationRaw) && asrDurationRaw >= 0 ? Math.ceil(asrDurationRaw / 1000) : null;
    recordCostUsage(r?.usage, startedAt, {
      model,
      asrSeconds,
      tokenUsageApplicable: false,
      filePages: 0,
    });
    const text = String(r.text || '');
    if (parsed.json) out.print(JSON.stringify({ text }, null, 2));
    else out.print(text);
    process.exitCode = 0;
    return true;
  }

  // —— 模式 ②：--tts 只合成，不对话 ——
  if (parsed.tts !== null) {
    if (blockedByCostGuard()) return true;
    const spoke = await speakToFile(parsed.tts);
    if (!spoke) return true;
    if (parsed.json) {
      out.print(JSON.stringify({ ok: true, out: spoke.target, bytes: spoke.bytes, sampleRate: TTS_SAMPLE_RATE }, null, 2));
    }
    process.exitCode = 0;
    return true;
  }

  // —— 模式 ③：对话（--file 可带多个文件） ——
  if (!parsed.question) {
    fail(out, '缺少问题。用法：mingdao app "问题" [--search] [--think] [--file <路径>]（--help 查看完整用法）');
    return true;
  }
  if (blockedByCostGuard()) return true;

  // 数量预算先于一切文件 IO（DS-21：超过 20 个时连读都不读）。
  if (parsed.files.length > DOC_MAX_FILES) {
    const docCount = checkDocumentsBudget(parsed.files.map((file) => ({ name: path.basename(file), bytes: 0, purpose: purposeForFile(file) })));
    fail(out, docCount.ok ? `附件数量 ${parsed.files.length} 个超过上限 ${DOC_MAX_FILES} 个。` : docCount.error);
    return true;
  }

  /**
   * ① 先只量体积（不读正文/不上传），任何超限都在这里失败——
   *    「读文件/上传之前」的本地预算（DS-21 数量 20 / DS-22 富解析单文件 100 MiB /
   *    user_data 原文件 32 MiB；**不再**按原始文件合计 32 MiB 设伪闸）。
   * @type {Array<{file: string, bytes: number, data?: any}>}
   */
  const measuredFiles = [];
  for (const file of parsed.files) {
    try {
      measuredFiles.push({ file, ...(await measureFile(file)) });
    } catch (err) {
      fail(out, `读取文件失败（${file}）：${describeError(err)}`);
      return true;
    }
  }
  const docBudget = checkDocumentsBudget(
    measuredFiles.map((entry) => ({ name: path.basename(entry.file), bytes: entry.bytes, purpose: purposeForFile(entry.file) })),
  );
  if (!docBudget.ok) {
    fail(out, docBudget.error);
    return true;
  }

  // v0.12.6（审计 H-05）：本次上传的 file_id 统一在 finally 清理（成功/失败/拒答/中途失败都覆盖）。
  /** @type {string[]} */
  const uploadedFileIds = [];
  const cleanupFiles = () =>
    appCfg.cleanupFiles === false
      ? Promise.resolve()
      : cleanupUploadedFiles({ ids: uploadedFileIds, baseUrl, apiKey, out, json: parsed.json, deleteImpl: overrides.deleteAppFile || deleteAppFile });
  try {
  /** @type {Array<{type: 'document', fileId: string, name: string}>} */
  const attachments = [];
  for (const entry of measuredFiles) {
    /** @type {any} */
    let data;
    try {
      data = await readBytesOf(entry.file, entry);
    } catch (err) {
      fail(out, `读取文件失败（${entry.file}）：${describeError(err)}`);
      return true;
    }
    const filename = path.basename(entry.file);
    const purpose = purposeForFile(entry.file);
    /** @type {any} */
    let r;
    try {
      r = await (overrides.uploadAppFile || uploadAppFile)({
        baseUrl,
        apiKey,
        data,
        filename,
        purpose,
        mime: MIME_BY_EXT[extOf(entry.file)] || 'application/octet-stream',
        // v0.12.6（审计 H-05）：默认 1 小时过期（appApi.fileExpiresSeconds 可配，非法值归一为 3600）。
        expiresAfterSeconds: appCfg.fileExpiresSeconds,
      });
    } catch (err) {
      fail(out, `文件上传失败（${entry.file}）：${describeError(err)}`);
      return true;
    }
    if (!r?.ok || !r?.fileId) {
      fail(out, `文件上传失败（${entry.file}）：${r?.error || '未返回 file_id'}`);
      return true;
    }
    attachments.push({ type: blockTypeForFile(entry.file), fileId: String(r.fileId), name: filename });
    uploadedFileIds.push(String(r.fileId));
    if (!parsed.json) {
      out.print(style(`📎 已上传 ${filename}（purpose=${purpose}，file_id=${r.fileId}）`, C.dim));
    }
  }

  // 审计 H-4（v0.11.1）：官方 latest_reminder 是**一条独立消息**（不是 system 前缀），必须紧贴
  // 它所属的 user 消息之前；`withLatestReminder` 幂等注入（日期本地时区、地点取 MINGDAO_APP_LOCATION）。
  // v0.12.1：platform 只接受 App/Web；CLI 调的是应用接口，按 App 上报（真机事故后实测 App/Web 均 200）。
  const messages = withLatestReminder(buildAppMessages(parsed.question, attachments), appLatestReminder({ channel: 'App' }));
  // 配置提供默认值，命令开关只能「开」（--search/--think）或「关」（--no-url）——
  // 未配置 appApi 时归一化结果与命令文档默认值一致（search=false / readUrl=true / thinking=false）。
  const search = parsed.search || appCfg.search;
  const thinking = parsed.think || appCfg.thinking;
  const readUrl = parsed.readUrl && appCfg.readUrl;

  // —— 模式 ③ 的流式执行/输出（v0.13.0 抽成独立函数，H-03 成本 breakdown + MDH-M-004 缓冲/阶段/取消）——
  return await runAppChatStream({
    parsed, out, overrides, model, modelInfo, appCfg, baseUrl, apiKey, messages, thinking, search, readUrl,
    attachments, measuredFiles, recordCostUsage, speakToFile,
  });
  } finally {
    await cleanupFiles();
  }
}
