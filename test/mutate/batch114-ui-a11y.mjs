// 批一百一十四（v0.13.0 U1 可访问性基础，审计 M-18）：把「统一 overlay/focus 管理器 / 表单 label /
// 运行条 live 拆分 / 语义与键盘 / 空态 banner 位置 / 术语」的每处修复逐个改回缺陷，
// 对应守卫 test/ui-a11y.js 必须当场红（expect 命中失败断言原文）。
//
// 覆盖（21 条）：
//   ① openOverlay 一律 aria-modal=false（模态语义丢失）
//   ② 打开不保存 activeElement（关闭无法还焦点）
//   ③ closeOverlay 不还原焦点
//   ④ Tab 焦点陷阱失效（Tab 逃出 dialog）
//   ⑤ Esc 关栈底而不是栈顶（嵌套浮层乱关）
//   ⑥ 背景 inert 失效（模态时背景仍可交互/可读）
//   ⑦ 删除确认默认焦点跑到「确定」（危险操作默认确认）
//   ⑧ aria-labelledby 不再设置（dialog 无可访问名）
//   ⑨ #cmName 的 aria-label 变空（settings 出现无名字控件）
//   ⑩ 运行条重新加 aria-live（秒表逐秒播报回归）
//   ⑪ #srStatus 去掉 aria-live（阶段变化不再播报）
//   ⑫ #chat 去掉 role=log
//   ⑬ skip-link 变成 span（跳到输入框失效）
//   ⑭ #bannerSlot 删除（横幅区没了）
//   ⑮ 术语退回「模型与 API Key」
//   ⑯ 读屏播报不按阶段去重（同阶段每次刷新都播报 → 逐秒播报回归）
//   ⑰ auditFormLabels 忽略 aria-label（有名字的控件被误判无名）
//   ⑱ auditFormLabels 忽略包裹 <label>
//   ⑲ 复制代码块退回 span（失键盘可达）
//   ⑳ renderBanner 不再用 #bannerSlot（回插 #chat，挡空态）
//   ㉑ announceRunStatus 每次刷新都写 #srStatus（空文本也写）
//
// 用法：node test/mutate/batch114-ui-a11y.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const A11Y = () => M.suite('test/ui-a11y.js');

// ① 模态语义：aria-modal 恒 false
M.mutate({
  name: '① openOverlay 一律 aria-modal=false（模态语义丢失）',
  file: 'src/web/app.js',
  from: "      el.setAttribute('aria-modal', modal ? 'true' : 'false');",
  to: "      el.setAttribute('aria-modal', 'false');",
  expect: ['模态浮层必须 aria-modal=true'],
  run: A11Y,
});

// ② 打开不保存 activeElement
M.mutate({
  name: '② 打开浮层不保存 document.activeElement（关闭无法还焦点）',
  file: 'src/web/app.js',
  from: '    entry.opener = (active && active !== document.body) ? active : null;',
  to: '    entry.opener = null;',
  expect: ['全部关闭后焦点回到最初的触发元素', '关闭第二层后焦点回到第二层的 opener'],
  run: A11Y,
});

// ③ 关闭不还焦点
M.mutate({
  name: '③ closeOverlay 不还原焦点（关闭后焦点丢在浮层里）',
  file: 'src/web/app.js',
  from: '    try { op.focus({ preventScroll: true }); } catch { try { op.focus(); } catch { /* ignore */ } }',
  to: '    /* 变异：不还焦点 */',
  expect: ['全部关闭后焦点回到最初的触发元素'],
  run: A11Y,
});

// ④ Tab 焦点陷阱失效
M.mutate({
  name: '④ Tab 焦点陷阱失效（焦点可逃出 dialog）',
  file: 'src/web/app.js',
  from: "  if (e.key === 'Tab' && top.trap) {",
  to: '  if (false) {',
  expect: ['Tab 在最后一个可聚焦元素上必须回绕到第一个'],
  run: A11Y,
});

// ⑤ Esc 关栈底
M.mutate({
  name: '⑤ Esc 关栈底而不是栈顶（嵌套浮层乱关）',
  file: 'src/web/app.js',
  from: "function closeTopOverlay() {\n  const top = overlayStack[overlayStack.length - 1];",
  to: 'function closeTopOverlay() {\n  const top = overlayStack[0];',
  expect: ['Esc 必须关闭栈顶（第二层）'],
  run: A11Y,
});

// ⑥ 背景 inert 失效
M.mutate({
  name: '⑥ 模态浮层不 inert 背景（背景仍可交互/可读）',
  file: 'src/web/app.js',
  from: '    if (top && top.modal !== false && !keep.has(child)) overlaySetInert(child, true);',
  to: '    if (false) overlaySetInert(child, true);',
  expect: ['模态打开时背景（header）必须 inert + aria-hidden'],
  run: A11Y,
});

// ⑦ 确认框默认焦点跑到「确定」
M.mutate({
  name: '⑦ 删除确认默认焦点在「确定」（危险操作默认确认）',
  file: 'src/web/app.js',
  from: "initialFocus: () => m.querySelector('[data-a=c]')",
  to: "initialFocus: () => m.querySelector('[data-a=y]')",
  expect: ['默认焦点必须在「取消」'],
  run: A11Y,
});

// ⑧ dialog 不再有 aria-labelledby
M.mutate({
  name: '⑧ openOverlay 不再设置 aria-labelledby（dialog 无可访问名）',
  file: 'src/web/app.js',
  from: "      if (o.labelledBy) { el.setAttribute('aria-labelledby', o.labelledBy); if (el.removeAttribute) el.removeAttribute('aria-label'); }",
  to: '      if (o.labelledBy) { /* 变异：不设 aria-labelledby */ }',
  expect: ['openOverlay 必须设置 aria-labelledby'],
  run: A11Y,
});

