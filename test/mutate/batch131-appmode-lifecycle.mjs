// 批一百三十一（v0.14.0 应用模式生命周期 / 协议边界）：H-01 / M-01 / M-02 / M-03 / M-04 / M-06 / L-02 / L-03
// 的行为级变异守卫。
//
// 每条把本轮修好的关键接线改回缺陷，对应套件必须**当场红**，失败输出里出现 expect 关键词
// （关键词 = 断言原文，防止「红是红了，但不是你改坏的那条」）；未变异基线由 mutator 先跑并缓存。
//
// 覆盖（26 条）：
//   H-01（3）：app-mode-run 不注册 entry.abortHandler / 停止不按取消收尾 / aborted done 帧 status 错；
//   M-01（7）：streamAppChat 不标 truncatedByLength / Web 不标 capped / Web 不传 max_tokens /
//              CLI 不传 maxTokens / CLI 人读不打印上限提示 / CLI --json 不标 truncated / 配置默认 4096；
//   M-02（6）：HTTP 429-5xx 不重试 / 网络错误不重试 / 忽略 Retry-After / 空闲定时器不触发 /
//              总超时错误不可读 / Web 空闲不发 banner；
//   M-03（1）：error 帧 usage 整对象覆盖；
//   M-04（2）：发请求前不落盘 user / 成功回合重复写 user；
//   M-06（3）：SSE 单行不设上限 / 内容块不设上限 / 聚合正文不设上限；
//   L-02（1）：ASR 失败也写成本记录；
//   L-03（3）：baseUrl 不拒绝 query/hash / 地点含逗号不告警 / 地点含逗号不丢弃。
//
// 用法：node test/mutate/batch131-appmode-lifecycle.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const ABORT = () => M.suite('test/app-mode-abort.js');
const LIFE = () => M.suite('test/app-mode-lifecycle.js');
const APP = 'src/deepseek-app.js';
const RUN = 'src/web/app-mode-run.js';
const CMD = 'src/commands/app.js';
const CFG = 'src/config.js';

// ─────────────────────────────────────────────────────────────────────────────
// H-01：Web 应用模式停止生成（3 条）
// ─────────────────────────────────────────────────────────────────────────────

// ① 不注册 entry.abortHandler → /api/abort 找不到取消器，返回 stopped:0（H-01 原缺陷）。
M.mutate({
  name: '① H-01：不注册 entry.abortHandler（/api/abort stopped:0）',
  file: RUN,
  from: `    entry.abortHandler = () => {
      try {
        appAbort.abort(new Error('用户停止'));
      } catch { /* 已中止 */ }
    };`,
  to: '    /* 变异：不注册取消器（/api/abort 只调 abortHandler） */',
  expect: ['/api/abort 必须返回 stopped:1'],
  run: ABORT,
});

// ② 停止不按取消收尾：继续走失败分支（发 error / 不写 aborted done）。
M.mutate({
  name: '② H-01：停止不按取消收尾（照常走失败分支）',
  file: RUN,
  // v0.14.0（M-11）：上传阶段中止也复用 `if (appAbort.signal.aborted)`；锚点带上流后取消分支
  // 独有的前一行注释，确保变异落在「流结束后按取消收尾」这一处（否则只改到上传分支，套件仍绿）。
  from: `    // （前端既有 done.aborted 渲染据此显示「已中止」）；user 消息已在发请求前落盘（M-04）。
    if (appAbort.signal.aborted) {`,
  to: '    if (false) { // 变异：停止不按取消收尾',
  expect: ['停止后必须发 done 帧收尾'],
  run: ABORT,
});

// ③ aborted done 帧 status 错（前端/任务面板无法区分中止与失败）。
M.mutate({
  name: '③ H-01：aborted done 帧 status 不是 aborted',
  file: RUN,
  from: "        status: 'aborted',\n        note: '已停止本轮生成。',",
  to: "        status: 'failed', // 变异：停止被标成失败\n        note: '已停止本轮生成。',",
  expect: ['done 帧 status 必须为 aborted'],
  run: ABORT,
});

// ─────────────────────────────────────────────────────────────────────────────
// M-01：max_tokens 截断提示 + 下发 max_tokens（7 条）
// ─────────────────────────────────────────────────────────────────────────────

