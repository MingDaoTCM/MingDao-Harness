#!/usr/bin/env node
// v0.13.0 U5 视觉门禁（报告1 §6.4 / 报告3 §7.6 / M-09 / M-17）。
//
// 为什么不是"像素 hash"：
//   同一页面在 macOS（Retina 2x、系统字体平滑）与 ubuntu-latest（Xvfb、DejaVu/Noto 字体）
//   会渲染出不同的字节；拿 sha256 当基线只会得到"换台机器就红"的假门禁。本门禁只用
//   **跨机器稳定的量**：
//     · 截图尺寸（CSS 视口 × DPR，ui-shot 会重采样到该尺寸）
//     · 每屏关键 DOM 节点存在/可见（id 与 class 计数）
//     · 无横向溢出（documentElement.scrollWidth ≤ innerWidth + 1）
//     · 390×844：#input 宽度 ≥ 240px、可输入（真插入一段文字）、发送按钮文本单行
//     · 1000×800：存在可见的"运行"入口（宽松选择器，见 RUN_* 注释）
//     · 无 console error / did-fail-load / 渲染进程崩溃（ui-shot 的 pageErrors）
//   一旦需要像素级回归，应固定字体/DPR/时间（容器镜像）后另设基线，不能混进本门禁。
//   v0.13.1：单个组合的 ui-shot 若属 UI 启动类失败（exit 5 / exit 1 / 输出含 UnknownVizError）
//   自动重试 1 次（`--no-retry` 可关）；断言失败（exit 0 后检查项红）绝不重试。
//
// 运行：
//   node scripts/ui-visual-check.mjs                       # 4 组合 × 5 屏（约 1 分钟）
//   node scripts/ui-visual-check.mjs --out /tmp/mdh-visual
//   node scripts/ui-visual-check.mjs --only mobile-dark    # 只跑一个组合（本地迭代）
//   xvfb-run -a node scripts/ui-visual-check.mjs           # CI（ubuntu-latest）
//
// 依赖：Electron。CI 用 `cd desktop && npm ci` 装 electron 45.8.2，再 xvfb-run；
//       本机可先 `cd desktop && npm ci`，或让 scripts/ui-shot.mjs 从 Electron 缓存 zip 兜底。
//
// 产物：<out>/<combo>/{home,settings,palette,session,sheet}.png + probe.json + probe-source.js
//       <out>/report.json（每组合/每屏结论 + 稳定测量值 + 失败清单）
//
// 退出码：0 全部通过 · 1 有断言失败（含 ui-shot 失败） · 2 参数错误
//
// 纯函数（MATRIX / parseArgs / evaluateScreen / evaluateCombo / buildReport / formatSummary）
// 从本模块导出，供 test/ui-visual-check.js 注入合成探针数据做单测；真正的 Electron 运行只在
// 作为主脚本执行时发生。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..');
const DEFAULT_UI_SHOT = path.join(ROOT, 'scripts', 'ui-shot.mjs');
const DEFAULT_OUT = path.join(os.tmpdir(), 'mdh-ui-visual');

export const EXIT = { OK: 0, FAIL: 1, USAGE: 2 };
export const SCHEMA = 'mdh-ui-visual-report/1';
export const EXPECTED_SCREENS = ['home', 'settings', 'palette', 'session', 'sheet'];

// 验收矩阵（U5）：1440×900 暗/亮、1000×800 暗、390×844 暗（移动 UA，DPR 2）。
// 390×844 的截图是 780×1688 像素——断言里的"宽 390"指 CSS 视口（innerWidth）。
export const MATRIX = [
  { id: 'desktop-dark', label: '1440×900 暗', width: 1440, height: 900, scale: 1, theme: 'dark', mobile: false },
  { id: 'desktop-light', label: '1440×900 亮', width: 1440, height: 900, scale: 1, theme: 'light', mobile: false },
  { id: 'mid-dark', label: '1000×800 暗', width: 1000, height: 800, scale: 1, theme: 'dark', mobile: false },
  { id: 'mobile-dark', label: '390×844 暗（移动）', width: 390, height: 844, scale: 2, theme: 'dark', mobile: true },
];

export const THRESHOLDS = {
  overflowTolerancePx: 1,
  mobileInputMinWidthPx: 240,
};

