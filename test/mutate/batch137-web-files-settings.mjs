// 批百三十七（v0.14.0）：Web 应用模式 Files 图片支持 + 应用模式设置补齐（审计 M-11）。
//
// 目标（每条把一处改回缺陷，`test/web-app-files.js` 必须当场红）：
//   · 图片上传：purpose 误用 user_data / MIME 丢失 / 预算校验失效 / 过期秒数忽略配置 /
//     document 块错用 image / 无图仍发数组 / 本轮 user 丢掉 document 块；
//   · 清理生命周期：cleanupFiles=false 仍删 / 默认不删 / 只删第一张 / 删除失败静默；
//   · 记账：有图片时 filePages 仍写 0（未完整计价被抹掉）；
//   · 上传失败：不拦截（带无效 file_id 继续发请求）；
//   · 历史：maxTurns 忽略配置 / 裁剪不发 banner / 数组 content 被字符串化；
//   · 披露：`evil.api.deepseek.com` 子域被当官方；
//   · 设置：/api/config 不校验 maxTurns / cleanupFiles / 未知字段 / 写盘失败先改内存 / 合并丢字段；
//   · 前端：UI 闸门重新拦截图片 / server 回退 vision 旁路 / 设置控件缺失 / 表单不收集 appApi / 失败不回退。
//
// 用法：node test/mutate/batch137-web-files-settings.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const FILES = () => M.suite('test/web-app-files.js');

// ===========================================================================
// A. 图片上传 / 引用
// ===========================================================================

// ① 图片 purpose 误用 user_data（套错 32MiB 闸 / 服务端不做版面解析）
M.mutate({
  name: '① 图片上传 purpose 误用 user_data（不再与 CLI 同口径 rich_layout_recognition）',
  file: 'src/web/app-files.js',
  from: "    images.push({ name: src.name, filename, data: decoded.data, mime, purpose: purposeForFile(filename) });",
  to: "    images.push({ name: src.name, filename, data: decoded.data, mime, purpose: 'user_data' }); // 变异：图片 purpose 误用 user_data",
  expect: ['图片 purpose 与 CLI 同口径（rich_layout_recognition）'],
  run: FILES,
});

// ② dataURL 白名单放宽到 svg（图片格式校验失效）
M.mutate({
  name: '② 图片 dataURL 白名单放宽（svg+xml 被当可上传图片）',
  file: 'src/web/app-files.js',
  from: 'const IMAGE_DATA_URL_RE = /^data:image\\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/=\\s]+)$/i;',
  to: 'const IMAGE_DATA_URL_RE = /^data:image\\/(png|jpeg|gif|webp|svg\\+xml);base64,([A-Za-z0-9+/=\\s]+)$/i; // 变异：svg 放行',
  expect: ['非白名单图片格式拒绝'],
  run: FILES,
});

// ③ 上传 MIME 丢失（multipart 变成 application/octet-stream）
M.mutate({
  name: '③ 上传 MIME 丢失（强制 application/octet-stream）',
  file: 'src/web/app-files.js',
  from: '    const mime = MIME_BY_EXT[extOf(filename)] || decoded.mime;',
  to: "    const mime = 'application/octet-stream'; // 变异：MIME 丢失",
  expect: ['MIME'],
  run: FILES,
});

// ④ 预算校验失效（>20 张也放行上传）
M.mutate({
  name: '④ checkDocumentsBudget 失效（>20 张图片仍放行）',
  file: 'src/web/app-files.js',
  from: "    if (!budget.ok) return { ok: false, images: [], error: budget.error || '附件超出预算' };",
  to: '    void budget; // 变异：预算校验被绕过',
  expect: ['超过 DOC_MAX_FILES 拒绝（单源预算）'],
  run: FILES,
});

// ⑤ 引用块错用 image（DS-16：Files 引用只接受 document）
M.mutate({
  name: '⑤ 图片引用块错用 image（不是 document；DS-16 回归）',
  file: 'src/web/app-files.js',
  from: "  return { type: 'document', source: { type: 'file', file_id: String(fileId) } };",
  to: "  return { type: 'image', source: { type: 'file', file_id: String(fileId) } }; // 变异：用 image 块引用 file_id",
  expect: ['引用块一律 document(file)（DS-16，图片也是）'],
  run: FILES,
});

