// 批一百四十一（v0.15.0）：输入框去重/状态反馈 + 「关于」版本获取失败 + bwrap cwd∈mdh 边界的变异守卫。
//
// 覆盖（本批 6 条）：
//   · ① 「关于」版本：/api/version 去掉 MINGDAO_VERSION 注入回退（桌面壳打包态又读不到版本）；
//   · ② renderSessionSettings 重新写 #enhanceMeta（模型·权限第二份文案回流）；
//   · ③ index.html 重新出现 #enhanceMeta 节点；
//   · ④ #appModePop role 退回 dialog（非模态 popover 却标 dialog，a11y 回归）；
//   · ⑤ 主按钮「■ 停止中…」退回「⏹ 停止中…」（停止符号不统一）；
//   · ⑥ bwrap 遮蔽 cwd∈$MINGDAO_HOME 时退回整目录 tmpfs（清空 cwd 的 RR-2 回归）。
//
// 用法：node test/mutate/batch141-v0150-ui-version.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const ENHANCE = () => M.suite('test/prompt-enhance.js');
const SMOKE = () => M.suite('test/smoke.js');
const SANDBOX = () => M.suite('test/sandbox-secrets.js');

// ① /api/version 去掉 MINGDAO_VERSION 注入回退（回到只读 package.json → 桌面壳打包态版本恒空）
M.mutate({
  name: '① /api/version 去掉 MINGDAO_VERSION 注入回退（桌面壳「关于」版本又恒空）',
  file: 'src/web/routes/domains/misc.js',
  from: "    let version = String(process.env.MINGDAO_VERSION || '');\n    if (!version) {",
  to: "    let version = '';\n    if (!version) {",
  expect: ['注入 MINGDAO_VERSION 时 /api/version 必须返回注入版本'],
  run: ENHANCE,
});

// ② renderSessionSettings 重新写 #enhanceMeta（模型·权限同屏两份回流）
M.mutate({
  name: '② renderSessionSettings 重新写 #enhanceMeta（模型·权限同屏两份回流）',
  file: 'src/web/app.js',
  from: "  set('#chipModel', md.label || md.name || '模型');\n  set('#chipPerm', permissionModeLabel(mode));",
  to: "  set('#chipModel', md.label || md.name || '模型');\n  set('#chipPerm', permissionModeLabel(mode));\n  set('#enhanceMeta', (md.label || md.name || '模型') + ' · ' + permissionModeLabel(mode));",
  expect: ['renderSessionSettings 不得再写 #enhanceMeta'],
  run: ENHANCE,
});

// ③ index.html 重新出现 #enhanceMeta 节点
M.mutate({
  name: '③ index.html 重新出现 #enhanceMeta 节点（enhanceBar 右侧模型·权限文案回流）',
  file: 'src/web/index.html',
  from: '      <button id="appModeChip" class="enhance-chip" type="button" data-state="off" data-tone="muted" aria-haspopup="dialog" aria-expanded="false" aria-controls="appModePop">应用模式未开启</button>',
  to: '      <button id="appModeChip" class="enhance-chip" type="button" data-state="off" data-tone="muted" aria-haspopup="dialog" aria-expanded="false" aria-controls="appModePop">应用模式未开启</button>\n      <span id="enhanceMeta" class="enhance-meta">模型 · 权限</span>',
  expect: ['#enhanceBar 不得再出现 #enhanceMeta'],
  run: ENHANCE,
});

// ④ #appModePop role 退回 dialog（非模态 popover 标 dialog）
M.mutate({
  name: '④ #appModePop role 退回 dialog（非模态 popover 却标 dialog，a11y 回归）',
  file: 'src/web/index.html',
  from: '<div id="appModePop" role="region" aria-label="应用模式说明" hidden>',
  to: '<div id="appModePop" role="dialog" aria-label="应用模式说明" hidden>',
  expect: ['#appModePop 必须 role=region'],
  run: ENHANCE,
});

// ⑤ 主按钮「■ 停止中…」退回「⏹ 停止中…」（停止符号不统一）
M.mutate({
  name: '⑤ 主按钮「■ 停止中…」退回「⏹ 停止中…」（停止符号不统一）',
  file: 'src/web/app.js',
  from: "  if(stopping){ sendBtn.textContent='■ 停止中…'; sendBtn.className='danger'; sendBtn.disabled=true; return; }",
  to: "  if(stopping){ sendBtn.textContent='⏹ 停止中…'; sendBtn.className='danger'; sendBtn.disabled=true; return; }",
  expect: ['点停止必须立刻有可见反馈（按钮进「■ 停止中…」）'],
  run: SMOKE,
});

// ⑥ bwrap 遮蔽 cwd∈$MINGDAO_HOME 时退回整目录 tmpfs（清空 cwd）
M.mutate({
  name: '⑥ bwrap 遮蔽 cwd∈$MINGDAO_HOME 时退回整目录 tmpfs（RR-2 清空 cwd 回归）',
  file: 'src/tools/bash.js',
  // v0.16.0（S-7）：cwdInsideMdh 改为 realpath 后比较（字符串前缀不再是唯一判定）；锚点同步新实现。
  from: '  const cwdInsideMdh = mdh\n    ? cwdReal && mdhReal\n      ? insideOrSame(cwdReal, mdhReal)\n      : insideOrSame(cwdAbs, mdh)\n    : false;',
  to: '  const cwdInsideMdh = false;',
  expect: ['cwd 落在 MINGDAO_HOME 内时不得对整目录 --tmpfs'],
  run: SANDBOX,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
