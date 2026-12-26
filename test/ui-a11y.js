// v0.13.0 U1 可访问性源码 + 行为断言套件（审计 M-18：模态/焦点 / 表单 label / live 区 / 语义与键盘 / 空态）。
//
// 纯源码 + 纯函数 + 一个最小假 DOM 运行「统一 overlay/focus 管理器」的真实源码切片：
//   U1-1  openOverlay/closeOverlay 的 role/aria-modal/aria-labelledby、焦点保存/归还、Tab 循环、
//         背景 inert、Esc 栈式关闭、确认框默认焦点在「取消」；全部 overlay 都走同一个管理器；
//   U1-2  auditFormLabels(index.html)：50 个 input/select/textarea 0 个无名字；#cfgModal 内 39/39；
//   U1-3  运行条不再 aria-live；#srStatus 是唯一 live 区（不含秒表/停止）；runA11yAnnouncement 只在
//         开始/阶段变化/停止/完成/失败/中止 时产出文本（30 次同态刷新 0 条播报）；
//   U1-4  #chat role=log、skip-link、图标按钮 aria-label、复制代码块是真 <button>、tooltip aria-describedby；
//   U1-5  banner 区在 #chat 之外（#bannerSlot）且 renderBanner 不再往 #chat 插节点；术语「模型与端点」。
//
// 运行：node test/ui-a11y.js（零网络；不启动浏览器）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditFormLabels, runA11yAnnouncement } from '../src/web/viewmodel.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const webDir = path.join(root, 'src', 'web');
const html = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
const appSrc = fs.readFileSync(path.join(webDir, 'app.js'), 'utf8');
const utilSrc = fs.readFileSync(path.join(webDir, 'util.js'), 'utf8');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ui-a11y[${name}]`);
};

/** 取某个 id 所在元素的起始标签（不跨标签：属性里不含 `>`）。 */
function startTagFor(id, src = html) {
  const m = src.match(new RegExp('<[a-zA-Z][a-zA-Z0-9-]*[^>]*\\bid="' + id + '"[^>]*>'));
  return m ? m[0] : '';
}
/** 取起始标签里的属性值；缺省返回 ''。 */
function attrOf(tag, name) {
  const m = tag.match(new RegExp('\\b' + name + '="([^"]*)"'));
  return m ? m[1] : '';
}
/** 取两个锚点之间的源码（锚点缺失时 assert 失败，避免空切片假绿）。 */
function between(src, from, to, label) {
  const a = src.indexOf(from);
  const b = src.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `（前置）应能定位源码切片：${label || from}`);
  return src.slice(a, b);
}

// ===========================================================================
// U1-1 统一 overlay / focus 管理器：静态结构（HTML 上的 dialog 语义 + 调用点）
// ===========================================================================
{
  /** 覆盖清单：id / 可见标题 id / aria-modal（sessSheet 是非模态底 sheet，其余模态）。 */
  const OVERLAYS = [
    ['cfgModal', 'cfgTitle', 'true'],
    ['sessModal', 'sessTitle', 'true'],
    ['diagModal', 'diagTitle', 'true'],
    ['dirModal', 'dirTitle', 'true'],
    ['paletteMask', 'paletteTitle', 'true'],
    ['shortcutMask', 'shortcutTitle', 'true'],
    ['sessSheet', 'ssTitle', 'false'],
    ['pvDrawer', 'pvTitle', 'true'],
  ];
  for (const [id, titleId, modal] of OVERLAYS) {
    const tag = startTagFor(id);
    assert.ok(tag, `（前置）#${id} 必须在 index.html 中`);
    assert.equal(attrOf(tag, 'role'), 'dialog', `#${id} 必须 role="dialog"`);
    assert.equal(attrOf(tag, 'aria-modal'), modal, `#${id} 必须 aria-modal="${modal}"（底 sheet 非模态=false，其余模态=true）`);
    assert.equal(attrOf(tag, 'aria-labelledby'), titleId, `#${id} 必须 aria-labelledby 指向可见标题 #${titleId}`);
    assert.ok(startTagFor(titleId), `#${id} 的 aria-labelledby 目标 #${titleId} 必须真实存在（不能指向空气）`);
  }
  ok('① 8 个 overlay 在 HTML 上都有 role=dialog + aria-modal（sessSheet 非模态=false）+ aria-labelledby→真实标题');

  // 旧的直接 hidden 开关必须已收口到管理器：这些 id 不再有 `.hidden = true/false` 赋值。
  const direct = [...appSrc.matchAll(/\$\('#(cfgModal|sessModal|diagModal|dirModal|paletteMask|shortcutMask|sessSheet|pvDrawer|pvMask)'\)\.hidden\s*=\s*(?:true|false)/g)];
  assert.deepEqual(direct.map((m) => m[1]), [], '旧 overlay 不得再直接 .hidden = true/false；必须走 openOverlay/closeOverlay');
  assert.ok(!/drawer\.hidden\s*=\s*(?:true|false)|mask\.hidden\s*=\s*(?:true|false)/.test(appSrc),
    '预览抽屉/遮罩不得再直接 hidden 开关（由 openOverlay 的 scrim 一起管）');
  ok('② 旧 overlay 的直接 hidden 开关清零（cfgModal/sessModal/diagModal/dirModal/paletteMask/shortcutMask/sessSheet/pvDrawer/pvMask）');

  const CALLS = [
    ['openSettingsPanel', "$('#cfgModal')"],
    ['openSessModal', "$('#sessModal')"],
    ['openDiagnostics', "$('#diagModal')"],
    ['openDirPickerWeb', "$('#dirModal')"],
    ['openPreview', 'openOverlay(drawer'],
    ['openSessionSheet', 'openOverlay(s'],
    ['openPalette', 'openOverlay(mask'],
    ['openShortcutSheet', "$('#shortcutMask')"],
    ['placeCtxMenu', 'openOverlay(menu'],
    ['placePopMenu', 'openOverlay(menu'],
  ];
  for (const [fn, needle] of CALLS) {
    const at = appSrc.indexOf(`function ${fn}(`);
    assert.ok(at >= 0, `（前置）应存在 ${fn}()`);
    const body = appSrc.slice(at, at + 1400);
    assert.ok(body.includes('openOverlay(') && body.includes(needle),
      `${fn}() 必须走统一 openOverlay(${needle})（不得再自己 hidden=false）`);
  }
  // 动态三件套（prompt/confirm/alert）+ 两个菜单的 close 也走管理器。
  const confirmSrc = between(appSrc, 'function uiConfirm(title){', 'function uiAlert(title){', 'uiConfirm');
  assert.ok(confirmSrc.includes('openOverlay(mask') && /role: 'alertdialog'/.test(confirmSrc), 'uiConfirm 必须走 openOverlay + alertdialog');
  assert.ok(/initialFocus: \(\) => m\.querySelector\('\[data-a=c\]'\)/.test(confirmSrc),
    '删除/危险确认的默认焦点必须在「取消」（data-a=c）');
  assert.ok(confirmSrc.indexOf('data-a="c"') < confirmSrc.indexOf('data-a="y"'), '确认框 DOM 顺序必须取消在前、确定在后');
  assert.ok(between(appSrc, 'function uiPrompt(title, def, opts){', 'function uiConfirm(title){', 'uiPrompt').includes('openOverlay(mask'));
  assert.ok(between(appSrc, 'function uiAlert(title){', '// —— 目录选择器', 'uiAlert').includes('openOverlay(mask'));
  ok('③ 全部 overlay 调用点（设置/会话管理/诊断/目录/预览/会话设置/命令面板/快捷键表/右键菜单/交付物菜单/prompt/confirm/alert）统一走 openOverlay');

  // 管理器本体：保存 activeElement、inert、Tab 循环、Esc 栈顶、关闭还焦点。
  const mgr = between(appSrc, '// v0.13.0 U1-1：统一 overlay / focus 管理器', '// —— 弹窗三件套', 'overlay manager');
  assert.ok(/entry\.opener = \(active && active !== document\.body\) \? active : null;/.test(mgr), 'openOverlay 必须保存 document.activeElement 作为 opener');
  assert.ok(/el\.setAttribute\('inert', ''\)/.test(mgr) && /el\.setAttribute\('aria-hidden', 'true'\)/.test(mgr), '背景 inert 必须同时设 inert + aria-hidden');
  assert.ok(/e\.key === 'Tab' && top\.trap/.test(mgr) && /e\.shiftKey/.test(mgr) && /last\.focus\(\)/.test(mgr) && /first\.focus\(\)/.test(mgr),
    '模态浮层必须做 Tab / Shift+Tab 焦点循环（首尾回绕）');
  assert.ok(/function closeTopOverlay\(\)/.test(mgr) && /overlayStack\[overlayStack\.length - 1\]/.test(mgr) && /closeTopOverlay\(\)/.test(mgr),
    'Esc 必须关闭 overlay 栈的栈顶（不是固定某个弹窗）');
  const closePart = between(mgr, 'function closeOverlay(el) {', '/** Esc：关闭栈顶', 'closeOverlay');
  assert.ok(/op\.focus\(\{ preventScroll: true \}\)/.test(closePart), 'closeOverlay 必须把焦点还给打开前的元素');
  ok('④ 管理器本体：保存 activeElement / 背景 inert / Tab 回绕 / Esc 栈顶 / 关闭还原焦点');
}

