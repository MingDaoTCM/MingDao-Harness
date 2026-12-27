// v0.13.2（用户反馈）：设置面板直接开关应用模式总闸 `appApi.enabled`（不用手改 config.json、不用重启）。
//
// 覆盖：
//   ① POST /api/config {appApiEnabled:true/false} → cfg.appApi.enabled 立即切换、persist 候选含新值、
//      resolveAppGate（/api/state.appMode 的同一表达式）立即反映；其它 appApi 字段保留；
//   ② 非法值（"yes"/1/null）→ 400 且不写盘、不改内存；写盘失败 → 500 且内存 cfg 不变（draft→persist→commit）；
//   ③ /api/state 的 appMode 由 resolveAppGate(cfg,null,cfg.model) 派生（与 server.js 补丁同一表达式）→ 开关后立即反映；
//   ④ 设置面板 HTML：运行与权限组的「应用模式」开关（#appApiEnabledChk）存在、文案/搜索关键字正确；
//   ⑤ app.js：readSettingsForm 带 appApiEnabled；init/reloadModels 让勾选与 /api/state.appMode 同源；
//      保存成功 → reloadModels 刷新（🔍 按钮即时可用）；失败 → 行内错误 + 勾选回退到生效态；
//   ⑥ 旧文案（「在 config.json 里设为 true 并重启服务后才能启用」）已改为「可在 设置 → 应用模式 中开启」。
//
// 运行：node test/ui-appmode-setting.js（零网络；临时 MINGDAO_HOME）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-appmode-setting-'));
const savedHome = process.env.MINGDAO_HOME;
process.env.MINGDAO_HOME = home;

const Routes = await import(pathToFileURL(path.join(srcDir, 'web', 'routes', 'domains', 'config.js')).href);
const AppMode = await import(pathToFileURL(path.join(srcDir, 'web', 'app-mode.js')).href);
const VM = await import(pathToFileURL(path.join(srcDir, 'web', 'viewmodel.js')).href);
const appSrc = fs.readFileSync(path.join(srcDir, 'web', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(srcDir, 'web', 'index.html'), 'utf8');
const viewmodelSrc = fs.readFileSync(path.join(srcDir, 'web', 'viewmodel.js'), 'utf8');
const appModeSrc = fs.readFileSync(path.join(srcDir, 'web', 'app-mode.js'), 'utf8');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ui-appmode-setting[${name}]`);
};
/** @param {string} src @param {string} from @param {string} to @param {string} label */
function between(src, from, to, label) {
  const a = src.indexOf(from);
  assert.ok(a >= 0, `（前置）应能定位源码起点：${label || from}`);
  const b = src.indexOf(to, a + from.length);
  assert.ok(b > a, `（前置）应能定位源码终点：${label || to}`);
  return src.slice(a, b);
}

/** 与 test/config-save-failure.js 同款 harness：真实 config 路由 + 注入 persist。 */
function harness(overrides = {}) {
  const cfg = { provider: 'deepseek', model: 'deepseek-flash', permission: 'ask', sandbox: 'off', contextBudget: 128000, ...(overrides.cfg || {}) };
  const { cfg: _ignored, ...rest } = overrides;
  const deps = {
    cfg,
    home,
    state: { modelName: cfg.model, workingDir: home },
    providerCache: { clear: () => {} },
    invalidateProviderCache: () => {},
    getProviderFor: async () => ({ chat: async () => ({ text: '' }) }),
    mcpFacade: { status: () => [] },
    authEnabled: false,
    ...rest,
  };
  const out = { status: 0, body: null };
  const shared = {
    MAX_API_BODY: 1024 * 1024,
    json: (_res, status, obj) => { out.status = status; out.body = obj; return true; },
    readBody: async (req) => req.body,
    validateRemoteUrl: async () => ({ error: null }),
  };
  const call = async (p, body, method = 'POST') => {
    const ctx = { req: { body }, res: {}, method, p, url: new URL(`http://127.0.0.1${p}`) };
    const hit = await Routes.handle(ctx, deps, shared);
    assert.equal(hit, true, `${method} ${p} 必须命中配置域`);
    return out;
  };
  return { call, out, deps, cfg, get saved() { return deps._saved; } };
}

