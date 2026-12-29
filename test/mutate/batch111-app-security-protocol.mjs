// 批一百一十一（v0.12.6，道A）：应用模式凭据/端点/预算/语音/文件生命周期/配置事务 变异验证。
//
// 目标（v0.12.5 审计）：
//   · H-03（代码审计报告）：应用模式 Key 发往其他服务商 baseUrl → 端点只认 appApi.baseUrl/env/官方根；
//   · H-02（代码审计报告）：Web 自定义模型任意 envKey + getStoredKey('custom') 回退；
//   · H-02（完整审计）：文件预算伪闸（原文件合计 32 MiB）→ 100 MiB / user_data 32 MiB / 20 个；
//   · M-03（完整审计）：TTS 汉字计 2 计费字符 + ASR 采样率/声道白名单；
//   · H-05（完整审计）：上传 expires_after（默认 1h）+ DELETE 清理 + 删除失败可见告警 + cleanupFiles 开关；
//   · M-01（完整审计）：配置保存失败不得污染内存/Key/autostart（draft → persist → commit）。
//
// 每条把修复改回缺陷后，对应套件必须**非零退出且输出含 expect 关键词**（断言原文）。
//
// 覆盖（26 条）：
//   端点（ENDPOINT）：Web 回退 cfg.baseUrl / CLI 回退 resolver.baseUrl / 忽略 appApi.baseUrl / allowlist 失效；
//   envKey（LIFE）：addCustom 接受 envKey / testCustom 不剥离 envKey / 恢复 custom 回退；
//   事务（LIFE）：addCustom draft 别名 cfg / removeCustom 先删 Key / autostart 先执行；
//   预算（CONTRACT）：富解析 100 MiB / user_data 32 MiB / purpose 失效 / 数量 20 差一；
//   语音（CONTRACT）：TTS 汉字计 1 / TTS 边界差一 / ASR 采样率白名单失效 / 3 声道放行；
//   文件（LIFE）：不传 expires_after / 默认过期 0 / finally 不清理 / 吞删除失败告警 / 忽略 cleanupFiles=false /
//     upload 不传配置的过期秒数 / DELETE 端点写错 / deleted:false 当成功 / 删除只删第一个。
//
// 用法：node test/mutate/batch111-app-security-protocol.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const ENDPOINT = () => M.suite('test/app-endpoint-binding.js');
const LIFE = () => M.suite('test/app-security-lifecycle.js');
const CONTRACT = () => M.suite('test/deepseek-app-contract.js');

const APP = 'src/deepseek-app.js';
const CMD = 'src/commands/app.js';
const RUN = 'src/web/app-mode-run.js';
const CONFIG = 'src/web/routes/domains/config.js';
const PROVIDERS = 'src/providers/index.js';
const PROTOCOL = 'src/app-protocol.js';

// ===========================================================================
// H-03：应用模式端点绑定
// ===========================================================================

// ① Web 应用模式把全局 cfg.baseUrl 拼回端点：openai 配置下 DeepSeek Key 又被发往 api.openai.com。
M.mutate({
  name: '① H-03 Web 端点回退到全局 cfg.baseUrl',
  file: RUN,
  // v0.14.0（M-11）：appBaseUrl/appApiKey 在清理闭包外层声明（供 finally 清理用），锚点跟随。
  from: "    appBaseUrl = String(appProvider.baseUrl || '');",
  to: "    appBaseUrl = String(cfg?.baseUrl || appProvider.baseUrl || ''); // 变异：应用端点回退到全局 baseUrl",
  expect: ['Web 请求必须发往 api.deepseek.com'],
  run: ENDPOINT,
});

// ② CLI 端点回到 resolver 的 baseUrl（旧实现就是 normalizeAppBaseUrl(pc.baseUrl)）。
M.mutate({
  name: '② H-03 CLI 端点回退到 resolveProviderConfig().baseUrl',
  file: CMD,
  from: '  const baseUrl = normalizeAppBaseUrl(appProvider.baseUrl);',
  to: '  const baseUrl = normalizeAppBaseUrl((overrides.resolveProviderConfig || resolveProviderConfig)(cfg, model)?.baseUrl || appProvider.baseUrl); // 变异：CLI 端点回到 provider resolver 的 baseUrl',
  expect: ['CLI 请求端点必须是 DeepSeek 官方根'],
  run: ENDPOINT,
});

// ③ appApi.baseUrl 覆盖被忽略：显式应用端点配置不生效。
M.mutate({
  name: '③ H-03 忽略 appApi.baseUrl 覆盖',
  file: APP,
  from: '  const chosenRaw = envRaw || configuredRaw || APP_API_DEFAULT_BASE_URL;',
  to: '  const chosenRaw = envRaw || APP_API_DEFAULT_BASE_URL; // 变异：忽略 appApi.baseUrl',
  expect: ['appApi.baseUrl 必须生效'],
  run: ENDPOINT,
});