// ⑨ 设置控件 aria-label 变空
M.mutate({
  name: '⑨ 设置 #cmName 的 aria-label 变空（出现无名字控件）',
  file: 'src/web/index.html',
  from: 'aria-label="自定义模型名称"',
  to: 'aria-label=""',
  expect: ['index.html 不得有可访问名称为空的控件'],
  run: A11Y,
});

// ⑩ 运行条重新 aria-live（秒表逐秒播报）
M.mutate({
  name: '⑩ 运行条重新加 aria-live（秒表逐秒播报回归）',
  file: 'src/web/index.html',
  from: '<div id="runStrip" class="run-strip" aria-label="运行状态">',
  to: '<div id="runStrip" class="run-strip" aria-label="运行状态" aria-live="polite">',
  expect: ['#runStrip 不得再有 aria-live'],
  run: A11Y,
});

// ⑪ announcer 不再 live
M.mutate({
  name: '⑪ #srStatus 去掉 aria-live（阶段变化不再播报）',
  file: 'src/web/index.html',
  from: '<div id="srStatus" class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>',
  to: '<div id="srStatus" class="sr-only" role="status" aria-atomic="true"></div>',
  expect: ['#srStatus 必须 aria-live=polite'],
  run: A11Y,
});

// ⑫ #chat 丢 role=log
M.mutate({
  name: '⑫ #chat 去掉 role=log',
  file: 'src/web/index.html',
  from: '<div id="chat" role="log" aria-label="对话记录" tabindex="-1"></div>',
  to: '<div id="chat" aria-label="对话记录" tabindex="-1"></div>',
  expect: ['#chat 必须 role="log"'],
  run: A11Y,
});

// ⑬ skip-link 不再是链接
M.mutate({
  name: '⑬ skip-link 变成 span（跳到输入框失效）',
  file: 'src/web/index.html',
  from: '<a class="skip-link" href="#input">跳到输入框</a>',
  to: '<span class="skip-link">跳到输入框</span>',
  expect: ['skip-link #2 必须跳到 #input'],
  run: A11Y,
});

// ⑭ 横幅槽位删除
M.mutate({
  name: '⑭ #bannerSlot 删除（横幅区没了）',
  file: 'src/web/index.html',
  from: '<div id="bannerSlot"></div>',
  to: '',
  expect: ['必须有 #bannerSlot'],
  run: A11Y,
});

// ⑮ 术语退回
M.mutate({
  name: '⑮ 术语退回「模型与 API Key」',
  file: 'src/web/index.html',
  from: '<h4 class="cfg-h4">模型与端点</h4>',
  to: '<h4 class="cfg-h4">模型与 API Key</h4>',
  expect: ['设置页标题必须是「模型与端点」'],
  run: A11Y,
});

// ⑯ 播报不按阶段去重
M.mutate({
  name: '⑯ 读屏播报不按阶段去重（同阶段每次刷新都播报 → 逐秒播报回归）',
  file: 'src/web/viewmodel.js',
  from: "    else if (!aborted && !stopping && phase !== p.phase) text = '阶段：' + phase;",
  to: "    else if (!aborted && !stopping) text = '阶段：' + phase;",
  expect: ['同阶段刷新不得重复播报'],
  run: A11Y,
});

// ⑰ 审计忽略 aria-label
M.mutate({
  name: '⑰ auditFormLabels 忽略 aria-label（有名字的控件被误判无名）',
  file: 'src/web/viewmodel.js',
  from: "    if (c.ariaLabel) { name = c.ariaLabel; via = 'aria-label'; }",
  to: "    if (false) { name = c.ariaLabel; via = 'aria-label'; }",
  expect: ['四种来源都必须被识别'],
  run: A11Y,
});

// ⑱ 审计忽略包裹 label
M.mutate({
  name: '⑱ auditFormLabels 忽略包裹 <label>',
  file: 'src/web/viewmodel.js',
  from: "    if (!name && c.label && c.label.text) { name = c.label.text; via = 'label-wrapped'; }",
  to: "    if (false) { name = c.label.text; via = 'label-wrapped'; }",
  expect: ['四种来源都必须被识别'],
  run: A11Y,
});

// ⑲ 复制代码块退回 span
M.mutate({
  name: '⑲ 复制代码块退回 span（失键盘可达）',
  file: 'src/web/util.js',
  from: '<button type="button" class="cb-copy" aria-label="复制代码">复制</button>',
  to: '<span class="cb-copy" style="cursor:pointer">复制</span>',
  expect: ['代码块复制必须是真 <button type="button">'],
  run: A11Y,
});

// ⑳ renderBanner 不再用 #bannerSlot
M.mutate({
  name: '⑳ renderBanner 不再用 #bannerSlot（回插 #chat，挡空态）',
  file: 'src/web/app.js',
  from: "  const slot=$('#bannerSlot');\n  if(slot){ slot.appendChild(d); } else { insertBeforeActiveMsg(d); }",
  to: "  const slot=null;\n  if(slot){ slot.appendChild(d); } else { insertBeforeActiveMsg(d); }",
  expect: ['renderBanner 必须把横幅 append 到 #bannerSlot'],
  run: A11Y,
});

// ㉑ announcer 每次刷新都写 live 区
M.mutate({
  name: '㉑ announceRunStatus 每次刷新都写 #srStatus（空文本也写）',
  file: 'src/web/app.js',
  from: '  if(next.text) node.textContent=next.text;',
  to: '  node.textContent=next.text;',
  expect: ['只有 next.text 非空'],
  run: A11Y,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