// 每屏必须存在/可见的关键节点。选择器用既有 id / class（UI 改动不应悄悄删掉它们）。
// 说明：U2 正在并行改窄屏布局，这里只钉**既有、被 smoke/U1 依赖的锚点**，不钉新布局细节。
export const SCREEN_RULES = {
  home: [
    { sel: '#sessions', mode: 'present', label: '会话列表' },
    { sel: '#input', mode: 'visible', label: '输入框' },
    { sel: '#sendBtn', mode: 'visible', label: '发送按钮' },
    // v0.14.0 §6.2 / §6.3：增强提示词动作条 + 入口（<560 收进「⋯」）+ 帮助入口（<560 收进「⋯」）
    { sel: '#enhanceBar', mode: 'visible', label: '增强提示词动作条' },
    { sel: ['#enhanceBtn', '#composerMoreBtn'], mode: 'any-visible', label: '增强提示词入口（或窄屏「更多」）' },
    { sel: ['#helpBtn', '#hdrMoreBtn'], mode: 'any-visible', label: '帮助入口（或窄屏「更多」）' },
    // <560px 顶栏收敛：设置/命令面板收进 #hdrMoreBtn 的「⋯」菜单（U2）；宽屏仍是直接按钮。
    { sel: ['#cfgBtn', '#hdrMoreBtn'], mode: 'any-visible', label: '设置入口（或窄屏「更多」）' },
    { sel: ['#paletteBtn', '#hdrMoreBtn'], mode: 'any-visible', label: '命令面板入口（或窄屏「更多」）' },
  ],
  settings: [
    { sel: '#cfgModal', mode: 'visible', label: '设置弹窗' },
    { sel: '#cfgSave', mode: 'visible', label: '保存按钮' },
    { sel: '.cfg-nav-btn', mode: 'count>=5', label: '设置分组' },
  ],
  palette: [
    { sel: '#paletteMask', mode: 'visible', label: '命令面板' },
    { sel: '#paletteInput', mode: 'visible', label: '命令面板搜索框' },
    { sel: '#paletteList', mode: 'children>=1', label: '命令列表' },
  ],
  session: [
    { sel: '#chat', mode: 'visible', label: '对话记录' },
    { sel: '#chat .msg-user', mode: 'count>=1', label: '用户消息' },
    { sel: '#chat .msg-ai', mode: 'count>=1', label: '助手消息' },
  ],
  sheet: [
    { sel: '#sessSheet', mode: 'visible', label: '会话设置弹层' },
    { sel: '#modelSel', mode: 'visible', label: '模型选择器' },
    { sel: '#presetSel', mode: 'visible', label: '预设选择器' },
    { sel: '#permSel', mode: 'visible', label: '权限选择器' },
  ],
};

// 运行入口的宽松候选：#runPanel 是宽屏右栏；#runStrip 是本轮状态条（现有"运行"能力）；
// U2 若在 1000 宽度加"运行"抽屉/开关，id 不固定，用可见控件标签含"运行"兜底。
export const RUN_SELECTORS = [
  '#runPanel',
  '#runStrip',
  '#runChip',
  '#runDrawerBtn',
  '#runEntryBtn',
  '#runBtn',
  '#runToggle',
  '#rpCollapse',
  '#rsState',
  '[data-run-entry]',
];

/** 探针要测量的全部选择器：关键节点 + 面板 + 运行入口候选。 */
export const PROBE_SELECTORS = Array.from(
  new Set([
    ...Object.values(SCREEN_RULES).flatMap((rules) =>
      rules.flatMap((r) => (Array.isArray(r.sel) ? r.sel : [r.sel]))
    ),
    '#sessions',
    '#cfgModal',
    '#cfgBtn',
    '#hdrMoreBtn',
    '#helpBtn',
    '#enhanceBar',
    '#enhanceBtn',
    '#appModeChip',
    '#paletteMask',
    '#paletteBtn',
    '#input',
    '#sendBtn',
    '#sessSheet',
    '#modelSel',
    '#presetSel',
    '#permSel',
    '#chat',
    ...RUN_SELECTORS,
  ])
);

