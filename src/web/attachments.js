// 聊天附件构造（纯函数，便于测试）：
//  - 图片：仅视觉模型支持（内置预设 supportsVision 或自定义模型 vision:true），
//    转 data:image/...;base64 内联（JPEG/PNG/GIF/WebP，单张 ≤5MB，最多 4 个附件）
//  - 文本文件：直接拼接进消息文本（≤200KB），并留文件名标注
//  - 非图片文档（v0.16.0 U-IMG）：PDF/Word/PPT 走应用模式 Files API（上传/引用/清理由
//    app-mode-run.js 负责）；这里只校验格式/体积并生成 `[文档：name]` 落盘占位，
//    是否允许由服务端闸门（server.js#documentAppModeGate）决定（普通 Agent 模式拒绝）。
//  - 返回 { content（模型消息内容：字符串或图文数组）, persistText（落盘文本）, error, documents? }

import { MAX_ATTACHMENTS, MAX_IMAGE_DATAURL, MAX_TEXT_BYTES } from './constants.js';
import { extOf } from '../commands/app.js';

// v0.16.0 U-IMG：Web 应用模式非图片文档（PDF/Word/PPT）口径。
//  - 扩展名白名单与 CLI --file 的富解析家族一致（purpose 复用 commands/app.js#purposeForFile）；
//  - 体积上限：CLI 单文件富解析上限 100 MiB，但 Web 附件经 JSON（base64 dataURL）随 /api/chat
//    发送，而 chat 请求体上限为 40MB（server.js readBody 默认值）。因此 Web 传输入口单独收紧为
//    单文档 ≤20MB、全部附件 dataURL 合计 ≤36MB，并在错误文案里指路 CLI --file（100 MiB）。
//  - 与 src/web/app.js 的 MAX_DOC_BYTES / MAX_ATTACHMENTS_DATAURL 保持一致（浏览器不能 import 本模块）。
export const WEB_DOCUMENT_EXTS = ['pdf', 'doc', 'docx', 'ppt', 'pptx'];
export const MAX_WEB_DOCUMENT_BYTES = 20 * 1024 * 1024;
export const MAX_WEB_DOCUMENT_DATAURL = Math.ceil(MAX_WEB_DOCUMENT_BYTES * 4 / 3) + 1024;
export const MAX_WEB_ATTACHMENTS_DATAURL = 36 * 1024 * 1024;

/** 非图片文档（PDF/Word/PPT）在普通 Agent 模式被拒时的可操作提示（v0.16.0 U-IMG）。 */
export const DOCUMENT_APP_MODE_ONLY_ERROR =
  '非图片文档（PDF/Word/PPT）仅支持应用模式：请先开启 🔍 应用模式（需在设置中启用应用模式并配置 DeepSeek API Key），或改用 CLI：mingdao app "问题" --file <路径>。';

/**
 * 文档附件的应用模式闸门（纯函数）：本轮带非图片文档且未开启应用模式 → 拒绝并给可操作提示。
 * 普通 Agent 模式的文本/图片附件不受影响（没有 document 条目时始终 ok）。
 * @param {any} attachments
 * @param {boolean} appMode
 * @returns {{ok: boolean, error: string}}
 */
export function documentAppModeGate(attachments, appMode) {
  const list = Array.isArray(attachments) ? attachments : [];
  const hasDocuments = list.some((a) => a && typeof a === 'object' && a.type === 'document');
  return { ok: !hasDocuments || appMode === true, error: hasDocuments && appMode !== true ? DOCUMENT_APP_MODE_ONLY_ERROR : '' };
}

/**
 * v0.16.0（U-IMG）：普通 Agent 模式图片被拒时的可操作指引。
 *
 * 文案不硬编码「当前可用的模型名」：由调用方（server.js）把真实模型发现里检测到的 vision 模型
 * 传进来（`visionModels`）；没有检测结果时退回通用指引（官方 /v1/models 里名字带 vision 的模型）。
 * 保留 smoke §111 的断言关键词：customModels / supportsVision。
 * @param {string[]} [visionModels] 真实模型列表里检测到的视觉模型（可空）
 * @returns {string}
 */
