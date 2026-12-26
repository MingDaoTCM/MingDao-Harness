// v0.8.2（T02/T05/T06 接线层）：DeepSeek「应用全家桶」的**本地协议常量与预算校验器**。
//
// 为什么单独一层：附件/语音的预算（数量、体积、时长、字符数）与拒答文案必须**只有一份**——
// 审计 M-03/M-04 的根因就是「CLI 一套、别处一套」的漂移规则；发请求前的本地失败也要求
// 「零网络调用」，所以校验器必须是**无 IO 的纯函数**（调用方先量体积/读头，再决定是否发网络）。
//
// 规则出处（v0.12.6 对齐官方 Files API / File Parsing / ASR / TTS 文档）：
//   · Files API：富解析文档单文件 100 MiB；`user_data` 原文件单文件 32 MiB；单请求最多 20 个文档；
//     「解析文本合计 8 MiB」由**服务端**校验（本地拿不到解析结果，不做伪协议闸）；
//   · ASR：仅 16-bit PCM WAV 或 Ogg Opus，最大 8 MiB、最长 120 秒；WAV 采样率只允许
//     8000/16000/22050/24000/32000/44100/48000 Hz，声道只允许 1 或 2；
//   · TTS：最多 10000 **计费字符**（汉字 2、其它 1，按 Unicode 码点）、请求体最大 64 KiB。
//
// 零第三方运行时依赖；本模块不发网络。（v0.13.0 起 import pricing.js 以产出成本 breakdown，
// 那是纯计算模块——价格覆盖的配置读取在 pricing.js 内部完成。）

import { buildAppCostBreakdown } from './pricing.js';

/**
 * 安全拒答的**固定文案**（CLI / Web / 前端三处共用同一份，不夹带任何被撤下的正文）。
 *
 * T02 口径：`stop_reason:'refusal'` 是「拒答」终态——已经流出的正文必须撤回，
 * 界面/终端只显示这段固定说明，绝不显示原正文。
 * @type {string}
 */
export const APP_REFUSAL_MESSAGE =
  'DeepSeek 安全策略已拒答并撤回了这次生成：本轮已产出的正文不再显示，也不会写入会话。请修改问题或材料后重试（本次调用不计为成功）。';

/** 单次请求最多可带的文档数（Files API 引用块）。 */
export const DOC_MAX_FILES = 20;
/** 富解析文档（PDF/Word/PPT/图片）单文件体积上限：100 MiB。 */
export const DOC_MAX_BYTES = 100 * 1024 * 1024;
/** `user_data`（纯文本/表格/电子书等不解析的原文件）单文件体积上限：32 MiB。 */
export const DOC_USER_DATA_MAX_BYTES = 32 * 1024 * 1024;
/**
 * 单请求内**解析后文本**的合计上限：8 MiB。
 *
 * 注意：这是**服务端**校验的协议上限（解析文本由服务端产出，本地拿不到），只作文档与提示用；
 * 绝不要把原始文件字节合计拿来和它比较（v0.12.5 审计 H-02 的伪协议闸）。
 */
export const DOCS_PARSED_TEXT_MAX_BYTES = 8 * 1024 * 1024;
/** ASR 音频体积上限：8 MiB。 */
export const ASR_MAX_BYTES = 8 * 1024 * 1024;
/** ASR 音频时长上限：120 秒。 */
export const ASR_MAX_SECONDS = 120;
/** ASR 的 WAV 采样率白名单（官方仅支持这七档；其它档位必须本地拒绝、零网络）。 */
export const ASR_WAV_SAMPLE_RATES = Object.freeze([8000, 16000, 22050, 24000, 32000, 44100, 48000]);
/** ASR 的 WAV 声道数上限：单声道或双声道（立体声只识别左声道）。 */
export const ASR_WAV_MAX_CHANNELS = 2;
/** TTS 文本上限：10000 计费字符。 */
export const TTS_MAX_CHARS = 10000;
/** TTS 请求体上限：64 KiB（JSON 序列化后的字节数）。 */
export const TTS_MAX_BODY_BYTES = 64 * 1024;