// ⑥ 无图也发内容块数组（字符串 content 行为回归）
M.mutate({
  name: '⑥ 无图片也发数组 content（无图保持字符串的旧行为被破坏）',
  file: 'src/web/app-files.js',
  from: '  if (!blocks.length) return body;',
  to: "  if (!blocks.length) return [{ type: 'text', text: body }]; // 变异：无图也发数组",
  expect: ['无 document 块 → 保持字符串'],
  run: FILES,
});

// ⑦ 过期秒数忽略配置（固定 3600）
M.mutate({
  name: '⑦ expiresAfterSeconds 忽略 appApi.fileExpiresSeconds（固定 3600）',
  file: 'src/web/app-mode-run.js',
  from: '          expiresAfterSeconds: appCfg.fileExpiresSeconds ?? APP_FILE_DEFAULT_EXPIRES_SECONDS,',
  to: '          expiresAfterSeconds: 3600, // 变异：忽略 appApi.fileExpiresSeconds',
  expect: ['expiresAfterSeconds 取 appApi.fileExpiresSeconds'],
  run: FILES,
});

// ⑧ 本轮 user 丢掉 document 块（图片上传了却不进请求）
M.mutate({
  name: '⑧ 本轮 user content 丢掉 document 块（图片上传了却没进请求）',
  file: 'src/web/app-mode-run.js',
  from: '    const currentUserContent = appUserContent(appUser.text, documentBlocks);',
  to: '    const currentUserContent = appUserContent(appUser.text, []); // 变异：丢掉 document 块',
  expect: ['带图片本轮 user content 是数组'],
  run: FILES,
});

// ===========================================================================
// B. 清理生命周期 / 记账 / 上传失败
// ===========================================================================

// ⑨ 默认不清理（cleanupEnabled 恒 false → 文件留在服务端）
M.mutate({
  name: '⑨ 默认不清理上传文件（cleanupEnabled 恒 false）',
  file: 'src/web/app-mode-run.js',
  from: '    cleanupEnabled = appCfg.cleanupFiles !== false;',
  to: '    cleanupEnabled = false; // 变异：永不 DELETE',
  expect: ['结束后 DELETE 一次'],
  run: FILES,
});

// ⑩ cleanupFiles=false 仍删除（用户选择保留被忽略）
M.mutate({
  name: '⑩ cleanupFiles=false 仍 DELETE（不尊重用户保留选择）',
  file: 'src/web/app-mode-run.js',
  from: '    cleanupEnabled = appCfg.cleanupFiles !== false;',
  to: '    cleanupEnabled = true; // 变异：忽略 cleanupFiles=false',
  expect: ['cleanupFiles=false 时不得 DELETE'],
  run: FILES,
});

// ⑪ 只删第一张（多图只清一张，其余残留）
M.mutate({
  name: '⑪ 多图只 DELETE 第一张（其余 file_id 残留服务端）',
  file: 'src/web/app-mode-run.js',
  from: '    for (const fileId of uploadedFileIds) {',
  to: '    for (const fileId of uploadedFileIds.slice(0, 1)) { // 变异：只删第一张',
  expect: ['两个 file_id 都 DELETE'],
  run: FILES,
});

// ⑫ 删除失败静默（不告警）
M.mutate({
  name: '⑫ 删除失败静默吞掉（不发含 file_id 的 banner）',
  file: 'src/web/app-mode-run.js',
  from: '      if (r?.ok) continue;',
  to: '      if (r?.ok || true) continue; // 变异：删除失败静默',
  expect: ['删除失败必须发含 file_id 的 banner（可见告警）'],
  run: FILES,
});

// ⑬ 有图片时 filePages 仍写 0（成本「未完整计价」被抹成已知 0）
M.mutate({
  name: '⑬ 有图片上传时 filePages 仍写 0（costComplete 假阳）',
  file: 'src/web/app-mode-run.js',
  from: '        filePages: uploadedFileIds.length > 0 ? null : 0,',
  to: '        filePages: 0, // 变异：图片页数未知被写成已知 0',
  expect: ['有图片上传 → costComplete=false（filePages 未知）'],
  run: FILES,
});

