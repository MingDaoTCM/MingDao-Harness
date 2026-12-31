// 前端 + 服务端共享常量（零依赖纯 ESM，浏览器与 Node 均可 import）。
// 单源化（v0.2.8 B2）：附件上限 / 并发上限等数值只在此定义，
// 防 app.js（客户端预检）/ attachments.js（服务端校验）/ app-files.js（dataURL 上限）漂移。
//
// v0.16.0（A-2 分层倒置）：`MAX_FILE_READ_BYTES`（内核 fs 工具读取上限）已迁至 `src/constants.js`。
// 本文件**必须保持零依赖**：它被浏览器直接加载（同源 `/constants.js`），若从 `../constants.js`
// re-export 会在浏览器解析成 `/constants.js` 自身（循环 import）→ 前端初始化失败；而 `/constants.js`
// 只能伺服 src/web 下的同名文件。因此浏览器要用的常量仍在此定义，内核要用的放 src/constants.js。
export const MAX_CONCURRENT = 8; // 并发任务上限（server 与任务面板共用）
export const MAX_ATTACHMENTS = 4; // 单次最多附件数
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 单张图片原图上限（5MB）
export const MAX_IMAGE_DATAURL = 7 * 1024 * 1024; // base64 膨胀 1.33 倍后的 dataURL 上限（≈5MB 原图）
export const MAX_TEXT_BYTES = 200 * 1024; // 文本附件上限（200KB）

// 安全响应头（v0.4.6）：CSP 的 frame-ancestors **不支持 meta 标签**（写在 index.html 的 meta 里
// 会被浏览器忽略），必须由 HTTP 头下发。缺它时任意网页可用 iframe 嵌 WebUI 并叠透明浮层，把用户
// 点击导向权限弹窗的「允许」按钮——即点击劫持绕过人工确认。服务端两处出口（HTML 壳 / JSON API）共用。
//
// v0.14.0（审计 M-10）：从仅 frame-ancestors 扩为**完整 CSP 纵深**——即便某条渲染路径漏转义，
// 也无法加载外部脚本（script-src 仅 self + 主题内联脚本 hash）、外传数据（connect-src 'self'）、
// 嵌对象或提交表单。约定：
//   · 唯一的内联脚本是 index.html <head> 的主题预注入 IIFE，用 sha256 hash 精确放行（改那段脚本
//     必须同步 `THEME_INLINE_SCRIPT_SHA256` 与 index.html meta 里的 hash；test/web-security-headers.js
//     会对着 index.html 实际内容重算，忘改就红）；
//   · 样式仍允许 'unsafe-inline'（整页 <style> + 脚本设置的 style 属性），其余一律收紧；
//   · 兼容性已核对：app.js 的事件均用 DOM 属性赋值（`.onclick=`，不是 HTML 内联属性），
//     无 eval/new Function、无 <form>/<base>、无外部 CDN 脚本/字体；且 index.html 已有同一策略的
//     meta CSP，本头只是把 frame-ancestors/base-uri/form-action 一并从 HTTP 层补齐。
export const THEME_INLINE_SCRIPT_SHA256 = 'sha256-smTl9SVsXKsFUWSuNHxo/Ejgd4Mu9TQjxlX8y9yA1qw=';
export const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    `script-src 'self' '${THEME_INLINE_SCRIPT_SHA256}'`,
    "style-src 'self' 'unsafe-inline'",
    // v0.15.0（RR-6）：img-src 不放开 https:——外部图片统一以「链接形式」打开而非内联 <img>，
    // 避免任意远程资源加载引入的追踪/请求面。若未来产品确需内联外链图片，再评估放开并同步此处与文档。
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