/** 1 MiB 的字节数（避免各处再写一遍魔法数）。 */
const MIB = 1024 * 1024;

/**
 * 把字节数格式化成「12.34 MiB」——错误文案里要同时出现**实际值/上限/单位**。
 * @param {number} bytes
 * @returns {string}
 */
export function formatMiB(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '0.00 MiB';
  return `${(n / MIB).toFixed(2)} MiB`;
}

/**
 * 文档预算校验（**上传/转换之前**调用；只吃已量好的体积，不读文件）。
 *
 * 超限时 `error` 里同时给出实际值、上限与单位（DS-21/DS-22 的可读断言就钉在这上面）。
 *
 * v0.12.6（完整审计 H-02）：官方限制分三类——①富解析单文件 ≤100 MiB；②`user_data` 原文件
 * 单文件 ≤32 MiB；③单请求 ≤20 个文档；另外「解析文本合计 ≤8 MiB」由服务端校验。
 * 旧实现把**原始文件**合计 32 MiB 当协议闸是误读：33 MiB 的 PDF 官方允许（解析文本才受限），
 * 本地按原始字节合计拒绝会误伤大 PDF。这里删掉该伪闸，按 `purpose` 分别判单文件上限；
 * 文本合计留给服务端（本地无法预知解析结果）。
 * @param {Array<{name?: string, bytes: number, purpose?: string}>} entries 每个待上传文件的名字、字节数与 purpose
 * @returns {{ok: true, totalBytes: number} | {ok: false, error: string}}
 */
export function checkDocumentsBudget(entries) {
  const list = Array.isArray(entries) ? entries : [];
  if (list.length > DOC_MAX_FILES) {
    return {
      ok: false,
      error: `附件数量 ${list.length} 个超过上限 ${DOC_MAX_FILES} 个——请减少文件后重试（本次未读取/未上传任何文件）。`,
    };
  }
  let totalBytes = 0;
  for (const entry of list) {
    const bytes = Number(entry?.bytes);
    const size = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
    const name = String(entry?.name || '（未命名文件）');
    // 只有明确标为 `user_data` 的原文件受 32 MiB 约束；富解析文档（含未知 purpose 的保守路径）100 MiB。
    const isUserData = String(entry?.purpose || '') === 'user_data';
    const limit = isUserData ? DOC_USER_DATA_MAX_BYTES : DOC_MAX_BYTES;
    if (size > limit) {
      return {
        ok: false,
        error: isUserData
          ? `文件 ${name}（user_data）大小 ${formatMiB(size)} 超过 user_data 原文件上限 ${formatMiB(DOC_USER_DATA_MAX_BYTES)}（32 MiB）——本次未读取/未上传任何文件。`
          : `文件 ${name} 大小 ${formatMiB(size)} 超过单文件上限 ${formatMiB(DOC_MAX_BYTES)}（100 MiB）——本次未读取/未上传任何文件。`,
      };
    }
    totalBytes += size;
  }
  // 不再按原始文件字节合计设闸（那是伪协议限制）。解析文本合计 8 MiB 由服务端校验。
  return { ok: true, totalBytes };
}

/**
 * 取音频扩展名决定 ASR 允许的容器：`'wav'`（16-bit PCM）或 `'ogg'`（Ogg Opus）。
 * 其余一律返回空串（调用方按「不支持」本地失败，绝不发网络）。
 * @param {string} filename
 * @returns {'wav'|'ogg'|''}
 */
export function asrContainerOf(filename) {
  const ext = String(filename || '').toLowerCase().split('.').pop() || '';
  if (ext === 'wav') return 'wav';
  if (ext === 'ogg' || ext === 'opus') return 'ogg';
  return '';
}

/**
 * ASR 体积预算（只吃已量好的大小；超限必须在读 body/上传之前失败）。
 * @param {number} bytes
 * @param {string} [name]
 * @returns {{ok: true} | {ok: false, error: string}}
 */