// ④ streamAppChat 不标 truncatedByLength：max_tokens 被静默当普通成功（M-01 原缺陷）。
M.mutate({
  name: '④ M-01：streamAppChat 不标 truncatedByLength',
  file: APP,
  from: "  return { ...out, ok: true, outcome: 'ok', truncatedByLength: out.stopReason === 'max_tokens' };",
  to: "  return { ...out, ok: true, outcome: 'ok', truncatedByLength: false }; // 变异：截断不标记",
  expect: ['max_tokens 必须返回 truncatedByLength:true'],
  run: LIFE,
});

// ⑤ Web 不标 capped：done 帧仍是普通 done，前端看不到截断提示。
M.mutate({
  name: '⑤ M-01：Web 不标 capped（done 退化成普通成功）',
  file: RUN,
  from: "      const truncatedByLength = r.truncatedByLength === true || r.stopReason === 'max_tokens';",
  to: '      const truncatedByLength = false; // 变异：不标截断',
  expect: ['截断 done 帧 status 必须为 capped'],
  run: LIFE,
});

// ⑥ Web 不传 maxTokens：请求体没有 max_tokens（M-01 原缺陷：从未下发）。
M.mutate({
  name: '⑥ M-01：Web 不传 maxTokens（请求体无 max_tokens）',
  file: RUN,
  from: '      maxTokens: Number.isFinite(Number(appCfg.maxTokens)) && Number(appCfg.maxTokens) > 0 ? Number(appCfg.maxTokens) : APP_DEFAULT_MAX_TOKENS,',
  to: '      // 变异：Web 不下发 max_tokens',
  expect: ['Web 请求必须下发 appApi.maxTokens 为 max_tokens'],
  run: LIFE,
});

// ⑦ CLI 不传 maxTokens：默认/配置的 max_tokens 都不生效。
M.mutate({
  name: '⑦ M-01：CLI 不传 maxTokens',
  file: CMD,
  from: '        maxTokens: appCfg.maxTokens,',
  to: '        // 变异：CLI 不传 maxTokens',
  expect: ['CLI 默认必须下发 maxTokens=8192'],
  run: LIFE,
});

// ⑧ CLI 人读模式不打印达到输出上限提示（截断半截答案被当正常完成）。
M.mutate({
  name: '⑧ M-01：CLI 人读模式不打印 max_tokens 提示',
  file: CMD,
  from: "    if (truncatedByLength) out.print(style('⚠ 达到输出上限（max_tokens），回答可能不完整。', C.yellow));",
  to: '    /* 变异：不打印上限提示 */',
  expect: ['CLI 人读模式必须打印达到输出上限提示'],
  run: LIFE,
});

// ⑨ CLI --json 截断时不标 truncated:true。
M.mutate({
  name: '⑨ M-01：CLI --json 截断不标 truncated:true',
  file: CMD,
  from: '...(truncatedByLength ? { truncated: true } : {})',
  to: '...(truncatedByLength ? {} : {}) /* 变异：--json 不标 truncated */',
  expect: ['CLI --json 截断必须输出 truncated:true'],
  run: LIFE,
});

// ⑩ 配置默认 maxTokens 不是 8192（保守默认被改小/改错）。
M.mutate({
  name: '⑩ M-01：appApi.maxTokens 默认值不是 8192',
  file: CFG,
  from: '    Number.isFinite(maxTokensRaw) && maxTokensRaw > 0 ? Math.min(131072, Math.floor(maxTokensRaw)) : APP_DEFAULT_MAX_TOKENS;',
  to: '    Number.isFinite(maxTokensRaw) && maxTokensRaw > 0 ? Math.min(131072, Math.floor(maxTokensRaw)) : 4096; // 变异：默认 4096',
  expect: ['maxTokens 缺省必须 8192'],
  run: LIFE,
});

// ─────────────────────────────────────────────────────────────────────────────
// M-02：重试 / 空闲超时 / 总超时（6 条）
// ─────────────────────────────────────────────────────────────────────────────

// ⑪ HTTP 429/502/503/504 不重试（M-02 原缺陷：偶发 429/503 直接失败）。
M.mutate({
  name: '⑪ M-02：HTTP 429/5xx 不重试',
  file: APP,
  from: '        if (retryable && !abortKind && !signal?.aborted && attempt <= retryLimit) {',
  to: '        if (false) { // 变异：429/5xx 不重试',
  expect: ['429 后必须重试并成功'],
  run: LIFE,
});

