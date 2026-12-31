// 批一百零四（v0.11.2，UI v2 §4.8 / §4.7：设置 ›「能力与平台」矩阵 + 空态轻量化）：
// 把本批新增的每一处防护逐个改回缺陷，`test/capability-matrix.js` 必须当场红，
// 且失败输出里出现该条 `expect` 关键词（关键词对不上算逃逸——很可能失败的断言不是你改坏的那条）。
//
// 覆盖（21 条）：
//   矩阵数据 / 诚实性（7 条）：
//     ① 删掉一行（9 → 8 行，能力承诺凭空少一项）；
//     ② 联网搜索的 CLI 列改成 —（与设计稿/CLI --search 实现不符）；
//     ③ CLI 证据里的参数名改成不存在的 `--searchx`（矩阵变宣传）；
//     ④ 证据 label 不写文件路径（用户无法自行核对）；
//     ⑤ WebUI — 的 webuiGap 删除（"未接"失去可回归锚点）；
//     ⑥ 平台限制写死「linux」（windows/macOS 上显示失实）；
//     ⑦ currentPlatform 忽略 process.platform（测试/浏览器口径分叉）；
//   设置页接线（4 条）：
//     ⑧ 删掉「📊 能力与平台」导航按钮（页面进不去）；
//     ⑨ 矩阵表体 #capBody 丢失（渲染挂载点没了）；
//     ⑩ 矩阵行不加 .cfg-searchable（设置搜索过滤不到能力行）；
//     ⑪ 平台限制写死 darwin 进 HTML（本应 process.platform 生成）；
//   空态轻量化（10 条）：
//     ⑫ 恢复编号步骤（data-step，层级又变重）；⑬ 只剩两张示例卡；
//     ⑭ 小字改成只剩「Enter 发送」；⑮ 删掉模型 chip；
//     ⑯ fillExampleTask 里调用 send()（示例变成付费发送）；
//     ⑰ 离开空态不重置随机池标记（回到空态时示例抖动）；
//     ⑱ 缺 Key 文案退化成普通模型名；⑲ 删掉 chip 红色警示样式；
//     ⑳ 缺 Key 点击不再打开设置；㉑ 示例不再走 pickExamples 随机池。
//
// 用法：node test/mutate/batch104-uiv2-capability.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const CAP_TEST = () => M.suite('test/capability-matrix.js');

// —— 矩阵数据 / 诚实性 ——

// ① 删掉一行：能力承诺少一项
M.mutate({
  name: '① 删掉「语音合成 TTS」行（9 行矩阵只剩 8 行）',
  file: 'src/web/capability-matrix.js',
  from: "  {\n    name: '语音合成 TTS',\n    cli: true,\n    webui: false,\n    note: 'CLI-only（WebUI 未接，v0.16.0 如实保留）',\n    evidence: { file: 'src/commands/app.js', tokens: ['--tts'], label: 'src/commands/app.js 的 --tts 参数' },\n    webuiGap: { file: 'src/web/app.js', absent: ['--tts', '/v1/tools/tts'], label: 'WebUI 前端没有 TTS 入口/请求（弱断言）', weak: true },\n  },\n",
  to: '',
  expect: ['矩阵必须恰好 9 行'],
  run: CAP_TEST,
});

// ② 把有实现的 CLI ✓ 改成 —（矩阵与 --search 实现不符）
M.mutate({
  name: '② 联网搜索的 CLI 列改成 —（实际有 --search）',
  file: 'src/web/capability-matrix.js',
  from: "    name: '联网搜索',\n    cli: true,",
  to: "    name: '联网搜索',\n    cli: false,",
  expect: ['CLI / WebUI 可用性必须与设计稿一致'],
  run: CAP_TEST,
});

// ③ 证据参数改成源码里不存在的名字（矩阵变宣传）
M.mutate({
  name: '③ CLI 证据参数改成不存在的 --searchx（宣传而非事实）',
  file: 'src/web/capability-matrix.js',
  from: "tokens: ['--search']",
  to: "tokens: ['--searchx']",
  expect: ['防矩阵变成宣传'],
  run: CAP_TEST,
});

// ④ 证据 label 不写文件（用户无法核对）
M.mutate({
  name: '④ evidence.label 不写文件路径（证据不可定位）',
  file: 'src/web/capability-matrix.js',
  from: "label: 'src/commands/app.js 的 --file 参数'",
  to: "label: '--file 参数'",
  expect: ['evidence.label 必须写明文件路径'],
  run: CAP_TEST,
});