export function checkAsrSize(bytes, name = '音频') {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size <= 0) {
    return { ok: false, error: `音频 ${name} 为空（0 字节）——没有可转写的内容。` };
  }
  if (size > ASR_MAX_BYTES) {
    return {
      ok: false,
      error: `音频 ${name} 大小 ${formatMiB(size)} 超过上限 ${formatMiB(ASR_MAX_BYTES)}（8 MiB）——本次未发起转写请求。`,
    };
  }
  return { ok: true };
}

/**
 * 读 WAV 头（RIFF/WAVE + fmt/data），返回编码与时长。
 *
 * 为什么要读到头部字段：官方 ASR 只接受 **16-bit PCM WAV**；扩展名是 `.wav` 不代表编码对，
 * 只看扩展名会把 32-bit float / ADPCM 静默发上去（T05 明确要求「扩展名之外还要验证实际编码」）。
 * @param {Uint8Array} audio
 * @returns {{ok: true, audioFormat: number, channels: number, sampleRate: number, bitsPerSample: number, durationSeconds: number} | {ok: false, error: string}}
 */
export function parseWavHeader(audio) {
  const bytes = audio;
  const readAscii = (/** @type {number} */ start, /** @type {number} */ len) => {
    let s = '';
    for (let i = 0; i < len; i += 1) s += String.fromCharCode(bytes[start + i]);
    return s;
  };
  if (!bytes || typeof bytes.byteLength !== 'number' || bytes.byteLength < 44) {
    return { ok: false, error: 'WAV 文件头不完整（小于 44 字节）——无法在本地确认它是 16-bit PCM WAV。' };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, bytes.buffer.byteLength - bytes.byteOffset));
  if (readAscii(0, 4) !== 'RIFF' || readAscii(8, 4) !== 'WAVE') {
    return { ok: false, error: '不是合法的 RIFF/WAVE 文件——ASR 只接受 16-bit PCM WAV。' };
  }
  let offset = 12;
  let fmt = null;
  let dataSize = 0;
  const limit = Math.min(bytes.byteLength, 1024 * 1024); // 头搜索有界：不为畸形文件整文件扫描
  while (offset + 8 <= limit) {
    const id = readAscii(offset, 4);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= bytes.byteLength) {
      fmt = {
        audioFormat: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true),
      };
    } else if (id === 'data') {
      dataSize = Math.min(size, Math.max(0, bytes.byteLength - body));
      break;
    }
    offset = body + size + (size % 2); // RIFF 块按偶数字节对齐
  }
  if (!fmt) return { ok: false, error: 'WAV 缺少 fmt 块——无法在本地确认编码。' };
  if (fmt.audioFormat !== 1) {
    return { ok: false, error: `WAV 编码不是 16-bit PCM（audioFormat=${fmt.audioFormat}）——ASR 只接受 16-bit PCM WAV。` };
  }
  if (fmt.bitsPerSample !== 16) {
    return { ok: false, error: `WAV 位深 ${fmt.bitsPerSample}-bit 不是 16-bit——ASR 只接受 16-bit PCM WAV。` };
  }
  // v0.12.6（M-03）：官方仅支持 8000/16000/22050/24000/32000/44100/48000 Hz 与单/双声道。
  // 其它档位不本地拒绝就会白发一次必然 400 的请求（违背「本地预算失败零网络」）。
  if (fmt.channels !== 1 && fmt.channels !== 2) {
    return {
      ok: false,
      error: `WAV 声道数 ${fmt.channels} 不受支持——ASR 只接受单声道或双声道（立体声只识别左声道）；本次未发起转写请求。`,
    };
  }
  if (!ASR_WAV_SAMPLE_RATES.includes(fmt.sampleRate)) {
    return {
      ok: false,
      error: `WAV 采样率 ${fmt.sampleRate}Hz 不受支持——ASR 只支持 ${ASR_WAV_SAMPLE_RATES.join('/')} Hz；本次未发起转写请求。`,
    };
  }
  const durationSeconds = dataSize / (fmt.sampleRate * fmt.channels * 2);
  return { ok: true, ...fmt, durationSeconds };
}

