// v0.14.0（审计 M-11）：Web 应用模式的图片附件 → Files API 上传计划（纯函数层，不做 IO）。
// v0.16.0（U-IMG）：非图片文档（PDF/Word/PPT）复用同一条上传/引用/清理链路（appModeDocumentPlan）。
//
// 为什么单独一层：`runAppModeChat` 在发请求前要把 `buildUserContent()` 产出的 image_url
// dataURL（或 `built.documents` 的文档 dataURL）逐份上传 Files API，并以 **document(file) 块**
// 引用（DS-16：Files 引用只接受 document，图片也是）；上传/删除的真实网络调用由
// `app-mode-run.js` 注入（单测零网络）。本模块只做「dataURL → 上传参数」与「引用块」的纯计算，
// 便于逐条钉边界。
//
// 口径单一来源：purpose 规则 / MIME 表 / 扩展名解析复用 `commands/app.js`（CLI 同一份实现），
// 预算校验复用 `app-protocol.js#checkDocumentsBudget`——不在 Web 复制第二套。
//
// 预算取舍：Web 附件入口（`attachments.js`）已限制 **单张 ≤5MB、最多 4 张**；图片按扩展名走
// `rich_layout_recognition`（单文件 100 MiB 上限，不是 `user_data` 的 32 MiB），因此 4×5MB
// 远在富解析预算内。这里仍调用同一个 `checkDocumentsBudget` 兜底（直接调用方绕过附件入口时
// 也不会把超大图片传上去），但绝不套用 32 MiB 的 user_data 限制。

import { MIME_BY_EXT, extOf, purposeForFile } from '../commands/app.js';
import { checkDocumentsBudget } from '../app-protocol.js';
import { MAX_IMAGE_DATAURL } from './constants.js';
import {
  MAX_WEB_DOCUMENT_BYTES,
  MAX_WEB_DOCUMENT_DATAURL,
  WEB_DOCUMENT_EXTS,
} from './attachments.js';

/** 允许内联进请求的图片 dataURL 形态（与 `attachments.js#buildUserContent` 同一白名单）。 */
const IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/i;

/** dataURL MIME → 文件扩展名（文件名缺扩展名时补上，`purposeForFile` 据此判 rich_layout）。 */
const IMAGE_EXT_BY_MIME = /** @type {Record<string, string>} */ ({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
});

/** 非图片文档 dataURL 形态：base64 即可（MIME 以扩展名对应的 CLI 同一张 MIME_BY_EXT 为准）。 */
const DOCUMENT_DATA_URL_RE = /^data:[^,]*;base64,([A-Za-z0-9+/=\s]+)$/i;

/**
 * 取 `built.content` 里一个图片 part 的 dataURL；不是图片 part / 形态不可识别时返回空串。
 * 兼容 `{type:'image_url', image_url:{url}}`（`buildUserContent` 的产出）、
 * `{type:'image_url', image_url:'data:…'}` 与 `{type:'image', source:{data}}` 等旧/异构形态。
 * @param {any} part
 * @returns {string}
 */
export function imageDataUrlOfPart(part) {
  if (!part || typeof part !== 'object') return '';
  const t = String(part.type || '');
  if (t !== 'image_url' && t !== 'image' && t !== 'input_image') return '';
  const raw = part.image_url ?? part.url ?? part.source?.data ?? part.data ?? part.source?.url;
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && typeof raw.url === 'string') return raw.url;
  return '';
}

/**
 * 解码/校验图片 dataURL（不触网）。
 * @param {any} dataUrl
 * @param {string} [name]
 * @returns {{ok: true, data: Uint8Array, mime: string, ext: string} | {ok: false, error: string}}
 */
export function decodeImageDataUrl(dataUrl, name) {
  const label = String(name || '未命名');
  const s = String(dataUrl || '');
  if (!s) return { ok: false, error: `图片缺少数据：${label}` };
  if (s.length > MAX_IMAGE_DATAURL) return { ok: false, error: `图片过大：${label}（单张 ≤5MB）` };
  const m = IMAGE_DATA_URL_RE.exec(s);
  if (!m) return { ok: false, error: `图片格式不支持：${label}（仅 JPEG/PNG/GIF/WebP）` };
  const mime = `image/${m[1].toLowerCase()}`;
  const b64 = m[2].replace(/\s+/g, '');
  let bytes;
  try {
    bytes = Buffer.from(b64, 'base64');
  } catch {
    return { ok: false, error: `图片数据无法解码：${label}` };
  }
  if (!bytes || bytes.length === 0) return { ok: false, error: `图片数据为空：${label}` };
  return { ok: true, data: new Uint8Array(bytes), mime, ext: IMAGE_EXT_BY_MIME[mime] || 'png' };
}

