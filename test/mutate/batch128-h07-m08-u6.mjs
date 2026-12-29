// 批一百二十八（v0.13.2 Wave2）：H-07 生成中切会话 + M-08 应用模式附件 + U6 收口 的变异守卫。
//
// 每条都把修复**改回缺陷**，对应新套件必须当场红，且失败输出里出现该条 `expect` 关键词
// （关键词 = 断言原文片段，防止"红是红了，但不是你改坏的那条"）。
//
// 覆盖（32 条）：
//   H-07（ui-h07-session-switch.js，15 条）：
//     turnContext 不冻结 / 视图归属恒真 / done 晚到写回旧会话 / done 在同视图不渲染 /
//     生成中切换不确认 / 守卫跳过 uiConfirm / 守卫不等回合收尾 / done 绕过 turnDonePlan /
//     请求体写回全局 currentSession / 晚到帧归属闸门关闭 / 新建跳过 guard / 切换跳过 guard /
//     切换不推进 viewEpoch / 生成中删当前会话不挡 / ...
//   M-08（ui-app-attach.js，5 条）：
//     首轮请求退回 userMessage（丢附件）/ 落盘与发送不一致 / 图片已上传但 document 块不进请求
//     （v0.14.0 M-11：图片走 Files，不再拒绝）/ UI 闸门错误拦截图片 / send() 的附件闸门关闭；
//   U6（ui-u6-consistency.js，5 条）：
//     预览有序列表回退 <ul> / 聊天正文表格支持移除 / 6 组漏掉 capability 面板 /
//     四态线上全标已验证 / 真机全标已验证 / renderCapabilityMatrix 不再渲染四态。
//   设置面板 appApi.enabled 开关（用户反馈，ui-appmode-setting.js，6 条）：
//     写盘失败也提交 appApi / 非法值不校验 / commit 列表漏 appApi / readSettingsForm 不带开关 /
//     reloadModels 不同步勾选 / 硬关文案退回旧的 config.json+重启指引。
//   另：U6 markdown-core.js 漏加同源静态白名单（app.js import 404 → 整个前端不初始化，视觉门禁红）1 条。
//
// 用法：node test/mutate/batch128-h07-m08-u6.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const H07 = () => M.suite('test/ui-h07-session-switch.js');
const APPATTACH = () => M.suite('test/ui-app-attach.js');
const U6 = () => M.suite('test/ui-u6-consistency.js');
const APP_SETTING = () => M.suite('test/ui-appmode-setting.js');

const VM = 'src/web/viewmodel.js';
const APP = 'src/web/app.js';
const RUN = 'src/web/app-mode-run.js';
const HTML = 'src/web/index.html';
const CFG_ROUTE = 'src/web/routes/domains/config.js';

// ─────────────────────────────────────────────────────────────────────────────
// H-07：生成中切会话 / 新建的回合上下文隔离（15 条）
// ─────────────────────────────────────────────────────────────────────────────

// ① turnContext 不再冻结：事件/回写可改写本轮归属（"不可变"承诺失效）
M.mutate({
  name: '① H-07：createTurnContext 不再冻结（本轮归属可被改写）',
  file: VM,
  from: '  return Object.freeze({\n    session: t.session == null || t.session === \'\' ? null : String(t.session),',
  to: '  return Object.assign({}, {\n    session: t.session == null || t.session === \'\' ? null : String(t.session), // 变异：不冻结',
  expect: ['turnContext 必须冻结'],
  run: H07,
});

// ② turnViewIsCurrent 恒真：切走后的旧轮仍认为自己属于当前视图
M.mutate({
  name: '② H-07：turnViewIsCurrent 恒真（切走仍归属当前视图）',
  file: VM,
  from: '  return Number(view && view.viewEpoch) === turn.viewEpoch;',
  to: '  return true; // 变异：视图代次比较失效',
  expect: ['切走（viewEpoch+1）→ 不是本轮视图'],
  run: H07,
});

// ③ done 的会话回写不再看 render：A 切到 B 后，A 的 done 把 currentSession 改回 A（H-07 原始缺陷）
M.mutate({
  name: '③ H-07：done 晚到仍写回旧会话（turnDonePlan 不看 render）',
  file: VM,
  from: '    session: render && next != null ? next : cur,',
  to: '    session: next != null ? next : cur, // 变异：晚到 done 仍改 currentSession',
  expect: ['A 的 done 晚到 → currentSession 仍是 B'],
  run: H07,
});

