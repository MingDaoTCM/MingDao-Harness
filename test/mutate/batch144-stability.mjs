// 批一百四十四（v0.16.0 稳定性）：S-1 / S-2（X-2）/ S-6 / X-4 / X-5 的变异守卫。
//
// 覆盖（本批 24 条）：
//   · S-1（2 条）：desktop overrides js-yaml 回退 4.3.2；lock 里 js-yaml 回退 4.3.2；
//   · S-2（8 条）：护栏不装监听器（未处理拒绝又让进程退出）；限频关闭；误装 uncaughtException；
//     重复安装叠加监听器；dispose 拆掉其他入口仍在用的监听器；web/daemon/desktop 入口护栏被删/改错 label；
//   · X-4（3 条）：技能围栏标签被弱化；技能清单退回裸拼（无 fencedBlock）；200 字截断被取消；
//   · X-5（5 条）：摘要定位退回 substring includes；旧格式不再被识别（增量压缩回归）；随机标记退化成固定值；
//     闭合标签不再中和；首尾锚定被放宽；
//   · S-6（6 条）：SECURITY 版本比较恒真；开发窗口不再要求 PLAN；CHANGELOG 重复检查关闭；
//     doc-lint 第 ⑪ 条接线被摘；SECURITY.md 实际回退 0.14.x；CHANGELOG.md 实际出现重复 v0.15.0 章节。
//
// 用法：node test/mutate/batch144-stability.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const STABILITY = () => M.suite('test/process-guards.js');

// ── S-1：桌面依赖 js-yaml 4.3.3 ────────────────────────────────────────────
M.mutate({
  name: '① desktop overrides js-yaml 回退到 4.3.2（高危公告 GHSA-2xrw-5p2q-h55j 回流）',
  file: 'desktop/package.json',
  from: '    "js-yaml@>=4.0.0 <4.3.3": "4.3.3",',
  to: '    "js-yaml@>=4.0.0 <4.3.3": "4.3.2",',
  expect: ['js-yaml'],
  run: STABILITY,
});

M.mutate({
  name: '② desktop lock 里 js-yaml 回退 4.3.2（override 与实际安装版本漂移）',
  file: 'desktop/package-lock.json',
  from: '    "node_modules/js-yaml": {\n      "version": "4.3.3",',
  to: '    "node_modules/js-yaml": {\n      "version": "4.3.2",',
  expect: ['4.3.3'],
  run: STABILITY,
});

// ── S-2 / X-2：长驻进程 unhandledRejection 护栏 ─────────────────────────────
M.mutate({
  name: '③ 护栏不安装 unhandledRejection 监听器（未处理拒绝重新让长驻进程退出）',
  file: 'src/process-guards.js',
  from: "      proc.on('unhandledRejection', reg.listener);",
  to: "      if (false) proc.on('unhandledRejection', reg.listener);",
  expect: ['进程退出'],
  run: STABILITY,
});

M.mutate({
  name: '④ 护栏限频失效（同一窗口内超过 maxBurst 仍逐条刷屏）',
  file: 'src/process-guards.js',
  from: '      if (withinWindow && r.loggedInWindow >= r.maxBurst) {',
  to: '      if (false && withinWindow && r.loggedInWindow >= r.maxBurst) {',
  expect: ['限频'],
  run: STABILITY,
});

M.mutate({
  name: '⑤ 护栏误装 uncaughtException 处理器（同步崩溃不再退出）',
  file: 'src/process-guards.js',
  from: "      proc.on('unhandledRejection', reg.listener);\n    } catch {",
  to: "      proc.on('unhandledRejection', reg.listener);\n      proc.on('uncaughtException', reg.listener);\n    } catch {",
  expect: ['uncaughtException'],
  run: STABILITY,
});

M.mutate({
  name: '⑥ 重复安装护栏叠加监听器（每次 install 都再挂一个）',
  file: 'src/process-guards.js',
  from: '  if (!reg.listener) {',
  to: '  if (true) {',
  expect: ['重复安装'],
  run: STABILITY,
});