/**
 * 归一上传文件名：去掉路径部分，缺/未知扩展名时按 dataURL MIME 补 `.png/.jpg/.gif/.webp`
 * （`purposeForFile` 靠扩展名判 rich_layout_recognition）。
 * @param {any} name
 * @param {string} ext
 * @returns {string}
 */
export function imageUploadFileName(name, ext) {
  const base = String(name || '').split(/[\\/]/).pop() || '';
  const safeExt = /^(png|jpe?g|gif|webp)$/i.test(ext) ? ext.toLowerCase() : 'png';
  if (!base) return `image.${safeExt}`;
  const have = extOf(base);
  if (/^(png|jpe?g|gif|webp)$/i.test(have)) return base;
  return `${base}.${safeExt}`;
}

/**
 * 由 `built` 与 `body.attachments` 规划本轮要上传的图片。
 *
 * 图片来源以 **`built.content` 里实际会进请求的 image part** 为准（`buildUserContent` 已校验
 * 格式/大小/张数）；文件名优先取 `body.attachments` 的 image 条目，其次取 `built.persistText`
 * 里的 `[图片：name]` 占位，最后兜底「图片N」。直接调用方只给 `attachments` 时也兼容。
 *
 * @param {any} built `buildUserContent()` 的产出
 * @param {any} [attachments] 请求体 `body.attachments`
 * @returns {{ok: true, images: Array<{name: string, filename: string, data: Uint8Array, mime: string, purpose: string}>, error: string} | {ok: false, images: Array<never>, error: string}}
 */
export function appModeImagePlan(built, attachments) {
  const list = Array.isArray(attachments) ? attachments : [];
  const attImages = list.filter((a) => a && typeof a === 'object' && a.type === 'image');
  const parts = built && Array.isArray(built.content) ? /** @type {any[]} */ (built.content) : [];
  const partUrls = /** @type {string[]} */ (parts.map(imageDataUrlOfPart).filter(Boolean));
  const persistNames = [...String(built?.persistText || '').matchAll(/\[图片：([^\]]+)\]/g)].map((m) => String(m[1] || '').trim());
  /** @type {Array<{dataUrl: string, name: string}>} */
  const sources = partUrls.length
    ? partUrls.map((/** @type {string} */ url, /** @type {number} */ i) => ({
        dataUrl: url,
        name: String(attImages[i]?.name || persistNames[i] || `图片${i + 1}`),
      }))
    : attImages.map((a, i) => ({
        dataUrl: String(a.dataUrl || ''),
        name: String(a.name || persistNames[i] || `图片${i + 1}`),
      }));
  /** @type {Array<{name: string, filename: string, data: Uint8Array, mime: string, purpose: string}>} */
  const images = [];
  for (const src of sources) {
    const decoded = decodeImageDataUrl(src.dataUrl, src.name);
    if (!decoded.ok) return { ok: false, images: [], error: decoded.error };
    const filename = imageUploadFileName(src.name, decoded.ext);
    const mime = MIME_BY_EXT[extOf(filename)] || decoded.mime;
    images.push({ name: src.name, filename, data: decoded.data, mime, purpose: purposeForFile(filename) });
  }
  if (images.length) {
    const budget = checkDocumentsBudget(images.map((img) => ({ name: img.filename, bytes: img.data.length, purpose: img.purpose })));
    if (!budget.ok) return { ok: false, images: [], error: budget.error || '附件超出预算' };
  }
  return { ok: true, images, error: '' };
}

/**
 * Files API 引用块：**一律 `document` + `source:{type:'file', file_id}`**（DS-16）。
 * 图片同样走 document（服务端按上传 MIME/purpose 识别），不能用 image 块引用 file_id。
 * @param {string} fileId
 * @returns {{type: 'document', source: {type: 'file', file_id: string}}}
 */
export function appDocumentBlock(fileId) {
  return { type: 'document', source: { type: 'file', file_id: String(fileId) } };
}

/**
 * v0.16.0（U-IMG）：解码/校验非图片文档（PDF/Word/PPT）的 dataURL（不触网）。
 *
 * 与图片同一套 Web 附件链路（dataURL → 上传 Files → document 块 → 清理），但：
 *   · 扩展名只认 `WEB_DOCUMENT_EXTS`（PDF/Word/PPT）；MIME 取 CLI 同一张 `MIME_BY_EXT`；
 *   · purpose 一律由 `purposeForFile()` 按扩展名决定（PDF/Word/PPT → rich_layout_recognition）；
 *   · 体积上限用 Web 传输口径（单文档 ≤20MB；CLI --file 的协议上限仍是 100 MiB）。
 * @param {any} dataUrl
 * @param {string} [name]
 * @returns {{ok: true, data: Uint8Array, mime: string, ext: string} | {ok: false, error: string}}
 */