// ④ done 在本轮视图里也不渲染：修过头（仍在 A 视图却把完成状态丢掉）
M.mutate({
  name: '④ H-07：done 在本轮视图也不渲染（render 恒 false）',
  file: VM,
  from: '  const render = currentView || backOnTurnSession;',
  to: '  const render = false; // 变异：同视图 done 也不渲染',
  expect: ['仍在 A 视图 → done 正常渲染'],
  run: H07,
});

// ⑤ 生成中切换降级为直接切：无确认就切走（A 还在跑，B 的发送会被排队/串写）
M.mutate({
  name: '⑤ H-07：switchGuardDecision 生成中不再要求确认（直接切）',
  file: VM,
  from: "  if (!x.generating) return { action: 'switch', title: '', message: '' };",
  to: "  if (true) return { action: 'switch', title: '', message: '' }; // 变异：生成中也直接切",
  expect: ['生成中 → 必须先确认「停止并切换」'],
  run: H07,
});

// ⑥ guardSessionSwitch 不弹 uiConfirm：用户没有确认就被停止并切换
M.mutate({
  name: '⑥ H-07：guardSessionSwitch 跳过 uiConfirm（无确认直接停止并切）',
  file: APP,
  from: '    const ok=await uiConfirm(d.message);',
  to: '    const ok=true; // 变异：无确认直接停止并切',
  expect: ['生成中必须先弹确认（不能无确认直接切）'],
  run: H07,
});

// ⑦ abort 后不等回合收尾就切：旧轮还在跑，B 视图的 generating 仍为 true → B 发送被排队/串写
M.mutate({
  name: '⑦ H-07：guardSessionSwitch 停止后不等回合收尾就放行',
  file: APP,
  from: '    const idle=await waitForTurnIdle(12000);',
  to: '    const idle=true; // 变异：abort 后立刻切',
  expect: ['停止后必须等回合真正收尾（generating=false）'],
  run: H07,
});

// ⑧ 真实 done 分支绕过 turnDonePlan：回到无条件 currentSession=ev.session 的旧形态
M.mutate({
  name: '⑧ H-07：done 回写绕过 turnDonePlan（直接采用 ev.session）',
  file: APP,
  from: '        const donePlan=turnDonePlan(turn, ev.session, {currentSession, viewEpoch});',
  to: '        const donePlan={render:true,session:ev.session}; // 变异：绕过单源判定',
  expect: ['done 回写必须走 turnDonePlan(turn, ev.session, {currentSession, viewEpoch}) 单源判定'],
  run: H07,
});

// ⑨ 请求体 file 又读全局 currentSession：B 视图发送可写进 A（H-07 的后果路径）
M.mutate({
  name: '⑨ H-07：payload.file 改回读全局 currentSession（B 发送可写进 A）',
  file: APP,
  from: '  const payload={message:text,file:turn.session};',
  to: '  const payload={message:text,file:currentSession}; // 变异：请求归属读全局',
  expect: ['请求体 file 必须取本轮 turn.session'],
  run: H07,
});

// ⑩ onEvent 的晚到帧归属闸门关闭：切走后的帧继续写 DOM / 触发整窗重取
M.mutate({
  name: '⑩ H-07：onEvent 晚到帧归属闸门关闭（切走仍渲染/重取）',
  file: APP,
  from: '      if(!turnViewIsCurrent(turn,{viewEpoch})){',
  to: '      if(false){ // 变异：归属闸门关闭',
  expect: ['onEvent 入口必须有归属闸门'],
  run: H07,
});

// ⑪ 新建对话跳过 guard：生成中无确认直接新建
M.mutate({
  name: '⑪ H-07：新建对话跳过 guardSessionSwitch（生成中无确认新建）',
  file: APP,
  from: '  if(!(await guardSessionSwitch())) return;\n  viewEpoch+=1; // 新视图代次：旧轮的晚到 done/帧不再归属当前视图',
  to: '  viewEpoch+=1; // 变异：新建跳过切换确认',
  expect: ['新建对话必须先过 guardSessionSwitch'],
  run: H07,
});

