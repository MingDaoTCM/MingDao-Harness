// 批百四十六（v0.16.0，U-IMG）：图片识别修复 + Web 应用模式文档输入 + vision 指引 + 能力矩阵同步。
//
// 目标（每条把一处改回缺陷，`test/web-app-files.js` / `test/capability-matrix.js` 必须当场红）：
//   A. hasFiles / Files beta 头（3）：Web 传 streamAppChat 不再漏传 hasFiles；无附件不凭空带 beta 头；
//      文档也要算入 hasFiles（不能只看图片）；
//   B. 文档上传生命周期（8）：文档循环被跳过 / document 块丢失 / file_id 不登记清理 /
//      上传失败不拦截 / 失败文案不退化为图片 / 文档计划被忽略 / 过期秒数忽略配置 / purpose 误用 user_data；
//   C. 文档校验（6）：MIME 丢失 / 格式白名单失效 / dataURL 长度上限失效 / 解码字节上限失效 /
//      预算校验失效 / buildUserContent 文档分支或格式白名单被关掉；
//   D. vision 指引与家族正则（4）：文档闸门失效 / 闸门误伤图片 / 合计上限失效 / 应用模式指路被删 /
//      真实模型列表不列出 / 家族正则退回 flash-only；
//   E. 能力矩阵与前端入口（5）：文件输入 WebUI 退回 — / webuiEvidence 缺失或 token 造假 /
//      ASR note 退回非 CLI-only / 文件输入说明丢掉体积口径 / #fileInput 不再接受 PDF/Word/PPT。
//
// 用法：node test/mutate/batch146-app-suite.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const FILES = () => M.suite('test/web-app-files.js');
const CAP = () => M.suite('test/capability-matrix.js');

// ===========================================================================
// A. hasFiles / anthropic-beta: files-api-2025-04-14
// ===========================================================================
M.mutate({
  name: '① Web 传 streamAppChat 不再传 hasFiles（v0.15.0 实测无法识别图片的根因）',
  file: 'src/web/app-mode-run.js',
  from: '      hasFiles: uploadedFileIds.length > 0 || documentBlocks.length > 0,',
  to: '      hasFiles: false, // 变异：不传 hasFiles → 请求不带 files beta 头',
  expect: ['必须含 files beta'],
  run: FILES,
});

M.mutate({
  name: '② 无附件也带 hasFiles:true（凭空多出 files beta 头，旧请求行为被改）',
  file: 'src/web/app-mode-run.js',
  from: '      hasFiles: uploadedFileIds.length > 0 || documentBlocks.length > 0,',
  to: '      hasFiles: true, // 变异：无附件也带 beta 头',
  expect: ['不得带 anthropic-beta 头'],
  run: FILES,
});

M.mutate({
  name: '③ hasFiles 只看图片（仅文档上传时不带 files beta 头）',
  file: 'src/web/app-mode-run.js',
  from: '      hasFiles: uploadedFileIds.length > 0 || documentBlocks.length > 0,',
  to: '      hasFiles: imagePlan.images.length > 0, // 变异：文档不算 Files 引用',
  expect: ['带文档 → 请求头必须含 files beta'],
  run: FILES,
});

// ===========================================================================
// B. 文档上传生命周期（app-mode-run.js）
// ===========================================================================
M.mutate({
  name: '④ 文档上传循环被跳过（PDF/Word/PPT 永远不上传）',
  file: 'src/web/app-mode-run.js',
  from: '    for (const doc of docPlan.documents) {',
  to: '    for (const doc of []) { // 变异：文档不上传',
  expect: ['uploadAppFile 调一次'],
  run: FILES,
});

M.mutate({
  name: '⑤ 文档 document(file) 块不进本轮 user content（上传了却没随请求发送）',
  file: 'src/web/app-mode-run.js',
  from: '      documentBlocks.push(appDocumentBlock(String(uploadedDoc.fileId)));',
  to: '      // 变异：文档 document 块丢失',
  expect: ['文档 content = [text(persistText), document(file_doc)]'],
  run: FILES,
});

M.mutate({
  name: '⑥ 文档 file_id 不登记清理（上传后残留服务端）',
  file: 'src/web/app-mode-run.js',
  from: '      uploadedFileIds.push(String(uploadedDoc.fileId));',
  to: '      // 变异：文档 file_id 不登记清理',
  expect: ['有文档上传 → costComplete=false'],
  run: FILES,
});

