// v0.12.6（MDH-M-002）：appHistoryHtml（util.js 内）用 app-projection.js 的投影渲染数组 content；旧纯文本会话仍走原 renderMarkdown 路径。
import { $, esc, highlight, renderMarkdown, appHistoryHtml, expandableBody, resultText, truncText, textBody, fmtDur, fmtTok, fmtT } from './util.js';
import { MAX_ATTACHMENTS, MAX_IMAGE_BYTES, MAX_TEXT_BYTES } from './constants.js';
import { sideNavBreakpoint, sideNavLayout, errCardParts, runStripView, runStatusLabel, fmtRunElapsed, runCtxPercent, permissionSourceLabel, toolStepView, toolTimelineSummary, toolTimelineVisibility, traceRoundView, cacheHitView, CACHE_HIT_TITLE, runA11yAnnouncement, appDestView, costBreakdownView, runCostLabel, themeColorFor, createTurnContext, turnViewIsCurrent, turnDonePlan, switchGuardDecision, appModeAttachmentGate } from './viewmodel.js';
// v0.14.0 §6.2 / §6.3：增强提示词状态机+纯视图（app.js 只做 DOM/网络糖衣）与应用模式固定状态 chip 纯视图。
import { enhanceSnapshot, enhanceApplyPlan, enhanceInitialState, enhanceReduce, enhanceButtonView, enhancePanelView, appModeChipView } from './viewmodel.js';
import { enqueueMessage, dequeueMessage, shouldDrainQueue, queueView, QUEUE_MAX, enqueueSteer, steerView, STEER_MAX, pickExamples } from './viewmodel.js';
// v0.6.41（§1.1 B1）：SSE 序号跳号 → 整窗重取（resync），不逐帧续接
import { seqContinuity, resyncPlan, seqBanner } from './viewmodel.js';
// v0.13.2 U4：长流/长会话/恢复的纯函数（消息窗口/滚动锚点/重连退避与恢复判定/流式节流/回底胶囊）。
import { MSG_WINDOW_DEFAULT, MSG_WINDOW_BATCH, msgWindowView, scrollTopAfterPrepend, RECONNECT_MAX_ATTEMPTS, reconnectDelay, recoveryVerdict, STREAM_RENDER_MIN_MS, streamPaintDelay, chatScrollDistance, scrollChipView, CHAT_FOLLOW_THRESHOLD_PX } from './viewmodel.js';
// UI v2 §13：交付物预览 / 编辑重发的纯计算层（类型判定 / CSV / Markdown 最小渲染 / 截断 / keep）
import { absoluteArtifactPath, artifactKindOf, artifactRowView, baseName, codeLines, csvPreview, fmtBytes, markdownMini, previewLines, truncateKeepFor, UNDO_WINDOW_MS } from './preview.js';
// UI v2 §4.8 / M3：设置 ›「能力与平台」矩阵的单一真源（9 行数据 + CLI 证据 + 平台限制文案）。
// 与 test/capability-matrix.js 读同一份数据；本文件只负责把结果渲染到 DOM。
import { CAPABILITY_COLUMNS, CAPABILITY_ROWS, CAPABILITY_VERIFY_COLUMNS, CAPABILITY_VERIFY_ROWS, VERIFY_LEGEND, cellMark, currentPlatform, platformLimitSearchText, platformLimits, rowSearchText, verifyCell, verifyRowSearchText } from './capability-matrix.js';

// 访问令牌（P1-3）：地址带 ?token= 时记入 sessionStorage 并从地址栏移除（防截图/历史外泄），
// 之后所有同源请求统一附加 X-MingDao-Token 头；无令牌时行为与旧版一致。
const AUTH_TOKEN = (() => {
  try {
    const q = new URLSearchParams(location.search).get('token');
    if (q) {
      sessionStorage.setItem('mingdao-token', q);
      history.replaceState(null, '', location.pathname);
      return q;
    }
    return sessionStorage.getItem('mingdao-token') || null;
  } catch { return null; }
})();
if (AUTH_TOKEN) {
  const rawFetch = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    init.headers = Object.assign({}, init.headers, { 'X-MingDao-Token': AUTH_TOKEN });
    return rawFetch(input, init);
  };
}

// —— 自绘悬浮气泡 tooltip（替换原生 title：出现快、样式与暗色主题一致） ——
let tipEl = null;
function ensureTip() {
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.className = 'mdtip';
    document.body.appendChild(tipEl);
  }
  return tipEl;
}
function showTip(text, anchor) {
  if (!text || !anchor) return;
  const t = ensureTip();
  t.textContent = text;
  t.style.display = 'block';
  const r = anchor.getBoundingClientRect();
  const w = t.offsetWidth, h = t.offsetHeight;
  let left = r.left + r.width / 2 - w / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
  let top = r.top - h - 8;
  if (top < 8) top = r.bottom + 8;
  t.style.left = left + 'px';
  t.style.top = top + 'px';
}
function hideTip() { if (tipEl) tipEl.style.display = 'none'; }
let tipDescSeq = 0;
function attachTip(el, text) {
  if (!el || !text) return;
  el.removeAttribute('title'); // 去掉原生 title，避免双提示
  const get = typeof text === 'function' ? text : () => text;
  // v0.13.0 U1-4：自绘气泡不再只靠视觉——把同一段文案同步进 visually-hidden 的描述节点，
  // 用 aria-describedby 关联（focus 时同步最新值，比如模型下拉当前项的说明）。
  try {
    const descId = (el.id ? el.id + '-tip' : 'tip-desc-' + (++tipDescSeq));
    let desc = document.getElementById(descId);
    if (!desc) { desc = document.createElement('span'); desc.id = descId; desc.className = 'sr-only'; document.body.appendChild(desc); }
    const syncDesc = () => { desc.textContent = String(get() || ''); };
    syncDesc();
    const prev = el.getAttribute('aria-describedby');
    if (!prev || !String(prev).split(/\s+/).includes(descId)) el.setAttribute('aria-describedby', ((prev ? prev + ' ' : '') + descId).trim());
    el.addEventListener('mouseenter', syncDesc);
    el.addEventListener('focus', syncDesc);
  } catch { /* 桩 DOM 无 getElementById 等：不影响视觉气泡 */ }
  el.addEventListener('mouseenter', () => showTip(get(), el));
  el.addEventListener('mouseleave', hideTip);
  el.addEventListener('focus', () => showTip(get(), el));
  el.addEventListener('blur', hideTip);
  el.addEventListener('mousedown', hideTip); // 打开下拉/点击时隐藏，避免遮挡
}
window.addEventListener('scroll', hideTip, true);

// 输入区下拉 / 附件按钮：把原生 title 换成自绘气泡（文本取自原 title，一次性读取后移除）
function initTips() {
  const perm = $('#permSel'); if (perm) attachTip(perm, perm.getAttribute('title'));
  const reas = $('#reasoningSel'); if (reas) attachTip(reas, reas.getAttribute('title'));
  const model = $('#modelSel'); if (model) attachTip(model, () => { const o = model.options[model.selectedIndex]; return (o && o.title) ? o.title : '切换模型'; });
  const preset = $('#presetSel'); if (preset) attachTip(preset, () => { const o = preset.options[preset.selectedIndex]; return (o && o.title) ? o.title : '智能体预设：一键切换工具白名单/权限/参数组合（选「无预设」恢复默认）'; });
  const at = $('#attachBtn'); if (at) attachTip(at, at.getAttribute('title'));
}
initTips();

// ============================================================================
// v0.13.0 U1-1：统一 overlay / focus 管理器（设置 / 会话管理 / 诊断 / 目录 / 预览抽屉 /
// 会话设置（非模态） / 命令面板 / 快捷键表 / 确认·输入·提示弹窗 / 右键菜单 全部走这里）。
//   · role="dialog" / "alertdialog"（右键菜单沿用自身 role="menu"）+ aria-modal + aria-labelledby
//   · 打开记住 document.activeElement、关闭还原（元素仍在文档时）
//   · 模态：Tab 焦点在浮层内循环；背景 body 子节点 inert + aria-hidden（toast / srStatus 除外）
//   · Esc 栈式关闭顶层；确认框的初始焦点由调用方传 initialFocus（删除确认 → 「取消」）
// ============================================================================
/** @type {Array<{el: any, modal: boolean, trap: boolean, role: string, opener: any, onClose: Function|null, scrim: any}>} */
const overlayStack = [];
/** @type {Map<any, {inert: boolean, ariaHidden: string|null}>} */
const overlayInertSaved = new Map();
let overlayIdSeq = 0; // uiPrompt/uiConfirm/uiAlert 的标题 id（aria-labelledby 指向可见 <h3>）

/** 浮层内可聚焦元素（Tab 顺序的近似；排除 disabled / hidden / inert / tabindex<0）。 */
function overlayFocusables(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  const list = root.querySelectorAll('a[href],button,input,select,textarea,[tabindex],[contenteditable="true"]');
  return Array.from(list || []).filter((el) => {
    if (!el || el.disabled) return false;
    if (el.hasAttribute && el.hasAttribute('hidden')) return false;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
    if (el.closest && el.closest('[hidden],[inert]')) return false;
    if (el.tabIndex != null && el.tabIndex < 0) return false;
    return true;
  });
}

/** 记录/恢复元素原有的 inert 与 aria-hidden（只动自己设置过的，绝不误清页面原有属性）。 */
function overlaySetInert(el, on) {
  if (!el || !el.setAttribute) return;
  if (on) {
    if (!overlayInertSaved.has(el)) {
      overlayInertSaved.set(el, {
        inert: Boolean(el.hasAttribute && el.hasAttribute('inert')),
        ariaHidden: el.getAttribute ? el.getAttribute('aria-hidden') : null,
      });
    }
    el.setAttribute('inert', '');
    el.setAttribute('aria-hidden', 'true');
    return;
  }
  if (!overlayInertSaved.has(el)) return;
  const prev = overlayInertSaved.get(el);
  overlayInertSaved.delete(el);
  if (prev && prev.inert) el.setAttribute('inert', ''); else if (el.removeAttribute) el.removeAttribute('inert');
  if (prev && prev.ariaHidden != null) el.setAttribute('aria-hidden', prev.ariaHidden); else if (el.removeAttribute) el.removeAttribute('aria-hidden');
}

/** 按栈顶重算背景 inert：模态浮层之外的全部 body 子节点 inert + aria-hidden。 */
function overlaySyncBackground() {
  const top = overlayStack.length ? overlayStack[overlayStack.length - 1] : null;
  const body = document.body;
  if (!body || !body.children) return;
  const keep = new Set();
  if (top && top.modal !== false) {
    if (top.scrim) keep.add(top.scrim);
    let n = top.el;
    while (n && n.parentNode && n.parentNode !== body) n = n.parentNode;
    if (n && n.parentNode === body) keep.add(n);
    // 读屏 live 区（toast / 运行 announcer）保持可播报
    for (const id of ['toastHost', 'srStatus']) {
      let live = null;
      try { live = document.getElementById(id); } catch { /* 桩 DOM */ }
      if (live) keep.add(live);
    }
  }
  for (const child of Array.from(body.children)) {
    const tag = String((child && child.tagName) || '').toUpperCase();
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'TEMPLATE') continue;
    if (top && top.modal !== false && !keep.has(child)) overlaySetInert(child, true);
    else overlaySetInert(child, false);
  }
}

/** 打开浮层（已在栈中则复用原 entry，不重置 opener / 不重复入栈）。 */
function openOverlay(el, opts) {
  if (!el) return null;
  const o = opts || {};
  const modal = o.modal !== false;
  const existing = overlayStack.find((e) => e.el === el);
  const role = o.role || (el.getAttribute && el.getAttribute('role')) || 'dialog';
  const entry = existing || { el, modal, trap: false, role, opener: null, onClose: null, scrim: null };
  entry.modal = modal;
  entry.trap = o.trap != null ? Boolean(o.trap) : modal;
  entry.role = role;
  if (typeof o.onClose === 'function') entry.onClose = o.onClose;
  if (o.scrim) entry.scrim = o.scrim;
  if (!existing) {
    let active = null;
    try { active = document.activeElement; } catch { /* 桩 DOM */ }
    entry.opener = (active && active !== document.body) ? active : null;
    overlayStack.push(entry);
  }
  if (el.setAttribute) {
    if (role === 'dialog' || role === 'alertdialog') {
      el.setAttribute('role', role);
      el.setAttribute('aria-modal', modal ? 'true' : 'false');
      if (o.labelledBy) { el.setAttribute('aria-labelledby', o.labelledBy); if (el.removeAttribute) el.removeAttribute('aria-label'); }
      else if (o.label && !(el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')))) el.setAttribute('aria-label', o.label);
      if (o.describedBy) el.setAttribute('aria-describedby', o.describedBy);
      if (!(el.hasAttribute && el.hasAttribute('tabindex'))) el.setAttribute('tabindex', '-1');
    }
    el.hidden = false;
  }
  if (entry.scrim) entry.scrim.hidden = false;
  overlaySyncBackground();
  if (o.focus !== false) {
    let target = null;
    try { target = typeof o.initialFocus === 'function' ? o.initialFocus() : o.initialFocus; } catch { target = null; }
    if (!target) target = overlayFocusables(el)[0] || null;
    if (!target) target = el;
    try { if (target && typeof target.focus === 'function') target.focus({ preventScroll: true }); } catch { try { if (target && target.focus) target.focus(); } catch { /* ignore */ } }
  }
  return entry;
}

/** 关闭浮层：出栈 → 隐藏（含 scrim）→ 重算背景 inert → 焦点归还 opener。 */
function closeOverlay(el) {
  if (!el) return false;
  const i = overlayStack.findIndex((e) => e.el === el);
  if (i < 0) { if (el.hidden !== undefined) el.hidden = true; return false; }
  const entry = overlayStack[i];
  overlayStack.splice(i, 1);
  el.hidden = true;
  if (entry.scrim && entry.scrim.hidden !== undefined) entry.scrim.hidden = true;
  overlaySyncBackground();
  const op = entry.opener;
  if (op && typeof op.focus === 'function' && op.isConnected !== false) {
    try { op.focus({ preventScroll: true }); } catch { try { op.focus(); } catch { /* ignore */ } }
  }
  return true;
}

/** Esc：关闭栈顶（优先调 onClose 走各浮层自己的收尾；没关掉就兜底直接关）。 */
function closeTopOverlay() {
  const top = overlayStack[overlayStack.length - 1];
  if (!top) return false;
  if (typeof top.onClose === 'function') { try { top.onClose(); } catch { /* ignore */ } }
  if (overlayStack[overlayStack.length - 1] === top) closeOverlay(top.el);
  return true;
}

// Esc / Tab 焦点陷阱：capture 阶段先于旧的分层 Esc 处理器（它们已把浮层分支删掉）。
document.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  const top = overlayStack[overlayStack.length - 1];
  if (!top) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation(); else if (e.stopPropagation) e.stopPropagation();
    closeTopOverlay();
    return;
  }
  if (e.key === 'Tab' && top.trap) {
    const items = overlayFocusables(top.el);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    let active = null;
    try { active = document.activeElement; } catch { /* ignore */ }
    const inside = typeof top.el.contains === 'function' ? top.el.contains(active) : true;
    if (e.shiftKey) {
      if (!inside || !active || active === first) { e.preventDefault(); try { last.focus(); } catch { /* ignore */ } }
    } else if (!inside || !active || active === last) {
      e.preventDefault(); try { first.focus(); } catch { /* ignore */ }
    }
  }
}, true);
// 焦点被程序化移到浮层外 → 拉回浮层（inert 之外的第二道保险）。
document.addEventListener('focusin', (e) => {
  const top = overlayStack[overlayStack.length - 1];
  if (!top || !top.trap) return;
  if (typeof top.el.contains === 'function' && top.el.contains(e.target)) return;
  const items = overlayFocusables(top.el);
  const target = items[0] || top.el;
  try { target.focus({ preventScroll: true }); } catch { try { target.focus(); } catch { /* ignore */ } }
}, true);

// —— 弹窗三件套（Electron 不实现 window.prompt/confirm/alert：prompt 恒返回 null、confirm 恒 false、
// alert 静默无反应——桌面版「⚙ 设置里点设Key 没反应」即由此而来）。统一替换为应用内模态框。
function modalBox(inner){
  const mask=document.createElement('div'); mask.className='modal-mask';
  const m=document.createElement('div'); m.className='modal'; m.innerHTML=inner;
  mask.appendChild(m); document.body.appendChild(mask);
  // U1-1：给标题生成 id，供 openOverlay 的 aria-labelledby 指向可见标题（prompt/confirm/alert 共用）。
  const h = m.querySelector ? m.querySelector('h3') : null;
  let titleId = '';
  if (h) { titleId = 'uiTitle' + (++overlayIdSeq); h.id = titleId; }
  return {mask, m, titleId};
}
function uiPrompt(title, def, opts){
  opts=opts||{};
  return new Promise((resolve)=>{
    const {mask, m, titleId}=modalBox('<h3>'+esc(String(title??''))+'</h3><input class="uiPromptInput fld fld-block uiPromptInput-mt" '+(opts.hidden?'type="password" ':'')+'aria-label="'+esc(String(title??'输入'))+'" autocomplete="off"><div class="row"><button type="button" class="danger" data-a="c">取消</button><button type="button" class="primary" data-a="y">确定</button></div>');
    const inp=m.querySelector('input');
    if(def!==undefined&&def!==null) inp.value=String(def);
    let settled=false;
    const done=(v)=>{ if(settled) return; settled=true; closeOverlay(mask); mask.remove(); resolve(v); };
    // U1-1：alertdialog + aria-labelledby；Esc = 取消（返回 null）；默认焦点在输入框。
    openOverlay(mask, { role: 'alertdialog', labelledBy: titleId, onClose: () => done(null), initialFocus: () => inp });
    m.querySelector('[data-a=y]').onclick=()=>done(inp.value);
    m.querySelector('[data-a=c]').onclick=()=>done(null);
    inp.addEventListener('keydown',(e)=>{ if(e.key==='Enter') done(inp.value); });
  });
}
function uiConfirm(title){
  return new Promise((resolve)=>{
    const {mask, m, titleId}=modalBox('<h3>'+esc(String(title??''))+'</h3><div class="row"><button type="button" class="danger" data-a="c">取消</button><button type="button" class="primary" data-a="y">确定</button></div>');
    let settled=false;
    const done=(v)=>{ if(settled) return; settled=true; closeOverlay(mask); mask.remove(); resolve(v); };
    // U1-1：删除/危险确认默认焦点在「取消」（[data-a=c] 在 DOM 里排第一，也是 initialFocus）。
    openOverlay(mask, { role: 'alertdialog', labelledBy: titleId, onClose: () => done(false), initialFocus: () => m.querySelector('[data-a=c]') });
    m.querySelector('[data-a=y]').onclick=()=>done(true);
    m.querySelector('[data-a=c]').onclick=()=>done(false);
  });
}
function uiAlert(title){
  const {mask, m, titleId}=modalBox('<h3>'+esc(String(title??''))+'</h3><div class="row"><button type="button" class="primary" data-a="y">确定</button></div>');
  const done=()=>{ closeOverlay(mask); mask.remove(); };
  openOverlay(mask, { role: 'alertdialog', labelledBy: titleId, onClose: done, initialFocus: () => m.querySelector('[data-a=y]') });
  m.querySelector('[data-a=y]').onclick=done;
}
// —— 目录选择器（新建工作空间 / 改目录）：浏览服务器磁盘目录树 ——
let pickerCb = null, pickerDir = '/';
function loadDirList(){
  $('#dirPath').textContent = pickerDir;
  const box = $('#dirList');
  fetch('/api/fs-browse?dir=' + encodeURIComponent(pickerDir), { cache: 'no-store' })
    .then((r) => r.json())
    .then((j) => {
      box.innerHTML = '';
      if (!j.ok) {
        const e = document.createElement('div'); e.className = 'dir-entry u-err';
        e.textContent = j.error || '无法读取该目录'; box.appendChild(e); return;
      }
      if (j.parent != null) {
        const up = document.createElement('div'); up.className = 'dir-entry'; up.textContent = '⬆ …（上级目录）';
        up.onclick = () => { pickerDir = j.parent; loadDirList(); };
        box.appendChild(up);
      }
      if (!(j.entries || []).length) {
        const e = document.createElement('div'); e.className = 'dir-entry u-faint';
        e.textContent = '（无子目录）'; box.appendChild(e);
      }
      for (const en of j.entries || []) {
        const d = document.createElement('div'); d.className = 'dir-entry'; d.textContent = '📁 ' + en.name;
        d.onclick = () => { pickerDir = en.path; loadDirList(); };
        box.appendChild(d);
      }
    })
    .catch(() => {
      box.innerHTML = '<div class="dir-entry u-err">请求失败（请重试）</div>';
    });
}
function openDirPicker(startDir, cb){
  pickerCb = cb;
  // v0.6.8（负责人要求）：登记/添加/改目录时**优先弹系统原生目录选择器**，且默认停在
  // **当前用户的家目录**——用户点一下就能选中自己的项目目录，不必先知道绝对路径。
  const native = window.__MDH_DESKTOP__ && window.__MDH_DESKTOP__.pickDirectory;
  if (native) {
    // 桌面版：原生对话框（返回 null = 用户取消 → 什么都不做）
    Promise.resolve(window.__MDH_DESKTOP__.pickDirectory(startDir || null))
      .then((picked) => { pickerCb = null; if (picked && cb) cb(String(picked)); })
      .catch(() => openDirPickerWeb(startDir, cb));
    return;
  }
  openDirPickerWeb(startDir, cb);
}

/** 浏览器 / 原生选择器不可用时的回退：内置目录浏览弹窗（同样默认落在用户家目录） */
function openDirPickerWeb(startDir, cb){
  pickerCb = cb;
  if (startDir) { pickerDir = startDir; loadDirList(); }
  else {
    // 无指定起点：**用户家目录**（服务端 /api/workspaces 会带上 home；旧的 cwd 只作兜底）
    fetch('/api/workspaces', { cache: 'no-store' }).then((r) => r.json()).then((j) => {
      pickerDir = (j && (j.home || j.cwd)) || '/';
      loadDirList();
    }).catch(() => { pickerDir = '/'; loadDirList(); });
  }
  openOverlay($('#dirModal'), { labelledBy: 'dirTitle', onClose: closeDirPicker, initialFocus: () => $('#dirPickOk') });
}
/** 关闭内置目录选择器（取消/关闭按钮与 Esc 共用；清掉回调用以丢弃迟到的选择）。 */
function closeDirPicker(){
  pickerCb = null;
  closeOverlay($('#dirModal'));
}
$('#dirPickHome').onclick = () => {
  fetch('/api/workspaces', { cache: 'no-store' }).then((r) => r.json()).then((j) => {
    if (j && j.home) { pickerDir = j.home; loadDirList(); }
  }).catch(() => {});
};
$('#dirPickOk').onclick = () => { const cb = pickerCb; pickerCb = null; closeOverlay($('#dirModal')); if (cb) cb(pickerDir); };
$('#dirPickNone').onclick = () => { const cb = pickerCb; pickerCb = null; closeOverlay($('#dirModal')); if (cb) cb(null); };
$('#dirPickCancel').onclick = closeDirPicker;
const chatEl = $('#chat'), input = $('#input'), sendBtn = $('#sendBtn');
let presetData = []; // v0.4.0 Agent Preset：预设列表缓存（含 description/tools/permission，供下拉提示与选中反馈）
let activeAiMsg=null, bgRunning=0, curSteps=0, curWorkT0=0, curTools=0, curTasks=0; // 本轮进度（状态条/轨迹共用）
let bgTasks=[]; // 后台任务列表快照（chip tooltip 详情用，updateTasksPanel 每 2s 刷新）
let curPhase='模型推理中'; // 阶段语义（服务端 progress 事件下发）
// P0-1（v0.6.18 §3.68）：**唯一**的本轮运行状态快照。状态条六个字段全部从这里渲染，
// 不再各自维护 curTtft/curTps/…（散着放就会出现"两处数字打架"）。
// 数据只来自既有 SSE（progress/usage/done）+ /api/state 的 contextBudget，不新增轮询。
const runState = {
  phase: '空闲',
  rawPhase: '',
  aborted: false,
  // v0.13.0 U1-3：本轮结局（done / aborted / error），仅供读屏 announcer 区分「完成/失败/中止」。
  outcome: '',
  // v0.13.2 U4-2：断流恢复态 ''（无）/ reconnecting（重连中…）/ recovered（已恢复）/ gap（可能缺少中间步骤）。
  // 运行条状态标签由 runStatusLabel 直接消费；下一轮 send() 开头归零。
  recovery: '',
  ttftMs: null,
  tokensPerSec: null,
  toolCalls: 0,
  contentChars: 0,
  contextUsed: 0,
  contextTotal: 128000,
  contextApprox: true,
  cost: '',
  // v0.13.0 U3-4/U3-5：本轮用量是否未知 / 本轮 costBreakdown（应用模式 done 帧带回；旧回合为 null）。
  costBreakdown: null,
  usageUnknown: false,
  detail: '',
  permissionSource: '',
  permissionMode: '',
  // P1-4：右栏「本轮运行」的模型来源。turnModel 取本**轮** usage.modelName，
  // modelName 是当前配置选择；模型名称与 label 都来自 /api/state.models（label 由服务端透出）。
  modelName: '',
  modelLabel: '',
  turnModel: '',
  presetName: '无预设',
  // v2 M2 §4.4：运行条的「已用时长」——turnStartMs 是本轮开始（生成中实时走秒），
  // lastTurnMs 是本轮 done.durationMs 的最终值（完成后静态保留，直到下一轮开始归零）。
  turnStartMs: 0,
  lastTurnMs: null,
};
let ctxLimit = 128000; // /api/state.contextBudget（上下文上限）
let lastBudgetUsed = 0; // 上一回合 done.budget.used：生成中用"上一轮 used + 本轮字符估算"（诚实标 ≈）
// 状态条的悬浮详情：最近一次工具 / 子 Agent / 本地队列 / 权限来源（不占常驻行）
if ($('#runStrip')) attachTip($('#runStrip'), () => runState.detail || '运行条：状态 · 阶段 · 已用时长 · 本轮费用 · 上下文；首帧/吞吐/工具步数在右栏「本轮运行」');
const sessionSubs=[]; // 本会话全部子代理（task 工具）条目：{seq, question, result, msg, round, toolCalls, modelRounds, lastProgressAgoMs, status}
let turnSeq=0; // 本会话的轮次序号（对话流一行摘要 / 右栏轨迹分组的同一键）
let pendingSubagent=null; // 正在运行的 task 子代理快照（progress.subagent 刷新；任务完成后固化进 sessionSubs）
// ==== v0.13.2 U4-4：统一自动滚动策略（纯状态机 + DOM 接线；test/ui-u4.js 抽取本块跑假 DOM）====
// 旧行为：只要新内容到达就 scrollTop=scrollHeight（用户上滚后被抢滚），且悬浮按钮只有 ↓。
// 新规则：只有「跟随底部」时才滚；用户上滚后**不抢滚**；非跟随时有新内容 → 「有新内容 ↓」胶囊；
// 点胶囊 = 回底 + 恢复跟随。滚动容器仍是 main，胶囊仍是既有 #scrollBottomBtn（不新增第二个入口）。
let chatFollowBottom = true; // 是否跟随底部（离底部 ≤ CHAT_FOLLOW_THRESHOLD_PX）
let chatUnread = false;      // 非跟随时有新内容到达（点亮胶囊文案）
/** 只在跟随底部时滚到底；否则只点亮「有新内容 ↓」胶囊（不抢滚）。 */
function scrollBottom(){
  const sc = document.querySelector('main');
  if (!sc) return;
  if (chatFollowBottom) { sc.scrollTop = sc.scrollHeight; return; }
  chatUnread = true;
  syncScrollChip();
}
/** 把「跟随 / 有新内容」画到胶囊上（hidden / 文案 / aria-label 同源）。 */
function syncScrollChip(){
  const btn = $('#scrollBottomBtn'); if (!btn) return;
  const sc = document.querySelector('main');
  const v = scrollChipView({ distance: sc ? chatScrollDistance(sc) : 0, following: chatFollowBottom, unread: chatUnread });
  btn.hidden = v.hidden;
  btn.textContent = v.text;
  btn.setAttribute('aria-label', v.label);
  btn.classList.toggle('has-new', chatUnread);
}
/** 进入会话 / 新对话时重置跟随态（下一次 scrollBottom 一定回底）。 */
function resetChatScroll(){
  chatFollowBottom = true; chatUnread = false;
  syncScrollChip();
}
/** 用户主动回底（点胶囊）：恢复跟随并平滑滚到底。 */
function followChatBottom(){
  const sc = document.querySelector('main');
  chatFollowBottom = true; chatUnread = false;
  syncScrollChip();
  if (sc) sc.scrollTo({ top: sc.scrollHeight, behavior: 'smooth' });
}
/** 清掉「有新内容」标记（「加载更早」的 prepend 不是新内容，不该点亮胶囊）。 */
function clearChatUnread(){
  if (!chatUnread) return;
  chatUnread = false;
  syncScrollChip();
}
function initChatScroll(){
  const scroller = document.querySelector('main');
  const btn = $('#scrollBottomBtn');
  if (!scroller || !btn) return;
  scroller.addEventListener('scroll', () => {
    const distance = chatScrollDistance(scroller);
    chatFollowBottom = distance <= CHAT_FOLLOW_THRESHOLD_PX;
    if (chatFollowBottom) chatUnread = false;
    syncScrollChip();
  });
  btn.onclick = followChatBottom;
  syncScrollChip();
}
initChatScroll();
// ==== /U4-4 ====
// 代码块「复制」按钮（事件委托：横幅随 markdown 渲染动态出现）
chatEl.addEventListener('click', (e) => {
  const b = e.target.closest('.cb-copy'); if (!b) return;
  const pre = b.closest('.codeblock')?.querySelector('pre');
  const t = pre ? pre.textContent : '';
  const done = () => { b.textContent = '已复制'; setTimeout(() => { b.textContent = '复制'; }, 1200); };
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(t).then(done).catch(() => {});
});
// ==== v0.6.22 §3.84 会话分组 + 消息时间（纯函数，test/ui-sessions.js 可直接抽取执行）====
// 只做展示：分组顺序固定「今天 → 昨天 → 本周 → 更早」，组标题不可点击/不可折叠。
// 「现在」一律由调用方传入（默认 new Date()），测试用固定 now 避免跨午夜抖动。
const SESSION_GROUP_ORDER = ['today', 'yesterday', 'week', 'earlier'];
const SESSION_GROUP_TITLES = { today: '今天', yesterday: '昨天', week: '本周', earlier: '更早' };

/** 取本地时区某一天的 00:00（用日期构造器而非减 86400000，跨夏令时也不会偏一小时）。 */
function localDayStart(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * 单个会话落在哪个分组。时间不可解析/缺失 → earlier（绝不抛错）。
 * 边界：今天 00:00 起算今天；昨天 00:00 起算昨天；本周从周一 00:00 起算。
 * @param {string|number|Date|undefined|null} updatedAt
 * @param {Date} [now]
 * @returns {string}
 */
function sessionGroupKey(updatedAt, now) {
  const t = new Date(updatedAt == null ? NaN : updatedAt).getTime();
  const n = now instanceof Date ? now : new Date(now == null ? Date.now() : now);
  if (!Number.isFinite(t) || Number.isNaN(n.getTime())) return 'earlier';
  const today = localDayStart(n);
  if (t >= today) return 'today';
  const yesterday = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1).getTime();
  if (t >= yesterday) return 'yesterday';
  const dow = (n.getDay() + 6) % 7; // 周一 = 0
  const weekStart = new Date(n.getFullYear(), n.getMonth(), n.getDate() - dow).getTime();
  if (t >= weekStart) return 'week';
  return 'earlier';
}

/**
 * 一次性把会话列表分到四个桶（空桶不返回；顺序固定）。调用方只在数据刷新时调用一次，
 * 渲染函数只读 `sessionsGroupedCache`——不得在每次渲染时重算。
 * @param {any[]} sessions
 * @param {Date} [now]
 * @returns {{key:string,title:string,items:any[]}[]}
 */
function groupSessionsByUpdatedAt(sessions, now) {
  /** @type {Record<string, any[]>} */
  const buckets = { today: [], yesterday: [], week: [], earlier: [] };
  for (const s of sessions || []) {
    // updatedAt 是 v0.6.22 新增字段；mtime 是旧接口既有字段（毫秒），两者都能分组。
    buckets[sessionGroupKey(s && (s.updatedAt ?? s.mtime), now)].push(s);
  }
  return SESSION_GROUP_ORDER
    .filter((key) => buckets[key].length > 0)
    .map((key) => ({ key, title: SESSION_GROUP_TITLES[key], items: buckets[key] }));
}

/**
 * 消息时间文案：同一天 `14:32`；跨天 `10-19 14:32`；缺失/非法 → ''（前端不渲染任何节点，
 * 所以不会出现 "Invalid Date" / "undefined"）。
 * @param {any} ts
 * @param {Date} [now]
 * @returns {string}
 */
function msgTimeText(ts, now) {
  if (typeof ts !== 'string' || !ts.trim()) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const n = now instanceof Date ? now : new Date(now == null ? Date.now() : now);
  if (Number.isNaN(n.getTime())) return '';
  const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  if (sameDay) return hm;
  return String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + ' ' + hm;
}
// ==== /v0.6.22 §3.84 ====

let generating = false; // 生成中：发送按钮复用为停止按钮
let currentSession = null, thinking = null;
// v0.13.2 H-07：会话视图代次。每次真正切换/新建/重载会话 +1；每轮 send() 捕获它，
// 用于判断"当前视图还是本轮发起时的那个视图吗"（新对话第一轮 session=null，只能靠它判别）。
let viewEpoch = 0;

// ==== v0.6.24 §3.88：左侧栏（会话列） ====
// 只做「展示 + 转发」：会话数据来自 refreshSessions() 已有的 sessionsGroupedCache（不新增请求、
// 不引入轮询）；点会话写回 #sessions 并派发 change（复用既有切换逻辑）；新建对话 / 工作空间
// 分别复用 #newChat 与 #wsSel 的 handler。折叠偏好记忆在 localStorage。
const SIDE_NAV_STORAGE_KEY = 'mingdao-sidenav-collapsed';
let sideNavUserCollapsed = false;

/** @param {any} storage */
function sideNavCollapsedPref(storage) {
  try { return !!storage && storage.getItem(SIDE_NAV_STORAGE_KEY) === '1'; } catch { return false; }
}
/** @param {any} storage @param {boolean} collapsed */
function writeSideNavCollapsed(storage, collapsed) {
  try { if (storage) storage.setItem(SIDE_NAV_STORAGE_KEY, collapsed ? '1' : '0'); } catch {}
  return !!collapsed;
}

// —— §3.90：「最近会话」整块可折叠（标题与计数常驻，只藏列表），偏好记 localStorage ——
const RECENT_STORAGE_KEY = 'mingdao-recent-collapsed';
let recentCollapsed = false;
/** @param {any} storage */
function recentCollapsedPref(storage) {
  try { return !!storage && storage.getItem(RECENT_STORAGE_KEY) === '1'; } catch { return false; }
}
/** @param {any} storage @param {boolean} collapsed */
function writeRecentCollapsed(storage, collapsed) {
  try { if (storage) storage.setItem(RECENT_STORAGE_KEY, collapsed ? '1' : '0'); } catch {}
  return !!collapsed;
}
/** @param {number} n 当前会话条数（只显示数字，标题「最近会话」始终可见） */
function updateRecentCount(n) {
  const el = $('#sideNavRecentCount');
  if (el) el.textContent = String(Math.max(0, Number(n) || 0));
}
/** @param {boolean} collapsed 折叠只切 #sideNavSessions.hidden，不销毁列表节点 */
function syncRecentCollapsed(collapsed) {
  const box = $('#sideNavSessions');
  if (box) box.hidden = !!collapsed;
  const btn = $('#sideNavRecentToggle');
  if (btn) {
    btn.setAttribute('aria-expanded', String(!collapsed));
    btn.title = collapsed ? '展开最近会话' : '折叠最近会话';
  }
}
function toggleRecentSessions() {
  recentCollapsed = !recentCollapsed;
  let storage = null;
  try { storage = window.localStorage; } catch {}
  writeRecentCollapsed(storage, recentCollapsed);
  syncRecentCollapsed(recentCollapsed);
}
// 左栏三档断点/布局是纯计算，已搬到 viewmodel.js（sideNavBreakpoint / sideNavLayout）；
// 这里只消费结果，类名映射（sideNavClassNames）仍留在 DOM 层。
function sideNavClassNames(layout) {
  const out = [];
  if (layout.mode === 'wide') out.push('side-wide');
  if (layout.mode === 'mid') out.push('side-mid');
  if (layout.mode === 'drawer') out.push('side-drawer');
  if (layout.mode === 'wide' && layout.collapsed) out.push('side-collapsed');
  return out;
}
/**
 * 渲染左栏会话列表：只读分组缓存，四个分组标题 + 条目；当前会话高亮。
 * @param {any} container @param {any[]} groups @param {any} current @param {(s:any)=>void} [onPick]
 * @returns {number} 渲染的会话条数
 */
function renderSideNavSessions(container, groups, current, onPick) {
  if (!container) return 0;
  while (container.firstChild) container.removeChild(container.firstChild);
  const list = Array.isArray(groups) ? groups : [];
  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'sn-empty';
    empty.textContent = '暂无会话';
    container.appendChild(empty);
    return 0;
  }
  let n = 0;
  for (const g of list) {
    const head = document.createElement('div');
    head.className = 'sn-group';
    head.textContent = String(g.title || '');
    container.appendChild(head);
    for (const s of (Array.isArray(g.items) ? g.items : [])) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'sn-item' + (s.file === current ? ' on' : '');
      item.dataset.file = String(s.file || '');
      item.title = String(s.label || s.file || '');
      if (s.file === current) item.setAttribute('aria-current', 'true');
      const ico = document.createElement('span');
      ico.className = 'sn-item-ico';
      ico.setAttribute('aria-hidden', 'true');
      ico.textContent = '💬';
      const label = document.createElement('span');
      label.className = 'sn-item-label';
      label.textContent = String(s.label || s.file || '');
      item.appendChild(ico);
      item.appendChild(label);
      item.addEventListener('click', () => { if (typeof onPick === 'function') onPick(s); });
      container.appendChild(item);
      n += 1;
    }
  }
  return n;
}
/** 点击左栏会话：写回顶栏 #sessions 并派发 change（复用既有 onchange 切换逻辑）。 */
function pickSessionFromSideNav(s) {
  const sel = $('#sessions');
  if (!sel || !s || !s.file) return;
  sel.value = s.file;
  sel.dispatchEvent(new Event('change'));
  // v0.13.0 U2-2：900–1180 / <900 的覆盖式左栏在选完会话后收起（不挡正文）。
  // 桩环境（smoke §158 直接 eval 本函数、不注入 document / syncSideNavToggle）下静默跳过。
  if (typeof document !== 'undefined' && document.body && document.body.classList) {
    document.body.classList.remove('side-mid-open', 'side-drawer-open');
    if (typeof syncSideNavToggle === 'function') syncSideNavToggle();
  }
}
/** 工作空间镜像：选项与选中值从顶栏 #wsSel 同步，切换仍交给原控件 handler。 */
function syncSideNavWorkspace() {
  const src = $('#wsSel'), dst = $('#sideNavWs');
  if (!src || !dst) return;
  while (dst.firstChild) dst.removeChild(dst.firstChild);
  for (const o of src.options) {
    const n = document.createElement('option');
    n.value = o.value;
    n.textContent = o.textContent;
    dst.appendChild(n);
  }
  dst.value = src.value;
  const icon = $('#sideNavWsIcon');
  if (icon) {
    const cur = src.options[src.selectedIndex];
    icon.title = '工作空间' + (cur && cur.value ? '：' + String(cur.textContent || '').replace(/^●\s*/, '') : '（点此切换）');
  }
}
/** 当前会话高亮（只切类，不重建列表，避免搜索/滚动位置抖动）。 */
function syncSideNavActive() {
  const box = $('#sideNavSessions');
  if (!box) return;
  for (const el of box.querySelectorAll('.sn-item')) {
    const on = !!(currentSession && el.dataset && el.dataset.file === currentSession);
    el.classList.toggle('on', on);
    if (on) el.setAttribute('aria-current', 'true'); else el.removeAttribute('aria-current');
  }
}
function syncSideNavToggle() {
  const btn = $('#sideNavCollapse');
  const mode = sideNavBreakpoint(window.innerWidth || 0);
  // v0.13.0 U2-2：900–1180 的 mid 档也能覆盖式展开（side-mid-open），不再是「只剩 💬 图标且点不开」。
  const midOpen = document.body.classList.contains('side-mid-open');
  const drawerOpen = mode === 'drawer' ? document.body.classList.contains('side-drawer-open') : midOpen;
  if (btn) {
    btn.textContent = mode === 'drawer' ? (drawerOpen ? '×' : '☰') : mode === 'mid' ? (midOpen ? '×' : '☰') : (sideNavUserCollapsed ? '»' : '«');
    btn.setAttribute('aria-expanded', String(mode === 'drawer' || mode === 'mid' ? drawerOpen : !sideNavUserCollapsed));
    btn.title = mode === 'drawer' || mode === 'mid' ? (drawerOpen ? '关闭会话侧栏' : '打开会话侧栏') : (sideNavUserCollapsed ? '展开侧栏' : '折叠侧栏');
  }
  const rail = $('#sideNavRailBtn');
  if (rail) {
    rail.classList.toggle('on', drawerOpen);
    rail.title = drawerOpen ? '关闭会话侧栏' : '打开会话侧栏';
    rail.setAttribute('aria-expanded', String(drawerOpen));
    rail.setAttribute('aria-controls', 'sideNav');
  }
}
function applySideNavLayout(width) {
  const w = width == null ? (Number(window.innerWidth) || 0) : (Number(width) || 0);
  const layout = sideNavLayout(w, sideNavUserCollapsed);
  const names = sideNavClassNames(layout);
  for (const c of ['side-wide', 'side-mid', 'side-drawer', 'side-collapsed']) {
    document.body.classList.toggle(c, names.includes(c));
  }
  if (layout.mode !== 'drawer') document.body.classList.remove('side-drawer-open');
  if (layout.mode !== 'mid') document.body.classList.remove('side-mid-open');
  const nav = $('#sideNav');
  if (nav) nav.classList.toggle('collapsed', layout.collapsed);
  syncSideNavToggle();
}
function toggleSideNav() {
  const mode = sideNavBreakpoint(window.innerWidth || 0);
  if (mode === 'drawer') {
    document.body.classList.toggle('side-drawer-open');
    syncSideNavToggle();
    return;
  }
  // v0.13.0 U2-2：900–1180 默认 48px 图标列；点 ☰ 覆盖式展开（不推开正文——mid 的 main margin 仍是 48px）。
  if (mode === 'mid') {
    document.body.classList.toggle('side-mid-open');
    syncSideNavToggle();
    return;
  }
  sideNavUserCollapsed = !sideNavUserCollapsed;
  let storage = null;
  try { storage = window.localStorage; } catch {}
  writeSideNavCollapsed(storage, sideNavUserCollapsed);
  applySideNavLayout(window.innerWidth || 0);
}
function initSideNav() {
  let storage = null;
  try { storage = window.localStorage; } catch {}
  sideNavUserCollapsed = sideNavCollapsedPref(storage);
  recentCollapsed = recentCollapsedPref(storage);
  const newBtn = $('#sideNavNew');
  if (newBtn) newBtn.onclick = () => { const b = $('#newChat'); if (b) b.click(); };
  const collapse = $('#sideNavCollapse');
  if (collapse) collapse.onclick = toggleSideNav;
  const recentToggle = $('#sideNavRecentToggle');
  if (recentToggle) recentToggle.onclick = toggleRecentSessions;
  // v0.6.27 §3.94：会话管理入口从左栏标题右侧进入，复用既有的 openSessModal（能力不新增、不丢失）。
  const sideSessMgr = $('#sideNavSessMgr');
  if (sideSessMgr) sideSessMgr.onclick = openSessModal;
  // §3.96：抽屉开关现在在顶栏（#sideNavRailBtn），仍走同一个 toggleSideNav。
  const rail = $('#sideNavRailBtn');
  if (rail) rail.onclick = toggleSideNav;
  const ws = $('#sideNavWs');
  if (ws) ws.addEventListener('change', () => {
    const main = $('#wsSel');
    if (!main) return;
    main.value = ws.value;
    main.dispatchEvent(new Event('change'));
  });
  const wsIcon = $('#sideNavWsIcon');
  if (wsIcon) wsIcon.onclick = () => {
    const main = $('#wsSel');
    if (!main) return;
    try { main.focus(); } catch {}
    try { if (typeof main.showPicker === 'function') { main.showPicker(); return; } } catch {}
    try { main.click(); } catch {}
  };
  syncSideNavWorkspace();
  const recentN = renderSideNavSessions($('#sideNavSessions'), sessionsGroupedCache, currentSession, pickSessionFromSideNav);
  updateRecentCount(recentN);
  syncRecentCollapsed(recentCollapsed);
  applySideNavLayout();
}
// ==== /v0.6.24 §3.88 ====



function newAiMsg(ts){ const el=document.createElement('div'); el.className='msg-ai'; const t=msgTimeText(ts); if(t){ const m=document.createElement('div'); m.className='msg-time'; m.textContent=t; el.appendChild(m); } chatEl.appendChild(el); scrollBottom(); return el; }
// v2 M2 §4.3：助手正文不再整段 innerHTML 重建（审计 M-1 的 O(n²)）——正文拆成「文本分段」，
// 已完成的分段冻结，流式只重渲染**最后一个**（活跃）分段；工具行按事件顺序插在分段之间。
function aiContent(msg){
  const c=msg._activeContent;
  if(c && c.parentNode===msg) return c;
  const d=document.createElement('div'); d.className='content'; d._segRaw='';
  msg.appendChild(d);
  msg._mdSegs=msg._mdSegs||[]; msg._mdSegs.push(d);
  msg._activeContent=d;
  // §3.73 的「本轮轨迹摘要行」永远收在消息末尾：新建分段后把它挪回最后，
  // 否则流式过程中它会夹在工具行与后续正文之间（截图上会「凭空出现在中间」）。
  if(msg._traceRow && msg._traceRow.parentNode===msg) msg.appendChild(msg._traceRow);
  return d;
}
/** 冻结当前文本分段（工具行/回合收尾时调用）：只对这一个分段做一次完整 Markdown 渲染。 */
function freezeAiContent(msg){
  const c=msg&&msg._activeContent; if(!c) return;
  c.innerHTML=renderMarkdown(c._segRaw||'');
  c.dataset.frozen='1';
  if(!String(c._segRaw||'').trim() && !c.innerHTML.trim()) c.remove();
  msg._activeContent=null;
}
// v2 M2 §4.3：思考过程收成一行「▸ 思考过程 · 12s」，**默认折叠**（旧实现流式时强制展开）。
function addReasoning(msg){
  const d=document.createElement('details'); d.className='reasoning';
  d.innerHTML='<summary><span class="r-chev" aria-hidden="true">▸</span><span>思考过程</span><span class="think-meta" data-think-meta></span></summary><div class="body"></div>';
  msg.appendChild(d);
  return d.querySelector('.body');
}

// v0.8.1｜应用模式的引用汇总：正文结束后把 appCitation 帧汇总成「参考：<title> — <url>」，
// 最多 5 条（按 url/标题去重）；沿用既有 msg-sys 容器，不新增 UI 块。关闭态永不调用。
function renderAppCitations(msg, list, scrollFn){
  if(!Array.isArray(list)||!list.length) return;
  const seen=new Set(); const uniq=[];
  for(const c of list){ const k=String((c&&(c.url||c.title))||''); if(!k||seen.has(k)) continue; seen.add(k); uniq.push(c); if(uniq.length>=5) break; }
  if(!uniq.length||!msg) return;
  const d=document.createElement('div'); d.className='msg-sys';
  d.textContent='参考：'+uniq.map(c=>[c.title,c.url].filter(Boolean).join(' — ')).join('；');
  msg.appendChild(d);
  try{ scrollFn&&scrollFn(); }catch{}
}

// UI v2 §13.1：用户消息的气泡里同时记下**Markdown 源文本**（`_mdSource`）——「复制」复制的是它，
// 不是渲染后的 DOM；hover 才出现的工具条由 attachUserBar 挂上（不占常驻空间）。
function addUser(text, ts, source){
  const el=document.createElement('div'); el.className='msg-user';
  el._mdSource = String(source === undefined || source === null ? text : source);
  const t=msgTimeText(ts); el.innerHTML='<div class="bubble">'+esc(text)+(t?'<span class="msg-time">'+esc(t)+'</span>':'')+'</div>';
  // ui-sessions 会把本函数抽成独立脚本执行（不带其余模块）：工具条不可用时静默跳过
  if (typeof attachUserBar === 'function') attachUserBar(el);
  chatEl.appendChild(el); renderEmptyState(); scrollBottom(); return el;
}

const runningTools = new Map();
// P1-1 工具时间线（v0.6.19 §3.70）保留为**右栏轨迹详情**的渲染原语（toolStepNode/paintToolStep）；
// v2 M2 §4.1 起对话流里每轮内联的是「一行一条的工具行」（下面这组），不再挂整块时间线卡。
//
// 工具行规格（DESIGN-UI-v2 §4.1）：[状态点] 工具名(mono) 参数摘要(单行省略) 时长 ▸
//   三态：ok 绿点 / fail 红点 + 行底 tint-err / timeout 橙点；
//   成功默认折叠、失败默认展开错误首行；展开后输出等宽、最高 480px、内部滚动；
//   展开态按「轮次:seq」记到本会话（openTraceTools，与右栏轨迹详情共用同一份展开记忆）。
//   事件字段与去重逻辑不改：仍吃同一份 toolStart/tool/toolDenied 事件与 msg._traj。
function toolRowState(ev, done){
  if(!done) return 'live';
  const r=(ev&&ev.result)||{};
  if(r && (r.timedOut===true || /超时|timeout/i.test(String(r.error||'')))) return 'timeout';
  return (r.ok===false)||(ev&&ev.denied) ? 'fail' : 'ok';
}
function toolsHostOf(msg){
  if(!msg) return null;
  if(msg._toolsHost && msg._toolsHost.parentNode===msg) return msg._toolsHost;
  const box=document.createElement('div');
  box.className='tools'; box.setAttribute('aria-label','工具调用');
  msg.appendChild(box);
  msg._toolsHost=box;
  return box;
}
function toolRowKey(msg, seq){ return String((msg&&msg._round)||0)+':'+String(seq); }
function buildToolRow(msg, step, state){
  const key=toolRowKey(msg, step.seq);
  const wrap=document.createElement('details');
  wrap.className='trow trow-'+state;
  wrap.dataset.seq=String(step.seq==null?'':step.seq);
  const sum=document.createElement('summary');
  const dot=document.createElement('span'); dot.className='t-dot'; dot.setAttribute('aria-hidden','true');
  const name=document.createElement('span'); name.className='t-name';
  const args=document.createElement('span'); args.className='t-args';
  const dur=document.createElement('span'); dur.className='t-dur';
  const chev=document.createElement('span'); chev.className='t-chev'; chev.setAttribute('aria-hidden','true'); chev.textContent='▸';
  for(const n of [dot, name, args, dur, chev]) sum.appendChild(n);
  const out=document.createElement('pre'); out.className='tout'; out.hidden=true;
  wrap.appendChild(sum); wrap.appendChild(out);
  wrap.open = state==='fail' || openTraceTools.has(key); // 失败默认展开错误首行；其余按本会话记忆
  if(wrap.open) openTraceTools.add(key);
  wrap.addEventListener('toggle', ()=>{ if(wrap.open) openTraceTools.add(key); else openTraceTools.delete(key); });
  return { el: wrap, name, args, dur, out };
}
function paintToolRow(row, step, state, fullText){
  if(!row) return;
  row.el.className='trow trow-'+state;
  row.name.textContent=step.name;
  row.args.textContent=step.args||'';
  row.dur.textContent=state==='live' ? '执行中…' : (step.dur||'');
  const text=String(fullText==null?'':fullText);
  row.out.textContent=text;
  row.out.hidden=text==='';
  row.el.title=step.name+(step.args?(' · '+step.args):'')+(state==='live'?'（执行中…）':'');
}
/** 取（或创建）这一轮消息的工具行表；同一 seq 复用同一行（开始/完成不换节点，不跳位）。 */
function toolRowFor(msg, ev, step, state){
  msg._toolRows=msg._toolRows||new Map();
  let row=msg._toolRows.get(ev.seq);
  if(!row){
    row=buildToolRow(msg, step, state);
    toolsHostOf(msg).appendChild(row.el);
    msg._toolRows.set(ev.seq, row);
  }
  return row;
}
function renderToolStartEvent(ev){
  traceToolStarted(activeAiMsg, ev);
  const msg=activeAiMsg; if(!msg||!ev) return;
  // 工具开始 = 当前文本分段到此为止：冻结它，后续正文另起一段（保持事件先后顺序）。
  freezeAiContent(msg);
  const step=toolStepView(ev, false);
  paintToolRow(toolRowFor(msg, ev, step, 'live'), step, 'live', '');
  scrollBottom();
}
function renderToolEvent(ev){
  traceToolFinished(activeAiMsg, ev);
  const msg=activeAiMsg; if(!msg||!ev) return;
  const step=toolStepView(ev, true);
  const state=toolRowState(ev, true);
  const row=toolRowFor(msg, ev, step, state);
  paintToolRow(row, step, state, (step.output && step.output.full) ? step.output.full : step.result);
  if(state==='fail'||state==='timeout'){ row.el.open=true; openTraceTools.add(toolRowKey(msg, ev.seq)); }
  scrollBottom();
}
function renderToolDeniedEvent(ev){
  traceToolDenied(activeAiMsg, ev);
  const msg=activeAiMsg; if(!msg||!ev) return;
  const fake={ seq: ev.seq, name: ev.name, args: ev.args, denied: ev.reason||'未授权', result: { ok: false, error: ev.reason||'未授权' } };
  const step=toolStepView(fake, true);
  const row=toolRowFor(msg, ev, step, 'fail');
  paintToolRow(row, step, 'fail', String(ev.reason||'未授权'));
  row.el.open=true; openTraceTools.add(toolRowKey(msg, ev.seq));
  scrollBottom();
}
function renderTodos(todos,msg){
  const ul=document.createElement('ul'); ul.className='todo';
  for(const t of todos){ const li=document.createElement('li'); li.className=t.status==='completed'?'done':t.status==='in_progress'?'doing':''; li.innerHTML=(t.status==='completed'?'✓ ':'○ ')+esc(t.content); ul.appendChild(li); }
  msg.appendChild(ul);
}
// —— 错误卡：三段式（纯函数；smoke §148 直接 eval 这段做行为断言） ——
// 上游原文保留换行（<pre> + white-space:pre-wrap），默认折叠只显示首行摘要；
// 处置建议独立成一行（.err-hint，white-space:pre-line），与原文明分；长错误可一键复制。
// 三段式的纯计算已搬到 viewmodel.js（errCardParts）；errCardHtml 只做字符串拼装。
function errCardHtml(text){
  const p=errCardParts(text);
  const summary=p.head.length>120?p.head.slice(0,120)+'…':p.head;
  return '<div class="err-head"><span class="err-summary">'+esc(summary)+'</span><span class="tag">'+esc(p.tag)+'</span>'
    +'<button class="err-toggle" aria-expanded="false">展开原文</button></div>'
    +(p.hint?'<p class="err-hint">'+esc(p.hint)+'</p>':'')
    +'<div class="err-raw" hidden><pre>'+esc(p.raw)+'</pre></div>'
    +'<div class="err-foot"><button class="err-copy">复制</button></div>';
}
function copyToClipboard(text){
  const t=String(text||'');
  const fallback=()=>{ try{ const ta=document.createElement('textarea'); ta.value=t; ta.className='u-offscreen'; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); }catch{} };
  if(navigator.clipboard?.writeText) return navigator.clipboard.writeText(t).catch(fallback);
  fallback(); return Promise.resolve();
}
function renderErrCard(text, opts){
  const d=document.createElement('div'); d.className='err-card'; d.innerHTML=errCardHtml(text);
  const raw=d.querySelector('.err-raw'); const toggle=d.querySelector('.err-toggle');
  if(toggle&&raw) toggle.onclick=()=>{ const open=raw.hidden; raw.hidden=!open; toggle.setAttribute('aria-expanded',String(open)); toggle.textContent=open?'收起原文':'展开原文'; };
  const cp=d.querySelector('.err-copy');
  if(cp) cp.onclick=()=>{ copyToClipboard(raw&&raw.querySelector('pre')?raw.querySelector('pre').textContent:'').then(()=>{ cp.textContent='已复制'; setTimeout(()=>{cp.textContent='复制';},1200); }); };
  insertBeforeActiveMsg(d); scrollBottom();
}
function isFoldableError(text){
  const t=String(text||'');
  return /^\s*(?:⚠|✖)/.test(t) && (t.includes('\n') || t.length>160) && !/已停止本轮|停止请求已被服务端确认/.test(t);
}
function renderBanner(ev){
  const text=String(ev.text||ev.title||'');
  // 长错误走上图的三段式卡；普通横幅（已停止/已保存/预设提示…）保持原样，不制造"满屏都是错误"
  if(isFoldableError(text)){ renderErrCard(text, ev); return; }
  const d=document.createElement('div'); d.className='banner'+(ev.warn?' banner-warn':''); d.textContent=text;
  // v0.13.0 U3-3：模型回落 banner 的「恢复原模型」动作。回落 banner 是既有 banner（文案由
  // app-mode-run.js 固定为「本轮已从 X 切换」），这里从同一文案里取原模型，不新增 SSE 协议字段；
  // 普通 banner（无回落文案 / 桩 DOM）完全不进这里，既有行为与单测形状不变。
  const fbMatch = ev.action==='restoreModel' ? null : text.match(/已从\s+([^\s；;]+)\s+切换/);
  const restoreModel = String(ev.restoreModel || (fbMatch && fbMatch[1]) || '');
  if(restoreModel && typeof d.appendChild==='function'){
    const act=document.createElement('button');
    act.type='button'; act.className='banner-act';
    act.textContent='恢复原模型 '+restoreModel;
    act.onclick=()=>{
      Promise.resolve(setModelEverywhere(restoreModel)).then(
        ()=>renderBanner({text:'✓ 已恢复原模型 '+restoreModel+'（应用模式下次发送时仍会按能力回落）。'}),
        ()=>renderBanner({text:'⚠ 恢复原模型失败：请到 设置 › 模型与端点 手动选择 '+restoreModel, warn:true})
      );
    };
    d.appendChild(act);
  }
  // v0.13.0 U1-5：横幅挂到 #chat 之外的 #bannerSlot —— 不再占 #chat 子节点，无 Key 的欢迎条
  // 不会再把空态（三张示例卡 + 模型/工作空间 chip，要求 chatEl.children.length===0）挡掉。
  // 无槽位的旧 DOM/桩环境退回原路径（error 卡仍留在消息流里，跟当前轮上下文绑定）。
  const slot=$('#bannerSlot');
  if(slot){ slot.appendChild(d); } else { insertBeforeActiveMsg(d); }
  scrollBottom();
}
/** 清空横幅区（与 chatEl.innerHTML='' 的会话边界同步调用，避免上一会话的提示串台）。 */
function clearBanners(){ const slot=$('#bannerSlot'); if(slot) slot.innerHTML=''; }
// 工具卡/横幅/代码块统一插到「本轮 AI 消息」之前：结论与交付物永远位于消息最底部
function insertBeforeActiveMsg(el){ if(activeAiMsg && activeAiMsg.parentNode){ chatEl.insertBefore(el, activeAiMsg); } else { chatEl.appendChild(el); } }

// P0-2 内联权限确认（v0.6.18 §3.68）：**不再用 .modal-mask 全屏遮罩**。
// 卡片插在对话流里（普通文档流），输入区 / 附件 / 停止按钮 / 滚动全程可用；
// 三档动作：本次放行 / 拒绝 / 始终允许本会话。停止仍优先于 120s 超时：
// dismissAskModals() 以 aborted=true 落定，**不** POST /api/permission（服务端已按拒绝收尾）。
const ASK_UI_TIMEOUT_MS = 120000;
const sessionAllowedAsks = new Set(); // 会话级 allow：键 = 确认问题原文（工具 + 参数）
const askQueue = []; // 同一轮多个确认串行展示（只有队首可点，不再叠加遮罩）
let activeAsk = null;

// —— 内联权限确认：判据（纯函数；smoke §148 直接 eval 这段做行为断言） ——
function askSignature(ev){ return String((ev&&ev.question)||'').trim(); }
function askAnswerPlan(answer){
  if(answer==='always') return {post:'y', remember:true};
  if(answer==='allow'||answer==='y'||answer===true) return {post:'y', remember:false};
  return {post:'n', remember:false}; // deny / Esc / 超时：一律按拒绝回传
}
// v2 M2 §4.2 内联确认卡（非模态）：标题行（工具名 + 剩余倒计时）→ 命令块 → 风险说明 + 三键 + Esc 提示。
// 协议与语义一个字没改：仍是 SSE ask 事件的同一张卡、POST /api/permission 的同一组参数、
// 120s 超时=拒绝、停止优先（aborted 不 POST）。只重排了呈现。
function askCardHtml(ev){
  const q=String((ev&&ev.question)||'');
  // 工具名只用于标题展示：优先事件字段；否则取问题首词（服务端问题形如「bash …」），不参与判据。
  const rawTool=String((ev&&(ev.tool||ev.name||ev.toolName))||'').trim();
  const m=rawTool?null:q.match(/([A-Za-z][A-Za-z0-9_-]{1,31})/);
  const tool=rawTool || (m?m[1]:'');
  const opts=Array.isArray(ev&&ev.options)&&ev.options.length?ev.options:null;
  const acts=opts
    ? opts.map((/** @type {any} */ o)=>'<button type="button" class="perm-ghost" data-a="'+esc(o.value)+'">'+esc(o.label||o.value)+'</button>').join('')+'<button type="button" class="perm-ghost" data-a="deny">拒绝</button>'
    : '<button type="button" class="perm-allow" data-a="allow">本次放行</button>'
      +'<button type="button" class="perm-ghost" data-a="deny">拒绝</button>'
      +'<button type="button" class="perm-ghost" data-a="always">始终允许本会话</button>';
  const risk=opts
    ? '风险：请按上面的选项确认本次操作的范围。'
    : '风险：本次工具调用按当前权限执行一次；「本次放行」只放行这一条，不会记住。';
  return '<div class="perm-head"><span class="perm-ico" aria-hidden="true">⚠</span><span>需要你确认'+(tool?('：<b>'+esc(tool)+'</b>'):'')+'</span>'
      +'<span class="perm-count" data-count>剩余 02:00</span></div>'
    +'<div class="perm-q">'+esc(q)+'</div>'
    +'<div class="perm-acts"><p class="perm-risk">'+esc(risk)+'</p>'
      +'<div class="perm-btns">'+acts+'<span class="perm-esc">Esc = 拒绝 · Y / N / A</span></div></div>'
    +'<div class="perm-note">「始终允许本会话」只对<b>本会话</b>内相同确认（同一工具与参数）自动放行，不写入 config.json；刷新页面或新会话后失效。键盘：y = 本次放行，a = 始终允许本会话，n / Esc = 拒绝。'
      +'<button type="button" class="perm-stop" data-stop="1" title="停止本轮（与运行条/右栏「■ 停止」同一条出口）">■ 停止本轮</button></div>';
}

// —— 内联权限确认：队列与渲染（普通文档流，不遮任何东西） ——
function askModal(ev){
  return new Promise(resolve=>{
    const entry=/** @type {any} */ ({ ev, resolve, settled:false, card:null, timer:null });
    entry.dismiss=()=>settleAsk(entry,'','aborted'); // 停止路径：不问自答，按「拒绝」落定
    askQueue.push(entry);
    mountNextAsk();
  });
}
function settleAsk(entry, answer, kind){
  if(!entry||entry.settled) return;
  entry.settled=true;
  if(entry.timer){ clearInterval(entry.timer); entry.timer=null; }
  const i=askQueue.indexOf(entry); if(i>=0) askQueue.splice(i,1);
  if(entry.card){ try{ entry.card.remove(); }catch{} entry.card=null; }
  if(activeAsk===entry) activeAsk=null;
  const aborted=kind==='aborted'; const timeout=kind==='timeout';
  entry.resolve({ answer: aborted?'':(timeout?'deny':answer), aborted, timeout });
  mountNextAsk();
}
function mountNextAsk(){
  if(activeAsk) return;
  while(askQueue.length){ const e=askQueue.shift(); if(!e.settled){ activeAsk=e; break; } }
  const entry=activeAsk; if(!entry) return;
  const card=document.createElement('div'); card.className='perm-card';
  card.setAttribute('role','group'); card.setAttribute('aria-label','权限确认（不遮挡输入区）');
  card.innerHTML=askCardHtml(entry.ev);
  entry.card=card;
  const count=card.querySelector('[data-count]');
  const startedAt=Date.now();
  const tick=()=>{
    const left=Math.max(0, Math.ceil((ASK_UI_TIMEOUT_MS-(Date.now()-startedAt))/1000));
    if(count) count.textContent=left>0
      ? '剩余 '+String(Math.floor(left/60)).padStart(2,'0')+':'+String(left%60).padStart(2,'0')
      : '已超时（120s），按「拒绝」处理';
    if(left<=0){
      card.classList.add('perm-timeout');
      card.querySelectorAll('button').forEach((/** @type {any} */ b)=>{ b.disabled=true; });
      settleAsk(entry,'deny','timeout');
    }
  };
  tick(); entry.timer=setInterval(tick,1000);
  card.querySelectorAll('[data-a]').forEach((/** @type {any} */ b)=>{ b.onclick=()=>settleAsk(entry,b.dataset.a); });
  const sb=card.querySelector('[data-stop]'); if(sb) sb.onclick=()=>stopTurnFromButton();
  chatEl.appendChild(card); scrollBottom();
}
function dismissAskModals(){
  // 停止优先于权限确认：把挂起/排队的内联确认全部收掉（aborted=true → 不 POST，服务端按拒绝落定），
  // 这样既不会残留可点按钮，也不会让停止等到 120s ask 超时。
  const all=[...askQueue]; if(activeAsk) all.push(activeAsk);
  for(const e of all){ try{ e.dismiss(); }catch{} }
}
// 键盘：y / n 仍可用（焦点不在输入框时），Esc 关卡片并按「拒绝」处理。
document.addEventListener('keydown', (e)=>{
  if(e.isComposing) return;
  const entry=activeAsk; if(!entry) return;
  const tag=String((e.target&&e.target.tagName)||'').toLowerCase();
  const typing=/^(input|textarea|select)$/.test(tag)||Boolean(e.target&&e.target.isContentEditable);
  if(e.key==='Escape'){ e.preventDefault(); settleAsk(entry,'deny','esc'); return; }
  if(typing) return;
  if(e.key==='y'||e.key==='Y'){ e.preventDefault(); settleAsk(entry,'allow'); }
  else if(e.key==='a'||e.key==='A'){ e.preventDefault(); settleAsk(entry,'always'); } // 始终允许本会话
  else if(e.key==='n'||e.key==='N'){ e.preventDefault(); settleAsk(entry,'deny'); }
});

async function handleEvents(stream, onEvent){
  const reader=stream.getReader(); const dec=new TextDecoder(); let buf='';
  for(;;){ const {done,value}=await reader.read(); if(done) break; buf+=dec.decode(value,{stream:true});
    let nl; while((nl=buf.indexOf('\n'))>=0){ const line=buf.slice(0,nl).trim(); buf=buf.slice(nl+1); if(!line.startsWith('data:'))continue; try{ onEvent(JSON.parse(line.slice(5))); }catch{} }
  }
}

// —— 附件（图片 / 文本文件 / 应用模式文档） ——
let attachments=[];
// v0.16.0（U-IMG）：Web 应用模式非图片文档（PDF/Word/PPT）传输上限——与 web/attachments.js 的
// MAX_WEB_DOCUMENT_BYTES / MAX_WEB_ATTACHMENTS_DATAURL 保持一致（浏览器不能 import 服务端校验模块）。
// Web 附件经 JSON base64 随 /api/chat 发送（请求体上限 40MB），故单文档 ≤20MB、全部附件 dataURL ≤36MB；
// 更大的文件请用 CLI `mingdao app --file`（富解析单文件上限 100 MiB）。
const MAX_DOC_BYTES=20*1024*1024;
const MAX_ATTACHMENTS_DATAURL=36*1024*1024;
const attachmentDocuments=()=>attachments.filter((a)=>a&&a.type==='document');
const attachmentDataUrlTotal=()=>{ let n=0; for(const a of attachments){ if(a&&typeof a.dataUrl==='string') n+=a.dataUrl.length; } return n; };
$('#attachBtn').onclick=()=>{ $('#fileInput').click(); };
// v0.8.1｜应用模式开关（联网搜索 / 深度思考 / 阅读链接）：默认关闭，开启态加 .on；
// 点击只改本地状态，send() 时按需往请求体加字段（关闭时请求体与改动前逐字节一致）。
// v0.12.6（MDH-M-001/L-006）：服务端闸门详情（全局配置/实际模型/接收方）缓存于此；激活态同时给
// 颜色（.on + --tint-brand）、文字/图标（🔍 应用模式）与 aria-pressed，不只依赖背景色。
let appModeGateCache=null;
$('#appSearchBtn').onclick=()=>{ const b=$('#appSearchBtn'); if(b.disabled) return; const on=!b.classList.contains('on'); b.classList.toggle('on',on); b.setAttribute('aria-pressed',on?'true':'false'); b.textContent=on?'🔍 应用模式':'🔍'; applyAppModeUI(appModeGateCache?appModeGateCache.enabled===true:true, appModeGateCache); };
$('#fileInput').addEventListener('change', async e=>{
  for(const f of e.target.files||[]){
    if(attachments.length>=MAX_ATTACHMENTS){ uiAlert('最多 '+MAX_ATTACHMENTS+' 个附件'); break; }
    if(f.type.startsWith('image/')){
      if(f.size>MAX_IMAGE_BYTES){ uiAlert(f.name+' 超过 5MB'); continue; }
      if(attachmentDataUrlTotal()+Math.ceil(f.size*4/3)>MAX_ATTACHMENTS_DATAURL){ uiAlert('附件总大小过大（Web 上传上限约 36MB base64）：请减少/缩小附件，或改用 CLI --file'); continue; }
      // v0.15.0（I-03）：选中即插「处理中」占位，大图 base64 转换期间有可见反馈；转换完成替换为正式 chip。
      const item={type:'image',name:f.name,dataUrl:'',pending:true};
      attachments.push(item); renderAttachments();
      const dataUrl=await new Promise(r=>{ const fr=new FileReader(); fr.onload=()=>r(fr.result); fr.readAsDataURL(f); });
      item.dataUrl=dataUrl; item.pending=false; renderAttachments();
    }else if(f.type.startsWith('text/')||/\.(txt|md|json|js|py|log|csv|html|css)$/i.test(f.name)){
      if(f.size>MAX_TEXT_BYTES){ uiAlert(f.name+' 超过 200KB'); continue; }
      const item={type:'text',name:f.name,content:'',pending:true};
      attachments.push(item); renderAttachments();
      const content=await new Promise(r=>{ const fr=new FileReader(); fr.onload=()=>r(fr.result); fr.readAsText(f); });
      item.content=content; item.pending=false; renderAttachments();
    }else if(/\.(pdf|docx?|pptx?)$/i.test(f.name)){
      // v0.16.0（U-IMG）：应用模式非图片文档（PDF/Word/PPT）→ base64 dataURL，由服务端上传 Files API
      // 后以 document(file) 块随本轮发送（与图片同一上传/引用/清理生命周期）。
      if(!$('#appSearchBtn')?.classList.contains('on')){ uiAlert(f.name+'：PDF/Word/PPT 文档仅支持应用模式，请先开启 🔍 应用模式'); continue; }
      if(f.size>MAX_DOC_BYTES){ uiAlert(f.name+' 超过 20MB（Web 附件上限；更大的文件请用 CLI --file，单文件上限 100 MiB）'); continue; }
      if(attachmentDataUrlTotal()+Math.ceil(f.size*4/3)>MAX_ATTACHMENTS_DATAURL){ uiAlert('附件总大小过大（Web 上传上限约 36MB base64）：请减少/缩小附件，或改用 CLI --file'); continue; }
      const item={type:'document',name:f.name,dataUrl:'',pending:true};
      attachments.push(item); renderAttachments();
      const dataUrl=await new Promise(r=>{ const fr=new FileReader(); fr.onload=()=>r(fr.result); fr.readAsDataURL(f); });
      item.dataUrl=dataUrl; item.pending=false; renderAttachments();
    }else{
      uiAlert(f.name+'：暂只支持图片、文本文件，或应用模式的 PDF/Word/PPT 文档');
    }
  }
  e.target.value='';
  renderAttachments();
});
function renderAttachments(){
  const list=$('#attachList'); list.innerHTML='';
  if(!attachments.length){ list.hidden=true; return; }
  list.hidden=false;
  for(let i=0;i<attachments.length;i++){
    const a=attachments[i];
    const chip=document.createElement('span'); chip.className='atchip';
    chip.textContent=(a.type==='image'?'🖼 ':a.type==='document'?'📎 ':'📄 ')+a.name+(a.pending?' · 处理中…':' ✕');
    chip.title=a.pending?'正在读取文件…':'点击移除';
    if(!a.pending) chip.onclick=()=>{ attachments.splice(i,1); renderAttachments(); };
    list.appendChild(chip);
  }
}

// —— 输入队列（v0.6.39）——
// 语义：生成中按 Enter 不再"被吞掉/只弹一句提示"，而是**排队**；本轮结束后自动依次发出。
// 用户中止（■ 停止）时**不排空**——中止的意思是"停下"，此时接着发下一条会违背用户意图。
// 队列本身只有一份（内存），页面刷新即丢：它是"这一刻的输入意图"，不是持久任务。
let queued=[];        // [{id,text}]
let queueSeq=0;

function renderQueue(){
  const strip=$('#queueStrip'); if(!strip) return;
  const items=queueView(queued);
  if(!items.length){ strip.hidden=true; strip.innerHTML=''; return; }
  strip.hidden=false;
  strip.innerHTML='';
  const cap=document.createElement('span'); cap.className='qcap';
  cap.textContent='排队中 '+items.length+' 条（本轮结束后自动发送）';
  strip.appendChild(cap);
  for(const it of items){
    const chip=document.createElement('span'); chip.className='qchip';
    const idx=document.createElement('span'); idx.className='qi'; idx.textContent=it.index+'.';
    const txt=document.createElement('span'); txt.className='qt'; txt.textContent=it.label; txt.title=it.text;
    // 点文本 → 放回输入框编辑（从队列移除，避免"编辑完发两次"）
    txt.onclick=()=>{ const r=dequeueMessage(queued,it.id); queued=r.queue; renderQueue(); input.value=r.removed?r.removed.text:input.value; input.focus(); autosize(); };
    const x=document.createElement('span'); x.className='qx'; x.textContent='✕'; x.title='从队列移除';
    x.onclick=()=>{ queued=dequeueMessage(queued,it.id).queue; renderQueue(); };
    chip.appendChild(idx); chip.appendChild(txt); chip.appendChild(x);
    strip.appendChild(chip);
  }
}

/** 生成中把输入放进队列；返回是否入队成功（空文本/满员时给可读提示）。 */
function enqueueInput(text){
  queueSeq+=1;
  const r=enqueueMessage(queued,text,'q'+queueSeq);
  queued=r.queue;
  if(r.ok){ renderQueue(); return true; }
  if(r.reason==='full'){
    const d=document.createElement('div'); d.className='msg-sys';
    d.innerHTML='⚠ 队列已满（'+QUEUE_MAX+' 条），先发送或删掉几条再添加。';
    chatEl.appendChild(d); scroll();
  }
  return false;
}

/** 本轮结束后排空队列（用 override 文本直接发下一条）。 */
function drainQueue(){
  if(!shouldDrainQueue({queue:queued,generating,aborted:runState.aborted})) return;
  const next=queued[0];
  queued=queued.slice(1);
  renderQueue();
  input.value=next.text; autosize();
  // 让 finally 里的收尾（按钮/状态栏/渲染）先跑完，再开下一轮
  setTimeout(()=>{ try{ send(); }catch(e){ console.error('[MingDao] 队列续发失败',e); } },120);
}

// —— 插话队列（v0.6.40，next-step 车道）——
// 语义：生成中 **Cmd/Ctrl+Enter** → POST /api/steer，服务端在每个 step 边界全量取走，
// 作为新的 user 消息插进**当前轮**——当前任务不会因此结束；与 Enter 的"排队到下一轮"是两条车道。
// 失败（网络/404 已结束/429 满/413 超长）一律回落到排队并明确提示，输入不丢。
let steering=[];      // [{id,text,at}]
let steerSeq=0;

/** 插话 chips：橙色 + ⚡，与蓝色排队 chips 视觉区分。 */
function renderSteer(){
  const strip=$('#steerStrip'); if(!strip) return;
  const items=steerView(steering);
  if(!items.length){ strip.hidden=true; strip.innerHTML=''; return; }
  strip.hidden=false;
  strip.innerHTML='';
  const cap=document.createElement('span'); cap.className='scap';
  cap.textContent='⚡ 插话中 '+items.length+' 条（下一步注入本轮，不结束当前任务；上限 '+STEER_MAX+' 条）';
  strip.appendChild(cap);
  for(const it of items){
    const chip=document.createElement('span'); chip.className='schip';
    const ico=document.createElement('span'); ico.className='si'; ico.textContent=it.icon;
    const txt=document.createElement('span'); txt.className='st'; txt.textContent=it.label; txt.title=it.text;
    // 点文本 → 放回输入框编辑（从插话队列移除，避免"编辑完插两次"）
    txt.onclick=()=>{ const r=dequeueMessage(steering,it.id); steering=r.queue; renderSteer(); input.value=r.removed?r.removed.text:input.value; input.focus(); input.style.height='44px'; input.style.height=Math.min(input.scrollHeight,200)+'px'; };
    const x=document.createElement('span'); x.className='sx'; x.textContent='✕'; x.title='撤销这条插话';
    x.onclick=()=>{ steering=dequeueMessage(steering,it.id).queue; renderSteer(); };
    chip.appendChild(ico); chip.appendChild(txt); chip.appendChild(x);
    strip.appendChild(chip);
  }
}

/** 注入成功后按文本移除本地 chip（服务端 id 与前端 id 不同源，按文本配对最稳）。 */
function dropSteerByText(text){
  const t=String(text||'');
  const idx=steering.findIndex(s=>s.text===t);
  if(idx<0) return false;
  steering=[...steering.slice(0,idx),...steering.slice(idx+1)];
  renderSteer();
  return true;
}

/** 插话失败 → 回落到 next-turn 队列（绝不静默吞掉用户输入）。 */
function fallbackSteer(text,why){
  if(!enqueueInput(text)) return;
  input.value=''; input.style.height='44px';
  const d=document.createElement('div'); d.className='msg-sys';
  d.textContent='⚠ 插话失败（'+why+'），已改为排队：本轮结束后自动发送。';
  chatEl.appendChild(d); scroll();
}

/** 生成中 Cmd/Ctrl+Enter：插话（POST /api/steer）；失败回落排队。 */
async function steerInput(){
  const text=input.value.trim();
  if(!text) return;
  if(!generating||!curTaskId){ fallbackSteer(text,'当前回合尚未建立任务'); return; }
  try{
    const r=await fetch('/api/steer',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({taskId:curTaskId,message:text})});
    const j=await r.json().catch(()=>({}));
    if(!r.ok||!j.ok) throw new Error(j.error||('HTTP '+r.status));
    steerSeq+=1;
    const en=enqueueSteer(steering,text,'s'+steerSeq,Date.now());
    steering=en.steer;
    if(en.ok){ renderSteer(); toast('已注入当前轮'); }
    input.value=''; input.style.height='44px';
    // v2 M2：原 #hintText 文案已删除——可见反馈由插话 chip（#steerStrip，renderSteer 渲染）承担。
  }catch(err){
    fallbackSteer(text,(err&&err.message)||'网络错误');
  }
}

/** 本轮收尾：服务端没来得及注入的插话转回排队（不能因为回合结束就丢掉用户已经写下的内容）。 */
function settleSteering(){
  if(!steering.length) return;
  const left=steering; steering=[]; renderSteer();
  let moved=0;
  for(const s of left){
    const r=enqueueMessage(queued,s.text,'q'+(queueSeq+=1));
    if(!r.ok) break;
    queued=r.queue; moved+=1;
  }
  const dropped=left.length-moved;
  if(moved) renderQueue();
  const d=document.createElement('div'); d.className='msg-sys';
  d.textContent=moved
    ? '⚠ 本轮结束前插话未及注入，已转为排队：'+moved+' 条'+(dropped?'（另有 '+dropped+' 条因排队已满未保留）':'')
    : '⚠ 插话未能注入，且排队已满：'+dropped+' 条未保留。';
  chatEl.appendChild(d); scroll();
}

// ==== v0.13.2 U4-2：SSE 断线恢复（指数退避 + 按 event seq 重放 /api/events + 会话快照判定）====
// 读 server.js 后的真实约束：`GET /api/events?file=&after=` 读的是**会话事件日志**（event seq，跨轮单调；
// 响应带 `seqKind:'event'`），不是 SSE 帧的 streamSeq（每 task 从 1 重来）；事件里只有 message.append 的
// **整条消息**，没有逐字 delta，也没有「续传同一 task 的流」端点。因此这里做**补偿恢复**而不是伪装续流：
//   ① 失败/提前 EOF → 指数退避（400ms×2，封顶 8s，最多 5 次）；
//   ② 每次重试按 event 游标读 `/api/events?after=<seq>`（更新游标到 lastSeq）并取 `/api/session` 快照；
//   ③ recoveryVerdict 判定：快照已含本轮 assistant 正文且事件里没有丢失的工具步 → 已恢复（用快照正文补齐）；
//      有 tool.start 丢失 / 到上限仍没有本轮正文 → 可能缺少中间步骤；
//   ④ token 仍由顶层 fetch 包装统一加 `X-MingDao-Token` 头——这里的 URL 只有 file/after，绝不带 token。
// 依赖注入（sleep/fetchFn/onState）让 test/ui-u4.js 用假时钟直接跑本函数真实源码。
async function recoverStreamAfterDrop(opts){
  const o=opts||{};
  const maxAttempts=Math.max(1, Math.floor(Number(o.maxAttempts)||RECONNECT_MAX_ATTEMPTS));
  const sleep=typeof o.sleep==='function'?o.sleep:((ms)=>new Promise((r)=>setTimeout(r,ms)));
  const fetchFn=typeof o.fetchFn==='function'?o.fetchFn:((u)=>fetch(u));
  let cursor=Math.max(0, Math.floor(Number(o.afterEventSeq)||0));
  let lastEvents=[];
  let snapshot=null;
  let lostSteps=0;
  for(let attempt=1; attempt<=maxAttempts; attempt+=1){
    if(typeof o.onState==='function') o.onState('reconnecting', attempt);
    await sleep(reconnectDelay(attempt));
    let events=[];
    if(o.file){
      try{
        const er=await fetchFn('/api/events?file='+encodeURIComponent(o.file)+'&after='+cursor);
        if(er&&er.ok){ const ej=await er.json(); if(ej&&Array.isArray(ej.events)){ events=ej.events; lastEvents=events; cursor=Math.max(cursor, Number(ej.lastSeq)||0); } }
      }catch{}
    }
    snapshot=null;
    if(o.file){
      try{
        const sr=await fetchFn('/api/session?file='+encodeURIComponent(o.file));
        if(sr&&sr.ok) snapshot=await sr.json();
      }catch{}
    }
    const verdict=recoveryVerdict({ events, snapshotMessages: snapshot&&snapshot.messages, userText:o.userText, rawText:o.rawText, since:o.since, attempt, maxAttempts });
    lostSteps=Math.max(lostSteps, Number(verdict.lostSteps)||0);
    if(verdict.state==='recovered') return { state:'recovered', eventCursor:cursor, events:lastEvents, snapshot, lostSteps, attempts:attempt };
    if(verdict.state==='gap') return { state:'gap', eventCursor:cursor, events:lastEvents, snapshot, lostSteps, attempts:attempt };
  }
  return { state:'gap', eventCursor:cursor, events:lastEvents, snapshot, lostSteps, attempts:maxAttempts };
}
// ==== /U4-2 ====

async function send(){
  const text=input.value.trim();
  console.log('[MingDao] send 点击：generating=' + generating + ' text=' + text.length + ' attachments=' + attachments.length);
  if(generating){
    // v0.6.39：生成中继续输入 → **入队**（本轮结束后自动发送），不再只弹一句"仍在执行"。
    // 队列条在输入框上方：点文本回填编辑、点 ✕ 删除；用户中止时不排空（见 drainQueue/aborted）。
    if(enqueueInput(text)){
      input.value=''; input.style.height='44px';
      // v2 M2：原 #hintText 文案已删除——可见反馈由排队 chip（#queueStrip，renderQueue 渲染）承担。
    }
    return;
  }
  if(!text && !attachments.length) return;
  // v0.6.41（§1.1 B1）：**流游标** streamSeq——每个 task（每轮 SSE 流）都从 1 重新编号，
  // 所以每轮 send() 从 0 起算、首帧必须是 1。
  // 注意：`/api/session.lastEventSeq` 是**会话事件日志**游标（跨轮单调），与流序号是两套编号域，
  // 绝不能拿来初始化 streamSeq——否则同一会话第二轮首帧 seq=1 会被判成"旧帧"、整轮不渲染。
  // 事件日志游标（eventSeq）留给 B2 的事件派生/重放，B1 不消费。
  let streamSeq = 0;
  const turnCtrl=new AbortController();
  turnAbortCtrl=turnCtrl; // 模块级引用：停止的兜底路径要能断开本轮 SSE（服务端 res.on('close') 同样会收尾）
  // v0.13.2 H-07：本轮归属在发起时冻结（不可变 turnContext，见下方 createTurnContext）。
  // 之后请求 / 恢复 / done 回写都只读它，不再重新读全局 currentSession。
  const turnSession=currentSession, turnViewEpoch=viewEpoch;
  // 回合看门狗（无活动超时，非总时长——审计：此前 120s 定时炸弹误杀长时间健康生成，
  // 如模型持续输出大文件代码时到点被掐断：write 参数截断 + 「响应超时已中断」）：
  // 每收到一个 SSE 事件即重置；ask 权限等待期间暂停计时（用户思考不设限），
  // 回复后的下一个事件自动重新武装。仅当 120 秒内真正没有任何事件（挂死）才强制中断。
  // §138：看门狗与主按钮走**同一个**停止出口 stopTurn()（单源）——此前两处各写一份 fetch，
  // 改一处漏一处（例如"解除挂起的权限确认"只补在按钮上）。
  let watchdog=null; let killedByWatchdog=false;
  const disarm=()=>{ if(watchdog){ clearTimeout(watchdog); watchdog=null; } };
  const arm=()=>{ disarm(); watchdog=setTimeout(()=>{
    killedByWatchdog=true;
    try{ turnCtrl.abort(); }catch{}
    stopTurn(curTaskId).catch(()=>{});
  },120000); };
  arm();
  // M-08 / v0.14.0（M-11）：应用模式附件闸门放在清空输入/附件之前（不阻断图片：图片由服务端
  // 上传 Files API 后以 document 块随本轮发送，见 app-mode-run.js / app-files.js）。
  const appModeOn=!!$('#appSearchBtn')?.classList.contains('on');
  if(appModeOn){
    const attachGate=appModeAttachmentGate(attachments);
    if(!attachGate.ok){ renderBanner({text:'⚠ '+attachGate.error, warn:true}); return; }
  }
  if(!appModeOn&&attachmentDocuments().length){ renderBanner({text:'⚠ 非图片文档（PDF/Word/PPT）仅支持应用模式：请先开启 🔍 应用模式后重试。', warn:true}); return; }
  input.value=''; input.style.height='44px';
  const sentAttachments=attachments;
  attachments=[]; renderAttachments();
  const userDisplay = text||(sentAttachments.map(a=>(a.type==='image'?'🖼 ':a.type==='document'?'📎 ':'📄 ')+a.name).join(' '));
  addUser(userDisplay, new Date().toISOString(), text||userDisplay);
  const msg=newAiMsg(new Date().toISOString()); let content=aiContent(msg); let raw='';
  // v0.13.2 H-07：不可变 turnContext = {session, msg, abortController} + 视图代次。
  // 所有 SSE 帧只更新它（msg 节点 / 本轮归属）；请求体也从此处取 file。
  const turn=createTurnContext({session:turnSession, msg, abortController:turnCtrl, viewEpoch:turnViewEpoch});
  const payload={message:text,file:turn.session};
  // v0.4.0 Agent Preset：选择器选中的预设随本轮发送（服务端按会话应用一次）
  const presetVal=$('#presetSel')?.value;
  if(presetVal) payload.preset=presetVal;
  // v0.6.12（用户实测：选了「自动」仍被按只读跑）：**权限模式必须随本轮请求显式带上**。
  // 此前 permSel 只走 applyConfig→POST /api/config 把 permission 写进 config.json，chat 请求体里
  // 从不带 permission —— 服务端因此分不清"用户此刻选了 auto"与"config.json 里躺着 auto"，
  // 预设（如 local-audit 声明 permission=readonly）便会静默压过用户的选择：每调用一次非只读工具
  // 都弹「只读模式将拦截 …」。服务端优先级：显式选择 > 预设 > config.json（server.js 的
  // resolveTurnPermission）。config.json 的对象形态（allow/deny）由服务端保留，这里只发 mode。
  const permVal=$('#permSel')?.value;
  if(permVal) payload.permission=permVal;
  // 带上文开关：勾选后系统提示注入最近会话日志（默认不注入——新会话全新开始，避免串到历史会话上下文）
  if($('#journalChk')?.checked) payload.withJournal=true;
  // v0.8.1｜应用模式（服务端执行搜索/阅读，一轮只 1 次请求）：**仅开启时**带这三个字段——
  // 关闭时请求体与改动前逐字节一致（默认关闭）。think 沿用既有「思考模式」下拉的当前档位。
  if(appModeOn){
    payload.appMode=true;
    payload.search=true;
    payload.think=($('#reasoningSel')?.value||'off')!=='off';
    // v0.12.1：latest_reminder 的 platform 只接受 App/Web。桌面壳 = App（CLI 也是 App），浏览器 = Web。
    // 只在应用模式带——关闭时请求体与改动前逐字节一致（项目既有约定）。
    payload.platform=(window.__MDH_DESKTOP__&&window.__MDH_DESKTOP__.isDesktop)?'App':'Web';
  }
  if(sentAttachments.length) payload.attachments=sentAttachments;
  activeAiMsg=msg; msg._traj=[]; msg._steps=0; msg._round=++turnSeq; msg._startedAt=Date.now(); msg._endedAt=null; pendingSubagent=null; curSteps=0; curWorkT0=Date.now();
  // P0-1：本轮开始 → 运行状态条归零（上一轮的费用/首帧/工具数不许泄漏到本轮；上下文基数保留）
  runState.rawPhase='发请求（等首帧）'; runState.phase='等首帧'; runState.aborted=false; runState.outcome=''; runState.recovery='';
  runState.turnStartMs=Date.now();
  runState.ttftMs=null; runState.tokensPerSec=null; runState.toolCalls=0; runState.contentChars=0;
  runState.contextApprox=true; runState.contextUsed=lastBudgetUsed; runState.contextTotal=ctxLimit;
  runState.cost=''; runState.costBreakdown=null; runState.usageUnknown=false; runState.detail=''; runState.turnModel='';
  renderWorkStatus();
  let reason=null; let taskId=null;
  // v0.8.1｜应用模式：本轮收到的引用（appCitation），正文结束后汇总渲染（最多 5 条）。
  const citations=[];
  // 等待输出时的可见状态：脉动「正在思考…」（每轮生成重新显示）
  const think=document.createElement('div'); think.className='think'; think.textContent='💭 正在思考…'; msg.appendChild(think);
  const showThink=()=>{ if(!think.parentNode) msg.appendChild(think); };
  // 工作指示：提示栏实时显示已工作时长与执行步数，让用户时刻感受到智能体在干活
  // v2 M2：原 #hint / #hintText 一行提示已删除（快捷键提示移入输入框 placeholder 与 ⌘/ 快捷键表）；
  // 这里只剩本轮计时器（驱动运行条「已用时长」）。#journalChk 仍在输入区，读 .checked 的语义不变。
  let stepsCount=0; const workT0=Date.now();
  // v2 M2 §4.4：原来这 1s 的定时器只喂 #hint 文案（已删）。现在同一个定时器只驱动运行条的
  // 「已用时长」走秒 + 右栏用时，不新增任何网络轮询（renderWorkStatus 只读 runState）。
  runState.turnStartMs=workT0; runState.lastTurnMs=null;
  const hintTimer=setInterval(()=>{ renderWorkStatus(); },1000);
  generating=true; setBtn(); // 本地在途状态（前置 DOM 段完成后才置位，异常不影响按钮）
  renderWorkStatus(); // U1-3：置位 generating 后立刻刷一次，读屏 announcer 才能播「本轮开始」
  const scroller=document.querySelector('main');
  // v0.13.2 U4-4：统一走模块级 scrollBottom（跟随底部才滚；用户上滚后不抢滚并点亮「有新内容 ↓」胶囊）。
  const scroll=()=>{ scrollBottom(); };
  let pending=false;
  // v0.13.2 U4-3：流式渲染节流——rAF 之上再按 STREAM_RENDER_MIN_MS（80ms）节流，避免每帧重建 Markdown；
  // 同一时刻最多一个待画帧（pending/paintTimer），最后一次增量由 finally 的 freezeAiContent 全量落定。
  let paintTimer=null, rafPending=false, lastPaintAt=0;
  const paintActive=()=>{
    rafPending=false; paintTimer=null; pending=false; lastPaintAt=Date.now();
    const seg=msg._activeContent; if(!seg) return; // 收尾已冻结（_activeContent=null）→ 不再重画
    content=seg; seg.innerHTML=renderMarkdown(seg._segRaw||''); scroll();
  };
  const update=()=>{
    pending=true;
    if(rafPending||paintTimer) return;
    const wait=streamPaintDelay(lastPaintAt, Date.now(), STREAM_RENDER_MIN_MS);
    const schedule=()=>{ rafPending=true; requestAnimationFrame(paintActive); };
    if(wait<=0) schedule(); else paintTimer=setTimeout(()=>{ paintTimer=null; schedule(); }, wait);
  };
  // v2 M2 §4.3：思考过程默认折叠——onActivity 只收掉「思考中」脉动并定格时长，**不再**强制展开/收起
  // （用户自己点的展开态保持，不被流式事件打断）。
  const onActivity=()=>{ if(think.parentNode) think.remove(); if(reason&&reason.parentElement){ const det=reason.parentElement; det.querySelector('summary').classList.remove('live'); const meta=det.querySelector('[data-think-meta]'); if(meta){ const ms=Math.max(0,(msg._reasonEnd||Date.now())-(msg._reasonStart||Date.now())); meta.textContent=fmtDur(ms); } } };
  updateTasksPanel();
  // 权限确认应答（§138）：弹窗返回 {answer, aborted}——`aborted=true` 表示这条确认是被「停止」
  // 解除的（服务端已按「拒绝」落定），此时**不再**回 POST /api/permission：回了只会拿到 409，
  // 而那正是此前"点了允许却什么都没发生"的静默失败形态。
  // P0-2：内联卡片的应答出口（会话级 allow 也在这里生效）。返回的 answer 已归一化成 y/n：
  //   allow→y；deny/Esc/超时→n；always→y 并写入 sessionAllowedAsks（同一确认后续不再弹卡）。
  const postAskAnswer=(ev,answer)=>fetch('/api/permission',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:ev.id,answer,taskId:ev.taskId||taskId})})
    // 「无活动看门狗」在 ask 等待期间是停掉的：无论应答成功与否都要重新武装（与修前一致），
    // 否则一次应答失败就会让本轮的挂死失去最后一道超时保护
    .then(r=>{ arm(); if(!r.ok) throw new Error('HTTP '+r.status); })
    .catch(err=>{ const d=document.createElement('div'); d.className='errline'; d.textContent='✖ 权限应答没能送达服务端（'+((err&&err.message)||'网络错误')+'）——请重新发送上一条消息；服务端在 120 秒无应答后会按「拒绝」处理。'; msg.appendChild(d); scroll(); });
  const handleAskEvent=(ev)=>{
    const key=askSignature(ev);
    // 「始终允许本会话」= 会话级 allow：同一确认不再弹卡，直接按「本次放行」回传。
    // 作用域只在本页面/本会话内（不写 config.json）；刷新或新会话后自然失效。
    if(sessionAllowedAsks.has(key)){
      renderBanner({text:'✓ 已按「始终允许本会话」自动放行：'+String(ev.question||'').slice(0,80)});
      return postAskAnswer(ev,'y');
    }
    askModal(ev).then(res=>{
      if(res.aborted) return; // 停止优先于超时/应答：服务端已按拒绝落定，不能再回 POST（只会 409）
      const plan=askAnswerPlan(res.answer);
      if(plan.remember) sessionAllowedAsks.add(key);
      if(res.timeout) renderBanner({text:'⚠ 权限确认等待超时（120s），本次操作已按「拒绝」处理。',warn:true});
      return postAskAnswer(ev, plan.post);
    });
  };
  // —— v0.6.41（§1.1 B1）：跳号 → 整窗重取（resync） ——
  // 与 DSH 的 resync() 同语义：漏帧不逐帧续接，整窗重取会话快照。
  //   ① incomingSeq > streamSeq+1 → 暂停逐帧渲染（不把缺口当连续）；
  //   ② 有会话文件 → loadSession 整窗重渲染（本轮已丢的增量不补，最终状态以快照为准）；
  //      没有会话文件（新会话首轮，服务端还没落盘）→ 不重建，只留可见提示；
  //   ③ 成功后把流游标推进到"触发跳号的那一帧"（该帧与缺口由快照代表），再按 seq 去重重放暂存帧；
  //   ④ 重取失败 / 无处可重取 → 在对话流里插可见 msg-sys，绝不静默丢弃。
  // 事件重放（/api/events）不在 B1：它返回的是会话事件而非 SSE 帧，投影是 B2 的活。
  let resyncing = false;
  let resyncGiveUp = false;
  let resyncInFlight = null;
  let resyncAttempts = 0;
  const pausedFrames = [];
  /** @type {(ev:any)=>void} 每帧分派器（重取成功后要按 seq 重放暂存帧，故需同一入口） */
  let onEvent = () => {};
  /**
   * @param {number} gap 缺了多少条
   * @param {number} atSeq 触发跳号的那一帧的 streamSeq（快照代表到它为止）
   */
  const beginResync = (gap, atSeq) => {
    if (resyncing || resyncGiveUp) return;
    // 连续两次都补不回来就停手：避免与仍在到达的流互相对打，也避免每帧打一次网络。
    if (resyncAttempts >= 2) { resyncGiveUp = true; return; }
    resyncAttempts += 1;
    resyncing = true;
    resyncInFlight = (async () => {
      const plan = resyncPlan({ gap, hasSession: !!turn.session });
      let taken = false;
      try {
        if (plan.mode === 'snapshot') {
          // 复用「加载会话」的唯一实现：既有的消息加载/工作空间/检查点提示逻辑不另写一套。
          const j = await loadSession(turn.session);
          if (j && j.ok !== false && Array.isArray(j.messages)) {
            // 快照重渲染会清空 chatEl；把在途的流式消息接回窗口末尾，后续帧仍写得进来。
            if (msg.parentNode !== chatEl) chatEl.appendChild(msg);
            taken = true;
          }
          // 注：j.lastEventSeq 是事件日志游标，与 streamSeq 无关——B1 不拿它当流游标。
        }
      } catch { taken = false; }
      if (!taken) {
        resyncGiveUp = true;
        resyncing = false;
        pausedFrames.length = 0;
        // 已经警告，但**不把后续帧也丢掉**：把游标推进到 atSeq，让 atSeq+1 起继续渲染，
        // 用户至少能看到本轮剩余的进展（缺口本身无法补，错误已可见）。
        streamSeq = Math.max(streamSeq, Number(atSeq) || streamSeq);
        const d = document.createElement('div');
        d.className = 'msg-sys';
        d.textContent = '⚠ 事件流中断且重取失败，请刷新页面';
        chatEl.appendChild(d);
        scroll();
        return;
      }
      resyncing = false;
      resyncAttempts = 0; // 成功一次就清零：只有"连续两次补不回来"才停手
      // 快照代表到 atSeq 为止的窗口：流游标推进到 atSeq，后续帧从 atSeq+1 继续。
      streamSeq = Math.max(streamSeq, Number(atSeq) || streamSeq);
      const banner = seqBanner({ gap });
      if (banner) {
        const d = document.createElement('div');
        d.className = 'msg-sys';
        d.textContent = banner;
        chatEl.appendChild(d);
        scroll();
      }
      const frames = pausedFrames.splice(0);
      for (const ev of frames) onEvent(ev);
    })().catch(() => { resyncing = false; });
  };
  // U4-2：流正常结束的标志。既没有 done 也没有 error（提前 EOF / 网络断）→ 进入恢复流程。
  let sawDone=false, sawError=false;
  /**
   * U4-2 断流恢复出口：指数退避重连 → 按 event seq 读 /api/events → 取会话快照判定 →
   * 写运行条 recovery 状态（reconnecting / recovered / gap）与对话流提示。返回是否补齐了正文。
   */
  const recoverTurn = async () => {
    runState.recovery='reconnecting'; runState.outcome='';
    renderWorkStatus();
    let rec=null;
    try{
      rec=await recoverStreamAfterDrop({
        file: turn.session||null,
        afterEventSeq: eventCursor,
        userText: text||userDisplay,
        rawText: raw,
        since: workT0,
        onState: (state)=>{ if(state==='reconnecting'){ runState.recovery='reconnecting'; renderWorkStatus(); } },
      });
    }catch{ rec=null; }
    const nextCursor=Number(rec&&rec.eventCursor);
    if(Number.isFinite(nextCursor)&&nextCursor>eventCursor) eventCursor=nextCursor;
    if(rec&&rec.state==='recovered'){
      const msgs=(rec.snapshot&&Array.isArray(rec.snapshot.messages))?rec.snapshot.messages:[];
      const last=msgs.length?msgs[msgs.length-1]:null;
      if(last&&last.role==='assistant'&&typeof last.content==='string'){
        // 注意：快照正文是**一次性**的恢复渲染（不是每帧流式），变量名不用 raw——既有守卫
        // 「流式不得再整段重建 raw 分词后的 Markdown」（smoke §165）钉的是每帧重建的旧 O(n²) 形态。
        const fullText=last.content;
        raw=fullText;
        // 用快照里的完整正文替换本轮已流出的文本分段（工具行/思考保留；正文只留一份，不重复）。
        for(const c of [...msg.querySelectorAll('.content')]) c.remove();
        msg._activeContent=null; msg._mdSegs=[];
        const seg=aiContent(msg); seg._segRaw=fullText; content=seg;
        seg.innerHTML=renderMarkdown(fullText);
        runState.contentChars=fullText.length;
      }
      runState.recovery='recovered'; runState.aborted=false; runState.outcome='done';
      const d=document.createElement('div'); d.className='msg-sys';
      d.textContent='✓ 已恢复：本轮回复已按会话事件重放补齐（event seq → '+eventCursor+'）'+((rec.lostSteps||0)>0?'；重连期间有 '+(rec.lostSteps||0)+' 个工具步骤无法重放，可能缺少中间步骤。':'');
      msg.appendChild(d); scroll();
      return true;
    }
    runState.recovery='gap'; runState.aborted=false; runState.outcome='error';
    const d=document.createElement('div'); d.className='msg-sys';
    d.textContent='⚠ 连接中断：已按会话事件重放重试 '+((rec&&rec.attempts)||0)+' 次仍未能补齐'+((rec&&rec.lostSteps)>0?'（事件里出现 '+(rec.lostSteps||0)+' 个已执行的工具步骤）':'')+'——可能缺少中间步骤。已保留本轮已收到的内容；可发送「继续」从检查点续跑。';
    msg.appendChild(d); scroll();
    return false;
  };
  try{
    const resp=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:turnCtrl.signal});
    if(!resp.ok){ const j=await resp.json().catch(()=>({})); onActivity(); msg.innerHTML='<div class="errline">'+esc(j.error||('HTTP '+resp.status))+'</div>'; updateTasksPanel(); return; }
    onEvent = ev => {
      if(ev.type==='done') sawDone=true;
      if(ev.type==='error') sawError=true;
      if(ev.taskId){ taskId=ev.taskId; curTaskId=taskId; } // 质检 L1：主停止按钮只断本任务（重取计划要用它）
      // v0.13.2 H-07：本轮视图已被切走 → 晚到的流式帧只推进游标并记日志，不写 DOM、不改全局状态
      // （不再走 seq 闸门/整窗重取——那会把旧会话重新渲染进当前视图）。
      // done 晚到单列：只允许"用户已切回原会话"时更新文件名/列表（正文服务端已先落盘），不渲染正文。
      if(!turnViewIsCurrent(turn,{viewEpoch})){
        if(ev.type==='done'){
          const latePlan=turnDonePlan(turn, ev.session, {currentSession, viewEpoch});
          if(latePlan.render && latePlan.session && latePlan.session!==currentSession){
            currentSession=latePlan.session; refreshSessions(); updateTasksPanel();
          }
          console.log('[MingDao] H-07 done 晚到：本轮会话 '+String(turn.session||'(新对话)')+' 已不在当前视图，不渲染、不改当前会话');
        } else {
          if(ev?.streamSeq!=null) streamSeq=Math.max(streamSeq, Number(ev.streamSeq)||0);
          console.log('[MingDao] H-07 晚到帧已忽略（视图已切走）：'+String(ev.type));
        }
        return;
      }
      // v0.6.41（§1.1 B1）：每帧先过序号闸门，再决定是否走业务分派。
      // 重取期间不判连续性（基线马上要换），先攒着，成功后再按 streamSeq 去重放行。
      if (resyncing) { pausedFrames.push(ev); return; }
      const gate = seqContinuity({ lastSeq: streamSeq, incomingSeq: ev?.streamSeq });
      if (gate.action === 'accept') streamSeq = Number(ev.streamSeq);
      else if (gate.action === 'resync') { beginResync(gate.gap, ev.streamSeq); return; }
      // 重复/乱序旧帧：只跳过这一帧；**无 streamSeq 帧不在这里返回**，业务照常处理（旧服务端兼容）。
      else if (ev?.streamSeq != null) return;
      // v0.8.1｜应用模式帧的字段兼容：appFrameOf 产出 `text` 字段（Agent 路径历史帧用 `delta`）。
      // 在入口归一成既有字段，正文/思考的分支一行不改（不复制第二套渲染）。
      if((ev.type==='text'||ev.type==='reasoning')&&ev.delta==null&&ev.text!=null) ev.delta=ev.text;
      if(ev.type==='ask') disarm(); else arm(); // 有活动→重置；权限等待→暂停计时
      if(ev.type==='progress'){ const p=ev.seconds||0; if(ev.phase) curPhase=String(ev.phase); curTools=Number(ev.steps)||0; curTasks=Number(ev.tasks)||0; showThink();
        // P0-1：同一个 runState 同时喂状态条六字段与悬浮详情（服务端 progress ≈1s 一次，无新增轮询）
        applyRunProgress(runState, ev, lastBudgetUsed);
        // v0.6.13（A）：本地模型场景把「在等首帧 / 在解码 / 在等哪个工具 / TTFT / tok/s / 0 次工具调用」直接摆在状态行上——
        // 真机实测的痛点是"跑了几小时，界面上什么都看不出来"。0 次工具调用必须显式显示为 0，不能省略。
        const bits=[];
        bits.push('模型请求 '+(ev.modelRounds||0)+' 轮');
        bits.push('工具调用 '+(ev.toolCalls||0)+' 次');
        if(ev.ttftMs!=null) bits.push('首帧 '+(ev.ttftMs/1000).toFixed(1)+'s');
        if(ev.tokensPerSec!=null) bits.push('≈'+Number(ev.tokensPerSec).toFixed(1)+' tok/s');
        if(ev.contentChars) bits.push('正文 '+ev.contentChars+' 字');
        if(ev.pendingTool) bits.push('等待工具 '+ev.pendingTool.name+' 已 '+Math.round((ev.pendingTool.ms||0)/1000)+'s');
        // v0.6.13（问题 3）：等 `task` 子代理时把**子代理自己的进度**摆出来——
        // 真机现场界面/日志只有"等待工具 task 已 620s"，与"卡死 620s"完全同形。
        if(ev.subagent) bits.push('子 Agent'+(ev.subagent.label?'「'+ev.subagent.label+'」':'')+'已跑 '+(ev.subagent.modelRounds||0)+' 轮 / '+(ev.subagent.toolCalls||0)+' 次工具调用'+(ev.subagent.ms!=null?'（最后进展 '+Math.round(ev.subagent.ms/1000)+'s 前）':''));
        // v0.6.15（§3.59）：本地端点串行化必须在界面上看得见（真机内存压力来自父回合 + 子代理并发）
        if(ev.localQueue) bits.push('本地端点已串行化（防内存压力）：等待 '+(ev.localQueue.active||0)+' 个在途请求、并发上限 '+(ev.localQueue.limit||1));
        if(ev.stalled) bits.push('已判定无进展，正在中止');
        runState.detail=bits.join(' · ');
        think.textContent='💭 正在工作 '+Math.floor(p/60)+' 分 '+Math.round(p%60)+' 秒 · 第 '+msg._steps+' 回合 · '+curPhase+' · '+bits.join(' · ')+'…';
        renderWorkStatus();
        // §3.73：子代理运行中随既有 progress.subagent 实时更新右侧/末尾那一行（不新增轮询）。
        if (ev.subagent && pendingSubagent) pendingSubagent = mergeSubagentProgress(pendingSubagent, ev.subagent);
        updateTraceSummary(activeAiMsg);
        if (ev.subagent) renderSubagentSections(); }
      if(ev.type==='text'){ curPhase='模型输出中'; runState.rawPhase='解码中（收到增量）'; runState.phase='解码中'; runState.contentChars=raw.length; onActivity(); const seg=aiContent(msg); content=seg; seg._segRaw=(seg._segRaw||'')+ev.delta; raw+=ev.delta; update(); }
      else if(ev.type==='reasoning'){
        // v2 M2 §4.3：一行「▸ 思考过程 · 12s」，默认折叠；时长 = 首个/最近一个 reasoning 增量的间隔。
        if(!reason){ reason=addReasoning(msg); reason.dataset.full=''; msg._reasonStart=Date.now(); }
        msg._reasonEnd=Date.now();
        const det=reason.parentElement;
        det.querySelector('summary').classList.add('live');
        const meta=det.querySelector('[data-think-meta]');
        if(meta) meta.textContent=fmtDur(Math.max(0, msg._reasonEnd-msg._reasonStart));
        reason.dataset.full+=ev.delta; const full=reason.dataset.full;
        reason.textContent=(full.length>9000?full.slice(-9000)+'\n…（思考内容较长，仅显示末尾；已 '+full.length+' 字符）':full);
        reason.scrollTop=reason.scrollHeight; scroll(); }
      // v0.8.1｜应用模式三帧（搜索 / 阅读 / 引用）：都沿用既有 msg-sys 容器，不新造 UI 块。
      else if(ev.type==='appSearch'){ onActivity(); showThink();
        const qs=Array.isArray(ev.queries)?ev.queries.filter(Boolean).map(String):[];
        const n=Array.isArray(ev.results)?ev.results.length:0;
        const d=document.createElement('div'); d.className='msg-sys';
        d.textContent='🔍 搜索：'+(qs.length?qs.join('、'):'（无关键词）')+(n?' · '+n+' 条':'');
        // 搜索/阅读发生在正文之前：插在当前正文分段之前，读起来才是「先搜索、再回答」。
        const ref=msg._activeContent; if(ref&&ref.parentNode===msg) msg.insertBefore(d,ref); else msg.appendChild(d); scroll(); }
      else if(ev.type==='appFetch'){ onActivity(); showThink();
        const d=document.createElement('div'); d.className='msg-sys';
        d.textContent='📄 阅读：'+String(ev.url||ev.title||'');
        const ref=msg._activeContent; if(ref&&ref.parentNode===msg) msg.insertBefore(d,ref); else msg.appendChild(d); scroll(); }
      else if(ev.type==='appCitation'){ const title=String(ev.title||''), url=String(ev.url||''); if(title||url) citations.push({title,url}); }
      else if(ev.type==='appTitle'){ /* 服务端会话标题：只用于改名（done 后 refreshSessions 刷新），正文不渲染 */ }
      // v0.8.2（T02）：安全拒答是**撤回**终态——清空本轮已经流出的正文/思考缓冲与 DOM，
      // 只留一条固定拒答提示（服务端 message 优先；缺省用与 src/app-protocol.js 同款的固定文案）。
      // 只动本轮这条 AI 消息，不动任何历史消息（只增不删的例外仅限"被撤回的本轮内容"）。
      else if(ev.type==='appRefusal'){ onActivity();
        raw=''; if(msg._activeContent){ msg._activeContent._segRaw=''; msg._activeContent.innerHTML=''; }
        if(reason&&reason.parentElement) reason.parentElement.remove();
        reason=null;
        citations.length=0;
        runState.contentChars=0;
        const d=document.createElement('div'); d.className='msg-sys';
        d.textContent=String(ev.message||'DeepSeek 安全策略已拒答并撤回了这次生成：本轮已产出的正文不再显示，也不会写入会话。请修改问题或材料后重试（本次调用不计为成功）。');
        msg.appendChild(d); scroll(); }
      else if(ev.type==='turnStart'){ stepsCount+=1; curSteps+=1; msg._steps=curSteps; curPhase='模型推理中'; runState.rawPhase='发请求（等首帧）'; runState.phase='等首帧'; msg._traj.push({kind:'turn', t:Date.now()}); showThink(); think.textContent='💭 第 '+msg._steps+' 回合：模型推理中…'; renderWorkStatus(); scroll(); }
      else if(ev.type==='turnEnd'){ curPhase='回合完成，进入下一回合'; showThink(); think.textContent='⏸ 第 '+msg._steps+' 回合完成（累计 '+(ev.toolSteps||0)+' 工具步）· 进入下一回合…'; renderWorkStatus(); }
      else if(ev.type==='toolStart'){ stepsCount+=1; curSteps+=1; curPhase=ev.name==='task'?'子 Agent 执行中':'执行工具中'; runState.rawPhase=curPhase; runState.phase='执行工具'; msg._steps=curSteps; msg._traj.push({kind:'tool', seq:ev.seq, name:ev.name, args:ev.args, t:Date.now(), done:false}); onActivity(); update(); renderToolStartEvent(ev); renderWorkStatus(); }
      else if(ev.type==='code'){ onActivity(); const pre=document.createElement('pre'); pre.innerHTML='<code>'+highlight(ev.code,ev.lang)+'</code>'; insertBeforeActiveMsg(pre); scroll(); }
      else if(ev.type==='tool'){ onActivity(); update(); runningTools.delete(ev.seq); const tj=msg._traj.find(x=>x.kind==='tool'&&x.seq===ev.seq); if(tj){ tj.done=true; tj.result=ev.result; tj.durationMs=ev.durationMs; } renderToolEvent(ev); }
      else if(ev.type==='toolDenied'){ onActivity(); const tj=msg._traj.find(x=>x.kind==='tool'&&x.seq===ev.seq); if(tj){ tj.done=true; tj.denied=ev.reason||'未授权'; } renderToolDeniedEvent(ev); scroll(); }
      else if(ev.type==='banner'){ renderBanner(ev); }
      else if(ev.type==='steer'){
        // v0.6.40：queued 是 POST 即时应答（同页 steerInput 已反馈，不重复插行）；
        // injected 才是 agent 真正把它作为 user 消息喂进当前回合——在对话流里留痕。
        if(ev.queued!==true){ const st=String(ev.text||''); dropSteerByText(st);
          const d=document.createElement('div'); d.className='msg-sys'; d.textContent='↳ 已插入本轮：'+st.slice(0,60);
          chatEl.appendChild(d); scroll(); }
      }
      else if(ev.type==='ask'){ runState.rawPhase='等待权限确认'; runState.phase='执行工具'; update(); renderWorkStatus(); handleAskEvent(ev); }
      else if(ev.type==='usage'){ onActivity();
        // v0.13.0 U3-4：上游缺 usage（prompt / completion 都缺失或为 0）→ 费用「未知」，绝不显示 ≈¥0。
        const usageObj=(ev.usage&&typeof ev.usage==='object')?ev.usage:{};
        const usageKnown=Number(usageObj.prompt_tokens)>0||Number(usageObj.completion_tokens)>0;
        runState.usageUnknown=!usageKnown;
        runState.costBreakdown=null;
        runState.cost=usageKnown?String(ev.cost||''):'未知';
        // P1-4：本**轮**实际用到的模型（服务端 usage.modelName）——不是"当前选择"的猜测。
        if(ev.modelName){ runState.turnModel=String(ev.modelName); const ce=modelsCache.find((m)=>m&&(m.id||m.name)===runState.turnModel); runState.modelLabel=ce?String(ce.label||ce.id||ce.modelName||ce.name||''):runState.modelLabel; }
        renderWorkStatus(); const u=document.createElement('div'); u.className='usage'+(usageKnown?'':' usage-unknown');
        u.textContent=''+ev.modelName+' · '+(usageKnown?('↑'+usageObj.prompt_tokens+' ↓'+usageObj.completion_tokens+' tokens'):'用量未知（上游未返回 usage）')+' · '+((ev.durationMs||0)/1000).toFixed(1)+'s'+(usageKnown?String(ev.cost||''):' · 费用未知');
        const uref=msg._activeContent; if(uref&&uref.parentNode===msg) msg.insertBefore(u,uref); else msg.appendChild(u); scroll(); }
      else if(ev.type==='error'){ console.log('[MingDao] error 事件：' + ev.message); onActivity();
        // §138 Bug C：服务端已按超时把这条确认作废（pendingAsk 清空），前端若继续挂着那个弹窗，
        // 用户再点「允许」只会拿到 409 且毫无提示，弹窗还会一个个叠起来（界面"像卡住"）。
        // 这里把作废的确认收掉：该确认已经死了，界面上不该再留一个能点的假弹窗。
        if(/权限确认超时/.test(String(ev.message||''))) dismissAskModals();
        if(isFoldableError(ev.message)){ renderErrCard(String(ev.message), {warn:true}); }
        else { const d=document.createElement('div'); d.className='errline'; d.textContent=ev.message; msg.appendChild(d); scroll(); } }
      else if(ev.type==='done'){
        // v0.6.13（问题 4）：把**结局**写进控制台。桌面壳的日志就是渲染进程的 console（转存到
        // ~/Library/Application Support/mingdao-desktop/logs/mingdao.log），此前那里只有
        // 「回合收尾：generating=false，按钮恢复发送」——同一时刻内核写的是 `status=stalled`，
        // 事后取证完全对不上（真机 2026-10-09T03:13:16 两条日志并列就是证据）。
        const endStatus=ev.stalled?(ev.stallCause==='inherited'?'stalled(父回合整轮无进展)':'stalled(长时间无进展)'):ev.aborted?'aborted':(ev.truncated?'capped':'done');
        console.log('[MingDao] done 事件：session=' + ev.session + ' status=' + endStatus + ' durationMs=' + (ev.durationMs||0));
        onActivity();
        // v0.13.0 U3-4/U3-5：done 帧带回 costBreakdown / costComplete → 本轮费用与六项明细（缺价/未知 ≠ ¥0）。
        // 应用模式没有 usage 事件，只有 done.usage + done.costBreakdown；旧路径/Agent 路径没有 breakdown 时不动已有金额。
        if(ev.costBreakdown&&typeof ev.costBreakdown==='object'){
          const cb=ev.costBreakdown;
          const complete=ev.costComplete===true||cb.complete===true;
          const amts=(cb.amounts&&typeof cb.amounts==='object')?cb.amounts:{};
          const anyKnown=Object.keys(amts).some((k)=>typeof amts[k]==='number'&&Number.isFinite(amts[k]));
          runState.costBreakdown=cb;
          runState.usageUnknown=!complete;
          runState.cost=complete&&typeof cb.total==='number'?('≈¥'+cb.total.toFixed(4)):(anyKnown?'部分费用未知':'未知');
        } else if(ev.usageUnknown===true||ev.costComplete===false){
          runState.usageUnknown=true;
          runState.cost='未知';
        } else if(runState.cost===''&&ev.usage&&typeof ev.usage==='object'&&!(Number(ev.usage.prompt_tokens)>0||Number(ev.usage.completion_tokens)>0)){
          // 应用模式 done 无 breakdown（旧服务端）或没有 usage 事件：缺 usage → 未知（不显示 ¥0）。
          runState.usageUnknown=true;
          runState.cost='未知';
        }
        if(ev.model) runState.turnModel=String(ev.model);
        if(ev.budget){ const b=ev.budget; lastBudgetUsed=Number(b.used)||0; runState.contextUsed=Math.max(0,Number(b.used)||0); runState.contextTotal=Number(b.total)||runState.contextTotal; runState.contextApprox=false; }
        // P0-1：结局写进状态条——stalled/aborted 必须显示「已中止」，不得回落成「空闲」冒充正常完成
        runState.aborted=Boolean(ev.stalled||ev.aborted);
        runState.outcome=runState.aborted?'aborted':'done';
        runState.rawPhase=runState.aborted?'已中止':'空闲';
        runState.phase=runState.aborted?'已中止':'空闲';
        if(ev.durationMs!=null) runState.lastTurnMs=Math.max(0,Number(ev.durationMs)||0);
        renderWorkStatus();
        // UI v2 §13.3：右栏「交付物」的唯一数据源（既有 ev.stats.deliverables，不改 SSE 协议）
        recordDeliverables(ev.stats&&ev.stats.deliverables);
        // v0.12.1（真机反馈）：聊天里的交付物卡此前只是路径列表，用户以为「打开所在文件夹/另存为」没做。
        // 现在与右栏共用同一套操作（预览 / ⋯ 菜单），真正做到「两个入口、一套行为」。
        renderDeliverCard(ev.stats&&ev.stats.deliverables, msg);
        // v0.6.13（问题 4）：stalled 必须**用户可见**，而且与 capped/aborted 区分开（复用既有 done.note 渲染）。
        // 内核已发了一条同文案的告警 banner（服务端 `if (r.stalled) send({type:'banner'…})`），
        // 这里再在消息下方留一条——用户滚动回看时不必去翻日志才知道"这轮为什么停了"。
        if(ev.stalled){ const d=document.createElement('div'); d.className='errline u-warn'; d.textContent='⏹ 本轮因长时间无进展已中止（不是步数上限 capped、也不是你点的停止 aborted）——'+(ev.note||'详情见上方告警条。'); msg.appendChild(d); }
        else if(ev.note){ const d=document.createElement('div'); d.className='errline u-warn'; d.textContent=ev.note; msg.appendChild(d); }
        // §13.1：首条用户消息编辑重发时 keep=0 → 会话被截成空文件；服务端 /api/chat 对「空会话」
        // 按新会话处理（`if (loaded.messages.length) session = loaded`，协议不改），于是会另建一个
        // 会话文件。这里把「重发产生的新会话名」记到 resendTracker 上，撤销时才能精确清理它。
        if(resendTracker && resendTracker.strayFile === null && ev.session && ev.session !== resendTracker.file) resendTracker.strayFile = String(ev.session);
        // v0.13.2 H-07：done 只回写**本轮上下文**的会话名（turnDonePlan 单源判定）。
        // 旧轮 done 晚到、当前视图已是别的会话 → 不改全局 currentSession（此前消息写错会话的根因）。
        const donePlan=turnDonePlan(turn, ev.session, {currentSession, viewEpoch});
        if(!donePlan.render){ console.log('[MingDao] H-07 done 已忽略（视图已切走）'); return; }
        currentSession=donePlan.session; update(); refreshSessions(); updateTasksPanel(); }
    };
    await handleEvents(resp.body, onEvent);
    if (resyncInFlight) await resyncInFlight.catch(() => {});
    // U4-2：既没有 done 也没有 error 就 EOF（提前断流）→ 退避重连 + 事件重放补偿（不直接说「连接中断」）。
    if(!sawDone && !sawError && !runState.aborted && !killedByWatchdog) await recoverTurn();
  }catch(e){ onActivity(); // 诊断（v0.4.2 network error 排查）：静默中断此前无任何日志，无法区分
    // 「手点停止 / 看门狗 / fetch 流静默断裂」。v0.4.3 修：第二参改 JSON 字符串——Electron 日志
    // 对对象只会落 [object Object]，异常细节丢失。
    const diag = { name: e && e.name, message: e && e.message, err: String(e), taskId, rawLen: raw.length, steps: stepsCount, elapsedS: Math.round((Date.now() - workT0) / 1000) };
    console.error('[MingDao] chat 流异常 ' + JSON.stringify(diag));
    const abortedByUser=(e&&e.name==='AbortError')||killedByWatchdog||runState.aborted;
    if(!abortedByUser && !sawError && !sawDone){
      // U4-2：fetch 失败/流异常 → 先指数退避重连 + 按 event seq 重放；补不齐才落「连接中断」提示。
      const recovered=await recoverTurn();
      if(!recovered){
        const d=document.createElement('div'); d.className='errline';
        d.textContent='连接中断，本轮未完成。已执行的工作已保存检查点——直接发送「继续」即可从断点续跑（' + Math.round((Date.now() - workT0) / 1000) + 's · ' + stepsCount + ' 步）。';
        msg.appendChild(d); scroll();
      }
    } else if(!sawDone){
      if((e&&e.name==='AbortError')||killedByWatchdog) runState.aborted=true;
      else runState.outcome='error'; // U1-3：非中止的流异常 → 读屏播「本轮失败」（不是「完成」）
      const d=document.createElement('div'); d.className='errline';
      // 统一 catch 文案（v0.4.3）：非用户中断/看门狗时，无论有无 e.message 都优先给「可续跑」的友好提示，
      // 具体错误形态已进日志（fetch failed 等不再绕开续跑提示）。
      d.textContent=(e&&e.name==='AbortError')?(killedByWatchdog?'响应超时已中断（120 秒无任何响应），请重试':'已中断'):('连接中断，本轮未完成。已执行的工作已保存检查点——直接发送「继续」即可从断点续跑（' + Math.round((Date.now() - workT0) / 1000) + 's · ' + stepsCount + ' 步）。');
      msg.appendChild(d); scroll();
    } }
  finally{ clearInterval(hintTimer); if(paintTimer){ clearTimeout(paintTimer); paintTimer=null; } disarm(); clearTimeout(stopFallbackTimer); stopFallbackTimer=null; stopping=false; turnAbortCtrl=null; generating=false; setBtn(); curTaskId=null; curPhase='模型推理中'; console.log('[MingDao] 回合收尾：generating=false，按钮恢复发送'); if(runState.lastTurnMs==null) runState.lastTurnMs=Math.max(0, Date.now()-workT0); pending=false; msg._endedAt=Date.now(); finalizePendingSubagent(msg); freezeAiContent(msg); renderAppCitations(msg, citations, scroll); attachTrajMeta(msg); renderTracePanels(); activeAiMsg=null; curWorkT0=0; if(!runState.aborted){ runState.rawPhase='空闲'; runState.phase='空闲'; } else { runState.rawPhase='已中止'; runState.phase='已中止'; } if(runState.aborted) runState.outcome='aborted'; else if(!runState.outcome) runState.outcome='done'; renderWorkStatus(); scroll(); updateTasksPanel(); settleSteering(); drainQueue(); }
}

let curTaskId=null; // 本轮 SSE 任务 id（质检 L1：主停止按钮只断本任务，不再误伤其他 tab）
let turnAbortCtrl=null; // 本轮 /api/chat 的 AbortController（停止的兜底路径：断开 SSE → 服务端 res.on('close') 收尾）
let stopping=false; // 「停止中…」在途（按钮即时反馈 + 防连点）
let stopFallbackTimer=null; // 停止已发出但流迟迟不收尾时的兜底计时器

/**
 * 停止的**唯一出口**（§138 单源）：主停止按钮 / 回合看门狗 / 任务面板「中断」三处都走这里，
 * 服务端只有 `POST /api/abort` 一条路。
 * 返回 {ok, why}：ok=true 表示服务端**确认**了中断（stopped 或 releasedAsk > 0），
 * 而不是"请求发出去了"——修前这里一律 `.catch(()=>{})`，失败与成功在界面上完全同形（静默无响应）。
 * @param {string|null} taskId
 */
async function stopTurn(taskId){
  try{
    const r=await fetch('/api/abort',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(taskId?{taskId}:{})});
    const j=await r.json().catch(()=>({}));
    if(!r.ok) return {ok:false, why:'HTTP '+r.status+(j&&j.error?('：'+j.error):'')};
    const n=Number(j.stopped||0)+Number(j.releasedAsk||0);
    if(n>0) return {ok:true, stopped:Number(j.stopped||0), releasedAsk:Number(j.releasedAsk||0)};
    if(j.found===false) return {ok:false, why:'该任务已结束（服务端没有这个任务）', gone:true};
    if(j.status&&j.status!=='running') return {ok:false, why:'该任务已结束（'+j.status+'）', gone:true};
    return {ok:false, why:'服务端未确认中断（可能中断路径没生效）'};
  }catch(e){ return {ok:false, why:'停止请求没能送达服务端（'+((e&&e.message)||'网络错误')+'）'}; }
}

/**
 * 主按钮的停止：**立刻**进入「停止中…」→ 真正调用停止 → 失败必须说出来。
 * 等待权限确认期间同样可用：先把挂起的确认弹窗收掉（服务端会同步按「拒绝」落定），
 * 否则遮罩继续盖住界面，用户点什么都"没反应"。
 */
async function stopTurnFromButton(){
  if(stopping) return;
  runState.aborted=true; runState.rawPhase='已中止'; runState.phase='已中止';
  stopping=true; setBtn(); renderWorkStatus();
  dismissAskModals();
  let res=null;
  for(let i=0;i<3 && !(res&&(res.ok||res.gone));i++){
    res=await stopTurn(curTaskId);
    if(!(res&&res.ok)) await new Promise(r=>setTimeout(r,400));
  }
  if(res&&res.ok){
    renderBanner({text:'■ 已停止本轮'+(res.releasedAsk?'（含挂起的权限确认，按「拒绝」处理）':'')+'…'});
    // 兜底：服务端确认了中断，但若 8 秒内流仍未收尾，直接断开本轮 SSE。
    // 服务端 res.on('close') 走的是同一套收尾（置 aborted + 解除挂起确认），这是第二条真实路径。
    clearTimeout(stopFallbackTimer);
    stopFallbackTimer=setTimeout(()=>{
      if(!generating) return;
      try{ turnAbortCtrl?.abort(); }catch{}
      renderBanner({text:'⚠ 停止请求已被服务端确认，但本轮连接仍未收尾——已强制断开连接。', warn:true});
    },8000);
    return;
  }
  stopping=false; setBtn(); renderWorkStatus();
  renderBanner({text:'⚠ 停止失败：'+((res&&res.why)||'未知原因')+'。可再点一次「■ 停止」。', warn:true});
}

/**
 * v0.13.2 H-07：等本轮真正收尾（finally 把 generating 置 false）。轮询 40ms，不新增网络请求。
 * @param {number} [maxMs]
 * @returns {Promise<boolean>} true=已收尾；false=超时仍在生成
 */
async function waitForTurnIdle(maxMs){
  const limit=Number(maxMs)>0?Number(maxMs):12000;
  const t0=Date.now();
  while(generating && Date.now()-t0<limit){
    await new Promise((r)=>setTimeout(r,40));
  }
  return !generating;
}

let switchGuardBusy=false;
/**
 * v0.13.2 H-07：生成中切换 / 新建会话的**唯一**守卫。
 * 返回 true=可以切（生成中则已确认「停止并切换」→ abort → 等回合收尾）；false=不切。
 * 绝不无确认地切走；用户取消或仍在停止（无法确认已停）时保持原视图，避免 A/B 两轮串写。
 */
async function guardSessionSwitch(){
  if(switchGuardBusy) return false;
  const d=switchGuardDecision({generating, stopping});
  if(d.action==='switch') return true;
  if(d.action==='blocked'){ renderBanner({text:'⚠ '+d.message, warn:true}); return false; }
  switchGuardBusy=true;
  try{
    const ok=await uiConfirm(d.message);
    if(!ok) return false;
    await stopTurnFromButton();
    const idle=await waitForTurnIdle(12000);
    if(!idle){ renderBanner({text:'⚠ 本轮仍在停止中，暂不切换会话；停止完成后请再点一次。', warn:true}); return false; }
    return !generating;
  } finally { switchGuardBusy=false; }
}

// —— 输入框上方工作状态条（P0-1 起由下面的 #runStrip 常驻状态条取代；保留本行作为既有守卫的定位锚点）
// —— 运行状态条：字段口径（纯函数；已搬到 viewmodel.js，smoke 直测 runStripView） ——
// 阶段只有五档（等首帧 / 解码中 / 执行工具 / 已中止 / 空闲）——服务端的 phase 文案更细
// （发请求（等首帧）/ 解码中（收到增量）/ 执行工具 bash / 排队等待本地端点…），这里收敛成用户能一眼读懂的五档。
// runStripView / applyRunProgress / permissionSourceLabel 及六个 fmtRun* 全部在 viewmodel.js。

// —— 运行条渲染（**唯一**刷新出口；原 #workStatus / #statusBar / 顶部活动条三处已收口到这里） ——
// v2 M2 §4.4：对话列顶部 sticky 单行「● 状态 · 阶段 · 已用时长 · 本轮费用 · 上下文 62% · [停止]」。
// 数据来源不变：同一份 runState（SSE progress/usage/done）+ 同一份 runStripView；右栏 renderRunPanel()
// 与它同帧刷新（runPanelView → runStripView），没有第二套计算。没有新增轮询。
function runElapsedMs(){
  if (runState.turnStartMs && generating) return Math.max(0, Date.now() - runState.turnStartMs);
  return runState.lastTurnMs;
}
// U1-3：上一次announcer 快照（跨 renderWorkStatus 调用保存；每秒走秒不改变它 → 不重复播报）。
let runA11yPrev = null;
/** 只把「开始 / 阶段变化 / 停止 / 完成 / 失败 / 中止」写进 visually-hidden 的 #srStatus（视觉运行条不再 live）。 */
function announceRunStatus(view){
  const node=$('#srStatus'); if(!node) return;
  const next=runA11yAnnouncement(runA11yPrev, {
    generating:Boolean(generating), aborted:Boolean(runState.aborted), phase:view.phase,
    stopping:Boolean(stopping), outcome:String(runState.outcome||''),
    recovery:String(runState.recovery||''),
  });
  runA11yPrev=next;
  if(next.text) node.textContent=next.text;
}
function renderWorkStatus(){
  const el=$('#runStrip'); if(!el) return;
  const view=runStripView(runState, generating);
  const set=(id,text)=>{ const n=$(id); if(n) n.textContent=text; };
  // ① 状态（粗档）+ ② 阶段（细档，空闲时不重复显示「空闲」）
  const state=runStatusLabel(runState, generating, stopping);
  set('#rsState', state);
  set('#rsPhase', view.phase);
  const phaseField=el.querySelector('[data-k="phase"]');
  if(phaseField) phaseField.hidden = !generating && state==='空闲';
  // ③ 已用时长 ④ 本轮费用 ⑤ 上下文百分比（精确 token 数留在 title 与右栏）
  set('#rsElapsed', fmtRunElapsed(runElapsedMs()));
  set('#rsCost', view.cost);
  // v0.13.0 U3-4：已确认金额 → 「本轮已确认费用」；未知（未知/部分费用未知）→ 保持「本轮费用」。
  set('#rsCostLabel', runCostLabel(runState.cost));
  const pct=runCtxPercent(runState);
  set('#rsCtxPct', pct==null ? '—' : pct+'%');
  const ctxField=el.querySelector('[data-k="ctx"]');
  if(ctxField) ctxField.title = '上下文占用 '+view.ctx;
  const bar=$('#rsCtxBar'); if(bar) bar.style.width=(pct==null?0:pct)+'%';
  el.classList.toggle('rs-busy', generating && !stopping && view.phase!=='已中止');
  el.classList.toggle('rs-aborted', state==='已中止');
  const detail=[];
  if(runState.detail) detail.push(runState.detail);
  if(runState.permissionMode) detail.push('权限 '+runState.permissionMode+'（来源：'+permissionSourceLabel(runState.permissionSource)+'）');
  const d=$('#rsDetail'); if(d) d.textContent=detail.join(' · ');
  el.setAttribute('aria-label','运行状态：'+state+' · 阶段 '+view.phase+' · 已用 '+fmtRunElapsed(runElapsedMs())
    +' · 本轮费用 '+view.cost+' · 上下文 '+(pct==null?'—':pct+'%'));
  announceRunStatus(view);
  // 停止键：与右栏「■ 停止」同一个出口（stopTurnFromButton → POST /api/abort）
  const stop=$('#rsStop');
  if(stop){ stop.disabled=!generating||stopping; stop.textContent=stopping?'■ 停止中…':'■ 停止'; }
  // 后台任务 chip：保留原「🛠 N 个后台任务运行中 — 点击查看详情」语义，收进同一行（空闲时才显示）
  const bg=$('#rsBg');
  if(bg){
    if(bgRunning>0 && !generating){
      const running=bgTasks.filter((/** @type {any} */ t)=>t.status==='running');
      const latest=running.length?running[running.length-1]:null;
      bg.hidden=false; bg.textContent='🛠 '+bgRunning+' 个后台任务运行中'+(latest?' · '+String(latest.message||'').slice(0,22):'')+' — 点击查看详情';
      bg.onclick=()=>{ activateRailTab('tasks'); }; // §3.82：后台任务 chip 打开右栏「任务」标签
    } else { bg.hidden=true; bg.onclick=null; }
  }
  // P1-4：右栏「本轮运行」与运行条**同源**——renderRunPanel() 内部只走 runPanelView()→runStripView()，
  // 没有第二套计算/第二个数据源。运行条每次刷新（progress/usage/done）右栏随同一帧更新。
  renderRunPanel();
  updateRunEntry();
}

/**
 * v0.13.0 U2-2：顶栏常驻「运行」入口的状态（运行态点 + 后台任务数）。
 * 与运行条同源（generating / runState.aborted / bgRunning）；只写入口，不改任何运行数据。
 */
function updateRunEntry(){
  const b=$('#runEntryBtn');
  const busy=Boolean(generating)&&!stopping;
  const aborted=Boolean(runState.aborted)&&!busy;
  const n=Math.max(0, Number(bgRunning)||0);
  const label=busy?'运行中':aborted?'已中止':'空闲';
  const title='本轮运行（'+label+(n?' · '+n+' 个后台任务':'')+'）：点击'+(runPanelOpen?'收起':'展开')+'轨迹 / 子 Agent / 任务 / 仪表盘';
  if(b){
    b.classList.toggle('is-busy', busy);
    b.classList.toggle('is-aborted', aborted);
    b.setAttribute('aria-expanded', String(Boolean(runPanelOpen)));
    b.title=title;
    b.setAttribute('aria-label','本轮运行（'+label+(n?'，'+n+' 个后台任务':'')+'）');
    const cnt=$('#runEntryCount');
    if(cnt){ cnt.hidden=n<=0; cnt.textContent=n>0?'· '+n:''; }
  }
  const ml=$('#hdrMoreRunLabel'); if(ml) ml.textContent='运行 · '+label;
  const mc=$('#hdrMoreRunCount'); if(mc) mc.textContent=n?'· '+n:'';
}

// ============================================================================
// P1 纯函数（v0.6.19 §3.70；smoke §149 直接 eval 这段做行为断言，不碰 DOM）：
// 工具时间线视图 / 本轮运行面板视图 / 命令面板过滤与构建 / 设置搜索 / 主题 / 断点 /
// 会话设置文案。DOM 渲染在下面各自的小节里，只消费这些结果。
// ============================================================================

// —— 工具时间线 / 轨迹视图（纯函数；已搬到 viewmodel.js，smoke 直测 toolStepView / traceRoundView） ——
// —— 右侧「本轮运行」：六项字段与状态条同源（都从 runStripView 派生） ——
function runPanelView(st, isGenerating) {
  const base = runStripView(st, isGenerating);
  return {
    phase: base.phase,
    ttft: base.ttft,
    tps: base.tps,
    ctx: base.ctx,
    tools: base.tools,
    cost: base.cost,
    model: st.turnModel || st.modelName || '—',
    modelLabel: st.modelLabel || '',
    modelSource: '设置 › 模型与端点',
    preset: st.presetName || '无预设',
    permission: st.permissionMode || 'ask',
    permissionSource: st.permissionSource || 'default',
    permissionSourceLabel: permissionSourceLabel(st.permissionSource),
  };
}

// —— 命令面板：构建 / 过滤 / 键盘选择（纯函数；执行动作由调用方注入） ——
function paletteFilter(list, q) {
  const terms = String(q == null ? '' : q).trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return (list || []).slice();
  return (list || []).filter((c) => {
    const hay = [c.group, c.label, c.hint, c.scope, c.keywords].join(' ').toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}
function paletteNext(key, index, length) {
  const n = Number(length) || 0;
  if (!n) return 0;
  if (key === 'ArrowDown') return Math.min(Number(index) + 1, n - 1);
  if (key === 'ArrowUp') return Math.max(Number(index) - 1, 0);
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  return Number(index) || 0;
}
/** 构建命令列表。compactAvailable=false（Web 端当前没有 /api/compact）时**不列** /compact。 */
function buildPaletteCommands(src, act) {
  const s = src || {};
  const a = act || {};
  const out = [];
  const add = (group, label, extra) => out.push(Object.assign({ group, label, hint: '', scope: '', keywords: '', run: null }, extra || {}));
  add('会话', '新对话', { keywords: 'new chat 新会话', run: a.newChat });
  for (const sess of s.sessions || []) {
    add('会话', String(sess.label || sess.file), { hint: '切换会话', keywords: String(sess.file || ''), run: () => a.switchSession && a.switchSession(sess.file) });
  }
  for (const w of s.workspaces || []) {
    add('工作空间', String(w.name || w), { hint: w.name === s.currentWorkspace ? '当前' : '切换', keywords: String(w.dir || ''), run: () => a.switchWorkspace && a.switchWorkspace(w.name || w) });
  }
  add('工作空间', '选择目录 / 新建工作空间…', { hint: '目录选择器', keywords: '新建 workspace add', run: a.newWorkspace });
  for (const m of s.models || []) {
    // §3.71：⌘K 与模型下拉显示同一个显示名；执行/选择仍用 API id。旧快照没有 id 时才退回 name 展示。
    const mid = String((m && (m.id || m.name)) || m || '');
    const mtext = m && m.id ? String(m.label || m.id) : String((m && (m.name || m.label)) || m || '');
    add('模型', mtext, { hint: 'API id: ' + mid, scope: '全局', keywords: [m.label, m.id, m.name, m.providerLabel].filter(Boolean).join(' '), run: () => a.setModel && a.setModel(mid) });
  }
  add('预设', '无预设', { hint: '恢复默认', scope: '本轮', keywords: 'none preset', run: () => a.setPreset && a.setPreset('') });
  for (const p of s.presets || []) {
    add('预设', String(p.label || p.name), { hint: p.permission ? '声明权限 ' + p.permission : '切换预设', scope: '本轮', keywords: String(p.description || ''), run: () => a.setPreset && a.setPreset(p.name) });
  }
  const perms = [['ask', '询问（逐次确认）'], ['auto', '自动（直接执行）'], ['readonly', '只读（禁止修改/执行）']];
  for (const [value, label] of perms) {
    add('权限', label, { hint: '切换权限档', scope: '全局+本轮', keywords: 'permission ' + value, run: () => a.setPermission && a.setPermission(value) });
  }
  add('命令', '停止本轮', { hint: 'Esc', keywords: 'stop abort 停止', run: a.stop });
  add('命令', '快捷键表', { hint: '⌘/', keywords: 'keyboard shortcut', run: a.openShortcuts });
  add('命令', '收起 / 展开本轮运行面板', { hint: '右栏', keywords: 'run panel 运行面板', run: a.toggleRunPanel });
  add('命令', '切换明暗主题', { hint: '主题', keywords: 'theme dark light 明暗', run: a.toggleTheme });
  add('命令', '诊断与日志路径', { hint: '排障', keywords: 'diagnostics logs 日志 诊断', run: a.openDiagnostics });
  // 诚实边界：Web 端没有 /api/compact（只有 CLI 的 /compact）——没有就隐藏，不造新后端。
  if (s.compactAvailable) add('命令', '压缩上下文（/compact）', { hint: '压缩', keywords: 'compact 压缩 上下文', run: a.compact });
  const settings = [['模型与端点', 'model'], ['运行与超时', 'runtime'], ['权限与沙箱', 'permissions'], ['外观', 'appearance'], ['能力与平台', 'capability']];
  for (const [label, panel] of settings) {
    add('设置', label, { hint: '打开设置', scope: '设置', keywords: 'settings 设置 ' + panel, run: () => a.openSettings && a.openSettings(panel) });
  }
  return out;
}
function paletteItemHtml(cmd) {
  const esc1 = (x) => String(x == null ? '' : x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return '<span class="label"><b>' + esc1(cmd.label) + '</b></span>'
    + (cmd.scope ? '<span class="scope">' + esc1(cmd.scope) + '</span>' : '')
    + (cmd.hint ? '<span class="hint">' + esc1(cmd.hint) + '</span>' : '');
}

// —— 会话设置：模型 label + API id 副标题 / 权限生效值与来源 ——
function modelDisplay(m) {
  // v0.6.20（§3.71）：id 是 API 实际模型名（请求/选择键），label 才是给人看的显示名。
  const id = String((m && (m.id || m.name)) || m || '');
  const name = id;
  const label = String((m && m.label) || name);
  return { id, name, label, subtitle: 'API id: ' + name };
}
function permissionDisplay(mode, source) {
  return 'permission=' + String(mode || 'ask') + '（来源：' + String(source || 'default') + '）';
}
function sessionEffectiveLine(v) {
  const x = v || {};
  return '本轮实际生效：' + (x.modelLabel || x.model || '—') + ' · 权限 ' + (x.permission || 'ask')
    + '（来源：' + (x.sourceLabel || 'default') + '） · 预设 ' + (x.preset || '无预设');
}

// —— 设置搜索：按标题 / 说明 / placeholder / data-kw 过滤；不匹配项必须带 hidden ——
function matchSettingsQuery(text, q) {
  const terms = String(q == null ? '' : q).trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const hay = String(text == null ? '' : text).toLowerCase();
  return terms.every((t) => hay.includes(t));
}
function settingsRowSearchText(el) {
  if (!el) return '';
  const parts = [el.textContent || '', el.getAttribute ? el.getAttribute('data-kw') || '' : '', el.getAttribute ? el.getAttribute('title') || '' : ''];
  if (el.querySelectorAll) {
    el.querySelectorAll('input,select,textarea,button').forEach((n) => {
      parts.push(n.placeholder || '', n.title || '', n.textContent || '');
    });
  }
  return parts.join(' ').toLowerCase();
}
function applySettingsFilter(rows, q) {
  const searching = String(q == null ? '' : q).trim().length > 0;
  let hits = 0;
  for (const row of rows || []) {
    const el = row && row.el ? row.el : row;
    if (!el) continue;
    const text = row && row.text != null ? row.text : settingsRowSearchText(el);
    const ok = !searching || matchSettingsQuery(text, q);
    el.hidden = searching ? !ok : false;
    if (el.classList) el.classList.toggle('search-hit', searching && ok);
    if (searching && ok) hits += 1;
  }
  return hits;
}

// —— 空态：无消息且非生成中才显示；示例任务只填入输入框，不发送 ——
function shouldShowEmpty(chatChildCount, isGenerating) {
  return Number(chatChildCount) === 0 && !isGenerating;
}

// —— 主题：显式偏好优先；未显式选择时跟随系统 prefers-color-scheme ——
const THEME_KEY = 'mingdao-theme';
function resolveTheme(pref, systemPrefersDark) {
  if (pref === 'light' || pref === 'dark') return pref;
  return systemPrefersDark ? 'dark' : 'light';
}
function storedThemePref(storage) {
  try {
    const v = storage && storage.getItem ? storage.getItem(THEME_KEY) : null;
    return v === 'light' || v === 'dark' || v === 'system' ? v : 'system';
  } catch { return 'system'; }
}
function applyThemePreference(pref, deps) {
  const p = pref === 'light' || pref === 'dark' ? pref : 'system';
  const theme = resolveTheme(p, Boolean(deps && deps.systemPrefersDark));
  if (deps && deps.root) deps.root.setAttribute('data-theme', theme);
  if (deps && deps.storage) {
    try { deps.storage.setItem(THEME_KEY, p); } catch { /* 隐私模式/配额满：不阻断界面 */ }
  }
  return { pref: p, theme };
}

// —— 轨迹 / 子 Agent 视图（v0.6.21 §3.73；smoke §151 直接 eval 这段做行为断言） ——
// 唯一统计口径：对话流每轮那一行摘要与右栏「轨迹」都走 traceRoundView / traceSummaryText，
// 由 traceRoundForMsg 统一装配。**不允许**两处各算一套（§151 断言两处都调用同一函数）。
// fmtTraceDur / subagentRowView / traceRoundView 已搬到 viewmodel.js；下面只保留数据装配与文案读取。
function traceSummaryText(view) { return String((view && view.summary) || ''); }
/** 每轮的数据装配：只读 msg._traj 与传入的 sessionSubs/pending，不读 runState、不另算。 */
function traceRoundData(msg, subs, pending, now) {
  const m = msg || {};
  const round = Math.max(0, Math.round(Number(m._round) || 0));
  const tools = (m._traj || []).filter((t) => t.kind === 'tool');
  const list = (subs || []).filter((s) => s && (s.msg === msg || (round && Number(s.round) === round)));
  if (pending && pending.msg === msg && pending.running && !list.some((s) => s.seq != null && s.seq === pending.seq)) list.push(pending);
  return { round, startedAt: m._startedAt, endedAt: m._endedAt, now, tools, subs: list };
}
/** 子代理运行中的实时快照（progress 事件已有字段；不新增轮询）。 */
function mergeSubagentProgress(pending, sub) {
  if (!pending || !sub) return pending;
  const toolCalls = sub.toolCalls != null ? Number(sub.toolCalls) : pending.toolCalls;
  const modelRounds = sub.modelRounds != null ? Number(sub.modelRounds) : pending.modelRounds;
  return Object.assign({}, pending, {
    toolCalls: Number.isFinite(toolCalls) ? toolCalls : pending.toolCalls,
    modelRounds: Number.isFinite(modelRounds) ? modelRounds : pending.modelRounds,
    lastProgressAgoMs: sub.ms != null ? Number(sub.ms) : pending.lastProgressAgoMs,
    label: String(sub.label || pending.label || '子代理'),
    running: true,
    status: 'running',
  });
}
/** 窄窗口（<1100 右栏收起）且右栏不可见时，轨迹落到对话流末尾的可折叠区块。 */
function traceDockVisible(width, panelVisible) {
  return layoutClassesFor(width).narrowRun && !panelVisible;
}
/** 点摘要时的定位目标：窄屏 → 末尾区块；宽屏/抽屉已开 → 右侧面板。 */
function traceFocusTarget(width, panelVisible) {
  return traceDockVisible(width, panelVisible) ? 'dock' : 'panel';
}

// —— 窄屏断点：<900 侧栏收起；<1100 右栏收起（同一判据供 initResponsive 与断言使用） ——
// §3.92：右栏收起点由 1180 下调到 1100，1180 整点恢复三栏（1180–1101 右栏 260px）。
function layoutClassesFor(width) {
  const w = Number(width) || 0;
  return { narrow: w < 900, narrowRun: w < 1100 };
}

// ============================================================================
// P1 DOM 接线（v0.6.19 §3.70）：主题 / 断点 / 工具时间线 / 右栏 / 命令面板 /
// 快捷键表 / 会话设置 / 空态 / 设置搜索 / 诊断。全部消费上面纯函数的结果。
// ============================================================================
let sessionsCache = [];
// §3.84：分组只在 refreshSessions 里算一次；下拉/会话管理列表都只读这份缓存（不随渲染重算）。
let sessionsGroupedCache = [];
let workspacesCache = [];
let currentWorkspaceName = '';
let modelsCache = [];
let homeDir = '';
let workingDirCache = '';
// /api/state.keyReady 的缓存：空态「模型」chip 缺 Key 时显示红色「未配置 Key」并打开设置。
let modelKeyReady = true;
let compactAvailable = false; // Web 端当前没有 /api/compact；为 true 时才显示压缩入口
let runPanelOpen = false;
// —— 右栏四标签（§3.82 第二步）：轨迹 / 子Agent / 任务 / 仪表盘 ——
// 标签切换**只控制 display**（railTabDisplay 纯函数），四个面板节点常驻 DOM、id 不变；
// 不重写 updateTasksPanel / renderDashboard / openTraj / renderSubPanel 的数据逻辑。
const RAIL_TABS = ['trace', 'sub', 'tasks', 'dash'];
const RAIL_TAB_PANELS = { trace: '#tabTrace', sub: '#tabSub', tasks: '#tabTasks', dash: '#tabDash' };
const RAIL_TAB_BUTTONS = { trace: '#rtTrace', sub: '#rtSub', tasks: '#rtTasks', dash: '#rtDash' };
let activeRailTab = 'trace';
function railTabDisplay(tab) {
  const active = RAIL_TABS.includes(tab) ? tab : 'trace';
  /** @type {Record<string, 'flex'|'none'>} */
  const out = {};
  for (const key of RAIL_TABS) out[key] = key === active ? 'flex' : 'none';
  return out;
}
function setRailTab(tab) {
  activeRailTab = RAIL_TABS.includes(tab) ? tab : 'trace';
  const disp = railTabDisplay(activeRailTab);
  for (const key of RAIL_TABS) {
    const panel = $(RAIL_TAB_PANELS[key]);
    if (panel) panel.hidden = disp[key] === 'none';
    const btn = $(RAIL_TAB_BUTTONS[key]);
    if (btn) {
      btn.classList.toggle('on', key === activeRailTab);
      btn.setAttribute('aria-selected', key === activeRailTab ? 'true' : 'false');
    }
  }
  // 搬进标签页的两个旧面板：display 继续跟着标签走（updateTasksPanel / refreshCostBadge 靠它判可见）。
  const tp = $('#tasksPanel'); if (tp) tp.hidden = disp.tasks === 'none';
  const dp = $('#dashPanel'); if (dp) dp.hidden = disp.dash === 'none';
  if (activeRailTab === 'tasks' && typeof updateTasksPanel === 'function') updateTasksPanel();
  if (activeRailTab === 'dash' && typeof refreshCostBadge === 'function') refreshCostBadge();
  return activeRailTab;
}
/** 点标签/既有入口的统一出口：先开右栏，再切标签。 */
function activateRailTab(tab) {
  setRunPanel(true);
  return setRailTab(tab);
}
let responsiveInitialized = false;
// —— 轨迹收纳状态（§3.73）：两个折叠区 + 展开过的轮次/工具/子代理（重渲染后保持展开） ——
const traceFoldState = { trace: true, subs: true };
const openTraceRounds = new Set();
const openTraceTools = new Set();
const openTraceSubs = new Set();
let traceAutoOpened = false;

// —— 主题：偏好写 localStorage；显式 light/dark 优先，'system' 跟随系统并实时响应 ——
function themeSystemPrefersDark() {
  try { return window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)').matches : false; } catch { return false; }
}
/** 三态循环（§12-1）：跟随系统 → 暗色 → 亮色 → 跟随系统；偏好落 localStorage。 */
function nextThemePreference(pref) {
  if (pref === 'system') return 'dark';
  if (pref === 'dark') return 'light';
  return 'system';
}
function themePrefLabel(pref) {
  return pref === 'system' ? '跟随系统' : (pref === 'dark' ? '暗色' : '亮色');
}
function updateThemeButton(theme, pref) {
  const btn = $('#themeBtn');
  if (!btn) return;
  const p = pref === 'light' || pref === 'dark' || pref === 'system' ? pref : 'system';
  btn.textContent = p === 'system' ? '🌓' : (theme === 'dark' ? '🌙' : '☀️');
  const t = '切换明暗主题（当前：' + themePrefLabel(p) + (p === 'system' ? '，实际' + (theme === 'dark' ? '暗色' : '亮色') : '') + '；点击切换 暗色 / 亮色 / 跟随系统）';
  btn.title = t;
  btn.setAttribute('aria-label', t);
}
function setThemePreference(pref) {
  const r = applyThemePreference(pref, { root: document.documentElement, storage: window.localStorage, systemPrefersDark: themeSystemPrefersDark() });
  updateThemeButton(r.theme, r.pref);
  // v0.13.0 U2-4：theme-color 随主题（暗 #0E0F11 / 亮 #FFFFFF，与 index.html 初始值一致）。
  try {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', themeColorFor(r.theme));
  } catch { /* 桩 DOM / 老浏览器：不影响主题切换 */ }
  const sel = $('#themeSel'); if (sel) sel.value = r.pref;
  return r;
}
function initTheme() {
  setThemePreference(storedThemePref(window.localStorage));
  try {
    const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    if (mq) {
      const onSystem = () => { if (storedThemePref(window.localStorage) === 'system') setThemePreference('system'); };
      if (mq.addEventListener) mq.addEventListener('change', onSystem);
      else if (mq.addListener) mq.addListener(onSystem);
    }
  } catch { /* 老浏览器没有 matchMedia：保持当前主题 */ }
  const btn = $('#themeBtn');
  if (btn) btn.onclick = () => setThemePreference(nextThemePreference(storedThemePref(window.localStorage)));
  const sel = $('#themeSel');
  if (sel) sel.onchange = () => setThemePreference(sel.value);
}
initTheme();

// —— 右栏「本轮运行」：<1100 收起为抽屉；宽屏默认展开；不做任何新轮询 ——
function syncRunPanel() {
  const el = $('#runPanel'); if (!el) return;
  // §3.82：四个面板都在右栏标签页内，右边缘只剩右栏一个抽屉（显隐由 syncPanelLayout 统一算）。
  syncPanelLayout();
  const col = $('#rpCollapse'); if (col) col.textContent = '收起';
  updateRunEntry();
}
function setRunPanel(open) { runPanelOpen = Boolean(open); syncRunPanel(); }
function toggleRunPanel() { setRunPanel(!runPanelOpen); }
/**
 * §3.96：把顶栏**实测高度**写进 --hdr-h，所有固定面板的 top 都用 var(--hdr-h,56px)。
 * 顶栏高度不是常数（padding + min-height + 横向滚动条/字体），所以不写死 52/56；
 * 页面加载、窗口 resize、以及顶栏自身尺寸变化（ResizeObserver）时都重新测量。
 * @returns {number} 本次量到的像素高度
 */
function syncHeaderHeight() {
  const hd = document.querySelector('header');
  if (!hd) return 0;
  const h = Math.round(hd.getBoundingClientRect().height || hd.offsetHeight || 0);
  if (h > 0) document.documentElement.style.setProperty('--hdr-h', h + 'px');
  return h;
}
let headerHeightObserver = null;
function watchHeaderHeight() {
  try {
    if (typeof ResizeObserver !== 'function' || headerHeightObserver) return;
    const hd = document.querySelector('header');
    if (!hd) return;
    headerHeightObserver = new ResizeObserver(() => syncHeaderHeight());
    headerHeightObserver.observe(hd);
  } catch { /* 老浏览器没有 ResizeObserver：加载/resize 两次测量已覆盖 */ }
}
function applyResponsiveLayout(width) {
  const w = width == null ? (Number(window.innerWidth) || 0) : Number(width) || 0;
  syncHeaderHeight();
  const cls = layoutClassesFor(w);
  document.body.classList.toggle('narrow-side', cls.narrow);
  document.body.classList.toggle('narrow-run', cls.narrowRun);
  applySideNavLayout(w); // §3.88：左栏三档断点与主区推开量
  syncRunPanel();
}
function initResponsive() {
  if (!responsiveInitialized) {
    runPanelOpen = !layoutClassesFor(window.innerWidth || 0).narrowRun;
    responsiveInitialized = true;
  }
  applyResponsiveLayout();
  watchHeaderHeight();
  window.addEventListener('resize', () => applyResponsiveLayout());
  // v2 M2 §4.5：顶栏「运行」chip 已删除（运行条常驻，右栏入口走 ⌘K 的「收起/展开本轮运行面板」命令；
  // <1100 的图标条留给 M3）。
  const col = $('#rpCollapse'); if (col) col.onclick = () => setRunPanel(false);
}
initResponsive();
// §3.73：绑定两个折叠区 + 末尾区块总开关（渲染入口在下面的轨迹收纳块）。
initTraceUI();
// §3.82：四个标签按钮（只切 display + 开右栏；默认轨迹）。
for (const key of RAIL_TABS) {
  const btn = $(RAIL_TAB_BUTTONS[key]);
  if (btn) btn.onclick = () => activateRailTab(key);
}
setRailTab('trace');

// ==== v0.6.25 §3.90：右栏「概览」（会话配置 + 本轮数据）可折叠 ====
// 默认折叠，折叠时只显示一行摘要（模型 · 权限 · 阶段 · 工具数）；偏好记 localStorage。
// 展开后的字段与数据来源不变：仍由 renderRunPanel() 写 #rpModel/#rpPerm/六个 data-rk。
const RP_OVERVIEW_STORAGE_KEY = 'mingdao-rp-overview-expanded';
let rpOverviewExpanded = false;
/** @param {any} storage */
function rpOverviewPref(storage) {
  try { return !!storage && storage.getItem(RP_OVERVIEW_STORAGE_KEY) === '1'; } catch { return false; }
}
/** @param {any} storage @param {boolean} expanded */
function writeRpOverview(storage, expanded) {
  try { if (storage) storage.setItem(RP_OVERVIEW_STORAGE_KEY, expanded ? '1' : '0'); } catch {}
  return !!expanded;
}
/** 折叠时的一行摘要：完全复用 runPanelView() 的字段，不另算数据。 */
function rpOverviewSummary(v) {
  const x = v || {};
  return [x.model || x.modelLabel, x.permission, x.phase, x.tools].filter((s) => s != null && s !== '').join(' · ') || '—';
}
/** @param {boolean} expanded 只切 hidden/aria，不销毁字段节点（id 与数据来源不变） */
function syncRpOverview(expanded) {
  rpOverviewExpanded = !!expanded;
  const body = $('#rpOverviewBody');
  if (body) body.hidden = !rpOverviewExpanded;
  const head = $('#rpOverviewHead');
  if (head) {
    head.setAttribute('aria-expanded', String(rpOverviewExpanded));
    head.title = rpOverviewExpanded ? '折叠概览' : '展开概览（会话配置 + 本轮数据）';
  }
}
function toggleRpOverview() {
  let storage = null;
  try { storage = window.localStorage; } catch {}
  writeRpOverview(storage, !rpOverviewExpanded);
  syncRpOverview(!rpOverviewExpanded);
}
function initRpOverview() {
  let storage = null;
  try { storage = window.localStorage; } catch {}
  const head = $('#rpOverviewHead');
  if (head) head.onclick = toggleRpOverview;
  syncRpOverview(rpOverviewPref(storage));
}
initRpOverview();

// —— 工具时间线 DOM：一张卡 + 可复用行（开始/完成不换节点） ——
function toolStepNode(step) {
  const li = document.createElement('li'); li.className = step.liClass;
  const row = document.createElement('button'); row.type = 'button'; row.className = 'tl-row'; row.setAttribute('aria-expanded', 'false');
  const no = document.createElement('span'); no.className = 'tl-no'; no.textContent = '0';
  const st = document.createElement('span'); st.className = 'tl-st ' + (step.stCls || ''); st.textContent = step.stIcon;
  const tool = document.createElement('span'); tool.className = 'tl-tool'; tool.textContent = step.name;
  const args = document.createElement('span'); args.className = 'tl-args'; args.textContent = step.args;
  const dur = document.createElement('span'); dur.className = 'tl-dur'; dur.textContent = step.dur;
  const tri = document.createElement('span'); tri.className = 'tl-tri'; tri.setAttribute('aria-hidden', 'true');
  [no, st, tool, args, dur, tri].forEach((n) => row.appendChild(n));
  const res = document.createElement('div'); res.className = 'tl-res'; res.textContent = step.result;
  const out = document.createElement('div'); out.className = 'tl-out'; out.hidden = true;
  const argsFull = document.createElement('div'); argsFull.className = 'tl-args-full';
  const meta = document.createElement('div'); meta.className = 'tl-out-meta';
  const pre = document.createElement('pre');
  const more = document.createElement('button'); more.type = 'button'; more.className = 'tl-out-more'; more.textContent = '展开全文';
  out.appendChild(argsFull); out.appendChild(meta); out.appendChild(pre); out.appendChild(more);
  li.appendChild(row); li.appendChild(res); li.appendChild(out);
  row.onclick = () => {
    const open = out.hidden;
    out.hidden = !open;
    li.classList.toggle('open', open);
    row.setAttribute('aria-expanded', String(open));
  };
  const entry = { li, row, out, no, st, tool, args, dur, res, argsFull, meta, pre, more, step, fullOpen: false };
  more.onclick = () => { pre.textContent = step.output.full; more.hidden = true; entry.fullOpen = true; };
  return entry;
}
function paintToolStep(entry, step) {
  if (!entry) return;
  entry.step = step;
  entry.li.className = step.liClass;
  entry.st.className = 'tl-st ' + (step.stCls || '');
  entry.st.textContent = step.stIcon;
  entry.tool.textContent = step.name;
  entry.args.textContent = step.args || '';
  entry.dur.textContent = step.dur || '';
  entry.res.textContent = step.result || '';
  entry.argsFull.textContent = '参数：' + step.argsJson;
  entry.meta.textContent = step.output.truncated
    ? '共 ' + step.output.lines + ' 行 · ' + step.output.bytes + ' 字节（已折叠，点下方展开全文）'
    : step.output.lines + ' 行 · ' + step.output.bytes + ' 字节';
  if (!entry.fullOpen) {
    entry.pre.textContent = step.output.preview;
    entry.more.hidden = !step.output.truncated;
  }
}
function ensureToolTimeline(msg) {
  if (!msg) return null;
  if (msg._toolTimeline) return msg._toolTimeline;
  const card = document.createElement('div'); card.className = 'toolcard';
  const head = document.createElement('div'); head.className = 'toolcard-head';
  const ico = document.createElement('span'); ico.textContent = '🧭'; ico.setAttribute('aria-hidden', 'true');
  const title = document.createElement('b'); title.textContent = '工具时间线';
  const count = document.createElement('span'); count.className = 'tl-count'; count.textContent = '0 步';
  const sum = document.createElement('span'); sum.className = 'tl-sum';
  const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'tl-toggle'; toggle.setAttribute('aria-expanded', 'true'); toggle.textContent = '收起';
  [ico, title, count, sum, toggle].forEach((n) => head.appendChild(n));
  const list = document.createElement('ol'); list.className = 'tl-steps';
  const more = document.createElement('button'); more.type = 'button'; more.className = 'tl-more'; more.hidden = true;
  card.appendChild(head); card.appendChild(list); card.appendChild(more);
  const tl = { card, head, count, sum, toggle, list, more, items: [], steps: new Map(), entries: new Map(), expanded: false };
  toggle.onclick = () => {
    const collapsed = card.classList.toggle('collapsed');
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.textContent = collapsed ? '展开' : '收起';
  };
  more.onclick = () => { tl.expanded = true; refreshToolTimeline(tl); };
  msg._toolTimeline = tl;
  if (msg.parentNode) msg.parentNode.insertBefore(card, msg);
  else chatEl.appendChild(card);
  return tl;
}
function refreshToolTimeline(tl) {
  if (!tl) return;
  const sum = toolTimelineSummary(tl.items);
  tl.count.textContent = sum.countText;
  tl.sum.textContent = sum.sumText;
  const visible = new Set(toolTimelineVisibility(tl.items, tl.expanded));
  tl.items.forEach((s, i) => {
    const entry = tl.entries.get(s.seq);
    if (entry) {
      paintToolStep(entry, s);
      entry.no.textContent = String(i + 1);
      entry.li.hidden = !visible.has(i);
    }
  });
  const hidden = tl.items.length - visible.size;
  tl.more.hidden = hidden <= 0;
  tl.more.textContent = '展开其余 ' + hidden + ' 步';
  tl.card.classList.toggle('has-fail', sum.failed > 0);
}
function timelineToolStart(msg, ev) {
  const target = msg || activeAiMsg;
  if (!target) return;
  const tl = ensureToolTimeline(target); if (!tl) return;
  const step = toolStepView(ev, false);
  const entry = toolStepNode(step);
  tl.items.push(step); tl.steps.set(ev.seq, step); tl.entries.set(ev.seq, entry);
  tl.list.appendChild(entry.li);
  refreshToolTimeline(tl);
  scrollBottom();
}
function timelineToolDone(msg, ev) {
  const target = msg || activeAiMsg;
  if (!target) return;
  const tl = ensureToolTimeline(target); if (!tl) return;
  let step = tl.steps.get(ev.seq);
  if (!step) {
    step = toolStepView(ev, true);
    const entry = toolStepNode(step);
    tl.items.push(step); tl.steps.set(ev.seq, step); tl.entries.set(ev.seq, entry);
    tl.list.appendChild(entry.li);
  } else {
    Object.assign(step, toolStepView(ev, true));
  }
  refreshToolTimeline(tl);
  scrollBottom();
}
function timelineToolDenied(msg, ev) {
  const target = msg || activeAiMsg;
  if (!target) return;
  const tl = ensureToolTimeline(target); if (!tl) return;
  const fake = { seq: ev.seq, name: ev.name, args: ev.args, denied: ev.reason || '未授权', result: { ok: false, error: ev.reason || '未授权' } };
  const step = tl.steps.get(ev.seq);
  if (step) Object.assign(step, toolStepView(fake, true));
  else {
    const s = toolStepView(fake, true); const entry = toolStepNode(s);
    tl.items.push(s); tl.steps.set(ev.seq, s); tl.entries.set(ev.seq, entry); tl.list.appendChild(entry.li);
  }
  refreshToolTimeline(tl);
}

// —— 右栏渲染（六项 + 模型/权限来源；每次随状态条同一帧刷新） ——
function renderRunPanel() {
  const el = $('#runPanel'); if (!el) return;
  const v = runPanelView(runState, generating);
  const set = (id, text) => { const n = $(id); if (n) n.textContent = text; };
  set('#rpPhase', v.phase);
  set('#rpTtft', v.ttft);
  set('#rpTps', v.tps);
  set('#rpCtx', v.ctx);
  set('#rpTools', v.tools);
  set('#rpCost', v.cost);
  set('#rpCostLabel', runCostLabel(runState.cost));
  set('#rpModel', v.modelLabel || v.model);
  set('#rpModelId', 'API id: ' + v.model);
  set('#rpModelSrc', '来源：' + v.modelSource);
  set('#rpPreset', v.preset);
  set('#rpPerm', v.permission);
  set('#rpPermSrc', '来源：' + v.permissionSource + '（' + v.permissionSourceLabel + '）');
  // §3.90：折叠概览的一行摘要与展开后的字段同源（同一个 v，不同展示）。
  set('#rpOverviewSum', rpOverviewSummary(v));
  const total = Number(runState.contextTotal) || 0;
  const used = Math.max(0, Number(runState.contextUsed) || 0);
  const pct = total ? Math.min(100, Math.round((used / total) * 100)) : 0;
  const bar = $('#rpCtxBar'); if (bar) bar.style.width = pct + '%';
  const time = $('#rpTime');
  if (time) time.textContent = generating && curWorkT0 ? Math.max(0, Math.round((Date.now() - curWorkT0) / 1000)) + 's' : '—';
  const stop = $('#rpStop');
  if (stop) { stop.disabled = !generating || stopping; stop.textContent = stopping ? '■ 停止中…' : '■ 停止'; }
  const compact = $('#rpCompact');
  if (compact) compact.hidden = !compactAvailable; // 没有 /api/compact 就不显示，不造后端
  const foot = $('#rpFootNote');
  if (foot) foot.textContent = compactAvailable ? '停止与压缩：与状态条同一条停止出口' : '停止：与状态条同一条停止出口（Web 端无 /compact）';
  renderCostDetail();
}

/**
 * v0.13.0 U3-5：本轮费用明细（costBreakdown 六行）。纯视图在 viewmodel#costBreakdownView；
 * 缺价/用量未知 → 「未完整计价」（不显示 ¥0）；已知 0（未发生该项）才显示 ¥0.0000。
 */
function renderCostDetail(){
  const box=$('#costLines'); if(!box) return;
  const totalEl=$('#costDetailTotal'); const noteEl=$('#costNote');
  const v=costBreakdownView(runState.costBreakdown||null);
  box.textContent='';
  if(!v){
    const d=document.createElement('div'); d.className='cost-empty';
    d.textContent=runState.usageUnknown
      ? '本轮用量未知（上游未返回 usage）；暂无六项费用明细。'
      : '本轮暂无费用明细：costBreakdown 仅由应用模式回合返回（Agent 路径只给 token 估算）。';
    box.appendChild(d);
    if(totalEl){ totalEl.textContent='—'; totalEl.classList.remove('unknown'); }
    if(noteEl){ noteEl.textContent=''; noteEl.classList.remove('warn'); }
    return;
  }
  for(const r of v.rows){
    const row=document.createElement('div'); row.className='cost-row';
    const k=document.createElement('span'); k.className='cost-k'; k.textContent=r.label;
    const cnt=document.createElement('span'); cnt.className='cost-c'; cnt.textContent=r.count;
    const val=document.createElement('span'); val.className='cost-v'+(r.unknown?' unknown':''); val.textContent=r.value;
    row.appendChild(k); row.appendChild(cnt); row.appendChild(val); box.appendChild(row);
  }
  if(totalEl){ totalEl.textContent=v.total; totalEl.classList.toggle('unknown', v.unknown); }
  if(noteEl){ noteEl.textContent=v.note; noteEl.classList.toggle('warn', !v.complete); }
}
$('#rpStop').onclick = () => stopTurnFromButton();
// v2 M2 §4.4：运行条上的「■ 停止」= 与右栏同一条停止出口（stopTurnFromButton → POST /api/abort 单源）。
$('#rsStop').onclick = () => stopTurnFromButton();
$('#rpCompact').onclick = () => renderBanner({ text: '⚠ Web 端没有 /compact 端点（只有 CLI 有），本入口未启用。', warn: true });

// ============================================================================
// §3.73 轨迹 / 子 Agent 收纳：
//   · 对话流：每轮只留**一行**摘要（.trace-row > .trace-summary），不再内联工具卡；
//   · 宽屏：详情在右栏「轨迹 / 子Agent」两个可折叠区；
//   · 窄屏（<1100 右栏收起）：同样的两块在对话流末尾的 #traceDock 里（JS 切换 hidden）。
//   · 统计口径：对话流摘要与右栏轮头都调用 traceRoundForMsg → traceRoundView，只有一套。
// ============================================================================
function traceRoundForMsg(msg, now) {
  return traceRoundView(traceRoundData(msg, sessionSubs, pendingSubagent, now));
}
function collectTraceViews() {
  return [...document.querySelectorAll('#chat .msg-ai')]
    .map((m) => traceRoundForMsg(m))
    .filter((v) => v.toolCount || v.subCount);
}
function ensureTraceSummary(msg) {
  if (!msg) return null;
  if (msg._traceRow) return msg._traceRow;
  const row = document.createElement('div');
  row.className = 'trace-row'; row.dataset.traceRow = '1';
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'trace-summary';
  btn.dataset.round = String(msg._round || 0);
  btn.dataset.src = 'traceRoundForMsg';
  btn.onclick = () => focusTraceRound(msg._round);
  row.appendChild(btn);
  msg._traceRow = row;
  msg.appendChild(row);
  return row;
}
/** 对话流每轮的那**一行**摘要：文案与右栏轮头同源（traceSummaryText(traceRoundView(...))）。 */
function updateTraceSummary(msg) {
  if (!msg) return;
  const v = traceRoundForMsg(msg);
  if (!v.toolCount && !v.subCount) { if (msg._traceRow) msg._traceRow.hidden = true; return; }
  const row = ensureTraceSummary(msg);
  // 生成中不显示这一行摘要：流式期间工具行已经一行一条地把进展摆出来了，
  // 再造一个「本轮 N 次工具调用」的浮标只会打断消息节奏（收尾后 attachTrajMeta 再显示）。
  row.hidden = Boolean(generating);
  const btn = row.querySelector('.trace-summary') || row.firstChild;
  const summary = traceSummaryText(v);
  btn.textContent = '🧭 ' + summary + '  ›';
  btn.dataset.summary = summary;
  btn.dataset.round = String(v.round);
  btn.setAttribute('aria-label', '定位本轮轨迹：' + summary);
  row.classList.toggle('has-fail', v.failed > 0);
  msg.appendChild(row); // 收在本轮正文末尾（不在正文之间堆卡）
}
function traceToolStarted(msg, ev) {
  if (msg && ev && ev.name === 'task') {
    const question = String((ev.args && (ev.args.question || ev.args.prompt)) || '');
    pendingSubagent = {
      seq: ev.seq, msg, round: Number(msg._round) || 0,
      label: String((ev.args && ev.args.description) || question.slice(0, 60) || '子代理'),
      question, toolCalls: 0, modelRounds: 0, lastProgressAgoMs: null, running: true, status: 'running',
    };
  }
  updateTraceSummary(msg);
  renderTracePanels();
}
function traceToolFinished(msg, ev) {
  if (msg && ev && ev.name === 'task') {
    const question = String((ev.args && (ev.args.question || ev.args.prompt)) || '');
    const snap = pendingSubagent && pendingSubagent.seq === ev.seq ? pendingSubagent : null;
    sessionSubs.push({
      seq: ev.seq,
      label: String((snap && snap.label) || (ev.args && ev.args.description) || question.slice(0, 60) || '子代理'),
      question,
      result: ev.result,
      durationMs: ev.durationMs,
      msg,
      round: Number(msg._round) || 0,
      toolCalls: snap ? snap.toolCalls : null,
      modelRounds: snap ? snap.modelRounds : null,
      lastProgressAgoMs: snap ? snap.lastProgressAgoMs : null,
      status: ev.result && ev.result.ok === false ? 'failed' : 'done',
    });
    if (snap) pendingSubagent = null;
    renderSubPanel();
  }
  updateTraceSummary(msg);
  renderTracePanels();
}
function traceToolDenied(msg, ev) {
  if (msg && ev && ev.name === 'task') {
    const question = String((ev.args && (ev.args.question || ev.args.prompt)) || '');
    const snap = pendingSubagent && pendingSubagent.seq === ev.seq ? pendingSubagent : null;
    sessionSubs.push({
      seq: ev.seq, label: String((snap && snap.label) || question.slice(0, 60) || '子代理'), question,
      result: { ok: false, error: ev.reason || '未授权' }, durationMs: ev.durationMs, msg,
      round: Number(msg._round) || 0, toolCalls: snap ? snap.toolCalls : null,
      modelRounds: snap ? snap.modelRounds : null, lastProgressAgoMs: snap ? snap.lastProgressAgoMs : null,
      status: 'failed',
    });
    if (snap) pendingSubagent = null;
    renderSubPanel();
  }
  updateTraceSummary(msg);
  renderTracePanels();
}
/** 回合收尾时仍在跑的子代理：如实落成失败行（不让它从界面上凭空消失）。 */
function finalizePendingSubagent(msg) {
  const p = pendingSubagent;
  if (!p || (msg && p.msg !== msg)) return;
  sessionSubs.push({
    seq: p.seq, label: p.label, question: p.question,
    result: { ok: false, error: '本轮结束时子代理仍未回传结果' }, durationMs: null, msg: p.msg,
    round: p.round, toolCalls: p.toolCalls, modelRounds: p.modelRounds,
    lastProgressAgoMs: p.lastProgressAgoMs, status: 'failed',
  });
  pendingSubagent = null;
  renderSubPanel();
}
function syncTraceFoldButtons() {  document.querySelectorAll('[data-fold]').forEach((btn) => {
    const key = btn.dataset.fold;
    const open = traceFoldState[key] !== false;
    btn.setAttribute('aria-expanded', String(open));
    const body = document.getElementById(btn.getAttribute('aria-controls'));
    if (body) body.hidden = !open;
  });
}
function toggleTraceFold(key) {
  traceFoldState[key] = !(traceFoldState[key] !== false);
  syncTraceFoldButtons();
}
function traceScrollParent(root) {
  if (!root || !root.closest) return null;
  return root.closest('.rp-body') || root.closest('#tdBody');
}
function renderTraceRoundList(root, views) {
  if (!root) return;
  const scroller = traceScrollParent(root);
  const top = scroller ? scroller.scrollTop : 0;
  root.innerHTML = '';
  if (!views.length) {
    const empty = document.createElement('div'); empty.className = 'tr-empty';
    empty.textContent = '还没有可展示的轨迹——发起任务后这里按轮分组。';
    root.appendChild(empty);
    return;
  }
  for (const v of views) root.appendChild(buildTraceRoundNode(v));
  if (scroller) scroller.scrollTop = top;
}
function buildTraceRoundNode(v) {
  const box = document.createElement('div');
  box.className = 'tr-round' + (v.failed ? ' has-fail' : '');
  box.dataset.round = String(v.round);
  const head = document.createElement('button');
  head.type = 'button'; head.className = 'tr-round-head';
  const no = document.createElement('span'); no.className = 'tr-round-no'; no.textContent = '第 ' + v.round + ' 轮';
  const sum = document.createElement('span'); sum.className = 'tr-round-sum';
  sum.textContent = traceSummaryText(v);
  sum.dataset.summary = traceSummaryText(v); sum.dataset.src = 'traceRoundForMsg';
  head.appendChild(no); head.appendChild(sum);
  const body = document.createElement('div'); body.className = 'tr-round-body';
  if (v.tools.length) {
    const list = document.createElement('ol'); list.className = 'tl-steps tr-steps';
    for (const step of v.tools) {
      const entry = toolStepNode(step);
      paintToolStep(entry, step);
      const key = v.round + ':' + String(step.seq);
      if (openTraceTools.has(key)) { entry.out.hidden = false; entry.li.classList.add('open'); entry.row.setAttribute('aria-expanded', 'true'); }
      entry.row.addEventListener('click', () => {
        if (!entry.out.hidden) openTraceTools.add(key); else openTraceTools.delete(key);
      });
      list.appendChild(entry.li);
    }
    body.appendChild(list);
  } else {
    const d = document.createElement('div'); d.className = 'tr-empty'; d.textContent = '本轮没有工具调用'; body.appendChild(d);
  }
  const open = openTraceRounds.has(v.round);
  if (open) box.classList.add('open');
  head.setAttribute('aria-expanded', String(open));
  head.onclick = () => {
    const next = !box.classList.contains('open');
    box.classList.toggle('open', next);
    head.setAttribute('aria-expanded', String(next));
    if (next) openTraceRounds.add(v.round); else openTraceRounds.delete(v.round);
  };
  box.appendChild(head); box.appendChild(body);
  return box;
}
function renderTraceSubList(root, views) {
  if (!root) return;
  const scroller = traceScrollParent(root);
  const top = scroller ? scroller.scrollTop : 0;
  root.innerHTML = '';
  const rows = [];
  for (const v of views) for (const s of v.subs) rows.push(s);
  if (!rows.length) {
    const empty = document.createElement('div'); empty.className = 'tr-empty';
    empty.textContent = '本会话还没有子 Agent（task 工具会派生子 Agent）';
    root.appendChild(empty);
    return;
  }
  for (const s of rows) root.appendChild(buildTraceSubNode(s));
  if (scroller) scroller.scrollTop = top;
}
function buildTraceSubNode(s) {
  const box = document.createElement('div');
  box.className = 'tr-sub ' + (s.statusCls || '');
  box.dataset.seq = String(s.seq == null ? '' : s.seq);
  box.dataset.round = String(s.round);
  const head = document.createElement('button');
  head.type = 'button'; head.className = 'tr-sub-head';
  const name = document.createElement('span'); name.className = 'tr-sub-name'; name.textContent = '🤖 ' + s.name;
  const round = document.createElement('span'); round.className = 'tr-sub-meta'; round.textContent = s.roundText;
  const tools = document.createElement('span'); tools.className = 'tr-sub-meta'; tools.textContent = s.toolText;
  const progress = document.createElement('span'); progress.className = 'tr-sub-meta'; progress.textContent = s.progress;
  const state = document.createElement('span'); state.className = 'tr-sub-state ' + (s.statusCls || ''); state.textContent = s.statusText;
  [name, round, tools, progress, state].forEach((n) => head.appendChild(n));
  const body = document.createElement('div'); body.className = 'tr-sub-body';
  const q = document.createElement('div'); q.className = 'tr-sub-q'; q.textContent = '任务：' + (s.question || '—');
  const stats = document.createElement('div'); stats.className = 'tr-sub-stats';
  stats.textContent = '子代理自身：' + s.roundsText + ' · ' + s.toolText + ' · ' + s.progress
    + '（实时快照来自既有 progress.subagent，未新增轮询）';
  const rl = document.createElement('div'); rl.className = 'tr-sub-rl'; rl.textContent = '结果：';
  body.appendChild(q); body.appendChild(stats); body.appendChild(rl);
  if (s.running) { const w = document.createElement('div'); w.className = 'tr-sub-wait'; w.textContent = '仍在运行——工具次数与最后进展随 progress 事件更新…'; body.appendChild(w); }
  else body.appendChild(textBody(resultText(s.result)));
  const open = openTraceSubs.has(s.key);
  if (open) box.classList.add('open');
  head.setAttribute('aria-expanded', String(open));
  head.onclick = () => {
    const next = !box.classList.contains('open');
    box.classList.toggle('open', next);
    head.setAttribute('aria-expanded', String(next));
    if (next) openTraceSubs.add(s.key); else openTraceSubs.delete(s.key);
  };
  box.appendChild(head); box.appendChild(body);
  return box;
}
function renderTracePanels() {
  const views = collectTraceViews();
  const totalTools = views.reduce((a, v) => a + v.toolCount, 0);
  const totalSubs = views.reduce((a, v) => a + v.subCount, 0);
  const meta = views.length ? views.length + ' 轮 · ' + totalTools + ' 次工具 · ' + totalSubs + ' 个子代理' : '—';
  ['#rpTraceMeta', '#tdTraceMeta'].forEach((sel) => { const n = $(sel); if (n) n.textContent = meta; });
  ['#rpSubMeta', '#tdSubMeta'].forEach((sel) => { const n = $(sel); if (n) n.textContent = totalSubs ? totalSubs + ' 个' : '—'; });
  const dockMeta = $('#tdMeta'); if (dockMeta) dockMeta.textContent = meta;
  if (!traceAutoOpened && views.length) { openTraceRounds.add(views[views.length - 1].round); traceAutoOpened = true; }
  renderTraceRoundList($('#rpTraceList'), views);
  renderTraceRoundList($('#tdTraceList'), views);
  renderTraceSubList($('#rpSubList'), views);
  renderTraceSubList($('#tdSubList'), views);
  syncTraceFoldButtons();
}
/** 子代理运行中只刷新子代理两块（progress≈1s；不重建工具列表，少打扰）。 */
function renderSubagentSections() {
  const views = collectTraceViews();
  const totalSubs = views.reduce((a, v) => a + v.subCount, 0);
  ['#rpSubMeta', '#tdSubMeta'].forEach((sel) => { const n = $(sel); if (n) n.textContent = totalSubs ? totalSubs + ' 个' : '—'; });
  renderTraceSubList($('#rpSubList'), views);
  renderTraceSubList($('#tdSubList'), views);
}
function syncTraceDock() {
  const dock = $('#traceDock'); if (!dock) return;
  const show = traceDockVisible(window.innerWidth || 0, !$('#runPanel').hidden);
  dock.hidden = !show;
  if (show) renderTracePanels();
}
function focusTraceRound(round) {
  const n = Math.max(0, Math.round(Number(round) || 0)); if (!n) return;
  const target = traceFocusTarget(window.innerWidth || 0, !$('#runPanel').hidden);
  if (target === 'dock') {
    const dock = $('#traceDock'); if (dock) dock.hidden = false;
    const body = $('#tdBody'); if (body) body.hidden = false;
    const toggle = $('#tdToggle'); if (toggle) toggle.setAttribute('aria-expanded', 'true');
  } else {
    setRailTab('trace');
    setRunPanel(true);
  }
  traceFoldState.trace = true;
  openTraceRounds.add(n);
  renderTracePanels();
  const root = target === 'dock' ? $('#tdTraceList') : $('#rpTraceList');
  const el = root ? root.querySelector('[data-round="' + n + '"]') : null;
  if (el) {
    el.classList.add('focus');
    try { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch { /* 老浏览器/无布局：跳过平滑滚动 */ }
    setTimeout(() => el.classList.remove('focus'), 1600);
  }
}
function initTraceUI() {
  document.querySelectorAll('[data-fold]').forEach((btn) => { btn.onclick = () => toggleTraceFold(btn.dataset.fold); });
  const toggle = $('#tdToggle');
  if (toggle) toggle.onclick = () => {
    const body = $('#tdBody'); if (!body) return;
    const show = body.hidden;
    body.hidden = !show;
    toggle.setAttribute('aria-expanded', String(show));
  };
  syncTraceFoldButtons();
  renderTracePanels();
}
/** 新对话/切换会话：轮次、子代理、展开状态一起归零（旧会话的轨迹不得串到新会话）。 */
function resetTraceState() {
  turnSeq = 0;
  pendingSubagent = null;
  sessionSubs.length = 0;
  openTraceRounds.clear();
  openTraceTools.clear();
  openTraceSubs.clear();
  traceAutoOpened = false;
  // UI v2 §13.3：交付物属于「本会话 + 本轮」，切换/新建会话必须清空（旧会话的交付物不得串台）
  clearDeliverables();
  renderTracePanels();
  try { renderSubPanel(); } catch { /* 子代理面板未初始化时忽略 */ }
}

// —— 会话设置弹层：模型 / 预设 / 权限（生效值 + 来源） ——
function permissionModeLabel(mode) {
  return ({ ask: '询问', auto: '自动', readonly: '只读' })[String(mode || '')] || String(mode || '—');
}
function currentModelEntry() {
  const name = (($('#modelSel') && $('#modelSel').value) || runState.modelName || '').trim();
  const found = modelsCache.find((m) => m && (m.id || m.name) === name);
  return found || { name, label: runState.modelLabel || name };
}
function renderSessionSettings() {
  const md = modelDisplay(currentModelEntry());
  const set = (id, text) => { const n = $(id); if (n) n.textContent = text; };
  set('#ssModelLabel', md.label);
  set('#ssModelId', md.subtitle);
  set('#ssModelSrc', '来源：设置 › 模型与端点 · 写入 config.json，下一轮生效');
  const hint = $('#ssModelAliasHint');
  if (hint) hint.hidden = !(md && md.label && md.label !== (md.id || md.name));
  const permSel = $('#permSel');
  const mode = runState.permissionMode || (permSel && permSel.value) || 'ask';
  const source = runState.permissionSource || 'default';
  set('#ssPermSrc', permissionDisplay(mode, source));
  document.querySelectorAll('#ssPermSeg [data-perm]').forEach((b) => { b.classList.toggle('on', b.dataset.perm === mode); b.setAttribute('aria-pressed', b.dataset.perm === mode ? 'true' : 'false'); });
  const psel = $('#presetSel');
  const presetLabel = psel && psel.value
    ? ((presetData.find((p) => p.name === psel.value) || {}).label || psel.value)
    : '无预设';
  runState.presetName = presetLabel;
  set('#ssPresetSrc', '当前：' + presetLabel + ' · 来源：你的选择 · 仅下一轮（工具白名单 / 参数）');
  set('#ssEffective', sessionEffectiveLine({ model: md.name, modelLabel: md.label, permission: mode, sourceLabel: permissionSourceLabel(source), preset: presetLabel }));
  set('#chipModel', md.label || md.name || '模型');
  set('#chipPerm', permissionModeLabel(mode));
  const field = $('#ssReasoningField');
  const reas = $('#reasoningSel');
  if (field && reas) field.hidden = reas.hidden;
}
function openSessionSheet() {
  renderSessionSettings();
  const s = $('#sessSheet'); if (!s) return;
  // U1-1：底 sheet 是非模态 popover（不 inert 背景、不锁 Tab），但同样走统一管理器：
  // Esc 栈顶关闭、打开记焦点/关闭还原、aria-modal=false + aria-labelledby 指向可见标题。
  openOverlay(s, { modal: false, labelledBy: 'ssTitle', onClose: closeSessionSheet, initialFocus: () => $('#modelSel') });
  const btn = $('#sessSettingsBtn'); if (btn) btn.setAttribute('aria-expanded', 'true');
}
function closeSessionSheet() {
  const s = $('#sessSheet'); if (!s) return;
  closeOverlay(s);
  const btn = $('#sessSettingsBtn'); if (btn) btn.setAttribute('aria-expanded', 'false');
}
$('#sessSettingsBtn').onclick = () => {
  const s = $('#sessSheet');
  if (!s) return;
  if (s.hidden) openSessionSheet(); else closeSessionSheet();
};
$('#ssClose').onclick = closeSessionSheet;
$('#ssDone').onclick = closeSessionSheet;
document.querySelectorAll('#ssPermSeg [data-perm]').forEach((b) => { b.onclick = () => setPermissionEverywhere(b.dataset.perm); });

async function setModelEverywhere(name) {
  const sel = $('#modelSel');
  if (sel) sel.value = name;
  runState.modelName = name;
  const entry = modelsCache.find((m) => m && (m.id || m.name) === name);
  runState.modelLabel = entry ? String(entry.label || name) : name;
  renderSessionSettings();
  await applyConfig({ model: name }, sel || undefined);
  renderRunPanel();
  renderSessionSettings();
}
async function setPermissionEverywhere(mode) {
  const sel = $('#permSel');
  if (sel) sel.value = mode;
  runState.permissionMode = mode;
  runState.permissionSource = 'explicit';
  renderSessionSettings();
  renderWorkStatus();
  await applyConfig({ permission: mode }, sel || undefined);
  renderSessionSettings();
}
function setPresetEverywhere(name) {
  const sel = $('#presetSel');
  if (sel) sel.value = name || '';
  presetPicked();
  renderSessionSettings();
  renderRunPanel();
}

// —— 命令面板：数据全部来自既有 API 快照（打开时刷新一次，不是轮询） ——
let paletteOpen = false, paletteSelected = 0, paletteItems = [], paletteButtons = [], paletteOpener = null;
function paletteSources() {
  return {
    sessions: sessionsCache,
    workspaces: workspacesCache,
    currentWorkspace: currentWorkspaceName,
    models: modelsCache,
    presets: presetData,
    compactAvailable,
  };
}
function paletteActions() {
  return {
    newChat: () => $('#newChat').click(),
    switchSession: (file) => { const sel = $('#sessions'); if (!sel) return; sel.value = file; sel.dispatchEvent(new Event('change')); },
    switchWorkspace: (name) => applyWorkspaceSwitch(name),
    newWorkspace: () => { const sel = $('#wsSel'); if (!sel) return; sel.value = '__add__'; sel.dispatchEvent(new Event('change')); },
    setModel: (name) => setModelEverywhere(name),
    setPreset: (name) => setPresetEverywhere(name),
    setPermission: (mode) => setPermissionEverywhere(mode),
    stop: () => stopTurnFromButton(),
    openShortcuts: () => openShortcutSheet(),
    toggleRunPanel: () => toggleRunPanel(),
    toggleTheme: () => { const cur = document.documentElement.getAttribute('data-theme'); setThemePreference(cur === 'dark' ? 'light' : 'dark'); },
    openSettings: (panel) => openSettingsPanel(panel),
    openDiagnostics: () => openDiagnostics(),
    compact: () => renderBanner({ text: '⚠ Web 端没有 /compact 端点（只有 CLI 有），本入口未启用。', warn: true }),
  };
}
function paintPalette() {
  paletteButtons.forEach((b, i) => b.setAttribute('aria-selected', String(i === paletteSelected)));
  const active = paletteButtons[paletteSelected];
  const inp = $('#paletteInput');
  if (inp) inp.setAttribute('aria-activedescendant', active ? active.id : '');
  if (active && active.scrollIntoView) { try { active.scrollIntoView({ block: 'nearest' }); } catch { /* 桩 DOM 无布局 */ } }
}
function renderPalette() {
  const list = $('#paletteList'); if (!list) return;
  const q = ($('#paletteInput') && $('#paletteInput').value) || '';
  paletteItems = paletteFilter(buildPaletteCommands(paletteSources(), paletteActions()), q);
  paletteButtons = [];
  list.innerHTML = '';
  if (!paletteItems.length) {
    const empty = document.createElement('div'); empty.className = 'palette-empty';
    empty.textContent = '没有匹配项 —— 试试「模型 / 会话 / 权限 / 设置」';
    list.appendChild(empty);
    paletteSelected = 0;
    paintPalette();
    return;
  }
  let group = '';
  paletteItems.forEach((cmd, i) => {
    if (cmd.group !== group) {
      group = cmd.group;
      const g = document.createElement('div'); g.className = 'pgroup-label'; g.textContent = group;
      list.appendChild(g);
    }
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'pitem'; b.id = 'pitem-' + i;
    b.setAttribute('role', 'option'); b.setAttribute('aria-selected', 'false');
    b.innerHTML = paletteItemHtml(cmd);
    b.onclick = () => runPaletteCommand(i);
    b.onmousemove = () => { if (paletteSelected !== i) { paletteSelected = i; paintPalette(); } };
    list.appendChild(b);
    paletteButtons.push(b);
  });
  if (paletteSelected >= paletteItems.length) paletteSelected = Math.max(0, paletteItems.length - 1);
  paintPalette();
}
/**
 * 打开命令面板（⌘K）。`initialQuery` 用于「右键 → 搜索选中内容…」：直接带着选中文本打开。
 * @param {string} [initialQuery]
 */
async function openPalette(initialQuery) {
  paletteOpener = document.activeElement;
  paletteOpen = true;
  const mask = $('#paletteMask');
  if (mask) openOverlay(mask, { labelledBy: 'paletteTitle', onClose: closePalette, initialFocus: () => $('#paletteInput') });
  const inp = $('#paletteInput'); if (inp) inp.value = String(initialQuery || '');
  paletteSelected = 0;
  renderPalette();
  try { await refreshSessions(); } catch { /* 网络失败：仍显示缓存命令 */ }
  try { await refreshWsSel(); } catch { /* 同上 */ }
  if (paletteOpen) { renderPalette(); try { $('#paletteInput').focus(); } catch { /* ignore */ } }
}
function closePalette() {
  const mask = $('#paletteMask');
  paletteOpen = false;
  if (mask) closeOverlay(mask);
  if (paletteOpener && paletteOpener.focus) { try { paletteOpener.focus(); } catch { /* ignore */ } }
}
function togglePalette() { if (paletteOpen) closePalette(); else openPalette(); }
function runPaletteCommand(i) {
  const cmd = paletteItems[i]; if (!cmd) return;
  closePalette();
  try {
    const p = cmd.run && cmd.run();
    if (p && typeof p.catch === 'function') p.catch((err) => renderBanner({ text: '⚠ 命令执行失败：' + ((err && err.message) || '未知错误'), warn: true }));
  } catch (err) {
    renderBanner({ text: '⚠ 命令执行失败：' + ((err && err.message) || '未知错误'), warn: true });
  }
}
$('#paletteBtn').onclick = () => openPalette();
$('#paletteInput').addEventListener('input', () => { paletteSelected = 0; renderPalette(); });
$('#paletteInput').addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    paletteSelected = paletteNext(e.key, paletteSelected, paletteItems.length);
    paintPalette();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    runPaletteCommand(paletteSelected);
  }
});
$('#paletteMask').addEventListener('mousedown', (e) => { if (e.target === $('#paletteMask')) closePalette(); });

// —— 快捷键表 ——
function openShortcutSheet() { openOverlay($('#shortcutMask'), { labelledBy: 'shortcutTitle', onClose: closeShortcutSheet, initialFocus: () => $('#shortcutClose') }); }
function closeShortcutSheet() { closeOverlay($('#shortcutMask')); }
function toggleShortcutSheet() { const m = $('#shortcutMask'); if (!m) return; if (m.hidden) openShortcutSheet(); else closeShortcutSheet(); }
$('#shortcutClose').onclick = closeShortcutSheet;
$('#shortcutMask').addEventListener('mousedown', (e) => { if (e.target === $('#shortcutMask')) closeShortcutSheet(); });

// —— 空态（v2 §4.7 / M3，轻量化）：一行标题「开始一轮对话」+ 三张可点击示例卡 + 一行小字；
//    配置状态收成标题右侧两个小 chip（模型 / 工作空间），不再有编号步骤列表。
// v0.8.1：每次「进入」空态抽一次示例（办公/生活/编程各 1 条，随机顺序）。用一次性标记，
// 保证输入/重绘（renderEmptyState 被频繁调用）时不抖动；离开空态后重置，下次新建对话再抽。
let emptyExamplesDrawn = false;
function fillExampleTask(text) {
  input.value = String(text == null ? '' : text);
  try { input.dispatchEvent(new Event('input', { bubbles: true })); } catch { /* 桩 DOM 无 Event */ }
  try { input.focus(); } catch { /* ignore */ }
  try { input.setSelectionRange(input.value.length, input.value.length); } catch { /* ignore */ }
  renderEmptyState();
}
/** 示例池 category → 卡片上的中文小标签（随机池本身不变，只影响展示文案）。 */
function exampleCategoryLabel(category) {
  const c = String(category || '');
  if (c === 'office') return '办公';
  if (c === 'life') return '生活';
  if (c === 'code') return '编程';
  return c || '示例';
}
/** 写一个空态 chip：文本 / 警示色 / title 一起更新（缺 Key 的红色由 .es-chip-warn 控制）。 */
function setEmptyChip(id, text, warn, title) {
  const el = $(id); if (!el) return;
  el.textContent = text;
  if (el.classList) el.classList.toggle('es-chip-warn', Boolean(warn));
  if (title) el.setAttribute('title', title);
}
function renderEmptyState() {
  const es = $('#emptyState'); if (!es) return;
  const show = shouldShowEmpty(chatEl.children.length, generating);
  es.hidden = !show;
  if (!show) { emptyExamplesDrawn = false; return; }
  if (!emptyExamplesDrawn) {
    emptyExamplesDrawn = true;
    const picks = pickExamples({ count: 3 });
    const btns = es.querySelectorAll ? es.querySelectorAll('.es-ex') : [];
    for (let i = 0; i < btns.length && i < picks.length; i += 1) {
      btns[i].textContent = picks[i].text;
      btns[i].setAttribute('data-example', picks[i].text);
      btns[i].setAttribute('data-cat', exampleCategoryLabel(picks[i].category));
    }
  }
  const md = modelDisplay(currentModelEntry());
  const hasModel = Boolean(md.name);
  const keyMissing = modelKeyReady === false || !hasModel;
  // 模型 chip：缺 Key 时红色「未配置 Key」（点击打开设置 › 模型与端点）；否则显示当前模型 API id。
  setEmptyChip('#esModelChip',
    keyMissing ? '模型：未配置 Key' : '模型：' + md.name,
    keyMissing,
    keyMissing ? '还没有可用 API Key：点击打开 ⚙ 设置 ›「模型与端点」填 Key' : '模型：点击打开会话设置（模型 / 预设 / 权限）');
  // 工作空间 chip：未登记时提示选择目录（点击在顶栏下拉里切换 / 登记）。
  setEmptyChip('#esWsChip',
    currentWorkspaceName ? '工作空间：' + currentWorkspaceName : '工作空间：未登记（点此选择目录）',
    false,
    currentWorkspaceName ? '工作空间：' + currentWorkspaceName : '未登记工作空间：点击后在顶栏下拉里切换，或用系统目录选择器登记');
}
$('#emptyState').addEventListener('click', (e) => {
  const ex = e.target.closest ? e.target.closest('[data-example]') : null;
  if (ex) { fillExampleTask(ex.getAttribute('data-example')); return; }
  const act = e.target.closest ? e.target.closest('[data-es-act]') : null;
  if (!act) return;
  if (act.getAttribute('data-es-act') === 'model') {
    if (modelKeyReady === false) openSettingsPanel('models');
    else openSessionSheet();
  } else {
    const sel = $('#wsSel');
    if (sel) { try { sel.focus(); } catch { /* ignore */ } }
    renderBanner({ text: '工作空间在顶栏下拉里切换；点「＋ 新建工作空间…」可用系统目录选择器登记。' });
  }
});
input.addEventListener('input', () => renderEmptyState());

// —— 设置 ›「能力与平台」：从 capability-matrix.js 的单一真源渲染 9 行矩阵 + 平台限制 ——
// 行带 .cfg-searchable + data-kw，复用设置搜索（collectSettingRows / applySettingsFilter）。
function renderCapabilityMatrix() {
  const head = $('#capHeadRow'); const body = $('#capBody'); if (!head || !body) return;
  head.textContent = '';
  for (const col of CAPABILITY_COLUMNS) {
    const th = document.createElement('th'); th.textContent = col; head.appendChild(th);
  }
  body.textContent = '';
  for (const row of CAPABILITY_ROWS) {
    const tr = document.createElement('tr');
    tr.className = 'cfg-searchable cap-row';
    tr.setAttribute('data-kw', rowSearchText(row));
    const nameTd = document.createElement('td'); nameTd.textContent = row.name; tr.appendChild(nameTd);
    for (const available of [row.cli, row.webui]) {
      const td = document.createElement('td');
      td.className = 'cap-cell ' + (available ? 'cap-yes' : 'cap-no');
      td.textContent = cellMark(available);
      td.setAttribute('aria-label', available ? '可用' : '未接入');
      tr.appendChild(td);
    }
    const noteTd = document.createElement('td'); noteTd.className = 'cap-note'; noteTd.textContent = row.note; tr.appendChild(noteTd);
    // CLI ✓ 的源码证据挂在 title 上，用户悬停即可核对（测试另做逐条断言）。
    if (row.evidence && row.evidence.label) tr.setAttribute('title', row.evidence.label);
    body.appendChild(tr);
  }
  const limits = platformLimits(currentPlatform());
  const box = $('#capLimits');
  if (box) {
    box.textContent = limits.join(' · ');
    box.setAttribute('data-kw', platformLimitSearchText(currentPlatform()));
  }
  // v0.13.2 U6：四态验证矩阵（同一单一真源；与 9 行可用性矩阵相邻渲染）。
  renderCapabilityVerification();
}

/**
 * v0.13.2 U6：能力四态验证矩阵渲染（代码支持 / 本地测试 / 线上已验证 / 真机已验证）。
 * 数据来自 capability-matrix.js#CAPABILITY_VERIFY_ROWS；「未验证」照实显示，不拿单测冒充真机。
 * 行同样带 .cfg-searchable + data-kw → 复用设置搜索过滤。
 */
function renderCapabilityVerification(){
  const head=$('#capVerifyHeadRow'), body=$('#capVerifyBody'); if(!head||!body) return;
  const legend=$('#capVerifyLegend'); if(legend) legend.textContent=VERIFY_LEGEND;
  head.textContent='';
  for(const col of CAPABILITY_VERIFY_COLUMNS){ const th=document.createElement('th'); th.textContent=col; head.appendChild(th); }
  body.textContent='';
  for(const row of CAPABILITY_VERIFY_ROWS){
    const tr=document.createElement('tr');
    tr.className='cfg-searchable cap-row cap-verify-row';
    tr.setAttribute('data-kw', verifyRowSearchText(row));
    const nameTd=document.createElement('td'); nameTd.textContent=row.name; tr.appendChild(nameTd);
    for(const state of [row.code, row.local, row.live, row.device]){
      const td=document.createElement('td');
      const text=verifyCell(state);
      td.className='cap-cell '+(text==='✓'?'cap-yes':text==='—'?'cap-no':'cap-unknown');
      td.textContent=text;
      td.setAttribute('aria-label', text==='✓'?'已验证':text==='—'?'不支持':'未验证');
      tr.appendChild(td);
    }
    tr.title=(row.liveEvidence?('线上证据：'+row.liveEvidence+'；'):'')+
      (row.localTests&&row.localTests.length?('本地测试：'+row.localTests.join('、')):'');
    body.appendChild(tr);
  }
}

// —— 设置搜索：输入即过滤字段（不匹配项带 hidden），命中项高亮 ——
function collectSettingRows() {
  return [...document.querySelectorAll('#cfgModal .cfg-row, #cfgModal .cfg-hint, #cfgModal .cfg-searchable')].map((el) => ({ el, text: settingsRowSearchText(el) }));
}
function runSettingsSearch(q) {
  const rows = collectSettingRows();
  const hits = applySettingsFilter(rows, q);
  const count = $('#cfgSearchCount');
  if (count) count.textContent = String(q || '').trim() ? hits + ' 项匹配' : '';
  const searching = String(q || '').trim().length > 0;
  if (searching) {
    const first = rows.find((r) => !r.el.hidden && r.el.closest && r.el.closest('.cfg-panel'));
    if (first) showCfgPanel(first.el.closest('.cfg-panel').dataset.panel || cfgPanel);
    document.querySelectorAll('#cfgModal .cfg-nav-btn').forEach((b) => {
      // v0.13.2 U6：一个导航组可含多个既有面板（data-sections）；命中任一即不算 no-hit。
      const sections = new Set(cfgSectionsFor(b));
      const any = rows.some((r) => !r.el.hidden && r.el.closest && r.el.closest('.cfg-panel') && sections.has(r.el.closest('.cfg-panel').dataset.panel));
      b.classList.toggle('no-hit', !any);
    });
  } else {
    document.querySelectorAll('#cfgModal .cfg-nav-btn').forEach((b) => b.classList.remove('no-hit'));
    showCfgPanel(cfgPanel);
  }
}
$('#cfgSearch').addEventListener('input', (e) => runSettingsSearch(e.target.value));

// —— 诊断 / 日志路径（不新增后端；路径来自 /api/state 的 home/workingDir） ——
function openDiagnostics() {
  const box = $('#diagRows'); if (!box) return;
  box.innerHTML = '';
  const home = homeDir || '~/.mingdao';
  const items = [
    ['日志目录', home.replace(/\/$/, '') + '/logs/'],
    ['Web 日志', home.replace(/\/$/, '') + '/logs/web-server.log'],
    ['配置文件', home.replace(/\/$/, '') + '/config.json'],
    ['工作目录', workingDirCache || '—'],
    ['当前工作空间', currentWorkspaceName || '—'],
  ];
  for (const [k, v] of items) {
    const row = document.createElement('div'); row.className = 'diag-row';
    const kk = document.createElement('span'); kk.className = 'diag-k'; kk.textContent = k;
    const vv = document.createElement('span'); vv.className = 'diag-v'; vv.textContent = v;
    const cp = document.createElement('button'); cp.type = 'button'; cp.textContent = '复制';
    cp.onclick = () => copyToClipboard(v).then(() => { cp.textContent = '已复制'; setTimeout(() => { cp.textContent = '复制'; }, 1200); });
    row.appendChild(kk); row.appendChild(vv); row.appendChild(cp);
    box.appendChild(row);
  }
  openOverlay($('#diagModal'), { labelledBy: 'diagTitle', onClose: closeDiagnostics, initialFocus: () => $('#diagClose') });
}
/** 关闭诊断弹窗（关闭按钮与 Esc 共用）。 */
function closeDiagnostics() { closeOverlay($('#diagModal')); }
$('#diagClose').onclick = closeDiagnostics;

// —— 全局键盘：⌘K / ⌘/ / Esc 分层 / ⌘Enter（输入法组合期一律忽略） ——
document.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.defaultPrevented) return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); togglePalette(); return; }
  if (mod && (e.key === '/' || e.key === '?')) { e.preventDefault(); toggleShortcutSheet(); return; }
  if (mod && e.key === 'Enter' && document.activeElement === input) { e.preventDefault(); send(); return; }
  // v0.14.0 §6.2：⌘/Ctrl+I = 增强提示词（可选快捷键）。只在 WebUI 内捕获并 preventDefault（避免浏览器
  // 把 ⌘I/Ctrl+I 当其它动作）；浮层打开、或焦点不在输入区/增强按钮/页面主体时不触发（减少误触）。
  if (mod && !e.shiftKey && !e.altKey && (e.key === 'i' || e.key === 'I') && !overlayStack.length) {
    const ae = document.activeElement;
    if (ae === input || ae === $('#enhanceBtn') || ae === document.body) { e.preventDefault(); void enhanceInput(); return; }
  }
  if (e.key === 'Escape') {
    // 浮层（设置/命令面板/快捷键表/会话设置/诊断/目录/预览/菜单/确认框）已由 U1-1 的
    // overlay 栈在 capture 阶段统一处理（Esc = 关栈顶并 stopImmediatePropagation），这里只剩非浮层分层。
    // v0.14.0 §6.2：增强提示词面板在最上层（非模态行内面板）：Esc 取消在飞请求并关闭，焦点回输入框。
    if (enhanceEscape()) { e.preventDefault(); if (e.stopImmediatePropagation) e.stopImmediatePropagation(); return; }
    if (document.body.classList.contains('run-drawer')) { e.preventDefault(); setRunPanel(false); return; }
    if (activeAsk) return; // 内联确认自己的 Esc 处理器负责（拒绝，不是停止）
    if (generating) { e.preventDefault(); stopTurnFromButton(); return; }
  }
});

function attachTrajMeta(msg){
  // §3.73：不再插入 #chat 里的旧轨迹按钮卡；每轮只留一行摘要。
  updateTraceSummary(msg);
}
function openTraj(msg){
  const list=$('#tjList'); list.innerHTML='';
  const tools=msg._traj.filter(x=>x.kind==='tool');
  const subs=tools.filter(x=>x.name==='task');
  $('#tjSummary').textContent='（'+(msg._steps||tools.length)+' 步 · '+subs.length+' 个子 Agent）';
  let turnN=0;
  for(const e of msg._traj){
    if(e.kind==='turn'){ turnN+=1;
      const t=document.createElement('div'); t.className='tj-turn'; t.textContent='第 '+turnN+' 回合'; list.appendChild(t);
      continue;
    }
    const isSub=e.name==='task';
    const ico={'read':'📄','write':'✏️','edit':'✎','bash':'⚙','grep':'🔎','glob':'🔎','ls':'📁','task':'🤖','skill':'🧩','todo':'☑','undo':'↩'}[e.name]||'🔌';
    const args = e.name==='bash' ? (e.args&&e.args.command) : (e.args&&(e.args.path||e.args.pattern||e.args.name||e.args.question||''))||'';
    const div=document.createElement('div'); div.className='tj-item'+(isSub?' tj-sub':'');
    const subLabel=isSub?'子 Agent：':'';
    div.innerHTML='<div class="tj-head"><span>'+ico+'</span><span class="u-nowrap">'+esc(subLabel+e.name)+'</span><span class="tj-args">'+esc(String(args).slice(0,80))+'</span><span class="u-end u-faint">'+(e.done?(e.denied?'✖ '+esc(e.denied):'✓'+(e.durationMs!=null?' '+e.durationMs+'ms':'')):'执行中…')+'</span></div>';
    const body=document.createElement('div'); body.className='tj-body';
    if(isSub){
      const q=document.createElement('div'); q.textContent='任务：'+(e.args&&(e.args.question||e.args.prompt)); body.appendChild(q);
      const rl=document.createElement('div'); rl.textContent='结果：'; body.appendChild(rl);
      body.appendChild(textBody(resultText(e.result))); // v0.6.2：可展开，不再静默截断到 1500 字
    }else if(e.result!==undefined){
      const ap=document.createElement('div'); ap.textContent='参数：'+truncText(JSON.stringify(e.args||{}), 500); body.appendChild(ap);
      const ar=document.createElement('div'); ar.textContent='结果：'; body.appendChild(ar);
      body.appendChild(textBody(resultText(e.result))); // v0.6.2：可展开，不再静默截断到 1500 字
    }else{
      body.textContent='参数：'+truncText(JSON.stringify(e.args||{}), 500);
    }
    div.appendChild(body);
    div.onclick=(ev)=>{ if(ev.target.closest('.tj-body')) return; div.classList.toggle('open'); };
    // 点击标题定位到聊天中的对应工具卡
    list.appendChild(div);
  }
  // §3.82：轨迹详情在右栏「轨迹」标签；§3.90 起窄条不再有 🧭 入口，旧面板渲染保留但不再挂可见入口。
  activateRailTab('trace');
}
// 面板布局同步：§3.82 起轨迹/子代理/任务/仪表盘都在右栏标签页内，
// 右栏是否显示只由 runPanelOpen 决定；旧的四条 body 推开 class 不再使用（CSS 规则保留不动）。
function syncPanelLayout(){
  document.body.classList.remove('traj-open','sub-open','tasks-open','dash-open');
  const narrow=layoutClassesFor(window.innerWidth||0).narrowRun;
  const showRun=Boolean(runPanelOpen);
  const rp=$('#runPanel'); if(rp) rp.hidden=!showRun;
  document.body.classList.toggle('run-open', showRun&&!narrow);
  document.body.classList.toggle('run-drawer', showRun&&narrow);
  // §3.73：窄屏右栏收起时，轨迹/子Agent 在对话流末尾显示；右栏（抽屉）一开就让位。
  syncTraceDock();
}
$('#tjClose').onclick=()=>{ setRunPanel(false); };
// §3.90：窄条 🧭 入口已删除（与右栏「轨迹」标签重复）；轨迹只在右栏标签可达。
function renderSubPanel(){
  const count=sessionSubs.length;
  const badge=$('#subBadge'); if(badge){ badge.style.display=count>0?'':'none'; badge.textContent=count>99?'99+':String(count); }
  $('#sbCount').textContent=count>0?('（'+count+' 个）'):'';
  if($('#subPanel').hidden) return;
  const list=$('#sbList'); list.innerHTML='';
  for(const sub of [...sessionSubs].reverse()){
    const div=document.createElement('div'); div.className='sb-item';
    div.innerHTML='<div class="sb-q">🤖 '+esc(sub.question.slice(0,60))+'</div><div class="sb-meta">'+(sub.durationMs!=null?sub.durationMs+'ms · ':'')+((sub.result&&sub.result.ok===false)?'失败':'完成')+'</div>';
    const body=document.createElement('div'); body.className='sb-body';
    const sq=document.createElement('div'); sq.textContent='任务：'+sub.question; body.appendChild(sq);
    const sl=document.createElement('div'); sl.textContent='结果：'; body.appendChild(sl);
    body.appendChild(textBody(resultText(sub.result))); // v0.6.2：子代理汇报可展开全文（用户报过被截断）
    div.appendChild(body);
    div.onclick=(e)=>{ if(e.target.closest('.sb-body')) return; div.classList.toggle('open'); };
    list.appendChild(div);
  }
  if(!count) list.innerHTML='<div class="empty u-faint u-caption u-empty-lg">本会话还没有子 Agent（task 工具会派生子 Agent）</div>';
}
// §3.90：窄条 🤖 入口已删除（与右栏「子Agent」标签重复）；子Agent 只在右栏标签可达。
$('#sbClose').onclick=()=>{ setRunPanel(false); };
// —— 任务面板（多会话并行） ——
function setBtn(){
  // §138：停止点击后立刻有可见反馈（「停止中…」+ 禁用防连点），回合真正收尾后由 finally 复位。
  if(stopping){ sendBtn.textContent='■ 停止中…'; sendBtn.className='danger'; sendBtn.disabled=true; return; }
  // v0.15.0（I-02/I-04）：停止符号统一 ■；空输入且无附件时禁用发送（生成中除外——此时是「停止」）。
  const empty = !input.value.trim() && !attachments.length;
  sendBtn.textContent = generating ? '■ 停止' : '发送';
  sendBtn.className = generating ? 'danger' : 'primary';
  sendBtn.disabled = generating ? false : empty;
}
const lastBgStatus = new Map(); // 后台任务状态跟踪（完成/失败转换 → 聊天横幅反馈）
async function updateTasksPanel(){
  if(typeof document!=='undefined'&&document.hidden) return; // v0.13.2 U4-3：标签页隐藏时暂停轮询（回前台立刻补一次）
  const r=await fetch('/api/tasks').catch(()=>null); if(!r) return;
  const j=await r.json(); const list=$('#tpList'); list.innerHTML='';
  // 质检（等待状态静默）：后台任务（worker/调度）并入计数与面板；状态转换时在聊天区弹可见横幅
  bgRunning=(Number(j.running)||0)+(Number(j.bgRunning)||0);
  bgTasks=j.background||[];
  for(const t of (j.background||[])){
    const prev=lastBgStatus.get(t.id);
    if(prev && prev.status==='running' && t.status!=='running'){
      if(t.status==='done') renderBanner({text:'✅ 后台任务「'+esc(String(t.message||'').slice(0,30)||'任务')+'」已完成'+(t.durationMs!=null?'（用时 '+(t.durationMs/1000).toFixed(1)+' 秒）':'')});
      else if(t.status==='capped') renderBanner({text:'⚠ 已达步数上限，任务未完成（可续跑）——直接发送消息即可从断点继续。', warn:true});
      else if(t.status==='failed') renderBanner({text:'✖ 后台任务「'+esc(String(t.message||'').slice(0,30)||'任务')+'」失败：'+esc(String(t.error||'').slice(0,60))});
    }
    lastBgStatus.set(t.id,{status:t.status});
  }
  renderWorkStatus();
  $('#tpCount').textContent='（'+j.running+' 运行中 / 上限 '+j.maxConcurrent+'）';
  // 审计（第二问无反应修复）：generating 改为「本轮在途」本地状态，由 send/finally 维护，
  // 不再由 /api/tasks 轮询推导——任务面板瞬时波动或一次轮询失败曾让按钮永久卡在停止态，
  // 后续发送全部静默。面板仅展示，不参与按钮状态。
  for(const t of j.tasks){
    const div=document.createElement('div'); div.className='tp-item';
    const dot = t.status==='running'?'tp-run':(t.status==='done'?'tp-done':'tp-bad');
    const secs = t.status==='running'?'…':' '+(t.durationMs/1000).toFixed(1)+'s';
    div.innerHTML='<div class="tp-title">'+esc(t.message||'任务')+'</div><div class="tp-meta"><span class="tp-dot '+dot+'"></span>'+t.status+secs+'</div>';
    if(t.status==='running'){ const b=document.createElement('button'); b.textContent='中断'; b.className='danger btn-mini'; b.onclick=async()=>{ const r=await stopTurn(t.id); if(!r.ok) renderBanner({text:'⚠ 中断「'+String(t.message||t.id).slice(0,30)+'」失败：'+r.why, warn:true}); updateTasksPanel(); }; div.querySelector('.tp-meta').appendChild(b); }
    list.appendChild(div);
  }
  for(const t of (j.background||[])){
    const div=document.createElement('div'); div.className='tp-item';
    const dot = t.status==='running'?'tp-run':(t.status==='done'?'tp-done':'tp-bad');
    const secs = t.status==='running'?'…':(t.durationMs!=null?' '+(t.durationMs/1000).toFixed(1)+'s':'');
    const kindLabel = t.kind==='schedule'?'⏰ ':(t.kind==='worker'?'🛠 ':'');
    div.innerHTML='<div class="tp-title">'+kindLabel+esc(t.message||t.id||'任务')+'</div><div class="tp-meta"><span class="tp-dot '+dot+'"></span>'+t.status+secs+'</div>';
    list.appendChild(div);
  }
}
setInterval(updateTasksPanel, 2000);
// 费用徽标：今日费用 / 缓存命中率 / 护栏（15s 刷新）；点击展开省钱仪表盘
async function refreshCostBadge(){
  if(typeof document!=='undefined'&&document.hidden) return; // v0.13.2 U4-3：标签页隐藏时暂停轮询（回前台立刻补一次）
  const r=await fetch('/api/cache-stats',{cache:'no-store'}).catch(()=>null); if(!r) return;
  const j=await r.json().catch(()=>null); if(!j) return;
  const bd=j.breakdown||{}; const gd=j.guard||null; const sm=j.summary||{};
  // v0.16.0 U-CACHE：有子代理用量时分开显示「主代理」与「含子代理总」命中率；无子代理保持旧文案。
  const hasSub=Number(bd.subCalls||0)>0||bd.subRate!=null;
  // v0.4.3：本地/自定义模型无定价时费用恒 0——此前显示「¥0.0000」被误读为「无统计」。
  // 有用量但累计费用为 0 即判定为无计价模型，明确标注而非含糊 ¥0。
  let t;
  if ((sm.turns||0) > 0 && (bd.totalCost||0) === 0) {
    t='📊 本地模型不计费 · 累计 ↑'+(sm.prompt||0)+' ↓'+(sm.completion||0)+' tokens';
  } else {
    t='📊 今日 ≈¥'+(bd.today||0).toFixed(4);
    if(bd.rate!=null) t+=hasSub?(' · 含子代理总命中 '+(bd.rate*100).toFixed(0)+'% · 主代理命中 '+(bd.mainRate!=null?(bd.mainRate*100).toFixed(0)+'%':'—')):(' · 命中 '+(bd.rate*100).toFixed(0)+'%');
    if(gd&&gd.limit>0&&gd.cost!=null) t+=' · 护栏 '+(gd.cost/gd.limit*100).toFixed(0)+'%';
  }
  // v0.13.0 U3-4：今日有「未完整计价」记录时显式说明（金额仍只累计已记录费用，不把未知当 0）。
  if((bd.todayIncompleteCostCount||0)>0) t+=' · ⚠ 未完整计价 '+bd.todayIncompleteCostCount+' 次';
  const badge=$('#rpCostBadge'); if(badge) badge.textContent=t;
  if(!$('#dashPanel').hidden) renderDashboard(j);
}
refreshCostBadge(); setInterval(refreshCostBadge, 15000);
// v0.13.2 U4-3：document.hidden 时上面两个轮询直接早退；回前台（visibilitychange）立刻各补一次，
// 不新增任何定时器/接口（数据源仍是 /api/tasks 与 /api/cache-stats）。
if(typeof document!=='undefined'&&document.addEventListener) document.addEventListener('visibilitychange',()=>{ if(!document.hidden){ updateTasksPanel(); refreshCostBadge(); } });
// v2 M2 §4.5：费用徽标从顶栏移入右栏「本轮运行」卡片（#rpCostBadge）——点击仍打开「仪表盘」标签，
// 功能保留（原有 📊 内容仍在 #dashPanel 里；关闭用 ✕/收起）。数据源未变：既有 15s /api/cache-stats。
const rpCostBadgeEl=$('#rpCostBadge');
if(rpCostBadgeEl) rpCostBadgeEl.onclick=()=>{
  activateRailTab('dash');
};
$('#dashClose').onclick=()=>{ setRunPanel(false); };
// v2 M2 §3.14「一个状态一个出口」：底部累计统计条 #statusBar 已删除（它的 6 个数字只在运行条摘要
// + 右栏「本轮运行」/「仪表盘」出现）。缓存命中口径文案 CACHE_HIT_TITLE 仍由仪表盘那行小字消费。
// v2 M2 §4.5：顶栏「任务」按钮已删除——右栏四标签「任务」（#rtTasks）是唯一入口（能力不丢）。
$('#tpClose').onclick=()=>{ setRunPanel(false); };

// v2 M2 §4.5：顶栏「路由 · 沙箱」徽标（#envBadge）移入右栏「本轮运行 › 概览 › 会话配置」一行。
// 信息一个不丢，只是不再占用顶栏（顶栏不再承担运行/环境信息）。
function setRouteSandbox(j){
  const el=$('#rpEnv'); if(!el) return;
  const x=j||{};
  el.textContent='路由'+(x.routing?'开':'关')+' · 沙箱'+((x.sandbox&&x.sandbox!=='off')?(x.sandboxSupported?x.sandbox:'降级'):'off');
}
// v0.6.21（§3.81）：顶栏「我在哪」——工作空间 › 当前会话。数据只取既有 currentWorkspaceName /
// sessionsCache / currentSession，不新增后端字段。会话列表或工作空间刷新后同步更新。
function renderCrumb(){
  const w=$('#crumbWs'); if(w) w.textContent=currentWorkspaceName||'工作空间';
  const cur=sessionsCache.find((s)=>s&&s.file===currentSession);
  const c=$('#crumbSession'); if(c) c.textContent=cur?(cur.label||cur.file):(currentSession?String(currentSession).replace(/\.jsonl$/,''):'新对话');
  const crumb=$('#crumb');
  if(crumb) crumb.title='当前会话：'+((c&&c.textContent)||'新对话')+'（点击重命名）';
  syncSideNavActive();
}
async function refreshSessions(q){
  const u=q?'/api/sessions?q='+encodeURIComponent(q):'/api/sessions';
  const r=await fetch(u).catch(()=>null); if(!r)return;
  const j=await r.json();
  sessionsCache=Array.isArray(j.sessions)?j.sessions:[];
  sessionsGroupedCache=groupSessionsByUpdatedAt(sessionsCache); // 一次性分组（性能：不在渲染时重算）
  const sel=$('#sessions'); sel.innerHTML='<option value="">历史会话</option>';
  for(const g of sessionsGroupedCache){
    // 原生 optgroup 的组标题由系统渲染：不可点击、不可折叠——正好符合"保持简单"。
    const og=document.createElement('optgroup'); og.label=g.title;
    for(const s of g.items){ const o=document.createElement('option'); o.value=s.file; o.textContent=s.label; og.appendChild(o); }
    sel.appendChild(og);
  }
  // §3.88：左栏只读同一份分组缓存（不额外请求/不轮询）；§3.90 同步折叠标题上的会话数
  const recentN = renderSideNavSessions($('#sideNavSessions'), sessionsGroupedCache, currentSession, pickSessionFromSideNav);
  updateRecentCount(recentN);
  if(currentSession&&!q) sel.value=currentSession;
  renderCrumb();
}
// v2 M2 §4.5：顶栏搜索输入框已删除——搜索并入 ⌘K 面板（#paletteInput），
// 面板命令表已包含「会话 / 工作空间 / 模型 / 预设 / 权限 / 设置项」全部分组（paletteFilter 过滤）。
// v2 M2 §4.5：顶栏「会话标题」可点重命名——复用既有 POST /api/session {action:'rename'}（与左栏会话管理同一接口），
// 不新增后端能力；重命名后 refreshSessions 会同步左栏与 #sessions/⌘K 的会话名。
async function renameCurrentSession(){
  if(!currentSession){ renderBanner({ text: '还没有会话可重命名——先发一条消息开始第一轮。' }); return; }
  const cur=sessionsCache.find((s)=>s&&s.file===currentSession);
  const t=await uiPrompt('重命名当前会话：', (cur&&(cur.label||cur.file))||String(currentSession).replace(/\.jsonl$/,''));
  if(!t) return;
  const rr=await fetch('/api/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'rename',file:currentSession,title:t})});
  const jj=await rr.json().catch(()=>({error:'重命名请求失败'}));
  if(jj.ok){ await refreshSessions(); renderBanner({ text: '✓ 会话已重命名为「'+t+'」' }); }
  else renderBanner({ text: '⚠ 重命名失败：'+(jj.error||'未知原因'), warn: true });
}
$('#crumb').onclick=()=>{ renameCurrentSession(); };
// v2 M2 §4.5 更新入口：Web 端**没有** /api/update 端点（不造"点了没反应"的按钮）——
// 这里给出当前版本的升级方式；桌面版由外壳在启动时自动检查更新。
$('#updateBtn').onclick=()=>{
  // v0.14.1：桌面壳内直接触发主进程真实检查更新（此前这里给的 Web/CLI 提示对桌面用户不成立）；
  // 浏览器/Web 端没有 /api/update，仍给升级路径说明。
  const d = window.__MDH_DESKTOP__;
  if (d && d.isDesktop === true && typeof d.checkForUpdates === 'function') { Promise.resolve(d.checkForUpdates()).catch(()=>{}); return; }
  uiAlert('检查更新：CLI / Web 端执行 npm i -g mingdao-harness@latest 后重启服务；桌面版在下次启动时自动检查更新。本页不联网检查版本（Web 服务端未提供 /api/update，不造点了没反应的入口）。');
};
// 思考模式 / 推理等级（v0.2.8）：与模型选择并列在输入区，按当前模型独立。
// 仅 reasoning 模型显示该下拉（关/低/高/最高）；切换模型时随 /api/state 的 reasoning 字段刷新。
// v0.8.1｜应用模式开关的可见性：由 /api/state 的 `appMode`（服务端 cfg.appApi.enabled 硬总开关）决定。
// v0.12.6（MDH-M-001/L-006）：总开关关闭时**显示但禁用**并写明原因（不再只是隐藏/点了没反应）；
// 开启时 title 披露全局配置、本轮开关、实际模型与数据接收方。服务端 resolveAppGate 是唯一判定。
// 截图脚本演示开启态时可先 `document.querySelector('#appSearchBtn').hidden=false` 再点击。
function applyAppModeUI(enabled, gate){
  const b=$('#appSearchBtn'); if(!b) return;
  const g=gate||{}; if(gate) appModeGateCache=gate;
  const cfgOn=enabled===true||g.enabled===true;
  const base='应用模式：联网搜索 / 深度思考 / 阅读链接（服务端执行，一轮只 1 次请求；会产生搜索/抓取费用） · 应用模式：图片经 Files API 上传，默认 1 小时过期，对话结束后自动删除';
  b.hidden=false;
  b.disabled=!cfgOn;
  b.setAttribute('aria-disabled',cfgOn?'false':'true');
  b.setAttribute('aria-describedby','appDestBar'); // U3-2：数据去向条里说明禁用/缺 Key/回落原因
  if(!cfgOn){
    b.classList.remove('on'); b.setAttribute('aria-pressed','false'); b.textContent='🔍';
    b.title=base+' · 全局配置：关（appApi.enabled 未开启）——本轮开关已禁用；可在 设置 → 应用模式 中开启（保存后立即生效，无需重启）。';
    applyAttachModeHint(false);
    renderAppDestBar();
    return;
  }
  const onNow=b.classList.contains('on');
  const model=String(g.appModel||'deepseek-flash');
  const recipient=String(g.recipient||'DeepSeek 应用接口');
  const fallback=g.fellBack?'（配置的 '+String(g.configured||'')+' 不受支持，将回落）':'';
  b.title=base+' · 全局配置：开 · 本轮：'+(onNow?'开':'关')+' · 实际模型：'+model+fallback+' · 数据接收方：'+recipient;
  applyAttachModeHint(onNow);
  renderAppDestBar();
}

/**
 * v0.13.2 M-08 / v0.14.0（审计 M-11）：应用模式附件规则——文本附件随本轮消息发送（与落盘一致）；
 * 图片经 Files API 上传至数据接收方（默认 1 小时过期，对话结束后自动删除）。按钮 title/aria-label
 * 同步这条规则（不再说"图片暂不支持"）。
 * @param {boolean} on
 */
function applyAttachModeHint(on){
  const at=$('#attachBtn'); if(!at) return;
  at.title='上传图片或文本文件（普通模式图片需支持视觉的模型）'+(on?' · 应用模式：文本附件随消息发送；应用模式：图片经 Files API 上传，默认 1 小时过期，对话结束后自动删除':'');
  // v0.16.0（U-IMG）：应用模式下补充非图片文档提示（不改动上面的既有 title/aria 断言锚点）。
  if(on) at.title+='；非图片文档（PDF/Word/PPT，Web 单文档 ≤20MB）同样经 Files API 上传（默认 1 小时过期，对话结束后自动删除）';
  at.setAttribute('aria-label',on?'添加附件（应用模式：文本随消息发送；图片经 Files API 上传，默认 1 小时过期，对话结束后自动删除）':'添加附件');
}
// v0.14.0（审计 M-11）：/api/state.appApi 的最近一次快照（设置面板回显 + 保存失败回退用）。
let appApiSettingsCache=null;
/**
 * 把 /api/state.appApi（服务端有效配置 + 实际接收方 origin）回显到「应用模式」设置控件。
 * 只读展示模型；数据接收方显示 resolveAppEndpoint 的实际 origin（官方/自定义如实显示）。
 * @param {any} s
 */
function applyAppApiSettingsUI(s){
  if(!s||typeof s!=='object') return;
  appApiSettingsCache=s;
  const setVal=(id,v)=>{ const el=$(id); if(el&&v!==undefined&&v!==null) el.value=String(v); };
  setVal('#appApiSafetySel', ['high','low','off'].includes(s.safetyLevel)?s.safetyLevel:'high');
  setVal('#appApiMaxTokensInput', s.maxTokens||8192);
  setVal('#appApiFileExpiresInput', s.fileExpiresSeconds||3600);
  setVal('#appApiMaxTurnsInput', s.maxTurns||8);
  const cleanup=$('#appApiCleanupChk'); if(cleanup) cleanup.checked=s.cleanupFiles!==false;
  const modelEl=$('#appApiModelText');
  if(modelEl) modelEl.textContent=String(s.resolvedModel||s.model||'deepseek-flash')+(s.fellBack?'（配置的 '+String(s.model||'')+' 不受支持，已回落）':'');
  const recEl=$('#appApiRecipientText');
  if(recEl){
    const origin=String(s.recipientOrigin||'');
    const official=s.recipientOfficial===true;
    recEl.textContent=origin?(official?'DeepSeek 应用接口（'+origin+'）':'自定义端点 '+origin):(s.recipientError?'地址无效：'+s.recipientError:'—');
    recEl.classList.toggle('u-warn', !official);
  }
}

/**
 * v0.13.0 U3-2：应用模式「数据去向条」。数据来自 /api/state 的 appMode + appModeGate（appModeGateCache），
 * 本轮开关取 #appSearchBtn 的 .on，缺 Key 取 /api/state.keyReady。纯视图在 viewmodel#appDestView。
 */
function renderAppDestBar(){
  const bar=$('#appDestBar'); if(!bar) return;
  const b=$('#appSearchBtn');
  const g=appModeGateCache||{};
  const v=appDestView({
    enabled:g.enabled===true,
    on:!!(b&&b.classList.contains('on')),
    model:g.appModel||'deepseek-flash',
    configured:g.configured||'',
    fellBack:g.fellBack===true,
    recipient:g.recipient||'DeepSeek 应用接口',
    keyReady:modelKeyReady,
  });
  bar.textContent='';
  bar.dataset.state=v.state;
  for(let i=0;i<v.segments.length;i++){
    const seg=v.segments[i];
    if(i){ const sep=document.createElement('span'); sep.className='ad-sep'; sep.setAttribute('aria-hidden','true'); sep.textContent='·'; bar.appendChild(sep); }
    const item=document.createElement('span');
    item.className='ad-item'+(seg.kind==='warn'?' ad-warn':seg.kind==='on'?' ad-on':'');
    item.appendChild(document.createTextNode(seg.k+' '));
    const val=document.createElement('b'); val.textContent=seg.v; item.appendChild(val);
    bar.appendChild(item);
  }
  if(v.reason){ const r=document.createElement('span'); r.className='ad-reason'; r.textContent=v.reason; bar.appendChild(r); }
  if(v.attachHint){ const a=document.createElement('span'); a.className='ad-attach'; a.textContent='📎 '+v.attachHint; bar.appendChild(a); }
  // v0.14.0 §6.3：输入区右侧固定「应用模式状态 chip」与数据去向条同源（同一份 appModeGateCache）。
  renderAppModeChip();
}
function applyReasoningUI(reasoning){
  const sel=$('#reasoningSel');
  if(!sel) return;
  const supported = Boolean(reasoning && reasoning.supported);
  sel.hidden = !supported;
  if(!supported) return;
  const effort = reasoning && reasoning.effort ? reasoning.effort : 'high';
  sel.value = ['off','low','high','max'].includes(effort) ? effort : 'high';
}
$('#reasoningSel').onchange=()=>{ applyConfig({reasoningEffort:$('#reasoningSel').value}); };
// v0.4.0 Agent Preset：选中预设时给出「这是什么 / 覆盖了什么」的即时反馈（否则用户不知道各选项作用）
$('#presetSel').onchange=()=>{ presetPicked(); };
function presetPicked(){
  const val=$('#presetSel')?.value||'';
  const p=presetData.find((x)=>x.name===val);
  if(!p){ // 选回「无预设」= 退出预设模式
    runState.presetName='无预设'; renderSessionSettings(); renderRunPanel();
    renderBanner({ text: '已取消预设，恢复默认配置（不注入预设定制段/白名单/权限覆盖）。' }); return;
  }
  const over=[];
  if(Array.isArray(p.tools)) over.push('工具白名单 '+p.tools.length+' 个');
  if(p.permission) over.push('权限 '+p.permission);
  if(p.model) over.push('模型 '+p.model);
  if(p.maxRounds) over.push('maxRounds '+p.maxRounds);
  if(p.maxOutputTokens) over.push('maxOutput '+p.maxOutputTokens);
  if(p.temperature!==undefined) over.push('温度 '+p.temperature);
  if(p.contextBudget) over.push('预算 '+p.contextBudget);
  const summary=over.length?'（覆盖：'+over.join(' · ')+'）':'';
  // v0.6.12：预设声明的权限与你此刻选的权限档不一致时**当场说清楚谁说了算**。
  // 用户实测的困惑正是这里：预设 local-audit 声明 readonly，而他在「权限模式」里选的是自动——
  // 界面上两处各说各话，谁也不提示冲突，于是他看到的是"我选了自动却按只读跑"。
  const permNow=$('#permSel')?.value||'';
  const conflict=(p.permission&&permNow&&p.permission!==permNow)
    ? ' ⚠ 该预设声明权限 '+p.permission+'，与你当前选择的「'+permNow+'」不同——本轮按你的显式选择 '+permNow+' 执行（要按预设跑，请把权限模式切到 '+p.permission+'）。'
    : '';
  runState.presetName=p.label||p.name||'无预设';
  renderSessionSettings(); renderRunPanel();
  renderBanner({ text: '🧩 已选预设「'+(p.label||p.name)+'」：'+(p.description||'（无描述）')+summary+'。随本次发送生效，其余设置保持不变。'+conflict, warn: Boolean(conflict) });
}
async function init(){
  try{
    const r=await fetch('/api/state',{cache:'no-store'}); const j=await r.json();
    const ms=$('#modelSel'); ms.innerHTML='';
    const groups={}; const order=[];
    for(const m of (j.models||[])){ const g=m.providerLabel||'其他'; if(!groups[g]){groups[g]=[];order.push(g);} groups[g].push(m); }
    for(const g of order){
      const og=document.createElement('optgroup'); og.label=g;
      // §3.71：value=API id（选择键）、可见文本=显示名、title 保留来源说明（label/detail）+ API id；§139 仍要求 title 以 m.label 开头。
      for(const m of groups[g]){ const o=document.createElement('option'); o.value=m.id||m.name; o.textContent=m.label||m.id||m.name; o.title=m.label+' · API id: '+(m.id||m.name)+(m.detail&&m.detail!==m.label?' · '+m.detail:''); if((m.id||m.name)===j.model) o.selected=true; og.appendChild(o); }
      ms.appendChild(og);
    }
    if(!(j.models||[]).length){ const o=document.createElement('option'); o.value=j.model; o.textContent=j.model; ms.appendChild(o); }
    modelsCache=Array.isArray(j.models)?j.models:[];
    modelKeyReady=j.keyReady!==false;
    homeDir=String(j.home||'');
    workingDirCache=String(j.workingDir||'');
    compactAvailable=Boolean(j.compact||j.compactEndpoint||j.capabilities&&j.capabilities.compact);
    runState.modelName=String(j.model||'');
    const curEntry=modelsCache.find((m)=>m&&(m.id||m.name)===runState.modelName);
    runState.modelLabel=curEntry?String(curEntry.label||curEntry.id||curEntry.name||''):runState.modelName;
    $('#permSel').value=j.permission||'ask';
    // P0-4：/api/state 现在带 permissionSource（explicit/preset/config/cli/default）——
    // 状态条悬浮详情与会话设置里都能显示 "permission=auto（来源：显式选择/预设/config 默认）"。
    ctxLimit=Number(j.contextBudget)||ctxLimit;
    runState.contextTotal=ctxLimit; runState.permissionMode=String(j.permission||'ask'); runState.permissionSource=String(j.permissionSource||'');
    renderWorkStatus();
    renderSessionSettings();
    $('#sbxSel').value=j.sandbox||'off';
    $('#sbxHint').textContent=j.sandboxSupported?'':'当前环境未检测到 bubblewrap，readonly/safe 将自动降级为 off';
    $('#routeChk').checked=Boolean(j.routing);
    $('#budgetInput').value=j.contextBudget||128000;
    const to=j.timeout||{};
    $('#toFirstToken').value=to.firstTokenMs?Math.round(to.firstTokenMs/1000):'';
    $('#toStreamIdle').value=to.streamIdleMs?Math.round(to.streamIdleMs/1000):'';
    $('#toTotal').value=to.totalMs?Math.round(to.totalMs/1000):'';
    $('#autoStartChk').checked=Boolean(j.autostart);
    $('#notifyChk').checked=j.notify!==false;
    // v0.13.2：设置面板的 appApi.enabled 总闸开关回显 /api/state.appMode（与 🔍 按钮可用态同源）。
    const appApiChk=$('#appApiEnabledChk'); if(appApiChk) appApiChk.checked=j.appMode===true;
    if(j.appApi) applyAppApiSettingsUI(j.appApi); // v0.14.0（M-11）：应用模式设置控件回显
    applyReasoningUI(j.reasoning);
    applyAppModeUI(j.appMode, j.appModeGate);
    setRouteSandbox(j);
    // 首次使用引导：无 API Key 时明确提示去设置（桌面版自动初始化后必走这里）
    if (j.keyReady === false) {
      renderBanner({ text: '🔑 欢迎使用 MingDao Harness！还没有配置 API Key：请点击右上角 ⚙ 设置 →「模型与端点」选择模型并填入密钥（DeepSeek 平台申请）后即可对话。' });
    }
  }catch(e){
    const ms=$('#modelSel'); if(!ms.options.length){ const o=document.createElement('option'); o.textContent='加载失败，刷新重试'; ms.appendChild(o); }
  }
  refreshSessions();
  refreshWsSel();
  try{
    // v0.4.0 Agent Preset：加载预设列表进下拉（项目 → 用户 → 内置）
    const pr=await fetch('/api/presets',{cache:'no-store'}).catch(()=>null); const pj=pr?await pr.json():{presets:[]};
    presetData = Array.isArray(pj.presets) ? pj.presets : [];
    const psel=$('#presetSel'); if(psel&&presetData.length){ for(const p of presetData){ const o=document.createElement('option'); o.value=p.name; o.textContent=p.label+'（'+(p.source==='project'?'项目':p.source==='user'?'用户':'内置')+'）'; o.title=p.description||p.name; psel.appendChild(o); } }
  }catch(e){}
  try{
    const dr=await fetch('/api/draft?file='+encodeURIComponent(currentSession||''),{cache:'no-store'}); const dj=await dr.json();
    if(dj.text){ input.value=dj.text; input.style.height=Math.min(input.scrollHeight,200)+'px'; input.focus(); }
  }catch(e){}
  renderSessionSettings();
  renderCapabilityMatrix();
  renderEmptyState();
  renderRunPanel();
  renderTracePanels();
  enhanceRender(); // v0.14.0 §6.2：草稿回填后刷新增强按钮 disabled 态
}

// v0.4.7（T24）：IDE「发送选中代码」此前不生效——扩展 POST /api/draft 时只带 text（写进**全局槽**），
// 而 WebUI 只在 init() 里按**会话槽**读取一次；扩展聚焦面板并不会重新加载页面，草稿永远读不到。
// 这里在窗口重新获得焦点时兜底读一次全局槽（读取即清除，不影响会话槽语义）。
window.addEventListener('focus',async()=>{
  try{
    if(typeof generating!=='undefined'&&generating) return;
    if(!input||String(input.value||'').trim()) return; // 输入框已有内容则不覆盖
    const d=await (await fetch('/api/draft',{cache:'no-store'})).json();
    if(d&&d.text){ input.value=d.text; input.style.height=Math.min(input.scrollHeight,200)+'px'; input.focus(); }
  }catch(e){}
});
// 设置多级菜单：左侧 6 组导航 ↔ 右侧既有面板切换（记住上次所在组）。
// v0.13.2 U6：一个组用 data-sections 列出一个或多个面板；showCfgPanel 仍接受**旧面板名**
// （如 'capability'/'workspace'/'models'）→ 找到所属组，命令面板深链与搜索不回归。
let cfgPanel='model';
/** @param {any} name @returns {any} 组按钮（按组名直接命中，或按 data-sections 里的旧面板名命中） */
function cfgNavButtonFor(name){
  const btns=[...document.querySelectorAll('#cfgModal .cfg-nav-btn')];
  return btns.find(b=>b.dataset.panel===name) || btns.find(b=>cfgSectionsFor(b).includes(String(name||''))) || null;
}
/** @param {any} btn @returns {string[]} 该组包含的既有面板名 */
function cfgSectionsFor(btn){
  const raw=String((btn&&btn.dataset.sections)||(btn&&btn.dataset.panel)||'');
  return raw.split(',').map(s=>s.trim()).filter(Boolean);
}
function showCfgPanel(name){
  const btn=cfgNavButtonFor(name);
  cfgPanel=btn?(btn.dataset.panel||name):name;
  const sections=new Set(cfgSectionsFor(btn));
  document.querySelectorAll('#cfgModal .cfg-nav-btn').forEach(b=>b.classList.toggle('active', b===btn));
  document.querySelectorAll('#cfgModal .cfg-panel').forEach(p=>p.classList.toggle('active', sections.size?sections.has(p.dataset.panel):p.dataset.panel===name));
}
document.querySelectorAll('.cfg-nav-btn').forEach(b=>{ b.onclick=()=>showCfgPanel(b.dataset.panel); });
/** P1-2：命令面板「打开设置」与深链复用同一入口（可指定分组）。 */
function openSettingsPanel(panel){
  showCfgPanel(panel||cfgPanel);
  beginSettingsEdit(); // U4-5：记录脏检查基线（当前表单快照；没改动时保存按钮置灰）
  // U1-1：设置弹窗走统一 overlay（role=dialog + aria-modal + aria-labelledby=cfgTitle；
  // 打开焦点落在搜索框，关闭回触发按钮，背景 inert，Esc 栈顶关闭）。
  openOverlay($('#cfgModal'), { labelledBy: 'cfgTitle', onClose: closeSettingsPanel, initialFocus: () => $('#cfgSearch') });
}
/** 关闭设置弹窗（取消 / 保存后 / Esc 共用）。 */
function closeSettingsPanel(){ closeOverlay($('#cfgModal')); }
$('#cfgBtn').onclick=()=>openSettingsPanel(cfgPanel);
$('#cfgCancel').onclick=closeSettingsPanel;
// —— 工作空间头部下拉（⚙ 右侧：切换 / 新建 / 管理） ——
async function refreshWsSel(){
  const r=await fetch('/api/workspaces',{cache:'no-store'}).catch(()=>null); if(!r) return;
  const j=await r.json();
  workspacesCache=Array.isArray(j.workspaces)?j.workspaces:[];
  currentWorkspaceName=j.current||'';
  renderEmptyState();
  const sel=$('#wsSel'); sel.innerHTML='';
  const cur=document.createElement('option'); cur.value=''; cur.textContent='工作空间'+(j.current?'：'+j.current:'');
  sel.appendChild(cur);
  for(const w of j.workspaces||[]){
    const o=document.createElement('option'); o.value=w.name; o.textContent=(w.name===j.current?'● ':'')+w.name;
    if(w.name===j.current) o.selected=true;
    sel.appendChild(o);
  }
  const add=document.createElement('option'); add.value='__add__'; add.textContent='＋ 新建工作空间…';
  sel.appendChild(add);
  const mgr=document.createElement('option'); mgr.value='__manage__'; mgr.textContent='管理（重命名/删除/改目录）…';
  sel.appendChild(mgr);
  renderCrumb();
  syncSideNavWorkspace(); // §3.88：左栏工作空间镜像顶栏选项/选中值
}
/** 命令面板与顶栏下拉共用的工作空间切换（携带当前会话，语义与旧路径一致）。 */
async function applyWorkspaceSwitch(name){
  if(!name) return;
  const payload={action:'set',name};
  if(currentSession) payload.file=currentSession;
  const r=await fetch('/api/workspaces',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  const j=await r.json().catch(()=>({error:'请求失败'}));
  if(j.ok) renderBanner({text:'✓ 已切换到工作空间 '+j.name+'（'+j.dir+'），后续工具在此目录执行'}); else { uiAlert(j.error||'切换失败'); }
  refreshWsSel(); reloadModels();
}
$('#wsSel').addEventListener('change', async e=>{
  const v=e.target.value;
  if(v==='__add__'){
    const name=await uiPrompt('新工作空间名称：'); if(!name){ refreshWsSel(); return; }
    openDirPicker(null, (dir)=>{
      fetch('/api/workspaces',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'add',name,dir:dir||undefined})})
        .then((r)=>r.json()).then((j)=>{
          if(j.ok) renderBanner({text:'✓ 已登记工作空间 '+j.name+' → '+j.dir+'（目录已自动创建）'}); else uiAlert(j.error||'创建失败');
          refreshWsSel(); reloadModels();
        });
    });
    return;
  }
  if(v==='__manage__'){
    openSettingsPanel('workspace'); refreshWorkspaces();
    refreshWsSel();
    return;
  }
  if(v) await applyWorkspaceSwitch(v);
});
$('#cfgBtn').addEventListener('click', ()=>{ refreshModelsCfg(); refreshSyncUI(); refreshSyncShares(); refreshSyncConflicts(); refreshSchList(); refreshWorkspaces(); loadMemoryUI(); refreshMcpPresets(); refreshSkillLib(''); });
$('#schWhen').onchange=e=>{ const v=e.target.value; $('#schAtRow').hidden=v!=='at'; $('#schEveryRow').hidden=v!=='every'; $('#schAfterRow').hidden=v!=='after'; $('#schChainRow').hidden=v!=='chain'; };
async function refreshSchList(){
  const r=await fetch('/api/schedule',{cache:'no-store'}).catch(()=>null); if(!r) return;
  const j=await r.json(); const list=$('#schList'); list.innerHTML='';
  if(!j.jobs||!j.jobs.length){ list.innerHTML='<div class="u-empty">暂无调度任务</div>'; return; }
  for(const s of j.jobs){
    const div=document.createElement('div'); div.className='list-row';
    const mark=s.status==='running'?'▶':s.status==='paused'?'⏸':s.status==='done'?'✓':s.status==='skipped'?'⊘':'⏳';
    const when=s.kind==='every'?('每 '+(s.interval>=86400000?(s.interval/86400000)+'d':s.interval>=3600000?(s.interval/3600000)+'h':s.interval>=60000?(s.interval/60000)+'m':(s.interval/1000)+'s')):s.kind==='once'?(s.nextRunAt?new Date(s.nextRunAt).toLocaleString():''):('依赖 '+ (s.after||[]).join(','));
    div.innerHTML='<span>'+mark+'</span><span class="u-grow">'+esc(s.question)+'</span><span class="u-faint u-nowrap">'+esc(when)+' · '+s.runs+'次</span>';
    if((s.history||[]).length){ const hb=document.createElement('button'); hb.textContent='历史('+s.history.length+')'; hb.classList.add('btn-compact'); const hist=document.createElement('div'); hist.className='sch-hist'; hist.style.display='none'; for(const h of s.history.slice(-8).reverse()){ hist.innerHTML+='<div>· '+new Date(h.at).toLocaleTimeString()+' '+(h.status==='done'?'✓':'✖')+' '+(h.durationMs!=null?(h.durationMs/1000).toFixed(1)+'s':'')+' '+esc((h.text||'').slice(0,60))+'</div>'; } hb.onclick=()=>{ hist.style.display=hist.style.display==='none'?'block':'none'; }; div.parentElement.insertBefore(hist, div.nextSibling); div.appendChild(hb); }
    if(s.status!=='done'&&s.status!=='skipped'){ const pa=document.createElement('button'); pa.textContent=s.status==='paused'?'恢复':'暂停'; pa.classList.add('btn-compact'); pa.onclick=()=>schAction(s.status==='paused'?'resume':'pause', s.id); div.appendChild(pa); }
    const rm=document.createElement('button'); rm.textContent='删除'; rm.className='danger'; rm.classList.add('btn-compact'); rm.onclick=()=>schAction('remove', s.id); div.appendChild(rm);
    list.appendChild(div);
  }
}
async function schAction(action,id){ await fetch('/api/schedule',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,id})}); refreshSchList(); }
$('#schAdd').onclick=async ()=>{
  const q=$('#schQuestion').value.trim(); if(!q) return;
  const kind=$('#schWhen').value;
  const payload={action:'add',question:q};
  if($('#schOffpeak').checked) payload.offpeak=true;
  if(kind==='at'){ const v=$('#schAt').value; if(!v) return; payload.at=v.replace('T',' '); }
  else if(kind==='every'){ payload.every=$('#schEvery').value; }
  else if(kind==='chain'){ const v=$('#schChain').value.trim(); if(!v) return; const qs=v.split('\n').map(x=>x.trim()).filter(Boolean); if(qs.length<2){ uiAlert('链式需要至少两行任务'); return; } payload.action='chain'; payload.questions=qs; }
  else { const v=$('#schAfter').value.trim(); if(!v) return; payload.after=[v]; }
  const r=await fetch('/api/schedule',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  const j=await r.json().catch(()=>({error:'请求失败'}));
  if(j.ok){ $('#schQuestion').value=''; refreshSchList(); } else { uiAlert(j.error||'添加失败'); }
};
// —— 工作空间 ——
async function refreshWorkspaces(){  const r=await fetch('/api/workspaces',{cache:'no-store'}).catch(()=>null); if(!r) return;
  const j=await r.json(); const list=$('#wsList'); list.innerHTML='';
  if(!j.workspaces||!j.workspaces.length){ list.innerHTML='<div class="u-empty">暂无登记的工作空间</div>'; return; }
  for(const w of j.workspaces){
    const div=document.createElement('div'); div.className='list-row';
    div.innerHTML='<span class="u-grow">'+esc(w.name)+(w.name===j.current?' <span class="u-ok">●当前</span>':'')+'</span><span class="ws-dir">'+esc(w.dir||'')+'</span>';
    const ed=document.createElement('button'); ed.textContent='改目录'; ed.classList.add('btn-compact'); ed.onclick=()=>{ openDirPicker(w.dir||null, async (d)=>{ if(d==null) return; const rr=await fetch('/api/workspaces',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'set',name:w.name,dir:d})}); const jj=await rr.json().catch(()=>({error:'失败'})); if(jj.ok){ refreshWorkspaces(); refreshWsSel(); reloadModels(); } else uiAlert(jj.error||'修改失败'); }); };
    const rn=document.createElement('button'); rn.textContent='重命名'; rn.classList.add('btn-compact'); rn.onclick=async()=>{ const t=await uiPrompt('新名称：', w.name); if(!t) return; const rr=await fetch('/api/workspaces',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'rename',name:w.name,newName:t})}); const jj=await rr.json().catch(()=>({error:'失败'})); if(jj.ok){ refreshWorkspaces(); refreshWsSel(); } else uiAlert(jj.error||'重命名失败'); };
    const rm=document.createElement('button'); rm.textContent='删除'; rm.className='danger'; rm.classList.add('btn-compact'); rm.onclick=async()=>{ if(!await uiConfirm('删除工作空间 '+w.name+'？')) return; await fetch('/api/workspaces',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'remove',name:w.name})}); refreshWorkspaces(); refreshWsSel(); reloadModels(); };
    div.appendChild(ed); div.appendChild(rn); div.appendChild(rm); list.appendChild(div);
  }
}
// 登记工作空间（设置面板 → 工作空间）：**目录一律走 openDirPicker**（桌面版原生对话框 →
// 浏览器内置目录弹窗回退），与主界面「＋ 新建工作空间…」（#wsSel 的 __add__ 分支）同一条路径。
// v0.6.8 接原生选择器时**只接了主界面**：这条路径直接读 #wsDir 手输框，用户点「登记」什么都不弹
// （负责人实测）。守卫见 test/smoke.js §138（防的就是"只接了一处、漏了另一处"这类漏接）。
async function addWorkspaceFromSettings(dir){
  const name=$('#wsName').value.trim();
  if(!name){ uiAlert('请先填写工作空间名称'); return; } // 不静默无反应
  // dir 为空（手输框留空 / 选择器里点「不指定（当前目录）」）→ 不带该字段，服务端按当前工作目录登记
  const payload={action:'add',name}; if(dir) payload.dir=dir;
  const r=await fetch('/api/workspaces',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  const j=await r.json().catch(()=>({error:'请求失败'}));
  if(j.ok){ $('#wsName').value=''; $('#wsDir').value=''; refreshWorkspaces(); refreshWsSel(); reloadModels(); } else uiAlert(j.error||'添加失败');
}
$('#wsAdd').onclick=()=>{
  if(!$('#wsName').value.trim()){ uiAlert('请先填写工作空间名称，再选择目录'); $('#wsName').focus(); return; }
  const typed=$('#wsDir').value.trim();
  // 手输了目录 → 直接登记；没输 → **直接弹选择器**（不再要求用户先知道绝对路径）
  if(typed){ addWorkspaceFromSettings(typed); return; }
  openDirPicker(null, (dir)=>{ addWorkspaceFromSettings(dir); }); // dir=null（「不指定（当前目录）」/取消）→ 仍按当前目录登记
};
// 目录框旁的「选择目录…」：选中即回填文本框（点「不指定」/取消则保持原样）
$('#wsDirPick').onclick=()=>{ openDirPicker($('#wsDir').value.trim()||null, (dir)=>{ if(dir==null) return; $('#wsDir').value=dir; renderBanner({text:'✓ 已选择目录：'+dir}); }); };
$('#wsDir').addEventListener('focus', ()=>{ $('#wsDir').title='可点右侧「选择目录…」用系统对话框选，或直接手输绝对路径'; });
// —— 长期记忆 ——
function memFlash(msg, good){ const m=$('#memMsg'); m.textContent=msg; m.classList.toggle('u-ok',!!good); m.classList.toggle('u-err',!good); setTimeout(()=>{m.textContent='';},4000); }
async function loadMemoryUI(){
  const r=await fetch('/api/memory',{cache:'no-store'}).catch(()=>null); if(!r) return;
  const j=await r.json(); if(j.ok) $('#memArea').value=j.content||'';
}
$('#memSave').onclick=async ()=>{
  const r=await fetch('/api/memory',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({content:$('#memArea').value})});
  const j=await r.json().catch(()=>({error:'请求失败'}));
  memFlash(j.ok?'✓ 已保存':('✖ '+(j.error||'保存失败')), Boolean(j.ok));
};
$('#memDedupe').onclick=async ()=>{
  const r=await fetch('/api/memory',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'dedupe'})});
  const j=await r.json().catch(()=>({error:'请求失败'}));
  if(j.ok){ memFlash('✓ 去重完成，移除 '+j.removed+' 行', true); loadMemoryUI(); } else memFlash('✖ '+(j.error||'去重失败'), false);
};
// —— 省钱仪表盘（v0.3.1：从设置移出，顶部费用徽标点击展开，真·仪表盘） ——
function renderRateGauge(rate){
  const r=48, cx=60, cy=60, circ=2*Math.PI*r;
  const p=Math.max(0,Math.min(1,Number(rate)||0));
  const color = p>=0.8 ? 'var(--ok)' : p>=0.5 ? 'var(--fg-2)' : 'var(--warn)';
  $('#rateGauge').innerHTML =
    '<circle cx="'+cx+'" cy="'+cy+'" r="'+r+'" fill="none" stroke="var(--bg-3)" stroke-width="13"/>'+
    '<circle cx="'+cx+'" cy="'+cy+'" r="'+r+'" fill="none" stroke="'+color+'" stroke-width="13" stroke-linecap="round" stroke-dasharray="'+(circ*p).toFixed(1)+' '+(circ*(1-p)).toFixed(1)+'" transform="rotate(-90 '+cx+' '+cy+')"/>';
  $('#rateGaugeNum').textContent=(p*100).toFixed(1)+'%';
}
function trendChart(days){
  if(!days||!days.length) return '<div class="u-empty">暂无费用记录</div>';
  const W=360, H=88, P=8;
  const max=Math.max(...days.map((/** @type {any} */ d)=>Number(d.cost)||0), 1e-9);
  const pts=days.map((/** @type {any} */ d, /** @type {number} */ i)=>{
    const x=P+i*(W-2*P)/Math.max(days.length-1,1);
    const y=H-P-(Number(d.cost)||0)/max*(H-2*P);
    return [x,y];
  });
  const line=pts.map((/** @type {any} */ p)=>p[0].toFixed(1)+','+p[1].toFixed(1)).join(' ');
  const area='M'+pts[0][0].toFixed(1)+','+(H-P)+' L'+pts.map((/** @type {any} */ p)=>p[0].toFixed(1)+','+p[1].toFixed(1)).join(' L')+' L'+pts[pts.length-1][0].toFixed(1)+','+(H-P)+' Z';
  const last=pts[pts.length-1];
  return '<div class="trend-cap">最高 ¥'+max.toFixed(4)+' · '+days[0].day+' → '+days[days.length-1].day+'</div>'
    +'<svg viewBox="0 0 '+W+' '+H+'" class="chart-svg">'
    +'<defs><linearGradient id="dg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="dg-stop-dg-a"/><stop offset="1" class="dg-stop-dg-b"/></linearGradient></defs>'
    +'<path d="'+area+'" fill="url(#dg)"/>'
    +'<polyline points="'+line+'" fill="none" stroke="var(--fg-2)" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>'
    +'<circle cx="'+last[0].toFixed(1)+'" cy="'+last[1].toFixed(1)+'" r="3" fill="var(--fg-2)"/>'
    +'</svg>';
}
function barList(items, isCost){
  if(!items||!items.length) return '<div class="u-empty-list">暂无记录</div>';
  const max=Math.max(...items.map((/** @type {any} */ i)=>Number(i.val)||0), 1e-9);
  return items.map((/** @type {any} */ i)=>{
    const pct=Math.max(3,Math.round((Number(i.val)||0)/max*100));
    const v=isCost ? '¥'+(Number(i.val)||0).toFixed(4) : fmtDur(i.val);
    return '<div class="dbar"><div class="t"><span class="n" title="'+esc(i.name)+'">'+esc(String(i.name||'—').slice(0,26))+'</span><span class="v">'+v+(i.sub?' · '+i.sub:'')+'</span></div><div class="track"><div class="fill" style="width:'+pct+'%"></div></div></div>';
  }).join('');
}
function renderDashboard(j){
  const s=j.summary||{}; const bd=j.breakdown||{};
  const rate=bd.rate!=null?bd.rate:(s.rate!=null?s.rate:0);
  // v0.16.0 U-CACHE：有子代理用量时分口径展示（含子代理总 / 主代理）；无子代理保持旧文案与旧行为。
  const subCalls=Number(bd.subCalls||s.subCalls||0);
  const hasSub=subCalls>0||bd.subRate!=null||s.subRate!=null;
  const totalRate=bd.rate!=null?bd.rate:(s.rate!=null?s.rate:null);
  const mainRate=bd.mainRate!=null?bd.mainRate:(s.mainRate!=null?s.mainRate:null);
  const saved=Number(s.saved||0);
  $('#kpiToday').textContent='¥'+Number(bd.today||0).toFixed(4);
  $('#kpiRate').textContent=(rate*100).toFixed(1)+'%';
  $('#kpiSaved').textContent='¥'+saved.toFixed(4);
  $('#kpiTurns').textContent=(s.turns||0)+' / '+(s.steps||0);
  // v0.10.0：缓存一栏的同一句口径说明（与状态栏 #cacheSeg 的 tooltip 同源，文案在 viewmodel.js）。
  // 用户看到 85~90% 会以为"省钱是假的"——这行小字把「命中/总 prompt」与固定尾段说清楚。
  const cacheNote=$('#dashCacheNote');
  if(cacheNote) cacheNote.textContent=(hasSub
    ? '含子代理总命中率 '+(totalRate!=null?(totalRate*100).toFixed(1)+'%':'—')+' · 主代理命中率 '+(mainRate!=null?(mainRate*100).toFixed(1)+'%':'—')+'（子代理 '+subCalls+' 次）· '
    : '')+CACHE_HIT_TITLE;
  // v0.13.0 U3-4：日上限口径说明——只覆盖已记录费用；今日未完整计价次数显式给出（未知 ≠ 0）。
  const costNote=$('#dashCostNote');
  if(costNote){
    const inc=Number(bd.todayIncompleteCostCount||0);
    costNote.textContent='日上限只覆盖已记录费用：未完整计价或用量未知的调用不计入'+(inc>0?'；今日另有 '+inc+' 次未完整计价。':'。');
  }
  renderRateGauge(rate);
  $('#trendChart').innerHTML=trendChart((bd.byDay||[]).slice(-14));
  $('#dashModels').innerHTML=barList((bd.byModel||[]).slice(0,5).map((/** @type {any} */ m)=>({name:m.model, val:m.cost, sub:m.turns+' 轮'})), true);
  $('#dashTools').innerHTML=barList((bd.byTool||[]).slice(0,5).map((/** @type {any} */ t)=>({name:t.tool, val:t.ms, sub:t.calls+' 次'})), false);
  $('#dashRecent').innerHTML=(j.recent||[]).slice(0,6).map((/** @type {any} */ e)=>{
    const hit=e.hit!=null&&e.miss!=null&&(e.hit+e.miss)>0?e.hit/(e.hit+e.miss):null;
    return '<div class="dr"><span class="m">'+esc(e.model||'')+'</span><span class="p">'+(hit==null?'—':(hit*100).toFixed(0)+'%')+'</span><span class="c">¥'+Number(e.cost||0).toFixed(4)+'</span></div>';
  }).join('') || '<div class="u-faint u-caption">暂无记录</div>';
}
// —— MCP 生态预设 ——
let mcpPresetData=[];
async function refreshMcpPresets(){
  const r=await fetch('/api/mcp-presets',{cache:'no-store'}).catch(()=>null); if(!r) return;
  const j=await r.json(); if(!j.ok) return;
  mcpPresetData=j.presets||[]; const sel=$('#mcpPresetSel'); sel.innerHTML='';
  for(const p of mcpPresetData){ const o=document.createElement('option'); o.value=p.name; o.textContent=p.name+' — '+p.label+(p.unavailableReason?'（不可用）':''); o.title=p.unavailableReason||((p.command||'npx')+' '+(p.args||[]).join(' ')); sel.appendChild(o); }
  sel.onchange=()=>{ const p=mcpPresetData.find(x=>x.name===sel.value); $('#mcpArg').placeholder=p&&p.argLabel?('参数：'+p.argLabel):'本预设无需参数'; };
  sel.onchange();
}
$('#mcpAdd').onclick=async ()=>{
  const name=$('#mcpPresetSel').value; if(!name) return;
  const arg=$('#mcpArg').value.trim();
  const r=await fetch('/api/mcp-presets',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,arg})});
  const j=await r.json().catch(()=>({error:'请求失败'}));
  if(j.ok) uiAlert('✓ 已接入 '+name+'（重启 mingdao web 后生效，/mcp 查看状态）'); else uiAlert(j.error||'接入失败');
};
// —— 技能库 ——
let skillSearchTimer=null;
$('#skillSearch').addEventListener('input',e=>{ clearTimeout(skillSearchTimer); skillSearchTimer=setTimeout(()=>refreshSkillLib(e.target.value.trim()),300); });
async function refreshSkillLib(q, force){
  let u=q?'/api/skill-library?q='+encodeURIComponent(q):'/api/skill-library';
  if(force) u+=(q?'&':'?')+'refresh=1';
  const r=await fetch(u,{cache:'no-store'}).catch(()=>null); if(!r) return;
  const j=await r.json(); const list=$('#skillLibList'); list.innerHTML='';
  if(j.registry&&j.registry.error){
    const err=document.createElement('div'); err.className='u-warn u-micro u-empty-list';
    err.textContent='✗ 线上 registry 不可达（仅显示内置库）：'+j.registry.error; list.appendChild(err);
  }else if(j.registry){
    const meta=document.createElement('div'); meta.className='u-faint u-micro u-empty-list';
    meta.textContent='线上索引 '+new Date(j.registry.updatedAt).toLocaleString()+(j.registry.stale?'（缓存，已过期）':'');
    list.appendChild(meta);
  }
  if(!j.library||!j.library.length){ list.innerHTML='<div class="u-empty">没有匹配的技能</div>'; return; }
  for(const s of j.library){
    const div=document.createElement('div'); div.className='list-row';
    const badge=s.source==='registry'?'<span class="u-micro u-muted">线上</span>':'<span class="u-faint u-micro">内置库</span>';
    div.innerHTML='<span class="u-flex1"><b>'+esc(s.name)+'</b> '+badge+' <span class="u-faint">'+esc(s.description||'')+'</span></span>';
    const b=document.createElement('button');
    if(s.installed){ b.textContent='卸载'; b.className='danger'; } else { b.textContent='安装'; }
    b.classList.add('btn-compact');
    b.onclick=async()=>{
      const body=s.installed?{action:'uninstall',name:s.name}:{action:'install',name:s.name};
      const rr=await fetch('/api/skills',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const jj=await rr.json().catch(()=>({error:'请求失败'}));
      if(jj.ok) refreshSkillLib($('#skillSearch').value.trim()); else uiAlert(jj.error||'操作失败');
    };
    div.appendChild(b); list.appendChild(div);
  }
}
$('#skillRegRefresh').onclick=()=>{ refreshSkillLib($('#skillSearch').value.trim(), true); };
// —— 模型与端点 ——
async function reloadModels(){
  try{
    const r=await fetch('/api/state',{cache:'no-store'}); const j=await r.json();
    const ms=$('#modelSel'); ms.innerHTML='';
    const groups={}; const order=[];
    for(const m of (j.models||[])){ const g=m.providerLabel||'其他'; if(!groups[g]){groups[g]=[];order.push(g);} groups[g].push(m); }
    for(const g of order){
      const og=document.createElement('optgroup'); og.label=g;
      // §3.71：value=API id（选择键）、可见文本=显示名、title 保留来源说明（label/detail）+ API id；§139 仍要求 title 以 m.label 开头。
      for(const m of groups[g]){ const o=document.createElement('option'); o.value=m.id||m.name; o.textContent=m.label||m.id||m.name; o.title=m.label+' · API id: '+(m.id||m.name)+(m.detail&&m.detail!==m.label?' · '+m.detail:''); if((m.id||m.name)===j.model) o.selected=true; og.appendChild(o); }
      ms.appendChild(og);
    }
    if(!(j.models||[]).length){ const o=document.createElement('option'); o.value=j.model; o.textContent=j.model; ms.appendChild(o); }
    modelsCache=Array.isArray(j.models)?j.models:[];
    modelKeyReady=j.keyReady!==false;
    homeDir=String(j.home||homeDir);
    workingDirCache=String(j.workingDir||workingDirCache);
    compactAvailable=Boolean(j.compact||j.compactEndpoint||j.capabilities&&j.capabilities.compact);
    runState.modelName=String(j.model||runState.modelName||'');
    const curEntry=modelsCache.find((m)=>m&&(m.id||m.name)===runState.modelName);
    runState.modelLabel=curEntry?String(curEntry.label||curEntry.id||curEntry.name||''):runState.modelName;
    setRouteSandbox(j);
    if(j.contextBudget){ ctxLimit=Number(j.contextBudget)||ctxLimit; runState.contextTotal=ctxLimit; }
    runState.permissionMode=String(j.permission||'ask'); runState.permissionSource=String(j.permissionSource||'');
    applyReasoningUI(j.reasoning);
    applyAppModeUI(j.appMode, j.appModeGate);
    // 保存 appApiEnabled 后 reloadModels 刷新 /api/state → 同步设置面板勾选 + 🔍 按钮可用态（无需刷新页面）。
    const appApiChk=$('#appApiEnabledChk'); if(appApiChk) appApiChk.checked=j.appMode===true;
    if(j.appApi) applyAppApiSettingsUI(j.appApi); // v0.14.0（M-11）：应用模式设置控件随 /api/state 刷新
    renderWorkStatus();
    renderSessionSettings();
    renderEmptyState();
  }catch(e){}
}
async function refreshModelsCfg(){
  const r=await fetch('/api/models-config',{cache:'no-store'}).catch(()=>null); if(!r) return;
  const j=await r.json(); if(!j.ok) return;
  const pk=$('#pkList'); pk.innerHTML='';
  for(const p of j.providers){
    const div=document.createElement('div'); div.className='list-row';
    const state=p.keyState==='stored'?'<span class="u-ok">已存 '+esc(p.keyMasked||'')+'</span>':p.keyState==='env'?'<span class="u-muted">环境变量 '+esc(p.envKey||'')+'</span>':'<span class="u-err">未设置</span>';
    div.innerHTML='<span class="u-grow"><b>'+esc(p.name)+'</b> '+esc(p.label)+'</span><span class="u-nowrap">'+state+'</span>';
    const set=document.createElement('button'); set.textContent='设Key'; set.classList.add('btn-compact');
    set.onclick=async()=>{ const k=await uiPrompt('API Key（'+p.name+'）：', null, {hidden:true}); if(k===null) return; const rr=await fetch('/api/models-config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'setProviderKey',provider:p.name,key:k})}); const jj=await rr.json().catch(()=>({error:'请求失败'})); if(jj.ok){ refreshModelsCfg(); reloadModels(); if(jj.modelsNote) uiAlert(jj.modelsNote); } else uiAlert(jj.error||'设置失败'); };
    if(p.keyState==='stored'&&p.name!=='custom'){ const rf=document.createElement('button'); rf.textContent='刷新模型'; rf.classList.add('btn-compact'); rf.onclick=async()=>{ const rr=await fetch('/api/models-config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'refreshModels',provider:p.name})}); const jj=await rr.json().catch(()=>({error:'请求失败'})); if(jj.ok){ reloadModels(); uiAlert('✓ 已拉取 '+jj.models.length+' 个线上模型'+(jj.fromCache?'（缓存）':'')); } else uiAlert(jj.error||'刷新失败'); }; div.appendChild(rf); }
    if(p.keyState==='stored'){ const rm=document.createElement('button'); rm.textContent='删除'; rm.className='danger'; rm.classList.add('btn-compact'); rm.onclick=async()=>{ if(!await uiConfirm('删除 '+p.name+' 的 Key？')) return; await fetch('/api/models-config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'removeProviderKey',provider:p.name})}); refreshModelsCfg(); reloadModels(); }; div.appendChild(rm); }
    div.appendChild(set); pk.appendChild(div);
  }
  const cl=$('#cmList'); cl.innerHTML='';
  if(!(j.customModels||[]).length) cl.innerHTML='<div class="u-empty">暂无自定义模型</div>';
  for(const c of j.customModels){
    const div=document.createElement('div'); div.className='list-row';
    const kstate=c.keyState==='stored'?'<span class="u-ok">'+esc(c.keyMasked||'')+'</span>':'<span class="u-err">无Key</span>';
    div.innerHTML='<span class="u-flex1"><b>'+esc(c.name)+'</b> <span class="u-faint">'+esc(c.label)+' · '+esc(c.baseUrl)+'</span></span><span class="u-nowrap">'+kstate+'</span>';
    const sk=document.createElement('button'); sk.textContent='设Key'; sk.classList.add('btn-compact'); sk.onclick=async()=>{ const k=await uiPrompt('API Key（'+c.name+'）：', null, {hidden:true}); if(k===null) return; fetch('/api/models-config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'setCustomKey',name:c.name,key:k})}).then(rr=>rr.json()).then(jj=>{ if(jj.ok) refreshModelsCfg(); else uiAlert(jj.error||'设置失败'); }); };
    const test=document.createElement('button'); test.textContent='测试'; test.classList.add('btn-compact'); test.onclick=async()=>{ test.disabled=true; test.textContent='测试中…'; try{ const rr=await fetch('/api/models-config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'testCustom',name:c.name})}); const jj=await rr.json().catch(()=>({error:'请求失败'})); if(jj.ok){ await uiAlert('✅ 连接成功（'+jj.latencyMs+'ms）：'+esc(jj.reply||'空回复')); } else { await uiAlert('✖ 连接失败：'+esc(jj.error||'未知错误')); } } finally { test.disabled=false; test.textContent='测试'; } };
    const ed=document.createElement('button'); ed.textContent='修改'; ed.classList.add('btn-compact'); ed.onclick=async()=>{ const u=await uiPrompt('API 地址：', c.baseUrl); if(u===null) return; const l=await uiPrompt('标签：', c.label); if(l===null) return; // v0.4.1：本地模型上下文窗口/最大输出可在设置里直接改（此前只能改 baseUrl+label，本地模型补 contextWindow 需手改 config.json）
    const cw=await uiPrompt('上下文窗口 tokens（本地模型必填，如 131072；留空=不变）', c.contextWindow||''); if(cw===null) return; const mo=await uiPrompt('最大输出 tokens（可选，如 8192；留空=不变）', c.maxOutputTokens||''); if(mo===null) return;     // v0.6.5（审计 P1-20 同类第二入口）：改已有自定义模型的 API 地址会把它的已存 Key 发往新地址，
    // 服务端返回 {needKey:true} → 补输该模型的 Key 后重试一次（与"设Key"同款隐藏输入）。
    const sendEd=(extra)=>fetch('/api/models-config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'updateCustom',name:c.name,baseUrl:u,label:l,contextWindow:Number(cw)||undefined,maxOutputTokens:Number(mo)||undefined,...extra})}).then(rr=>rr.json()).catch(()=>({error:'请求失败'}));
    let jjEd=await sendEd({});
    if(jjEd&&jjEd.needKey){ const k=await uiPrompt('改 API 地址会把该模型已存储的 Key 发往新地址，请输入它的 API Key 以确认：',null,{hidden:true}); if(k===null||!k) return; jjEd=await sendEd({apiKey:k}); }
    if(jjEd&&jjEd.ok){ refreshModelsCfg(); reloadModels(); } else uiAlert((jjEd&&jjEd.error)||'修改失败'); };
    const rm=document.createElement('button'); rm.textContent='删除'; rm.className='danger'; rm.classList.add('btn-compact'); rm.onclick=async()=>{ if(!await uiConfirm('删除自定义模型 '+c.name+'？')) return; const rr=await fetch('/api/models-config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'removeCustom',name:c.name})}); const jj=await rr.json().catch(()=>({error:'失败'})); if(jj.ok){ refreshModelsCfg(); reloadModels(); } else uiAlert(jj.error||'删除失败'); };
    div.appendChild(sk); div.appendChild(test); div.appendChild(ed); div.appendChild(rm); cl.appendChild(div);
  }
  $('#baseUrlOverride').value=j.baseUrlOverride||'';
}
$('#cmAdd').onclick=async ()=>{
  const name=$('#cmName').value.trim();
  const url=$('#cmUrl').value.trim();
  if(!name||!url){ uiAlert('模型名与 API 地址必填'); return; }
  const r=await fetch('/api/models-config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'addCustom',name,label:$('#cmLabel').value.trim(),baseUrl:url,key:$('#cmKey').value,contextWindow:Number($('#cmCtx').value)||undefined,maxOutputTokens:Number($('#cmMaxOut').value)||undefined})});
  const j=await r.json().catch(()=>({error:'请求失败'}));
  if(j.ok){ $('#cmName').value=''; $('#cmLabel').value=''; $('#cmUrl').value=''; $('#cmKey').value=''; $('#cmCtx').value=''; $('#cmMaxOut').value=''; refreshModelsCfg(); reloadModels(); } else uiAlert(j.error||'添加失败');
};
$('#baseUrlSave').onclick=async ()=>{
  // v0.6.5（独立审计 P1）：改 API 地址＝把已存储的 Key 发往新目的地，属凭证级操作。
  // 服务端在「该服务商已有 Key 且目的地 origin 变了」时返回 {needKey:true}，这里补输 Key 后重试一次。
  const baseUrl=$('#baseUrlOverride').value.trim();
  const post=(extra)=>fetch('/api/models-config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'setBaseUrl',baseUrl,...extra})}).then(r=>r.json()).catch(()=>({error:'请求失败'}));
  let j=await post({});
  if(j&&j.needKey){
    const k=await uiPrompt('改 API 地址会把已存储的 Key 发往新地址，请输入该服务商的 API Key 以确认：',null,{hidden:true});
    if(k===null||!k) return;
    j=await post({apiKey:k});
  }
  if(j&&j.ok) uiAlert('✓ API 地址已保存（立即生效）'); else uiAlert((j&&j.error)||'保存失败');
};
// —— 云同步 ——
async function refreshSyncUI(){
  const r=await fetch('/api/sync',{cache:'no-store'}).catch(()=>null); if(!r) return;
  const j=await r.json();
  $('#syncUrl').value=j.url||'https://session.mingdao.ai/'; $('#syncUser').value=j.username||''; $('#syncDevice').value=j.deviceName||''; $('#syncAutoChk').checked=Boolean(j.auto);
  const st=$('#syncStatus');
  if(!j.configured) st.innerHTML='<span class="u-faint">未配置：填服务器地址并登录（服务器端运行 mingdao sync-server）</span>';
  else if(!j.loggedIn) st.innerHTML='<span class="u-warn">已配置 '+esc(j.url)+' · 未登录（输入密码登录）</span>';
  else {
    let line='<span class="u-ok">✓ 已登录 '+esc(j.username)+'（'+esc(j.deviceName)+'）→ '+esc(j.url)+'</span>';
    if(j.remote&&j.remote.sessions) line+=' · 远端 '+j.remote.sessions.length+' 个会话';
    if(j.remote&&j.remote.error) line+=' · <span class="u-err">'+esc(j.remote.error)+'</span>';
    st.innerHTML=line;
  }
}
$('#syncLogin').onclick=async ()=>{
  const url=$('#syncUrl').value.trim(); const username=$('#syncUser').value.trim(); const password=$('#syncPass').value;
  if(!url||!username||!password){ uiAlert('服务器地址、用户名、密码均必填'); return; }
  const r=await fetch('/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'login',url,username,password,deviceName:$('#syncDevice').value.trim()})});
  const j=await r.json().catch(()=>({error:'请求失败'}));
  if(j.ok){ $('#syncPass').value=''; refreshSyncUI(); } else uiAlert(j.error||'登录失败');
};
$('#syncPush').onclick=async ()=>{
  const r=await fetch('/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'push'})});
  const j=await r.json().catch(()=>({error:'请求失败'}));
  uiAlert(j.ok?('✓ 已推送 '+j.pushed+' 个会话'+(j.conflicts?'，'+j.conflicts+' 个远端版本已备份 .server-*':'')):j.error);
  refreshSyncUI(); refreshSyncConflicts();
};
$('#syncLogout').onclick=async ()=>{ await fetch('/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'logout'})}); refreshSyncUI(); };
$('#syncAutoChk').onchange=e=>{ applyConfig({syncAuto:e.target.checked}); };
// —— 分享与协作 / 冲突 ——
async function refreshSyncShares(){
  const r=await fetch('/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'shares'})}).catch(()=>null); if(!r) return;
  const j=await r.json();
  const ml=$('#shareList'); ml.innerHTML='';
  if(j.ok&&j.mine&&j.mine.length){
    for(const s of j.mine){
      const div=document.createElement('div'); div.className='list-row list-row-sm';
      div.innerHTML='<span class="u-grow"><b>'+esc(s.shareId)+'</b> <span class="u-faint">'+esc(s.name)+' · 被接受 '+s.pulls+' 次</span></span>';
      const b=document.createElement('button'); b.textContent='撤销'; b.className='danger'; b.classList.add('btn-compact');
      b.onclick=async()=>{ const rr=await fetch('/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'unshare',shareId:s.shareId})}); const jj=await rr.json().catch(()=>({error:'失败'})); if(jj.ok) refreshSyncShares(); else uiAlert(jj.error||'撤销失败'); };
      div.appendChild(b); ml.appendChild(div);
    }
  } else { ml.innerHTML='<div class="u-empty-list">暂无分享（分享后此处显示分享码）</div>'; }
  const al=$('#shareAccepted'); al.innerHTML='';
  if(j.ok&&j.accepted&&j.accepted.length){
    for(const s of j.accepted){
      const div=document.createElement('div'); div.className='list-row list-row-sm u-muted';
      div.textContent='· '+s.owner+' 的 '+s.name+' → 本地 '+s.savedAs;
      al.appendChild(div);
    }
  } else { al.innerHTML='<div class="u-empty-list">未接受任何分享</div>'; }
}
$('#shareCreate').onclick=async ()=>{
  const name=$('#shareName').value.trim(); if(!name){ uiAlert('输入会话文件名'); return; }
  const r=await fetch('/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'share',name})});
  const j=await r.json().catch(()=>({error:'请求失败'}));
  if(j.ok){ $('#shareName').value=''; refreshSyncShares(); } else uiAlert(j.error||'创建失败');
};
$('#shareAccept').onclick=async ()=>{
  const code=$('#acceptCode').value.trim(); if(!code){ uiAlert('输入分享码'); return; }
  const r=await fetch('/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'accept',shareId:code})});
  const j=await r.json().catch(()=>({error:'请求失败'}));
  if(j.ok){ $('#acceptCode').value=''; refreshSyncShares(); refreshSessions(); } else uiAlert(j.error||'接受失败');
};
$('#passwdBtn').onclick=async ()=>{
  const oldPass=$('#oldPass').value, newPass=$('#newPass').value;
  if(!oldPass||!newPass){ uiAlert('旧密码与新密码均必填'); return; }
  const r=await fetch('/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'passwd',oldPassword:oldPass,newPassword:newPass})});
  const j=await r.json().catch(()=>({error:'请求失败'}));
  if(j.ok){ $('#oldPass').value=''; $('#newPass').value=''; uiAlert('✓ 密码已修改'); } else uiAlert(j.error||'修改失败');
};
async function refreshSyncConflicts(){
  const r=await fetch('/api/sync-conflicts',{cache:'no-store'}).catch(()=>null); if(!r) return;
  const j=await r.json(); const list=$('#conflictList'); list.innerHTML='';
  if(!j.conflicts||!j.conflicts.length){ list.innerHTML='<div class="u-empty-list">暂无冲突</div>'; return; }
  for(const c of j.conflicts){
    const div=document.createElement('div'); div.className='list-row';
    div.innerHTML='<span class="u-grow">'+esc(c.base)+' <span class="u-faint">'+(c.localExists?'本地有':'本地无')+' · 备份 '+c.entries.length+'</span></span>';
    const mk=(label,choice,cls)=>{ const b=document.createElement('button'); b.textContent=label; if(cls) b.className=cls; b.classList.add('btn-compact'); b.onclick=async()=>{ const rr=await fetch('/api/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'resolveConflict',base:c.base,choice})}); const jj=await rr.json().catch(()=>({error:'失败'})); if(jj.ok) refreshSyncConflicts(); else uiAlert(jj.error||'解决失败'); }; return b; };
    div.appendChild(mk('保留本地','local')); div.appendChild(mk('采用远端','remote','danger')); div.appendChild(mk('都保留','both'));
    list.appendChild(div);
  }
}
// ==== v0.13.2 U4-5：设置保存契约（脏检查 / 统一保存按钮 await / 失败不关弹窗 + 行内错误）====
// 旧实现：`#cfgSave` 不 await `applyConfig` 就 `closeSettingsPanel()` —— 保存失败弹窗已关，
// 顶栏 #cfgMsg 又被模态遮罩盖住，用户看不到失败；也没有「有没有改动」的判断（空点保存一样发请求）。
let cfgBaseline='';   // 打开设置时表单的 JSON 快照（脏检查基线）
let cfgMsgTimer=null; // 顶栏 #cfgMsg 成功态 4s 自动隐藏的计时器（失败态不自动隐藏）
/** 保存按钮负责的那组字段（与旧 #cfgSave 的 payload 逐字段一致）。 */
function readSettingsForm(){
  const to={}; const ft=Number($('#toFirstToken')?.value), si=Number($('#toStreamIdle')?.value), tt=Number($('#toTotal')?.value);
  if(ft>0) to.firstTokenMs=Math.round(ft*1000); if(si>0) to.streamIdleMs=Math.round(si*1000); if(tt>0) to.totalMs=Math.round(tt*1000);
  const payload={sandbox:$('#sbxSel')?.value, routing:Boolean($('#routeChk')?.checked), contextBudget:Number($('#budgetInput')?.value), autostart:Boolean($('#autoStartChk')?.checked), notify:Boolean($('#notifyChk')?.checked), appApiEnabled:Boolean($('#appApiEnabledChk')?.checked)};
  if(Object.keys(to).length) payload.timeout=to;
  // v0.14.0（审计 M-11）：应用模式子字段（经 body.appApi 提交；控件缺失的旧测试切片不产生该键）。
  const appApi={};
  const safety=$('#appApiSafetySel')?.value; if(['high','low','off'].includes(safety)) appApi.safetyLevel=safety;
  const maxTokens=Number($('#appApiMaxTokensInput')?.value); if(Number.isFinite(maxTokens)&&maxTokens>0) appApi.maxTokens=Math.round(maxTokens);
  const expires=Number($('#appApiFileExpiresInput')?.value); if(Number.isFinite(expires)&&expires>0) appApi.fileExpiresSeconds=Math.round(expires);
  const maxTurns=Number($('#appApiMaxTurnsInput')?.value); if(Number.isFinite(maxTurns)&&maxTurns>0) appApi.maxTurns=Math.round(maxTurns);
  const cleanupEl=$('#appApiCleanupChk'); if(cleanupEl) appApi.cleanupFiles=Boolean(cleanupEl.checked);
  if(Object.keys(appApi).length) payload.appApi=appApi;
  return payload;
}
/** 脏检查：当前表单与打开设置时的基线不同才算有改动。 */
function settingsDirty(){ return JSON.stringify(readSettingsForm())!==cfgBaseline; }
/** 弹窗内行内消息（#cfgSaveMsg）：错误留在原地（不自动消失）；成功随后关弹窗。 */
function showCfgSaveMsg(text, kind){
  const m=$('#cfgSaveMsg'); if(!m) return;
  m.textContent=String(text||''); m.hidden=!text;
  m.classList.toggle('u-err', kind==='err'); m.classList.toggle('u-ok', kind==='ok');
}
/** 每次改字段：刷新 #cfgSave 可用态；把上一次的红色错误清掉（改成可重试的编辑态）。 */
function syncSettingsDirty(){
  const dirty=settingsDirty();
  const b=$('#cfgSave'); if(b) b.disabled=!dirty;
  if(dirty){ const m=$('#cfgSaveMsg'); if(m&&m.classList.contains('u-err')) showCfgSaveMsg('', ''); }
  return dirty;
}
/** 打开设置：以当前表单为基线（没改动时保存按钮置灰；空点保存不发请求）。 */
function beginSettingsEdit(){
  cfgBaseline=JSON.stringify(readSettingsForm());
  showCfgSaveMsg('', '');
  syncSettingsDirty();
}
const cfgModalEl=$('#cfgModal');
if(cfgModalEl){ cfgModalEl.addEventListener('input', syncSettingsDirty); cfgModalEl.addEventListener('change', syncSettingsDirty); }
$('#cfgSave').onclick=async ()=>{
  const btn=$('#cfgSave');
  if(btn&&btn.disabled) return; // 脏检查：没有改动（或正在保存）→ 不发请求
  const payload=readSettingsForm();
  if(!settingsDirty()){ closeSettingsPanel(); return; }
  const oldLabel=btn?btn.textContent:'';
  if(btn){ btn.disabled=true; btn.textContent='保存中…'; }
  let ok=false;
  try{ ok=await applyConfig(payload); }catch{ ok=false; }
  if(btn) btn.textContent=oldLabel;
  if(ok){
    cfgBaseline=JSON.stringify(payload);
    closeSettingsPanel(); // 只有保存成功才关弹窗（失败保持打开 + 行内错误）
  }else if(btn){
    btn.disabled=false; // 失败：保留弹窗与用户输入，允许改完重试
  }
};
async function applyConfig(payload, revertTarget){
  let r=null, j={};
  try{
    r=await fetch('/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
    j=await r.json().catch(()=>({error:'请求失败（HTTP '+r.status+'）'}));
  }catch(e){ j={error:'网络错误（'+((e&&e.message)||'请求失败')+'）'}; }
  const m=$('#cfgMsg');
  if(r&&r.ok&&j&&j.ok){
    if(m){
      if(payload.model!==undefined) m.textContent='✓ 已切换 '+j.model;
      else if(payload.permission!==undefined) m.textContent='✓ 权限 '+j.permission;
      else m.textContent='✓ 设置已保存';
      m.classList.remove('u-err'); m.classList.add('u-ok'); m.hidden=false;
      clearTimeout(cfgMsgTimer); cfgMsgTimer=setTimeout(()=>{m.hidden=true;},4000);
    }
    showCfgSaveMsg('', '');
    reloadModels(); // 路由/沙箱等状态徽章实时刷新
    return true;
  }
  const err=String((j&&j.error)||('HTTP '+(r?r.status:'网络错误')));
  // v0.13.2：appApi.enabled 开关保存失败 → 勾选回退到当前生效态（状态不变；服务端 draft 未 commit）。
  // typeof 守卫：ui-u4 用受限 new Function 跑本函数，不注入 appModeGateCache（真实页面里必有）。
  if(payload.appApiEnabled!==undefined && typeof appModeGateCache!=='undefined'){
    const chk=$('#appApiEnabledChk'); if(chk) chk.checked=appModeGateCache?appModeGateCache.enabled===true:false;
  }
  // v0.14.0（M-11）：应用模式子字段保存失败 → 控件回退到最近一次 /api/state.appApi（状态不变）。
  if(payload.appApi!==undefined && typeof appApiSettingsCache!=='undefined'){
    if(appApiSettingsCache) applyAppApiSettingsUI(appApiSettingsCache);
  }
  // 行内错误：弹窗开着 → #cfgSaveMsg（不自动消失）；弹窗关着（模型/权限即时切换）→ 顶栏 #cfgMsg + banner。
  if(m){ m.textContent='✖ '+err; m.classList.remove('u-ok'); m.classList.add('u-err'); m.hidden=false; clearTimeout(cfgMsgTimer); }
  if(cfgModalEl && !cfgModalEl.hidden) showCfgSaveMsg('✖ 保存失败：'+err+'（设置未保存）', 'err');
  else { showCfgSaveMsg('✖ 保存失败：'+err, 'err'); renderBanner({text:'✖ 设置保存失败：'+err+'（原设置未变）', warn:true}); }
  if(revertTarget){
    try{
      const st=await fetch('/api/state',{cache:'no-store'});
      const sj=await st.json();
      revertTarget.value=revertTarget.id==='modelSel'?sj.model:sj.permission;
    }catch{}
  }
  return false;
}
$('#modelSel').addEventListener('change', e=>{ runState.modelName=e.target.value; runState.modelLabel=(modelsCache.find((m)=>m&&(m.id||m.name)===e.target.value)||{}).label||e.target.value; applyConfig({model:e.target.value}, e.target); renderSessionSettings(); renderRunPanel(); });
$('#permSel').addEventListener('change', e=>{ runState.permissionMode=e.target.value; runState.permissionSource='explicit'; applyConfig({permission:e.target.value}, e.target); renderSessionSettings(); renderWorkStatus(); });
// v0.3.0 P0-3：会话边界收尾（切换/新对话时提取项目记忆+日志，fire-and-forget 不阻塞 UI）
function finalizeCurrentSession(){
  if(!currentSession) return;
  fetch('/api/session-finalize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({file:currentSession})}).catch(()=>{});
}
// ==== v0.13.2 U4-1：>200 条消息虚拟化（只渲染窗口；数据留在 sessionMessages 里，DOM 节点数 O(窗口)）====
let sessionMessages = [];       // 当前会话快照的全部可渲染消息（数据源；不把 1000 条都塞进 DOM）
let sessionFirstShown = 0;      // 当前窗口第一条在 sessionMessages 的下标（>0 即还有更早）
let sessionShownCount = MSG_WINDOW_DEFAULT;
let eventCursor = 0;            // 会话事件日志游标（event seq，跨轮单调；≠ SSE streamSeq）
async function loadSession(file){
  // v0.6.41（§1.1 B1）：先取快照、成功后再清窗——resync 重取失败时当前窗口必须原样保留。
  if(currentSession && currentSession!==file) finalizeCurrentSession();
  const r=await fetch('/api/session?file='+encodeURIComponent(file));
  const j=await r.json().catch(()=>({}));
  if(!r.ok) return null; // 不抛：既有调用方忽略返回值；resync 看到 null 就走"重取失败"的可见提示
  currentSession=file; chatEl.innerHTML=''; clearBanners(); resetTraceState();
  // U4-1：数据留全量、DOM 只渲染最后 MSG_WINDOW_DEFAULT 条（1000 条消息 → 60 个消息节点 + 1 个「加载更早」）。
  sessionMessages=(j.messages||[]).filter((m)=>!(typeof m.content==='string'&&m.content.startsWith('（系统提示）')));
  sessionShownCount=MSG_WINDOW_DEFAULT;
  const win=renderSessionWindowMessages(sessionMessages, sessionShownCount);
  sessionFirstShown=win.start;
  eventCursor=Number(j.lastEventSeq)||0; // 事件日志游标（/api/events 的 after 用；不是 streamSeq）
  syncLoadEarlierButton();
  resetChatScroll();
  if(j.workspace){ const sel=$('#wsSel'); const has=[...sel.options].some(o=>o.value===j.workspace); if(has){ sel.value=j.workspace; } else { refreshWsSel(); } renderBanner({text:'↩ 已回到该会话的工作空间：'+j.workspace}); } if(j.taskState&&(j.taskState.status==='cap'||j.taskState.status==='interrupted')){ renderBanner({text:'⚠ 该会话有未完成任务（步数上限中断）——直接发送消息即可从断点续跑，已完成文件不会重复做。', warn:true}); } scrollBottom(); renderEmptyState(); renderCrumb();
  return j; // resync 用 j.messages 确认快照形状；j.lastEventSeq 属 B2（事件日志游标）
}
/**
 * U4-1 窗口渲染：只遍历窗口 [start, total)，逐条复用既有 addUser/newAiMsg 渲染（时间戳/工具条语义不变）。
 * 返回 msgWindowView 结果（start 用于「加载更早」的边界）。test/ui-u4.js 抽本函数跑 DOM 桩。
 */
function renderSessionWindowMessages(messages, shown){
  const win=msgWindowView(messages.length, shown);
  for(let i=win.start;i<messages.length;i++){
    const m=messages[i];
    if(m.role==='user') addUser(m.content, m.ts);
    else { const el=newAiMsg(m.ts); aiContent(el).innerHTML=typeof m.content==='string'?renderMarkdown(m.content):appHistoryHtml(m.content); }
  }
  return win;
}
// ==== /U4-1 窗口渲染 ====
/** 「加载更早」按钮：只在还有更早消息时出现（chatEl 第一个子节点，不占消息计数）。 */
function syncLoadEarlierButton(){
  const old=$('#loadEarlierBtn'); if(old) old.remove();
  if(sessionFirstShown<=0) return;
  const b=document.createElement('button');
  b.type='button'; b.id='loadEarlierBtn'; b.className='load-earlier';
  b.textContent='↑ 加载更早的 '+Math.min(sessionFirstShown, MSG_WINDOW_BATCH)+' 条（还有 '+sessionFirstShown+' 条未显示）';
  b.setAttribute('aria-label','加载更早的消息（还有 '+sessionFirstShown+' 条）');
  b.onclick=loadEarlierMessages;
  chatEl.insertBefore(b, chatEl.firstChild);
}
/** U4-1「加载更早」：把上一批消息 prepend 到当前第一条消息之前，并保持滚动锚点（不跳动）。 */
function loadEarlierMessages(){
  if(sessionFirstShown<=0) return;
  const scroller=document.querySelector('main');
  const prevTop=scroller?scroller.scrollTop:0;
  const prevHeight=scroller?scroller.scrollHeight:0;
  const nextFrom=Math.max(0, sessionFirstShown-MSG_WINDOW_BATCH);
  const first=chatEl.querySelector('.msg-user, .msg-ai');
  for(let i=nextFrom;i<sessionFirstShown;i++){
    const m=sessionMessages[i];
    let node=null;
    if(m.role==='user') node=addUser(m.content, m.ts);
    else { node=newAiMsg(m.ts); aiContent(node).innerHTML=typeof m.content==='string'?renderMarkdown(m.content):appHistoryHtml(m.content); }
    // addUser/newAiMsg 默认 append 到末尾；这里把新节点搬到旧的「首条消息」之前（顺序 = 原消息顺序）。
    if(first && node && node.parentNode===chatEl) chatEl.insertBefore(node, first);
  }
  sessionFirstShown=nextFrom;
  if(scroller) scroller.scrollTop=scrollTopAfterPrepend({prevTop, prevHeight, nextHeight:scroller.scrollHeight});
  clearChatUnread(); // prepend 的是旧消息，不是「新内容」
  syncLoadEarlierButton();
  const nb=$('#loadEarlierBtn'); if(nb&&nb.focus) try{ nb.focus({preventScroll:true}); }catch{}
}
/** 新对话 / 空会话：清掉窗口数据与「加载更早」按钮。 */
function resetSessionWindow(){
  sessionMessages=[]; sessionFirstShown=0; sessionShownCount=MSG_WINDOW_DEFAULT; eventCursor=0;
  const old=$('#loadEarlierBtn'); if(old) old.remove();
  resetChatScroll();
}

// §138：主按钮在生成态=停止，必须走**同一个**停止出口（stopTurnFromButton → stopTurn → POST /api/abort）
sendBtn.onclick=()=>{ if(generating){ stopTurnFromButton(); } else { send(); } };
input.addEventListener('keydown',e=>{
  if(e.isComposing) return;
  if(e.key!=='Enter'||e.shiftKey) return;
  e.preventDefault();
  // v0.6.40：生成中 Cmd/Ctrl+Enter = 插话（注入当前轮）；Enter = 排队（本轮结束后发送）。
  if((e.metaKey||e.ctrlKey)&&generating){ steerInput(); return; }
  send();
});
input.addEventListener('input',()=>{ input.style.height='44px'; input.style.height=Math.min(input.scrollHeight,200)+'px'; setBtn(); });
$('#newChat').onclick=async()=>{
  // v0.13.2 H-07：生成中新建必须先确认「停止并切换」；取消则原视图不动。
  if(!(await guardSessionSwitch())) return;
  viewEpoch+=1; // 新视图代次：旧轮的晚到 done/帧不再归属当前视图
  finalizeCurrentSession(); currentSession=null; chatEl.innerHTML=''; clearBanners(); resetTraceState(); resetSessionWindow(); renderEmptyState(); renderCrumb(); refreshSessions();
};
$('#sessMgrBtn').onclick=openSessModal;
/** 关闭会话管理（关闭按钮 / Esc 共用）。 */
function closeSessModal(){ closeOverlay($('#sessModal')); }
$('#sessClose').onclick=closeSessModal;
async function openSessModal(){
  // U1-1：会话管理走统一 overlay；重新打开（改名/删除后）复用已入栈的 entry，不重置 opener。
  openOverlay($('#sessModal'), { labelledBy: 'sessTitle', onClose: closeSessModal, initialFocus: () => $('#sessClose') });
  await refreshSessions(); // 复用同一次分组缓存：打开管理面板不再单独算一遍
  const list=$('#sessList'); list.innerHTML='';
  if(!sessionsCache.length){ list.innerHTML='<div class="u-empty">暂无会话</div>'; return; }
  for(const g of sessionsGroupedCache){
    // 小号次要文本、不可点击、不可折叠；只是分组标签。
    const gh=document.createElement('div'); gh.className='sess-group'; gh.textContent=g.title; list.appendChild(gh);
    for(const s of g.items){
      const div=document.createElement('div'); div.className='list-row list-row-md';
      div.innerHTML='<span class="u-grow">'+esc(s.label)+'</span>';
      const rn=document.createElement('button'); rn.textContent='重命名'; rn.classList.add('btn-compact'); rn.onclick=async()=>{ const t=await uiPrompt('新标题：', s.file.replace(/\.jsonl$/,'')); if(!t) return; const rr=await fetch('/api/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'rename',file:s.file,title:t})}); const jj=await rr.json().catch(()=>({error:'失败'})); if(jj.ok){ await refreshSessions(); openSessModal(); } else uiAlert(jj.error||'重命名失败'); };
      const dl=document.createElement('button'); dl.textContent='删除'; dl.className='danger'; dl.classList.add('btn-compact'); dl.onclick=async()=>{ if(generating&&currentSession===s.file){ uiAlert('本轮仍在生成：请先停止本轮，再删除当前会话。'); return; } if(!await uiConfirm('删除会话 '+s.file+'？此操作不可恢复。')) return; const rr=await fetch('/api/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'delete',file:s.file})}); const jj=await rr.json().catch(()=>({error:'失败'})); if(jj.ok){ if(currentSession===s.file){ viewEpoch+=1; currentSession=null; chatEl.innerHTML=''; clearBanners(); resetSessionWindow(); renderEmptyState(); } await refreshSessions(); openSessModal(); } else uiAlert(jj.error||'删除失败'); };
      div.appendChild(rn); div.appendChild(dl); list.appendChild(div);
    }
  }
}
$('#sessions').onchange=async e=>{
  const v=e.target.value;
  if(v===(currentSession||'')) return; // 点自己：没有切换，不打扰生成
  // v0.13.2 H-07：生成中切换会话先确认「停止并切换」；取消 → 下拉回到当前会话，视图不动。
  if(!(await guardSessionSwitch())){ e.target.value=currentSession||''; return; }
  viewEpoch+=1;
  if(v){ loadSession(v); } else { finalizeCurrentSession(); currentSession=null; chatEl.innerHTML=''; clearBanners(); resetTraceState(); resetSessionWindow(); renderEmptyState(); renderCrumb(); }
};

// ============================================================================
// UI v2 §13.3 交付物：右栏列表 + 只读预览抽屉 + 行内文件操作
//（§13.1 用户消息复制/编辑重发、§13.2 选中文本右键菜单见下方各自小节）
//
// 纪律：本节只做 DOM 接线与网络调用；可测的纯计算（类型判定 / CSV / Markdown 最小渲染 /
// 200 行截断 / truncate keep 计算 / 列表行视图模型）全部在 `preview.js`，由 test/preview.js 直测。
// 不改 SSE 协议、不改 /api/chat 语义；桌面能力一律经 `window.__MDH_DESKTOP__.fileActions`
// （浏览器里该对象为 undefined → 桌面专属动作明确隐藏而不是点了没反应）。
// ============================================================================

/** 代码类扩展名：预览时走「语法高亮 + 行号」。 */
const PV_CODE_EXTS = new Set(['js', 'mjs', 'cjs', 'ts', 'py', 'sh', 'bash', 'json', 'jsonl', 'css', 'html', 'htm', 'yml', 'yaml', 'toml', 'ini', 'xml', 'sql', 'rs', 'go', 'java', 'c', 'h']);
// v0.13.2 U4-3：长代码预览限行分批——默认只高亮前 300 行（1000+ 行不再一口气建 1000+ 行 DOM）。
const PV_CODE_MAX_LINES = 300;

/** 桌面能力面（浏览器里为 undefined——这是唯一的「我在不在桌面壳里」判据）。 */
function desktopFileActions() {
  const d = window.__MDH_DESKTOP__;
  return d && d.fileActions && typeof d.fileActions === 'object' ? d.fileActions : null;
}
/** 桌面 IPC 的 root 参数：当前会话工作空间（主进程会在自己那一侧用 resolveInside 再复核一次）。 */
function desktopWorkspaceRoot() {
  return String(workingDirCache || '');
}

// —— 通用 toast：所有动作（成功/失败）都必须「说话」；失败说明原因 ——
let toastSeq = 0;
/**
 * @param {string} text
 * @param {{error?: boolean, ms?: number, actionLabel?: string, onAction?: () => any}} [opts]
 * @returns {{close: () => void} | null}
 */
function toast(text, opts) {
  const host = $('#toastHost');
  if (!host) return null;
  const o = opts || {};
  // 最多并存 3 条：交付物连点时不许把屏幕糊满
  while (host.children.length >= 3) host.firstElementChild?.remove();
  const el = document.createElement('div');
  el.className = 'toast' + (o.error ? ' err' : '');
  el.dataset.toast = String(++toastSeq);
  const span = document.createElement('span');
  span.textContent = String(text);
  el.appendChild(span);
  /** @type {any} */
  let timer = null;
  const close = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    el.remove();
  };
  if (o.actionLabel && typeof o.onAction === 'function') {
    const act = document.createElement('button');
    act.type = 'button';
    act.className = 'toast-act';
    act.textContent = o.actionLabel;
    act.onclick = () => {
      close();
      try {
        const p = o.onAction?.();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch { /* 动作自身已 toast 反馈 */ }
    };
    el.appendChild(act);
  }
  host.appendChild(el);
  timer = setTimeout(close, Number(o.ms) || 6000);
  return { close };
}

// ============================================================================
// §13.3 交付物：状态 / 右栏列表 / 行内菜单 / 预览抽屉
// ============================================================================

/** 本轮（及本会话已加载的）交付物：{path,name,size,mtimeMs,kind}，按出现顺序去重。 */
const deliverables = [];
let deliverMetaSeq = 0;

/**
 * 消息流里的「交付物」卡（UI v2 §13.3）：与右栏交付物列表**共用**同一套操作
 * （预览 / ⋯ → 打开所在文件夹、复制路径、另存为、用默认应用打开）。
 * v0.12.1 真机事故：右栏有操作、聊天里只是一行路径 —— 用户合理认为功能没实现。
 * @param {unknown} list ev.stats.deliverables（相对或绝对路径数组）
 * @param {Element} parent 挂载点（本轮 AI 消息容器）
 */
function renderDeliverCard(list, parent) {
  if (!Array.isArray(list) || !list.length || !parent) return;
  const card = document.createElement('div');
  card.className = 'deliver';
  const title = document.createElement('div');
  title.className = 't';
  title.textContent = '📦 交付物（' + list.length + ' 个文件）';
  card.appendChild(title);
  for (const raw of list) {
    const p = absoluteArtifactPath(raw, workingDirCache) || String(raw);
    const item = deliverables.find((d) => d.path === p)
      || { path: p, name: baseName(p), size: null, mtimeMs: 0, kind: artifactKindOf(p) };
    const row = document.createElement('div');
    row.className = 'i';
    row.dataset.path = p;
    const name = document.createElement('span');
    name.className = 'dv-name';
    name.title = p;
    name.textContent = String(raw);
    if (p.toLowerCase().endsWith('.html')) {
      const tag = document.createElement('span');
      tag.className = 'u-emphasis';
      tag.textContent = ' — 浏览器打开即可运行';
      name.appendChild(tag);
    }
    const acts = document.createElement('span');
    acts.className = 'dv-acts';
    const pv = document.createElement('button');
    pv.type = 'button'; pv.className = 'dv-btn'; pv.textContent = '预览'; pv.title = '预览（只读）';
    pv.onclick = (e) => { e.stopPropagation(); openPreview(item); };
    const more = document.createElement('button');
    more.type = 'button'; more.className = 'dv-btn'; more.textContent = '⋯'; more.title = '更多操作'; more.setAttribute('aria-label', '更多操作');
    more.onclick = (e) => { e.stopPropagation(); openDeliverMenu(item, more); };
    acts.appendChild(pv); acts.appendChild(more);
    row.appendChild(name); row.appendChild(acts);
    row.addEventListener('dblclick', () => openPreview(item));
    card.appendChild(row);
  }
  parent.appendChild(card);
}

/** 预览抽屉当前项（含 objectURL，关闭时必须 revoke）。 */
let pvCurrent = null;

/** 清空交付物（切换/新建会话时调用：上一会话的交付物不得串到新会话）。 */
function clearDeliverables() {
  deliverables.length = 0;
  deliverMetaSeq += 1;
  renderDeliverables();
}

/**
 * 记录一轮 done 事件里的交付物（绝对路径数组）。先按文件名立即可见，再异步补大小/时间/类型。
 * @param {unknown} list ev.stats.deliverables
 */
function recordDeliverables(list) {
  if (!Array.isArray(list) || !list.length) return;
  /** @type {any[]} */
  const fresh = [];
  for (const raw of list) {
    // 工具记录的 path 可能是相对工作空间的相对路径；/api/artifact 只收绝对路径 —— 用会话工作空间补齐
    const p = absoluteArtifactPath(raw, workingDirCache);
    if (!p || deliverables.some((d) => d.path === p)) continue;
    const item = { path: p, name: baseName(p), size: null, mtimeMs: 0, kind: artifactKindOf(p) };
    deliverables.push(item);
    fresh.push(item);
  }
  if (!fresh.length) return;
  renderDeliverables();
  const seq = ++deliverMetaSeq;
  hydrateDeliverables(fresh, seq);
}

/**
 * 用 /api/artifact?meta=1 补全列表行元数据（不读正文）。失败保留文件名，不阻塞、不报错。
 * @param {any[]} items
 * @param {number} seq
 */
async function hydrateDeliverables(items, seq) {
  await Promise.all(items.map(async (it) => {
    try {
      const r = await fetch('/api/artifact?meta=1&path=' + encodeURIComponent(it.path), { cache: 'no-store' });
      const j = await r.json().catch(() => null);
      if (seq !== deliverMetaSeq) return;
      if (!r.ok || !j || j.ok !== true) return;
      it.name = String(j.name || it.name);
      it.size = Number(j.size) || 0;
      it.mtimeMs = Number(j.mtimeMs) || 0;
      it.kind = j.kind === 'image' ? 'image' : j.kind === 'text' ? 'text' : 'other';
    } catch { /* 元数据失败：列表仍可用（名称 + 「—」） */ }
  }));
  if (seq !== deliverMetaSeq) return;
  renderDeliverables();
}

/** 渲染右栏交付物列表（空态「本轮暂无交付物」）。 */
function renderDeliverables() {
  const list = $('#rpDeliverList');
  if (!list) return;
  const meta = $('#rpDeliverMeta');
  if (meta) meta.textContent = String(deliverables.length);
  list.innerHTML = '';
  if (!deliverables.length) {
    const empty = document.createElement('div');
    empty.className = 'dv-empty';
    empty.textContent = '本轮暂无交付物';
    list.appendChild(empty);
    return;
  }
  for (const item of deliverables) {
    const view = artifactRowView(item);
    const row = document.createElement('div');
    row.className = 'dv-row';
    row.dataset.path = item.path;
    row.title = item.path;
    const ico = document.createElement('span');
    ico.className = 'dv-ico';
    ico.textContent = view.icon;
    const main = document.createElement('div');
    main.className = 'dv-main';
    const name = document.createElement('div');
    name.className = 'dv-name';
    name.textContent = view.name;
    const m = document.createElement('div');
    m.className = 'dv-meta';
    m.textContent = view.meta || '—';
    main.appendChild(name); main.appendChild(m);
    const acts = document.createElement('div');
    acts.className = 'dv-acts';
    const previewBtn = document.createElement('button');
    previewBtn.type = 'button'; previewBtn.className = 'dv-btn'; previewBtn.textContent = '预览';
    previewBtn.onclick = (e) => { e.stopPropagation(); openPreview(item); };
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button'; moreBtn.className = 'dv-btn'; moreBtn.textContent = '⋯';
    moreBtn.title = '更多操作'; moreBtn.setAttribute('aria-label', '更多操作');
    moreBtn.onclick = (e) => { e.stopPropagation(); openDeliverMenu(item, moreBtn); };
    acts.appendChild(previewBtn); acts.appendChild(moreBtn);
    row.appendChild(ico); row.appendChild(main); row.appendChild(acts);
    // 双击行 = 预览（与「预览」按钮同一入口）
    row.addEventListener('dblclick', () => openPreview(item));
    list.appendChild(row);
  }
}

/**
 * 交付物行「⋯」菜单：打开所在文件夹（桌面）/ 复制路径 / 另存为… / 用默认应用打开（桌面）。
 * @param {any} item
 * @param {Element} anchor
 */
function openDeliverMenu(item, anchor) {
  const menu = $('#popMenu');
  if (!menu) return;
  closeAllMenus();
  menu.innerHTML = '';
  /** @param {string} label @param {() => any} fn @param {{desktop?: boolean, title?: string}} [opt] */
  const add = (label, fn, opt) => {
    const o = opt || {};
    const d = document.createElement('div');
    d.className = 'cm-item';
    d.setAttribute('role', 'menuitem');
    d.textContent = label;
    if (o.title) d.title = o.title;
    d.onclick = () => { closeAllMenus(); fn(); };
    menu.appendChild(d);
  };
  const sep = () => { const d = document.createElement('div'); d.className = 'cm-sep'; menu.appendChild(d); };
  add('预览', () => openPreview(item));
  sep();
  if (!desktopFileActions()) {
    add('打开所在文件夹（仅桌面版）', () => toast('「打开所在文件夹」需要在桌面版里使用；浏览器内请用「复制路径」', { error: true }), { title: '浏览器无法定位系统文件管理器' });
  } else {
    add('打开所在文件夹', () => revealArtifact(item));
  }
  add('复制路径', () => copyArtifactPath(item));
  add('另存为…', () => saveArtifactAs(item));
  if (desktopFileActions()) add('用默认应用打开', () => openArtifactDefault(item));
  const r = anchor.getBoundingClientRect();
  placePopMenu(menu, Math.min(r.left, window.innerWidth - 240), r.bottom + 4);
}

/** 行内菜单定位（先显示再量尺寸，避免贴在屏幕外）。 */
function placePopMenu(menu, x, y) {
  // U1-1：交付物菜单入栈（非模态、不锁焦点、不 inert 背景；Esc 关栈顶 → closeAllMenus）。
  openOverlay(menu, { modal: false, trap: false, focus: false, onClose: closeAllMenus });
  const rect = menu.getBoundingClientRect();
  const pad = 8;
  const left = Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad));
  let top = y;
  if (top + rect.height > window.innerHeight - pad) top = Math.max(pad, window.innerHeight - rect.height - pad);
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
}

/** 复制交付物绝对路径（唯一在所有环境都可用的动作）。 */
function copyArtifactPath(item) {
  copyToClipboard(item.path).then(
    () => toast('已复制路径：' + item.path, { ms: 4000 }),
    () => toast('复制路径失败：剪贴板不可用（可手动选中路径复制）', { error: true })
  );
}

/** 桌面：在文件管理器里定位文件。 */
async function revealArtifact(item) {
  const fa = desktopFileActions();
  if (!fa) { toast('「打开所在文件夹」仅桌面版可用；浏览器内请用「复制路径」', { error: true }); return; }
  try {
    const r = await fa.reveal(item.path, desktopWorkspaceRoot());
    if (r && r.ok) toast('已在文件管理器中定位：' + item.name, { ms: 4000 });
    else toast('打开所在文件夹失败：' + String((r && r.error) || '未知原因'), { error: true });
  } catch (e) {
    toast('打开所在文件夹失败：' + String((e && e.message) || 'IPC 调用异常'), { error: true });
  }
}

/** 桌面：交给系统默认应用打开。 */
async function openArtifactDefault(item) {
  const fa = desktopFileActions();
  if (!fa) { toast('「用默认应用打开」仅桌面版可用', { error: true }); return; }
  try {
    const r = await fa.open(item.path, desktopWorkspaceRoot());
    if (r && r.ok) toast('已交给系统默认应用打开：' + item.name, { ms: 4000 });
    else toast('用默认应用打开失败：' + String((r && r.error) || '未知原因'), { error: true });
  } catch (e) {
    toast('用默认应用打开失败：' + String((e && e.message) || 'IPC 调用异常'), { error: true });
  }
}

/**
 * 另存为：桌面走 fileActions.saveAs（系统保存对话框 + 主进程复制）；
 * 浏览器回落 `<a download>` 指向 `/api/artifact?path=…&raw=1`
 * （带访问令牌时该 URL 需令牌头，故先用 fetch 取 blob 再用 `<a download>` 保存——仍是同一端点）。
 * @param {any} item
 */
async function saveArtifactAs(item) {
  const fa = desktopFileActions();
  if (fa) {
    try {
      const r = await fa.saveAs(item.path, desktopWorkspaceRoot(), item.name);
      if (r && r.ok) toast('已另存为：' + String(r.savedTo || item.name), { ms: 5000 });
      else if (r && r.canceled) toast('已取消另存为', { ms: 3000 });
      else toast('另存为失败：' + String((r && r.error) || '未知原因'), { error: true });
    } catch (e) {
      toast('另存为失败：' + String((e && e.message) || 'IPC 调用异常'), { error: true });
    }
    return;
  }
  const endpoint = '/api/artifact?path=' + encodeURIComponent(item.path) + '&raw=1';
  try {
    let href = endpoint;
    if (AUTH_TOKEN) {
      // 原生下载不会带 X-MingDao-Token：先 JSON/二进制取回再走同一 <a download>。
      const res = await fetch(endpoint);
      if (!res.ok) {
        const j = await res.json().catch(() => null);
        throw new Error(String((j && j.error) || ('HTTP ' + res.status)));
      }
      href = URL.createObjectURL(await res.blob());
    }
    const a = document.createElement('a');
    a.href = href;
    a.download = String(item.name || 'download');
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (href !== endpoint) setTimeout(() => { try { URL.revokeObjectURL(href); } catch { /* ignore */ } }, 10000);
    toast('已开始下载：' + String(item.name || '文件'), { ms: 4000 });
  } catch (e) {
    toast('另存为失败：' + String((e && e.message) || '浏览器不支持下载'), { error: true });
  }
}

/** 关闭预览抽屉（撤销 objectURL，避免大图占内存）。 */
function closePreview() {
  const drawer = $('#pvDrawer');
  if (pvCurrent && pvCurrent.objectUrl) { try { URL.revokeObjectURL(pvCurrent.objectUrl); } catch { /* ignore */ } }
  pvCurrent = null;
  if (drawer) {
    drawer.classList.remove('on');
    closeOverlay(drawer); // U1-1：统一管理器负责隐藏抽屉 + scrim(#pvMask)、恢复背景 inert 与焦点
  }
}

/** 预览底部操作条：桌面专属按钮在浏览器里**隐藏**（不是可点但失败）。 */
function syncPreviewActions() {
  const desktop = Boolean(desktopFileActions());
  const reveal = $('#pvReveal');
  const def = $('#pvDefaultApp');
  if (reveal) reveal.hidden = !desktop;
  if (def) def.hidden = !desktop;
}

/**
 * 打开预览抽屉（§13.3）：右侧 720 宽覆盖、r-panel 左圆角、E2 阴影；
 * md → markdownMini（先转义再转换）；代码 → highlight + 行号；csv → 前 200 行表格；
 * 图片 → 居中；其它文本 → 前 200 行；不支持的二进制 → 提示用默认应用打开。
 * @param {any} item
 */
async function openPreview(item) {
  const drawer = $('#pvDrawer');
  const mask = $('#pvMask');
  const body = $('#pvBody');
  if (!drawer || !mask || !body) return;
  if (pvCurrent && pvCurrent.objectUrl) { try { URL.revokeObjectURL(pvCurrent.objectUrl); } catch { /* ignore */ } }
  pvCurrent = { item, objectUrl: null };
  const view = artifactRowView(item);
  const title = $('#pvTitle'); if (title) title.textContent = view.name;
  const metaEl = $('#pvMeta'); if (metaEl) metaEl.textContent = view.meta;
  // U1-1：预览抽屉走统一 overlay——模态（scrim 挡住正文）、aria-labelledby 指向 #pvTitle；
  // #pvMask 作为 scrim 由管理器一起显隐并排除在 inert 之外（否则点遮罩关不掉）。
  openOverlay(drawer, { labelledBy: 'pvTitle', scrim: mask, onClose: closePreview, initialFocus: () => $('#pvClose') });
  // 下一帧加 .on 让过渡真正发生（hidden 元素上直接加类不会有 transition）
  requestAnimationFrame(() => drawer.classList.add('on'));
  syncPreviewActions();
  body.innerHTML = '<div class="pv-loading">正在读取预览…</div>';
  const kind = item.kind === 'image' || item.kind === 'text' ? item.kind : artifactKindOf(item.name);
  try {
    if (kind === 'image') {
      const res = await fetch('/api/artifact?path=' + encodeURIComponent(item.path) + '&raw=1');
      if (!res.ok) {
        const j = await res.json().catch(() => null);
        throw new Error(String((j && j.error) || ('HTTP ' + res.status)));
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      if (!pvCurrent || pvCurrent.item !== item) { URL.revokeObjectURL(url); return; }
      pvCurrent.objectUrl = url;
      const wrap = document.createElement('div');
      wrap.className = 'pv-img-wrap';
      const img = document.createElement('img');
      img.alt = String(item.name || '图片');
      img.src = url;
      img.onerror = () => toast('图片解码失败：格式可能损坏或不受支持', { error: true });
      wrap.appendChild(img);
      body.innerHTML = '';
      body.appendChild(wrap);
      return;
    }
    const res = await fetch('/api/artifact?path=' + encodeURIComponent(item.path));
    const j = await res.json().catch(() => null);
    if (!res.ok || !j || j.ok !== true) throw new Error(String((j && j.error) || ('HTTP ' + res.status)));
    if (!pvCurrent || pvCurrent.item !== item) return;
    body.innerHTML = '';
    if (j.kind === 'other') {
      body.appendChild(previewUnsupported(item, j.size));
      return;
    }
    if (j.kind !== 'text') {
      body.appendChild(previewUnsupported(item, j.size));
      return;
    }
    const name = String(j.name || item.name || '');
    const ext = String(name.split('.').pop() || '').toLowerCase();
    // 元数据以服务端为准回写一行（大小/时间可能刚变）
    if (metaEl) metaEl.textContent = artifactRowView({ path: item.path, name, size: j.size, mtimeMs: j.mtimeMs, kind: 'text' }).meta;
    body.appendChild(renderTextPreview(ext, String(j.text ?? ''), Boolean(j.truncated)));
  } catch (e) {
    body.innerHTML = '';
    const note = document.createElement('div');
    note.className = 'pv-fallback';
    note.textContent = '预览失败：' + String((e && e.message) || '未知错误') + '（文件可能已被移走或改动；可用「另存为」再用默认应用打开）';
    body.appendChild(note);
    toast('预览失败：' + String((e && e.message) || '未知错误'), { error: true });
  }
}

/**
 * 不支持预览的类型：说明 + 三个真实可用的动作（不撒谎说"已打开"）。
 * @param {any} item
 * @param {unknown} size
 * @returns {HTMLElement}
 */
function previewUnsupported(item, size) {
  const box = document.createElement('div');
  box.className = 'pv-fallback';
  const p = document.createElement('div');
  p.textContent = '该类型不支持内置预览（' + fmtBytes(size) + '）。可以用系统默认应用打开，或另存到本地。';
  box.appendChild(p);
  const row = document.createElement('div');
  row.className = 'pv-fallback-row';
  const def = document.createElement('button');
  def.type = 'button'; def.className = 'dv-btn'; def.textContent = '用默认应用打开 ↗';
  def.onclick = () => openArtifactDefault(item);
  if (!desktopFileActions()) def.hidden = true;
  const save = document.createElement('button');
  save.type = 'button'; save.className = 'dv-btn'; save.textContent = '另存为…';
  save.onclick = () => saveArtifactAs(item);
  const copy = document.createElement('button');
  copy.type = 'button'; copy.className = 'dv-btn'; copy.textContent = '复制路径';
  copy.onclick = () => copyArtifactPath(item);
  row.appendChild(def); row.appendChild(save); row.appendChild(copy);
  box.appendChild(row);
  return box;
}

/**
 * 文本预览渲染（.md / .csv / 代码 / 其它文本）。
 * @param {string} ext
 * @param {string} text
 * @param {boolean} truncatedByService 服务端 512KB 截断标记
 * @returns {HTMLElement}
 */
function renderTextPreview(ext, text, truncatedByService) {
  const holder = document.createElement('div');
  if (truncatedByService) {
    const n = document.createElement('div');
    n.className = 'pv-trunc';
    n.textContent = '文件较大：只显示前 512KB（完整内容请用「另存为」/默认应用打开）';
    holder.appendChild(n);
  }
  if (ext === 'md' || ext === 'markdown') {
    const md = document.createElement('div');
    md.className = 'pv-md';
    // markdownMini 内部：先 escHtml 再转换——输出可以安全 innerHTML（XSS 由 test/preview.js 钉住）
    md.innerHTML = markdownMini(text).html;
    holder.appendChild(md);
    return holder;
  }
  if (ext === 'csv') {
    const pv = csvPreview(text);
    const wrap = document.createElement('div');
    wrap.className = 'pv-csv-wrap';
    const table = document.createElement('table');
    table.className = 'pv-table';
    const thead = document.createElement('thead');
    const htr = document.createElement('tr');
    for (const h of pv.headers) {
      const th = document.createElement('th');
      th.textContent = h || '';
      htr.appendChild(th);
    }
    thead.appendChild(htr); table.appendChild(thead);
    const tbody = document.createElement('tbody');
    for (const row of pv.rows) {
      const tr = document.createElement('tr');
      for (let i = 0; i < Math.max(pv.columns, row.length); i += 1) {
        const td = document.createElement('td');
        td.textContent = row[i] === undefined ? '' : row[i];
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    holder.appendChild(wrap);
    const note = document.createElement('div');
    note.className = 'pv-csv-note';
    note.textContent = pv.totalRows > pv.rows.length
      ? '显示前 ' + pv.rows.length + ' 行 / 共 ' + pv.totalRows + ' 行（表头冻结）'
      : '共 ' + pv.totalRows + ' 行';
    holder.appendChild(note);
    return holder;
  }
  if (PV_CODE_EXTS.has(ext)) {
    // 代码：行号 + 复用现有语法高亮（highlight() 自己逐 token 转义，XSS 安全）。
    // v0.13.2 U4-3：只渲染前 PV_CODE_MAX_LINES 行 + 明示「只显示前 N 行 / 共 M 行」+「显示剩余」按钮
    // （点后再补全；同一份 highlight，不新增解析器）。
    const lines = codeLines(text);
    const box = document.createElement('div');
    box.className = 'pv-code';
    const lang = ext === 'htm' ? 'html' : ext === 'mjs' || ext === 'cjs' ? 'js' : ext;
    const more = document.createElement('div');
    more.className = 'pv-trunc';
    let shown = Math.min(lines.length, PV_CODE_MAX_LINES);
    const draw = () => {
      box.innerHTML = '';
      for (let i = 0; i < shown; i += 1) {
        const row = document.createElement('div');
        row.className = 'pv-line';
        const ln = document.createElement('span');
        ln.className = 'pv-ln';
        ln.textContent = String(i + 1);
        const code = document.createElement('span');
        code.className = 'pv-code-txt';
        code.innerHTML = highlight(lines[i], lang);
        row.appendChild(ln); row.appendChild(code);
        box.appendChild(row);
      }
      if (shown < lines.length) {
        more.textContent = '只显示前 ' + shown + ' 行 / 共 ' + lines.length + ' 行（代码预览限行） ';
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'btn-xs';
        b.textContent = '显示剩余 ' + (lines.length - shown) + ' 行';
        b.onclick = () => { shown = lines.length; draw(); };
        more.appendChild(b);
      } else {
        more.textContent = '';
      }
    };
    draw();
    holder.appendChild(box);
    holder.appendChild(more);
    return holder;
  }
  // 其它文本：前 200 行（纯文本，逐行 textContent）
  const pv = previewLines(text);
  if (pv.truncated) {
    const n = document.createElement('div');
    n.className = 'pv-trunc';
    n.textContent = '只显示前 ' + pv.lines + ' 行 / 共 ' + pv.totalLines + ' 行';
    holder.appendChild(n);
  }
  const box = document.createElement('div');
  box.className = 'pv-code';
  for (const line of pv.text.split('\n')) {
    const row = document.createElement('div');
    row.className = 'pv-line';
    const code = document.createElement('span');
    code.className = 'pv-code-txt';
    code.textContent = line === '' ? ' ' : line;
    row.appendChild(code);
    box.appendChild(row);
  }
  holder.appendChild(box);
  return holder;
}

// 预览抽屉接线：关闭（按钮 / 遮罩 / Esc）、底部操作条
if ($('#pvClose')) $('#pvClose').onclick = closePreview;
if ($('#pvMask')) $('#pvMask').onclick = closePreview;
if ($('#pvCopyPath')) $('#pvCopyPath').onclick = () => { if (pvCurrent) copyArtifactPath(pvCurrent.item); };
if ($('#pvReveal')) $('#pvReveal').onclick = () => { if (pvCurrent) revealArtifact(pvCurrent.item); };
if ($('#pvDefaultApp')) $('#pvDefaultApp').onclick = () => { if (pvCurrent) openArtifactDefault(pvCurrent.item); };
if ($('#pvSaveAs')) $('#pvSaveAs').onclick = () => { if (pvCurrent) saveArtifactAs(pvCurrent.item); };

// @uiv2-13.1-begin
// ============================================================================
// §13.1 用户消息：hover 工具条（复制 / 编辑重发）+ 就地编辑 + 10s 撤销
// ============================================================================

/** 正在编辑的用户消息元素（同一时刻只允许一条）。 */
let editingUserMsg = null;
/** 最近一次重发的追踪：{file, backupId, startedAt, strayFile}（撤销时用来清理「空会话→新会话」的副产物）。 */
let resendTracker = null;

/**
 * 给一条用户消息挂 hover 工具条。源文本（Markdown）存在元素的 `_mdSource` 上——
 * 复制的是**源文本**而不是渲染后的 DOM。
 * @param {HTMLElement} el
 */
function attachUserBar(el) {
  const bar = document.createElement('div');
  bar.className = 'msg-bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', '消息操作');
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = '⧉ 复制';
  copy.title = '复制该消息的 Markdown 源文本';
  copy.onclick = (e) => {
    e.stopPropagation();
    copyToClipboard(String(el._mdSource || '')).then(
      () => toast('已复制消息', { ms: 3000 }),
      () => toast('复制失败：剪贴板不可用', { error: true })
    );
  };
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.textContent = '✎ 编辑重发';
  edit.title = '从这一条起重跑（10 秒内可撤销）';
  edit.onclick = (e) => { e.stopPropagation(); startEditUserMessage(el); };
  bar.appendChild(copy);
  bar.appendChild(edit);
  el.appendChild(bar);
}

/** 取消编辑：把气泡内容恢复成原来的渲染结果。 */
function cancelEditUserMessage() {
  const el = editingUserMsg;
  editingUserMsg = null;
  if (!el) return;
  const bubble = el.querySelector('.bubble');
  if (bubble && typeof el._editSnapshot === 'string') bubble.innerHTML = el._editSnapshot;
  el._editSnapshot = null;
  el.classList.remove('editing');
}

/**
 * 就地进入编辑态（§13.1）：textarea（最少 3 行、自适应高度）+ 顶部提示 + 底部取消/重新发送。
 * @param {HTMLElement} el
 */
function startEditUserMessage(el) {
  if (editingUserMsg === el) return;
  if (generating) { toast('本轮仍在生成，结束后再编辑重发', { error: true }); return; }
  if (!currentSession) { toast('当前没有会话文件，无法定位重发位置', { error: true }); return; }
  if (editingUserMsg) cancelEditUserMessage();
  const bubble = el.querySelector('.bubble');
  if (!bubble) return;
  const src = String(el._mdSource || '');
  el._editSnapshot = bubble.innerHTML;
  el.classList.add('editing');
  editingUserMsg = el;
  bubble.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'edit-wrap';
  const hint = document.createElement('div');
  hint.className = 'edit-hint';
  // 提示是固定文案（不含用户内容），可以用 innerHTML 做强调
  hint.innerHTML = '编辑后将<b>从这一条起</b>重跑；该条之后的对话与工具结果会被移除（已产生的文件改动不会回滚）';
  // 设计 §13.1：编辑的是最后一条用户消息时没有内容会被移除——降级为中性说明（不吓人）
  if (!el.nextElementSibling) {
    hint.classList.add('plain');
    hint.textContent = '这是最后一条消息：以新内容重发会替换这一条（其后没有对话会被移除）。';
  }
  const ta = document.createElement('textarea');
  ta.className = 'edit-ta';
  ta.value = src;
  ta.setAttribute('aria-label', '编辑消息内容');
  ta.rows = 3;
  const autoSize = () => {
    ta.style.height = 'auto';
    ta.style.height = Math.min(320, Math.max(66, ta.scrollHeight)) + 'px';
  };
  ta.addEventListener('input', autoSize);
  const actions = document.createElement('div');
  actions.className = 'edit-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'edit-cancel';
  cancel.textContent = '取消 (Esc)';
  cancel.onclick = () => cancelEditUserMessage();
  const sendBtn2 = document.createElement('button');
  sendBtn2.type = 'button';
  sendBtn2.className = 'edit-send';
  sendBtn2.textContent = '重新发送 (⌘/Ctrl+Enter)';
  sendBtn2.onclick = () => { resendEditedUserMessage(el, ta.value); };
  ta.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); cancelEditUserMessage(); return; }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); resendEditedUserMessage(el, ta.value); }
  });
  actions.appendChild(cancel);
  actions.appendChild(sendBtn2);
  wrap.appendChild(hint);
  wrap.appendChild(ta);
  wrap.appendChild(actions);
  bubble.appendChild(wrap);
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  autoSize();
}

/**
 * 编辑后重发（§13.1 的完整链路）：
 *   ① 从服务端取当前会话 messages，按「界面上的第 k 条用户消息」算出 truncate 的 keep
 *      （`truncateKeepFor`，纯函数已测）；
 *   ② `POST /api/session/truncate {file, keep}` —— 成功才继续（失败原样保留，toast 说明原因）；
 *   ③ 移除该条及其后的 DOM，把新文本交给**现有发送流程**（send()），不另造一条发送路径；
 *   ④ 10 秒撤销 toast：`POST /api/session/restore {file, backupId}` 后刷新会话视图。
 * `file` 来自 `currentSession`（服务端 done 事件里的会话文件名），不自己拼路径。
 * @param {HTMLElement} el
 * @param {string} newText
 */
async function resendEditedUserMessage(el, newText) {
  const text = String(newText || '').trim();
  if (!text) { toast('内容不能为空', { error: true }); return; }
  const file = currentSession;
  if (!file) { toast('当前没有会话文件，无法重发', { error: true }); return; }
  const users = Array.from(chatEl.querySelectorAll('.msg-user'));
  const ordinal = users.indexOf(el) + 1;
  if (ordinal < 1) { toast('无法定位该消息在会话里的位置，已取消', { error: true }); return; }

  // ① 取会话 messages（只读一次；用户点「重新发送」才发生，不是轮询）
  /** @type {any} */
  let messages;
  try {
    const r = await fetch('/api/session?file=' + encodeURIComponent(file), { cache: 'no-store' });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !Array.isArray(j.messages)) throw new Error(String((j && j.error) || ('HTTP ' + r.status)));
    messages = j.messages;
  } catch (e) {
    toast('读取会话失败，未做任何改动：' + String((e && e.message) || '网络错误'), { error: true });
    return;
  }
  const keep = truncateKeepFor(messages, ordinal);
  if (keep < 0) {
    toast('该消息不在当前会话文件里（可能刚被改动），已取消重发', { error: true });
    return;
  }

  // ② 服务端原子截断（先备份再整份重写；失败 = 原样）
  let backupId = null;
  let changed = false;
  try {
    const r = await fetch('/api/session/truncate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file, keep }),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.ok !== true) throw new Error(String((j && j.error) || ('HTTP ' + r.status)));
    changed = Boolean(j.changed);
    backupId = j.backupId ? String(j.backupId) : null;
  } catch (e) {
    toast('截断失败，未重发：' + String((e && e.message) || '网络错误'), { error: true });
    return;
  }

  // ③ 本地视图：该条及其后的 DOM 全部移除（截断后它们已不属于会话），再走现有发送流程
  cancelEditUserMessage();
  /** @type {Element[]} */
  const remove = [];
  for (let n = el; n; n = n.nextElementSibling) remove.push(n);
  for (const n of remove) n.remove();
  input.value = text;
  input.style.height = '44px';
  send().catch(() => {});

  // ④ 撤销窗口（10s）：恢复原对话（截断前备份）
  const tracker = { file, backupId: changed ? backupId : null, startedAt: Date.now(), strayFile: null };
  resendTracker = tracker;
  // 撤销窗口过去后清掉追踪（之后的正常轮次不得把新会话误记成「重发副产物」）
  setTimeout(() => { if (resendTracker === tracker) resendTracker = null; }, UNDO_WINDOW_MS + 2000);
  if (changed && backupId) {
    toast('已按新内容重发', {
      actionLabel: '撤销',
      ms: UNDO_WINDOW_MS,
      onAction: () => undoResend(file, backupId),
    });
  } else {
    toast('已按新内容重发（该条之后原本就没有对话被移除）', { ms: 4000 });
  }
}

/**
 * 撤销重发：用截断备份恢复原会话并刷新视图。失败必须说明原因（备份是一次性的、10 秒后过期）。
 * @param {string} file
 * @param {string} backupId
 */
async function undoResend(file, backupId) {
  if (generating) {
    toast('本轮仍在生成，无法撤销——请先停止本轮，再点「撤销」', { error: true, ms: 8000 });
    return;
  }
  const tracker = resendTracker && resendTracker.backupId === backupId ? resendTracker : null;
  try {
    const r = await fetch('/api/session/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file, backupId }),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.ok !== true) throw new Error(String((j && j.error) || ('HTTP ' + r.status)));
    // 首条消息重发会因「空会话 = 新会话」另建一个会话文件：撤销 = 丢弃那次重发的全部产物。
    // 只在**本次重发自己记录下来的** strayFile 上动手（不猜、不扫、不动用户其它会话）。
    if (tracker && tracker.strayFile && tracker.strayFile !== file) {
      try {
        await fetch('/api/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'delete', file: tracker.strayFile }),
        });
      } catch { /* 删除失败不阻断恢复：会话历史里多一条，比恢复不了好 */ }
    }
    if (tracker) resendTracker = null;
    // 无条件刷新到被恢复的那个会话（重发可能已把 currentSession 换成新会话）
    const loaded = await loadSession(file);
    refreshSessions();
    if (!loaded) {
      toast('已恢复原对话，但刷新视图失败——请手动刷新页面', { error: true, ms: 8000 });
      return;
    }
    toast('已恢复原对话', { ms: 4000 });
  } catch (e) {
    toast('撤销失败：' + String((e && e.message) || '网络错误'), { error: true, ms: 8000 });
  }
}

// @uiv2-13.1-end
// @uiv2-13.2-begin
// ============================================================================
// §13.2 对话区选中文本后的自定义右键菜单
// ============================================================================

/** 右键菜单当前状态（供键盘 ↑↓ 导航）。 */
const ctxState = { open: false, kb: -1 };

/** 关闭两个浮层菜单。 */
function closeAllMenus() {
  closeCtxMenu();
  const pop = $('#popMenu');
  if (pop) closeOverlay(pop);
}
function closeCtxMenu() {
  const menu = $('#ctxMenu');
  if (menu) { closeOverlay(menu); menu.innerHTML = ''; }
  ctxState.open = false;
  ctxState.kb = -1;
}

/** 菜单项（右键菜单用：左图标 + 右快捷键）。 */
function ctxMenuItem(opts) {
  const d = document.createElement('div');
  d.className = 'cm-item';
  d.setAttribute('role', 'menuitem');
  if (opts.disabled) {
    d.setAttribute('aria-disabled', 'true');
    if (opts.title) d.title = opts.title;
  }
  const ico = document.createElement('span');
  ico.className = 'cm-ico';
  ico.textContent = String(opts.icon || '');
  const label = document.createElement('span');
  label.textContent = String(opts.label || '');
  d.appendChild(ico);
  d.appendChild(label);
  if (opts.key) {
    const k = document.createElement('span');
    k.className = 'cm-key';
    k.textContent = String(opts.key);
    d.appendChild(k);
  }
  if (!opts.disabled) {
    d.onclick = () => { closeCtxMenu(); try { opts.onClick?.(); } catch { /* ignore */ } };
  }
  return d;
}

/** 定位右键菜单（先显示再量尺寸，防贴边溢出）。 */
function placeCtxMenu(menu, x, y) {
  // U1-1：右键菜单入栈（非模态、不锁焦点、不 inert 背景；Esc 关栈顶 → closeCtxMenu）。
  openOverlay(menu, { modal: false, trap: false, focus: false, onClose: closeCtxMenu });
  const rect = menu.getBoundingClientRect();
  const pad = 8;
  const left = Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad));
  let top = y;
  if (top + rect.height > window.innerHeight - pad) top = Math.max(pad, window.innerHeight - rect.height - pad);
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
}

/** 键盘导航高亮（↑↓ / Home / End），只跳过禁用项。 */
function paintCtxKb() {
  const menu = $('#ctxMenu');
  if (!menu) return;
  const items = Array.from(menu.querySelectorAll('.cm-item')).filter((el) => el.getAttribute('aria-disabled') !== 'true');
  items.forEach((el, i) => el.classList.toggle('kb', i === ctxState.kb));
  if (ctxState.kb >= 0 && items[ctxState.kb]) items[ctxState.kb].scrollIntoView({ block: 'nearest' });
}

/**
 * 选区 → Markdown（§13.2「复制为 Markdown」）：保留代码围栏、标题、列表、链接 URL、粗体/斜体/行内代码。
 * 只做「选中片段」的序列化；跨块选择以空行分隔。
 * @param {Range} range
 * @returns {string}
 */
function selectionToMarkdown(range) {
  /**
   * @param {Node} node
   * @returns {string}
   */
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || '';
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const el = /** @type {Element} */ (node);
    const tag = el.tagName.toLowerCase();
    const inner = () => Array.from(el.childNodes).map(walk).join('');
    if (tag === 'br') return '\n';
    if (tag === 'pre') {
      const code = el.textContent || '';
      const lang = (el.querySelector('code')?.className || '').replace(/^.*?lang-/, '').trim();
      return '```' + (lang && lang !== el.className ? lang : '') + '\n' + code.replace(/\n$/, '') + '\n```\n\n';
    }
    if (tag === 'code') return '`' + inner() + '`';
    if (tag === 'strong' || tag === 'b') return '**' + inner() + '**';
    if (tag === 'em' || tag === 'i') return '*' + inner() + '*';
    if (tag === 'a') {
      const href = el.getAttribute('href') || '';
      const txt = inner();
      return href ? '[' + txt + '](' + href + ')' : txt;
    }
    if (/^h[1-6]$/.test(tag)) return '#'.repeat(Number(tag.slice(1))) + ' ' + inner() + '\n\n';
    if (tag === 'li') return '- ' + inner().trim() + '\n';
    if (tag === 'tr') {
      return Array.from(el.children).map((c) => (c.textContent || '').trim()).join(' | ') + '\n';
    }
    if (tag === 'p' || tag === 'div' || tag === 'blockquote' || tag === 'ul' || tag === 'ol' || tag === 'table' || tag === 'section') {
      const t = inner();
      return t.endsWith('\n') ? t : t + '\n\n';
    }
    return inner();
  };
  const frag = range.cloneContents();
  return Array.from(frag.childNodes).map(walk).join('').replace(/\n{3,}/g, '\n\n').trim();
}

/** 全选：优先选中右键所在的助手回复，否则整个对话区。 */
function selectReplyOrChat(target) {
  const scope = target && target.closest ? (target.closest('.msg-ai') || chatEl) : chatEl;
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(scope);
  sel.removeAllRanges();
  sel.addRange(range);
}

/**
 * 打开右键菜单（只处理「#chat 内有非空选中文本」的情况；其余一律不拦截，交给浏览器）。
 * @param {MouseEvent} e
 * @returns {boolean} true = 已接管（调用方应 preventDefault）
 */
function handleChatContextMenu(e) {
  const target = /** @type {any} */ (e.target);
  // 输入框/可编辑区：不拦截
  if (target && target.closest && target.closest('input,textarea,[contenteditable="true"]')) return false;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
  const selected = sel.toString();
  if (!selected.trim()) return false;
  const range = sel.getRangeAt(0);
  const host = chatEl;
  if (!host.contains(range.commonAncestorContainer)) return false;
  const preEl = target && target.closest ? target.closest('#chat pre') : null;
  const codeEl = preEl ? (preEl.querySelector('code') || preEl) : null;
  const menu = $('#ctxMenu');
  if (!menu) return false;
  closeAllMenus();
  menu.innerHTML = '';
  menu.appendChild(ctxMenuItem({ icon: '⧉', label: '复制', key: '⌘C', onClick: () => {
    copyToClipboard(selected).then(() => toast('已复制选中内容', { ms: 3000 }), () => toast('复制失败：剪贴板不可用', { error: true }));
  } }));
  menu.appendChild(ctxMenuItem({ icon: 'M↓', label: '复制为 Markdown', onClick: () => {
    const md = selectionToMarkdown(range);
    copyToClipboard(md).then(() => toast('已复制为 Markdown', { ms: 3000 }), () => toast('复制失败：剪贴板不可用', { error: true }));
  } }));
  menu.appendChild(ctxMenuItem({
    icon: '{ }', label: '复制代码', disabled: !preEl,
    title: preEl ? '复制整个代码块' : '仅代码块内可用',
    onClick: () => {
      if (!preEl) return;
      const code = String((codeEl && codeEl.textContent) || '');
      copyToClipboard(code).then(() => toast('已复制代码块', { ms: 3000 }), () => toast('复制失败：剪贴板不可用', { error: true }));
    },
  }));
  menu.appendChild(ctxMenuItem({ icon: '▤', label: '全选', key: '⌘A', onClick: () => selectReplyOrChat(target) }));
  const sep = document.createElement('div');
  sep.className = 'cm-sep';
  menu.appendChild(sep);
  menu.appendChild(ctxMenuItem({ icon: '⌕', label: '搜索选中内容…', onClick: () => openPalette(selected.slice(0, 200)) }));
  placeCtxMenu(menu, e.clientX, e.clientY);
  ctxState.open = true;
  ctxState.kb = -1;
  if (!preEl) toast('「复制代码」仅代码块内可用', { ms: 2600 });
  return true;
}

// 右键：只接管「对话区内有选中文本」的情况
chatEl.addEventListener('contextmenu', (e) => {
  if (handleChatContextMenu(e)) e.preventDefault();
});
// 点击外部 / 滚动 / Esc 关闭菜单（capture：模态与内部滚动容器都能收到）
document.addEventListener('mousedown', (e) => {
  const t = /** @type {any} */ (e.target);
  if (t && t.closest && (t.closest('#ctxMenu') || t.closest('#popMenu'))) return;
  closeAllMenus();
}, true);
window.addEventListener('scroll', closeAllMenus, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    // 浮层 / 菜单 / 预览的 Esc 已由 U1-1 overlay 栈在 capture 阶段统一处理；这里只剩「取消编辑重发」。
    if (editingUserMsg) cancelEditUserMessage();
    return;
  }
  if (!ctxState.open) return;
  const menu = $('#ctxMenu');
  if (!menu) return;
  const items = Array.from(menu.querySelectorAll('.cm-item')).filter((el) => el.getAttribute('aria-disabled') !== 'true');
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    if (!items.length) return;
    if (e.key === 'Home') ctxState.kb = 0;
    else if (e.key === 'End') ctxState.kb = items.length - 1;
    else if (e.key === 'ArrowDown') ctxState.kb = (ctxState.kb + 1) % items.length;
    else ctxState.kb = (ctxState.kb - 1 + items.length) % items.length;
    paintCtxKb();
  } else if (e.key === 'Enter' && ctxState.kb >= 0) {
    e.preventDefault();
    /** @type {any} */ (items[ctxState.kb]).click();
  }
});

// @uiv2-13.2-end


// ============================================================================
// v0.14.0 §6.2 / §6.3：增强（优化）提示词 + 应用模式固定状态 chip + Web 帮助入口
//   · 状态机 / 纯视图 / 应用计划都在 viewmodel.js（enhanceReduce / enhancePanelView / enhanceApplyPlan / …）；
//     这里只做 DOM 渲染、fetch、AbortController（25s 客户端超时；请求中可再点取消）、光标与撤销。
//   · 独立 enhanceInput()，不改 send()；只改写输入文本，不自动发送、不写会话/记忆。
//   · 结果一律 textContent 写入（绝不 innerHTML）。
// ============================================================================
const ENHANCE_CLIENT_TIMEOUT_MS = 25000;
const enhanceBtnEl = $('#enhanceBtn');
const enhancePanelEl = $('#enhancePanel');
let enhanceState = enhanceInitialState();
/** @type {AbortController | null} */
let enhanceAc = null;
/** @type {any} */
let enhanceTimer = null;
let enhanceClientTimedOut = false;
let enhanceInternalEdit = false;
let appVersionCache = '';

/** 渲染增强按钮（空输入 disabled / 请求中 aria-busy 可取消）与结果面板（优化前/优化后 + 按钮）。 */
function enhanceRender(){
  const val = input ? input.value : '';
  const busy = enhanceState.phase === 'requesting';
  const bv = enhanceButtonView({ input: val, busy });
  if (enhanceBtnEl) {
    enhanceBtnEl.disabled = bv.disabled;
    enhanceBtnEl.setAttribute('aria-busy', bv.ariaBusy);
    enhanceBtnEl.setAttribute('aria-label', bv.ariaLabel);
    enhanceBtnEl.title = bv.title;
    const lbl = $('#enhanceBtnLabel');
    if (lbl) lbl.textContent = bv.label;
  }
  const panel = enhancePanelEl;
  if (!panel) return;
  const pv = enhancePanelView({ state: enhanceState, input: val });
  if (!pv.open) {
    panel.hidden = true;
    panel.setAttribute('aria-busy', 'false');
    return;
  }
  panel.setAttribute('aria-busy', pv.busy ? 'true' : 'false');
  const set = (id, text) => { const n = $(id); if (n) n.textContent = text; };
  set('#enhancePill', pv.pill);
  set('#enhanceTitle', pv.title);
  set('#enhanceCount', pv.counts);
  set('#enhanceBefore', pv.before);
  set('#enhanceAfter', pv.after || (pv.busy ? '优化中…' : ''));
  const st = $('#enhanceStatus');
  if (st) { st.textContent = pv.status; st.classList.toggle('ep-err', pv.phase === 'error'); }
  const setBtn = (id, a) => {
    const b = $(id); if (!b) return;
    if (a.visible === false) { b.hidden = true; return; }
    b.hidden = false;
    b.disabled = a.disabled === true;
    b.textContent = a.label;
  };
  setBtn('#enhanceApplyBtn', pv.actions.apply);
  setBtn('#enhanceRetryBtn', pv.actions.retry);
  setBtn('#enhanceUndoBtn', pv.actions.undo);
  setBtn('#enhanceCloseBtn', pv.actions.close);
  setBtn('#enhanceSettingsBtn', pv.actions.settings);
  panel.hidden = false;
}

/** 取消在飞请求（清 25s 计时器 + abort；序号由 reducer 的 cancel/close/start 推进，过期响应自动丢弃）。 */
function enhanceAbortInflight(){
  if (enhanceTimer) { clearTimeout(enhanceTimer); enhanceTimer = null; }
  if (enhanceAc) { const ac = enhanceAc; enhanceAc = null; try { ac.abort(); } catch {} }
}

/** 输入事件：applied 后保留撤销直到下次编辑；dirty 提示随输入实时刷新。程序内替换输入（enhanceInternalEdit）不触发。 */
function enhanceOnUserEdit(){
  if (enhanceInternalEdit) return;
  if (enhanceState.phase !== 'idle') {
    const next = enhanceReduce(enhanceState, { type: 'edit' });
    if (next !== enhanceState) enhanceState = next;
  }
  enhanceRender();
}

/**
 * 增强提示词入口（不修改 send()）：
 *   · 请求中再次点击 = 取消；
 *   · 空输入：按钮 disabled；菜单/快捷键路径兜底聚焦输入；
 *   · 选区非空 → 只优化选区（快照 selectionStart/End），否则整段；
 *   · 客户端 25s 超时（服务端 20s 超时 + 限流）；
 *   · 结果返回时若输入已变：不自动覆盖，提示「输入已变化，可点击替换覆盖」；输入未变则把焦点放进面板「替换输入」。
 */
async function enhanceInput(){
  if (!input) return;
  if (enhanceState.phase === 'requesting') {
    enhanceAbortInflight();
    enhanceState = enhanceReduce(enhanceState, { type: 'cancel' });
    enhanceRender();
    toast('已取消优化');
    return;
  }
  const snap = enhanceSnapshot({ value: input.value, selectionStart: input.selectionStart, selectionEnd: input.selectionEnd });
  if (!snap.text.trim()) {
    enhanceRender();
    try { input.focus(); } catch {}
    return;
  }
  const trimmedLen = snap.text.trim().length;
  if (trimmedLen > 4000) {
    enhanceAbortInflight();
    enhanceState = enhanceReduce(enhanceState, { type: 'start', snapshot: snap });
    enhanceState = enhanceReduce(enhanceState, { type: 'failure', error: `提示词过长（当前 ${trimmedLen} 字，最多 4000 字）——请精简后再试`, errorCode: 'too-long' });
    enhanceRender();
    return;
  }
  enhanceAbortInflight();
  enhanceState = enhanceReduce(enhanceState, { type: 'start', snapshot: snap });
  const mySeq = enhanceState.seq;
  const ac = new AbortController();
  enhanceAc = ac;
  enhanceClientTimedOut = false;
  enhanceTimer = setTimeout(() => { enhanceClientTimedOut = true; try { ac.abort(); } catch {} }, ENHANCE_CLIENT_TIMEOUT_MS);
  enhanceRender();
  try {
    const resp = await fetch('/api/enhance-prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: snap.text }),
      signal: ac.signal,
    });
    let data = null;
    try { data = await resp.json(); } catch {}
    if (!resp.ok || !data || data.ok !== true) {
      const code = String((data && data.code) || (resp.status === 429 ? 'rate-limit' : resp.status === 503 ? 'no-key' : 'http-' + resp.status));
      let msg = String((data && data.error) || ('优化失败（HTTP ' + resp.status + '）'));
      if (resp.status === 429) {
        const wait = Number(data && data.retryAfterMs);
        if (Number.isFinite(wait) && wait > 0 && !/秒后/.test(msg)) msg += `（约 ${Math.ceil(wait / 1000)} 秒后可重试）`;
      }
      throw Object.assign(new Error(msg), { enhanceCode: code });
    }
    if (enhanceState.seq !== mySeq || enhanceState.phase !== 'requesting') return; // 过期响应不得覆盖新结果
    const model = String(data.model || '');
    const entry = (modelsCache || []).find((m) => m && (m.id || m.name) === model);
    enhanceState = enhanceReduce(enhanceState, {
      type: 'success',
      text: String(data.text || ''),
      model,
      local: !!(entry && entry.isLocalEndpoint === true),
    });
    enhanceRender();
    if (enhanceState.phase === 'done') {
      // 输入未变且焦点仍在输入区/增强按钮/页面主体 → 焦点进面板「替换输入」（不自动应用）；
      // 输入已变时面板 status 已提示「输入已变化，可点击替换输入覆盖」，且不抢焦点。
      const active = document.activeElement;
      const inComposer = active === input || active === enhanceBtnEl || active === document.body;
      if (inComposer && input.value === snap.value) {
        const applyBtn = $('#enhanceApplyBtn');
        if (applyBtn && !applyBtn.disabled) { try { applyBtn.focus({ preventScroll: true }); } catch {} }
      }
    }
  } catch (e) {
    if (enhanceState.seq !== mySeq) return; // 已取消 / 被新请求替代
    if (enhanceState.phase !== 'requesting') return;
    let msg; let code;
    if (enhanceClientTimedOut) { msg = '优化超时（25 秒），请重试或换一个模型'; code = 'timeout'; }
    else if (e && /** @type {any} */ (e).name === 'AbortError') { return; } // 用户取消：cancel 分支已处理
    else if (e && /** @type {any} */ (e).enhanceCode) { msg = String(/** @type {any} */ (e).message || '优化失败'); code = String(/** @type {any} */ (e).enhanceCode); }
    else { msg = '网络异常，无法连接服务：' + String((e && /** @type {any} */ (e).message) || e || '未知错误'); code = 'network'; }
    enhanceState = enhanceReduce(enhanceState, { type: 'failure', error: msg, errorCode: code });
    enhanceRender();
  } finally {
    if (enhanceTimer) { clearTimeout(enhanceTimer); enhanceTimer = null; }
    if (enhanceAc === ac) enhanceAc = null;
    if (enhanceState.seq === mySeq && enhanceState.phase === 'requesting') {
      // 理论不可达（成功/失败都会结算）；兜底回 idle，避免按钮卡在「优化中…」。
      enhanceState = enhanceReduce(enhanceState, { type: 'cancel' });
      enhanceRender();
    }
  }
}

/** 应用计划：输入未变 → 替换整段或原选区；输入已变 → 用户显式点击才整段覆盖；派发 input 刷新高度与空态。 */
function enhanceApply(){
  if (enhanceState.phase !== 'done' || !enhanceState.after) return;
  const snap = enhanceState.snapshot;
  const plan = enhanceApplyPlan({ snapshot: snap, currentInput: input.value, enhanced: enhanceState.after });
  if (!plan.ok) return;
  const undo = enhanceState.undo || { value: input.value, start: (snap && snap.start) || 0, end: (snap && snap.end) || 0 };
  enhanceInternalEdit = true;
  try {
    input.value = plan.value;
    try { input.setSelectionRange(plan.cursor, plan.cursor); } catch {}
    input.dispatchEvent(new Event('input', { bubbles: true })); // 触发既有高度自适应 + 空态刷新
  } finally { enhanceInternalEdit = false; }
  enhanceState = enhanceReduce(enhanceState, { type: 'apply', undo });
  enhanceRender();
  try { input.focus(); } catch {}
}

/** 撤销：恢复应用前的输入与选区；applied 后撤销保留到下次用户编辑（enhanceOnUserEdit 清 undo）。 */
function enhanceUndo(){
  const u = enhanceState.undo;
  if (!u) return;
  enhanceInternalEdit = true;
  try {
    input.value = u.value;
    try { input.setSelectionRange(u.start, u.end); } catch {}
    input.dispatchEvent(new Event('input', { bubbles: true }));
  } finally { enhanceInternalEdit = false; }
  enhanceState = enhanceReduce(enhanceState, { type: 'undo' });
  enhanceRender();
  try { input.focus(); } catch {}
}

/** 重新优化：以当前输入（可能是已替换后的文本）重新请求；不再检查 phase=requesting（按钮此时禁用）。 */
function enhanceRetry(){
  if (enhanceState.phase === 'requesting') return;
  void enhanceInput();
}

/** 关闭面板（按钮 / Esc 共用）：取消在飞请求、清状态、焦点回输入框。 */
function enhanceClose(){
  enhanceAbortInflight();
  enhanceState = enhanceReduce(enhanceState, { type: 'close' });
  enhanceRender();
  try { input.focus(); } catch {}
}

/** Esc 分层：增强面板打开时 Esc = 取消在飞请求并关闭面板、焦点回输入框；返回 true 表示已处理。 */
function enhanceEscape(){
  if (enhanceState.phase === 'idle') return false;
  enhanceClose();
  return true;
}

// —— 应用模式固定状态 chip（#enhanceBar 右侧）+ 说明 popover（点击展开：联网搜索/深度思考/阅读链接 + 去设置） ——
function renderAppModeChip(){
  const chip = $('#appModeChip'); if (!chip) return;
  const g = appModeGateCache || {};
  const b = $('#appSearchBtn');
  const v = appModeChipView({
    enabled: g.enabled === true,
    on: !!(b && b.classList.contains('on')),
    model: g.appModel || 'deepseek-flash',
    configured: g.configured || '',
    fellBack: g.fellBack === true,
    recipient: g.recipient || 'DeepSeek 应用接口',
    keyReady: modelKeyReady,
  });
  chip.textContent = v.label;
  chip.dataset.state = v.state;
  chip.dataset.tone = v.tone;
  chip.setAttribute('aria-label', v.ariaLabel);
  chip.title = v.title;
  const t = $('#appModePopTitle'); if (t) t.textContent = v.label;
  const d = $('#appModePopDesc'); if (d) d.textContent = v.detail;
  const n = $('#appModePopNote');
  if (n) n.textContent = g.enabled === true ? '' : '开启后输入区会显示「🔍 应用模式」按钮（本轮仍可单独开关）。';
}
function closeAppModePop(){
  const pop = $('#appModePop'); if (!pop) return;
  if (!pop.hidden) closeOverlay(pop);
  const chip = $('#appModeChip'); if (chip) chip.setAttribute('aria-expanded', 'false');
}
function toggleAppModePop(){
  const pop = $('#appModePop'); const chip = $('#appModeChip'); if (!pop || !chip) return;
  if (pop.hidden) {
    renderAppModeChip();
    openOverlay(pop, { modal: false, trap: false, labelledBy: 'appModePopTitle', onClose: closeAppModePop, initialFocus: () => pop.querySelector('button') });
    chip.setAttribute('aria-expanded', 'true');
  } else closeAppModePop();
}

// —— Web 帮助入口（#helpBtn → #helpMenu 5 项：官网 / 检查更新 / 文档（Gitee）/ 问题反馈 / 关于） ——
async function loadHelpVersion(){
  if (appVersionCache) return appVersionCache;
  try {
    const r = await fetch('/api/version', { cache: 'no-store' });
    const j = await r.json();
    if (j && j.ok === true && j.version) appVersionCache = String(j.version);
  } catch {}
  const hv = $('#helpVersion'); if (hv) hv.textContent = appVersionCache ? 'v' + appVersionCache : 'v—';
  return appVersionCache;
}
function closeHelpMenu(){
  const menu = $('#helpMenu'); if (!menu) return;
  if (!menu.hidden) closeOverlay(menu);
  const btn = $('#helpBtn'); if (btn) btn.setAttribute('aria-expanded', 'false');
}
function toggleHelpMenu(){
  const menu = $('#helpMenu'); const btn = $('#helpBtn'); if (!menu || !btn) return;
  if (menu.hidden) {
    openOverlay(menu, { modal: false, trap: false, onClose: closeHelpMenu, initialFocus: () => menu.querySelector('.hdr-more-item') });
    btn.setAttribute('aria-expanded', 'true');
    void loadHelpVersion();
  } else closeHelpMenu();
}
async function helpShowUpdateInfo(){
  // v0.14.1：桌面壳内走主进程真实检查更新（与原生「帮助 › 检查更新」同一流程，结果由原生对话框呈现）；
  // 浏览器/Web 端没有 /api/update，仍是升级路径提示（不造点了没反应的按钮）。
  const d = window.__MDH_DESKTOP__;
  if (d && d.isDesktop === true && typeof d.checkForUpdates === 'function') {
    try { await d.checkForUpdates(); } catch (e) { uiAlert('检查更新失败：' + String((e && /** @type {any} */ (e).message) || e || '未知原因')); }
    return;
  }
  const v = await loadHelpVersion();
  uiAlert('检查更新：' + (v ? '当前版本 v' + v + '。' : '') + 'Web / CLI 端请执行 npm i -g mingdao-harness@latest 后重启服务，或使用安装脚本 / 到官网 https://harness.mingdao.ai 下载最新版；桌面版由外壳在「帮助 › 检查更新」中处理（Web 端不联网检查版本）。');
}
async function helpShowAbout(){
  const v = await loadHelpVersion();
  uiAlert('关于 MingDao Harness：' + (v ? 'v' + v : '版本信息暂不可用') + ' · 开源智能体框架（Agent Harness），零依赖、开箱即用。官网：https://harness.mingdao.ai');
}

(function initEnhanceChrome(){
  // v0.14.1（用户反馈「界面找不到帮助」）：桌面壳**也显示**顶栏 ? 帮助入口——5 项与原生「帮助」菜单
  // 完全一致（官网 / 检查更新 / 文档（Gitee）/ 问题反馈 / 关于），两处并存；桌面壳内「检查更新」走
  // 主进程真实检查（见 helpShowUpdateInfo），外链经 setWindowOpenHandler → 系统浏览器打开。
  const hb = $('#helpBtn');
  if (hb) {
    hb.hidden = false;
    hb.onclick = () => toggleHelpMenu();
  }
  const helpMenu = $('#helpMenu');
  if (helpMenu) {
    helpMenu.querySelectorAll('[data-help-act]').forEach((el) => {
      el.addEventListener('click', () => {
        const act = String(el.getAttribute('data-help-act') || '');
        closeHelpMenu();
        if (act === 'update') void helpShowUpdateInfo();
        else if (act === 'about') void helpShowAbout();
        // 官网 / 文档 / 反馈为真实外链 <a target="_blank" rel="noopener noreferrer">：交给浏览器打开
      });
    });
  }
  const chip = $('#appModeChip'); if (chip) chip.onclick = () => toggleAppModePop();
  const popClose = $('#appModePopClose'); if (popClose) popClose.onclick = closeAppModePop;
  const goSettings = $('#appModeGoSettings');
  if (goSettings) goSettings.onclick = () => { closeAppModePop(); openSettingsPanel('runtime'); };
  document.addEventListener('click', (e) => {
    const t = /** @type {any} */ (e.target);
    if (!(t && t.closest)) return;
    if (!t.closest('#appModePop') && !t.closest('#appModeChip')) closeAppModePop();
    if (!t.closest('#helpMenu') && !t.closest('#helpBtn') && !t.closest('[data-more-act="help"]')) closeHelpMenu();
  });
  if (enhanceBtnEl) enhanceBtnEl.onclick = () => { void enhanceInput(); };
  const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  on('#enhanceApplyBtn', enhanceApply);
  on('#enhanceRetryBtn', enhanceRetry);
  on('#enhanceUndoBtn', enhanceUndo);
  on('#enhanceCloseBtn', enhanceClose);
  on('#enhanceSettingsBtn', () => openSettingsPanel('models'));
  if (input) input.addEventListener('input', enhanceOnUserEdit);
  renderAppModeChip();
  enhanceRender();
  void loadHelpVersion();
})();


// ============================================================================
// v0.13.0 U2 / U3 接线（窄屏菜单 / 常驻运行入口 / composer 更多 / 历史卡片定位 / 附件限制提示）
// 全部复用既有出口（toggleRunPanel / #paletteBtn / #cfgBtn / #themeBtn / #updateBtn / openSessionSheet）。
// ============================================================================
function closeHeaderMore(){
  const menu=$('#hdrMoreMenu'); if(!menu) return;
  if(!menu.hidden) closeOverlay(menu);
  const btn=$('#hdrMoreBtn'); if(btn) btn.setAttribute('aria-expanded','false');
}
function toggleHeaderMore(){
  const menu=$('#hdrMoreMenu'); const btn=$('#hdrMoreBtn'); if(!menu||!btn) return;
  if(menu.hidden){
    openOverlay(menu,{modal:false,trap:false,onClose:closeHeaderMore,initialFocus:()=>menu.querySelector('.hdr-more-item')});
    btn.setAttribute('aria-expanded','true');
  } else closeHeaderMore();
}
function closeComposerMore(){
  const menu=$('#composerMoreMenu'); if(!menu) return;
  if(!menu.hidden) closeOverlay(menu);
  const btn=$('#composerMoreBtn'); if(btn) btn.setAttribute('aria-expanded','false');
}
function toggleComposerMore(){
  const menu=$('#composerMoreMenu'); const btn=$('#composerMoreBtn'); if(!menu||!btn) return;
  if(menu.hidden){
    const jc=$('#journalChk');
    const js=$('#cmoreJournalState'); if(js) js.textContent=(jc&&jc.checked)?'开':'关';
    openOverlay(menu,{modal:false,trap:false,onClose:closeComposerMore,initialFocus:()=>menu.querySelector('.hdr-more-item')});
    btn.setAttribute('aria-expanded','true');
  } else closeComposerMore();
}
(function initNarrowChrome(){
  const more=$('#hdrMoreBtn'); if(more) more.onclick=()=>toggleHeaderMore();
  document.querySelectorAll('#hdrMoreMenu [data-more-act]').forEach((btn)=>{
    btn.onclick=()=>{
      const act=String(btn.getAttribute('data-more-act')||'');
      closeHeaderMore();
      if(act==='run') toggleRunPanel();
      else if(act==='palette'){ const p=$('#paletteBtn'); if(p) p.click(); }
      else if(act==='settings'){ const c=$('#cfgBtn'); if(c) c.click(); }
      else if(act==='theme'){ const t=$('#themeBtn'); if(t) t.click(); }
      else if(act==='update'){ const u=$('#updateBtn'); if(u) u.click(); }
      else if(act==='help'){ toggleHelpMenu(); }
    };
  });
  const cmore=$('#composerMoreBtn'); if(cmore) cmore.onclick=()=>toggleComposerMore();
  document.querySelectorAll('#composerMoreMenu [data-cmore-act]').forEach((btn)=>{
    btn.onclick=()=>{
      const act=String(btn.getAttribute('data-cmore-act')||'');
      if(act==='journal'){
        const jc=$('#journalChk'); if(jc){ jc.checked=!jc.checked; }
        const js=$('#cmoreJournalState'); if(js) js.textContent=(jc&&jc.checked)?'开':'关';
        return; // 保持菜单打开，让用户看到「开/关」已切换
      }
      closeComposerMore();
      if(act==='sess') openSessionSheet();
      else if(act==='settings'){ const c=$('#cfgBtn'); if(c) c.click(); }
      else if(act==='enhance'){ void enhanceInput(); }
    };
  });
  // 点击菜单外部关闭（菜单内部点击由各 item 自己处理；Esc 由 U1 overlay 栈统一处理）。
  document.addEventListener('click',(e)=>{
    const t=/** @type {any} */ (e.target);
    if(!(t&&t.closest)) return;
    if(!t.closest('#hdrMoreMenu')&&!t.closest('#hdrMoreBtn')) closeHeaderMore();
    if(!t.closest('#composerMoreMenu')&&!t.closest('#composerMoreBtn')) closeComposerMore();
  });
  // 顶栏常驻「运行」入口：宽屏开合右栏；<1100 走同一条 toggleRunPanel → 覆盖式 drawer。
  const runEntry=$('#runEntryBtn');
  if(runEntry) runEntry.onclick=()=>{ toggleRunPanel(); };
  const jc=$('#journalChk');
  if(jc) jc.addEventListener('change',()=>{ const js=$('#cmoreJournalState'); if(js) js.textContent=jc.checked?'开':'关'; });
  updateRunEntry();
})();

// v0.13.2 M-08 / v0.14.0（审计 M-11）：应用模式开启时选了附件 → 文本附件随本轮发送；
// 图片经 Files API 上传（默认保留 1 小时，对话结束后自动删除），不再拦截（不静默丢）。
$('#fileInput').addEventListener('change',()=>{
  if(!$('#appSearchBtn')?.classList.contains('on')) return;
  if(!attachments.length) return;
  const gate=appModeAttachmentGate(attachments);
  if(!gate.ok){ renderBanner({text:'⚠ '+gate.error, warn:true}); return; }
  const hasDocs=attachmentDocuments().length>0;
  renderBanner({text:hasDocs
    ? 'ℹ 应用模式：文档经 Files API 上传（rich_layout_recognition，默认保留 1 小时，对话结束后自动删除）；图片同样经 Files 上传；文本附件随本轮消息发送。'
    : (gate.images>0
      ? 'ℹ 应用模式：图片经 Files API 上传（默认保留 1 小时，对话结束后自动删除）；文本附件随本轮消息发送。'
      : 'ℹ 应用模式下文本附件会随本轮消息发送（与落盘一致）。'), warn:false});
});

// v0.13.0 U3-1：历史协议块的「引用 ↔ 来源」定位——点编号/定位：展开所在 details、滚到目标、短暂高亮。
chatEl.addEventListener('click',(e)=>{
  const a=/** @type {any} */ (e.target&&e.target.closest?e.target.closest('.app-cite-jump, .app-cite-back'):null);
  if(!a) return;
  const href=String(a.getAttribute('href')||'');
  const id=String(a.getAttribute('data-jump')||a.getAttribute('data-cite')||href.replace(/^#/,'')||'');
  if(!id) return;
  const tgt=document.getElementById(id);
  if(!tgt) return;
  e.preventDefault();
  let d=tgt;
  while(d&&d.tagName!=='DETAILS') d=d.parentElement;
  if(d) d.open=true;
  const reduce=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  try{ tgt.scrollIntoView({block:'center',behavior:reduce?'auto':'smooth'}); }catch{ try{ tgt.scrollIntoView(); }catch{} }
  try{ tgt.setAttribute('tabindex','-1'); tgt.focus({preventScroll:true}); }catch{}
  tgt.classList.add('app-flash');
  setTimeout(()=>{ try{ tgt.classList.remove('app-flash'); }catch{} }, 1600);
});

if('serviceWorker' in navigator){ navigator.serviceWorker.register('/sw.js').catch(()=>{}); }
// §3.88：左栏先接线（读折叠偏好 + 渲染一次）；init() 里的 refreshSessions 会再次用最新数据刷新。
initSideNav();
init();