export function visionUnsupportedError(visionModels) {
  const models = Array.isArray(visionModels)
    ? visionModels.map((x) => String(x || '').trim()).filter(Boolean)
    : [];
  const detected = models.length
    ? `当前模型列表里检测到的视觉模型：${models.join('、')}——在「会话设置 › 模型」切换到其中之一后重试（或直接使用应用模式）。`
    : '';
  return (
    '当前模型不支持图片输入。' +
    detected +
    '可操作的四种开启方式：' +
    '① 切换到支持视觉的模型（官方 /v1/models 返回里名字带 vision 的模型，如 deepseek-v4-flash-vision-exp、DeepSeek-V4.1-Flash-Vision 1017；以你账号实际返回为准）；' +
    '② 在 config.customModels.<模型名>.vision = true 显式声明（纯能力声明，不会改变请求发往哪里）；' +
    '③ 自定义 Provider 模块（~/.mingdao/providers/<provider>.mjs）里 export const supportsVision = true；' +
    '④ 或开启应用模式（🔍）：应用模式的图片经 DeepSeek Files API 上传，不依赖当前 Agent 模型是否支持视觉。'
  );
}

export function buildUserContent(/** @type {any} */ message, /** @type {any} */ attachments, /** @type {any} */ visionSupported) {
  const text = String(message ?? '').trim();
  const list = Array.isArray(attachments) ? attachments.slice(0, MAX_ATTACHMENTS) : [];
  const imageParts = [];
  /** @type {Array<{type: 'document', name: string, dataUrl: string}>} */
  const documents = [];
  const persistParts = [];
  let finalText = text;
  let dataUrlTotal = 0;
  for (const a of list) {
    if (!a || typeof a !== 'object') continue;
    if (a.type === 'image') {
      const dataUrl = String(a.dataUrl || '');
      if (!/^data:image\/(png|jpeg|gif|webp);base64,/i.test(dataUrl)) {
        return { error: `图片格式不支持：${a.name || '未命名'}（仅 JPEG/PNG/GIF/WebP）` };
      }
      if (dataUrl.length > MAX_IMAGE_DATAURL) {
        return { error: `图片过大：${a.name || '未命名'}（单张 ≤5MB）` };
      }
      dataUrlTotal += dataUrl.length;
      if (dataUrlTotal > MAX_WEB_ATTACHMENTS_DATAURL) {
        return { error: '附件总大小过大（Web 请求体上限约 36MB base64）：请减少/缩小附件，或改用 CLI --file。' };
      }
      if (!visionSupported) {
        return { error: visionUnsupportedError([]) };
      }
      imageParts.push({ type: 'image_url', image_url: { url: dataUrl } });
      persistParts.push(`[图片：${a.name || '未命名'}]`);
    } else if (a.type === 'document') {
      const docName = String(a.name || '未命名');
      const ext = extOf(docName);
      const dataUrl = String(a.dataUrl || '');
      if (!WEB_DOCUMENT_EXTS.includes(ext)) {
        return { error: `文档格式不支持：${docName}（仅 PDF/Word/PPT：pdf/doc/docx/ppt/pptx）` };
      }
      if (!/^data:[^,]*;base64,/i.test(dataUrl)) {
        return { error: `文档数据无法识别：${docName}（需要 base64 dataURL）` };
      }
      if (dataUrl.length > MAX_WEB_DOCUMENT_DATAURL) {
        return { error: `文档过大：${docName}（Web 附件单文档 ≤20MB；更大的文件请用 CLI --file，单文件上限 100 MiB）` };
      }
      dataUrlTotal += dataUrl.length;
      if (dataUrlTotal > MAX_WEB_ATTACHMENTS_DATAURL) {
        return { error: '附件总大小过大（Web 请求体上限约 36MB base64）：请减少/缩小附件，或改用 CLI --file。' };
      }
      documents.push({ type: 'document', name: docName, dataUrl });
      persistParts.push(`[文档：${docName}]`);
    } else if (a.type === 'text') {
      const content = String(a.content ?? '');
      if (!content.trim()) continue;
      // 评估 6.7（v0.4.3）：上限按字节数而非字符数（中文每字 3 字节，字符数口径会放大到声明值 3 倍）
      if (Buffer.byteLength(content, 'utf8') > MAX_TEXT_BYTES) {
        return { error: `文本文件过大：${a.name || '未命名'}（≤200KB）` };
      }
      finalText += `${finalText ? '\n\n' : ''}[文件 ${a.name || '未命名'}]\n${content}`;
      persistParts.push(`[文件：${a.name || '未命名'}]`);
    }
  }
  if (!finalText.trim() && !imageParts.length && !documents.length) {
    return { error: '消息与附件不能同时为空' };
  }
  // 有图片 → 图文数组；纯文本（含仅文档）→ 字符串（应用模式再由 app-mode-run 组 document 块）
  const content = imageParts.length
    ? [...(finalText.trim() ? [{ type: 'text', text: finalText }] : []), ...imageParts]
    : finalText;
  /** @type {any} */
  const out = { content, persistText: `${finalText.trim()}${persistParts.length ? (finalText.trim() ? '\n' : '') + persistParts.join(' ') : ''}`.trim() };
  if (documents.length) out.documents = documents;
  return out;
}