// ④ origin allowlist 形同虚设（任何 origin 都放行）。
M.mutate({
  name: '④ H-03 origin allowlist 恒真',
  file: APP,
  from: "  return Array.isArray(allowedOrigins) && allowedOrigins.includes(String(origin || ''));",
  to: '  return true; // 变异：allowlist 形同虚设',
  expect: ['openai origin 不在默认允许列表'],
  run: ENDPOINT,
});

// ===========================================================================
// H-02：envKey / 旧 custom 回退
// ===========================================================================

// ⑤ addCustom 重新接受任意 envKey（H-02 原缺陷）。
M.mutate({
  name: '⑤ H-02 addCustom 接受任意 envKey',
  file: CONFIG,
  from: "  if (String(body.envKey || '').trim()) {\n    return json(res, 400, {\n      code: 'CUSTOM_ENVKEY_FORBIDDEN',",
  to: "  if (false && String(body.envKey || '').trim()) {\n    return json(res, 400, {\n      code: 'CUSTOM_ENVKEY_FORBIDDEN',",
  expect: ['带 envKey 的 addCustom 必须 400'],
  run: LIFE,
});

// ⑥ testCustom 不剥离旧配置残留的 envKey → STRIPE_API_KEY 当 Bearer 发往自定义端点。
M.mutate({
  name: '⑥ H-02 testCustom 不剥离 envKey（宿主环境变量外泄）',
  file: CONFIG,
  from: "      const testCfg = /** @type {any} */ ({\n        ...cfg,\n        customModels: { ...(cfg.customModels || {}), [name]: { ...cm, envKey: undefined } },\n      });\n      const pc = resolveProviderConfig(testCfg, name);",
  to: '      const testCfg = cfg; // 变异：不剥离 envKey\n      const pc = resolveProviderConfig(testCfg, name);',
  expect: ['testCustom 只能用该模型自己的凭证'],
  run: LIFE,
});

// ⑦ 恢复 getStoredKey('custom') 跨模型回退。
M.mutate({
  name: '⑦ H-02 恢复 getStoredKey(custom) 跨模型回退',
  file: PROVIDERS,
  from: "    const storedKey = getStoredKey(`custom:${modelName}`) || '';",
  to: "    const storedKey = getStoredKey(`custom:${modelName}`) || getStoredKey('custom') || ''; // 变异：恢复旧 custom 回退",
  expect: ['不得回退 getStoredKey("custom") 的旧 Key'],
  run: LIFE,
});

// ===========================================================================
// M-01：draft → persist → commit
// ===========================================================================

// ⑧ addCustom 直接在内存 cfg 上改（不建副本）：写盘失败仍污染 cfg.customModels。
M.mutate({
  name: '⑧ M-01 addCustom 直接改内存 cfg（draft 别名 cfg）',
  file: CONFIG,
  from: '  const draft = /** @type {any} */ ({ ...cfg });\n  draft.customModels = { ...(cfg.customModels || {}) };\n  // 修改时保留未提交字段（tokenizer/contextWindow/maxOutputTokens/vision）——',
  to: '  const draft = cfg; // 变异：直接在内存 cfg 上改\n  draft.customModels = { ...(cfg.customModels || {}) };\n  // 修改时保留未提交字段（tokenizer/contextWindow/maxOutputTokens/vision）——',
  expect: ['失败后内存 cfg 必须与请求前一致'],
  run: LIFE,
});

// ⑨ removeCustom 在 persist 之前删 Key：写盘失败时 Key 已丢。
M.mutate({
  name: '⑨ M-01 removeCustom persist 前就删 Key',
  file: CONFIG,
  from: '      if (!(await persistConfig(draft))) return true;\n      // —— persist 成功后才提交内存与外部副作用（删 Key） ——',
  to: '      await removeStoredKeyAsync(`custom:${name}`); // 变异：persist 前就删 Key\n      if (!(await persistConfig(draft))) return true;\n      // —— persist 成功后才提交内存与外部副作用（删 Key） ——',
  expect: ['失败后不得删除 Key'],
  run: LIFE,
});

