// v0.13.0 U5 视觉门禁的纯函数回归（scripts/ui-visual-check.mjs）。
//
// 运行：node test/ui-visual-check.js
//
// 本套件**不启动 Electron**：视觉门禁的真实渲染证据由 `node scripts/ui-visual-check.mjs`
// 在 CI 的 visual job 里产生；这里钉住门禁自己的"尺子"：
//   ① 4 组合矩阵（1440×900 暗/亮、1000×800 暗、390×844 暗@2x 移动）与像素尺寸；
//   ② CLI 解析（--out/--only/--ui-shot/--timeout/--verbose/--help，非法输入 exit 2 的判定）；
//   ③ 报告断言对合成探针数据的判定：无溢出、关键 DOM、390 输入区宽度/可输入/发送单行、
//      1000 运行入口（宽松候选）、主题、截图尺寸、pageErrors、ui-shot 失败；
//   ④ 报告汇总计数 + failures 定位（combo/screen/check）+ 可注入的 evaluateComboFn；
//   ⑤ 页面探针源码自包含且包含全部关键选择器（getClientRects 量文本行数，非像素比对）。
//   ⑥ v0.13.1 flake 重试：仅 UI 启动类失败（exit 5/1、UnknownVizError）重试 1 次；
//      第一次 5 第二次 0 → 通过且 retries=1；两次都 5 → 红；断言失败/exit 4/超时/--no-retry 不重试。
//
// 之所以用合成数据：断言逻辑是纯函数，应该独立于真实 UI 状态被钉死——否则 UI 一改，
// 门禁的"尺子"本身就没有测试保护了。
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const V = await import(pathToFileURL(path.join(root, 'scripts', 'ui-visual-check.mjs')).href);

let passed = 0;
/** @param {string} name */
function ok(name) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

// ---------- 合成探针数据（形状与 scripts/ui-visual-check.mjs 的 probeInPage 返回值一致） ----------
/** @param {any} combo */
function healthyNodes() {
  /** @type {Record<string, any>} */
  const nodes = {};
  for (const sel of V.PROBE_SELECTORS) {
    nodes[sel] = { present: true, count: 1, visible: true, children: 1, rect: { x: 0, y: 0, width: 10, height: 10, right: 10, bottom: 10 }, text: '' };
  }
  nodes['.cfg-nav-btn'].count = 6; // v0.13.2 U6：设置导航 11 组 → 6 组
  nodes['#paletteList'].children = 5;
  nodes['#chat .msg-user'].count = 1;
  nodes['#chat .msg-ai'].count = 1;
  return nodes;
}

/** @param {any} combo @param {string} name */
function healthyScreen(combo, name) {
  const mobile = !!combo.mobile;
  return {
    title: 'MingDao Harness',
    viewport: { innerWidth: combo.width, innerHeight: combo.height, dpr: combo.scale },
    theme: combo.theme,
    bodyClass: mobile ? 'narrow-side narrow-run' : 'run-open',
    overflow: { docScrollWidth: combo.width, bodyScrollWidth: combo.width, innerWidth: combo.width, overflowPx: 0, offenders: [] },
    nodes: healthyNodes(),
    composer: {
      input: { present: true, visible: true, rect: { width: mobile ? 300 : 600 }, width: mobile ? 300 : 600, disabled: false, readOnly: false, ariaDisabled: false },
      send: { present: true, visible: true, rect: { width: 56 }, text: '发送', lineCount: 1, whiteSpace: 'nowrap', fontSize: '13px', lineHeight: 'normal' },
    },
    runAffordance:
      combo.width === 1000
        ? { ok: true, visibleRunPanel: false, matched: ['#runStrip'] }
        : { ok: true, visibleRunPanel: combo.width === 1440, matched: ['#runPanel'] },
    // v0.13.1：顶部右侧控件（移动端被收进 ⋯ → 空数组 → 不产生这条断言）
    headerControls: mobile
      ? []
      : [
          { id: 'runEntryBtn', left: 892, right: 946, width: 54, scrollWidth: 52, clientWidth: 52, overflow: 0 },
          { id: 'paletteBtn', left: 950, right: 1022, width: 72, scrollWidth: 70, clientWidth: 70, overflow: 0 },
          { id: 'cfgBtn', left: 1026, right: 1056, width: 30, scrollWidth: 28, clientWidth: 28, overflow: 0 },
          { id: 'themeBtn', left: 1060, right: 1090, width: 30, scrollWidth: 28, clientWidth: 28, overflow: 0 },
          { id: 'updateBtn', left: 1094, right: 1124, width: 30, scrollWidth: 28, clientWidth: 28, overflow: 0 },
          { id: 'helpBtn', left: 1128, right: 1158, width: 30, scrollWidth: 28, clientWidth: 28, overflow: 0 },
        ],
    activeElementId: '',
  };
}

/** @param {any} combo @param {Record<string, any>} [overrides] */
function healthyProbe(combo, overrides = {}) {
  const probes = V.EXPECTED_SCREENS.map((name) => ({ screen: name, ok: true, data: healthyScreen(combo, name) }));
  const shots = V.EXPECTED_SCREENS.map((name) => ({ name, width: combo.width * combo.scale, height: combo.height * combo.scale, bytes: 1000 }));
  return {
    ok: true,
    electron: { source: 'fixture', version: '45.8.2' },
    run: { theme: combo.theme, width: combo.width, height: combo.height, scale: combo.scale, mobile: !!combo.mobile },
    shots,
    probes,
    typeCheck: combo.mobile ? { ok: true, accepted: true, via: 'fixture' } : null,
    warnings: [],
    pageErrors: [],
    ...overrides,
  };
}