/** 用作 ui-shot --probe-file 的页面探针源码。函数必须自包含（会被序列化到页面里执行）。 */
export function probeInPage(selectors, runSelectors) {
  const round = (n) => Math.round(Number(n) * 10) / 10;
  const rectOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: round(r.x),
      y: round(r.y),
      width: round(r.width),
      height: round(r.height),
      right: round(r.right),
      bottom: round(r.bottom),
    };
  };
  const isVisible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  // 文本实际占了几行：Range.getClientRects() 按行框返回，用 top 去重。
  // 中文"发送"在窄按钮里会折成两行——此时行数 = 2（不能只看 white-space，浏览器默认 normal）。
  const lineCountOf = (el) => {
    if (!el) return 0;
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
    const tops = new Set(rects.map((r) => Math.round(r.top)));
    return tops.size;
  };
  const nodes = {};
  for (const sel of selectors || []) {
    let list = [];
    try {
      list = Array.from(document.querySelectorAll(sel));
    } catch {
      list = [];
    }
    const el = list[0] || null;
    nodes[sel] = {
      present: list.length > 0,
      count: list.length,
      visible: isVisible(el),
      rect: rectOf(el),
      children: el ? el.children.length : 0,
      text: el ? String(el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 48) : '',
    };
  }

  const docEl = document.documentElement;
  const bodyEl = document.body;
  const innerWidth = window.innerWidth;
  const innerHeight = window.innerHeight;
  const docScrollWidth = docEl ? docEl.scrollWidth : 0;
  const bodyScrollWidth = bodyEl ? bodyEl.scrollWidth : 0;

  // 溢出诊断：找未裁剪的越界元素（滚动容器里的横向滚动内容不算页面溢出）。
  const clippedByAncestor = (el) => {
    let p = el.parentElement;
    while (p && p !== docEl) {
      const cs = getComputedStyle(p);
      if (cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'hidden' || cs.overflowX === 'clip') return true;
      p = p.parentElement;
    }
    return false;
  };
  const offenders = [];
  if (docScrollWidth > innerWidth + 1 || bodyScrollWidth > innerWidth + 1) {
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right > innerWidth + 1 || r.left < -1) {
        if (clippedByAncestor(el)) continue;
        offenders.push({
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          cls: String(el.className || '').split(/\s+/).slice(0, 2).join('.'),
          left: round(r.left),
          right: round(r.right),
          width: round(r.width),
        });
      }
    }
    offenders.sort(
      (a, b) =>
        Math.max(b.right - innerWidth, -b.left, 0) - Math.max(a.right - innerWidth, -a.left, 0)
    );
  }

  const input = document.querySelector('#input');
  const send = document.querySelector('#sendBtn');
  const inputRect = rectOf(input);
  const sendRect = rectOf(send);
  const sendCs = send ? getComputedStyle(send) : null;
  const composer = {
    input: {
      present: !!input,
      visible: isVisible(input),
      rect: inputRect,
      width: inputRect ? round(inputRect.width) : 0,
      disabled: !!(input && input.disabled),
      readOnly: !!(input && input.readOnly),
      ariaDisabled: !!(input && input.getAttribute('aria-disabled') === 'true'),
    },
    send: {
      present: !!send,
      visible: isVisible(send),
      rect: sendRect,
      text: send ? String(send.textContent || '').replace(/\s+/g, ' ').trim() : '',
      lineCount: lineCountOf(send),
      whiteSpace: sendCs ? sendCs.whiteSpace : '',
      fontSize: sendCs ? sendCs.fontSize : '',
      lineHeight: sendCs ? sendCs.lineHeight : '',
    },
  };

  // 运行入口：先看已知候选，再扫任何"可见且标签含运行"的交互控件（宽松，覆盖 U2 新入口）。
  const runMatched = [];
  for (const sel of runSelectors || []) {
    let list = [];
    try {
      list = Array.from(document.querySelectorAll(sel));
    } catch {
      list = [];
    }
    if (list.some((el) => isVisible(el))) runMatched.push(sel);
  }
  const interactive = Array.from(
    document.querySelectorAll('button,[role="button"],[role="tab"],a,summary')
  );
  // 只认"就是运行入口"的短标签，避免把「搜索或运行命令」（命令面板）误算成运行入口。
  const runLabelRe = /^(打开|查看|展开|显示)?(本轮)?运行(入口|面板|详情|记录|状态|抽屉|日志)?$/;
  for (const el of interactive) {
    if (!isVisible(el)) continue;
    const labels = [el.textContent, el.getAttribute('aria-label'), el.getAttribute('title')]
      .map((s) => String(s || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
    if (labels.some((s) => runLabelRe.test(s))) {
      const name = el.id ? '#' + el.id : el.tagName.toLowerCase();
      runMatched.push(name + '（标签含"运行"）');
    }
  }
  const runAffordance = {
    ok: runMatched.length > 0,
    visibleRunPanel: isVisible(document.querySelector('#runPanel')),
    matched: Array.from(new Set(runMatched)).slice(0, 10),
  };

  // v0.13.1（用户反馈：顶部右侧「运行」「搜索」「设置」挤在一起）：量每个可见顶部控件的盒宽/内容宽
  // —— #paletteBtn 曾固定 30px（.hdr-icon）却带「⌘K 搜索」文字 → scrollWidth 41 > clientWidth 28，溢出贴到邻居。
  const headerControls = ['runEntryBtn', 'paletteBtn', 'cfgBtn', 'themeBtn', 'updateBtn', 'helpBtn']
    .map((id) => document.getElementById(id))
    .filter((el) => el && isVisible(el))
    .map((el) => {
      const r = el.getBoundingClientRect();
      return {
        id: el.id,
        left: round(r.left),
        right: round(r.right),
        width: round(r.width),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        overflow: el.scrollWidth - el.clientWidth,
      };
    });

  return {
    title: document.title,
    viewport: { innerWidth, innerHeight, dpr: window.devicePixelRatio || 1 },
    theme: docEl ? docEl.getAttribute('data-theme') : null,
    bodyClass: bodyEl ? String(bodyEl.className || '') : '',
    overflow: {
      docScrollWidth,
      bodyScrollWidth,
      innerWidth,
      overflowPx: Math.max(0, Math.max(docScrollWidth, bodyScrollWidth) - innerWidth),
      offenders: offenders.slice(0, 8),
    },
    nodes,
    composer,
    runAffordance,
    headerControls,
    activeElementId: document.activeElement && document.activeElement.id ? document.activeElement.id : '',
  };
}

/** 构造 ui-shot --probe-file 的内容：一段在页面里求值的自包含表达式。 */
export function buildProbeSource(selectors = PROBE_SELECTORS) {
  return `(${probeInPage.toString()})(${JSON.stringify(selectors)}, ${JSON.stringify(RUN_SELECTORS)})\n`;
}

// ---------------------------------------------------------------------------
// 报告断言（纯函数；test/ui-visual-check.js 用合成探针数据逐项验证）
// ---------------------------------------------------------------------------

/** @param {string} id @param {boolean} ok @param {string} detail */
function check(id, ok, detail) {
  return { id, ok: !!ok, detail: String(detail == null ? '' : detail) };
}

function ruleOk(rule, nodes) {
  if (rule.mode === 'any-visible') {
    return (rule.sel || []).some((s) => nodes && nodes[s] && nodes[s].present && nodes[s].visible);
  }
  const node = nodes && nodes[rule.sel];
  if (!node) return false;
  if (rule.mode === 'present') return !!node.present;
  if (rule.mode === 'visible') return !!node.present && !!node.visible;
  if (rule.mode === 'count>=1') return Number(node.count || 0) >= 1;
  if (rule.mode === 'count>=5') return Number(node.count || 0) >= 5;
  if (rule.mode === 'children>=1') return Number(node.children || 0) >= 1;
  return false;
}

/** 评估一屏：截图尺寸 / 主题 / 无横向溢出 / 关键 DOM / 窄屏输入区 / 1000 运行入口。 */
export function evaluateScreen(combo, name, probeEntry, shot, thresholds = THRESHOLDS) {
  const checks = [];
  const data = probeEntry && probeEntry.ok ? probeEntry.data : null;
  if (!data) {
    checks.push(
      check(
        'probe',
        false,
        probeEntry ? '探针执行失败：' + (probeEntry.error || '无数据') : '该屏没有探针数据（截图未完成？）'
      )
    );
    return { name, ok: false, checks, measurements: null };
  }

  // ① 截图尺寸 = CSS 视口 × DPR（ui-shot 已按目标像素重采样）。稳定量，不做像素 hash。
  const expW = combo.width * combo.scale;
  const expH = combo.height * combo.scale;
  if (!shot) {
    checks.push(check('screenshot', false, `缺少 ${name}.png`));
  } else if (shot.width !== expW || shot.height !== expH) {
    checks.push(check('screenshot', false, `截图 ${shot.width}×${shot.height} ≠ 期望 ${expW}×${expH}`));
  } else {
    checks.push(check('screenshot', true, `${shot.width}×${expH} · ${Math.round((shot.bytes || 0) / 1024)} KB`));
  }

  // ② 主题确实落在页面上（暗/亮矩阵不是两张一样的图）。
  checks.push(
    check('theme', data.theme === combo.theme, `data-theme=${JSON.stringify(data.theme)}，期望 ${combo.theme}`)
  );

  // ③ 无横向溢出：documentElement.scrollWidth ≤ innerWidth + 1（验收硬指标）。
  const vw = data.viewport && data.viewport.innerWidth != null ? data.viewport.innerWidth : combo.width;
  const overflow = data.overflow || { docScrollWidth: 0, bodyScrollWidth: 0 };
  const tolerance = thresholds.overflowTolerancePx;
  const overflowOk = overflow.docScrollWidth <= vw + tolerance;
  const offenders = Array.isArray(overflow.offenders) && overflow.offenders.length
    ? '；越界元素：' + overflow.offenders.map((o) => `${o.tag}${o.id ? '#' + o.id : ''} right=${o.right}`).join(', ')
    : '';
  checks.push(
    check(
      'no-horizontal-overflow',
      overflowOk,
      overflowOk
        ? `scrollWidth ${overflow.docScrollWidth} ≤ innerWidth ${vw} + ${tolerance}（body ${overflow.bodyScrollWidth}）`
        : `scrollWidth ${overflow.docScrollWidth} > innerWidth ${vw} + ${tolerance}（body ${overflow.bodyScrollWidth}）${offenders}`
    )
  );

  // ③b v0.13.1：顶部右侧控件不挤压 —— 内容不得溢出自身盒（scrollWidth ≤ clientWidth + 1），相邻控件不得重叠。
  const hc = Array.isArray(data.headerControls) ? data.headerControls : [];
  if (hc.length) {
    const overflowed = hc.filter((c) => Number(c.overflow || 0) > 1);
    const overlapped = [];
    for (let i = 1; i < hc.length; i += 1) {
      if (Number(hc[i].left) < Number(hc[i - 1].right) - 0.5) overlapped.push(hc[i - 1].id + '↔' + hc[i].id);
    }
    const hcOk = overflowed.length === 0 && overlapped.length === 0;
    checks.push(
      check(
        'header-controls-spacing',
        hcOk,
        hcOk
          ? `${hc.length} 个顶部控件：无内容溢出、无重叠（${hc.map((c) => c.id + ':' + c.width).join(' ')}）`
          : (overflowed.length
              ? '内容溢出：' + overflowed.map((c) => `${c.id} scrollWidth ${c.scrollWidth} > clientWidth ${c.clientWidth}`).join(', ')
              : '') + (overlapped.length ? '；重叠：' + overlapped.join(', ') : '')
      )
    );
  }

  // ④ 关键屏 DOM 节点。
  const rules = SCREEN_RULES[name] || [];
  const failedRules = rules.filter((r) => !ruleOk(r, data.nodes || {}));
  checks.push(
    check(
      'dom-nodes',
      failedRules.length === 0,
      failedRules.length === 0
        ? `${rules.length} 个关键节点 OK：${rules.map((r) => r.sel).join(' ')}`
        : '缺少/不可见：' +
          failedRules
            .map((r) => `${r.label || r.sel}（${Array.isArray(r.sel) ? r.sel.join(' | ') : r.sel}）`)
            .join('、')
    )
  );

  // ⑤ 390×844：输入框宽度、可输入、发送按钮单行（都在 home 屏量，composer 全程同源）。
  if (combo.mobile && name === 'home') {
    const input = (data.composer && data.composer.input) || { present: false, visible: false, width: 0 };
    const send = (data.composer && data.composer.send) || { present: false, visible: false, lineCount: 0 };
    const widthOk = !!input.present && !!input.visible && input.width >= thresholds.mobileInputMinWidthPx;
    checks.push(
      check(
        'mobile-input-width',
        widthOk,
        `#input 宽 ${input.width}px（要求 ≥ ${thresholds.mobileInputMinWidthPx}px；可见=${!!input.visible}）`
      )
    );
    const editable =
      !!input.present && !!input.visible && !input.disabled && !input.readOnly && !input.ariaDisabled;
    checks.push(
      check(
        'mobile-input-editable',
        editable,
        `#input disabled=${!!input.disabled} readOnly=${!!input.readOnly} aria-disabled=${!!input.ariaDisabled} visible=${!!input.visible}`
      )
    );
    const sendOk = !!send.present && !!send.visible && send.lineCount === 1 && String(send.text || '').length > 0;
    checks.push(
      check(
        'mobile-send-single-line',
        sendOk,
        `发送按钮文本行数=${send.lineCount}（要求 1）；text=${JSON.stringify(send.text || '')}；white-space=${send.whiteSpace || '?'}`
      )
    );
  }

  // ⑥ 1000×800：可见的"运行"入口（宽松；右栏/状态条/带"运行"标签的可见控件都算）。
  if (combo.width === 1000 && name === 'home') {
    const ra = data.runAffordance || { ok: false, matched: [] };
    checks.push(
      check(
        'run-affordance',
        !!ra.ok,
        ra.ok
          ? '可见运行入口：' + (ra.matched || []).join('、')
          : '1000×800 未找到可见的运行入口（#runPanel/#runStrip/#runChip 等 + 含"运行"标签的可见控件均无）'
      )
    );
  }

  return { name, ok: checks.every((c) => c.ok), checks, measurements: data };
}

/** 评估一个视口/主题组合：ui-shot 退出、页面错误、各屏结论、移动端真输入实测。 */
export function evaluateCombo(combo, run, thresholds = THRESHOLDS) {
  const checks = [];
  const probe = run && run.probe ? run.probe : null;
  const exitOk = !!(run && run.exitCode === 0 && !run.timedOut);
  const exitTail = run && run.error ? '：' + String(run.error).slice(0, 300) : '';
  checks.push(
    check(
      'ui-shot-exit',
      exitOk,
      exitOk
        ? 'ui-shot 退出码 0'
        : `ui-shot 退出码 ${run ? run.exitCode : 'null'}${run && run.timedOut ? '（超时被终止）' : ''}${exitTail}`
    )
  );

  const pageErrors = probe && Array.isArray(probe.pageErrors) ? probe.pageErrors : [];
  checks.push(
    check(
      'page-errors',
      exitOk && pageErrors.length === 0,
      exitOk
        ? pageErrors.length
          ? `console error / did-fail-load 共 ${pageErrors.length} 条：${pageErrors.slice(0, 3).join(' | ')}`
          : '0 条 console error / did-fail-load / 渲染进程崩溃'
        : 'ui-shot 未成功，无法确认页面无报错'
    )
  );

  const probeByScreen = new Map(((probe && probe.probes) || []).map((p) => [p.screen, p]));
  const shotByName = new Map(((probe && probe.shots) || []).map((s) => [s.name, s]));
  const screens = EXPECTED_SCREENS.map((name) =>
    exitOk && probe
      ? evaluateScreen(combo, name, probeByScreen.get(name) || null, shotByName.get(name) || null, thresholds)
      : {
          name,
          ok: false,
          checks: [check('ui-shot', false, 'ui-shot 未成功，该屏未评估')],
          measurements: null,
        }
  );

  // ⑦ 390×844 可输入性实测（ui-shot --type-test 在全部截图之后做；不发送、不落会话）。
  if (combo.mobile) {
    const tc = probe && probe.typeCheck;
    const accepted = !!(tc && tc.accepted);
    checks.push(
      check(
        'mobile-input-type',
        accepted,
        tc
          ? accepted
            ? `#input 真输入通过（via ${tc.via}；value 含"视觉门禁"）`
            : `#input 未接受输入（via ${tc.via || '—'}；after=${JSON.stringify((tc.after && tc.after.value) || '')}）`
          : '没有 typeCheck 结果（ui-shot 未带 --type-test 或未成功）'
      )
    );
  }

  const ok = checks.every((c) => c.ok) && screens.every((s) => s.ok);
  return {
    id: combo.id,
    label: combo.label,
    theme: combo.theme,
    width: combo.width,
    height: combo.height,
    scale: combo.scale,
    mobile: combo.mobile,
    ok,
    electron: probe && probe.electron ? probe.electron : null,
    // v0.13.1：单组合的 ui-shot 尝试记录（见 runComboWithRetry）。断言失败不重试，
    // 因此 retries>0 只可能来自 UI 启动类失败（exit 5 / UnknownVizError 等）。
    retries: run && Number.isFinite(run.retries) ? run.retries : 0,
    attempts: run && Array.isArray(run.attempts) ? run.attempts : [],
    checks,
    screens,
  };
}

/**
 * 汇总报告。runs 以组合 id 为键；evaluateComboFn 可注入（测试用）。
 * @param {Record<string, any>} runs
 * @param {{ matrix?: any[], thresholds?: any, evaluateComboFn?: Function, now?: Date, partial?: boolean }} [options]
 */
export function buildReport(runs, options = {}) {
  const {
    matrix = MATRIX,
    thresholds = THRESHOLDS,
    evaluateComboFn = evaluateCombo,
    now = new Date(),
    partial = false,
  } = options;
  const combos = matrix.map((combo) => evaluateComboFn(combo, runs ? runs[combo.id] : null, thresholds));

  const failures = [];
  for (const combo of combos) {
    for (const c of combo.checks) {
      if (!c.ok) failures.push({ combo: combo.id, screen: null, check: c.id, detail: c.detail });
    }
    for (const screen of combo.screens) {
      for (const c of screen.checks) {
        if (!c.ok) failures.push({ combo: combo.id, screen: screen.name, check: c.id, detail: c.detail });
      }
    }
  }
  const screens = combos.flatMap((c) => c.screens);
  const allChecks = [...combos.flatMap((c) => c.checks), ...screens.flatMap((s) => s.checks)];
  const failedChecks = allChecks.filter((c) => !c.ok).length;
  const summary = {
    totalCombos: combos.length,
    passedCombos: combos.filter((c) => c.ok).length,
    failedCombos: combos.filter((c) => !c.ok).length,
    totalScreens: screens.length,
    passedScreens: screens.filter((s) => s.ok).length,
    failedScreens: screens.filter((s) => !s.ok).length,
    totalChecks: allChecks.length,
    failedChecks,
    retries: combos.reduce((n, c) => n + (Number(c.retries) || 0), 0),
    retriedCombos: combos.filter((c) => Number(c.retries) > 0).length,
  };

  return {
    schema: SCHEMA,
    generatedAt: now.toISOString(),
    partial: !!partial,
    thresholds,
    matrix: matrix.map(({ id, label, width, height, scale, theme, mobile }) => ({
      id,
      label,
      width,
      height,
      scale,
      theme,
      mobile,
    })),
    ok: combos.every((c) => c.ok),
    summary,
    failures,
    combos,
  };
}

/** 终端摘要（CI 日志 + 本地阅读）。 */
export function formatSummary(report) {
  const s = report.summary;
  const lines = [];
  lines.push(
    `[ui-visual] 视觉门禁：${report.ok ? '✓ 通过' : '✗ 失败'} · 组合 ${s.passedCombos}/${s.totalCombos} · 屏 ${s.passedScreens}/${s.totalScreens} · 断言 ${s.totalChecks - s.failedChecks}/${s.totalChecks}${report.partial ? ' · 仅子集' : ''}`
  );
  for (const combo of report.combos) {
    const retryNote =
      combo.retries > 0
        ? ` · 重试 ${combo.retries} 次（共 ${(combo.attempts || []).length || combo.retries + 1} 次尝试）`
        : '';
    lines.push(`  ${combo.ok ? '✓' : '✗'} ${combo.id}（${combo.label}）${retryNote}`);
    for (const c of combo.checks) {
      if (!c.ok) lines.push(`      ✗ [组合] ${c.id}：${oneLine(c.detail)}`);
    }
    for (const screen of combo.screens) {
      if (screen.ok) continue;
      for (const c of screen.checks) {
        if (!c.ok) lines.push(`      ✗ ${screen.name} · ${c.id}：${oneLine(c.detail)}`);
      }
    }
  }
  if (report.failures.length) lines.push(`  失败清单 ${report.failures.length} 条（详见 report.json 的 failures）`);
  return lines.join('\n');
}

function oneLine(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, 500);
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export class UsageError extends Error {}

export const USAGE = `MingDao 视觉门禁（v0.13.0 U5；真实 Electron + 真实 WebUI）

用法:
  node scripts/ui-visual-check.mjs [选项]
  xvfb-run -a node scripts/ui-visual-check.mjs          # CI（Linux 无显示器）

选项:
  --out <dir>          产物目录（默认 <tmp>/mdh-ui-visual）
                       每组合一个子目录：<out>/<combo>/{*.png, probe.json, probe-source.js}
  --only <id,id>       只跑指定组合（本地迭代；report.partial=true）
                       可用 id：${MATRIX.map((c) => c.id).join(' / ')}
  --ui-shot <path>     覆盖 ui-shot 脚本路径（默认 scripts/ui-shot.mjs）
  --timeout <ms>       单个组合的超时（默认 180000）
  --no-retry           调试用：不自动重试（默认仅对 UI 启动类失败重试 1 次；断言失败从不重试）
  --verbose            打印 ui-shot 的完整输出（默认只在失败时打印尾部）
  -h, --help           显示本帮助

矩阵（4 组合）:
${MATRIX.map((c) => `  ${c.id.padEnd(14)} ${c.width}×${c.height} @${c.scale}x · theme=${c.theme}${c.mobile ? ' · mobile UA' : ''}`).join('\n')}

断言（每屏/每组合）:
  · ui-shot 退出码 0；pageErrors 为空（无 console error / did-fail-load / 崩溃）
  · 每屏截图存在且尺寸 = 视口 × DPR；主题确实为 dark/light
  · documentElement.scrollWidth ≤ innerWidth + 1（无横向溢出）
  · 关键屏 DOM 节点存在/可见（home/settings/palette/session/sheet）
  · 390×844：#input 宽度 ≥ 240px、可输入（真插入文字）、发送按钮文本单行
  · 1000×800：有可见的"运行"入口（宽松选择器）
  · 单组合 UI 启动类失败（exit 5 / exit 1 / 输出含 UnknownVizError）自动重试 1 次；
    断言失败、exit 2/3/4、超时均不重试（report.json 的 retries/attempts 记录尝试次数）
  · 不做像素 hash 比对（字体/DPR 跨机器会变；理由见文件头与 docs/DEVELOPER.md）

退出码: 0 全部通过 · 1 有断言失败 · 2 参数错误`;

/** 解析 CLI 参数（纯函数；--only 校验矩阵 id）。 */
export function parseArgs(argv, options = {}) {
  const cwd = options.cwd || process.cwd();
  const opts = {
    out: DEFAULT_OUT,
    only: null,
    uiShot: DEFAULT_UI_SHOT,
    timeoutMs: 180000,
    noRetry: false,
    verbose: false,
    help: false,
  };
  const takesValue = new Set(['--out', '--only', '--ui-shot', '--timeout']);
  for (let i = 0; i < argv.length; i += 1) {
    let arg = argv[i];
    let val;
    if (arg.startsWith('--') && arg.includes('=')) {
      const at = arg.indexOf('=');
      val = arg.slice(at + 1);
      arg = arg.slice(0, at);
    }
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '--verbose') {
      opts.verbose = true;
      continue;
    }
    if (arg === '--no-retry') {
      opts.noRetry = true;
      continue;
    }
    if (!takesValue.has(arg)) throw new UsageError('未知参数：' + arg);
    if (val === undefined) {
      i += 1;
      val = argv[i];
    }
    if (val === undefined || val === '') throw new UsageError(arg + ' 需要一个值');
    if (arg === '--out') {
      opts.out = path.resolve(cwd, val);
    } else if (arg === '--ui-shot') {
      opts.uiShot = path.resolve(cwd, val);
    } else if (arg === '--only') {
      const ids = val.split(',').map((s) => s.trim()).filter(Boolean);
      if (!ids.length) throw new UsageError('--only 需要至少一个组合 id');
      const known = new Set(MATRIX.map((c) => c.id));
      for (const id of ids) {
        if (!known.has(id)) throw new UsageError('--only 未知组合：' + id + '（可选：' + Array.from(known).join(',') + '）');
      }
      opts.only = MATRIX.map((c) => c.id).filter((id) => ids.includes(id));
    } else if (arg === '--timeout') {
      const n = Number(val);
      if (!Number.isFinite(n) || n <= 0) throw new UsageError('--timeout 需要正数（毫秒），收到：' + val);
      opts.timeoutMs = Math.round(n);
    }
  }
  if (!opts.only) opts.out = path.resolve(opts.out);
  return opts;
}