M.mutate({
  name: '⑦ dispose 拆掉其他入口仍在用的监听器（多入口同进程互拆护栏）',
  file: 'src/process-guards.js',
  from: '      // 仍有其他入口（或同一入口的另一次安装）在用 → 保留监听器，只剩最后一个才拆。\n      if (r.labels.size > 0) return;',
  to: '      // 变异：忽略其他入口\n      if (false) return;',
  expect: ['dispose'],
  run: STABILITY,
});

M.mutate({
  name: '⑧ Web 服务入口删掉 installProcessGuards（长驻 WebUI 又无护栏）',
  file: 'src/web/server.js',
  from: "  installProcessGuards({ label: 'web' });",
  to: '  // guard removed',
  expect: ['runWebServer'],
  run: STABILITY,
});

M.mutate({
  name: '⑨ schedule-daemon 入口删掉 installProcessGuards（调度守护又无护栏）',
  file: 'src/cli.js',
  from: "    installProcessGuards({ label: 'schedule-daemon' });",
  to: '    // guard removed',
  expect: ['schedule-daemon'],
  run: STABILITY,
});

M.mutate({
  name: '⑩ 桌面主进程护栏 label 改错（desktop 入口不再被结构断言认出）',
  file: 'desktop/main.js',
  from: "    label: 'desktop',",
  to: "    label: 'web',",
  expect: ['desktop'],
  run: STABILITY,
});

// ── X-4：技能描述走 fencedBlock ─────────────────────────────────────────────
M.mutate({
  name: '⑪ 技能围栏标签被弱化成 <skill>（描述里的 </skills_registry> 不再被中和）',
  file: 'src/skills.js',
  from: "    fencedBlock(\n      'skills_registry',",
  to: "    fencedBlock(\n      'skill',",
  expect: ['skills_registry'],
  run: STABILITY,
});

M.mutate({
  name: '⑫ 技能清单退回裸拼（去掉 fencedBlock，描述可闭合围栏/伪装指令）',
  file: 'src/skills.js',
  from:
    "    '\\n\\n## 可用技能（Skills）\\n当任务与某技能相关时，先调用 skill 工具加载对应 SKILL.md 再动手：' +\n" +
    '    fencedBlock(',
  to:
    "    '\\n\\n## 可用技能（Skills）\\n当任务与某技能相关时，先调用 skill 工具加载对应 SKILL.md 再动手：\\n' +\n" +
    '    (',
  expect: ['围栏'],
  run: STABILITY,
});

M.mutate({
  name: '⑬ 技能描述 200 字截断被取消（超长描述原样进入 system，每轮全额计费）',
  file: 'src/skills.js',
  from: "  return t.length > MAX_SKILL_DESC ? t.slice(0, MAX_SKILL_DESC) + '…' : t;",
  to: '  return t;',
  expect: ['200 字'],
  run: STABILITY,
});

// ── X-5：压缩摘要结构化定位 ──────────────────────────────────────────────────
M.mutate({
  name: '⑭ 摘要定位退回 substring includes（用户消息含 <conversation_summary> 时被误切）',
  file: 'src/compact.js',
  from: '    const parsed = parseSummaryMessage(m.content);\n    if (parsed) {',
  to: "    const parsed = m.content && String(m.content).includes('<conversation_summary>') ? { summary: '', marker: null, legacy: true } : null;\n    if (parsed) {",
  expect: ['增量路径'],
  run: STABILITY,
});

M.mutate({
  name: '⑮ 旧格式摘要不再被识别（无标记的既有会话退回全量重压，增量压缩回归）',
  file: 'src/compact.js',
  from: "  if (rest.startsWith('<!-- ')) {",
  to: '  if (true) {',
  expect: ['旧格式'],
  run: STABILITY,
});

