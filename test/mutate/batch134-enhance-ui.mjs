// 批一百三十四（v0.14.0）：§6.2「增强（优化）提示词」+ §6.3 Web 帮助入口 / 应用模式状态 chip 的变异验证。
//
// 目标：把本轮新增的安全/状态机/界面接线逐个改回缺陷，`test/prompt-enhance.js` 必须**当场红**，
// 且失败输出里出现对应 `expect` 关键词（关键词 = 断言原文，防止"红是红了，但不是你改坏的那条"）。
//
// 覆盖（26 条）：
//   · prompt-enhance.js：输入控制字符/长度校验、围栏自适应、输出清洗（围栏/前缀/引号/截断）、
//     provider.chat 参数（tools=[] / signal）、每分钟限流；
//   · misc.js 路由：输入校验/无 Key 503/限流 acquire/429 retryAfterMs/记账/客户端断开中止；
//   · viewmodel.js：dirty 提示/输入已变覆盖/过期响应保护/应用模式 chip 自建网关；
//   · app.js：面板 textContent（innerHTML 变异）/25s 超时/⌘I preventDefault/桌面壳显示帮助按钮（v0.14.1 重锚：
//     重新在桌面壳隐藏 hb.hidden=true 即复现「界面找不到帮助」）；
//   · index.html：帮助菜单 5 项顺序/窄屏隐藏增强文字按钮。
//
// 用法：node test/mutate/batch134-enhance-ui.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const SUITE = () => M.suite('test/prompt-enhance.js');
const PE = 'src/prompt-enhance.js';
const MISC = 'src/web/routes/domains/misc.js';
const VM = 'src/web/viewmodel.js';
const APP = 'src/web/app.js';
const HTML = 'src/web/index.html';

// ① 输入清洗不再剥控制字符：控制字符原样进入围栏（模板/日志/上游请求都可能被污染）。
M.mutate({
  name: '① 输入清洗不剥控制字符',
  file: PE,
  from: String.raw`  text = text.replace(/[\u0000-\u0008\u000B-\u001F\u007F\u0080-\u009F]/g, '');`,
  to: String.raw`  /* 变异：不剥控制字符 */`,
  expect: ['必须去控制字符'],
  run: SUITE,
});

// ② 输入长度校验失效：4001 字直接送模型（费用/超时放大）。
M.mutate({
  name: '② 输入长度校验失效（不拒 >4000 字）',
  file: PE,
  from: `  if (text.length > ENHANCE_MAX_INPUT_CHARS) {`,
  to: `  if (false) { // 变异：不做长度校验`,
  expect: ['4001 字必须拒绝'],
  run: SUITE,
});

// ③ 数据围栏固定 <<< >>>：输入自带 >>> 时提前闭合围栏（数据可被当成指令）。
M.mutate({
  name: '③ 数据围栏不随输入加长（可提前闭合）',
  file: PE,
  from: String.raw`  let n = 3;
  while (n < 12 && (s.includes('<'.repeat(n)) || s.includes('>'.repeat(n)))) n += 1;
  return { open: '<'.repeat(n), close: '>'.repeat(n) };`,
  to: `  return { open: '<<<', close: '>>>' }; // 变异：固定围栏（输入含 >>> 时可提前闭合）`,
  expect: ['围栏必须加长到 4 个字符'],
  run: SUITE,
});

// ④ 输出不去整段代码围栏：用户点替换会把 ``` 一起写进输入。
M.mutate({
  name: '④ 输出不剥整段代码围栏',
  file: PE,
  from: `    s = stripOuterFence(s);`,
  to: `    /* 变异：不剥整段代码围栏 */`,
  expect: ['必须去掉整段包裹的代码围栏'],
  run: SUITE,
});

// ⑤ 输出不去「优化后的提示词：」等说明前缀。
M.mutate({
  name: '⑤ 输出不剥说明前缀',
  file: PE,
  from: `    s = stripEnhancePrefix(s);`,
  to: `    /* 变异：不剥说明前缀 */`,
  expect: ['必须去掉「优化后的提示词：」前缀'],
  run: SUITE,
});

// ⑥ 输出不去首尾引号。
M.mutate({
  name: '⑥ 输出不剥首尾引号',
  file: PE,
  from: `    s = stripOuterQuotes(s);`,
  to: `    /* 变异：不剥首尾引号 */`,
  expect: ['必须去掉首尾英文双引号'],
  run: SUITE,
});

// ⑦ 输出不截断：模型跑偏写长文会整段灌进输入框。
M.mutate({
  name: '⑦ 输出不截断 4000 字',
  file: PE,
  from: `  if (s.length > ENHANCE_MAX_OUTPUT_CHARS) {`,
  to: `  if (false) { // 变异：不截断输出`,
  expect: ['输出超过 4000 字必须截断到 4000'],
  run: SUITE,
});

// ⑧ provider.chat 传 tools：改写调用不该启用工具（会引入工具循环/副作用）。
M.mutate({
  name: '⑧ provider.chat 启用 tools（应 tools:[]）',
  file: PE,
  from: `      tools: [],`,
  to: `      tools: [{ type: 'function', function: { name: 'x' } }], // 变异：启用工具`,
  expect: ['tools:[]'],
  run: SUITE,
});

