// 批四十五（v0.6.21 §3.83：界面重排第三步——只做视觉细节）的变异验证。
//
// 第三步只允许少量、可逐条核对的 CSS/结构微调（不整段引入设计稿 CSS）：
//   ① 承载信息的次要文本 --faint→--dim（token 本身不动）；
//   ② 顶栏右半区收进 .hdr-right（overflow-x:auto + min-width:0），1000px 下费用/搜索/历史会话不裁切；
//   ③ 右栏四标签统一 .seg 分段控件观感（只改样式，不改切页行为）；
//   ④ 会话设置弹层 padding/gap/圆角/标题字号对齐设计稿。
// 本批把每一处修复逐个改回缺陷，test/smoke.js §155 必须当场红——否则“视觉细节”只是口头描述。
//
// 覆盖（任务书要求 ≥6 条，本批 13 条）：对比度回退/漏点名/rp-foot 漏改/token 被改/顶栏不可滚动/
// 不能收缩/envBadge 不让位/历史会话移出容器/标签少一个 seg 类/分段控件外框回退/选中态回退/
// 弹层 body 间距回退/弹层 effective 间距回退/弹层宽度回退。
import { makeMutator } from './lib.mjs';
const M = makeMutator();
const SEC = () => M.section('155');
// v2 M2 起本批同时覆盖 §165（工具行 / 消息节奏 / 流式增量）。
const SEC165 = () => M.section('165');

// ① 对比度回退：分组规则的 color 改回 --faint（关键信息又变回 3.26~4.92:1）
// 注：v2 M3 空态轻量化后分组末尾从 `.empty-step .es-state` 换成 `.empty-examples .es-ex::before`，
//     缺陷语义不变（分组不再解析为 --fg-2）。
M.mutate({
  name: '① 次要文本颜色改回 --faint（对比度修复整体失效）',
  file: 'src/web/index.html',
  from: '.empty-examples .es-ex::before{color:var(--fg-2)}',
  to: '  .empty-examples .es-ex::before{color:var(--fg-3)}',
  expect: ['点名选择器的 color 必须解析为 --fg-2'],
  run: SEC,
});

// ② 漏点名：rp-foot 说明留在 --faint（这条正是任务书点名的“rp-foot 说明”）
M.mutate({
  name: '② 对比度规则漏掉 rp-foot 说明',
  file: 'src/web/index.html',
  from: '.rp-foot .grow,\n.ss-src,',
  to: '  .ss-src,',
  expect: ['承载信息的次要文本必须点名 .rp-foot .grow'],
  run: SEC,
});

// ③ 改指针变量本身：把 --dim 改成 --faint 的值（任务书明确禁止的“改 token”）
M.mutate({
  name: '③ 改 --dim token 本身（把 --dim 改成 --faint 取值）',
  file: 'src/web/index.html',
  from: '  --fg-1:#F2F4F7; --fg-2:#A8B0BA; --fg-3:#6E7782;',
  to: '  --fg-1:#F2F4F7; --fg-2:#6E7782; --fg-3:#6E7782;',
  expect: ['暗色 --fg-2 必须照抄'],
  run: SEC,
});

// ④ 顶栏图标组不再推到最右：justify-content 改 flex-start（右半区控件贴到标题后面，顶栏节奏塌掉）
M.mutate({
  name: '④ .hdr-right 不再把图标组推到最右（justify-content:flex-start）',
  file: 'src/web/index.html',
  from: ';justify-content:flex-end;overflow:hidden}',
  to: ';justify-content:flex-start;overflow:hidden}',
  expect: ['.hdr-right 必须把图标组推到最右'],
  run: SEC,
});

// ⑤ flex 子项不能收缩：min-width:0 → auto（容器拒绝小于内容宽度，长会话名仍把顶栏撑爆）
M.mutate({
  name: '⑤ .hdr-right 的 min-width:0 被改回 auto',
  file: 'src/web/index.html',
  from: ';flex:1 1 auto;min-width:0;justify-content:flex-end;overflow:hidden}',
  to: ';flex:1 1 auto;min-width:auto;justify-content:flex-end;overflow:hidden}',
  expect: ['.hdr-right 必须 min-width:0'],
  run: SEC,
});

// ⑥ 会话标题不收窄：≤1100px 仍按 340px 占位，右侧图标组被挤出视口
M.mutate({
  name: '⑥ ≤1100px 不再收窄会话标题（#crumb 去掉 220px 上限）',
  file: 'src/web/index.html',
  from: '  #crumb{max-width:220px}\n',
  to: '',
  expect: ['会话标题必须收到 220px'],
  run: SEC,
});

// ⑦ 历史会话移出 .hdr-right：顶栏右半区的 hidden 兼容节点集合不再齐全。
M.mutate({
  name: '⑦ 历史会话 #sessions 被移出 .hdr-right',
  file: 'src/web/index.html',
  from: '    <select id="sessions" title="历史会话" hidden aria-label="历史会话"><option value="">历史会话</option></select>\n',
  to: '',
  expect: ['#sessions 必须保留在 .hdr-right 内'],
  run: SEC,
});