export function decodeDocumentDataUrl(dataUrl, name) {
  const label = String(name || '未命名');
  const ext = extOf(label);
  if (!WEB_DOCUMENT_EXTS.includes(ext)) {
    return { ok: false, error: `文档格式不支持：${label}（仅 PDF/Word/PPT：pdf/doc/docx/ppt/pptx）` };
  }
  const s = String(dataUrl || '');
  if (!s) return { ok: false, error: `文档缺少数据：${label}` };
  if (s.length > MAX_WEB_DOCUMENT_DATAURL) {
    return { ok: false, error: `文档过大：${label}（Web 附件单文档 ≤20MB；更大的文件请用 CLI --file，单文件上限 100 MiB）` };
  }
  const m = DOCUMENT_DATA_URL_RE.exec(s);
  if (!m) return { ok: false, error: `文档数据无法识别：${label}（需要 base64 dataURL）` };
  let bytes;
  try {
    bytes = Buffer.from(m[1].replace(/\s+/g, ''), 'base64');
  } catch {
    return { ok: false, error: `文档数据无法解码：${label}` };
  }
  if (!bytes || bytes.length === 0) return { ok: false, error: `文档数据为空：${label}` };
  if (bytes.length > MAX_WEB_DOCUMENT_BYTES) {
    return { ok: false, error: `文档过大：${label}（Web 附件单文档 ≤20MB；更大的文件请用 CLI --file，单文件上限 100 MiB）` };
  }
  return { ok: true, data: new Uint8Array(bytes), mime: MIME_BY_EXT[ext] || 'application/octet-stream', ext };
}

/**
 * 由 `built` 与 `body.attachments` 规划本轮要上传的非图片文档（v0.16.0 U-IMG）。
 *
 * 与 `appModeImagePlan` 同一口径：来源以 **`built.documents`**（buildUserContent 已做格式/体积校验）
 * 为准；直接调用方只给 `attachments` 时也兼容。文件名去掉路径，MIME/purpose 复用 CLI 同一张表；
 * 预算复用 `checkDocumentsBudget`（与 CLI 同源，不复制第二套）。
 * @param {any} built `buildUserContent()` 的产出
 * @param {any} [attachments] 请求体 `body.attachments`
 * @returns {{ok: true, documents: Array<{name: string, filename: string, data: Uint8Array, mime: string, purpose: string}>, error: string} | {ok: false, documents: Array<never>, error: string}}
 */
export function appModeDocumentPlan(built, attachments) {
  const list = Array.isArray(attachments) ? attachments : [];
  const builtDocs = built && Array.isArray(built.documents) ? /** @type {any[]} */ (built.documents) : [];
  const sources = builtDocs.length ? builtDocs : list.filter((a) => a && typeof a === 'object' && a.type === 'document');
  /** @type {Array<{name: string, filename: string, data: Uint8Array, mime: string, purpose: string}>} */
  const documents = [];
  for (let i = 0; i < sources.length; i += 1) {
    const src = sources[i] || {};
    const name = String(src.name || `文档${i + 1}`);
    const decoded = decodeDocumentDataUrl(src.dataUrl, name);
    if (!decoded.ok) return { ok: false, documents: [], error: decoded.error };
    const filename = String(name).split(/[\\/]/).pop() || `document.${decoded.ext}`;
    // decodeDocumentDataUrl 已按 MIME_BY_EXT 归一 MIME（与 CLI 同一张表）；这里不再重复查表，
    // 也避免与图片上传计划出现重复的源码锚点（变异批 batch137 ③ 的锚点必须唯一）。
    const mime = decoded.mime;
    documents.push({ name, filename, data: decoded.data, mime, purpose: purposeForFile(filename) });
  }
  if (documents.length) {
    const budget = checkDocumentsBudget(documents.map((doc) => ({ name: doc.filename, bytes: doc.data.length, purpose: doc.purpose })));
    if (!budget.ok) return { ok: false, documents: [], error: budget.error || '附件超出预算' };
  }
  return { ok: true, documents, error: '' };
}

/**
 * 本轮应用请求的 user content：无图片时保持**字符串**（行为不变）；有图片时为
 * `[{type:'text', text}, ...documentBlocks]`（文本块只在正文非空时加）。
 * @param {any} text
 * @param {any[]} [documentBlocks]
 * @returns {string|any[]}
 */
export function appUserContent(text, documentBlocks) {
  const blocks = Array.isArray(documentBlocks) ? documentBlocks.filter(Boolean) : [];
  const body = String(text ?? '');
  if (!blocks.length) return body;
  /** @type {any[]} */
  const content = [];
  if (body.trim()) content.push({ type: 'text', text: body });
  for (const block of blocks) content.push(block);
  return content;
}