function runCombo(combo, opts) {
  const started = Date.now();
  const outDir = path.join(opts.out, combo.id);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const probePath = path.join(outDir, 'probe-source.js');
  fs.writeFileSync(probePath, buildProbeSource());

  const args = [
    opts.uiShot,
    '--out',
    outDir,
    '--theme',
    combo.theme,
    '--width',
    String(combo.width),
    '--height',
    String(combo.height),
    '--scale',
    String(combo.scale),
    '--probe-file',
    probePath,
  ];
  // --mobile 设移动 UA；显式 --width/--height/--scale 已给出 390/844/2，不依赖它的默认值。
  if (combo.mobile) args.push('--mobile', '--type-test');
  // Linux（含 GitHub Actions 的 ubuntu-latest）上 Electron 的 SUID/userns 沙箱常不可用；
  // 临时截图浏览器只加载本机 127.0.0.1 的带一次性 token 的 WebUI，故加 --no-sandbox。
  // 不影响桌面产品（desktop 用同一 Electron 但自己的 main.js），只影响这个截图工具。
  if (process.platform === 'linux') args.push('--no-sandbox');

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(process.execPath, args, {
        cwd: ROOT,
        env: { ...process.env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve({
        exitCode: null,
        timedOut: false,
        error: '无法启动 ui-shot：' + ((e && e.message) || e),
        durationMs: Date.now() - started,
        outDir,
        probe: null,
        output: '',
      });
      return;
    }
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    let timedOut = false;
    let killTimer = null;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch {}
      killTimer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 3000);
    }, opts.timeoutMs);
    const finish = (exitCode, error) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      let probe = null;
      try {
        probe = JSON.parse(fs.readFileSync(path.join(outDir, 'probe.json'), 'utf8'));
      } catch {
        probe = null;
      }
      resolve({
        exitCode,
        timedOut,
        error: error || null,
        durationMs: Date.now() - started,
        outDir,
        probe,
        output,
      });
    };
    child.on('error', (e) => finish(null, 'ui-shot 子进程错误：' + ((e && e.message) || e)));
    child.on('close', (code) => finish(code, null));
  });
}