M.mutate({
  name: '⑯ 摘要随机标记退化成固定值（用户文本可预测/冒充既有摘要）',
  file: 'src/compact.js',
  from:
    'export function makeSummaryMarker() {\n' +
    '  return `${SUMMARY_MARKER_PREFIX}${crypto.randomBytes(9).toString(\'base64url\')}`;\n' +
    '}',
  to: 'export function makeSummaryMarker() {\n  return `${SUMMARY_MARKER_PREFIX}fixedmarker001`;\n}',
  expect: ['随机'],
  run: STABILITY,
});

M.mutate({
  name: '⑰ 摘要正文里的闭合标签不再中和（下次无法结构化识别/围栏被闭合）',
  file: 'src/compact.js',
  from: "  const safe = String(summary ?? '').replace(/<\\s*\\/?\\s*conversation_summary\\b/gi, (m) => '&lt;' + m.slice(1));",
  to: "  const safe = String(summary ?? '');",
  expect: ['中和'],
  run: STABILITY,
});

M.mutate({
  name: '⑱ 摘要封装首尾锚定被放宽（闭合标签后带尾巴的消息也被当成既有摘要）',
  file: 'src/compact.js',
  from: '  if (!rest.startsWith(SUMMARY_OPEN) || !rest.endsWith(SUMMARY_CLOSE)) return null;',
  to: '  if (!rest.startsWith(SUMMARY_OPEN)) return null;',
  expect: ['首尾锚定'],
  run: STABILITY,
});

// ── S-6：SECURITY 支持版本断言 + CHANGELOG 章节唯一性 ────────────────────────
M.mutate({
  name: '⑲ SECURITY 版本比较恒真（写 0.14.x 也能过，改错版本号不红）',
  file: 'scripts/doc-lint-security.mjs',
  from: '  const sameAsPkg = secMajor === pkgMajor && secMinor === pkgMinor;',
  to: '  const sameAsPkg = true;',
  expect: ['改错版本号即红'],
  run: STABILITY,
});

M.mutate({
  name: '⑳ 开发窗口领先 minor 不再要求 PLAN 存在（无计划也能把 SECURITY 写高一版）',
  file: 'scripts/doc-lint-security.mjs',
  from: '    devAhead = secMajor === pkgMajor && secMinor === pkgMinor + 1 && Boolean(planExists(planFile));',
  to: '    devAhead = secMajor === pkgMajor && secMinor === pkgMinor + 1;',
  expect: ['PLAN-v0.16.0.md'],
  run: STABILITY,
});

M.mutate({
  name: '㉑ CHANGELOG 重复章节检查被关闭（两个 v0.15.0 章节静默通过）',
  file: 'scripts/doc-lint-security.mjs',
  from: '  if (dups.length) problems.push(',
  to: '  if (false && dups.length) problems.push(',
  expect: ['章节必须判红'],
  run: STABILITY,
});

M.mutate({
  name: '㉒ doc-lint 摘掉第 ⑪ 条接线（纯函数写了但守卫不调用 = 空守卫）',
  file: 'scripts/doc-lint.mjs',
  from: '  console.log(`⑪ SECURITY 支持版本：${s6.summary}`);',
  to: "  console.log('⑪ skipped');",
  expect: ['⑪'],
  run: STABILITY,
});

M.mutate({
  name: '㉓ SECURITY.md 实际回退到 0.14.x (current: 0.14.2)（v0.15.0 审计现场复现）',
  file: 'SECURITY.md',
  from: '| **0.16.x** (current: **0.16.0**) | Yes |',
  to: '| **0.14.x** (current: **0.14.2**) | Yes |',
  expect: ['SECURITY.md 支持版本漂移'],
  run: STABILITY,
});

M.mutate({
  name: '㉔ CHANGELOG.md 实际出现重复版本章节（v0.14.2 标题被改为 v0.15.0）',
  file: 'CHANGELOG.md',
  from: '## v0.14.2（2026-12-30）',
  to: '## v0.15.0（2026-12-30）',
  expect: ['重复版本章节'],
  run: STABILITY,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