// ⑨ 不把可中止 signal 传给 provider.chat：超时/取消/断连都停不下上游请求。
M.mutate({
  name: '⑨ provider.chat 不传 signal（超时/取消停不下上游）',
  file: PE,
  from: `      signal: ctrl.signal,`,
  to: `      signal: undefined, // 变异：不把中止信号传给 provider.chat`,
  expect: ['provider.chat 必须收到可中止的 signal'],
  run: SUITE,
});

// ⑩ 每分钟限流失效：第 11 次仍放行。
M.mutate({
  name: '⑩ 每分钟限流失效（第 11 次仍放行）',
  file: PE,
  from: `      if (stamps.length >= maxPerMinute) {`,
  to: `      if (false) { // 变异：删除每分钟限流`,
  expect: ['同一分钟内第 11 次必须被拒'],
  run: SUITE,
});

// ⑪ 路由跳过输入校验：空/超长直接送模型。
M.mutate({
  name: '⑪ 路由跳过输入校验（空/超长不 400）',
  file: MISC,
  from: `    const input = sanitizeEnhanceInput(body && body.text);
    if (!input.ok) {
      return json(res, 400, { ok: false, code: input.code || 'bad-input', error: input.error });
    }`,
  to: `    const input = sanitizeEnhanceInput(body && body.text);
    if (false) { // 变异：跳过输入校验
      return json(res, 400, { ok: false, code: input.code || 'bad-input', error: input.error });
    }`,
  expect: ['空输入必须 400'],
  run: SUITE,
});

// ⑫ 路由无 Key 不拦：应 503 引导去设置，却直接打上游（必然是 401/费用未知）。
M.mutate({
  name: '⑫ 路由无 Key 不拦截（应 503 引导去设置）',
  file: MISC,
  from: `    if (!info.apiKey && !isLocal) {`,
  to: `    if (false) { // 变异：无 Key 不拦`,
  expect: ['无 API Key 必须 503'],
  run: SUITE,
});

// ⑬ 路由跳过限流 acquire：并发/频率限制整体失效。
M.mutate({
  name: '⑬ 路由跳过限流 acquire（并发/频率均失效）',
  file: MISC,
  from: `    const slot = limiter.acquire();`,
  to: `    const slot = { ok: true, code: '', retryAfterMs: 0, error: '' }; // 变异：跳过限流`,
  expect: ['并发第 3 个必须 429'],
  run: SUITE,
});

// ⑭ 429 不回 retryAfterMs：客户端拿不到重试等待时间。
M.mutate({
  name: '⑭ 429 不返回 retryAfterMs',
  file: MISC,
  from: `        retryAfterMs: Math.max(0, Number(slot.retryAfterMs) || 0),`,
  to: `        retryAfterMs: 0, // 变异：不返回等待时间`,
  expect: ['并发限流必须带 retryAfterMs'],
  run: SUITE,
});

// ⑮ 增强调用不记账：辅助调用费用静默丢失（计费不透明）。
M.mutate({
  name: '⑮ 增强调用不记账（auxReason=prompt-enhance 丢失）',
  file: MISC,
  from: `          await recordAuxUsageAsync(model, result.usage, ENHANCE_USAGE_REASON, { requestStartAt: result.requestStartAt });`,
  to: `          /* 变异：不记账 */`,
  expect: ['auxReason=prompt-enhance'],
  run: SUITE,
});

// ⑯ 路由不监听 res.close：客户端断开后上游请求继续跑（白烧费用），响应也被当成功。
M.mutate({
  name: '⑯ 客户端断开不中止上游（res.close 监听缺失）',
  file: MISC,
  from: `      if (res && typeof res.on === 'function') res.on('close', onClose);`,
  to: `      /* 变异：不监听客户端断开 */`,
  expect: ['客户端断开必须中止 provider.chat 的 signal'],
  run: SUITE,
});

// ⑰ 输入已变不提示：结果回来时用户已改输入，dirty 必须为真并提示「输入已变化」。
M.mutate({
  name: '⑰ 输入已变不提示 dirty（可能误导替换）',
  file: VM,
  from: `  const dirty = phase !== 'applied' && snapshotValue != null && input !== snapshotValue;`,
  to: `  const dirty = false; // 变异：输入已变不提示`,
  expect: ['输入已与请求快照不同'],
  run: SUITE,
});

// ⑱ 输入已变时应用计划不整段覆盖（用户显式点替换却什么都没换）。
M.mutate({
  name: '⑱ 输入已变后「替换输入」失效（覆盖计划丢失）',
  file: VM,
  from: `  return { ok: true, value: enhanced, cursor: enhanced.length, mode: 'overwrite' };`,
  to: `  return { ok: true, value: currentInput, cursor: 0, mode: 'overwrite' }; // 变异：输入已变时不覆盖`,
  expect: ['用户显式点击才整段覆盖'],
  run: SUITE,
});