function tailText(text, n = 4000) {
  const s = String(text || '');
  return s.length > n ? '…' + s.slice(-n) : s;
}

/**
 * v0.13.1：判断一次 ui-shot 失败是否值得自动重试（只重试 UI 启动/渲染环境抖动）。
 * 返回原因字符串（用于日志）；不可重试返回 null。
 *  - 可重试：输出含 UnknownVizError（v0.13.0 visual job attempt1 实测的 Chromium viz 初始化 flake）、
 *            exit 5（截图/渲染初始化失败）、exit 1（服务/通用启动失败）。
 *  - 不重试：exit 2（参数错）、exit 3（Electron 不可用，重试装不好）、exit 4（页面报错 = 断言类）、
 *            超时（避免 2×180s）、子进程启动失败、退出码 0（断言由 evaluateCombo 判，绝不重试）。
 */
export function retryReasonOf(run) {
  if (!run) return null;
  if (run.timedOut) return null;
  if (run.exitCode === 0) return null;
  if (run.exitCode == null) return null;
  const out = String(run.output || '') + '\n' + String(run.error || '');
  if (/UnknownVizError/.test(out)) return 'UnknownVizError（Chromium viz/compositor 初始化 flake）';
  if (run.exitCode === 5) return 'ui-shot exit=5（截图/渲染初始化失败）';
  if (run.exitCode === 1) return 'ui-shot exit=1（服务/通用启动失败）';
  return null;
}