/**
 * 读 Ogg 容器的 Opus 编码与时长（取最后一页的 granule position，扣除 OpusHead pre-skip）。
 * 读不到时长时**明确失败**——宁可本地拒绝，也不宣称「已验证」把文件发上去。
 * @param {Uint8Array} audio
 * @returns {{ok: true, durationSeconds: number} | {ok: false, error: string}}
 */
export function parseOggOpus(audio) {
  const bytes = audio;
  if (!bytes || typeof bytes.byteLength !== 'number' || bytes.byteLength < 27) {
    return { ok: false, error: 'Ogg 文件头不完整——无法在本地确认它是 Ogg Opus。' };
  }
  const ascii = (/** @type {number} */ start, /** @type {number} */ len) => {
    let s = '';
    for (let i = 0; i < len; i += 1) s += String.fromCharCode(bytes[start + i]);
    return s;
  };
  if (ascii(0, 4) !== 'OggS') return { ok: false, error: '不是合法的 Ogg 容器——ASR 只接受 Ogg Opus。' };
  let preSkip = 0;
  let sawOpus = false;
  const headWindow = Math.min(bytes.byteLength, 512);
  for (let i = 0; i + 8 <= headWindow; i += 1) {
    if (ascii(i, 8) === 'OpusHead') {
      sawOpus = true;
      if (i + 12 <= bytes.byteLength) preSkip = bytes[i + 10] | (bytes[i + 11] << 8);
      break;
    }
  }
  let lastGranule = -1;
  let offset = 0;
  const total = bytes.byteLength;
  while (offset + 27 <= total) {
    if (ascii(offset, 4) !== 'OggS') break;
    const segments = bytes[offset + 26];
    const tableEnd = offset + 27 + segments;
    if (tableEnd > total) break;
    let bodyLen = 0;
    for (let i = 0; i < segments; i += 1) bodyLen += bytes[offset + 27 + i];
    const pageEnd = tableEnd + bodyLen;
    if (pageEnd > total) break;
    let granule = 0;
    for (let i = 7; i >= 0; i -= 1) granule = granule * 256 + bytes[offset + 6 + i];
    if (granule >= 0) lastGranule = granule;
    for (let i = offset + 27; i + 8 <= Math.min(pageEnd, offset + 27 + 64); i += 1) {
      if (ascii(i, 8) === 'OpusHead') sawOpus = true;
    }
    offset = pageEnd;
  }
  if (!sawOpus) return { ok: false, error: 'Ogg 容器里没有 Opus 编码（OpusHead 缺失）——ASR 只接受 Ogg Opus。' };
  if (lastGranule < 0) {
    return { ok: false, error: '无法在本地确认 Ogg Opus 的时长（缺少 granule position）——为避免超限请求，本次未发起转写。' };
  }
  const durationSeconds = Math.max(0, lastGranule - preSkip) / 48000;
  return { ok: true, durationSeconds };
}

/**
 * ASR 音频内容/时长预算（**转写请求之前**调用）。
 * @param {string} filename
 * @param {Uint8Array} audio
 * @returns {{ok: true, container: 'wav'|'ogg', durationSeconds: number} | {ok: false, error: string}}
 */
export function checkAsrAudio(filename, audio) {
  const container = asrContainerOf(filename);
  if (!container) {
    return {
      ok: false,
      error: `不支持的音频格式（${String(filename || '未知文件')}）：DeepSeek ASR 只接受 16-bit PCM WAV（.wav）或 Ogg Opus（.ogg/.opus）——本次未发起转写请求。`,
    };
  }
  const parsed = container === 'wav' ? parseWavHeader(audio) : parseOggOpus(audio);
  if (!parsed.ok) return parsed;
  if (parsed.durationSeconds > ASR_MAX_SECONDS) {
    return {
      ok: false,
      error: `音频时长 ${parsed.durationSeconds.toFixed(1)} 秒超过上限 ${ASR_MAX_SECONDS} 秒——本次未发起转写请求。`,
    };
  }
  return { ok: true, container, durationSeconds: parsed.durationSeconds };
}