// ⑫ 网络错误（fetch 抛错）不重试。
M.mutate({
  name: '⑫ M-02：网络错误不重试',
  file: APP,
  from: '        if (!abortKind && !signal?.aborted && attempt <= retryLimit) {',
  to: '        if (false) { // 变异：网络错误不重试',
  expect: ['网络错误必须重试并成功'],
  run: LIFE,
});

// ⑬ 退避忽略 Retry-After（429 后不等服务端要求的时间就重打）。
M.mutate({
  name: '⑬ M-02：退避忽略 Retry-After',
  file: APP,
  from: '    Math.min(60000, Math.max(retryBase * 2 ** (Math.max(1, attemptNumber) - 1), Number(retryAfter) || 0));',
  to: '    Math.min(60000, retryBase * 2 ** (Math.max(1, attemptNumber) - 1)); // 变异：忽略 Retry-After',
  expect: ['Retry-After:1 必须被尊重'],
  run: LIFE,
});

// ⑭ 流空闲定时器不触发（上游挂死会占住并发槽 10 分钟，M-02 原缺陷）。
M.mutate({
  name: '⑭ M-02：流空闲超时不触发',
  file: APP,
  from: `    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (abortKind) return;
      abortKind = 'idle';`,
  to: `    idleTimer = setTimeout(() => {
      return; // 变异：空闲超时不触发
      idleTimer = null;
      if (abortKind) return;
      abortKind = 'idle';`,
  expect: ['流空闲超时必须返回可读的空闲超时错误'],
  run: LIFE,
});

// ⑮ 总超时错误不可读（用户无法从错误文案判断是超时）。
M.mutate({
  name: '⑮ M-02：总超时错误不可读',
  file: APP,
  from: "    abortMessage = abortMessage || '应用接口请求超时';",
  to: "    abortMessage = abortMessage || '应用接口调用失败'; // 变异：超时错误不可读",
  expect: ['总超时必须返回可读的请求超时错误'],
  run: LIFE,
});

// ⑯ Web 空闲时不发 banner 提示（界面静默失败）。
M.mutate({
  name: '⑯ M-02：Web 空闲不发 banner 提示',
  file: RUN,
  from: `      onIdle: (/** @type {any} */ info) => {
        const secs = Math.max(1, Math.round(Number(info?.idleTimeoutMs || 0) / 1000));
        send({
          type: 'banner',
          text: \`⚠ 应用接口长时间未收到数据（\${secs} 秒），已中止本轮；可重试。\`,
        });
      },`,
  to: '      /* 变异：空闲不发 banner */',
  expect: ['Web 空闲时必须发 banner 提示'],
  run: LIFE,
});

// ─────────────────────────────────────────────────────────────────────────────
// M-03：流内 error 帧 usage 浅合并（1 条）
// ─────────────────────────────────────────────────────────────────────────────

// ⑰ error 帧 usage 整对象覆盖 message_start 的 input/cache（M-03 原缺陷）。
M.mutate({
  name: '⑰ M-03：error 帧 usage 整对象覆盖',
  file: APP,
  from: '          if (payload.usage) out.usage = { ...(out.usage || {}), ...payload.usage };',
  to: '          if (payload.usage) out.usage = payload.usage; // 变异：整对象覆盖',
  expect: ['error 帧 usage 必须与 message_start 浅合并'],
  run: LIFE,
});

// ─────────────────────────────────────────────────────────────────────────────
// M-04：失败/拒答保留 user 消息（2 条）
// ─────────────────────────────────────────────────────────────────────────────

// ⑱ 发请求前不落盘 user：失败/拒答后刷新会话问题消失（M-04 原缺陷）。
M.mutate({
  name: '⑱ M-04：发请求前不落盘 user（失败/拒答丢问题）',
  file: RUN,
  from: '    await withSessionLock(session.file, () => appendMessages(session.file, [persistUser]));',
  to: '    /* 变异：发请求前不落盘 user */',
  expect: ['失败后重载会话：user 消息必须仍在'],
  run: LIFE,
});