// ⑭ 上传失败不拦截（带无效 file_id 继续发请求）
M.mutate({
  name: '⑭ 图片上传失败不拦截（带空/无效 file_id 继续发请求）',
  file: 'src/web/app-mode-run.js',
  from: '      if (!uploaded?.ok || !uploaded?.fileId) {',
  to: '      if (false) { // 变异：上传失败仍继续',
  expect: ['上传失败：不得发出应用接口请求'],
  run: FILES,
});

// ===========================================================================
// C. 历史裁剪 / 数组 content / 接收方披露
// ===========================================================================

// ⑮ maxTurns 忽略 appApi 配置（永远默认 8）
M.mutate({
  name: '⑮ appMaxTurnsOf 忽略 appApi.maxTurns（永远返回 8）',
  file: 'src/web/app-mode.js',
  from: '  return Number.isInteger(n) && n >= 1 && n <= APP_MAX_TURNS_LIMIT ? n : APP_DEFAULT_MAX_TURNS;',
  to: '  return APP_DEFAULT_MAX_TURNS; // 变异：忽略配置的历史轮数',
  expect: ['appMaxTurnsOf 读 appApi.maxTurns'],
  run: FILES,
});

// ⑯ 发生裁剪但不发 banner（静默截断回归）
M.mutate({
  name: '⑯ 历史被裁剪但不发 banner（静默截断回归）',
  file: 'src/web/app-mode-run.js',
  from: '    if (appTurnCount(session.messages) > maxTurns) {',
  to: '    if (false) { // 变异：裁剪不提示',
  expect: ['发生裁剪必须发可见 banner「应用模式仅带最近 8 轮对话」'],
  run: FILES,
});

// ⑰ buildAppMessages 把数组 content 字符串化（document 块被压成文本）
M.mutate({
  name: '⑰ buildAppMessages 把本轮数组 content 字符串化（document 块被压成文本）',
  file: 'src/web/app-mode.js',
  from: "  out.push({ role: 'user', content: Array.isArray(text) ? cloneProtocol(text) : typeof text === 'string' ? text : String(text ?? '') });",
  to: "  out.push({ role: 'user', content: Array.isArray(text) ? String(text) : typeof text === 'string' ? text : String(text ?? '') }); // 变异：数组被字符串化",
  expect: ['本轮数组 content 进入 messages'],
  run: FILES,
});

// ⑱ 子域伪装被标为官方（旧的 /deepseek/ 子串判据回归）
M.mutate({
  name: '⑱ evil.api.deepseek.com 子域被标为官方（子串判据回归）',
  file: 'src/web/app-mode.js',
  from: '  const official = APP_API_OFFICIAL_ORIGINS.includes(ep.origin);',
  to: '  const official = /deepseek/i.test(ep.origin); // 变异：任意子域都算官方',
  expect: ['子域伪装不得被标为官方'],
  run: FILES,
});

// ===========================================================================
// D. 设置 API / 前端接线
// ===========================================================================

// ⑲ /api/config 不校验 maxTurns（0/51/1.5 落盘）
M.mutate({
  name: '⑲ /api/config 不校验 appApi.maxTurns（越界/小数落盘）',
  file: 'src/web/routes/domains/config.js',
  from: '    if (!Number.isInteger(n) || n < 1 || n > APP_MAX_TURNS_LIMIT) {',
  to: '    if (false) { // 变异：不校验 maxTurns',
  expect: ['maxTurns=0 必须 400，实际 200'],
  run: FILES,
});

// ⑳ /api/config 不校验 cleanupFiles（字符串 "false" 被接受）
M.mutate({
  name: '⑳ /api/config 不校验 appApi.cleanupFiles（字符串 false 被接受）',
  file: 'src/web/routes/domains/config.js',
  from: "    if (typeof patch.cleanupFiles !== 'boolean') {",
  to: '    if (false) { // 变异：不校验 cleanupFiles',
  expect: ['cleanupFiles 字符串 必须 400，实际 200'],
  run: FILES,
});