try {
  // =========================================================================
  // ① 开启：POST appApiEnabled:true → cfg / 落盘 / 响应 / 门闸立即反映
  // =========================================================================
  {
    let saved = null;
    const h = harness({ saveConfigAsync: async (candidate) => { saved = candidate; return { ok: true }; } });
    assert.equal(AppMode.resolveAppGate(h.cfg, null, h.cfg.model).enabled, false, '（前置）默认 appApi.enabled 未开 → 门闸关');
    const r = await h.call('/api/config', { appApiEnabled: true });
    assert.equal(r.status, 200, `开启 appApiEnabled 必须 200，实际 ${r.status}`);
    assert.equal(r.body.ok, true, '响应 ok:true');
    assert.equal(r.body.appApiEnabled, true, '响应体 appApiEnabled 立即为 true');
    assert.equal(r.body.appMode, true, '响应体 appMode 也立即为 true（旧前端可读）');
    assert.equal(Boolean(h.cfg.appApi && h.cfg.appApi.enabled === true), true, '内存 cfg.appApi.enabled 立即为 true（无需重启）');
    assert.ok(saved && saved.appApi && saved.appApi.enabled === true, '落盘候选的 appApi.enabled 必须为 true');
    assert.equal(AppMode.appModeEnabled(h.cfg), true, 'appModeEnabled(cfg) 立即为 true');
    assert.equal(AppMode.resolveAppGate(h.cfg, null, h.cfg.model).enabled, true,
      'resolveAppGate(cfg,null,cfg.model).enabled 立即为 true（/api/state.appMode 的同一表达式）');
    ok('① 开启：POST appApiEnabled:true → 内存/落盘/响应/门闸立即生效');
  }

  // =========================================================================
  // ② 关闭 + 保留其它 appApi 字段：true → false 立即关；model/title/readUrl/baseUrl 不丢
  // =========================================================================
  {
    let saved = null;
    const h = harness({
      cfg: { appApi: { enabled: true, model: 'deepseek-flash', title: false, readUrl: false, safetyLevel: 'high', baseUrl: 'https://api.deepseek.com' } },
      saveConfigAsync: async (candidate) => { saved = candidate; return { ok: true }; },
    });
    assert.equal(AppMode.resolveAppGate(h.cfg, null, h.cfg.model).enabled, true, '（前置）初始 enabled=true');
    const r = await h.call('/api/config', { appApiEnabled: false });
    assert.equal(r.status, 200, '关闭 appApiEnabled 必须 200');
    assert.equal(r.body.appApiEnabled, false, '响应 appApiEnabled=false');
    assert.equal(r.body.appMode, false, '响应 appMode=false');
    assert.equal(h.cfg.appApi.enabled, false, '内存 cfg.appApi.enabled 立即为 false');
    assert.equal(AppMode.resolveAppGate(h.cfg, null, h.cfg.model).enabled, false, '门闸立即关（无需重启）');
    assert.equal(saved.appApi.enabled, false, '落盘 appApi.enabled=false');
    assert.equal(saved.appApi.model, 'deepseek-flash', '关闭不得丢掉 appApi.model');
    assert.equal(saved.appApi.title, false, '关闭不得丢掉 appApi.title');
    assert.equal(saved.appApi.readUrl, false, '关闭不得丢掉 appApi.readUrl');
    assert.equal(saved.appApi.safetyLevel, 'high', '关闭不得丢掉 appApi.safetyLevel');
    assert.equal(saved.appApi.baseUrl, 'https://api.deepseek.com', '关闭不得丢掉 appApi.baseUrl');
    ok('② 关闭：true→false 立即生效；其它 appApi 字段（model/title/readUrl/safety/baseUrl）保留');
  }

  // =========================================================================
  // ③ 非法值：400、不写盘、不改内存（不接受 "yes"/1/null 等非 boolean）
  // =========================================================================
  {
    let persistCalls = 0;
    const h = harness({ cfg: { appApi: { enabled: false } }, saveConfigAsync: async () => { persistCalls += 1; return { ok: true }; } });
    const before = JSON.stringify(h.cfg);
    for (const bad of ['yes', 1, null, 'true', {}, []]) {
      const r = await h.call('/api/config', { appApiEnabled: bad });
      assert.equal(r.status, 400, `appApiEnabled=${JSON.stringify(bad)} 必须 400，实际 ${r.status}`);
      assert.ok(String(r.body.error || '').includes('appApiEnabled'), '400 错误必须点名 appApiEnabled 且说明需 true/false');
      assert.ok(String(r.body.error || '').includes('true'), '400 错误必须写明接受 true/false');
    }
    assert.equal(persistCalls, 0, '非法 appApiEnabled 不得触发 persist');
    assert.equal(JSON.stringify(h.cfg), before, '非法值不得改内存 cfg');
    ok('③ 非法 appApiEnabled（字符串/数字/null/对象）→ 400，不写盘、不改内存');
  }

  // =========================================================================
  // ④ 写盘失败：500、内存 cfg.appApi 不得被提交（draft→persist→commit）；返回体 appMode 仍反映旧值
  // =========================================================================
  {
    const beforeAppApi = { enabled: true, model: 'deepseek-flash', title: false };
    const h = harness({
      cfg: { appApi: { ...beforeAppApi } },
      saveConfigAsync: async () => ({ ok: false, error: 'EROFS: read-only file system' }),
    });
    const before = JSON.stringify(h.cfg);
    const r = await h.call('/api/config', { appApiEnabled: false, contextBudget: 99999 });
    assert.equal(r.status, 500, `写盘失败必须 500，实际 ${r.status}`);
    assert.equal(r.body.ok, false, '写盘失败 ok:false');
    assert.ok(String(r.body.error || '').includes('配置保存失败'), '写盘失败原因可读');
    assert.equal(h.cfg.appApi.enabled, true, '写盘失败时 appApi.enabled 不得被提交到内存（仍 true）');
    assert.equal(h.cfg.contextBudget, 128000, '写盘失败时其它字段同样不得提交');
    assert.equal(JSON.stringify(h.cfg), before, '写盘失败时内存 cfg 必须与请求前逐字节一致（含 appApi 对象）');
    assert.equal(JSON.stringify(h.cfg.appApi), JSON.stringify(beforeAppApi), 'appApi 其它字段不得被 draft 污染');
    ok('④ 写盘失败：500 + 内存 cfg.appApi 不变（draft→persist→commit，无先改内存）');
  }

  // =========================================================================
  // ⑤ 同 harness 连续 true → false（不重启）：门闸随每次 POST 立即反映
  // =========================================================================
  {
    const saved = [];
    const h = harness({ saveConfigAsync: async (candidate) => { saved.push(JSON.parse(JSON.stringify(candidate.appApi))); return { ok: true }; } });
    const a = await h.call('/api/config', { appApiEnabled: true });
    assert.equal(a.body.appApiEnabled, true, '第一次开 → true');
    assert.equal(AppMode.resolveAppGate(h.cfg, null, h.cfg.model).enabled, true, '同一进程立即反映开');
    const b = await h.call('/api/config', { appApiEnabled: false });
    assert.equal(b.body.appApiEnabled, false, '第二次关 → false');
    assert.equal(AppMode.resolveAppGate(h.cfg, null, h.cfg.model).enabled, false, '同一进程立即反映关（不用重启）');
    assert.deepEqual(saved.map((x) => x.enabled), [true, false], '两次落盘分别记下 true / false');
    ok('⑤ 同一进程 true→false 连续切换：门闸逐次立即反映（无需重启）');
  }

  // =========================================================================
  // ⑥ 不带 appApiEnabled：行为不变（响应回显当前值，cfg 不动）
  // =========================================================================
  {
    const h = harness({ cfg: { appApi: { enabled: true, model: 'deepseek-flash' } }, saveConfigAsync: async () => ({ ok: true }) });
    const r = await h.call('/api/config', { notify: false });
    assert.equal(r.status, 200, '不带 appApiEnabled 的保存仍 200');
    assert.equal(r.body.appApiEnabled, true, '响应回显当前 appApiEnabled=true');
    assert.equal(h.cfg.appApi.enabled, true, '不带 appApiEnabled 不得改 appApi.enabled');
    assert.equal(h.cfg.appApi.model, 'deepseek-flash', '不带 appApiEnabled 不得丢 appApi.model');
    assert.equal(h.cfg.notify, false, '同一请求的其它字段照常生效');
    ok('⑥ 不带 appApiEnabled：开关不动、其它字段照常保存（向后兼容）');
  }

  // =========================================================================
  // ⑦ 设置面板 HTML：开关存在 / 位置在「运行与权限」组 / 文案 / 搜索关键字
  // =========================================================================
  {
    assert.ok(/<input type="checkbox" id="appApiEnabledChk">/.test(html), '设置面板必须有 checkbox #appApiEnabledChk');
    assert.ok(/id="appApiRow"[^>]*data-kw="[^"]*应用模式[^"]*appApi[^"]*"/.test(html), '设置行必须带 data-kw（搜索「应用模式 / appApi」可命中）');
    assert.ok(/应用模式（DeepSeek 端联网搜索 \/ 深度思考 \/ 阅读链接）/.test(html), '开关文案必须写清是应用模式（联网搜索/深度思考/阅读链接）');
    assert.ok(/保存后立即生效，无需重启/.test(html), '设置说明必须写「保存后立即生效，无需重启」');
    const cfgStart = html.indexOf('id="cfgModal"');
    const chkAt = html.indexOf('id="appApiEnabledChk"');
    assert.ok(cfgStart > 0 && chkAt > cfgStart, '#appApiEnabledChk 必须在 #cfgModal 设置弹窗内');
    const runtimeStart = html.indexOf('<section class="cfg-panel" data-panel="runtime">');
    const appearanceStart = html.indexOf('<section class="cfg-panel" data-panel="appearance">');
    assert.ok(runtimeStart > 0 && appearanceStart > runtimeStart, '（前置）runtime 面板在 appearance 之前');
    assert.ok(chkAt > runtimeStart && chkAt < appearanceStart, '开关在「运行与权限」组的 runtime 面板内（设置 → 应用模式）');
    const runtimeSlice = html.slice(runtimeStart, appearanceStart);
    assert.ok(runtimeSlice.includes('id="appApiEnabledChk"'), 'runtime 面板切片含开关');
    ok('⑦ HTML：开关在设置 › 运行与权限 › 应用模式；文案/搜索关键字/立即生效说明齐全');
  }

  // =========================================================================
  // ⑧ app.js 接线：readSettingsForm 带 appApiEnabled；init/reloadModels 回显；保存失败回退
  // =========================================================================
  {
    assert.ok(/const payload=\{sandbox:\$\('#sbxSel'\)\?\.value,[^}]*appApiEnabled:Boolean\(\$\('#appApiEnabledChk'\)\?\.checked\)\}/.test(appSrc),
      'readSettingsForm 必须带 appApiEnabled:Boolean(#appApiEnabledChk.checked)');
    assert.equal((appSrc.match(/\$\('#appApiEnabledChk'\)/g) || []).length >= 3, true, 'app.js 至少 3 处引用 #appApiEnabledChk（init / reloadModels / 失败回退）');
    const initAt = appSrc.indexOf("$('#notifyChk').checked=j.notify!==false;");
    assert.ok(initAt > 0 && /const appApiChk=\$\('#appApiEnabledChk'\); if\(appApiChk\) appApiChk\.checked=j\.appMode===true;/.test(appSrc.slice(initAt, initAt + 400)),
      'init 必须用 /api/state.appMode 回显设置面板勾选');
    const reloadAt = appSrc.indexOf('async function reloadModels(){');
    assert.ok(reloadAt > 0 && /const appApiChk=\$\('#appApiEnabledChk'\); if\(appApiChk\) appApiChk\.checked=j\.appMode===true;/.test(appSrc.slice(reloadAt, reloadAt + 9000)),
      'reloadModels 必须用最新 /api/state.appMode 同步勾选（保存成功 → 无需刷新页面）');
    assert.ok(/applyAppModeUI\(j\.appMode, j\.appModeGate\)/.test(appSrc), 'reloadModels 仍调用 applyAppModeUI（🔍 按钮可用态随 appMode 刷新）');
    assert.ok(/if\(payload\.appApiEnabled!==undefined && typeof appModeGateCache!=='undefined'\)\{[\s\S]{0,180}chk\.checked=appModeGateCache\?appModeGateCache\.enabled===true:false;/.test(appSrc),
      '保存失败必须把勾选回退到当前生效态（状态不变）');
    ok('⑧ app.js 接线：readSettingsForm 提交 appApiEnabled；init/reloadModels 回显；失败回退勾选');
  }

  // =========================================================================
  // ⑨ 文案：旧「config.json 里设为 true 并重启」→ 「可在 设置 → 应用模式 中开启」
  // =========================================================================
  {
    for (const [name, src] of [['app.js', appSrc], ['viewmodel.js', viewmodelSrc], ['app-mode.js', appModeSrc]]) {
      assert.ok(src.includes('设置 → 应用模式'), `${name} 必须给出「可在 设置 → 应用模式 中开启」的指引`);
      assert.equal(src.includes('config.json 里设为 true 并重启服务后才能启用'), false, `${name} 不得再有「改 config.json 并重启」的旧指引`);
      assert.equal(src.includes('请在 config.json 设 appApi.enabled: true 后重启服务'), false, `${name} 不得再有旧的 config.json/重启指引`);
    }
    const offReason = VM.appDestView({ enabled: false, on: true, model: 'deepseek-flash', keyReady: true }).reason;
    assert.ok(offReason.includes('appApi.enabled') && offReason.includes('禁用'), '硬关 reason 仍点名 appApi.enabled + 禁用（既有断言不变）');
    assert.ok(offReason.includes('设置 → 应用模式') && offReason.includes('无需重启'), '硬关 reason 指向设置面板开关且说明无需重启');
    const gate = AppMode.resolveAppGate({ model: 'deepseek-flash', appApi: { enabled: false } }, { appMode: true }, 'deepseek-flash');
    assert.equal(gate.enabled, false, 'appApi.enabled=false 时门闸仍拒绝');
    assert.ok(String(gate.reason).includes('设置 → 应用模式'), '服务端拒绝原因也指向设置面板开关');
    ok('⑨ 文案统一：三处旧指引 → 可在 设置 → 应用模式 中开启（无需重启）；硬关仍点名 appApi.enabled');
  }

  // =========================================================================
  // ⑩ 行为：readSettingsForm / settingsDirty 真实切片 + 假 DOM（勾选 toggle → 脏）
  // =========================================================================
  {
    const formSrc = between(appSrc, "let cfgBaseline='';", "const cfgModalEl=$('#cfgModal');", 'settings form block');
    /** @type {any} */
    const fields = {
      '#toFirstToken': { value: '' }, '#toStreamIdle': { value: '' }, '#toTotal': { value: '' },
      '#sbxSel': { value: 'off' }, '#routeChk': { checked: false }, '#budgetInput': { value: '128000' },
      '#autoStartChk': { checked: true }, '#notifyChk': { checked: true }, '#appApiEnabledChk': { checked: false },
    };
    const saveBtn = { disabled: false };
    const $ = (sel) => (sel === '#cfgSave' ? saveBtn : fields[sel] || null);
    const api = new Function('$', formSrc + '\nreturn { readSettingsForm, settingsDirty, beginSettingsEdit, syncSettingsDirty };')( $ );
    api.beginSettingsEdit();
    assert.equal(api.settingsDirty(), false, '刚打开设置（勾选=当前生效态）→ 不脏');
    assert.equal(api.readSettingsForm().appApiEnabled, false, 'readSettingsForm 读到 appApiEnabled=false');
    fields['#appApiEnabledChk'].checked = true;
    api.syncSettingsDirty();
    assert.equal(api.settingsDirty(), true, '勾选开启应用模式 → 表单变脏（保存按钮可用）');
    assert.equal(api.readSettingsForm().appApiEnabled, true, 'readSettingsForm 读到 appApiEnabled=true');
    assert.equal(saveBtn.disabled, false, '变脏后保存按钮可点');
    api.beginSettingsEdit();
    assert.equal(api.settingsDirty(), false, '重新以当前值为基线 → 不脏');
    fields['#appApiEnabledChk'].checked = false;
    api.syncSettingsDirty();
    assert.equal(api.settingsDirty(), true, '取消勾选 → 再次变脏');
    ok('⑩ 行为：勾选 #appApiEnabledChk → readSettingsForm.appApiEnabled 跟随 + settingsDirty 变脏');
  }

  // =========================================================================
  // ⑪ 行为：真实 applyConfig 切片（成功 → 请求体带 appApiEnabled + reloadModels；失败 → 行内错误 + 勾选回退）
  // =========================================================================
  {
    const applySrc = between(appSrc, 'async function applyConfig(payload, revertTarget){', "$('#modelSel').addEventListener('change'", 'applyConfig');
    const mkChk = () => ({ checked: true });
    const cfgMsg = { textContent: '', hidden: true, classList: { remove() {}, add() {} } };
    const cfgSaveMsg = { textContent: '', hidden: true, classList: { toggle() {}, contains() { return false; } } };
    const chk = mkChk();
    const $ = (sel) => (sel === '#appApiEnabledChk' ? chk : sel === '#cfgMsg' ? cfgMsg : sel === '#cfgSaveMsg' ? cfgSaveMsg : null);
    const prelude = 'const cfgModalEl={hidden:false}; let cfgMsgTimer=null;';
    /** @type {any[]} */
    const bodies = [];
    let fetchImpl = async (_u, init) => {
      bodies.push(JSON.parse(String(init.body)));
      return { ok: true, status: 200, json: async () => ({ ok: true, appApiEnabled: true, appMode: true }) };
    };
    let reloadCalls = 0;
    const banners = [];
    const run = (gateCache) => new Function('$', 'fetch', 'reloadModels', 'renderBanner', 'showCfgSaveMsg', 'setTimeout', 'clearTimeout', 'appModeGateCache',
      prelude + '\n' + applySrc + '\nreturn applyConfig;'
    )($, (u, init) => fetchImpl(u, init), () => { reloadCalls += 1; }, (b) => banners.push(b), (t, k) => { cfgSaveMsg.textContent = String(t || ''); cfgSaveMsg.hidden = !t; cfgSaveMsg._kind = k; }, () => 0, () => {}, gateCache);
    const applyConfig = run({ enabled: false });

    // 成功：请求体带 appApiEnabled:true；reloadModels 被调用（→ /api/state 刷新 🔍 可用态）；不关弹窗由 #cfgSave 调用方负责。
    const okRes = await applyConfig({ appApiEnabled: true });
    assert.equal(okRes, true, '保存成功 applyConfig 返回 true');
    assert.equal(bodies.length, 1, '只发 1 次 /api/config');
    assert.equal(bodies[0].appApiEnabled, true, '请求体必须带 appApiEnabled:true');
    assert.ok(reloadCalls >= 1, '保存成功必须 reloadModels 刷新 /api/state（🔍 按钮即时可用）');
    assert.equal(cfgSaveMsg.hidden, true, '成功清掉行内错误');

    // 失败：行内错误 + 勾选回退到当前生效态（appModeGateCache.enabled=false）→ 状态不变。
    fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({ ok: false, error: 'EROFS 只读' }) });
    const failRes = await applyConfig({ appApiEnabled: true });
    assert.equal(failRes, false, '保存失败 applyConfig 返回 false');
    assert.equal(cfgSaveMsg.hidden, false, '失败必须显示行内错误（#cfgSaveMsg）');
    assert.ok(String(cfgSaveMsg.textContent).includes('保存失败'), '行内错误必须写明「保存失败」');
    assert.ok(String(cfgSaveMsg.textContent).includes('只读'), '行内错误必须带服务端原因');
    assert.equal(chk.checked, false, '保存失败 → 勾选回退到当前生效态（当前 appModeGateCache.enabled=false），状态不变');
    ok('⑪ 行为：真实 applyConfig 成功带 appApiEnabled 并 reloadModels；失败行内报错 + 勾选回退');
  }
} finally {
  if (savedHome === undefined) delete process.env.MINGDAO_HOME; else process.env.MINGDAO_HOME = savedHome;
}

console.log(`\n✅ test/ui-appmode-setting.js：${passed} 组 / 全部通过`);
process.exit(0);