M.mutate({
  name: '⑦ 文档上传失败不拦截（带空 file_id 继续发请求）',
  file: 'src/web/app-mode-run.js',
  from: '      if (!uploadedDoc?.ok || !uploadedDoc?.fileId) {',
  to: '      if (false) { // 变异：文档上传失败仍继续',
  expect: ['文档上传失败：不得发出应用接口请求'],
  run: FILES,
});

M.mutate({
  name: '⑧ 文档上传失败文案退化为「图片上传失败」（用户不知道是哪个附件失败）',
  file: 'src/web/app-mode-run.js',
  from: "        const message = `文档上传失败（${doc.name}）：${uploadedDoc?.error || '未返回 file_id'}`;",
  to: "        const message = `图片上传失败（${doc.name}）：${uploadedDoc?.error || '未返回 file_id'}`; // 变异：文档失败说成图片",
  expect: ['error 点名失败的文档'],
  run: FILES,
});

M.mutate({
  name: '⑨ 文档计划被拒绝也继续（带非法文件继续发请求）',
  file: 'src/web/app-mode-run.js',
  from: '    if (!docPlan.ok) {',
  to: '    if (false) { // 变异：文档计划拒绝被忽略',
  expect: ['文档计划拒绝：不发请求'],
  run: FILES,
});

M.mutate({
  name: '⑩ 文档过期秒数忽略 appApi.fileExpiresSeconds（固定 3600）',
  file: 'src/web/app-mode-run.js',
  from: '      const docExpires = appCfg.fileExpiresSeconds ?? APP_FILE_DEFAULT_EXPIRES_SECONDS;',
  to: '      const docExpires = 3600; // 变异：忽略 appApi.fileExpiresSeconds',
  expect: ['expiresAfterSeconds 取 appApi.fileExpiresSeconds'],
  run: FILES,
});

// ===========================================================================
// C. 文档校验（app-files.js / attachments.js）
// ===========================================================================
M.mutate({
  name: '⑪ 文档上传 purpose 误用 user_data（套错 32MiB 闸 / 服务端不做版面解析）',
  file: 'src/web/app-files.js',
  from: '    documents.push({ name, filename, data: decoded.data, mime, purpose: purposeForFile(filename) });',
  to: "    documents.push({ name, filename, data: decoded.data, mime, purpose: 'user_data' }); // 变异：文档 purpose 误用 user_data",
  expect: ['PDF purpose 与 CLI 同源'],
  run: FILES,
});

M.mutate({
  name: '⑫ 文档上传 MIME 丢失（PDF 变成 application/octet-stream）',
  file: 'src/web/app-files.js',
  from: "    const mime = decoded.mime;\n    documents.push({ name, filename, data: decoded.data, mime, purpose: purposeForFile(filename) });",
  to: "    const mime = 'application/octet-stream'; // 变异：文档 MIME 丢失\n    documents.push({ name, filename, data: decoded.data, mime, purpose: purposeForFile(filename) });",
  expect: ['PDF MIME 取 CLI 同一张 MIME_BY_EXT'],
  run: FILES,
});

M.mutate({
  name: '⑬ 文档格式白名单失效（.exe 也能按 PDF 上传）',
  file: 'src/web/app-files.js',
  from: "  if (!WEB_DOCUMENT_EXTS.includes(ext)) {\n    return { ok: false, error: `文档格式不支持：${label}（仅 PDF/Word/PPT：pdf/doc/docx/ppt/pptx）` };",
  to: "  if (false) { // 变异：文档格式白名单失效\n    return { ok: false, error: `文档格式不支持：${label}（仅 PDF/Word/PPT：pdf/doc/docx/ppt/pptx）` };",
  expect: ['非白名单文档拒绝'],
  run: FILES,
});

M.mutate({
  name: '⑭ 文档 dataURL 长度上限失效（超大 base64 直通上传）',
  file: 'src/web/app-files.js',
  from: '  if (s.length > MAX_WEB_DOCUMENT_DATAURL) {',
  to: '  if (false) { // 变异：dataURL 长度上限失效',
  expect: ['计划阶段拦 dataURL 超限文档'],
  run: FILES,
});