/**
 * 判断一个 Unicode 码点是否按「汉字」计费（TTS：汉字 2 个计费字符，其它 1 个）。
 *
 * 覆盖 CJK 统一表意文字（含扩展 A/B/C/D/E/F/G/H/I）、兼容表意文字与「〇」（U+3007）。
 * 标点、假名、谚文与拉丁字母按官方口径一律算 1（官方只把「汉字」单列）。
 * @param {number} cp Unicode 码点
 * @returns {boolean}
 */
export function isHanCodePoint(cp) {
  return (
    cp === 0x3007 ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x2a6df) ||
    (cp >= 0x2a700 && cp <= 0x2b73f) ||
    (cp >= 0x2b740 && cp <= 0x2b81f) ||
    (cp >= 0x2b820 && cp <= 0x2ceaf) ||
    (cp >= 0x2ceb0 && cp <= 0x2ebef) ||
    (cp >= 0x2f800 && cp <= 0x2fa1f) ||
    (cp >= 0x30000 && cp <= 0x3134f)
  );
}

/**
 * TTS 计费字符数：官方「汉字算 2 个字符，英文字母、数字、空格等其他字符算 1 个」。
 *
 * 按 Unicode **码点**遍历（emoji / 扩展区汉字不会被拆成两个 UTF-16 码元多算）。
 * @param {string} text
 * @returns {number}
 */
export function ttsBilledChars(text) {
  let billed = 0;
  for (const ch of String(text ?? '')) {
    const cp = ch.codePointAt(0) ?? 0;
    billed += isHanCodePoint(cp) ? 2 : 1;
  }
  return billed;
}

/**
 * TTS 预算：**计费字符**数 + JSON 请求体字节数（**合成请求之前**调用）。
 *
 * 计费字符按官方口径：汉字 2、其它 1（`ttsBilledChars`）——旧实现只按码点数计，
 * 6000 汉字实际计 12000、本地却放行，到上游才失败（v0.12.5 审计 M-03）。
 * @param {string} text
 * @param {{voice?: string}} [opts] 与真实请求体一致的 voice（请求体大小与它有关）
 * @returns {{ok: true, chars: number, bodyBytes: number} | {ok: false, error: string}}
 */
export function checkTtsBudget(text, opts = {}) {
  const value = String(text ?? '');
  const chars = ttsBilledChars(value);
  if (chars > TTS_MAX_CHARS) {
    return {
      ok: false,
      error: `TTS 文本 ${chars} 计费字符（汉字 2、其它 1）超过上限 ${TTS_MAX_CHARS} 计费字符——本次未发起合成请求。`,
    };
  }
  // 与 deepseek-app.js 的 synthesizeSpeech 请求体保持同形（字段顺序也一致，便于边界对齐）。
  const body = JSON.stringify({
    text: value,
    voice_id: String(opts.voice || 'stella'),
    format: 'pcm',
    filter_markdown: true,
  });
  const bodyBytes = Buffer.byteLength(body, 'utf8');
  if (bodyBytes > TTS_MAX_BODY_BYTES) {
    return {
      ok: false,
      error: `TTS 请求体 ${bodyBytes} 字节超过上限 ${TTS_MAX_BODY_BYTES} 字节（64 KiB）——本次未发起合成请求。`,
    };
  }
  return { ok: true, chars, bodyBytes };
}

/**
 * 把应用接口的 usage（Anthropic 风格 `input_tokens`/`output_tokens`）归一成
 * `src/cachestats.js#recordUsage` 认识的 OpenAI 风格字段。
 *
 * 为什么必须归一：cache-stats / 日费用护栏只认 `prompt_tokens`/`completion_tokens`，
 * 直接把 Anthropic usage 落账会得到「0 token / 无价」的假记录（费用护栏随之失明）。
 * @param {any} usage
 * @returns {{prompt_tokens: number, completion_tokens: number, prompt_cache_hit_tokens?: number, prompt_cache_miss_tokens?: number} | null}
 *   null = 没有可记的用量
 */