/** @param {string} id */
function comboOf(id) {
  const c = V.MATRIX.find((x) => x.id === id);
  assert.ok(c, '测试夹具找不到组合 ' + id);
  return c;
}

function healthyRuns() {
  /** @type {Record<string, any>} */
  const runs = {};
  for (const combo of V.MATRIX) runs[combo.id] = { exitCode: 0, timedOut: false, probe: healthyProbe(combo), output: '' };
  return runs;
}

/** @param {any} probe @param {string} name */
function screenIn(probe, name) {
  return probe.probes.find((/** @type {any} */ p) => p.screen === name);
}

/** @param {any} probe @param {string} name */
function shotIn(probe, name) {
  return probe.shots.find((/** @type {any} */ s) => s.name === name);
}

try {
  // ---------- ① 验收矩阵：4 组合，尺寸/主题/DPR 固定 ----------
  {
    assert.equal(V.MATRIX.length, 4, '视觉门禁必须恰好 4 个组合');
    assert.deepEqual(
      V.MATRIX.map((c) => [c.id, c.width, c.height, c.scale, c.theme, c.mobile]),
      [
        ['desktop-dark', 1440, 900, 1, 'dark', false],
        ['desktop-light', 1440, 900, 1, 'light', false],
        ['mid-dark', 1000, 800, 1, 'dark', false],
        ['mobile-dark', 390, 844, 2, 'dark', true],
      ],
      '矩阵必须正好是 U5 要求的四组（1440 暗/亮、1000、390 移动）'
    );
    assert.equal(new Set(V.MATRIX.map((c) => c.id)).size, 4, '组合 id 必须唯一');
    assert.equal(390 * 2, 780, '390×844 @2x 的截图宽度应为 780');
    assert.equal(844 * 2, 1688, '390×844 @2x 的截图高度应为 1688');
    assert.deepEqual(V.EXPECTED_SCREENS, ['home', 'settings', 'palette', 'session', 'sheet'], '每组合 5 屏');
    assert.deepEqual(Object.keys(V.SCREEN_RULES).sort(), [...V.EXPECTED_SCREENS].sort(), '每屏都要有关键 DOM 规则');
    for (const rules of Object.values(V.SCREEN_RULES)) {
      for (const r of rules) {
        for (const sel of Array.isArray(r.sel) ? r.sel : [r.sel]) {
          assert.ok(V.PROBE_SELECTORS.includes(sel), `关键规则选择器 ${sel} 必须被探针测量（否则永远缺失）`);
        }
      }
    }
    for (const sel of ['#input', '#sendBtn', '#cfgModal', '#paletteMask', '#sessSheet', '#hdrMoreBtn', '#helpBtn', '#enhanceBar', '#enhanceBtn', '#appModeChip']) {
      assert.ok(V.PROBE_SELECTORS.includes(sel), '探针必须测量 ' + sel);
    }
    // v0.14.0 §6.2 / §6.3：增强动作条/入口/帮助入口必须纳入 home 屏关键 DOM 规则（窄屏走「⋯」兜底）。
    const homeRules = V.SCREEN_RULES.home;
    assert.ok(homeRules.some((/** @type {any} */ r) => r.sel === '#enhanceBar' && r.mode === 'visible'), 'home 屏必须规则 #enhanceBar 可见');
    assert.ok(homeRules.some((/** @type {any} */ r) => Array.isArray(r.sel) && r.sel.includes('#enhanceBtn') && r.sel.includes('#composerMoreBtn')), 'home 屏必须规则「增强入口或窄屏 ⋯」');
    assert.ok(homeRules.some((/** @type {any} */ r) => Array.isArray(r.sel) && r.sel.includes('#helpBtn') && r.sel.includes('#hdrMoreBtn')), 'home 屏必须规则「帮助入口或窄屏 ⋯」');
    assert.ok(V.RUN_SELECTORS.includes('#runEntryBtn'), 'U2 新增的运行入口 #runEntryBtn 必须在宽松候选里');
    ok('① 矩阵：4 组合 / 5 屏 / 像素尺寸 / 每屏规则选择器都被探针覆盖（含 #runEntryBtn、#hdrMoreBtn）');
  }

  // ---------- ② CLI 解析（含 --only / --out / --timeout 的非法输入） ----------
  {
    const d = V.parseArgs([]);
    assert.equal(d.out, V.parseArgs([]).out, '默认 out 必须稳定');
    assert.ok(path.isAbsolute(d.out), '默认 out 必须是绝对路径');
    assert.equal(d.only, null, '默认跑全矩阵');
    assert.equal(d.timeoutMs, 180000, '默认单组合超时 180s');
    assert.equal(d.noRetry, false, '默认允许 1 次 flake 重试');
    assert.equal(d.verbose, false);
    assert.ok(d.uiShot.endsWith(path.join('scripts', 'ui-shot.mjs')), '默认 ui-shot 指向 scripts/ui-shot.mjs');

    const p = V.parseArgs(['--out', 'rel/out', '--only', 'mobile-dark,desktop-dark', '--timeout', '1234', '--verbose', '--ui-shot', 'x/ui-shot.mjs']);
    assert.ok(path.isAbsolute(p.out) && p.out.endsWith(path.join('rel', 'out')), '--out 相对路径按 cwd 解析为绝对路径');
    assert.deepEqual(p.only, ['desktop-dark', 'mobile-dark'], '--only 按矩阵顺序去重（不按输入顺序）');
    assert.equal(p.timeoutMs, 1234, '--timeout 毫秒');
    assert.equal(p.verbose, true);
    assert.ok(p.uiShot.endsWith(path.join('x', 'ui-shot.mjs')), '--ui-shot 可覆盖');
    assert.deepEqual(V.parseArgs(['--only=mid-dark']).only, ['mid-dark'], '支持 --flag=value 写法');
    assert.equal(V.parseArgs(['--help']).help, true, '--help 可识别');
    assert.equal(V.parseArgs(['-h']).help, true, '-h 可识别');
    assert.equal(V.parseArgs(['--no-retry']).noRetry, true, '--no-retry 可关闭重试');

    assert.throws(() => V.parseArgs(['--bogus']), V.UsageError, '未知参数必须 UsageError');
    assert.throws(() => V.parseArgs(['--only', 'no-such-combo']), V.UsageError, '--only 未知组合必须报错');
    assert.throws(() => V.parseArgs(['--only', '']), V.UsageError, '--only 空值必须报错');
    assert.throws(() => V.parseArgs(['--timeout', '0']), V.UsageError, '--timeout 必须正数');
    assert.throws(() => V.parseArgs(['--out']), V.UsageError, '--out 缺值必须报错');
    ok('② CLI 解析：默认值 / --out 相对解析 / --only 矩阵序去重 / --timeout / --ui-shot / --no-retry / --help / 非法参数抛 UsageError');
  }

  // ---------- ③ 探针源码：自包含、可解析、含关键测量（Range 行数 / scrollWidth） ----------
  {
    const src = V.buildProbeSource();
    assert.ok(typeof src === 'string' && src.length > 500, '探针源码不能为空');
    // 只编译不调用：确认是合法 JS 表达式（页面里会 executeJavaScript 这段）。
    const ctor = new Function('return ' + src);
    assert.equal(typeof ctor, 'function', '探针源码必须是可解析的 JS 表达式');
    assert.ok(src.includes('scrollWidth'), '探针必须量 scrollWidth');
    assert.ok(src.includes('getClientRects'), '探针必须用 Range.getClientRects 量文本行数（不是猜 white-space）');
    assert.ok(src.includes('isVisible'), '探针必须判断可见性');
    assert.ok(src.includes(JSON.stringify(V.PROBE_SELECTORS)), '探针源码必须注入全部 PROBE_SELECTORS');
    assert.ok(src.includes(JSON.stringify(V.RUN_SELECTORS)), '探针源码必须注入 RUN_SELECTORS（自包含，不引用模块作用域）');
    assert.ok(!/RUN_SELECTORS\s*\)/.test(src.replace(JSON.stringify(V.RUN_SELECTORS), '')), '探针函数体里不得残留对模块变量 RUN_SELECTORS 的裸引用（上次实测 page error）');
    ok('③ 探针源码：合法表达式 / 自包含（选择器经 JSON 注入，无模块作用域引用）/ 量 scrollWidth + getClientRects');
  }

  // ---------- ④ 健康数据：4 组合全绿 + 汇总计数 ----------
  {
    const report = V.buildReport(healthyRuns());
    assert.equal(report.ok, true, '健康数据必须全绿');
    assert.equal(report.schema, 'mdh-ui-visual-report/1');
    assert.equal(report.partial, false);
    assert.equal(report.summary.totalCombos, 4);
    assert.equal(report.summary.passedCombos, 4);
    assert.equal(report.summary.totalScreens, 20, '4 组合 × 5 屏 = 20 屏');
    assert.equal(report.summary.passedScreens, 20);
    assert.equal(report.summary.failedChecks, 0, '健康数据不应有失败断言');
    assert.equal(report.failures.length, 0);
    for (const combo of report.combos) {
      assert.equal(combo.screens.length, 5, `${combo.id} 必须有 5 屏`);
      assert.deepEqual(combo.screens.map((/** @type {any} */ s) => s.name), V.EXPECTED_SCREENS);
      for (const screen of combo.screens) {
        for (const id of ['screenshot', 'theme', 'no-horizontal-overflow', 'dom-nodes']) {
          assert.ok(screen.checks.some((/** @type {any} */ c) => c.id === id && c.ok), `${combo.id}/${screen.name} 缺断言 ${id}`);
        }
      }
      assert.ok(combo.checks.some((/** @type {any} */ c) => c.id === 'ui-shot-exit' && c.ok));
      assert.ok(combo.checks.some((/** @type {any} */ c) => c.id === 'page-errors' && c.ok));
    }
    assert.ok(report.combos.find((/** @type {any} */ c) => c.id === 'mobile-dark').checks.some((/** @type {any} */ c) => c.id === 'mobile-input-type' && c.ok));
    assert.ok(report.combos.find((/** @type {any} */ c) => c.id === 'mid-dark').screens[0].checks.some((/** @type {any} */ c) => c.id === 'run-affordance' && c.ok));
    assert.ok(!report.combos.find((/** @type {any} */ c) => c.id === 'desktop-dark').screens[0].checks.some((/** @type {any} */ c) => c.id === 'run-affordance'), '运行入口断言只针对 1000 宽度');
    ok('④ 健康数据全绿：4 组合 / 20 屏 / 93 条断言；mobile-input-type 只在移动组合、run-affordance 只在 1000 组合');
  }

  // ---------- ⑤ 横向溢出：> innerWidth + 1 才失败；容差 1px ----------
  {
    const combo = comboOf('desktop-dark');
    const probe = healthyProbe(combo);
    const data = screenIn(probe, 'home').data;
    data.overflow = { docScrollWidth: combo.width + 1, bodyScrollWidth: combo.width + 1, innerWidth: combo.width, overflowPx: 1, offenders: [] };
    let res = V.evaluateScreen(combo, 'home', screenIn(probe, 'home'), shotIn(probe, 'home'));
    assert.equal(res.ok, true, 'scrollWidth = innerWidth + 1 在容差内，应通过');
    data.overflow = { docScrollWidth: combo.width + 2, bodyScrollWidth: combo.width + 2, innerWidth: combo.width, overflowPx: 2, offenders: [{ tag: 'div', id: 'wide', cls: '', left: 0, right: 1442, width: 1442 }] };
    res = V.evaluateScreen(combo, 'home', screenIn(probe, 'home'), shotIn(probe, 'home'));
    const chk = res.checks.find((/** @type {any} */ c) => c.id === 'no-horizontal-overflow');
    assert.equal(res.ok, false, 'scrollWidth = innerWidth + 2 必须失败');
    assert.equal(chk.ok, false);
    assert.match(chk.detail, /1442/, '失败详情要带实际 scrollWidth');
    assert.match(chk.detail, /1440/, '失败详情要带 innerWidth');
    assert.match(chk.detail, /#wide/, '失败详情要带越界元素（便于定位）');
    ok('⑤ 横向溢出：innerWidth+1 容差内通过 / +2 失败 / 详情含 scrollWidth 与越界元素');
  }

  // ---------- ⑤b v0.13.1：顶部右侧控件挤压（#paletteBtn 30px 盒溢出「⌘K 搜索」）----------
  {
    const combo = comboOf('desktop-dark');
    const probe = healthyProbe(combo);
    let res = V.evaluateScreen(combo, 'home', screenIn(probe, 'home'), shotIn(probe, 'home'));
    assert.ok(res.checks.some((/** @type {any} */ c) => c.id === 'header-controls-spacing' && c.ok), '健康数据：顶部控件不溢出/不重叠 → 通过');
    const data = screenIn(probe, 'home').data;
    // 复现 v0.13.0 真机：paletteBtn 宽 30，但内容 41 → 溢出
    data.headerControls[1] = { id: 'paletteBtn', left: 992, right: 1022, width: 30, scrollWidth: 41, clientWidth: 28, overflow: 13 };
    res = V.evaluateScreen(combo, 'home', screenIn(probe, 'home'), shotIn(probe, 'home'));
    let chk = res.checks.find((/** @type {any} */ c) => c.id === 'header-controls-spacing');
    assert.equal(chk.ok, false, 'paletteBtn scrollWidth 41 > clientWidth 28 必须红');
    assert.match(chk.detail, /paletteBtn/, '详情必须点名溢出控件');
    // 重叠（相邻控件 left < 前一个 right）：paletteBtn left 940 < runEntryBtn.right 946
    const probe2 = healthyProbe(combo);
    const d2 = screenIn(probe2, 'home').data;
    d2.headerControls[1] = { id: 'paletteBtn', left: 940, right: 1000, width: 60, scrollWidth: 58, clientWidth: 58, overflow: 0 };
    res = V.evaluateScreen(combo, 'home', screenIn(probe2, 'home'), shotIn(probe2, 'home'));
    chk = res.checks.find((/** @type {any} */ c) => c.id === 'header-controls-spacing');
    assert.equal(chk.ok, false, '相邻控件重叠必须红');
    assert.match(chk.detail, /↔/, '重叠详情要给相邻对');
    // 移动端：控件都收进 ⋯ → 不产生该断言
    const mcombo = comboOf('mobile-dark');
    const mprobe = healthyProbe(mcombo);
    res = V.evaluateScreen(mcombo, 'home', screenIn(mprobe, 'home'), shotIn(mprobe, 'home'));
    assert.ok(!res.checks.some((/** @type {any} */ c) => c.id === 'header-controls-spacing'), '移动端控件隐藏 → 不产生 header-controls-spacing 断言');
    ok('⑤b 顶部控件挤压：paletteBtn 溢出 13px 必红 / 重叠必红 / 移动端不产生该断言 / 健康数据通过');
  }

  // ---------- ⑥ 390×844 输入区：宽度 240 边界 / 可输入 / 发送单行 ----------
  {
    const combo = comboOf('mobile-dark');
    const probe = healthyProbe(combo);
    const home = screenIn(probe, 'home');
    const shot = shotIn(probe, 'home');

    home.data.composer.input.width = 240;
    let res = V.evaluateScreen(combo, 'home', home, shot);
    assert.ok(res.checks.find((/** @type {any} */ c) => c.id === 'mobile-input-width').ok, '#input 宽 240px 必须通过（边界）');
    home.data.composer.input.width = 239;
    res = V.evaluateScreen(combo, 'home', home, shot);
    let chk = res.checks.find((/** @type {any} */ c) => c.id === 'mobile-input-width');
    assert.equal(chk.ok, false, '#input 宽 239px 必须失败');
    assert.match(chk.detail, /239/, '宽度失败详情要带实际值');
    assert.match(chk.detail, /240/, '宽度失败详情要带阈值');

    home.data.composer.input.width = 300;
    home.data.composer.send.lineCount = 2;
    res = V.evaluateScreen(combo, 'home', home, shot);
    chk = res.checks.find((/** @type {any} */ c) => c.id === 'mobile-send-single-line');
    assert.equal(chk.ok, false, '发送按钮文本 2 行必须失败（v0.13.0 实测的窄屏回归）');
    assert.match(chk.detail, /行数=2/);
    assert.match(chk.detail, /发送/);

    home.data.composer.send.lineCount = 1;
    home.data.composer.send.text = '';
    res = V.evaluateScreen(combo, 'home', home, shot);
    assert.equal(res.checks.find((/** @type {any} */ c) => c.id === 'mobile-send-single-line').ok, false, '空文本的发送按钮不算单行成功');

    home.data.composer.send.text = '发送';
    home.data.composer.input.disabled = true;
    res = V.evaluateScreen(combo, 'home', home, shot);
    assert.equal(res.checks.find((/** @type {any} */ c) => c.id === 'mobile-input-editable').ok, false, 'disabled 输入框必须判不可输入');
    home.data.composer.input.disabled = false;

    // 真输入实测：ui-shot --type-test 的 accepted 是组合级断言
    const runs = healthyRuns();
    runs['mobile-dark'].probe.typeCheck = { ok: true, accepted: false, via: 'fixture', after: { value: '' } };
    const report = V.buildReport(runs);
    assert.equal(report.ok, false, 'typeCheck 未接受输入必须使整个门禁失败');
    assert.ok(report.failures.some((/** @type {any} */ f) => f.combo === 'mobile-dark' && f.check === 'mobile-input-type'), '失败定位到 mobile-input-type');
    ok('⑥ 390 输入区：#input ≥240 边界、239 失败带实际值、发送 2 行失败、空文本不算通过、disabled 判不可输入、typeCheck.accepted=false 整门禁红');
  }

  // ---------- ⑦ 关键屏 DOM：缺节点 / 不可见 / 数量不足分别失败 ----------
  {
    const homeCombo = comboOf('desktop-dark');
    const homeProbe = healthyProbe(homeCombo);
    screenIn(homeProbe, 'home').data.nodes['#sendBtn'].visible = false;
    let res = V.evaluateScreen(homeCombo, 'home', screenIn(homeProbe, 'home'), shotIn(homeProbe, 'home'));
    let chk = res.checks.find((/** @type {any} */ c) => c.id === 'dom-nodes');
    assert.equal(chk.ok, false, '发送按钮不可见必须失败');
    assert.match(chk.detail, /发送按钮/, '详情要报出缺哪个节点');
    assert.match(chk.detail, /#sendBtn/);

    const setProbe = healthyProbe(homeCombo);
    const settings = screenIn(setProbe, 'settings');
    settings.data.nodes['#cfgModal'].visible = false;
    res = V.evaluateScreen(homeCombo, 'settings', settings, shotIn(setProbe, 'settings'));
    assert.equal(res.checks.find((/** @type {any} */ c) => c.id === 'dom-nodes').ok, false, '设置弹窗不可见必须失败');

    const palProbe = healthyProbe(homeCombo);
    const palette = screenIn(palProbe, 'palette');
    palette.data.nodes['#paletteList'].children = 0;
    res = V.evaluateScreen(homeCombo, 'palette', palette, shotIn(palProbe, 'palette'));
    assert.equal(res.checks.find((/** @type {any} */ c) => c.id === 'dom-nodes').ok, false, '命令面板列表空必须失败');

    const sesProbe = healthyProbe(homeCombo);
    const session = screenIn(sesProbe, 'session');
    session.data.nodes['#chat .msg-ai'].count = 0;
    res = V.evaluateScreen(homeCombo, 'session', session, shotIn(sesProbe, 'session'));
    assert.equal(res.checks.find((/** @type {any} */ c) => c.id === 'dom-nodes').ok, false, '会话屏没有助手消息必须失败');

    const sheetProbe = healthyProbe(homeCombo);
    const sheet = screenIn(sheetProbe, 'sheet');
    sheet.data.nodes['#modelSel'].present = false;
    res = V.evaluateScreen(homeCombo, 'sheet', sheet, shotIn(sheetProbe, 'sheet'));
    assert.equal(res.checks.find((/** @type {any} */ c) => c.id === 'dom-nodes').ok, false, '会话设置弹层缺模型选择器必须失败');

    // U2 窄屏顶栏收敛：<560px 直接按钮隐藏，但「⋯」#hdrMoreBtn 可见 → 设置/命令面板入口仍算存在。
    const mobileCombo = comboOf('mobile-dark');
    const mobileProbe = healthyProbe(mobileCombo);
    const mobileHome = screenIn(mobileProbe, 'home');
    mobileHome.data.nodes['#cfgBtn'].visible = false;
    mobileHome.data.nodes['#paletteBtn'].visible = false;
    mobileHome.data.nodes['#hdrMoreBtn'].visible = true;
    res = V.evaluateScreen(mobileCombo, 'home', mobileHome, shotIn(mobileProbe, 'home'));
    assert.equal(res.ok, true, '窄屏直接按钮隐藏但 #hdrMoreBtn 可见时应通过（U2 顶栏收敛）');
    mobileHome.data.nodes['#hdrMoreBtn'].visible = false;
    res = V.evaluateScreen(mobileCombo, 'home', mobileHome, shotIn(mobileProbe, 'home'));
    chk = res.checks.find((/** @type {any} */ c) => c.id === 'dom-nodes');
    assert.equal(chk.ok, false, '直接按钮与「更多」都不可见时必须失败');
    assert.match(chk.detail, /#cfgBtn \| #hdrMoreBtn/, '失败详情要列出 any-visible 候选');
    ok('⑦ 关键屏 DOM：home 发送按钮不可见 / settings 弹窗不可见 / palette 列表空 / session 无助手消息 / sheet 缺模型选择器 → 指名失败；窄屏「⋯」兜底生效');
  }

  // ---------- ⑧ 1000×800 运行入口（宽松）：无入口失败；#runStrip 或新 #runEntryBtn 均可通过 ----------
  {
    const combo = comboOf('mid-dark');
    const probe = healthyProbe(combo);
    const home = screenIn(probe, 'home');
    home.data.runAffordance = { ok: false, visibleRunPanel: false, matched: [] };
    let res = V.evaluateScreen(combo, 'home', home, shotIn(probe, 'home'));
    let chk = res.checks.find((/** @type {any} */ c) => c.id === 'run-affordance');
    assert.equal(chk.ok, false, '1000 宽度无运行入口必须失败');
    assert.match(chk.detail, /运行入口/);

    home.data.runAffordance = { ok: true, visibleRunPanel: false, matched: ['#runStrip'] };
    res = V.evaluateScreen(combo, 'home', home, shotIn(probe, 'home'));
    assert.equal(res.checks.find((/** @type {any} */ c) => c.id === 'run-affordance').ok, true, '现有 #runStrip 状态条算运行入口（宽松）');

    home.data.runAffordance = { ok: true, visibleRunPanel: false, matched: ['#runEntryBtn（标签含"运行"）'] };
    res = V.evaluateScreen(combo, 'home', home, shotIn(probe, 'home'));
    assert.equal(res.checks.find((/** @type {any} */ c) => c.id === 'run-affordance').ok, true, 'U2 的 #runEntryBtn 也算（宽松）');
    ok('⑧ 1000×800 运行入口：无入口红；#runStrip / #runEntryBtn 任一可见即通过（宽松候选，不锁死新 UI）');
  }

  // ---------- ⑨ 截图尺寸 / 主题 / 缺图 / 缺探针 ----------
  {
    const combo = comboOf('mobile-dark');
    let probe = healthyProbe(combo);
    let res = V.evaluateScreen(combo, 'home', screenIn(probe, 'home'), shotIn(probe, 'home'));
    assert.equal(res.checks.find((/** @type {any} */ c) => c.id === 'screenshot').ok, true, '780×1688 是移动组合的期望尺寸');

    // DPR 1 的 390×844 图不合格（说明 --mobile 的 @2x 没生效）
    const badShot = { ...shotIn(probe, 'home'), width: 390, height: 844 };
    res = V.evaluateScreen(combo, 'home', screenIn(probe, 'home'), badShot);
    let chk = res.checks.find((/** @type {any} */ c) => c.id === 'screenshot');
    assert.equal(chk.ok, false, '尺寸不符必须失败');
    assert.match(chk.detail, /390×844/);
    assert.match(chk.detail, /780×1688/);

    res = V.evaluateScreen(combo, 'home', screenIn(probe, 'home'), null);
    assert.equal(res.checks.find((/** @type {any} */ c) => c.id === 'screenshot').ok, false, '缺截图必须失败');

    probe = healthyProbe(combo);
    screenIn(probe, 'home').data.theme = 'light';
    res = V.evaluateScreen(combo, 'home', screenIn(probe, 'home'), shotIn(probe, 'home'));
    assert.equal(res.checks.find((/** @type {any} */ c) => c.id === 'theme').ok, false, '暗色组合拿到 light 必须失败');

    res = V.evaluateScreen(combo, 'home', null, shotIn(probe, 'home'));
    assert.equal(res.checks.find((/** @type {any} */ c) => c.id === 'probe').ok, false, '缺探针必须失败');
    assert.equal(res.ok, false);
    ok('⑨ 截图尺寸（390×844@2x=780×1688）/ 缺图 / 主题不符 / 缺探针 均失败且详情带期望值');
  }

  // ---------- ⑩ ui-shot 失败 / pageErrors：整组合红、屏未评估 ----------
  {
    const runs = healthyRuns();
    runs['desktop-light'].exitCode = 4;
    runs['desktop-light'].probe = null;
    let report = V.buildReport(runs);
    assert.equal(report.ok, false);
    let combo = report.combos.find((/** @type {any} */ c) => c.id === 'desktop-light');
    assert.equal(combo.ok, false);
    assert.equal(combo.checks.find((/** @type {any} */ c) => c.id === 'ui-shot-exit').ok, false);
    assert.equal(combo.screens.every((/** @type {any} */ s) => !s.ok), true, 'ui-shot 失败时所有屏必须标未评估');
    assert.ok(report.failures.some((/** @type {any} */ f) => f.combo === 'desktop-light' && f.check === 'ui-shot-exit'));

    const runs2 = healthyRuns();
    runs2['desktop-dark'].probe.pageErrors = ['console.error: boom @ app.js:1'];
    report = V.buildReport(runs2);
    combo = report.combos.find((/** @type {any} */ c) => c.id === 'desktop-dark');
    assert.equal(combo.checks.find((/** @type {any} */ c) => c.id === 'page-errors').ok, false, 'console error 必须使组合红');
    assert.match(combo.checks.find((/** @type {any} */ c) => c.id === 'page-errors').detail, /boom/, '详情要带第一条错误');
    assert.equal(report.summary.passedCombos, 3);
    ok('⑩ ui-shot 非 0 / 超时或 pageErrors 非空 → 组合红、屏标未评估、失败清单含 ui-shot-exit / page-errors');
  }

  // ---------- ⑪ 汇总与可注入检查函数：failures 定位 + partial + evaluateComboFn ----------
  {
    const runs = healthyRuns();
    screenIn(runs['mobile-dark'].probe, 'home').data.composer.input.width = 30;
    const report = V.buildReport(runs);
    assert.equal(report.ok, false);
    assert.equal(report.summary.totalCombos, 4);
    assert.equal(report.summary.passedCombos, 3);
    assert.equal(report.summary.failedScreens, 1);
    assert.equal(report.failures.length, 1, '只应有一条失败（#input 宽 30）');
    assert.deepEqual(
      { combo: report.failures[0].combo, screen: report.failures[0].screen, check: report.failures[0].check },
      { combo: 'mobile-dark', screen: 'home', check: 'mobile-input-width' },
      'failures 必须能定位到 combo/screen/check'
    );

    // 可注入：用假 evaluator 验证 buildReport 的编排（只跑子集、partial 标记、按矩阵顺序）
    const seen = [];
    const fake = (/** @type {any} */ combo, /** @type {any} */ run) => {
      seen.push([combo.id, !!run]);
      return { id: combo.id, label: combo.label, theme: combo.theme, width: combo.width, height: combo.height, scale: combo.scale, mobile: combo.mobile, ok: true, electron: null, checks: [], screens: [] };
    };
    const partial = V.buildReport({ 'mid-dark': {} }, { matrix: [comboOf('mid-dark')], partial: true, evaluateComboFn: fake, now: new Date('2026-12-26T00:00:00Z') });
    assert.deepEqual(seen, [['mid-dark', true]], 'evaluateComboFn 必须按矩阵调用并拿到 run');
    assert.equal(partial.partial, true, '子集运行要标 partial');
    assert.equal(partial.generatedAt, '2026-12-26T00:00:00.000Z', 'generatedAt 可注入（时间不进断言）');
    assert.equal(partial.summary.totalCombos, 1);
    assert.equal(partial.ok, true);

    const summaryText = V.formatSummary(report);
    assert.match(summaryText, /✗ 失败/);
    assert.match(summaryText, /mobile-dark/);
    assert.match(summaryText, /mobile-input-width/);
    assert.match(V.formatSummary(V.buildReport(healthyRuns())), /✓ 通过/);
    ok('⑪ 汇总/失败定位（combo+screen+check）/ partial / evaluateComboFn 注入 / formatSummary 红绿文案');
  }

  // ---------- ⑫ v0.13.1 重试判据：只认 UI 启动类失败 ----------
  {
    const rc = V.retryReasonOf;
    assert.match(rc({ exitCode: 5, output: '[ui-shot] ✗ Error: UnknownVizError ...' }) || '', /UnknownVizError/, 'exit 5 + UnknownVizError 必须重试并给出原因');
    assert.match(rc({ exitCode: 5, output: 'capturePage 空图' }) || '', /exit=5/, 'exit 5（无 UnknownVizError 字样）也属于截图/渲染启动失败 → 重试');
    assert.match(rc({ exitCode: 1, output: 'WebUI 服务启动超时' }) || '', /exit=1/, 'exit 1 服务启动失败 → 重试');
    assert.ok(rc({ exitCode: 7, output: 'Error: UnknownVizError boom' }), '输出含 UnknownVizError 时任何非零退出都重试');
    assert.equal(rc({ exitCode: 4, output: '页面报错（1 条）：console.error ...' }), null, 'exit 4 页面报错是断言类 → 不重试');
    assert.equal(rc({ exitCode: 2, output: '未知参数' }), null, 'exit 2 参数错不重试');
    assert.equal(rc({ exitCode: 3, output: '找不到 Electron' }), null, 'exit 3 Electron 不可用重试无用 → 不重试');
    assert.equal(rc({ exitCode: 5, output: '', timedOut: true }), null, '超时不重试（避免 2×180s）');
    assert.equal(rc({ exitCode: 0, output: '', probe: {} }), null, 'exit 0 的断言失败不归这里管 → 不重试');
    assert.equal(rc(null), null, '没有 run 不重试');
    ok('⑫ 重试判据：exit5/exit1/UnknownVizError 重试；exit2/3/4、超时、exit0 一律不重试');
  }

  // ---------- ⑬ v0.13.1 重试成功：第一次 5（UnknownVizError）→ 第二次 0 → 通过且 retries=1 ----------
  {
    const combo = comboOf('desktop-dark');
    const okProbe = healthyProbe(combo);
    const seq = [
      { exitCode: 5, timedOut: false, probe: null, output: '[ui-shot] ✗ 截图失败：Error: UnknownVizError', durationMs: 1200 },
      { exitCode: 0, timedOut: false, probe: okProbe, output: '[ui-shot] ✓ 5 张截图', durationMs: 1300 },
    ];
    let calls = 0;
    const logs = [];
    const origLog = console.log;
    let run;
    try {
      console.log = (...args) => logs.push(args.join(' '));
      run = await V.runComboWithRetry(combo, {}, async () => seq[calls++]);
    } finally {
      console.log = origLog;
    }
    assert.equal(calls, 2, '第一次 5 第二次 0 → 必须重试恰好 1 次（共 2 次尝试）');
    assert.ok(logs.some((l) => /重试 1\/1/.test(l) && /UnknownVizError/.test(l)), '日志必须写明「重试 1/1（原因…）」');
    assert.equal(run.exitCode, 0, '最终 run 用第二次（成功）的退出码');
    assert.equal(run.retries, 1, 'run.retries 必须记 1');
    assert.equal(run.attempts.length, 2, '两次尝试都要记录');
    assert.deepEqual(run.attempts.map((a) => a.exitCode), [5, 0], 'attempts 要能看出第一次 5、第二次 0');
    assert.deepEqual(run.attempts.map((a) => a.attempt), [1, 2]);
    assert.match(run.attempts[0].outputTail || '', /UnknownVizError/, '第一次失败的输出尾部要留证据');

    const runs = healthyRuns();
    runs[combo.id] = run;
    let seenRun = null;
    const report = V.buildReport(runs, {
      evaluateComboFn: (/** @type {any} */ c, /** @type {any} */ r, /** @type {any} */ t) => {
        if (c.id === combo.id) seenRun = r;
        return V.evaluateCombo(c, r, t);
      },
    });
    assert.equal(report.ok, true, '重试后成功 → 门禁通过');
    const c = report.combos.find((/** @type {any} */ x) => x.id === combo.id);
    assert.equal(c.retries, 1, '组合报告里要能看出 retries=1');
    assert.deepEqual(c.attempts.map((/** @type {any} */ a) => a.exitCode), [5, 0], '组合 attempts 要保留两次退出码');
    assert.equal(seenRun.retries, 1, '注入的 evaluateComboFn 要能拿到 retries/attempts');
    assert.equal(seenRun.attempts.length, 2);
    assert.equal(report.summary.retries, 1, '汇总要能看出发生过 1 次重试');
    assert.equal(report.summary.retriedCombos, 1);
    assert.match(V.formatSummary(report), /重试 1 次（共 2 次尝试）/, '终端摘要要标注重试');
    ok('⑬ 重试成功：5→0 恰好 2 次尝试 / 日志「重试 1/1（UnknownVizError…）」/ 报告 retries=1 + attempts=[5,0] / 汇总 retries=1 / evaluateComboFn 也拿到');
  }

  // ---------- ⑭ v0.13.1 两次都 5 → 仍红（最多 1 次重试）；--no-retry → 只跑 1 次 ----------
  {
    const combo = comboOf('desktop-dark');
    const v5 = () => ({ exitCode: 5, timedOut: false, probe: null, output: '[ui-shot] ✗ Error: UnknownVizError', durationMs: 100, error: null });
    let calls = 0;
    const run = await V.runComboWithRetry(combo, {}, async () => {
      calls += 1;
      return v5();
    });
    assert.equal(calls, 2, '两次都 5 → 只重试 1 次（共 2 次尝试，不能无限重试）');
    assert.equal(run.exitCode, 5);
    assert.equal(run.retries, 1);
    assert.deepEqual(run.attempts.map((a) => a.exitCode), [5, 5]);
    const runs = healthyRuns();
    runs[combo.id] = run;
    const report = V.buildReport(runs);
    assert.equal(report.ok, false, '重试后仍失败 → 照常 fail');
    const c = report.combos.find((/** @type {any} */ x) => x.id === combo.id);
    assert.equal(c.ok, false);
    assert.equal(c.checks.find((/** @type {any} */ x) => x.id === 'ui-shot-exit').ok, false);
    assert.equal(report.summary.retries, 1);
    assert.ok(report.failures.some((/** @type {any} */ f) => f.combo === combo.id && f.check === 'ui-shot-exit'));

    let calls2 = 0;
    const run2 = await V.runComboWithRetry(combo, { noRetry: true }, async () => {
      calls2 += 1;
      return v5();
    });
    assert.equal(calls2, 1, '--no-retry 下即使 exit 5 也只跑 1 次');
    assert.equal(run2.retries, 0);
    assert.equal(run2.attempts.length, 1);
    ok('⑭ 两次都 5：只重试 1 次后仍红（report.failures 含 ui-shot-exit）；--no-retry 只跑 1 次、retries=0');
  }

  // ---------- ⑮ 断言失败 / exit 4 页面报错：绝不重试 ----------
  {
    const combo = comboOf('desktop-dark');
    const badProbe = healthyProbe(combo);
    screenIn(badProbe, 'home').data.overflow.docScrollWidth = combo.width + 30;
    let calls = 0;
    const run = await V.runComboWithRetry(combo, {}, async () => {
      calls += 1;
      return { exitCode: 0, timedOut: false, probe: badProbe, output: '', durationMs: 1 };
    });
    assert.equal(calls, 1, 'ui-shot exit 0 但断言（横向溢出）红 → 不重试，直接红');
    assert.equal(run.retries, 0);
    assert.equal(run.attempts.length, 1);
    const runs = healthyRuns();
    runs[combo.id] = run;
    const report = V.buildReport(runs);
    assert.equal(report.ok, false);
    assert.ok(report.failures.some((/** @type {any} */ f) => f.combo === combo.id && f.check === 'no-horizontal-overflow'), '不重试但失败原因要保留在 failures');

    let calls2 = 0;
    const run2 = await V.runComboWithRetry(combo, {}, async () => {
      calls2 += 1;
      return { exitCode: 4, timedOut: false, probe: null, output: '页面报错（1 条）：console.error: boom', durationMs: 1 };
    });
    assert.equal(calls2, 1, 'exit 4 页面报错属于断言类 → 不重试');
    assert.equal(run2.retries, 0);
    ok('⑮ 断言失败（exit 0 + 横向溢出红）与 exit 4 页面报错都不重试，直接照常红');
  }

  console.log(`\nui-visual-check 套件通过：${passed} 项`);
} catch (e) {
  console.error('\n✗ ui-visual-check 套件失败：', e && e.stack ? e.stack : e);
  process.exitCode = 1;
}