// ⑲ 过期响应保护删除：旧请求的迟到结果覆盖新请求。
M.mutate({
  name: '⑲ 过期响应覆盖新结果（非 requesting 也接受 success）',
  file: VM,
  from: `      if (s.phase !== 'requesting') return s; // 过期/非请求中：不得覆盖`,
  to: `      // 变异：过期响应也覆盖`,
  expect: ['过期响应不得覆盖'],
  run: SUITE,
});

// ⑳ 应用模式 chip 自建网关判定失效：自定义端点被冒充成 DeepSeek 官方（数据去向误导）。
M.mutate({
  name: '⑳ 应用模式 chip 自建网关判定失效（冒充官方）',
  file: VM,
  // v0.14.0（M-11）：官方/自建网关改由 recipientOfficial（实际 origin 精确比较）判定，gateway=!official。
  from: String.raw`  const gateway = !official;`,
  to: `  const gateway = false; // 变异：自建网关永不高亮`,
  expect: ['自定义端点 → state=gateway'],
  run: SUITE,
});

// ㉑ 增强面板改用 innerHTML：模型输出（不可信文本）直出 DOM → XSS。
M.mutate({
  name: '㉑ 增强面板改用 innerHTML（XSS）',
  file: APP,
  from: `  panel.setAttribute('aria-busy', pv.busy ? 'true' : 'false');
  const set = (id, text) => { const n = $(id); if (n) n.textContent = text; };`,
  to: `  panel.setAttribute('aria-busy', pv.busy ? 'true' : 'false');
  const set = (id, text) => { const n = $(id); if (n) n.innerHTML = text; }; // 变异：改用 innerHTML`,
  expect: ['增强面板渲染绝不得使用 innerHTML'],
  run: SUITE,
});

// ㉒ 客户端超时从 25s 放宽：服务端 20s 已超时，前端长时间卡在「优化中」。
M.mutate({
  name: '㉒ 客户端超时放宽到 60s（应 25s）',
  file: APP,
  from: `const ENHANCE_CLIENT_TIMEOUT_MS = 25000;`,
  to: `const ENHANCE_CLIENT_TIMEOUT_MS = 60000; // 变异：客户端超时放宽到 60s`,
  expect: ['客户端超时常量必须为 25s'],
  run: SUITE,
});

// ㉓ ⌘/Ctrl+I 不 preventDefault：浏览器/系统可能把快捷键当其它动作（如斜体/检查类冲突）。
M.mutate({
  name: '㉓ ⌘/Ctrl+I 不 preventDefault（浏览器动作冲突）',
  file: APP,
  from: `    if (ae === input || ae === $('#enhanceBtn') || ae === document.body) { e.preventDefault(); void enhanceInput(); return; }`,
  to: `    if (ae === input || ae === $('#enhanceBtn') || ae === document.body) { void enhanceInput(); return; } // 变异：不 preventDefault`,
  expect: ['⌘/Ctrl+I 必须在 WebUI 内 preventDefault'],
  run: SUITE,
});

// ㉔ v0.14.1 重锚：桌面壳重新隐藏 Web 帮助按钮（旧断言是「不要隐藏」，新契约是「桌面壳也必须显示」；
// 重新引入旧逻辑 = 复现用户反馈「界面找不到帮助」）。
M.mutate({
  name: '㉔ 桌面壳重新隐藏 Web 帮助按钮（hb.hidden=true，复现「界面找不到帮助」）',
  file: APP,
  from: '    hb.hidden = false;\n',
  to: '    try { if (window.__MDH_DESKTOP__ && window.__MDH_DESKTOP__.isDesktop === true) hb.hidden = true; } catch {} // 变异：桌面壳隐藏帮助\n',
  expect: ['桌面壳也必须显示 Web 帮助按钮'],
  run: SUITE,
});

// ㉕ 帮助菜单缺项/顺序错乱：把「检查更新」的 key 改错 → 5 项顺序不再是 官网→检查更新→文档→反馈→关于。
M.mutate({
  name: '㉕ 帮助菜单 5 项顺序错乱（检查更新 key 错）',
  file: HTML,
  from: `  <button type="button" role="menuitem" class="hdr-more-item" data-help-act="update">检查更新<span class="hmi-k">Web / 桌面</span></button>`,
  to: `  <button type="button" role="menuitem" class="hdr-more-item" data-help-act="check">检查更新<span class="hmi-k">Web / 桌面</span></button>`,
  expect: ['帮助菜单 5 项顺序必须为'],
  run: SUITE,
});

// ㉖ <560 不再隐藏增强文字按钮：窄屏第二行被「✨ 增强提示词 ⌘/Ctrl+I」撑爆。
M.mutate({
  name: '㉖ <560 不隐藏增强文字按钮（窄屏溢出）',
  file: HTML,
  from: `  #enhanceBtn{display:none}`,
  to: `  #enhanceBtn{display:inline-flex}`,
  expect: ['<560 必须隐藏 #enhanceBtn'],
  run: SUITE,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