// ===========================================================================
// U1-1 行为级：在最小假 DOM 上运行真实管理器源码切片
// ===========================================================================
{
  const mgr = between(appSrc, '// v0.13.0 U1-1：统一 overlay / focus 管理器', '// —— 弹窗三件套', 'overlay manager');
  const doc = (() => {
    /** @type {Array<{type: string, fn: Function, capture: boolean}>} */
    const listenerList = [];
    /** @type {any[]} */
    const all = [];
    const doc = /** @type {any} */ ({
      activeElement: null,
      body: null,
      addEventListener(type, fn, capture) { listenerList.push({ type, fn, capture: Boolean(capture) }); },
      getElementById(id) { return all.find((e) => e.id === id) || null; },
      dispatch(type, ev) { for (const l of listenerList) if (l.type === type) l.fn(ev); },
    });
    /** @param {string} tag @param {{id?: string}} [attrs] */
    const makeEl = (tag, attrs = {}) => {
      let hiddenValue = false;
      const node = /** @type {any} */ ({
        tagName: tag.toUpperCase(),
        id: attrs.id || '',
        disabled: false,
        children: [],
        parentNode: null,
        _attrs: new Map(),
        tabIndex: ['button', 'a', 'input', 'select', 'textarea'].includes(tag) ? 0 : undefined,
        setAttribute(k, v) {
          this._attrs.set(k, String(v));
          if (k === 'id') this.id = String(v);
          if (k === 'tabindex') this.tabIndex = Number(v);
        },
        getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; },
        hasAttribute(k) { return this._attrs.has(k); },
        removeAttribute(k) { this._attrs.delete(k); },
        appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
        focus() { doc.activeElement = this; },
        contains(n) { if (n === this) return true; return this.children.some((c) => c.contains(n)); },
        closest(sel) {
          let n = this;
          while (n) {
            if (sel.includes('[hidden]') && n.hasAttribute('hidden')) return n;
            if (sel.includes('[inert]') && n.hasAttribute('inert')) return n;
            n = n.parentNode;
          }
          return null;
        },
        querySelectorAll() {
          const out = [];
          const walk = (n) => {
            for (const c of n.children) {
              if (['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes(c.tagName) || c.hasAttribute('tabindex') || c.hasAttribute('contenteditable')) out.push(c);
              walk(c);
            }
          };
          walk(this);
          return out;
        },
        isConnected: true,
      });
      Object.defineProperty(node, 'hidden', {
        get() { return hiddenValue; },
        set(v) { hiddenValue = Boolean(v); if (hiddenValue) node._attrs.set('hidden', ''); else node._attrs.delete('hidden'); },
      });
      all.push(node);
      return node;
    };
    doc.body = makeEl('body');
    doc._makeEl = makeEl;
    doc._attach = (child, parent) => parent.appendChild(child);
    return doc;
  })();
  const makeEl = doc._makeEl;
  const attach = doc._attach;

  const header = makeEl('header');
  const trigger = makeEl('button', { id: 'trigger' });
  attach(trigger, header);
  attach(header, doc.body);
  const main = makeEl('main');
  attach(main, doc.body);
  const live = makeEl('div', { id: 'srStatus' });
  attach(live, doc.body);

  // 浮层：标题 + 两个按钮。
  const overlayA = makeEl('div', { id: 'overlayA', role: 'dialog' });
  const titleA = makeEl('h2', { id: 'ovTitleA' });
  const a1 = makeEl('button');
  const a2 = makeEl('button');
  attach(titleA, overlayA); attach(a1, overlayA); attach(a2, overlayA);
  attach(overlayA, doc.body);

  // 第二个浮层（用于嵌套栈测试）。
  const overlayB = makeEl('div', { id: 'overlayB' });
  const titleB = makeEl('h2', { id: 'ovTitleB' });
  const b1 = makeEl('button');
  attach(titleB, overlayB); attach(b1, overlayB);
  attach(overlayB, doc.body);

  // 非模态底 sheet（不 inert / 不锁 Tab）。
  const sheet = makeEl('div', { id: 'sheet' });
  const s1 = makeEl('button');
  attach(s1, sheet); attach(sheet, doc.body);

  const api = /** @type {any} */ (new Function('document', mgr + '\nreturn { openOverlay, closeOverlay, closeTopOverlay, overlayStack };')(doc));
  let closedA = 0;
  let closedB = 0;
  let closedSheet = 0;

  // —— 打开：属性 + 初始焦点 + 背景 inert ——
  doc.activeElement = trigger;
  api.openOverlay(overlayA, { labelledBy: 'ovTitleA', onClose: () => { closedA += 1; api.closeOverlay(overlayA); } });
  assert.equal(overlayA.hidden, false, 'openOverlay 必须显示浮层');
  assert.equal(overlayA.getAttribute('role'), 'dialog', 'openOverlay 必须补 role=dialog');
  assert.equal(overlayA.getAttribute('aria-modal'), 'true', '模态浮层必须 aria-modal=true');
  assert.equal(overlayA.getAttribute('aria-labelledby'), 'ovTitleA', 'openOverlay 必须设置 aria-labelledby');
  assert.equal(doc.activeElement, a1, '打开后焦点必须落到浮层内第一个可聚焦元素');
  assert.ok(header.hasAttribute('inert') && header.getAttribute('aria-hidden') === 'true', '模态打开时背景（header）必须 inert + aria-hidden');
  assert.ok(main.hasAttribute('inert'), '模态打开时背景（main）必须 inert');
  assert.ok(!overlayA.hasAttribute('inert'), '浮层自身不得 inert');
  assert.ok(!live.hasAttribute('inert') && live.getAttribute('aria-hidden') === null, '读屏 live 区（#srStatus）不得被 inert/aria-hidden 静音');
  ok('⑤ 行为：打开写入 role/aria-modal/aria-labelledby，焦点进浮层，背景 inert + aria-hidden，live 区不被静音');

  // —— Tab 循环：末→首、首→末、外部→首 ——
  let prevented = 0;
  const tabEv = (shiftKey) => ({ key: 'Tab', shiftKey: Boolean(shiftKey), isComposing: false, preventDefault() { prevented += 1; }, stopImmediatePropagation() {} });
  doc.activeElement = a2;
  doc.dispatch('keydown', tabEv(false));
  assert.equal(doc.activeElement, a1, 'Tab 在最后一个可聚焦元素上必须回绕到第一个');
  doc.activeElement = a1;
  doc.dispatch('keydown', tabEv(true));
  assert.equal(doc.activeElement, a2, 'Shift+Tab 在第一个元素上必须回绕到最后一个');
  doc.activeElement = trigger;
  doc.dispatch('keydown', tabEv(false));
  assert.equal(doc.activeElement, a1, '焦点在浮层外时 Tab 必须拉回浮层第一个元素');
  assert.ok(prevented >= 3, '焦点回绕必须 preventDefault（不得逃出 dialog）');
  // 程序化把焦点移到外部 → focusin 拉回。
  doc.activeElement = trigger;
  doc.dispatch('focusin', { target: trigger });
  assert.ok(overlayA.contains(doc.activeElement), 'focusin 到浮层外必须把焦点拉回浮层');
  ok('⑥ 行为：Tab / Shift+Tab 首尾回绕，外部焦点被拉回浮层');

  // —— 嵌套：第二个浮层叠上来；Esc 只关栈顶；焦点逐层归还 ——
  doc.activeElement = a1;
  api.openOverlay(overlayB, { labelledBy: 'ovTitleB', onClose: () => { closedB += 1; api.closeOverlay(overlayB); } });
  assert.equal(api.overlayStack.length, 2, '第二个浮层必须入栈（嵌套 2 层）');
  assert.equal(doc.activeElement, b1, '第二层打开后焦点进第二层');
  assert.ok(overlayA.hasAttribute('inert'), '下层浮层在栈顶打开后也必须 inert');
  doc.dispatch('keydown', { key: 'Escape', isComposing: false, preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(closedB, 1, 'Esc 必须关闭栈顶（第二层）');
  assert.equal(overlayB.hidden, true, '栈顶必须隐藏');
  assert.equal(overlayA.hidden, false, '下层浮层不得被一起关掉');
  assert.equal(api.overlayStack.length, 1, 'Esc 只出栈一层');
  assert.equal(doc.activeElement, a1, '关闭第二层后焦点回到第二层的 opener（第一层内）');
  assert.ok(!overlayA.hasAttribute('inert'), '下层浮层必须恢复可交互（inert 移除）');
  doc.dispatch('keydown', { key: 'Escape', isComposing: false, preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(closedA, 1, '第二次 Esc 关闭第一层');
  assert.equal(overlayA.hidden, true, '第一层隐藏');
  assert.equal(doc.activeElement, trigger, '全部关闭后焦点回到最初的触发元素');
  assert.ok(!header.hasAttribute('inert') && !main.hasAttribute('inert'), '关闭后背景 inert 必须全部还原');
  assert.equal(header.getAttribute('aria-hidden'), null, '关闭后背景 aria-hidden 必须还原为 null');
  ok('⑦ 行为：嵌套浮层 Esc 逐层关闭（只关栈顶）、焦点逐层归还、背景 inert 复原');

  // —— 非模态（sessSheet）：不 inert 背景、不锁 Tab ——
  doc.activeElement = trigger;
  api.openOverlay(sheet, { modal: false, labelledBy: 'x', onClose: () => { closedSheet += 1; api.closeOverlay(sheet); } });
  assert.equal(sheet.getAttribute('aria-modal'), 'false', '非模态浮层必须 aria-modal=false');
  assert.ok(!header.hasAttribute('inert'), '非模态浮层不得 inert 背景');
  doc.activeElement = s1;
  let sheetPrevented = 0;
  doc.dispatch('keydown', { key: 'Tab', shiftKey: false, isComposing: false, preventDefault() { sheetPrevented += 1; }, stopImmediatePropagation() {} });
  assert.equal(sheetPrevented, 0, '非模态浮层不得锁 Tab');
  doc.dispatch('keydown', { key: 'Escape', isComposing: false, preventDefault() {}, stopImmediatePropagation() {} });
  assert.equal(closedSheet, 1, '非模态浮层同样在 Esc 栈顶关闭');
  assert.equal(doc.activeElement, trigger, '关闭非模态浮层同样还原焦点');
  ok('⑧ 行为：非模态底 sheet 不 inert 背景/不锁 Tab，但同样 Esc 栈顶关闭并还原焦点');
}

// ===========================================================================
// U1-2 表单 label：auditFormLabels() 源码层审计
// ===========================================================================
{
  // 审计函数本身必须能抓到「无名字」，不是恒返回 0 的假绿。
  const bad = auditFormLabels('<input id="a"><select id="b"></select><textarea id="c" placeholder="只有占位符"></textarea>');
  assert.equal(bad.total, 3, '审计应统计 3 个控件');
  assert.equal(bad.unnamed.length, 3, '无 label / 无 aria-label 的控件必须被审计抓到（占位符不算名字）');
  const good = auditFormLabels(
    '<label for="a">名称 A</label><input id="a">' +
    '<label>包裹名称 <input id="b"></label>' +
    '<input id="c" aria-label="C 的名称">' +
    '<span id="d-name">D 的名称</span><input id="d" aria-labelledby="d-name">' +
    '<input id="e" aria-labelledby="missing-id">'
  );
  assert.equal(good.named.length, 4, 'for/wrapped/aria-label/aria-labelledby 四种来源都必须被识别');
  assert.deepEqual(good.named.map((n) => n.via).sort(), ['aria-label', 'aria-labelledby', 'label-for', 'label-wrapped'], '名称来源分类必须准确');
  assert.equal(good.unnamed.length, 1, 'aria-labelledby 指向不存在的 id 必须算无名字');
  ok('⑨ auditFormLabels 自身：能抓无名字（占位符不算）、能识别 for/包裹/aria-label/aria-labelledby，悬空 labelledby 不算名字');

  const all = auditFormLabels(html);
  assert.ok(all.total >= 50, `index.html 至少有 50 个 input/select/textarea（实际 ${all.total}）`);
  assert.deepEqual(all.unnamed, [], `index.html 不得有可访问名称为空的控件：${JSON.stringify(all.unnamed)}`);

  const cfgStart = html.indexOf('<div id="cfgModal"');
  const cfgEnd = html.indexOf('<button id="scrollBottomBtn"');
  assert.ok(cfgStart > 0 && cfgEnd > cfgStart, '（前置）应能切出 #cfgModal 区域');
  const cfg = auditFormLabels(html.slice(cfgStart, cfgEnd));
  assert.ok(cfg.total >= 39, `#cfgModal 内至少 39 个控件（实际 ${cfg.total}）`);
  assert.deepEqual(cfg.unnamed, [], `#cfgModal 内每个控件都必须有可访问名称：${JSON.stringify(cfg.unnamed)}`);
  ok(`⑩ index.html 全站 ${all.total} 个控件 0 个无名字；#cfgModal 内 ${cfg.named.length}/${cfg.total} 有名字（0 个只靠 placeholder）`);

  // 提示/错误用 aria-describedby 关联（量力：沙箱提示、主题提示）。
  const sbx = startTagFor('sbxSel');
  assert.equal(attrOf(sbx, 'aria-describedby'), 'sbxHint', '沙箱下拉必须 aria-describedby 指向可见提示 #sbxHint');
  assert.ok(startTagFor('sbxHint').length > 0, '#sbxHint 提示节点必须存在');
  assert.equal(attrOf(startTagFor('themeSel'), 'aria-describedby'), 'themeHint', '主题下拉必须 aria-describedby 指向提示 #themeHint');
  ok('⑪ aria-describedby：沙箱/主题下拉关联到可见提示节点（错误/说明不只靠视觉）');
}

// ===========================================================================
// U1-3 运行条 live 区拆分
// ===========================================================================
{
  const stripTag = startTagFor('runStrip');
  assert.ok(stripTag, '（前置）#runStrip 必须存在');
  assert.ok(!/aria-live=/.test(stripTag), '#runStrip 不得再有 aria-live（秒表每秒走，读屏会逐秒播报）');
  assert.ok(!/role="status"/.test(stripTag), '#runStrip 不得再有 role="status"（role=status 隐式 aria-live=polite，同样逐秒播报）');
  assert.ok(/aria-label="运行状态"/.test(stripTag), '#runStrip 可留 aria-label 供按需查询');
  const srTag = startTagFor('srStatus');
  assert.ok(srTag, '（前置）必须有 #srStatus 读屏 announcer');
  assert.equal(attrOf(srTag, 'role'), 'status', '#srStatus 必须 role=status');
  assert.equal(attrOf(srTag, 'aria-live'), 'polite', '#srStatus 必须 aria-live=polite');
  assert.equal(attrOf(srTag, 'aria-atomic'), 'true', '#srStatus 必须 aria-atomic=true');
  assert.ok(/class="sr-only"/.test(srTag), '#srStatus 必须是 visually-hidden（class="sr-only"）');
  assert.ok(/\.sr-only\{[^}]*clip:rect\(0,0,0,0\)/.test(html), '.sr-only 必须有视觉隐藏样式（clip）');
  // #srStatus 在 runStrip 之后、在 #chat 之外；live 区里不得有秒表/费用/上下文/停止按钮。
  assert.ok(html.indexOf('id="srStatus"') > html.indexOf('id="runStrip"'), '#srStatus 必须在运行条之后');
  // 放 body 末尾（toast 同级）：overlay 打开时 main 被 inert，live 区不能被一起静音。
  const iSr = html.indexOf('<div id="srStatus"');
  assert.ok(iSr > html.indexOf('</main>'), '#srStatus 必须放在 <main> 之外（body 级）——模态时 main 被 inert，live 区不能被静音');
  assert.ok(/<div id="srStatus"[^>]*>\s*<\/div>/.test(html), '#srStatus 必须为空容器（只由 announceRunStatus 写文本，内不得含秒表/费用/上下文/停止按钮）');
  const srBlock = html.slice(iSr, html.indexOf('</div>', iSr) + 6);
  assert.ok(!/rsElapsed|rsCost|rsCtxPct|rsStop|已用/.test(srBlock), '#srStatus 内不得含秒表/费用/上下文/停止按钮');
  const stripBlock = html.slice(html.indexOf('id="runStrip"'), html.indexOf('id="srStatus"'));
  assert.ok(/id="rsElapsed"/.test(stripBlock) && /id="rsStop"/.test(stripBlock), '视觉运行条仍保留秒表与停止按钮（只是不再 live）');
  ok('⑫ HTML：runStrip 去 aria-live/role=status；#srStatus 是独立 visually-hidden live 区；秒表/停止不在 live 区');

  assert.ok(/runA11yAnnouncement/.test(appSrc), 'app.js 必须消费 viewmodel.runA11yAnnouncement');
  assert.ok(/function announceRunStatus\(/.test(appSrc), 'app.js 必须有 announceRunStatus（renderWorkStatus 的读屏出口）');
  assert.ok(/announceRunStatus\(view\);/.test(appSrc), 'renderWorkStatus 必须调用 announceRunStatus(view)');
  assert.ok(/if\(next\.text\) node\.textContent=next\.text;/.test(appSrc), '只有 next.text 非空（阶段变化）才写 #srStatus；每次刷新不重写');
  assert.ok(/const next=runA11yAnnouncement\(runA11yPrev, \{/.test(appSrc), '上一次快照必须跨刷新保存（runA11yPrev）——否则无法去重');

  // 纯函数：同态刷新（每秒）不出文本；阶段变化/开始/停止/完成/失败/中止各出一次。
  const snap0 = { generating: false, aborted: false, phase: '空闲', stopping: false, outcome: '' };
  let prev = runA11yAnnouncement(null, snap0);
  assert.equal(prev.text, '', '空闲初始态不播报');
  for (let i = 0; i < 30; i += 1) {
    prev = runA11yAnnouncement(prev, snap0);
    assert.equal(prev.text, '', '同态刷新 30 次都不得产出文本（秒表每秒走也不播报）');
  }
  prev = runA11yAnnouncement(prev, { generating: true, aborted: false, phase: '等首帧', stopping: false, outcome: '' });
  assert.ok(prev.text.includes('开始'), `开始生成必须播一次（实际：${prev.text}）`);
  assert.ok(!/已用|秒|¥|费用|上下文 \d/.test(prev.text), '播报不得带秒表/费用/上下文');
  prev = runA11yAnnouncement(prev, { generating: true, aborted: false, phase: '等首帧', stopping: false, outcome: '' });
  assert.equal(prev.text, '', '同阶段刷新不得重复播报');
  prev = runA11yAnnouncement(prev, { generating: true, aborted: false, phase: '解码中', stopping: false, outcome: '' });
  assert.equal(prev.text, '阶段：解码中', '阶段变化必须播「阶段：<名>」');
  let tickNoise = 0;
  for (let i = 0; i < 30; i += 1) {
    prev = runA11yAnnouncement(prev, { generating: true, aborted: false, phase: '解码中', stopping: false, outcome: '' });
    if (prev.text) tickNoise += 1;
  }
  assert.equal(tickNoise, 0, '解码中每秒刷新 30 次 → 0 条播报（读屏不逐秒念）');
  let afterDone = runA11yAnnouncement(prev, { generating: false, aborted: false, phase: '空闲', stopping: false, outcome: 'done' });
  assert.equal(afterDone.text, '本轮完成', '正常收尾必须播「本轮完成」');
  afterDone = runA11yAnnouncement(afterDone, { generating: false, aborted: false, phase: '空闲', stopping: false, outcome: 'done' });
  assert.equal(afterDone.text, '', '完成后的同态刷新不得重复播报');
  // 失败（非中止的流异常）→ 本轮失败；中止 → 本轮已中止（不重复）。
  let pFail = runA11yAnnouncement(null, { generating: true, aborted: false, phase: '解码中', stopping: false, outcome: '' });
  pFail = runA11yAnnouncement(pFail, { generating: false, aborted: false, phase: '空闲', stopping: false, outcome: 'error' });
  assert.equal(pFail.text, '本轮失败', '流异常必须播「本轮失败」而不是「本轮完成」');
  let pAbort = runA11yAnnouncement(null, { generating: true, aborted: false, phase: '等首帧', stopping: false, outcome: '' });
  pAbort = runA11yAnnouncement(pAbort, { generating: true, aborted: true, phase: '已中止', stopping: true, outcome: '' });
  assert.equal(pAbort.text, '本轮已中止', '用户停止必须播「本轮已中止」');
  pAbort = runA11yAnnouncement(pAbort, { generating: false, aborted: true, phase: '已中止', stopping: false, outcome: 'aborted' });
  assert.equal(pAbort.text, '', '已播过中止后收尾不得重复播报');
  ok('⑬ 行为：runA11yAnnouncement 同态 30 次 0 播报；开始/阶段变化/完成/失败/中止各一次，且文本不含秒表/费用/上下文');
}

// ===========================================================================
// U1-4 语义与键盘
// ===========================================================================
{
  const chatTag = startTagFor('chat');
  assert.equal(attrOf(chatTag, 'role'), 'log', '#chat 必须 role="log"（对话记录）');
  assert.equal(attrOf(chatTag, 'tabindex'), '-1', '#chat 必须 tabindex=-1（skip-link 可落焦点）');
  assert.ok(!/aria-live=/.test(chatTag), '#chat 不得再显式加 aria-live（避免与 #srStatus 冲突；role=log 自带语义）');
  ok('⑭ #chat：role="log" + tabindex=-1，不额外 aria-live（不与 #srStatus 的 live 区叠加）');

  // skip-link：body 最前、CSS 焦点可见、目标 id 存在、可聚焦。
  const firstInBody = html.slice(html.indexOf('<body'), html.indexOf('<body') + 700);
  assert.ok(firstInBody.includes('<a class="skip-link" href="#chat">跳到对话内容</a>'), 'skip-link #1 必须跳到 #chat（对话内容）');
  assert.ok(firstInBody.includes('<a class="skip-link" href="#input">跳到输入框</a>'), 'skip-link #2 必须跳到 #input（输入框）');
  assert.ok(startTagFor('chat') && startTagFor('input'), 'skip-link 目标 #chat / #input 必须真实存在');
  assert.ok(/\.skip-link\{[^}]*position:fixed/.test(html) && /\.skip-link:focus\{[^}]*top:var\(--sp-2\)/.test(html),
    '.skip-link 必须平时移出视口、:focus 时可见');
  ok('⑮ skip-link ×2（跳到对话内容/输入框）在 body 最前，CSS :focus 可见，目标存在');

  // 图标按钮：全站 <button> 要么有 ≥2 个字母数字文案，要么有 aria-label/aria-labelledby。
  /** @type {string[]} */
  const namelessButtons = [];
  for (const m of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
    const attrs = m[1];
    const text = m[2].replace(/<[^>]*>/g, ' ').replace(/[^\p{L}\p{N}]+/gu, '').trim();
    if (text.length >= 2) continue;
    if (/\baria-label="[^"]+"/.test(attrs) || /\baria-labelledby=/.test(attrs)) continue;
    namelessButtons.push(attrs.slice(0, 90));
  }
  assert.deepEqual(namelessButtons, [], `图标按钮必须有 aria-label：${namelessButtons.join(' | ')}`);
  for (const id of ['sideNavRailBtn', 'attachBtn', 'tpClose', 'dashClose', 'scrollBottomBtn', 'rpCostBadge']) {
    assert.ok(/\baria-label="[^"]+"/.test(startTagFor(id)), `图标按钮 #${id} 必须有 aria-label`);
  }
  assert.ok(/more\.setAttribute\('aria-label', '更多操作'\)/.test(appSrc) && /moreBtn\.setAttribute\('aria-label', '更多操作'\)/.test(appSrc),
    '交付物「⋯」图标按钮（动态生成）必须补 aria-label');
  ok('⑯ 图标按钮 aria-label：index.html 无「无文案且无 aria-label」的 button；动态 ⋯ 按钮也补名');

  // 复制代码块：真 <button type="button">（util.js），事件委托仍按 .cb-copy 命中，CSS 重置按钮外观。
  assert.ok(/<button type="button" class="cb-copy" aria-label="复制代码">复制<\/button>/.test(utilSrc),
    '代码块复制必须是真 <button type="button"> 且带 aria-label（util.js）');
  assert.ok(!/<span class="cb-copy"/.test(utilSrc), 'util.js 不得再输出 span.cb-copy');
  assert.ok(/const b = e\.target\.closest\('\.cb-copy'\)/.test(appSrc), 'app.js 事件委托仍按 .cb-copy 命中（改 button 后可用）');
  assert.ok(/\.msg-ai \.content \.cb-copy\{[^}]*background:transparent[^}]*border:0/.test(html),
    '.cb-copy 必须有按钮外观重置（background:transparent;border:0），沿用原视觉');
  ok('⑰ 复制代码块：util.js 输出真 <button type="button" aria-label="复制代码">，事件委托与视觉重置同步');

  // tooltip：attachTip 同步 visually-hidden 描述 + aria-describedby。
  const tip = between(appSrc, 'function attachTip(el, text) {', '// 输入区下拉 / 附件按钮', 'attachTip');
  assert.ok(/aria-describedby/.test(tip) && /sr-only/.test(tip) && /el\.setAttribute\('aria-describedby'/.test(tip),
    'attachTip 必须把 tooltip 文案同步进 visually-hidden 节点并用 aria-describedby 关联');
  assert.ok(/el\.addEventListener\('focus', syncDesc\)/.test(tip), 'focus 时必须同步最新描述文本（如模型当前项）');
  ok('⑱ tooltip 可访问性：attachTip 建 sr-only 描述节点 + aria-describedby，focus 时同步');

  // aria-pressed：应用模式已有；权限分段按钮补 aria-pressed 双态。
  const appBtn = startTagFor('appSearchBtn');
  assert.equal(attrOf(appBtn, 'aria-pressed'), 'false', '#appSearchBtn 初始 aria-pressed=false（原有能力不回归）');
  for (const mode of ['ask', 'auto', 'readonly']) {
    assert.ok(new RegExp(`data-perm="${mode}" aria-pressed="(?:true|false)"`).test(html), `#ssPermSeg 的 ${mode} 按钮必须有 aria-pressed`);
  }
  assert.ok(/b\.setAttribute\('aria-pressed', b\.dataset\.perm === mode \? 'true' : 'false'\)/.test(appSrc),
    'renderSessionSettings 必须同步权限分段按钮的 aria-pressed');
  ok('⑲ aria-pressed：应用模式保留；权限分段按钮（询问/自动/只读）双态同步');
}

// ===========================================================================
// U1-5 空态修复：banner 区在 #chat 之外
// ===========================================================================
{
  const slotTag = startTagFor('bannerSlot');
  assert.ok(slotTag, '必须有 #bannerSlot（横幅区）');
  const iSlot = html.indexOf('id="bannerSlot"');
  const iChat = html.indexOf('<div id="chat"');
  assert.ok(iSlot > 0 && iChat > iSlot, '#bannerSlot 必须在 #chat 之前（对话列顶部、runStrip 之后）');
  // #bannerSlot 不能嵌在 #chat 内：chat 的内容直到 traceDock 前。
  const chatBlock = html.slice(iChat, html.indexOf('id="traceDock"', iChat));
  assert.ok(!/bannerSlot/.test(chatBlock), '#bannerSlot 必须在 #chat 之外（不占 chatEl.children）');
  assert.ok(/#bannerSlot:empty\{display:none\}/.test(html), '#bannerSlot:empty 必须不占位（无横幅时视觉不变）');

  // 行为：用最小桩执行 renderBanner 真实源码 —— 有槽位时只往槽位 append，不碰 chat。
  const rbSrc = between(appSrc, 'function renderBanner(ev){', '// 工具卡/横幅/代码块统一插到', 'renderBanner/clearBanners');
  assert.ok(rbSrc.includes("const slot=$('#bannerSlot');") && /if\(slot\)\{ slot\.appendChild\(d\); \} else \{ insertBeforeActiveMsg\(d\); \}/.test(rbSrc),
    'renderBanner 必须优先把横幅 append 到 #bannerSlot（无槽位才回退 insertBeforeActiveMsg）');
  assert.ok(/function clearBanners\(\)\{ const slot=\$\('#bannerSlot'\); if\(slot\) slot\.innerHTML=''; \}/.test(appSrc),
    'clearBanners() 必须清空 #bannerSlot（与 chatEl.innerHTML=\'\' 会话边界同步）');
  const clearCalls = (appSrc.match(/clearBanners\(\);/g) || []).length;
  assert.ok(clearCalls >= 4, `切会话/新对话/删除当前会话/清空会话都必须 clearBanners（实际调用 ${clearCalls} 次）`);

  const slot = { children: [], innerHTML: '', appendChild(n) { this.children.push(n); return n; } };
  let chatTouches = 0;
  const docStub = { createElement: () => ({ className: '', textContent: '' }) };
  const mkApi = (slotEl) => /** @type {any} */ (new Function('$', 'isFoldableError', 'renderErrCard', 'insertBeforeActiveMsg', 'scrollBottom', 'document', rbSrc + '\nreturn { renderBanner, clearBanners };')(
    (sel) => (sel === '#bannerSlot' ? slotEl : null),
    () => false,
    () => { chatTouches += 100; },
    () => { chatTouches += 1; },
    () => {},
    docStub
  ));
  const api = mkApi(slot);
  api.renderBanner({ text: '🔑 欢迎使用 MingDao Harness！还没有配置 API Key：…' });
  assert.equal(slot.children.length, 1, 'renderBanner 必须把横幅 append 到 #bannerSlot');
  assert.equal(slot.children[0].className, 'banner', '横幅样式保持 .banner（语义/行为不变）');
  assert.equal(chatTouches, 0, '有 #bannerSlot 时 renderBanner 不得往 #chat 插任何节点（chatEl.children 保持 0 → 空态可见）');
  assert.ok(/shouldShowEmpty\(chatEl\.children\.length, generating\)/.test(appSrc), '空态判据必须仍是 chatEl.children.length（未放宽）');
  api.clearBanners();
  assert.equal(slot.innerHTML, '', 'clearBanners 必须清空槽位');
  // 无槽位（旧 DOM / 桩）：退回原路径（行为不丢）。
  chatTouches = 0;
  const fallback = mkApi(null);
  fallback.renderBanner({ text: '⚠ 无槽位时的回退横幅', warn: true });
  assert.equal(chatTouches, 1, '没有 #bannerSlot 的旧环境必须回退到原 insertBeforeActiveMsg 路径');
  ok('⑳ 空态：banner 挂在 #chat 外的 #bannerSlot（:empty 不占位）；renderBanner 行为测试不碰 chat；无槽位回退保留');

  // 术语：用户可见「模型与 API Key」→「模型与端点」。
  assert.ok(/<h4 class="cfg-h4">模型与端点<\/h4>/.test(html), '设置页标题必须是「模型与端点」');
  assert.ok(!/模型与 API Key/.test(html), 'index.html 不得再有旧术语「模型与 API Key」');
  assert.ok(!/模型与 API Key|模型与密钥/.test(appSrc), 'app.js 用户可见文案不得再有「模型与 API Key / 模型与密钥」');
  assert.ok(/「模型与端点」/.test(appSrc), '缺 Key 引导文案必须指向「模型与端点」');
  ok('㉑ 术语统一：模型与端点（设置标题 / 引导 / 模型来源文案），旧「模型与 API Key / 模型与密钥」清零');
}

console.log(`✅ test/ui-a11y.js：${passed} 组通过（U1-1 overlay/focus + U1-2 label + U1-3 live 拆分 + U1-4 语义键盘 + U1-5 空态/术语）`);
process.exit(0);