// ⑫ 切换会话跳过 guard：生成中无确认直接切
M.mutate({
  name: '⑫ H-07：切换会话跳过 guardSessionSwitch（生成中无确认直切）',
  file: APP,
  from: "  if(!(await guardSessionSwitch())){ e.target.value=currentSession||''; return; }",
  to: '  // 变异：切换跳过 guard 与取消复位',
  expect: ['会话切换必须先过 guardSessionSwitch'],
  run: H07,
});

// ⑬ 切换会话不推进 viewEpoch：旧轮仍被判为当前视图
M.mutate({
  name: '⑬ H-07：切换会话不推进 viewEpoch（旧轮仍归属当前视图）',
  file: APP,
  from: '  viewEpoch+=1;\n  if(v){ loadSession(v); } else { finalizeCurrentSession();',
  to: '  if(v){ loadSession(v); } else { finalizeCurrentSession(); // 变异：不推进视图代次',
  expect: ['切换会话必须 viewEpoch+=1'],
  run: H07,
});

// ⑭ 生成中删除当前会话不再被挡：旧轮 done 可能把已删会话名写回当前视图
M.mutate({
  name: '⑭ H-07：生成中删除当前会话不再被挡',
  file: APP,
  from: " if(generating&&currentSession===s.file){ uiAlert('本轮仍在生成：请先停止本轮，再删除当前会话。'); return; }",
  to: '',
  expect: ['删除当前会话在生成中必须被挡住（先停止本轮）'],
  run: H07,
});

// ─────────────────────────────────────────────────────────────────────────────
// M-08：Web 应用模式附件（5 条）
// ─────────────────────────────────────────────────────────────────────────────

// ⑮ 首轮请求退回 userMessage：文本附件又"看不到"，但落盘仍含附件（M-08 原始缺陷）
M.mutate({
  name: '⑮ M-08：应用首轮 buildAppMessages 退回 userMessage（文本附件丢掉）',
  file: RUN,
  // v0.14.0（M-11）：本轮 user content 由 currentUserContent 承载（字符串或 [text, document] 数组）。
  from: '    const currentUserContent = appUserContent(appUser.text, documentBlocks);',
  to: '    const currentUserContent = appUserContent(userMessage, documentBlocks); // 变异：首轮不用 built 文本',
  expect: ['首轮 user 正文必须 = built.persistText（文本附件随 built 进请求）'],
  run: APPATTACH,
});

// ⑯ 落盘退回 userMessage：发送含附件、落盘不含 → 第二轮历史突然丢附件
M.mutate({
  name: '⑯ M-08：落盘 user 退回 userMessage（发送与落盘不再一致）',
  file: RUN,
  from: "    const persistUser = { role: 'user', content: appUser.text };",
  to: "    const persistUser = { role: 'user', content: userMessage }; // 变异：落盘与发送不一致",
  expect: ['落盘 user 内容必须与请求里的 user 正文逐字一致（M-08）'],
  run: APPATTACH,
});

// ⑰ 图片已上传但本轮 user 丢掉 document 块：图片内容不进请求（v0.14.0 M-11 口径）
M.mutate({
  name: '⑰ M-11：图片已上传 Files 但本轮 user 丢掉 document 块（图片不进请求）',
  file: RUN,
  from: '    const currentUserContent = appUserContent(appUser.text, documentBlocks);',
  to: '    const currentUserContent = appUserContent(appUser.text, []); // 变异：丢掉 document 块',
  expect: ['带图片的本轮 user content 是内容块数组'],
  run: APPATTACH,
});

// ⑱ UI 闸门重新拦截图片：应用模式下带图片发送被 UI 挡住（v0.14.0 M-11：图片已允许）
M.mutate({
  name: '⑱ M-11：UI appModeAttachmentGate 重新拦截图片（含图片 → ok:false）',
  file: VM,
  from: "  return { ok: true, images, texts: list.length - images, error: '' };",
  to: "  return { ok: images === 0, images, texts: list.length - images, error: images > 0 ? '应用模式暂不支持图片附件' : '' }; // 变异：重新拦截图片",
  expect: ['含图片 → UI 放行（服务端上传 Files）'],
  run: APPATTACH,
});

// ⑲ send() 的附件闸门关闭：图片附件照常进入生成流程
M.mutate({
  name: '⑲ M-08：send() 应用模式附件闸门关闭（图片照常发送）',
  file: APP,
  from: "    if(!attachGate.ok){ renderBanner({text:'⚠ '+attachGate.error, warn:true}); return; }",
  to: "    if(false){ renderBanner({text:'⚠ '+attachGate.error, warn:true}); return; } // 变异：闸门关闭",
  expect: ['图片闸门必须在清空输入/附件之前 return（保留用户输入，移除图片即可继续）'],
  run: APPATTACH,
});