function attemptSummaryOf(run, attempt) {
  const summary = {
    attempt,
    exitCode: run && run.exitCode != null ? run.exitCode : null,
    timedOut: !!(run && run.timedOut),
    durationMs: run && Number.isFinite(run.durationMs) ? run.durationMs : null,
    error: run && run.error ? String(run.error).slice(0, 300) : null,
  };
  if (run && run.exitCode !== 0) {
    const tail = tailText(run.output || '', 600);
    if (tail.trim()) summary.outputTail = tail;
  }
  return summary;
}

/**
 * v0.13.1 flake 重试：单组合最多重试 1 次（opts.noRetry 可关）。
 * runOnce 可注入（测试用）；真实调用是 runCombo。返回最终 run，并带 retries / attempts。
 * 只对 retryReasonOf() 认定的 UI 启动类失败重试；exit 0 的断言失败不会进入重试。
 */
export async function runComboWithRetry(combo, opts = {}, runOnce = runCombo) {
  const attempts = [];
  let run = await runOnce(combo, opts);
  attempts.push(attemptSummaryOf(run, 1));
  let retries = 0;
  const reason = opts.noRetry ? null : retryReasonOf(run);
  if (reason) {
    retries = 1;
    console.log(`[ui-visual]   ↻ 重试 1/1（${reason}）`);
    run = await runOnce(combo, opts);
    attempts.push(attemptSummaryOf(run, 2));
  }
  return { ...run, retries, attempts };
}