export function appUsageToCost(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const u = /** @type {any} */ (usage);
  const input = Number(u.input_tokens ?? u.prompt_tokens ?? 0) || 0;
  const output = Number(u.output_tokens ?? u.completion_tokens ?? 0) || 0;
  const cacheRead = Number(u.cache_read_input_tokens ?? 0) || 0;
  const cacheWrite = Number(u.cache_creation_input_tokens ?? 0) || 0;
  const prompt = input + cacheRead + cacheWrite;
  if (!prompt && !output) return null;
  /** @type {{prompt_tokens: number, completion_tokens: number, prompt_cache_hit_tokens?: number, prompt_cache_miss_tokens?: number}} */
  const out = { prompt_tokens: prompt, completion_tokens: output };
  if (cacheRead > 0) {
    out.prompt_cache_hit_tokens = cacheRead;
    out.prompt_cache_miss_tokens = input + cacheWrite;
  }
  return out;
}

/**
 * 应用接口 usage 是否「完整可计价」（v0.12.6，MDH-M-003）。
 *
 * 判据：prompt 侧（`input_tokens` / `prompt_tokens`）与 output 侧（`output_tokens` /
 * `completion_tokens`）**都必须**是有限非负数，且两者之和 > 0。undefined / null / 空对象 /
 * 只给一半 / 全 0 都算不完整——账本必须记 `usageUnknown: true`、金额保持未知（null），
 * 不能当成 ¥0（那会让护栏与报表把“没记账”看成“没花钱”）。
 * @param {any} usage
 * @returns {boolean}
 */
export function appUsageComplete(usage) {
  if (!usage || typeof usage !== 'object') return false;
  const u = /** @type {any} */ (usage);
  const inputRaw = u.input_tokens ?? u.prompt_tokens;
  const outputRaw = u.output_tokens ?? u.completion_tokens;
  if (inputRaw === undefined || inputRaw === null || outputRaw === undefined || outputRaw === null) return false;
  const input = Number(inputRaw);
  const output = Number(outputRaw);
  if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) return false;
  return input + output > 0;
}

/**
 * 从 streamAppChat 的聚合结果里数出「服务端工具调用次数」（v0.13.0 H-03，事件侧兜底）。
 *
 * 首选协议 `usage.server_tool_use`（更准：含失败尝试）；该字段缺席/缺字段时用这里的计数兜底：
 * 一次 `server_tool_use` 块 = 一次调用；`action` 为 `search` = 搜索，`open_page`/`read_link`/
 * `find_in_page` = 抓取。老调用方/夹具可能只有 `searches`/`fetches` 数组 → 按其长度兜底。
 * @param {any} result streamAppChat 的聚合结果
 * @returns {{searchRequests: number, fetchRequests: number}}
 */
export function appServerToolUseCounts(result) {
  const r = result && typeof result === 'object' ? result : {};
  let searchRequests = 0;
  let fetchRequests = 0;
  const rawBlocks = Array.isArray(r.rawBlocks) ? r.rawBlocks : [];
  const rawUses = rawBlocks.filter((/** @type {any} */ b) => b && b.type === 'server_tool_use');
  if (rawUses.length) {
    for (const b of rawUses) {
      const action = String(b?.input?.action || '');
      const name = String(b?.name || '');
      const kind = String(b?.kind || '');
      if (action === 'search' || (action === '' && (name === 'web_search' || name === 'deepseek_web_search' || kind === 'search' || kind === 'deep_search' || kind === 'image_search' || kind === 'deep_image_search'))) {
        searchRequests += 1;
      } else if (action === 'open_page' || action === 'read_link' || action === 'find_in_page' || name === 'web_fetch' || name === 'deepseek_read_url') {
        fetchRequests += 1;
      }
    }
    return { searchRequests, fetchRequests };
  }
  const blocks = Array.isArray(r.blocks) ? r.blocks : [];
  const toolUses = blocks.filter((/** @type {any} */ b) => b && b.type === 'tool_use');
  if (toolUses.length) {
    for (const b of toolUses) {
      const action = String(b?.action || '');
      if (action === 'search') searchRequests += 1;
      else if (action === 'open_page' || action === 'read_link' || action === 'find_in_page') fetchRequests += 1;
    }
    return { searchRequests, fetchRequests };
  }
  // 兜底：searches 每条 = 一次搜索 server_tool_use；fetches 只在拿到结果块时才有（可能少计）。
  return {
    searchRequests: Array.isArray(r.searches) ? r.searches.length : 0,
    fetchRequests: Array.isArray(r.fetches) ? r.fetches.length : 0,
  };
}