M.mutate({
  name: '⑮ 文档解码后字节上限失效（dataURL 未超限但 >20MB 也放行）',
  file: 'src/web/app-files.js',
  from: '  if (bytes.length > MAX_WEB_DOCUMENT_BYTES) {',
  to: '  if (false) { // 变异：解码字节上限失效',
  expect: ['计划阶段拦解码后 >20MB 的文档'],
  run: FILES,
});

M.mutate({
  name: '⑯ 文档预算校验失效（超过 DOC_MAX_FILES 仍放行）',
  file: 'src/web/app-files.js',
  from: "    if (!budget.ok) return { ok: false, documents: [], error: budget.error || '附件超出预算' };",
  to: '    void budget; // 变异：文档预算校验被绕过',
  expect: ['超过 DOC_MAX_FILES 拒绝（单源预算）'],
  run: FILES,
});

M.mutate({
  name: '⑰ buildUserContent 文档分支被关掉（文档附件静默丢弃）',
  file: 'src/web/attachments.js',
  from: "    } else if (a.type === 'document') {",
  to: '    } else if (false) { // 变异：文档附件被忽略',
  expect: ['落盘占位 [文档：name]'],
  run: FILES,
});

M.mutate({
  name: '⑱ buildUserContent 文档格式白名单失效（.exe 也被当文档附件收下）',
  file: 'src/web/attachments.js',
  from: "      if (!WEB_DOCUMENT_EXTS.includes(ext)) {\n        return { error: `文档格式不支持：${docName}（仅 PDF/Word/PPT：pdf/doc/docx/ppt/pptx）` };",
  to: "      if (false) { // 变异：build 文档格式白名单失效\n        return { error: `文档格式不支持：${docName}（仅 PDF/Word/PPT：pdf/doc/docx/ppt/pptx）` };",
  expect: ['非 PDF/Word/PPT 扩展名拒绝'],
  run: FILES,
});

// ===========================================================================
// D. 文档闸门 / 合计上限 / vision 指引 / 家族正则
// ===========================================================================
M.mutate({
  name: '⑲ 文档应用模式闸门失效（普通 Agent 模式也放行 PDF/Word/PPT）',
  file: 'src/web/attachments.js',
  from: "  return { ok: !hasDocuments || appMode === true, error: hasDocuments && appMode !== true ? DOCUMENT_APP_MODE_ONLY_ERROR : '' };",
  to: "  return { ok: true, error: '' }; // 变异：文档闸门失效",
  expect: ['普通 Agent 模式不得放行 PDF 文档'],
  run: FILES,
});

M.mutate({
  name: '⑳ 文档闸门误伤普通图片附件（有附件就按文档拒绝）',
  file: 'src/web/attachments.js',
  from: "  const hasDocuments = list.some((a) => a && typeof a === 'object' && a.type === 'document');",
  to: '  const hasDocuments = list.length > 0; // 变异：图片也被当文档',
  expect: ['普通 Agent 模式图片不受文档闸门影响'],
  run: FILES,
});

M.mutate({
  name: '㉑ Web 附件 dataURL 合计上限被放大（两张大文档挤爆 40MB 请求体）',
  file: 'src/web/attachments.js',
  from: 'export const MAX_WEB_ATTACHMENTS_DATAURL = 36 * 1024 * 1024;',
  to: 'export const MAX_WEB_ATTACHMENTS_DATAURL = 1024 * 1024 * 1024; // 变异：合计上限失效',
  expect: ['全部附件 dataURL 合计 >36MB 拒绝'],
  run: FILES,
});

M.mutate({
  name: '㉒ vision 拒绝文案删掉「应用模式」这条可操作路径',
  file: 'src/web/attachments.js',
  from: "    '④ 或开启应用模式（🔍）：应用模式的图片经 DeepSeek Files API 上传，不依赖当前 Agent 模型是否支持视觉。'",
  to: "    '④ 或使用其他模型。' // 变异：删掉应用模式指路",
  expect: ['拒绝文案给出可操作路径：应用模式'],
  run: FILES,
});