// ─────────────────────────────────────────────────────────────────────────────
// U6：Markdown 合并 / 设置 6 组 / 四态能力矩阵（5 条）
// ─────────────────────────────────────────────────────────────────────────────

// ⑳ 预览 flushList 回退为总输出 <ul>：有序列表又被渲染成无序
M.mutate({
  name: '⑳ U6：预览 flushList 回退为总输出 <ul>（有序列表错误）',
  file: 'src/web/preview.js',
  from: "    out.push('<' + list.type + '>' + list.items.map((i) => '<li>' + i + '</li>').join('') + '</' + list.type + '>');",
  to: "    out.push('<ul>' + list.items.map((i) => '<li>' + i + '</li>').join('') + '</ul>'); // 变异：有序列表也输出 ul",
  expect: ['预览：有序列表渲染为 <ol>（不再是 <ul>）'],
  run: U6,
});

// ㉑ 聊天正文的表格分支失效：表格只剩预览支持（两套解析器再次漂移）
M.mutate({
  name: '㉑ U6：聊天正文表格分支失效（renderMarkdown 不再支持表格）',
  file: 'src/web/util.js',
  from: '    if (isTableStart(lines, i)) {',
  to: '    if (false) { // 变异：聊天正文不支持表格',
  expect: ['聊天正文：表格渲染为 .md-table（此前不支持）'],
  run: U6,
});

// ㉒ 6 组归组漏掉 capability 面板：data-sections 覆盖不全（能力与平台入口丢失）
M.mutate({
  name: '㉒ U6：设置归组漏掉 capability 面板（data-sections 覆盖不全）',
  file: HTML,
  from: 'data-sections="appearance,capability"',
  to: 'data-sections="appearance"',
  expect: ['data-sections 必须恰好覆盖全部 11 个面板（不漏、不重）'],
  run: U6,
});

// ㉓ 四态线上列全标已验证：没有实跑证据的 5 项也被说成"线上已验证"
M.mutate({
  name: '㉓ U6：四态线上列全标已验证（无实跑证据也打 ✓）',
  file: 'src/web/capability-matrix.js',
  from: "      live: m.live ? 'verified' : 'unverified',",
  to: "      live: 'verified', // 变异：全部线上已验证",
  expect: ['线上 ✓ 必须指向实跑记录'],
  run: U6,
});

// ㉔ 四态真机列全标已验证：拿本地测试冒充真机验收
M.mutate({
  name: '㉔ U6：四态真机列全标已验证（本地测试冒充真机）',
  file: 'src/web/capability-matrix.js',
  from: "      device: 'unverified',",
  to: "      device: 'verified', // 变异：真机全标已验证",
  expect: ['真机未验收 → 必须照实「未验证」（不拿单测冒充）'],
  run: U6,
});

// ㉕ renderCapabilityMatrix 不再渲染四态表：数据在但用户看不到
M.mutate({
  name: '㉕ U6：renderCapabilityMatrix 不再渲染四态验证矩阵（数据在但不可见）',
  file: APP,
  from: '  // v0.13.2 U6：四态验证矩阵（同一单一真源；与 9 行可用性矩阵相邻渲染）。\n  renderCapabilityVerification();',
  to: '  // v0.13.2 U6：四态验证矩阵（变异：不再渲染）',
  expect: ['renderCapabilityMatrix 末尾必须调用 renderCapabilityVerification()（init 已调前者）'],
  run: U6,
});

// ─────────────────────────────────────────────────────────────────────────────
// 设置面板 appApi.enabled 开关（用户反馈，6 条）
// ─────────────────────────────────────────────────────────────────────────────

// ㉖ 写盘失败也把 appApi 提交到内存：500 说"未保存"，但门闸已被关掉（/api/state 与真实相反）
M.mutate({
  name: '㉖ appApi 开关：写盘失败仍把 appApi 提交到内存（500 但已生效）',
  file: CFG_ROUTE,
  from: '    // v0.11.0（#8）：写盘失败时也**不得**让进程内 cfg 生效——落盘成功后才把副本提交回内存。\n    if (!(await persistConfig(draft))) return true;',
  to: '    // v0.11.0（#8）：（变异：写盘失败也提交 appApi）\n    if (!(await persistConfig(draft))) { cfg.appApi = draft.appApi; return true; }',
  expect: ['写盘失败时 appApi.enabled 不得被提交到内存（仍 true）'],
  run: APP_SETTING,
});