// ⑩ autostart 在 persist 之前执行：写盘失败仍改系统自启。
M.mutate({
  name: '⑩ M-01 autostart 在 persist 之前执行',
  file: CONFIG,
  from: "    let autostartDesired = null;\n    if (body.autostart !== undefined) {\n      autostartDesired = body.autostart === true || body.autostart === 'on';\n    }",
  to: "    let autostartDesired = null;\n    if (body.autostart !== undefined) {\n      autostartDesired = body.autostart === true || body.autostart === 'on';\n      const early = autostartDesired ? enableAuto() : disableAuto(); // 变异：persist 前就动系统自启\n      if (!early) return json(res, 500, { error: '开机自启设置失败' });\n    }",
  expect: ['写盘失败不得 enableAutostart'],
  run: LIFE,
});

// ===========================================================================
// H-02（完整审计）：文件预算
// ===========================================================================

// ⑪ 富解析单文件 100 MiB 上限改大。
M.mutate({
  name: '⑪ H-02 富解析单文件 100 MiB 上限改大',
  file: PROTOCOL,
  from: 'export const DOC_MAX_BYTES = 100 * 1024 * 1024;',
  to: 'export const DOC_MAX_BYTES = 200 * 1024 * 1024; // 变异：单文件上限改大',
  expect: ['单文件超 100 MiB 不得上传'],
  run: CONTRACT,
});

// ⑫ user_data 原文件 32 MiB 上限改大。
M.mutate({
  name: '⑫ H-02 user_data 32 MiB 上限改大',
  file: PROTOCOL,
  from: 'export const DOC_USER_DATA_MAX_BYTES = 32 * 1024 * 1024;',
  to: 'export const DOC_USER_DATA_MAX_BYTES = 64 * 1024 * 1024; // 变异：user_data 上限改大',
  expect: ['user_data 超 32 MiB 不得上传任何文件'],
  run: CONTRACT,
});

// ⑬ 不再按 purpose 区分：user_data 也走 100 MiB（32 MiB 约束形同虚设）。
M.mutate({
  name: '⑬ H-02 purpose 区分失效（user_data 不再受 32 MiB 约束）',
  file: PROTOCOL,
  from: "    const isUserData = String(entry?.purpose || '') === 'user_data';",
  to: '    const isUserData = false; // 变异：user_data 不再受 32 MiB 约束',
  expect: ['user_data 原文件超 32 MiB 必须拒绝'],
  run: CONTRACT,
});

// ⑭ 文档数量 20 的边界差一：恰好 20 个被误拒。
M.mutate({
  name: '⑭ H-02 数量 20 的边界差一（> 改 >=）',
  file: PROTOCOL,
  from: '  if (list.length > DOC_MAX_FILES) {',
  to: '  if (list.length >= DOC_MAX_FILES) { // 变异：差一，恰好 20 个被误拒',
  expect: ['恰好 20 个文件必须放行'],
  run: CONTRACT,
});

// ===========================================================================
// M-03：TTS 计费字符 + ASR 白名单
// ===========================================================================

// ⑮ 汉字只计 1 个字符（M-03 原缺陷）。
M.mutate({
  name: '⑮ M-03 TTS 汉字计 1（旧按码点计数）',
  file: PROTOCOL,
  from: '    billed += isHanCodePoint(cp) ? 2 : 1;',
  to: '    billed += 1; // 变异：汉字也只计 1',
  expect: ['两个汉字 = 4 计费字符'],
  run: CONTRACT,
});

// ⑯ 恰好 10000 计费字符被误拒（> 改 >=）。
M.mutate({
  name: '⑯ M-03 TTS 10000 计费字符边界差一（> 改 >=）',
  file: PROTOCOL,
  from: '  if (chars > TTS_MAX_CHARS) {',
  to: '  if (chars >= TTS_MAX_CHARS) { // 变异：恰好 10000 被误拒',
  expect: ['5000 汉字 = 恰好 10000 计费字符必须放行'],
  run: CONTRACT,
});

// ⑰ ASR 不校验采样率白名单：96 kHz 也放行（白发上游 400）。
M.mutate({
  name: '⑰ M-03 ASR 采样率白名单失效（96 kHz 放行）',
  file: PROTOCOL,
  from: '  if (!ASR_WAV_SAMPLE_RATES.includes(fmt.sampleRate)) {',
  to: '  if (false) { // 变异：不校验采样率白名单',
  expect: ['96000Hz 必须本地拒绝'],
  run: CONTRACT,
});

// ⑱ ASR 声道只挡 <1：3 声道也放行。
M.mutate({
  name: '⑱ M-03 ASR 3 声道放行（只挡 0 声道）',
  file: PROTOCOL,
  from: '  if (fmt.channels !== 1 && fmt.channels !== 2) {',
  to: '  if (fmt.channels < 1) { // 变异：任意声道数都放行',
  expect: ['3 声道必须本地拒绝'],
  run: CONTRACT,
});

// ===========================================================================
// H-05：上传过期 + 清理 + 告警
// ===========================================================================