// ⑤ WebUI — 的缺口锚点删除（"未接"变成纯文案）
M.mutate({
  name: '⑤ 删掉 ASR 的 webuiGap（WebUI 未接失去可回归锚点）',
  file: 'src/web/capability-matrix.js',
  from: "    webuiGap: { file: 'src/web/app.js', absent: ['--asr', '/v1/tools/asr'], label: 'WebUI 前端没有 ASR 入口/请求（弱断言）', weak: true },",
  to: '    webuiGap: null,',
  expect: ['必须带 webuiGap'],
  run: CAP_TEST,
});

// ⑥ 平台限制写死 linux（其它平台显示失实）
M.mutate({
  name: '⑥ 平台限制写死「当前 linux 无沙箱」（不再随 platform 变化）',
  file: 'src/web/capability-matrix.js',
  from: "    : '沙箱隔离仅 Linux 可用（当前 ' + p + ' 无沙箱）';",
  to: "    : '沙箱隔离仅 Linux 可用（当前 linux 无沙箱）';",
  expect: ['沙箱限制必须写「当前 darwin 无沙箱」'],
  run: CAP_TEST,
});

// ⑦ 当前平台不再取 process.platform
//
// expect 必须同时列**两条**断言（v0.12.0 CI 首跑 macOS / Node 20 抓到）：
// 变异去掉 process 分支后，currentPlatform() 落到 navigator 兜底。Node 24 的
// navigator.platform 是 "MacIntel"、Linux 上是 "Linux x86_64"，于是仍归一化回同一平台名，
// 先失败的是**更靠后**的「有 process 时必须优先 process.platform」；而 Node 18/20 的
// navigator 字段是空的（或压根没有）→ 返回 'unknown'，先失败的变成更靠前的
// 「currentPlatform() 在 node 下必须等于 process.platform」。只匹配后者会把它误判成逃逸
// （exit=1 但关键词对不上）。两条都列，任何 Node 版本都能判定为"抓到"。
M.mutate({
  name: '⑦ currentPlatform 忽略 process.platform（node 与浏览器口径分叉）',
  file: 'src/web/capability-matrix.js',
  from: "  if (proc && typeof proc.platform === 'string' && proc.platform) return normalizePlatform(proc.platform);",
  to: '  // 变异：忽略 process.platform',
  expect: ['有 process 时必须优先 process.platform', 'currentPlatform() 在 node 下必须等于 process.platform'],
  run: CAP_TEST,
});

// —— 设置页接线 ——

// ⑧ 导航按钮删除（用户找不到能力与平台页）
M.mutate({
  name: '⑧ 删除「🎨 外观与能力」设置导航按钮（能力与平台失去入口）',
  file: 'src/web/index.html',
  from: '      <button class="cfg-nav-btn" data-panel="appearance" data-group="appearance" data-sections="appearance,capability">🎨 外观与能力</button>\n',
  to: '',
  expect: ['设置左侧导航必须有「🎨 外观与能力」按钮'],
  run: CAP_TEST,
});

// ⑨ 渲染挂载点丢失
M.mutate({
  name: '⑨ 矩阵表体 #capBody 丢失（渲染没有挂载点）',
  file: 'src/web/index.html',
  from: '<tbody id="capBody"></tbody>',
  to: '<tbody></tbody>',
  expect: ['面板必须有矩阵表头/表体/限制行三个挂载点'],
  run: CAP_TEST,
});

// ⑩ 矩阵行不被设置搜索过滤
M.mutate({
  name: '⑩ 矩阵行不加 .cfg-searchable（设置搜索过滤不到能力行）',
  file: 'src/web/app.js',
  from: "    tr.className = 'cfg-searchable cap-row';",
  to: "    tr.className = 'cap-row';",
  expect: ['矩阵行必须带 .cfg-searchable'],
  run: CAP_TEST,
});

// ⑪ 平台限制写死进 HTML（违反 process.platform 单一生成）
M.mutate({
  name: '⑪ 平台限制写死 darwin 进 HTML（本应由 platformLimits 生成）',
  file: 'src/web/index.html',
  from: '<div id="capLimits" class="cfg-hint cfg-searchable" data-kw="平台 限制 沙箱 Linux 应用模式 API Key"></div>',
  to: '<div id="capLimits" class="cfg-hint cfg-searchable" data-kw="平台 限制 沙箱 Linux 应用模式 API Key">沙箱隔离仅 Linux 可用（当前 darwin 无沙箱）</div>',
  expect: ['面板不得写死「darwin」'],
  run: CAP_TEST,
});

// —— 空态轻量化 ——

