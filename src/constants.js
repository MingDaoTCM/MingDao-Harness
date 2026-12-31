// 内核 / 服务端共享常量（v0.16.0 A-2 分层倒置：从 src/web/constants.js 迁出内核需要的部分）。
//
// 为什么只迁 `MAX_FILE_READ_BYTES`（而不是整套搬走再让 web/constants.js re-export）：
// `src/web/constants.js` 会被**浏览器直接加载**（同源伺服 `/constants.js`，app.js / app-files.js /
// attachments.js 都 import 它）。浏览器里 `export ... from '../constants.js'` 会解析到 `/constants.js`
// ——也就是它自己（循环 import）→ 前端整页初始化失败；而 `/constants.js` 只有 src/web/ 下的同名文件。
// 因此浏览器要用的常量（附件/并发/图片上限、CSP hash、SECURITY_HEADERS）留在 web/constants.js 保持
// 零依赖可直载；只把内核（fs 工具等）需要的、浏览器不 import 的数值放到本模块，避免两处定义漂移。
// 本文件保持零依赖纯 ESM（Node 与浏览器皆可 import，便于将来继续上收更多共享常量）。

/** read/edit 工具单文件读取上限（独立语义，非附件上限）；唯一来源，web/constants.js 不再重复定义。 */
export const MAX_FILE_READ_BYTES = 5 * 1024 * 1024;