M.mutate({
  name: '㉓ vision 拒绝文案不列出模型发现里的真实视觉模型（用户仍不知切到哪个）',
  file: 'src/web/attachments.js',
  from: "    ? `当前模型列表里检测到的视觉模型：${models.join('、')}——在「会话设置 › 模型」切换到其中之一后重试（或直接使用应用模式）。`",
  to: "    ? '' // 变异：不列真实模型",
  expect: ['有真实模型列表时必须列出模型名（不是写死的示例）'],
  run: FILES,
});

M.mutate({
  name: '㉔ vision 家族正则退回只认 flash-vision（DeepSeek-V4.1-Vision / deepseek-v4-vision 不再被识别）',
  file: 'src/models.js',
  from: '    match: /^deepseek(?:[\\s_-]*v?\\d+(?:[.\\s_-]*\\d+)?)?(?:[\\s_-]*(?:flash|pro))?[\\s_-]*vision/i,',
  to: '    match: /^deepseek(?:[\\s_-]*v?\\d+(?:[.\\s_-]*\\d+)?)?[\\s_-]*flash[\\s_-]*vision/i, // 变异：只认 flash-vision',
  expect: ['vision 家族正则必须覆盖 DeepSeek-V4.1-Vision 1017'],
  run: FILES,
});

// ===========================================================================
// E. 能力矩阵 + 前端入口
// ===========================================================================
M.mutate({
  name: '㉕ 文件输入（Files）WebUI 列退回 —（Web 已接入却仍标未接）',
  file: 'src/web/capability-matrix.js',
  from: "    name: '文件输入（Files）',\n    cli: true,\n    webui: true,",
  to: "    name: '文件输入（Files）',\n    cli: true,\n    webui: false,",
  expect: ['CLI / WebUI 可用性必须与设计稿一致'],
  run: CAP,
});

M.mutate({
  name: '㉖ 文件输入 webuiEvidence 被删（WebUI ✓ 变成空话）',
  file: 'src/web/capability-matrix.js',
  from: "    webuiEvidence: {\n      file: 'src/web/app-mode-run.js',\n      tokens: ['hasFiles: uploadedFileIds.length > 0 || documentBlocks.length > 0', 'appModeDocumentPlan', 'appDocumentBlock'],\n      label: 'src/web/app-mode-run.js 上传图片/文档到 Files API 并以 document 块引用（带 files beta 头）',\n    },\n",
  to: '',
  expect: ['的 WebUI ✓ 必须带 webuiEvidence'],
  run: CAP,
});

M.mutate({
  name: '㉗ 文件输入 webuiEvidence token 造假（指向源码里不存在的符号）',
  file: 'src/web/capability-matrix.js',
  from: "      tokens: ['hasFiles: uploadedFileIds.length > 0 || documentBlocks.length > 0', 'appModeDocumentPlan', 'appDocumentBlock'],",
  to: "      tokens: ['hasFiles: uploadedFileIds.length > 0 || documentBlocks.length > 0', 'appModeDocumentPlanX', 'appDocumentBlock'],",
  expect: ['文件输入（Files） 的 WebUI 证据'],
  run: CAP,
});

M.mutate({
  name: '㉘ ASR note 退回「CLI --asr」（不再如实写 CLI-only / v0.16.0 保留）',
  file: 'src/web/capability-matrix.js',
  from: "    note: 'CLI-only（WebUI 未接，v0.16.0 如实保留）',\n    evidence: { file: 'src/commands/app.js', tokens: ['--asr'],",
  to: "    note: 'CLI --asr',\n    evidence: { file: 'src/commands/app.js', tokens: ['--asr'],",
  expect: ['必须如实标 CLI-only'],
  run: CAP,
});

M.mutate({
  name: '㉙ 文件输入说明丢掉 Web 20MB / 明细口径（只写「Web 输入」）',
  file: 'src/web/capability-matrix.js',
  from: 'Web 输入单文档 ≤20MB、总 base64 ≤36MB）',
  to: 'Web 输入）',
  expect: ['文件输入行必须如实写明 Web 与 CLI 的体积口径差异'],
  run: CAP,
});

M.mutate({
  name: '㉚ #fileInput 不再接受 PDF/Word/PPT（前端选不到文档）',
  file: 'src/web/index.html',
  from: ',.css,.pdf,.doc,.docx,.ppt,.pptx',
  to: ',.css',
  expect: ['#fileInput accept 必须允许 PDF/Word/PPT'],
  run: FILES,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