// ⑲ 成功回合重复写 user（预落盘 + 旧成功分支又写一次）。
M.mutate({
  name: '⑲ M-04：成功回合重复写 user',
  file: RUN,
  from: '      await withSessionLock(session.file, () => appendMessages(session.file, [persistAssistant]));',
  to: '      await withSessionLock(session.file, () => appendMessages(session.file, [persistUser, persistAssistant])); // 变异：重复写 user',
  expect: ['成功回合落盘恰好 user+assistant 各一条'],
  run: LIFE,
});

// ─────────────────────────────────────────────────────────────────────────────
// M-06：流式聚合 / SSE 单行上限（3 条）
// ─────────────────────────────────────────────────────────────────────────────

// ⑳ SSE 单行不设上限（超长无换行行可撑爆内存，M-06 原缺陷）。
M.mutate({
  name: '⑳ M-06：SSE 单行不设上限',
  file: APP,
  from: `            if (byteLen(line) > lineLimit) {
              limitError = \`应用接口响应单行超过上限（\${formatByteSize(lineLimit)}），已中止读取\`;
              stopped = true;
              break;
            }`,
  to: '            if (false) { // 变异：单行不设上限',
  expect: ['SSE 单行超限必须给出可读错误'],
  run: LIFE,
});

// ㉑ 原始内容块数量不设上限（超量块无限累加，M-06 原缺陷）。
M.mutate({
  name: '㉑ M-06：内容块数量不设上限',
  file: APP,
  from: '          if (rawBlocksOf(out).length >= blockLimit) {',
  to: '          if (false) { // 变异：内容块数量不设上限',
  expect: ['内容块数量超限必须失败'],
  run: LIFE,
});

// ㉒ 聚合正文（正文/思考/引用/原始块字节）不设上限。
M.mutate({
  name: '㉒ M-06：聚合正文不设上限',
  file: APP,
  from: '          if (aggBytes + add > aggLimit) {',
  to: '          if (false) { // 变异：聚合正文不设上限',
  expect: ['聚合正文超过上限必须失败'],
  run: LIFE,
});

// ─────────────────────────────────────────────────────────────────────────────
// L-02：ASR 失败不写成本记录（1 条）
// ─────────────────────────────────────────────────────────────────────────────

// ㉓ ASR 失败也写成本记录（L-02 原缺陷：污染「今日未完整计价次数」）。
M.mutate({
  name: '㉓ L-02：ASR 失败也写成本记录',
  file: CMD,
  from: `    if (!r?.ok) {
      fail(out, \`语音转写失败：\${r?.error || '未知错误'}\`);
      return true;
    }`,
  to: `    recordCostUsage(r?.usage, startedAt, { model, asrSeconds: null, tokenUsageApplicable: false, filePages: 0 }); // 变异：失败也记账
    if (!r?.ok) {
      fail(out, \`语音转写失败：\${r?.error || '未知错误'}\`);
      return true;
    }`,
  expect: ['ASR 失败不得写成本记录'],
  run: LIFE,
});

// ─────────────────────────────────────────────────────────────────────────────
// L-03：baseUrl 拒绝 query/hash；location 含逗号丢弃 + 告警（3 条）
// ─────────────────────────────────────────────────────────────────────────────

// ㉔ baseUrl 不拒绝 query/hash（路径被拼进 query → 上游 404/422）。
M.mutate({
  name: '㉔ L-03：baseUrl 不拒绝 query/hash',
  file: APP,
  from: '  if (u.search || u.hash) {',
  to: '  if (false) { // 变异：不拒绝 query/hash',
  expect: ['baseUrl 含 query/hash 必须拒绝'],
  run: LIFE,
});

// ㉕ 地点含逗号不告警（用户配置静默丢失）。
M.mutate({
  name: '㉕ L-03：地点含逗号不告警',
  file: APP,
  from: "  if (String(location || '').includes(',') && !appLocationCommaWarned) {",
  to: '  if (false) { // 变异：含逗号不告警',
  expect: ['含逗号地点必须告警一次'],
  run: LIFE,
});

// ㉖ buildLatestReminder 不再丢弃含逗号地点（五段结构被破坏 → 400）。
M.mutate({
  name: '㉖ L-03：地点含逗号不丢弃（破坏五段结构）',
  file: APP,
  from: "  const loc = String(location || '').includes(',') ? '' : String(location || '');",
  to: "  const loc = String(location || ''); // 变异：逗号不丢弃",
  expect: ['地点含逗号必须整段丢弃'],
  run: LIFE,
});

process.exit(M.report() ? 0 : 1);