// ⑦b crumb 不限宽：会话名一长，右侧图标组被挤回视口外
M.mutate({
  name: '⑦b #crumb 不再限宽 340px（长会话名把右侧图标组挤出视口）',
  file: 'src/web/index.html',
  from: '#crumb{display:inline-flex;align-items:center;gap:var(--sp-1);min-width:0;max-width:340px;',
  to: '#crumb{display:inline-flex;align-items:center;gap:var(--sp-1);min-width:0;max-width:640px;',
  expect: ['#crumb 必须限宽 340px'],
  run: SEC,
});

// ⑧ 标签按钮少一个 seg 类：四个标签不再“统一类”，分段控件样式只命中三个
M.mutate({
  name: '⑧ 「任务」标签按钮丢失 seg 类',
  file: 'src/web/index.html',
  from: '    <button id="rtTasks" type="button" role="tab" data-tab="tasks" aria-selected="false" aria-controls="tabTasks" class="seg">',
  to: '    <button id="rtTasks" type="button" role="tab" data-tab="tasks" aria-selected="false" aria-controls="tabTasks">',
  expect: ['右栏四个标签必须都带同一 seg 类'],
  run: SEC,
});

// ⑨ 分段控件外框回退：回到旧的“一排独立按钮”（padding:0 12px 8px、无 bg3 轨道、无 9px 圆角）
M.mutate({
  name: '⑨ .rp-tabs 分段控件外框回退成旧的一排按钮',
  file: 'src/web/index.html',
  from: '.rp-tabs{display:flex;gap:var(--sp-1);padding:3px;margin:0 var(--sp-3) var(--sp-2);flex:none;background:var(--bg-3);border:1px solid var(--border);border-radius:var(--r-control)}',
  to: '.rp-tabs{display:flex;gap:var(--sp-1);padding:0 var(--sp-3) var(--sp-2);flex:none}',
  expect: ['.rp-tabs 必须包含 padding:3px'],
  run: SEC,
});

// ⑩ 选中态回退：panel 底/ text 字 → bg3 底 / dim 字（选中项和未选中项几乎分不清）
M.mutate({
  name: '⑩ .rp-tabs .seg.on 选中态回退（底色与文字对比丢失）',
  file: 'src/web/index.html',
  from: '.rp-tabs .seg.on{background:var(--ctl-selected-bg);color:var(--ctl-selected-fg);font-weight:600;box-shadow:var(--shadow-sm)}',
  to: '.rp-tabs .seg.on{background:var(--bg-3);color:var(--fg-2);font-weight:600;box-shadow:var(--shadow-sm)}',
  expect: ['.rp-tabs .seg.on 必须包含 background:var(--ctl-selected-bg)'],
  run: SEC,
});

// ⑪ 弹层 body 间距回退：11px 13px → 10px 12px
M.mutate({
  name: '⑪ 会话设置 .ss-body 内边距回退到 10px 12px',
  file: 'src/web/index.html',
  from: '.ss-body{padding:11px 13px;overflow-y:auto;min-height:0}',
  to: '.ss-body{padding:10px 12px;overflow-y:auto;min-height:0}',
  expect: ['.ss-body 内边距必须对齐设计稿 11px 13px'],
  run: SEC,
});

// ⑫ 弹层 effective 间距回退：13px/11px + 8px 10px → 12px/8px + 7px 9px
M.mutate({
  name: '⑫ 会话设置 .ss-effective 间距回退',
  file: 'src/web/index.html',
  from: '.ss-effective{margin:0 13px 11px;padding:var(--sp-2) 10px;border:1px dashed var(--border-weak);border-radius:var(--r-card);font-size:var(--fs-micro);color:var(--fg-2);line-height:1.65}',
  to: '.ss-effective{margin:0 12px 8px;padding:7px 9px;border:1px dashed var(--border-weak);border-radius:var(--r-card);font-size:var(--fs-micro);color:var(--fg-2);line-height:1.65}',
  expect: ['.ss-effective 间距必须对齐设计稿'],
  run: SEC,
});

// ⑬ 弹层宽度回退：400px → 410px（设计稿对齐失效）
M.mutate({
  name: '⑬ 会话设置弹层宽度回退到 410px',
  file: 'src/web/index.html',
  from: 'width:min(400px,calc(100vw - 24px));max-height:min(72vh,560px)',
  to: 'width:min(410px,calc(100vw - 24px));max-height:min(72vh,560px)',
  expect: ['#sessSheet 宽度必须对齐设计稿 400px'],
  run: SEC,
});


// ============================================================================
// v2 M2 §165：工具行 / 消息节奏 / 流式增量（把呈现层契约逐个改回缺陷）
// ============================================================================