// ⑫ 恢复编号步骤（层级变重）
M.mutate({
  name: '⑫ 空态恢复编号步骤卡（data-step，§4.7 轻量化失效）',
  file: 'src/web/index.html',
  from: '<h2>开始一轮对话</h2>',
  to: '<h2>开始一轮对话</h2>\n      <ol class="empty-steps"><li class="empty-step" data-step="model">① 选模型</li></ol>',
  expect: ['空态不得再有编号步骤'],
  run: CAP_TEST,
});

// ⑬ 只剩两张示例卡
M.mutate({
  name: '⑬ 空态只剩两张示例卡（缺一类）',
  file: 'src/web/index.html',
  from: '      <button class="es-ex" data-cat="编程" data-example="解释 src/agent.js 的主循环" type="button">解释 src/agent.js 的主循环</button>\n',
  to: '',
  expect: ['必须有三张可点击示例卡'],
  run: CAP_TEST,
});

// ⑭ 一行小字被截断
M.mutate({
  name: '⑭ 空态小字只剩「Enter 发送」（附件/⌘K 提示丢失）',
  file: 'src/web/index.html',
  from: '<p class="es-lead">Enter 发送 · 📎 附件 · ⌘K 命令</p>',
  to: '<p class="es-lead">Enter 发送</p>',
  expect: ['小字必须是「Enter 发送 · 📎 附件 · ⌘K 命令」'],
  run: CAP_TEST,
});

// ⑮ 模型 chip 删除
M.mutate({
  name: '⑮ 删掉模型 chip（配置状态不可见）',
  file: 'src/web/index.html',
  from: '        <button class="es-chip" id="esModelChip" type="button" data-es-act="model" title="模型：点击打开会话设置；缺 Key 时打开设置 › 模型与端点">模型：—</button>\n',
  to: '',
  expect: ['标题右侧必须恰好两个配置 chip'],
  run: CAP_TEST,
});

// ⑯ 示例点击变成自动发送（付费误触发）
M.mutate({
  name: '⑯ fillExampleTask 里调用 send()（示例变成自动发送）',
  file: 'src/web/app.js',
  from: "  try { input.setSelectionRange(input.value.length, input.value.length); } catch { /* ignore */ }\n  renderEmptyState();",
  to: "  try { input.setSelectionRange(input.value.length, input.value.length); } catch { /* ignore */ }\n  renderEmptyState();\n  try { send(); } catch { /* 变异 */ }",
  expect: ['点击示例只能填入输入框，不得自动发送'],
  run: CAP_TEST,
});

// ⑰ 离开空态不重置随机池标记（回到空态示例抖动）
M.mutate({
  name: '⑰ 离开空态不重置 emptyExamplesDrawn（示例池抖动）',
  file: 'src/web/app.js',
  from: '  if (!show) { emptyExamplesDrawn = false; return; }',
  to: '  if (!show) { return; }',
  expect: ['离开空态必须重置随机池标记'],
  run: CAP_TEST,
});

// ⑱ 缺 Key 不再显示红色文案
M.mutate({
  name: '⑱ 缺 Key 时模型 chip 退化成普通模型名（看不到未配置 Key）',
  file: 'src/web/app.js',
  from: "    keyMissing ? '模型：未配置 Key' : '模型：' + md.name,",
  to: "    '模型：' + (md.name || '—'),",
  expect: ['缺 Key 时模型 chip 必须显示「未配置 Key」'],
  run: CAP_TEST,
});

// ⑲ 红色警示样式删除
M.mutate({
  name: '⑲ 删掉 .es-chip-warn 红色警示样式',
  file: 'src/web/index.html',
  from: '.es-chip.es-chip-warn{color:var(--err);border-color:var(--err)}\n',
  to: '',
  expect: ['chip 与红色警示态必须有样式'],
  run: CAP_TEST,
});

// ⑳ 缺 Key 点击不打开设置
M.mutate({
  name: '⑳ 缺 Key 点 chip 不打开设置（无处填 Key）',
  file: 'src/web/app.js',
  from: "    if (modelKeyReady === false) openSettingsPanel('models');",
  to: '    if (modelKeyReady === false) openSessionSheet();',
  expect: ['缺 Key 时点 chip 必须打开设置'],
  run: CAP_TEST,
});

// ㉑ 示例不再走随机池
M.mutate({
  name: '㉑ 示例不再走 pickExamples 随机池（写死/为空）',
  file: 'src/web/app.js',
  from: '    const picks = pickExamples({ count: 3 });',
  to: '    const picks = [];',
  expect: ['示例必须仍由 viewmodel.pickExamples({count:3}) 抽取'],
  run: CAP_TEST,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