async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      console.error('[ui-visual] ✗ ' + e.message + '\n\n' + USAGE);
      return EXIT.USAGE;
    }
    throw e;
  }
  if (opts.help) {
    console.log(USAGE);
    return EXIT.OK;
  }
  if (!fs.existsSync(opts.uiShot)) {
    console.error('[ui-visual] ✗ 找不到 ui-shot：' + opts.uiShot);
    return EXIT.USAGE;
  }
  const matrix = opts.only ? MATRIX.filter((c) => opts.only.includes(c.id)) : MATRIX;
  fs.mkdirSync(opts.out, { recursive: true });
  // 不整目录删除（用户可能 --out 到已有目录）：只清本次要覆盖的报告与子目录。
  try { fs.rmSync(path.join(opts.out, 'report.json'), { force: true }); } catch {}

  console.log(
    `[ui-visual] 视觉门禁 · ${matrix.length} 组合 × ${EXPECTED_SCREENS.length} 屏 · Electron 由 ui-shot 解析（desktop/node_modules 或缓存 zip）`
  );
  const runs = {};
  for (const combo of matrix) {
    console.log(
      `[ui-visual] ▶ ${combo.id}：${combo.width}×${combo.height} @${combo.scale}x · theme=${combo.theme}${combo.mobile ? ' · mobile' : ''}`
    );
    const run = await runComboWithRetry(combo, opts);
    runs[combo.id] = run;
    console.log(
      `[ui-visual]   ui-shot exit=${run.exitCode}${run.timedOut ? '（超时）' : ''} · ${(run.durationMs / 1000).toFixed(1)}s${run.retries ? ' · 已重试 ' + run.retries + ' 次' : ''}`
    );
    if (opts.verbose || run.exitCode !== 0) {
      const text = tailText(run.output, run.exitCode === 0 ? 12000 : 4000);
      if (text.trim()) console.log(text.trimEnd());
    }
  }

  const report = buildReport(runs, { matrix, thresholds: THRESHOLDS, partial: matrix.length !== MATRIX.length });
  const reportPath = path.join(opts.out, 'report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(formatSummary(report));
  console.log('[ui-visual] 报告：' + reportPath + ' · 截图：' + opts.out + '/<combo>/*.png');
  return report.ok ? EXIT.OK : EXIT.FAIL;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF);
if (invokedDirectly) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((e) => {
      console.error('[ui-visual] ✗ 未处理异常：' + (e && e.stack ? e.stack : e));
      process.exitCode = EXIT.FAIL;
    });
}