// ⑩ 工具行成功默认展开（成功也铺满输出 → 对话流被输出淹没，设计稿明确要折叠）
M.mutate({
  name: '⑩ 工具行成功默认展开（不再折叠）',
  file: 'src/web/app.js',
  from: "  wrap.open = state==='fail' || openTraceTools.has(key); // 失败默认展开错误首行；其余按本会话记忆",
  to: '  wrap.open = true;',
  expect: ['成功默认折叠、失败默认展开'],
  run: SEC165,
});

// ⑪ 超时被混成 fail（橙色超时态消失，用户分不清「失败」与「超时」）
M.mutate({
  name: '⑪ 工具行超时态被并进 fail（橙色消失）',
  file: 'src/web/app.js',
  from: "  if(r && (r.timedOut===true || /超时|timeout/i.test(String(r.error||'')))) return 'timeout';",
  to: '',
  expect: ['工具行必须区分 live / timeout / fail / ok 四态'],
  run: SEC165,
});

// ⑫ 展开输出不再限高（480px 内滚退化成整段铺开，长输出吃掉整个消息列表）
M.mutate({
  name: '⑫ 工具输出展开不再限高 480px',
  file: 'src/web/index.html',
  from: 'max-height:480px;overflow:auto;font-family:var(--mono)',
  to: 'max-height:none;overflow:auto;font-family:var(--mono)',
  expect: ['展开输出必须最高 480px、内部滚动'],
  run: SEC165,
});

// ⑬ 用户消息不再限宽（80% → 100%，长消息糊满整列，与助手正文的层级消失）
M.mutate({
  name: '⑬ 用户气泡不再限宽 80%',
  file: 'src/web/index.html',
  from: '.msg-user .bubble{background:var(--user-bubble);border:1px solid var(--border);border-radius:var(--r-card);padding:var(--sp-2) var(--sp-3);max-width:80%;',
  to: '.msg-user .bubble{background:var(--user-bubble);border:1px solid var(--border);border-radius:var(--r-card);padding:var(--sp-2) var(--sp-3);max-width:100%;',
  expect: ['用户消息必须是右对齐气泡'],
  run: SEC165,
});

// ⑭ 思考过程又被流式强制展开（默认折叠的一行头被撕开）
M.mutate({
  name: '⑭ 思考过程流式时强制展开（默认折叠失效）',
  file: 'src/web/app.js',
  from: "        const meta=det.querySelector('[data-think-meta]');",
  to: "        det.open=true; const meta=det.querySelector('[data-think-meta]');",
  expect: ['思考过程流式时不得强制展开'],
  run: SEC165,
});

// ⑮ 流式退回「每帧整段 innerHTML 重建」（审计 M-1 的 O(n²) 回归）
M.mutate({
  name: '⑮ 流式恢复整段 innerHTML 重建（审计 M-1 回归）',
  file: 'src/web/app.js',
  from: "  const update=()=>{ if(pending) return; pending=true; requestAnimationFrame(()=>{ pending=false; const seg=msg._activeContent; if(!seg) return; content=seg; seg.innerHTML=renderMarkdown(seg._segRaw||''); scroll(); }); };",
  to: "  const update=()=>{ if(pending) return; pending=true; requestAnimationFrame(()=>{ pending=false; const seg=msg._activeContent; if(!seg) return; content=seg; seg.innerHTML=renderMarkdown(raw); scroll(); }); };",
  expect: ['流式不得再整段 innerHTML 重建'],
  run: SEC165,
});


// ⑯ 确认卡回到全屏遮罩（历史 bug：遮住输入区与停止键）
M.mutate({
  name: '⑯ 确认卡改回全屏遮罩（modal-mask + position:fixed）',
  file: 'src/web/app.js',
  from: "  const card=document.createElement('div'); card.className='perm-card';",
  to: "  const card=document.createElement('div'); card.className='modal-mask'; card.style.cssText='position:fixed;inset:0';",
  expect: ['确认卡必须是 .perm-card 挂进消息流'],
  run: SEC165,
});

// ⑰ 命令块丢类（风险/三键还在，但命令被渲成普通段落，看不清要执行什么）
M.mutate({
  name: '⑰ 确认卡命令块丢失 .perm-q（命令不再等宽呈现）',
  file: 'src/web/app.js',
  from: `'<div class="perm-q">'+esc(q)+'</div>'`,
  to: `'<div class="perm-qq">'+esc(q)+'</div>'`,
  expect: ['确认卡必须有命令块'],
  run: SEC165,
});

// ⑱ A 键失效（键盘三档退化成 y/n；「始终允许本会话」只能靠鼠标点）
M.mutate({
  name: '⑱ A 键失不再是「始终允许本会话」',
  file: 'src/web/app.js',
  from: "  else if(e.key==='a'||e.key==='A'){ e.preventDefault(); settleAsk(entry,'always'); } // 始终允许本会话\n",
  to: '',
  expect: ['A 键 = 始终允许本会话'],
  run: SEC165,
});

if (!M.report()) process.exit(1);