/**
 * 组装一次应用调用要写进 cache-stats 的入参（纯函数，Web / CLI 共用同一口径）。
 *
 * 审计 MDH-M-003：Web 此前在 `appUsageToCost()` 返回 null 时直接 return → 缺 usage 的调用
 * 在账本里完全消失；CLI 只在“归一失败”时补 usageUnknown，**部分字段**（如只有 input）
 * 仍按可计价金额落账。现在两端都调用本函数：不完整 → `usageUnknown: true`（金额未知），
 * 已拿到的 token 仍原样保留；完整 → 与旧口径相同（正常金额与 token 统计不回归）。
 *
 * v0.13.0（H-03）：第三个参数 `extra` 存在时，附带 `perf.costBreakdown`（token + 搜索/抓取/
 * 文件/ASR/TTS 成本明细，见 pricing.js#buildAppCostBreakdown）；不传时行为/返回形状**与旧版完全一致**。
 * `extra.tokenUsageApplicable === false` 用于 ASR/TTS（没有 token 用量，不是用量未知）。
 *
 * @param {any} usage 应用接口原始 usage
 * @param {number} [requestStartAt] 请求发起时刻（峰谷价锚点）
 * @param {{model?: string, serverToolUse?: {searchRequests?: any, fetchRequests?: any}|null, filePages?: number|null, asrSeconds?: number|null, ttsBilledChars?: number|null, tokenUsageApplicable?: boolean, date?: Date, prices?: any}|null} [extra] 成本 breakdown 的额外输入（可选）
 * @returns {{usage: {prompt_tokens?: number, completion_tokens?: number, prompt_cache_hit_tokens?: number, prompt_cache_miss_tokens?: number}, perf: {requestStartAt?: number, usageUnknown?: true, costBreakdown?: any}, usageUnknown: boolean, costBreakdown?: any, costComplete?: boolean}}
 */
export function appUsageRecord(usage, requestStartAt, extra = null) {
  const normalized = appUsageToCost(usage);
  const complete = appUsageComplete(usage);
  /** @type {{requestStartAt?: number, usageUnknown?: true, costBreakdown?: any}} */
  const perf = {};
  if (Number(requestStartAt) > 0) perf.requestStartAt = Number(requestStartAt);
  if (!complete) perf.usageUnknown = true;
  // 归一失败记空用量（{}）而非假造 0 token：cachestats 在 usageUnknown 下把金额记 null（未知 ≠ 0）。
  /** @type {{usage: {prompt_tokens?: number, completion_tokens?: number, prompt_cache_hit_tokens?: number, prompt_cache_miss_tokens?: number}, perf: {requestStartAt?: number, usageUnknown?: true, costBreakdown?: any}, usageUnknown: boolean, costBreakdown?: any, costComplete?: boolean}} */
  const rec = { usage: normalized || {}, perf, usageUnknown: !complete };
  if (extra && typeof extra === 'object') {
    const tokenApplicable = extra.tokenUsageApplicable !== false;
    const breakdown = buildAppCostBreakdown({
      model: extra.model,
      usage,
      serverToolUse: extra.serverToolUse,
      filePages: extra.filePages,
      asrSeconds: extra.asrSeconds,
      ttsBilledChars: extra.ttsBilledChars,
      tokenUsageApplicable: tokenApplicable,
      date: extra.date,
      prices: extra.prices,
    });
    perf.costBreakdown = breakdown;
    // 非 token 调用（ASR/TTS）没有 token 用量可缺；「是否用量未知」改由 breakdown 的用量侧判定。
    if (!tokenApplicable) {
      if (breakdown.usageUnknown) perf.usageUnknown = true;
      else delete perf.usageUnknown;
    }
    rec.costBreakdown = breakdown;
    rec.costComplete = breakdown.complete === true;
  }
  rec.usageUnknown = perf.usageUnknown === true;
  return rec;
}