// ⑲ 上传不传 expires_after：官方默认永久保存（H-05 原缺陷）。
M.mutate({
  name: '⑲ H-05 upload 不传 expires_after（官方默认永久保存）',
  file: APP,
  from: "  if (expiresSeconds > 0) {\n    form.append('expires_after[anchor]', 'created_at');\n    form.append('expires_after[seconds]', String(expiresSeconds));\n  }",
  to: "  if (false) { // 变异：不传 expires_after\n    form.append('expires_after[anchor]', 'created_at');\n    form.append('expires_after[seconds]', String(expiresSeconds));\n  }",
  expect: ['purpose / expires_after 必须排在 file 之前'],
  run: LIFE,
});

// ⑳ 默认过期秒数改 0：上传不带过期字段。
M.mutate({
  name: '⑳ H-05 默认过期秒数改 0（不设过期）',
  file: APP,
  from: 'export const APP_FILE_DEFAULT_EXPIRES_SECONDS = 3600;',
  to: 'export const APP_FILE_DEFAULT_EXPIRES_SECONDS = 0; // 变异：默认不设过期',
  expect: ['默认 1 小时'],
  run: LIFE,
});

// ㉑ CLI finally 不再清理：成功/失败/拒答后文件都残留。
M.mutate({
  name: '㉑ H-05 CLI finally 不清理上传文件',
  file: CMD,
  from: '  } finally {\n    await cleanupFiles();\n  }\n}',
  to: '  } finally {\n    // 变异：不清理上传文件\n  }\n}',
  expect: ['成功后必须 DELETE 一次'],
  run: LIFE,
});

// ㉒ 删除失败告警被吞：用户不知道 file_id 仍留在服务端。
M.mutate({
  name: '㉒ H-05 吞掉删除失败告警',
  file: CMD,
  // v0.14.0（M-11）：告警文案抽成 appFileCleanupWarning（CLI stderr / Web banner 同一句），锚点跟随。
  from: "    if (r?.ok) continue;\n    const warning = appFileCleanupWarning(fileId, r?.error);",
  to: "    if (r?.ok) continue;\n    continue; // 变异：吞掉删除失败告警\n    const warning = appFileCleanupWarning(fileId, r?.error);",
  expect: ['stdout 必须含带 file_id 的清理失败告警'],
  run: LIFE,
});

// ㉓ 忽略 appApi.cleanupFiles=false：用户要求保留文件仍被删。
M.mutate({
  name: '㉓ H-05 忽略 cleanupFiles=false 开关',
  file: CMD,
  from: '    appCfg.cleanupFiles === false',
  to: '    false // 变异：忽略 cleanupFiles=false',
  expect: ['cleanupFiles=false 时不得 DELETE'],
  run: LIFE,
});

// ㉔ CLI 不把配置的 fileExpiresSeconds 传给 upload：可配置过期失效（总用 1h）。
M.mutate({
  name: '㉔ H-05 upload 不传配置的过期秒数',
  file: CMD,
  from: '        expiresAfterSeconds: appCfg.fileExpiresSeconds,',
  to: '        expiresAfterSeconds: undefined, // 变异：不传配置的过期秒数',
  expect: ['appApi.fileExpiresSeconds 必须传给 upload（可配置）'],
  run: LIFE,
});

// ㉕ DELETE 端点写错（漏 /anthropic 前缀）。
M.mutate({
  name: '㉕ H-05 deleteAppFile 端点写错（漏 /anthropic）',
  file: APP,
  from: '    const res = await fetchImpl(`${root}/anthropic/v1/files/${encodeURIComponent(id)}`, {',
  to: '    const res = await fetchImpl(`${root}/v1/files/${encodeURIComponent(id)}`, { // 变异：删错端点',
  expect: ['DELETE 走 Anthropic 兼容 Files 端点'],
  run: LIFE,
});

// ㉖ deleted:false 也当成功。
M.mutate({
  name: '㉖ H-05 deleted:false 当删除成功',
  file: APP,
  from: "    if (json && json.deleted === false) return { ok: false, status: res.status, error: '服务端未确认删除（deleted:false）' };",
  to: '    // 变异：不检查 deleted:false',
  expect: ['deleted:false 不得算成功'],
  run: LIFE,
});

// ㉗ 只删第一个文件（多文件时其余残留）。
M.mutate({
  name: '㉗ H-05 只删除第一个上传文件',
  file: CMD,
  from: '  for (const fileId of ids) {',
  to: '  for (const fileId of ids.slice(0, 1)) { // 变异：只删第一个',
  expect: ['两个已上传文件都必须 DELETE'],
  run: LIFE,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