// ㉗ appApiEnabled 不做 boolean 校验：字符串 "yes"/1 被当开启、落盘脏配置
M.mutate({
  name: '㉗ appApi 开关：appApiEnabled 不做 boolean 校验（字符串/数字被接受）',
  file: CFG_ROUTE,
  from: "      if (typeof body.appApiEnabled !== 'boolean') {",
  to: '      if (false) { // 变异：不校验 boolean',
  expect: ['必须 400'],
  run: APP_SETTING,
});

// ㉘ commit 列表漏掉 appApi：落盘成功但内存 cfg.appApi 仍是旧值（需重启才生效）
M.mutate({
  name: '㉘ appApi 开关：commit 列表漏掉 appApi（落盘了但内存不生效，需重启）',
  file: CFG_ROUTE,
  from: "    for (const k of ['model', 'permission', 'sandbox', 'routing', 'contextBudget', 'timeout', 'reasoningByModel', 'notify', 'sync', 'appApi']) {",
  to: "    for (const k of ['model', 'permission', 'sandbox', 'routing', 'contextBudget', 'timeout', 'reasoningByModel', 'notify', 'sync']) { // 变异：漏 appApi",
  expect: ['响应体 appApiEnabled 立即为 true'],
  run: APP_SETTING,
});

// ㉙ readSettingsForm 不带 appApiEnabled：勾选不会随保存提交（UI 看着能开，实际没发）
M.mutate({
  name: '㉙ appApi 开关：readSettingsForm 不带 appApiEnabled（勾选不提交）',
  file: APP,
  from: ", appApiEnabled:Boolean($('#appApiEnabledChk')?.checked)",
  to: '',
  expect: ['readSettingsForm 必须带 appApiEnabled'],
  run: APP_SETTING,
});

// ㉚ reloadModels 不同步勾选：保存成功后设置面板勾选仍是旧值（要刷新页面才看到）
M.mutate({
  name: '㉚ appApi 开关：reloadModels 不同步 checkbox（保存成功后勾选不回显）',
  file: APP,
  from: "    applyAppModeUI(j.appMode, j.appModeGate);\n    // 保存 appApiEnabled 后 reloadModels 刷新 /api/state → 同步设置面板勾选 + 🔍 按钮可用态（无需刷新页面）。\n    const appApiChk=$('#appApiEnabledChk'); if(appApiChk) appApiChk.checked=j.appMode===true;",
  to: '    applyAppModeUI(j.appMode, j.appModeGate); // 变异：不同步 checkbox',
  expect: ['reloadModels 必须用最新 /api/state.appMode 同步勾选'],
  run: APP_SETTING,
});

// ㉛ 硬关文案退回旧的「config.json + 重启」指引：用户不知道设置面板可以直接开
M.mutate({
  name: '㉛ appApi 开关：硬关文案退回旧指引（config.json + 重启）',
  file: VM,
  from: "    reason = '本轮开关已禁用：全局配置 appApi.enabled=false（硬总开关）——可在 设置 → 应用模式 中开启（保存后立即生效，无需重启）。';",
  to: "    reason = '本轮开关已禁用：全局配置 appApi.enabled=false（硬总开关）——在 config.json 里设为 true 并重启服务后才能启用。';",
  expect: ['必须给出「可在 设置 → 应用模式 中开启」的指引'],
  run: APP_SETTING,
});

// ㉜ markdown-core.js 漏加同源静态白名单：app.js import 404 → 整个前端不初始化（视觉门禁 #cfgBtn 不响应）
M.mutate({
  name: '㉜ U6：markdown-core.js 漏加同源静态白名单（app.js import 404，前端不初始化）',
  file: 'src/web/routes/api.js',
  from: "p === '/' || p === '/index.html' || p === '/app.js' || p === '/util.js' || p === '/markdown-core.js' || p === '/app-projection.js'",
  to: "p === '/' || p === '/index.html' || p === '/app.js' || p === '/util.js' || p === '/app-projection.js'",
  expect: ['isStaticAsset 白名单必须包含 /markdown-core.js'],
  run: U6,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