// ㉑ /api/config 静默忽略未知 appApi 字段（用户设置被吞）
M.mutate({
  name: '㉑ /api/config 静默忽略未知 appApi 字段（未知字段不报 400）',
  file: 'src/web/routes/domains/config.js',
  from: '  if (unknown.length) {',
  to: '  if (false) { // 变异：未知字段静默忽略',
  expect: ['未知字段 必须 400，实际 200'],
  run: FILES,
});

// ㉒ 写盘失败前已改内存 cfg（draft→persist→commit 违约）
M.mutate({
  name: '㉒ 写盘失败也先改内存 cfg.appApi（draft→persist→commit 违约）',
  file: 'src/web/routes/domains/config.js',
  from: '      draft.appApi = merged.value;',
  to: '      draft.appApi = merged.value; cfg.appApi = merged.value; // 变异：persist 前先改内存',
  expect: ['写盘失败不得提交内存 cfg（appApi 原样）'],
  run: FILES,
});

// ㉓ 部分更新把现有 appApi 其它字段丢掉
M.mutate({
  name: '㉓ 部分更新丢弃现有 appApi 其它字段（只留本次提交的）',
  file: 'src/web/routes/domains/config.js',
  from: "  const value = { ...(current && typeof current === 'object' ? current : {}) };",
  to: '  const value = {}; // 变异：清除未提交的 appApi 字段',
  expect: ['未提交的 appApi 其它字段保留（title）'],
  run: FILES,
});

// ㉔ UI 闸门重新拦截图片
M.mutate({
  name: '㉔ UI 附件闸门重新拦截图片（appModeAttachmentGate 回归）',
  file: 'src/web/viewmodel.js',
  from: "  return { ok: true, images, texts: list.length - images, error: '' };",
  to: "  return { ok: images === 0, images, texts: list.length - images, error: images > 0 ? '应用模式暂不支持图片附件' : '' }; // 变异：重新拦截图片",
  expect: ['UI 闸门允许图片'],
  run: FILES,
});

// ㉕ server 回退 vision 旁路（应用模式图片又被 Agent vision 校验拒绝）
M.mutate({
  name: '㉕ server 回退应用模式 vision 旁路（图片按 Agent 模型 vision 拒绝）',
  file: 'src/web/server.js',
  from: 'const built = buildUserContent(userMessage, body.attachments, visionSupported || body.appMode === true);',
  to: 'const built = buildUserContent(userMessage, body.attachments, visionSupported); // 变异：去掉应用模式旁路',
  expect: ['应用模式请求放行 buildUserContent 的图片校验（不看 Agent 模型 vision）'],
  run: FILES,
});

// ㉖ 设置面板缺失历史轮数控件
M.mutate({
  name: '㉖ 设置面板缺少历史轮数控件（#appApiMaxTurnsInput 被改名）',
  file: 'src/web/index.html',
  from: 'id="appApiMaxTurnsInput"',
  to: 'id="appApiMaxTurnsInputX"',
  expect: ['设置面板必须有 #appApiMaxTurnsInput'],
  run: FILES,
});

// ㉗ 设置表单不收集 appApi 子字段（保存时丢失）
M.mutate({
  name: '㉗ readSettingsForm 不提交 appApi 子字段（应用模式设置保存丢失）',
  file: 'src/web/app.js',
  from: '  if(Object.keys(appApi).length) payload.appApi=appApi;',
  to: '  if(false) payload.appApi=appApi; // 变异：不提交 appApi',
  expect: ['readSettingsForm.appApi 收集全部应用模式子字段'],
  run: FILES,
});

// ㉘ 保存失败不回退应用模式控件
M.mutate({
  name: '㉘ 保存失败不回退应用模式控件（界面与生效状态相反）',
  file: 'src/web/app.js',
  from: '    if(appApiSettingsCache) applyAppApiSettingsUI(appApiSettingsCache);',
  to: '    void 0; // 变异：失败不回退控件',
  expect: ['保存失败必须把 appApi 控件回退到当前生效态'],
  run: FILES,
});

const okAll = M.report();
process.exit(okAll ? 0 : 1);
