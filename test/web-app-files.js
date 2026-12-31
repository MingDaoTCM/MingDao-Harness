// v0.14.0（审计 M-11）：Web 应用模式 Files 图片支持 + 应用模式设置补齐。
//
// A. 图片附件（Files API）：
//   · 纯函数层 app-files.js：dataURL 校验/解码、文件名/MIME/purpose 口径（复用 CLI）、document 块、
//     预算校验（rich_layout 100MiB，不误套 user_data 32MiB）；buildAppMessages 接受数组 content；
//   · runAppModeChat（真实落盘 + 注入 upload/delete；零网络）：
//     图片 → uploadAppFile（mime/purpose/expires）→ content=[text, document(file_id)] → 请求体含块；
//     成功后 DELETE（含 file_id）；上传失败/流失败/拒答/中止也清理；cleanupFiles=false 不删；
//     删除失败 → banner 可见告警（含 file_id）；无图行为不变（字符串 content）；
//     落盘 user 仍是 persistText 字符串 → 第二轮历史正常（不是数组 user）；
//     filePages 有图片传 null（costComplete=false/未完整计价），无图仍 0（complete=true）；
//     maxTurns 从 appApi.maxTurns 读、发生裁剪发 banner「应用模式仅带最近 N 轮对话」。
// B. 设置补齐：
//   · POST /api/config 接受 appApi 子字段并逐字段校验（非法 400、不写盘/不改内存、draft→persist→commit）；
//   · /api/state 暴露 appApi（server 补丁）+ 接收方改为 resolveAppEndpoint 实际 origin（官方/自定义精确比较）；
//   · 设置面板控件（安全等级/最大输出 token/文件保留秒数/自动删除/历史轮数/只读模型与接收方）+ app.js 回显/提交/失败回退。
//
// C. v0.16.0（U-IMG）：
//   · hasFiles 修复：Web 应用模式带图片/文档 → /anthropic/v1/messages 请求头含
//     `anthropic-beta: files-api-2025-04-14`；无附件时不带该头（行为不变）；
//   · 普通 Agent 模式图片拒绝给出可操作 vision 指引（真实模型发现列出可切换模型）；
//   · Web 应用模式非图片文档（PDF/Word/PPT → rich_layout_recognition）：dataURL → 上传 Files →
//     document 块 → 清理/记账；上传失败/计划拒绝/混合附件；普通 Agent 模式文档被拒；
//   · 能力矩阵（capability-matrix.js）与前端入口/服务端闸门接线。
//
// 运行：node test/web-app-files.js（零网络；临时 MINGDAO_HOME）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const webDir = path.join(srcDir, 'web');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-web-app-files-'));
const savedEnv = {
  MINGDAO_HOME: process.env.MINGDAO_HOME,
  MINGDAO_APP_BASEURL: process.env.MINGDAO_APP_BASEURL,
  DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
  MINGDAO_API_KEY: process.env.MINGDAO_API_KEY,
};
process.env.MINGDAO_HOME = home;
delete process.env.MINGDAO_API_KEY;
process.env.DEEPSEEK_API_KEY = 'sk-files-' + 'x'.repeat(24);
fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });

const A = await import(pathToFileURL(path.join(webDir, 'attachments.js')).href);
const F = await import(pathToFileURL(path.join(webDir, 'app-files.js')).href);
const W = await import(pathToFileURL(path.join(webDir, 'app-mode-run.js')).href);
const AM = await import(pathToFileURL(path.join(webDir, 'app-mode.js')).href);
const S = await import(pathToFileURL(path.join(srcDir, 'session.js')).href);
const VM = await import(pathToFileURL(path.join(webDir, 'viewmodel.js')).href);
const C = await import(pathToFileURL(path.join(srcDir, 'config.js')).href);
const Routes = await import(pathToFileURL(path.join(srcDir, 'web', 'routes', 'domains', 'config.js')).href);
const appSrc = fs.readFileSync(path.join(webDir, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
const serverSrc = fs.readFileSync(path.join(webDir, 'server.js'), 'utf8');
const runSrc = fs.readFileSync(path.join(webDir, 'app-mode-run.js'), 'utf8');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ web-app-files[${name}]`);
};
/** @param {string} src @param {string} from @param {string} to @param {string} label */
function between(src, from, to, label) {
  const a = src.indexOf(from);
  assert.ok(a >= 0, `（前置）应能定位源码起点：${label || from}`);
  const b = src.indexOf(to, a + from.length);
  assert.ok(b > a, `（前置）应能定位源码终点：${label || to}`);
  return src.slice(a, b);
}

const PNG_BYTES = Buffer.from('fake-png-bytes');
const PNG = 'data:image/png;base64,' + PNG_BYTES.toString('base64');
const JPEG = 'data:image/jpeg;base64,' + Buffer.from('fake-jpeg-bytes').toString('base64');

const FRAMES = [
  { type: 'message_start', message: { usage: { input_tokens: 12 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '已读图片' } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
  { type: 'message_stop' },
];
const REFUSAL_FRAMES = [
  { type: 'message_start', message: { usage: { input_tokens: 10 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '会被撤回的正文' } },
  { type: 'message_delta', delta: { stop_reason: 'refusal' }, usage: { output_tokens: 3 } },
  { type: 'message_stop' },
];

/** @param {any[]} frames */
function sseResponse(frames) {
  const text = frames.map((f) => `event: ${f.type || 'message'}\ndata: ${JSON.stringify(f)}\n\n`).join('');
  return new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

/** @type {any[]} */
let captured = [];
const originalFetch = globalThis.fetch;
/** @param {any} handler */
function stubFetch(handler) {
  captured = [];
  globalThis.fetch = async (/** @type {any} */ url, /** @type {any} */ init) => {
    /** @type {any} */
    let body = {};
    try {
      body = init?.body ? JSON.parse(String(init.body)) : {};
    } catch {}
    captured.push({ url: String(url), body, headers: init?.headers || {} });
    if (Array.isArray(handler)) return sseResponse(handler);
    return typeof handler === 'function' ? handler(url, init) : handler;
  };
  return () => {
    globalThis.fetch = originalFetch;
  };
}

/**
 * 跑一轮真实 runAppModeChat（假 SSE；真 appendMessages 落盘；上传/删除注入）。
 * @param {any} p
 */
async function runRound(p = {}) {
  const sent = [];
  const finished = [];
  const entry = /** @type {any} */ ({ status: 'running', startedAt: Date.now() });
  p.onEntry?.(entry);
  const cfg = {
    provider: 'deepseek',
    model: 'deepseek-flash',
    appApi: {
      enabled: true, model: 'deepseek-flash', title: false, readUrl: false, search: false, thinking: false, safetyLevel: 'high',
      ...(p.appApi || {}),
    },
  };
  await W.runAppModeChat({
    cfg,
    body: { appMode: true, ...(p.body || {}) },
    session: { messages: p.messages || [], file: p.file },
    built: p.built,
    userMessage: p.userMessage || '',
    home,
    taskId: p.taskId || 't-files',
    send: (/** @type {any} */ frame) => sent.push(frame),
    srvlog: () => {},
    entry,
    res: { on: () => {} },
    fs,
    path,
    withSessionLock: async (/** @type {any} */ _file, /** @type {any} */ fn) => fn(),
    appendMessages: (/** @type {any} */ f, /** @type {any} */ msgs) => S.appendMessages(f, msgs),
    renameSessionFile: () => null,
    moveSessionWorkspace: () => {},
    claimSessionKey: () => {},
    chatFailure: (/** @type {any} */ message, /** @type {any} */ prefix = '') => ({ __chatFailure: true, message: String(message || ''), prefix: String(prefix || '') }),
    // 与真实 server.js 的 finishChat 同口径：带 cause 的收尾置 failed 且把错误作为 error 帧发出
    // （成功/中止分支自行置终态）。
    finishChat: (/** @type {any} */ cause) => {
      if (cause) {
        entry.status = 'failed';
        const explicit = Boolean(cause && typeof cause === 'object' && cause.__chatFailure === true);
        const message = explicit ? String(cause.message ?? '') : String(cause?.message || cause);
        const prefix = explicit ? String(cause.prefix ?? '') : '对话失败：';
        if (message) sent.push({ type: 'error', message: prefix + message });
      }
      finished.push(cause === undefined ? null : cause);
    },
    uploadAppFile: p.uploadAppFile,
    deleteAppFile: p.deleteAppFile,
  });
  return { sent, finished, entry };
}

/** 与 ui-appmode-setting.js 同款 harness：真实配置路由 + 注入 persist。 */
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
  return { call, out, deps, cfg };
}

try {
  // =========================================================================
  // ① 纯函数层：dataURL 解码 / 上传计划 / document 块 / content 数组
  // =========================================================================
  {
    const dec = F.decodeImageDataUrl(PNG, 'pic.png');
    assert.equal(dec.ok, true, 'PNG dataURL 可解码');
    assert.equal(dec.mime, 'image/png', 'MIME 取 dataURL');
    assert.equal(dec.ext, 'png', '扩展名按 MIME');
    assert.deepEqual(Buffer.from(dec.data), PNG_BYTES, '解码字节与原始一致');
    assert.equal(F.decodeImageDataUrl('data:image/svg+xml;base64,AAA', 'x.svg').ok, false, '非白名单图片格式拒绝');
    assert.equal(F.decodeImageDataUrl('data:image/png;base64,', 'x.png').ok, false, '空图片数据拒绝');
    assert.equal(F.decodeImageDataUrl('', 'x.png').ok, false, '缺数据拒绝');
    const huge = 'data:image/png;base64,' + 'A'.repeat(8 * 1024 * 1024);
    assert.ok(F.decodeImageDataUrl(huge, 'huge.png').error.includes('图片过大'), '超过 dataURL 上限拒绝（与附件入口同口径）');
    assert.equal(F.imageUploadFileName('photo', 'jpeg'), 'photo.jpeg', '缺扩展名按 MIME 补扩展名');
    assert.equal(F.imageUploadFileName('dir/pic.PNG', 'png'), 'pic.PNG', '去掉路径、保留已有扩展名');
    assert.equal(F.imageUploadFileName('', 'webp'), 'image.webp', '空名兜底');
    ok('① 纯函数：dataURL 解码/格式与大小校验/上传文件名归一');
  }
  {
    const built = A.buildUserContent('看图', [{ type: 'image', name: 'pic.png', dataUrl: PNG }], true);
    const plan = F.appModeImagePlan(built, [{ type: 'image', name: 'pic.png', dataUrl: PNG }]);
    assert.equal(plan.ok, true, '图片计划成功');
    assert.equal(plan.images.length, 1, '1 张图片');
    assert.equal(plan.images[0].name, 'pic.png', '保留附件名（落盘占位用）');
    assert.equal(plan.images[0].filename, 'pic.png', '上传文件名');
    assert.equal(plan.images[0].mime, 'image/png', 'MIME');
    assert.equal(plan.images[0].purpose, 'rich_layout_recognition', '图片 purpose 与 CLI 同口径（rich_layout_recognition）');
    assert.deepEqual(Buffer.from(plan.images[0].data), PNG_BYTES, '上传字节 = 解码后的图片字节');
    // 名称回退：attachments 缺失时从 persistText 的 [图片：name] 占位取
    const noAtt = F.appModeImagePlan({ content: built.content, persistText: '看图 [图片：from-persist.png]' }, undefined);
    assert.equal(noAtt.ok, true, '无 attachments 仍可规划');
    assert.equal(noAtt.images[0].name, 'from-persist.png', '名称从 persistText 占位回退');
    assert.equal(noAtt.images[0].filename, 'from-persist.png', '文件名沿用占位');
    // 直接调用方只给 attachments（无 built）也兼容
    const onlyAtt = F.appModeImagePlan({ content: '看图' }, [{ type: 'image', name: 'p.jpg', dataUrl: JPEG }]);
    assert.equal(onlyAtt.ok, true, '只给 attachments 时兼容');
    assert.equal(onlyAtt.images[0].purpose, 'rich_layout_recognition', 'jpeg 也走 rich_layout_recognition');
    assert.equal(onlyAtt.images[0].mime, 'image/jpeg', 'jpeg MIME');
    // 预算：与 CLI 同一 checkDocumentsBudget——>20 张才失败；图片 rich_layout 不走 user_data 32MiB 闸
    const many = Array.from({ length: 21 }, (_, i) => ({ type: 'image_url', image_url: { url: PNG } }));
    const over = F.appModeImagePlan({ content: many, persistText: '多图' }, []);
    assert.equal(over.ok, false, '超过 DOC_MAX_FILES 拒绝（单源预算）');
    assert.ok(String(over.error).includes('超过上限 20'), '预算错误文案与 CLI 同源');
    const four = A.buildUserContent('四张', Array.from({ length: 4 }, (_, i) => ({ type: 'image', name: `p${i}.png`, dataUrl: PNG })), true);
    const fourPlan = F.appModeImagePlan(four, []);
    assert.equal(fourPlan.ok, true, '4 张 ≤5MB 图片在富解析预算内放行（不误套 user_data 32MiB）');
    // 无效 dataURL 在计划阶段明确失败
    const bad = F.appModeImagePlan({ content: [{ type: 'image_url', image_url: { url: 'data:image/svg+xml;base64,AAA' } }], persistText: 'x [图片：bad.svg]' }, []);
    assert.equal(bad.ok, false, '非白名单图片在计划阶段失败');
    assert.ok(bad.error.includes('bad.svg'), '失败文案带图片名');
    ok('① 纯函数：上传计划（名称/MIME/purpose/预算单源/无效图失败）');
  }
  {
    assert.deepEqual(F.appDocumentBlock('file_1'), { type: 'document', source: { type: 'file', file_id: 'file_1' } }, '引用块一律 document(file)（DS-16，图片也是）');
    assert.equal(F.appUserContent('纯文本', []), '纯文本', '无 document 块 → 保持字符串');
    const content = F.appUserContent('看图 [图片：a.png]', [F.appDocumentBlock('file_1')]);
    assert.deepEqual(content, [{ type: 'text', text: '看图 [图片：a.png]' }, { type: 'document', source: { type: 'file', file_id: 'file_1' } }], '有图片 → [text, document]');
    assert.deepEqual(F.appUserContent('', [F.appDocumentBlock('file_2')]), [{ type: 'document', source: { type: 'file', file_id: 'file_2' } }], '空正文不加空 text 块');
    ok('① 纯函数：document 引用块 + 本轮 user content 组装');
  }
  {
    // 历史：user 字符串保留、assistant 协议块深拷贝、非字符串 user 丢弃；本轮数组 content 原样克隆
    const history = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: '第一轮 [图片：a.png]' },
      { role: 'assistant', content: [{ type: 'text', text: '答1' }] },
      { role: 'user', content: [{ type: 'text', text: '数组 user 不进历史' }, { type: 'image_url', image_url: { url: PNG } }] },
      { role: 'assistant', content: '孤立 assistant（无 user 前置）' },
    ];
    const current = [{ type: 'text', text: '第二轮 [图片：b.png]' }, F.appDocumentBlock('file_b')];
    const msgs = AM.buildAppMessages(history, current, { maxTurns: 8 });
    assert.deepEqual(msgs.map((m) => m.role), ['user', 'assistant', 'user'], '只保留第一个完整回合 + 本轮 user（数组 user 被丢弃）');
    assert.equal(msgs[0].content, '第一轮 [图片：a.png]', '历史 user 仍是字符串（含落盘占位）');
    assert.deepEqual(msgs[1].content, [{ type: 'text', text: '答1' }], 'assistant 协议块深拷贝回传');
    assert.deepEqual(msgs[2].content, current, '本轮数组 content 进入 messages');
    assert.notEqual(msgs[2].content, current, '数组 content 深拷贝（调用方后续修改不串）');
    assert.equal(AM.appTurnCount(history), 1, 'appTurnCount 按同一口径数有效回合（非字符串 user 及其 assistant 不计）');
    assert.equal(AM.buildAppMessages(history, '旧字符串').pop().content, '旧字符串', '字符串 text 行为不变');
    const nine = [];
    for (let i = 0; i < 9; i += 1) {
      nine.push({ role: 'user', content: `q${i}` }, { role: 'assistant', content: `a${i}` });
    }
    const cut = AM.buildAppMessages(nine, 'now', { maxTurns: 3 });
    assert.equal(cut.length, 7, 'maxTurns=3 → 3 回合(6 条) + 当前 = 7');
    assert.equal(cut[0].content, 'q6', '取最后 3 回合');
    assert.equal(AM.buildAppMessages(nine, 'now').length, 17, '缺省 maxTurns=8');
    ok('① buildAppMessages：数组 content / 历史字符串回落 / appTurnCount / maxTurns 裁剪');
  }
  {
    // 配置：maxTurns 归一（1–50 整数，非法回落 8）+ 运行时读取
    assert.equal(C.DEFAULT_APP_API.maxTurns, 8, 'DEFAULT_APP_API.maxTurns 默认 8');
    assert.equal(C.normalizeAppApi({}).maxTurns, 8, '缺省 8');
    assert.equal(C.normalizeAppApi({ maxTurns: 3 }).maxTurns, 3, '合法 1–50 保留');
    assert.equal(C.normalizeAppApi({ maxTurns: 50 }).maxTurns, 50, '上界 50');
    for (const badV of [0, -1, 51, 1.5, 'abc', null, undefined, NaN]) {
      assert.equal(C.normalizeAppApi({ maxTurns: badV }).maxTurns, 8, `非法 maxTurns=${String(badV)} 回落 8`);
    }
    assert.equal(AM.appMaxTurnsOf({ appApi: { maxTurns: 4 } }), 4, 'appMaxTurnsOf 读 appApi.maxTurns');
    assert.equal(AM.appMaxTurnsOf({ appApi: {} }), 8, '缺省 8');
    assert.equal(AM.appMaxTurnsOf({ appApi: { maxTurns: 999 } }), 8, '越界回落 8');
    ok('① maxTurns 配置归一（1–50，非法回落 8）+ 运行时读取');
  }
  {
    // 接收方披露：实际 origin + 官方/自定义精确比较（环境变量、子域伪装）
    const defaultGate = AM.resolveAppGate({ appApi: { enabled: true, model: 'deepseek-flash' } }, { appMode: true }, 'deepseek-flash');
    assert.equal(defaultGate.recipient, 'DeepSeek 应用接口（https://api.deepseek.com）', '默认带官方 origin');
    assert.equal(defaultGate.recipientOfficial, true, '默认 official');
    const evil = AM.resolveAppGate({ appApi: { enabled: true, model: 'deepseek-flash', baseUrl: 'https://evil.api.deepseek.com' } }, { appMode: true }, 'deepseek-flash');
    assert.equal(evil.recipient, '自定义端点 https://evil.api.deepseek.com', '子域伪装不得被标为官方');
    assert.equal(evil.recipientOfficial, false, '子域 official=false');
    const savedBase = process.env.MINGDAO_APP_BASEURL;
    process.env.MINGDAO_APP_BASEURL = 'https://gateway.example.com/approot';
    try {
      const envGate = AM.resolveAppGate({ appApi: { enabled: true, model: 'deepseek-flash' } }, { appMode: true }, 'deepseek-flash');
      assert.equal(envGate.recipient, '自定义端点 https://gateway.example.com', 'MINGDAO_APP_BASEURL 指向自建网关时如实披露');
      assert.equal(envGate.recipientOfficial, false, '环境变量网关不标官方');
      assert.equal(envGate.recipientOrigin, 'https://gateway.example.com', 'recipientOrigin = 实际 origin');
      const s = AM.appApiSettingsOf({ appApi: { enabled: true, model: 'deepseek-flash', safetyLevel: 'low', maxTokens: 4096, cleanupFiles: false, fileExpiresSeconds: 7200, maxTurns: 3 } });
      assert.deepEqual(
        [s.enabled, s.safetyLevel, s.maxTokens, s.cleanupFiles, s.fileExpiresSeconds, s.maxTurns, s.recipientOfficial],
        [true, 'low', 4096, false, 7200, 3, false],
        'appApiSettingsOf 暴露有效配置 + 实际接收方',
      );
      assert.equal(s.recipientOrigin, 'https://gateway.example.com', 'appApiSettingsOf.recipientOrigin');
      // 只读展示的模型必须是实际使用的模型（不支持的配置会回落 flash，不能只回显配置值）
      const fb = AM.appApiSettingsOf({ appApi: { enabled: true, model: 'deepseek-v4-pro' } });
      assert.deepEqual([fb.model, fb.resolvedModel, fb.fellBack], ['deepseek-v4-pro', 'deepseek-flash', true], 'appApiSettingsOf 给出实际模型 + 回落事实');
      const fw = AM.appApiSettingsOf({ appApi: { enabled: true, model: 'deepseek-flash' } });
      assert.deepEqual([fw.resolvedModel, fw.fellBack], ['deepseek-flash', false], '受支持模型无回落');
    } finally {
      if (savedBase === undefined) delete process.env.MINGDAO_APP_BASEURL;
      else process.env.MINGDAO_APP_BASEURL = savedBase;
    }
    const badEp = AM.appApiSettingsOf({ appApi: { enabled: true, baseUrl: 'ftp://bad.example' } });
    assert.ok(badEp.recipientError, '非法端点地址披露 recipientError');
    assert.equal(badEp.recipientOfficial, false, '非法端点不标官方');
    ok('① 接收方披露：resolveAppEndpoint 实际 origin / 官方精确比较 / 环境变量 / 非法端点');
  }

  // =========================================================================
  // ①b v0.16.0（U-IMG）：vision 指引 / 视觉家族正则 / 文档闸门与纯函数层
  // =========================================================================
  {
    // 普通 Agent 模式：不支持图片时的错误文案必须可操作（保留既有断言关键词 + 应用模式指路）
    const err = A.buildUserContent('看图', [{ type: 'image', name: 'a.png', dataUrl: PNG }], false);
    assert.ok(err.error && err.error.includes('当前模型不支持图片输入'), '非视觉模型仍拒绝图片（既有文案关键词兼容）');
    assert.ok(err.error.includes('customModels') && err.error.includes('supportsVision'), '拒绝文案保留 customModels / supportsVision 两种开启方式');
    assert.ok(err.error.includes('应用模式'), '拒绝文案给出可操作路径：应用模式（Files API 不依赖 Agent 模型 vision）');
    assert.ok(err.error.includes('会话设置') || err.error.includes('模型'), '拒绝文案说明如何切换模型');
    // 传入真实模型列表：错误文案列出可切换的视觉模型（不硬编码「当前可用」的模型名）
    const withHint = A.visionUnsupportedError(['DeepSeek-V4.1-Flash-Vision 1017', 'deepseek-v4-flash-vision-exp']);
    assert.ok(withHint.includes('当前模型列表里检测到的视觉模型：DeepSeek-V4.1-Flash-Vision 1017、deepseek-v4-flash-vision-exp'), '有真实模型列表时必须列出模型名（不是写死的示例）');
    assert.ok(withHint.includes('会话设置'), '列出模型名时说明在哪切换');
    assert.equal(A.visionUnsupportedError([]).includes('当前模型列表里检测到的视觉模型'), false, '没有真实列表时不得假装检测到可用视觉模型');
    assert.ok(A.visionUnsupportedError([]).includes('当前模型不支持图片输入'), '无列表时仍给通用可操作指引');
    // 视觉家族正则覆盖官方可能名字（v0.16.0 放宽 flash/pro 前缀可选；不误伤普通 flash/pro）
    const MD = await import(pathToFileURL(path.join(srcDir, 'models.js')).href);
    for (const n of ['deepseek-v4-flash-vision-exp', 'DeepSeek-V4.1-Flash-Vision 1017', 'DeepSeek-V4.1-Vision 1017', 'deepseek-v4-vision', 'DeepSeek-V4.1-Pro-Vision 1017']) {
      assert.equal(MD.modelPreset(n)?.supportsVision, true, `vision 家族正则必须覆盖 ${n}`);
    }
    assert.equal(MD.modelPreset('DeepSeek-V4.1-Flash 1017').supportsVision, undefined, '普通 flash 不得被误判为视觉');
    assert.equal(MD.modelPreset('DeepSeek-V4.1-Pro 1017').supportsVision, undefined, '普通 pro 不得被误判为视觉');
    // 文档闸门：普通 Agent 模式拒绝非图片文档；应用模式放行；无文档/图片不受影响
    const docAtt = { type: 'document', name: 'a.pdf', dataUrl: 'data:application/pdf;base64,AAAA' };
    assert.equal(A.documentAppModeGate([docAtt], false).ok, false, '普通 Agent 模式不得放行 PDF 文档');
    const gateErr = A.documentAppModeGate([docAtt], false).error;
    assert.ok(gateErr.includes('应用模式') && gateErr.includes('--file'), '文档拒绝文案给出应用模式与 CLI --file 两条路径');
    assert.equal(A.documentAppModeGate([docAtt], true).ok, true, '应用模式放行文档');
    assert.equal(A.documentAppModeGate([{ type: 'image', name: 'a.png' }], false).ok, true, '普通 Agent 模式图片不受文档闸门影响');
    assert.equal(A.documentAppModeGate([], false).ok, true, '无附件 ok');
    ok('①b vision 指引（真实列表/切换/应用模式）、视觉家族正则覆盖、文档应用模式闸门');
  }
  {
    const PDF = 'data:application/pdf;base64,' + Buffer.from('fake-pdf').toString('base64');
    const DOCX = 'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,' + Buffer.from('fake-docx').toString('base64');
    const built = A.buildUserContent('读文档', [{ type: 'document', name: 'report.pdf', dataUrl: PDF }], false);
    assert.ok(!built.error, '文档附件应能构造 built（不要求 Agent 模型 vision）');
    assert.equal(built.persistText, '读文档\n[文档：report.pdf]', '落盘占位 [文档：name]');
    assert.equal(typeof built.content, 'string', '仅文档 → content 仍是字符串（不是图文数组）');
    assert.equal(built.documents.length, 1, 'built.documents 记录待上传文档');
    assert.equal(built.documents[0].name, 'report.pdf', '保留文档名');
    const onlyDoc = A.buildUserContent('', [{ type: 'document', name: 'a.docx', dataUrl: DOCX }], false);
    assert.ok(!onlyDoc.error && onlyDoc.documents.length === 1, '空正文 + 文档不应报「消息与附件不能同时为空」');
    assert.ok(A.buildUserContent('x', [{ type: 'document', name: 'a.exe', dataUrl: PDF }], false).error.includes('文档格式不支持'), '非 PDF/Word/PPT 扩展名拒绝');
    assert.ok(A.buildUserContent('x', [{ type: 'document', name: 'a.pdf', dataUrl: 'not-a-data-url' }], false).error.includes('文档数据无法识别'), '非 base64 dataURL 拒绝');
    // dataURL 过长（空白填充：解码后字节很小，只有 dataURL 长度闸能拦住）
    const longDoc = 'data:application/pdf;base64,' + 'A'.repeat(16) + ' '.repeat(28 * 1024 * 1024);
    const longErr = A.buildUserContent('x', [{ type: 'document', name: 'long.pdf', dataUrl: longDoc }], false).error || '';
    assert.ok(longErr.includes('文档过大') && longErr.includes('CLI --file'), 'dataURL 超过 Web 单文档上限拒绝并指路 CLI');
    // 合计 dataURL 上限 36MB（单文档各自 ≤20MB，但两张合计超限）
    const bigPdf = 'data:application/pdf;base64,' + 'A'.repeat(19 * 1024 * 1024);
    const overTotal = A.buildUserContent('x', [
      { type: 'document', name: 'a.pdf', dataUrl: bigPdf },
      { type: 'document', name: 'b.pdf', dataUrl: bigPdf },
    ], false);
    assert.ok(String(overTotal.error || '').includes('附件总大小过大'), '全部附件 dataURL 合计 >36MB 拒绝（Web 请求体 40MB 上限前置拦截）');
    ok('①b 文档 buildUserContent：占位/仅文档可发送/格式与数据校验/20MB 单档与 36MB 合计上限');
  }
  {
    const PDF = 'data:application/pdf;base64,' + Buffer.from('fake-pdf').toString('base64');
    const built = A.buildUserContent('读文档', [{ type: 'document', name: 'report.pdf', dataUrl: PDF }], false);
    const plan = F.appModeDocumentPlan(built, [{ type: 'document', name: 'report.pdf', dataUrl: PDF }]);
    assert.equal(plan.ok, true, '文档计划成功');
    assert.equal(plan.documents[0].filename, 'report.pdf', '上传文件名保留原名');
    assert.equal(plan.documents[0].purpose, 'rich_layout_recognition', 'PDF purpose 与 CLI 同源（rich_layout_recognition）');
    assert.equal(plan.documents[0].mime, 'application/pdf', 'PDF MIME 取 CLI 同一张 MIME_BY_EXT');
    assert.deepEqual(Buffer.from(plan.documents[0].data), Buffer.from('fake-pdf'), '上传字节 = 解码后的文档字节');
    const fromAtt = F.appModeDocumentPlan({ content: 'x' }, [{ type: 'document', name: 'dir\\deck.pptx', dataUrl: PDF }]);
    assert.equal(fromAtt.ok, true, '无 built.documents 时从 attachments 回退');
    assert.equal(fromAtt.documents[0].filename, 'deck.pptx', '文档文件名去路径');
    assert.equal(fromAtt.documents[0].purpose, 'rich_layout_recognition', 'PPTX 也走 rich_layout_recognition');
    assert.equal(F.appModeDocumentPlan({ content: 'x' }, []).ok, true, '无文档 → 空计划');
    assert.equal(F.appModeDocumentPlan({ documents: [{ name: 'a.exe', dataUrl: PDF }] }, []).ok, false, '非白名单文档拒绝');
    assert.equal(F.appModeDocumentPlan({ documents: [{ name: 'a.pdf', dataUrl: '' }] }, []).ok, false, '缺数据拒绝');
    // dataURL 长度闸（空白填充，解码后字节很小）；解码后字节闸（dataURL 未超长度上限但 >20MB）
    const longDoc = 'data:application/pdf;base64,' + 'A'.repeat(16) + ' '.repeat(28 * 1024 * 1024);
    assert.ok(String(F.appModeDocumentPlan({ documents: [{ name: 'a.pdf', dataUrl: longDoc }] }, []).error || '').includes('文档过大'), '计划阶段拦 dataURL 超限文档');
    const heavyDoc = 'data:application/pdf;base64,' + 'A'.repeat(Math.ceil((20 * 1024 * 1024 + 3) / 3) * 4);
    assert.ok(String(F.appModeDocumentPlan({ documents: [{ name: 'a.pdf', dataUrl: heavyDoc }] }, []).error || '').includes('文档过大'), '计划阶段拦解码后 >20MB 的文档（dataURL 长度未超限也必须拦）');
    const manyDocs = Array.from({ length: 21 }, (_, i) => ({ type: 'document', name: `d${i}.pdf`, dataUrl: PDF }));
    const overDocs = F.appModeDocumentPlan({ content: 'x' }, manyDocs);
    assert.equal(overDocs.ok, false, '超过 DOC_MAX_FILES 拒绝（单源预算）');
    assert.ok(String(overDocs.error).includes('超过上限 20'), '文档预算错误文案与 CLI 同源');
    ok('①b 文档上传计划：MIME/purpose/文件名/字节/预算单源/格式与体积校验');
  }

  // =========================================================================
  // ② 运行时：上传 → 引用 → 请求 → 清理 → 记账
  // =========================================================================
  process.env.MINGDAO_APP_BASEURL = 'https://example.invalid/approot';
  {
    const question = '看图说话';
    const built = A.buildUserContent(question, [{ type: 'image', name: 'pic.png', dataUrl: PNG }], true);
    assert.equal(built.persistText, '看图说话\n[图片：pic.png]', '（前置）persistText 含图片占位');
    /** @type {any[]} */
    const uploads = [];
    /** @type {any[]} */
    const deletes = [];
    const restore = stubFetch(FRAMES);
    const file = path.join(home, 'sessions', 'files-image.jsonl');
    let round;
    try {
      round = await runRound({
        built, userMessage: question, file, taskId: 'files-1',
        appApi: { fileExpiresSeconds: 7200 },
        uploadAppFile: async (/** @type {any} */ o) => { uploads.push(o); return { ok: true, fileId: 'file_a' }; },
        deleteAppFile: async (/** @type {any} */ o) => { deletes.push(o); return { ok: true }; },
      });
    } finally {
      restore();
    }
    assert.equal(round.finished[0], null, '图片回合成功收尾');
    assert.equal(round.entry.status, 'done', 'entry.status=done');
    assert.equal(uploads.length, 1, 'uploadAppFile 调一次');
    assert.equal(uploads[0].purpose, 'rich_layout_recognition', 'purpose=rich_layout_recognition');
    assert.equal(uploads[0].mime, 'image/png', 'mime=image/png');
    assert.equal(uploads[0].filename, 'pic.png', 'filename 保留原名');
    assert.equal(uploads[0].expiresAfterSeconds, 7200, 'expiresAfterSeconds 取 appApi.fileExpiresSeconds');
    assert.deepEqual(Buffer.from(uploads[0].data), PNG_BYTES, '上传字节 = 图片原字节');
    assert.equal(uploads[0].apiKey, 'sk-files-' + 'x'.repeat(24), '上传用 DeepSeek 凭据');
    assert.ok(String(uploads[0].baseUrl).endsWith('/approot'), '上传走应用接口真实 baseUrl');
    assert.ok(uploads[0].signal && typeof uploads[0].signal.aborted === 'boolean', '上传带中止信号');
    assert.equal(captured.length, 1, '只发 1 次应用接口请求');
    assert.equal(captured[0].headers['anthropic-beta'], 'files-api-2025-04-14', '带图片 → 请求头必须含 files beta（hasFiles 修复，v0.16.0 U-IMG）');
    assert.equal(captured[0].headers['x-api-key'], 'sk-files-' + 'x'.repeat(24), '应用请求仍带 DeepSeek 凭据');
    const req = captured[0].body;
    const reqUsers = req.messages.filter((/** @type {any} */ m) => m.role === 'user');
    assert.equal(reqUsers.length, 1, '首轮 1 条 user');
    assert.ok(Array.isArray(reqUsers[0].content), '带图片本轮 user content 是数组');
    assert.deepEqual(reqUsers[0].content, [
      { type: 'text', text: built.persistText },
      { type: 'document', source: { type: 'file', file_id: 'file_a' } },
    ], 'content = [text(persistText), document(file_id)]（图片也走 document）');
    const done = round.sent.find((/** @type {any} */ f) => f.type === 'done');
    assert.ok(done && done.ok === true, 'done.ok:true');
    assert.equal(done.costComplete, false, '有图片上传 → costComplete=false（filePages 未知）');
    assert.ok(done.costBreakdown.missing.includes('filePages'), 'filePages 进入 missing（未完整计价）');
    assert.equal(deletes.length, 1, '结束后 DELETE 一次');
    assert.equal(deletes[0].fileId, 'file_a', 'DELETE 带 file_id');
    assert.equal(deletes[0].apiKey, 'sk-files-' + 'x'.repeat(24), 'DELETE 用同一凭据');
    // 落盘 user 仍是 persistText 字符串（不是数组）
    const loaded = S.loadSession(file).messages;
    assert.deepEqual(loaded.map((m) => m.role), ['user', 'assistant'], '落盘 user + assistant');
    assert.equal(loaded[0].content, built.persistText, '落盘 user = persistText 字符串');
    assert.equal(Array.isArray(loaded[0].content), false, '落盘 user 不是内容块数组');
    ok('② 图片：上传（mime/purpose/expires/凭据/信号）→ content 数组含 document(file_id) → 请求含该块 → DELETE');
  }
  {
    // 第二轮：历史里的首轮 user 是字符串（含占位），不是数组；本轮无图 → 字符串 content 不变
    const file = path.join(home, 'sessions', 'files-image.jsonl');
    const loaded = S.loadSession(file).messages;
    /** @type {any[]} */
    const uploads = [];
    /** @type {any[]} */
    const deletes = [];
    const built = A.buildUserContent('继续', [], false);
    const restore = stubFetch(FRAMES);
    let round;
    try {
      round = await runRound({
        built, userMessage: '继续', file, taskId: 'files-2', messages: loaded,
        uploadAppFile: async (/** @type {any} */ o) => { uploads.push(o); return { ok: true, fileId: 'file_never' }; },
        deleteAppFile: async (/** @type {any} */ o) => { deletes.push(o); return { ok: true }; },
      });
    } finally {
      restore();
    }
    assert.equal(round.finished[0], null, '第二轮成功');
    assert.equal(captured[0].headers['anthropic-beta'], undefined, '无附件 → 不得带 anthropic-beta 头（无图行为不变）');
    const users = captured[0].body.messages.filter((/** @type {any} */ m) => m.role === 'user');
    assert.equal(users.length, 2, '历史 1 + 本轮 1');
    assert.equal(typeof users[0].content, 'string', '历史首轮 user 仍是字符串（不是数组）');
    assert.ok(users[0].content.includes('[图片：pic.png]'), '历史首轮保留图片占位');
    assert.equal(users[1].content, '继续', '本轮无图 → 字符串 content 不变');
    assert.equal(uploads.length, 0, '无图不上传');
    assert.equal(deletes.length, 0, '无图不 DELETE');
    ok('② 第二轮历史：首轮 user 是字符串（含占位）→ 不是数组 user；无图行为不变');
  }
  {
    // 无图（纯文本附件）：user content 字符串；filePages=0 → costComplete=true
    const built = A.buildUserContent('总结', [{ type: 'text', name: 'a.txt', content: '正文ABC' }], false);
    const file = path.join(home, 'sessions', 'files-none.jsonl');
    /** @type {any[]} */
    const uploads = [];
    const restore = stubFetch(FRAMES);
    let round;
    try {
      round = await runRound({
        built, userMessage: '总结', file, taskId: 'files-none',
        uploadAppFile: async (/** @type {any} */ o) => { uploads.push(o); return { ok: true, fileId: 'x' }; },
      });
    } finally {
      restore();
    }
    const users = captured[0].body.messages.filter((/** @type {any} */ m) => m.role === 'user');
    assert.equal(users.pop().content, built.persistText, '无图 text 附件：user content 仍是字符串 persistText');
    assert.equal(uploads.length, 0, '文本附件不上传 Files');
    assert.equal(captured[0].headers['anthropic-beta'], undefined, '纯文本附件（无 Files）→ 不带 anthropic-beta 头');
    const done = round.sent.find((/** @type {any} */ f) => f.type === 'done');
    assert.equal(done.costComplete, true, '无图片上传 → filePages=0，costComplete=true');
    assert.equal(done.costBreakdown.missing.includes('filePages'), false, '无图时 filePages 不在 missing');
    ok('② 无图行为不变（字符串 content / 不上传 / filePages=0 完整计价）');
  }
  {
    // 上传失败（第一张）：error 帧 + 失败收尾，不发请求、不落盘、不 DELETE
    const built = A.buildUserContent('看图', [{ type: 'image', name: 'pic.png', dataUrl: PNG }], true);
    const file = path.join(home, 'sessions', 'files-upload-fail.jsonl');
    /** @type {any[]} */
    const deletes = [];
    const restore = stubFetch(FRAMES);
    let round;
    try {
      round = await runRound({
        built, userMessage: '看图', file, taskId: 'files-ufail',
        uploadAppFile: async () => ({ ok: false, error: 'HTTP 413 文件过大' }),
        deleteAppFile: async (/** @type {any} */ o) => { deletes.push(o); return { ok: true }; },
      });
    } finally {
      restore();
    }
    assert.equal(captured.length, 0, '上传失败：不得发出应用接口请求');
    const err = round.sent.find((/** @type {any} */ f) => f.type === 'error');
    assert.ok(err, '必须发 error 帧');
    assert.ok(String(err.message).includes('图片上传失败（pic.png）'), 'error 说明哪张图上传失败');
    assert.ok(String(err.message).includes('HTTP 413 文件过大'), 'error 带上传失败原因');
    assert.equal(round.sent.some((/** @type {any} */ f) => f.type === 'done'), false, '失败回合不发 done');
    assert.equal(round.entry.status, 'failed', 'entry.status=failed');
    assert.equal(round.finished.length, 1, '只收尾一次');
    assert.ok(round.finished[0] && round.finished[0].__chatFailure === true, '失败 cause 走 chatFailure');
    assert.equal(deletes.length, 0, '没有成功上传的 file_id → 不 DELETE');
    assert.equal(fs.existsSync(file), false, '上传失败不落盘 user/assistant');
    ok('② 上传失败：error 帧 + failed 收尾，不发请求、不落盘、不 DELETE');
  }
  {
    // 第二张上传失败：第一张必须被清理；不上传失败的那张不删；不落盘
    const built = A.buildUserContent('两张图', [
      { type: 'image', name: 'a.png', dataUrl: PNG },
      { type: 'image', name: 'b.jpg', dataUrl: JPEG },
    ], true);
    const file = path.join(home, 'sessions', 'files-upload-fail2.jsonl');
    /** @type {any[]} */
    const uploads = [];
    /** @type {any[]} */
    const deletes = [];
    let n = 0;
    const restore = stubFetch(FRAMES);
    let round;
    try {
      round = await runRound({
        built, userMessage: '两张图', file, taskId: 'files-ufail2',
        uploadAppFile: async (/** @type {any} */ o) => {
          uploads.push(o);
          n += 1;
          return n === 1 ? { ok: true, fileId: 'file_first' } : { ok: true, fileId: '' };
        },
        deleteAppFile: async (/** @type {any} */ o) => { deletes.push(o); return { ok: true }; },
      });
    } finally {
      restore();
    }
    assert.equal(uploads.length, 2, '两张都尝试上传（顺序）');
    assert.deepEqual(uploads.map((u) => u.filename), ['a.png', 'b.jpg'], '上传顺序与附件顺序一致');
    assert.equal(captured.length, 0, '第二张失败 → 不发请求');
    const err = round.sent.find((/** @type {any} */ f) => f.type === 'error');
    assert.ok(err && String(err.message).includes('b.jpg'), 'error 点名第二张');
    assert.ok(String(err.message).includes('未返回 file_id'), '空 fileId 视为上传失败');
    assert.deepEqual(deletes.map((d) => d.fileId), ['file_first'], '已上传的第一张必须清理');
    assert.equal(fs.existsSync(file), false, '中途失败不落盘');
    ok('② 中途上传失败：已上传的第一张被清理，error 点名失败图，不发请求');
  }
  {
    // 流失败（上游 400）：清理 + user 已落盘 + 失败收尾
    const built = A.buildUserContent('看图', [{ type: 'image', name: 'pic.png', dataUrl: PNG }], true);
    const file = path.join(home, 'sessions', 'files-stream-fail.jsonl');
    /** @type {any[]} */
    const deletes = [];
    const restore = stubFetch(() => new Response(JSON.stringify({ error: { message: 'bad request from stub' } }), { status: 400, headers: { 'Content-Type': 'application/json' } }));
    let round;
    try {
      round = await runRound({
        built, userMessage: '看图', file, taskId: 'files-sfail',
        uploadAppFile: async () => ({ ok: true, fileId: 'file_sfail' }),
        deleteAppFile: async (/** @type {any} */ o) => { deletes.push(o); return { ok: true }; },
      });
    } finally {
      restore();
    }
    assert.equal(captured.length, 1, '请求已发出');
    assert.deepEqual(deletes.map((d) => d.fileId), ['file_sfail'], '流失败也必须 DELETE');
    assert.equal(round.entry.status, 'failed', 'entry.status=failed');
    const err = round.sent.find((/** @type {any} */ f) => f.type === 'error');
    assert.ok(err && String(err.message).includes('bad request from stub'), 'error 沿用上游原因');
    const loaded = fs.existsSync(file) ? S.loadSession(file).messages : [];
    assert.equal(loaded.length, 1, '失败后保留已落盘的 user（M-04）');
    assert.equal(loaded[0].content, built.persistText, 'user 仍是 persistText 字符串');
    ok('② 上游失败：清理已上传 Files、user 保留落盘、failed 收尾');
  }
  {
    // 拒答：清理 + 撤回正文 + 不写 assistant
    const built = A.buildUserContent('看图', [{ type: 'image', name: 'pic.png', dataUrl: PNG }], true);
    const file = path.join(home, 'sessions', 'files-refusal.jsonl');
    /** @type {any[]} */
    const deletes = [];
    const restore = stubFetch(sseResponse(REFUSAL_FRAMES));
    let round;
    try {
      round = await runRound({
        built, userMessage: '看图', file, taskId: 'files-refusal',
        uploadAppFile: async () => ({ ok: true, fileId: 'file_ref' }),
        deleteAppFile: async (/** @type {any} */ o) => { deletes.push(o); return { ok: true }; },
      });
    } finally {
      restore();
    }
    assert.deepEqual(deletes.map((d) => d.fileId), ['file_ref'], '拒答也必须 DELETE');
    assert.ok(round.sent.some((/** @type {any} */ f) => f.type === 'appRefusal'), '拒答撤回帧');
    assert.equal(round.entry.status, 'failed', '拒答 status=failed');
    const loaded = S.loadSession(file).messages;
    assert.deepEqual(loaded.map((m) => m.role), ['user'], '拒答只保留 user，不写 assistant');
    ok('② 拒答：清理已上传 Files、撤回正文、不写 assistant');
  }
  {
    // 中止（上传后 / 流前取消）：清理 + aborted done + 不写 assistant
    const built = A.buildUserContent('看图', [{ type: 'image', name: 'pic.png', dataUrl: PNG }], true);
    const file = path.join(home, 'sessions', 'files-abort.jsonl');
    /** @type {any[]} */
    const deletes = [];
    let entryRef = /** @type {any} */ (null);
    const restore = stubFetch(FRAMES);
    let round;
    try {
      round = await runRound({
        built, userMessage: '看图', file, taskId: 'files-abort',
        onEntry: (e) => { entryRef = e; },
        uploadAppFile: async () => {
          entryRef.abortHandler(); // 模拟 /api/abort
          return { ok: true, fileId: 'file_abort' };
        },
        deleteAppFile: async (/** @type {any} */ o) => { deletes.push(o); return { ok: true }; },
      });
    } finally {
      restore();
    }
    assert.deepEqual(deletes.map((d) => d.fileId), ['file_abort'], '中止也必须 DELETE');
    const done = round.sent.find((/** @type {any} */ f) => f.type === 'done');
    assert.ok(done && done.aborted === true && done.ok === false, 'aborted done 帧');
    assert.equal(round.entry.status, 'aborted', 'entry.status=aborted');
    const loaded = S.loadSession(file).messages;
    assert.deepEqual(loaded.map((m) => m.role), ['user'], '中止保留 user、不写 assistant');
    ok('② 中止：清理已上传 Files、aborted done、不写 assistant');
  }
  {
    // cleanupFiles=false：不 DELETE，但上传仍带默认 1 小时过期
    const built = A.buildUserContent('看图', [{ type: 'image', name: 'pic.png', dataUrl: PNG }], true);
    const file = path.join(home, 'sessions', 'files-nocleanup.jsonl');
    /** @type {any[]} */
    const uploads = [];
    /** @type {any[]} */
    const deletes = [];
    const restore = stubFetch(FRAMES);
    let round;
    try {
      round = await runRound({
        built, userMessage: '看图', file, taskId: 'files-noclean',
        appApi: { cleanupFiles: false },
        uploadAppFile: async (/** @type {any} */ o) => { uploads.push(o); return { ok: true, fileId: 'file_keep' }; },
        deleteAppFile: async (/** @type {any} */ o) => { deletes.push(o); return { ok: true }; },
      });
    } finally {
      restore();
    }
    assert.equal(uploads[0].expiresAfterSeconds, 3600, 'cleanupFiles=false 仍带默认 1 小时过期（不变成永久）');
    assert.equal(deletes.length, 0, 'cleanupFiles=false 时不得 DELETE');
    assert.equal(round.finished[0], null, '回合成功');
    const done = round.sent.find((/** @type {any} */ f) => f.type === 'done');
    assert.equal(done.costComplete, false, '仍上传过图片 → filePages=null / 未完整计价');
    ok('② cleanupFiles=false：不 DELETE，上传仍默认 1 小时过期');
  }
  {
    // 删除失败：banner 可见告警（含 file_id），排在 done 之前；回合仍成功
    const built = A.buildUserContent('看图', [{ type: 'image', name: 'pic.png', dataUrl: PNG }], true);
    const file = path.join(home, 'sessions', 'files-delfail.jsonl');
    const restore = stubFetch(FRAMES);
    let round;
    try {
      round = await runRound({
        built, userMessage: '看图', file, taskId: 'files-delfail',
        uploadAppFile: async () => ({ ok: true, fileId: 'file_stuck' }),
        deleteAppFile: async () => ({ ok: false, error: 'HTTP 500 upstream down' }),
      });
    } finally {
      restore();
    }
    const banner = round.sent.find((/** @type {any} */ f) => f.type === 'banner' && String(f.text || '').includes('file_id=file_stuck'));
    assert.ok(banner, '删除失败必须发含 file_id 的 banner（可见告警）');
    assert.equal(banner.warn, true, '告警 banner 标 warn');
    assert.ok(String(banner.text).includes('上传文件清理失败'), '文案与 CLI H-05 同源（「上传文件清理失败」）');
    assert.ok(String(banner.text).includes('HTTP 500 upstream down'), '带失败原因');
    const doneAt = round.sent.findIndex((/** @type {any} */ f) => f.type === 'done');
    const bannerAt = round.sent.indexOf(banner);
    assert.ok(bannerAt >= 0 && doneAt > bannerAt, '清理失败告警排在 done 帧之前（客户端一定看得到）');
    assert.equal(round.finished[0], null, '清理失败不影响回合成功');
    ok('② 删除失败：banner 告警（含 file_id、原因）排在 done 之前，回合仍成功');
  }
  {
    // 删除实现抛错：同样可见告警，不炸回合
    const built = A.buildUserContent('看图', [{ type: 'image', name: 'pic.png', dataUrl: PNG }], true);
    const file = path.join(home, 'sessions', 'files-delthrow.jsonl');
    const restore = stubFetch(FRAMES);
    let round;
    try {
      round = await runRound({
        built, userMessage: '看图', file, taskId: 'files-delthrow',
        uploadAppFile: async () => ({ ok: true, fileId: 'file_throw' }),
        deleteAppFile: async () => { throw new Error('socket hang up'); },
      });
    } finally {
      restore();
    }
    const banner = round.sent.find((/** @type {any} */ f) => f.type === 'banner' && String(f.text || '').includes('file_id=file_throw'));
    assert.ok(banner, 'DELETE 抛错也必须有可见告警');
    assert.ok(String(banner.text).includes('socket hang up'), '告警带异常原因');
    assert.equal(round.finished[0], null, '回合仍成功');
    ok('② 删除抛错：捕获并可见告警（含 file_id），不吞不炸');
  }
  {
    // maxTurns：默认 8 裁剪发 banner；可配 2；未超限不发 banner
    const history = [];
    for (let i = 0; i < 9; i += 1) {
      history.push({ role: 'user', content: `问${i}` }, { role: 'assistant', content: `答${i}` });
    }
    const file = path.join(home, 'sessions', 'files-maxturns.jsonl');
    const restore = stubFetch(FRAMES);
    let round;
    try {
      round = await runRound({ built: { persistText: '当前问题' }, userMessage: '当前问题', file, taskId: 'files-turns', messages: history });
    } finally {
      restore();
    }
    const users = captured[0].body.messages.filter((/** @type {any} */ m) => m.role === 'user');
    assert.equal(users.length, 9, '默认 8 轮历史 + 本轮 = 9 条 user');
    assert.equal(users[0].content, '问1', '裁剪保留最后 8 轮（从问1起）');
    const trimBanner = round.sent.find((/** @type {any} */ f) => f.type === 'banner' && String(f.text || '').includes('应用模式仅带最近 8 轮对话'));
    assert.ok(trimBanner, '发生裁剪必须发可见 banner「应用模式仅带最近 8 轮对话」');
    // 可配 maxTurns=2
    const file2 = path.join(home, 'sessions', 'files-maxturns2.jsonl');
    const restore2 = stubFetch(FRAMES);
    let round2;
    try {
      round2 = await runRound({ built: { persistText: '当前问题' }, userMessage: '当前问题', file: file2, taskId: 'files-turns2', messages: history, appApi: { maxTurns: 2 } });
    } finally {
      restore2();
    }
    const users2 = captured[0].body.messages.filter((/** @type {any} */ m) => m.role === 'user');
    assert.equal(users2.length, 3, 'maxTurns=2 → 2 轮历史 + 本轮 = 3 条 user');
    assert.equal(users2[0].content, '问7', '保留最后 2 轮（问7/问8）');
    const trimBanner2 = round2.sent.find((/** @type {any} */ f) => f.type === 'banner' && String(f.text || '').includes('应用模式仅带最近 2 轮对话'));
    assert.ok(trimBanner2, 'banner 的 N 跟随 appApi.maxTurns');
    assert.ok(String(trimBanner2.text).includes('设置 → 应用模式'), 'banner 指向设置面板');
    // 未超限：不发裁剪 banner
    const file3 = path.join(home, 'sessions', 'files-maxturns3.jsonl');
    const restore3 = stubFetch(FRAMES);
    let round3;
    try {
      round3 = await runRound({ built: { persistText: '当前问题' }, userMessage: '当前问题', file: file3, taskId: 'files-turns3', messages: history.slice(0, 4) });
    } finally {
      restore3();
    }
    assert.equal(round3.sent.some((/** @type {any} */ f) => f.type === 'banner' && String(f.text || '').includes('仅带最近')), false, '未超限不发裁剪 banner');
    ok('② maxTurns：默认 8 / 可配 2 / 裁剪发 banner（N 可配、指向设置）/ 未超限不提示');
  }
  {
    // 两张图片一起：两个 document 块按序；两个 file_id 都 DELETE；content 顺序稳定
    const built = A.buildUserContent('两张图', [
      { type: 'image', name: 'a.png', dataUrl: PNG },
      { type: 'image', name: 'b.jpg', dataUrl: JPEG },
    ], true);
    const file = path.join(home, 'sessions', 'files-two.jsonl');
    /** @type {any[]} */
    const uploads = [];
    /** @type {any[]} */
    const deletes = [];
    let n = 0;
    const restore = stubFetch(FRAMES);
    let round;
    try {
      round = await runRound({
        built, userMessage: '两张图', file, taskId: 'files-two',
        uploadAppFile: async (/** @type {any} */ o) => { uploads.push(o); n += 1; return { ok: true, fileId: `file_${n}` }; },
        deleteAppFile: async (/** @type {any} */ o) => { deletes.push(o); return { ok: true }; },
      });
    } finally {
      restore();
    }
    assert.deepEqual(uploads.map((u) => u.filename), ['a.png', 'b.jpg'], '上传顺序');
    assert.equal(uploads[1].mime, 'image/jpeg', '第二张 MIME 独立取 dataURL');
    const users = captured[0].body.messages.filter((/** @type {any} */ m) => m.role === 'user');
    assert.deepEqual(users[0].content, [
      { type: 'text', text: built.persistText },
      { type: 'document', source: { type: 'file', file_id: 'file_1' } },
      { type: 'document', source: { type: 'file', file_id: 'file_2' } },
    ], '两个 document 块按上传顺序');
    assert.deepEqual(deletes.map((d) => d.fileId), ['file_1', 'file_2'], '两个 file_id 都 DELETE');
    assert.equal(round.finished[0], null, '成功');
    ok('② 两张图：上传顺序 / 两个 document 块 / 两个 file_id 均清理');
  }

  {
    // v0.16.0（U-IMG）：文档（PDF）→ Files API → document(file) 块；hasFiles → beta 头；清理/记账。
    const PDF_BYTES = Buffer.from('fake-pdf-bytes');
    const PDF_URL = 'data:application/pdf;base64,' + PDF_BYTES.toString('base64');
    const question = '总结文档';
    const built = A.buildUserContent(question, [{ type: 'document', name: 'report.pdf', dataUrl: PDF_URL }], false);
    assert.equal(built.persistText, '总结文档\n[文档：report.pdf]', '（前置）persistText 含文档占位');
    /** @type {any[]} */
    const uploads = [];
    /** @type {any[]} */
    const deletes = [];
    const restore = stubFetch(FRAMES);
    const file = path.join(home, 'sessions', 'files-doc.jsonl');
    let round;
    try {
      round = await runRound({
        built, userMessage: question, file, taskId: 'doc-1',
        appApi: { fileExpiresSeconds: 7200 },
        uploadAppFile: async (/** @type {any} */ o) => { uploads.push(o); return { ok: true, fileId: 'file_doc' }; },
        deleteAppFile: async (/** @type {any} */ o) => { deletes.push(o); return { ok: true }; },
      });
    } finally {
      restore();
    }
    assert.equal(round.finished[0], null, '文档回合成功收尾');
    assert.equal(round.entry.status, 'done', 'entry.status=done');
    assert.equal(uploads.length, 1, 'uploadAppFile 调一次');
    assert.equal(uploads[0].purpose, 'rich_layout_recognition', 'PDF purpose=rich_layout_recognition');
    assert.equal(uploads[0].mime, 'application/pdf', 'PDF mime=application/pdf');
    assert.equal(uploads[0].filename, 'report.pdf', 'filename 保留原名');
    assert.equal(uploads[0].expiresAfterSeconds, 7200, 'expiresAfterSeconds 取 appApi.fileExpiresSeconds');
    assert.deepEqual(Buffer.from(uploads[0].data), PDF_BYTES, '上传字节 = 文档原字节');
    assert.equal(uploads[0].apiKey, 'sk-files-' + 'x'.repeat(24), '上传用 DeepSeek 凭据');
    assert.ok(String(uploads[0].baseUrl).endsWith('/approot'), '上传走应用接口真实 baseUrl');
    assert.ok(uploads[0].signal && typeof uploads[0].signal.aborted === 'boolean', '上传带中止信号');
    assert.equal(captured.length, 1, '只发 1 次应用接口请求');
    assert.equal(captured[0].headers['anthropic-beta'], 'files-api-2025-04-14', '带文档 → 请求头必须含 files beta（hasFiles 修复）');
    const reqUsers = captured[0].body.messages.filter((/** @type {any} */ m) => m.role === 'user');
    assert.equal(reqUsers.length, 1, '首轮 1 条 user');
    assert.deepEqual(reqUsers[0].content, [
      { type: 'text', text: built.persistText },
      { type: 'document', source: { type: 'file', file_id: 'file_doc' } },
    ], '文档 content = [text(persistText), document(file_doc)]');
    const done = round.sent.find((/** @type {any} */ f) => f.type === 'done');
    assert.ok(done && done.ok === true, 'done.ok:true');
    assert.equal(done.costComplete, false, '有文档上传 → costComplete=false（filePages 未知）');
    assert.ok(done.costBreakdown.missing.includes('filePages'), '文档 filePages 进入 missing（未完整计价）');
    assert.equal(deletes.length, 1, '结束后 DELETE 一次');
    assert.equal(deletes[0].fileId, 'file_doc', 'DELETE 带 file_id');
    const loaded = S.loadSession(file).messages;
    assert.deepEqual(loaded.map((m) => m.role), ['user', 'assistant'], '落盘 user + assistant');
    assert.equal(loaded[0].content, built.persistText, '落盘 user = persistText 字符串（含 [文档：name]）');
    assert.equal(Array.isArray(loaded[0].content), false, '落盘 user 不是内容块数组');
    ok('② 文档：PDF 上传（mime/purpose/expires）→ content 含 document(file_id) → 请求带 files beta → DELETE');
  }
  {
    // 图片 + 文档混合：document 块按上传顺序（图片在前、文档在后）；两个 file_id 都清理；beta 头在。
    const PDF_URL = 'data:application/pdf;base64,' + Buffer.from('fake-pdf').toString('base64');
    const built = A.buildUserContent('图文混排', [
      { type: 'image', name: 'pic.png', dataUrl: PNG },
      { type: 'document', name: 'report.pdf', dataUrl: PDF_URL },
    ], true);
    /** @type {any[]} */
    const uploads = [];
    /** @type {any[]} */
    const deletes = [];
    let n = 0;
    const restore = stubFetch(FRAMES);
    const file = path.join(home, 'sessions', 'files-mixed.jsonl');
    let round;
    try {
      round = await runRound({
        built, userMessage: '图文混排', file, taskId: 'doc-mixed',
        uploadAppFile: async (/** @type {any} */ o) => { uploads.push(o); n += 1; return { ok: true, fileId: `file_${n}` }; },
        deleteAppFile: async (/** @type {any} */ o) => { deletes.push(o); return { ok: true }; },
      });
    } finally {
      restore();
    }
    assert.deepEqual(uploads.map((u) => u.filename), ['pic.png', 'report.pdf'], '上传顺序：图片先、文档后');
    const users = captured[0].body.messages.filter((/** @type {any} */ m) => m.role === 'user');
    assert.deepEqual(users[0].content, [
      { type: 'text', text: built.persistText },
      { type: 'document', source: { type: 'file', file_id: 'file_1' } },
      { type: 'document', source: { type: 'file', file_id: 'file_2' } },
    ], '图片与文档都是 document 块，按上传顺序排列');
    assert.equal(captured[0].headers['anthropic-beta'], 'files-api-2025-04-14', '混合附件同样带 beta 头');
    assert.deepEqual(deletes.map((d) => d.fileId), ['file_1', 'file_2'], '两个 file_id 都 DELETE');
    assert.equal(round.finished[0], null, '成功');
    ok('② 图片+文档混合：上传顺序 / 两个 document 块 / 均清理 / beta 头');
  }
  {
    // 文档上传失败：error 帧点名文档，已上传的图片要清理，不发请求、不落盘
    const PDF_URL = 'data:application/pdf;base64,' + Buffer.from('fake-pdf').toString('base64');
    const built = A.buildUserContent('图文', [
      { type: 'image', name: 'pic.png', dataUrl: PNG },
      { type: 'document', name: 'big.pdf', dataUrl: PDF_URL },
    ], true);
    /** @type {any[]} */
    const deletes = [];
    let n = 0;
    const restore = stubFetch(FRAMES);
    const file = path.join(home, 'sessions', 'files-doc-fail.jsonl');
    let round;
    try {
      round = await runRound({
        built, userMessage: '图文', file, taskId: 'doc-fail',
        uploadAppFile: async () => { n += 1; return n === 1 ? { ok: true, fileId: 'file_img' } : { ok: false, error: 'HTTP 413 文档过大' }; },
        deleteAppFile: async (/** @type {any} */ o) => { deletes.push(o); return { ok: true }; },
      });
    } finally {
      restore();
    }
    assert.equal(captured.length, 0, '文档上传失败：不得发出应用接口请求');
    const err = round.sent.find((/** @type {any} */ f) => f.type === 'error');
    assert.ok(err && String(err.message).includes('文档上传失败（big.pdf）'), 'error 点名失败的文档');
    assert.ok(String(err.message).includes('HTTP 413 文档过大'), 'error 带上传失败原因');
    assert.deepEqual(deletes.map((d) => d.fileId), ['file_img'], '已上传的图片必须清理');
    assert.equal(round.entry.status, 'failed', 'entry.status=failed');
    assert.equal(fs.existsSync(file), false, '上传失败不落盘');
    ok('② 文档上传失败：error 点名文档、已上传图片清理、不发请求、不落盘');
  }
  {
    // 文档计划被拒绝（直接调用方绕过 buildUserContent）：error 帧、不上传、不发请求
    /** @type {any[]} */
    const uploads = [];
    const restore = stubFetch(FRAMES);
    const file = path.join(home, 'sessions', 'files-doc-bad.jsonl');
    let round;
    try {
      round = await runRound({
        built: { persistText: '读文档 [文档：bad.exe]', documents: [{ type: 'document', name: 'bad.exe', dataUrl: 'data:application/octet-stream;base64,AAAA' }] },
        userMessage: '读文档', file, taskId: 'doc-bad',
        uploadAppFile: async (/** @type {any} */ o) => { uploads.push(o); return { ok: true, fileId: 'x' }; },
      });
    } finally {
      restore();
    }
    assert.equal(uploads.length, 0, '文档计划拒绝：不上传');
    assert.equal(captured.length, 0, '文档计划拒绝：不发请求');
    const err = round.sent.find((/** @type {any} */ f) => f.type === 'error');
    assert.ok(err && String(err.message).includes('文档格式不支持'), 'error 说明文档格式不支持');
    assert.equal(fs.existsSync(file), false, '文档计划拒绝：不落盘');
    ok('② 文档计划拒绝：error 帧、不上传、不发请求、不落盘');
  }

  // =========================================================================
  // ③ 设置补齐：POST /api/config appApi 子字段 + /api/state 暴露
  // =========================================================================
  // ③ 用默认官方端点（② 的 MINGDAO_APP_BASEURL 注入点只属于 ②，避免串扰接收方断言）。
  delete process.env.MINGDAO_APP_BASEURL;
  {
    /** @type {any[]} */
    const saved = [];
    const h = harness({
      cfg: { appApi: { enabled: true, model: 'deepseek-flash', title: false, safetyLevel: 'high', maxTokens: 8192, cleanupFiles: true, fileExpiresSeconds: 3600, maxTurns: 8 } },
      saveConfigAsync: async (/** @type {any} */ candidate) => { saved.push(JSON.parse(JSON.stringify(candidate.appApi))); return { ok: true }; },
    });
    const r = await h.call('/api/config', { appApi: { safetyLevel: 'low', maxTokens: 4096, cleanupFiles: false, fileExpiresSeconds: 7200, maxTurns: 3, model: 'deepseek-flash' } });
    assert.equal(r.status, 200, '合法 appApi 子字段保存 200');
    assert.equal(r.body.ok, true, '响应 ok:true');
    assert.equal(saved.length, 1, 'persist 一次');
    assert.deepEqual(
      [saved[0].safetyLevel, saved[0].maxTokens, saved[0].cleanupFiles, saved[0].fileExpiresSeconds, saved[0].maxTurns, saved[0].model],
      ['low', 4096, false, 7200, 3, 'deepseek-flash'],
      '落盘候选含全部 appApi 子字段',
    );
    assert.equal(saved[0].title, false, '未提交的 appApi 其它字段保留（title）');
    assert.equal(saved[0].enabled, true, '未提交的 enabled 保留');
    assert.equal(h.cfg.appApi.safetyLevel, 'low', '内存 cfg.appApi 已提交');
    assert.equal(h.cfg.appApi.maxTokens, 4096, '内存 cfg.appApi.maxTokens');
    assert.equal(h.cfg.appApi.cleanupFiles, false, '内存 cfg.appApi.cleanupFiles');
    assert.equal(h.cfg.appApi.fileExpiresSeconds, 7200, '内存 cfg.appApi.fileExpiresSeconds');
    assert.equal(h.cfg.appApi.maxTurns, 3, '内存 cfg.appApi.maxTurns');
    assert.equal(r.body.appApi.maxTurns, 3, '响应回显 appApi.maxTurns');
    assert.equal(r.body.appApi.recipientOrigin, 'https://api.deepseek.com', '响应回显实际接收方 origin');
    assert.equal(r.body.appApi.recipientOfficial, true, '响应回显官方标记');
    const again = await h.call('/api/config', { appApi: { maxTurns: 5 } });
    assert.equal(again.status, 200, '部分更新 200');
    assert.equal(saved[1].maxTurns, 5, 'maxTurns 更新');
    assert.equal(saved[1].safetyLevel, 'low', '未提交字段保留（safetyLevel）');
    assert.equal(saved[1].maxTokens, 4096, '未提交字段保留（maxTokens）');
    assert.equal(again.body.appApi.maxTurns, 5, '响应回显 maxTurns=5');
    ok('③ POST /api/config：appApi 子字段校验通过 → draft→persist→commit，未提交字段保留，响应回显');
  }
  {
    // 非法 appApi：逐字段 400，且不写盘、不改内存
    const cases = [
      ['非对象 appApi', 'nope'],
      ['数组 appApi', []],
      ['未知字段', { baseUrl: 'https://evil.example' }],
      ['enabled 非布尔', { enabled: 'true' }],
      ['safetyLevel 非法', { safetyLevel: 'LOW' }],
      ['maxTokens=0', { maxTokens: 0 }],
      ['maxTokens=1.5', { maxTokens: 1.5 }],
      ['maxTokens 越界', { maxTokens: 131073 }],
      ['maxTokens 非数字', { maxTokens: 'abc' }],
      ['cleanupFiles 字符串', { cleanupFiles: 'false' }],
      ['fileExpiresSeconds 低于下限', { fileExpiresSeconds: 3599 }],
      ['fileExpiresSeconds 高于上限', { fileExpiresSeconds: 2592001 }],
      ['fileExpiresSeconds 非整数', { fileExpiresSeconds: 3600.5 }],
      ['maxTurns=0', { maxTurns: 0 }],
      ['maxTurns=51', { maxTurns: 51 }],
      ['maxTurns=1.5', { maxTurns: 1.5 }],
      ['model 空串', { model: '  ' }],
      ['model 非字符串', { model: 123 }],
    ];
    for (const [label, appApi] of cases) {
      let persistCalls = 0;
      const before = { enabled: true, model: 'deepseek-flash', safetyLevel: 'high', maxTokens: 8192, cleanupFiles: true, fileExpiresSeconds: 3600, maxTurns: 8 };
      const h = harness({
        cfg: { appApi: { ...before } },
        saveConfigAsync: async () => { persistCalls += 1; return { ok: true }; },
      });
      const snapshot = JSON.stringify(h.cfg);
      const r = await h.call('/api/config', { appApi });
      assert.equal(r.status, 400, `${label} 必须 400，实际 ${r.status}`);
      assert.equal(r.body.ok, undefined, `${label} 400 响应不得带 ok`);
      assert.ok(String(r.body.error || '').includes('appApi') || String(r.body.error || '').includes('appApi.') || String(r.body.error || '').includes('不支持'), `${label} 错误必须点名 appApi 字段：${r.body.error}`);
      assert.equal(persistCalls, 0, `${label} 不得触发 persist`);
      assert.equal(JSON.stringify(h.cfg), snapshot, `${label} 非法请求不得改内存 cfg`);
    }
    ok(`③ 非法 appApi 子字段（${cases.length} 类）→ 400，不写盘、不改内存`);
  }
  {
    // 写盘失败：500 + 内存 cfg 不变（draft→persist→commit）
    const before = { enabled: true, model: 'deepseek-flash', safetyLevel: 'high', maxTokens: 8192, cleanupFiles: true, fileExpiresSeconds: 3600, maxTurns: 8 };
    const h = harness({
      cfg: { appApi: { ...before } },
      saveConfigAsync: async () => ({ ok: false, error: 'EROFS read-only file system' }),
    });
    const beforeJson = JSON.stringify(h.cfg);
    const r = await h.call('/api/config', { appApi: { maxTurns: 2, safetyLevel: 'low' } });
    assert.equal(r.status, 500, '写盘失败 500');
    assert.equal(r.body.ok, false, '写盘失败 ok:false');
    assert.equal(JSON.stringify(h.cfg), beforeJson, '写盘失败不得提交内存 cfg（appApi 原样）');
    assert.equal(h.cfg.appApi.maxTurns, 8, 'maxTurns 保持旧值');
    assert.equal(h.cfg.appApi.safetyLevel, 'high', 'safetyLevel 保持旧值');
    ok('③ 写盘失败：500 + 内存 cfg.appApi 不变（draft→persist→commit）');
  }
  {
    // 兼容：appApi.enabled 与旧 appApiEnabled 同样生效；两者同时给出时 appApi.enabled 为准
    const saved = [];
    const h = harness({
      cfg: { appApi: { enabled: false, model: 'deepseek-flash' } },
      saveConfigAsync: async (/** @type {any} */ candidate) => { saved.push(JSON.parse(JSON.stringify(candidate.appApi))); return { ok: true }; },
    });
    const r = await h.call('/api/config', { appApi: { enabled: true } });
    assert.equal(r.status, 200, 'appApi.enabled:true → 200');
    assert.equal(r.body.appMode, true, '响应 appMode=true');
    assert.equal(r.body.appApiEnabled, true, '响应 appApiEnabled=true');
    assert.equal(h.cfg.appApi.enabled, true, '内存 enabled=true');
    assert.equal(saved[0].enabled, true, '落盘 enabled=true');
    const r2 = await h.call('/api/config', { appApiEnabled: true, appApi: { enabled: false } });
    assert.equal(r2.status, 200, '两者同时给出 200');
    assert.equal(h.cfg.appApi.enabled, false, 'appApi.enabled 覆盖旧 appApiEnabled');
    ok('③ appApi.enabled 与旧 appApiEnabled 并存：均可开/关，同时给出时 appApi.enabled 为准');
  }
  {
    // /api/state 暴露 appApi（server 补丁）+ 前端控件存在且接线
    assert.ok(/body\.appApi = appApiSettingsOf\(cfg\)/.test(serverSrc), 'server.js 的 /api/state 补丁必须暴露 appApi（appApiSettingsOf）');
    assert.ok(/import \{ resolveAppGate, appApiSettingsOf \} from '\.\/app-mode\.js'/.test(serverSrc), 'server.js 导入 appApiSettingsOf');
    assert.ok(/uploadAppFile, deleteAppFile \}/.test(serverSrc), 'server.js 向 runAppModeChat 传入真实 uploadAppFile/deleteAppFile');
    assert.ok(/visionSupported \|\| body\.appMode === true/.test(serverSrc), '应用模式请求放行 buildUserContent 的图片校验（不看 Agent 模型 vision）');
    for (const id of ['appApiSafetySel', 'appApiMaxTokensInput', 'appApiFileExpiresInput', 'appApiMaxTurnsInput', 'appApiCleanupChk', 'appApiModelText', 'appApiRecipientText']) {
      assert.ok(html.includes(`id="${id}"`), `设置面板必须有 #${id}`);
    }
    const cfgStart = html.indexOf('id="cfgModal"');
    const runtimeStart = html.indexOf('<section class="cfg-panel" data-panel="runtime">');
    const appearanceStart = html.indexOf('<section class="cfg-panel" data-panel="appearance">');
    for (const id of ['appApiSafetySel', 'appApiMaxTokensInput', 'appApiFileExpiresInput', 'appApiMaxTurnsInput', 'appApiCleanupChk', 'appApiRecipientText']) {
      const at = html.indexOf(`id="${id}"`);
      assert.ok(at > cfgStart && at > runtimeStart && at < appearanceStart, `#${id} 必须在设置 › 运行与权限（runtime）面板内`);
    }
    assert.ok(/data-kw="[^"]*安全等级[^"]*safetyLevel/.test(html), '安全等级行带 data-kw 可搜索');
    assert.ok(/data-kw="[^"]*最大输出 token[^"]*maxTokens/.test(html), '最大输出 token 行带 data-kw');
    assert.ok(/data-kw="[^"]*上传文件 自动删除[^"]*cleanupFiles/.test(html), '自动删除开关带 data-kw');
    assert.ok(/3600–2592000/.test(html) && /131072/.test(html) && /1–50/.test(html), '设置说明写清各字段合法范围');
    assert.ok(/数据接收方：<code id="appApiRecipientText">/.test(html), '设置面板只读展示实际数据接收方 origin');
    assert.ok(/对话结束后自动删除上传文件/.test(html), '自动删除开关说明');
    assert.ok((appSrc.match(/applyAppApiSettingsUI\(j\.appApi\)/g) || []).length >= 2, 'init 与 reloadModels 都用 /api/state.appApi 回显控件');
    assert.ok(/if\(payload\.appApi!==undefined && typeof appApiSettingsCache!=='undefined'\)\{[\s\S]{0,120}applyAppApiSettingsUI\(appApiSettingsCache\)/.test(appSrc), '保存失败回退应用模式控件到当前生效态');
    ok('③ /api/state 暴露 appApi + 设置面板控件（安全等级/maxTokens/文件保留/自动删除/历史轮数/接收方）+ 接线');
  }

  // =========================================================================
  // ④ 前端行为：设置表单读取 + 保存失败回退 + 数据去向/提示文案
  // =========================================================================
  {
    const formSrc = between(appSrc, "let cfgBaseline='';", "const cfgModalEl=$('#cfgModal');", 'settings form block');
    /** @type {any} */
    const fields = {
      '#toFirstToken': { value: '' }, '#toStreamIdle': { value: '' }, '#toTotal': { value: '' },
      '#sbxSel': { value: 'off' }, '#routeChk': { checked: false }, '#budgetInput': { value: '128000' },
      '#autoStartChk': { checked: true }, '#notifyChk': { checked: true }, '#appApiEnabledChk': { checked: true },
      '#appApiSafetySel': { value: 'low' }, '#appApiMaxTokensInput': { value: '4096' },
      '#appApiFileExpiresInput': { value: '7200' }, '#appApiMaxTurnsInput': { value: '3' },
      '#appApiCleanupChk': { checked: false },
    };
    const saveBtn = { disabled: false };
    const $ = (/** @type {string} */ sel) => (sel === '#cfgSave' ? saveBtn : fields[sel] || null);
    const api = new Function('$', formSrc + '\nreturn { readSettingsForm, settingsDirty, beginSettingsEdit, syncSettingsDirty };')($);
    api.beginSettingsEdit();
    assert.equal(api.settingsDirty(), false, '打开设置时以当前控件为基线 → 不脏');
    const payload = api.readSettingsForm();
    assert.deepEqual(payload.appApi, { safetyLevel: 'low', maxTokens: 4096, fileExpiresSeconds: 7200, maxTurns: 3, cleanupFiles: false }, 'readSettingsForm.appApi 收集全部应用模式子字段');
    assert.equal(payload.appApiEnabled, true, 'appApiEnabled 仍在（旧字段不回归）');
    assert.equal(payload.appApi.safetyLevel, 'low', '安全等级进 appApi.safetyLevel');
    fields['#appApiMaxTurnsInput'].value = '5';
    api.syncSettingsDirty();
    assert.equal(api.settingsDirty(), true, '改历史轮数 → 表单变脏');
    assert.equal(api.readSettingsForm().appApi.maxTurns, 5, '读到新 maxTurns');
    // 控件缺失（旧测试切片）：不产生 appApi 键
    const $old = (/** @type {string} */ sel) => ({ '#toFirstToken': { value: '' }, '#toStreamIdle': { value: '' }, '#toTotal': { value: '' }, '#sbxSel': { value: 'off' }, '#routeChk': { checked: false }, '#budgetInput': { value: '1' }, '#autoStartChk': { checked: false }, '#notifyChk': { checked: true }, '#appApiEnabledChk': { checked: false } })[sel] || null;
    const oldApi = new Function('$', formSrc + '\nreturn { readSettingsForm };')($old);
    assert.equal('appApi' in oldApi.readSettingsForm(), false, '旧字段切片（无新控件）不产生 appApi 键（向后兼容）');
    ok('④ 设置表单：readSettingsForm 收集 appApi 子字段 + 脏检查；缺控件时不产生 appApi 键');
  }
  {
    // 保存失败：appApi 控件回退到 appApiSettingsCache（状态不变）
    const applySrc = between(appSrc, 'async function applyConfig(payload, revertTarget){', "$('#modelSel').addEventListener('change'", 'applyConfig');
    const cfgMsg = { textContent: '', hidden: true, classList: { remove() {}, add() {} } };
    const cfgSaveMsg = { textContent: '', hidden: true, classList: { toggle() {}, contains() { return false; } } };
    const $ = (/** @type {string} */ sel) => (sel === '#cfgMsg' ? cfgMsg : sel === '#cfgSaveMsg' ? cfgSaveMsg : null);
    /** @type {any[]} */
    const applied = [];
    const cache = { safetyLevel: 'high', maxTokens: 8192, fileExpiresSeconds: 3600, maxTurns: 8, cleanupFiles: true };
    const applyConfig = new Function(
      '$', 'fetch', 'reloadModels', 'renderBanner', 'showCfgSaveMsg', 'setTimeout', 'clearTimeout', 'appModeGateCache', 'appApiSettingsCache', 'applyAppApiSettingsUI',
      'const cfgModalEl={hidden:false}; let cfgMsgTimer=null;' + applySrc + '\nreturn applyConfig;',
    )(
      $,
      async () => ({ ok: false, status: 500, json: async () => ({ ok: false, error: 'EROFS 只读' }) }),
      () => {},
      () => {},
      (/** @type {any} */ t) => { cfgSaveMsg.textContent = String(t || ''); cfgSaveMsg.hidden = !t; },
      () => 0,
      () => {},
      { enabled: true },
      cache,
      (/** @type {any} */ s) => { applied.push(s); },
    );
    const res = await applyConfig({ appApi: { safetyLevel: 'low' } });
    assert.equal(res, false, '保存失败返回 false');
    assert.equal(applied.length, 1, '保存失败必须把 appApi 控件回退到当前生效态');
    assert.equal(applied[0], cache, '回退用 /api/state.appApi 快照');
    assert.ok(String(cfgSaveMsg.textContent).includes('保存失败'), '行内错误仍显示');
    assert.equal(cfgSaveMsg.hidden, false, '失败错误可见');
    ok('④ 保存失败：appApi 控件回退到当前生效态 + 行内错误（状态不变）');
  }
  {
    // 数据去向条 / chip：真实 origin 展示 + 官方精确判定 + 非法端点告警 + 样式 classList 兼容
    const on = VM.appDestView({ enabled: true, on: true, model: 'deepseek-flash', recipient: '自定义端点 https://gateway.example.com', recipientOfficial: false, keyReady: true });
    const dest = on.segments.find((/** @type {any} */ s) => s.k === '数据去向');
    assert.ok(dest && dest.v.includes('自定义端点 https://gateway.example.com'), '数据去向条显示实际自定义 origin');
    const officialView = VM.appDestView({ enabled: true, on: true, model: 'deepseek-flash', recipient: 'DeepSeek 应用接口（https://api.deepseek.com）', recipientOfficial: true, keyReady: true });
    assert.ok(officialView.segments.find((/** @type {any} */ s) => s.k === '数据去向').v.includes('DeepSeek 应用接口（https://api.deepseek.com）'), '官方接收方显示实际 origin');
    const badEp = VM.appDestView({ enabled: true, on: true, model: 'deepseek-flash', recipient: '应用接口（地址未通过校验，不会发送）', recipientOfficial: false, recipientError: '应用接口地址被拒绝：协议 ftp 不受支持', keyReady: true });
    assert.ok(badEp.segments.find((/** @type {any} */ s) => s.k === '数据去向').v.includes('不会发送'), '非法端点：数据去向条明确不会发送');
    assert.ok(badEp.reason.includes('被拒绝') && badEp.reason.includes('ftp'), '非法端点原因可见');
    const chipGw = VM.appModeChipView({ enabled: true, on: true, recipient: '自定义端点 https://evil.api.deepseek.com', recipientOfficial: false });
    assert.equal(chipGw.state, 'gateway', '子域伪装（自定义端点）→ chip=gateway，不标官方');
    const chipOff = VM.appModeChipView({ enabled: true, on: true, recipient: 'DeepSeek 应用接口（https://api.deepseek.com）', recipientOfficial: true });
    assert.equal(chipOff.state, 'official', '官方 origin → chip=official');
    assert.ok(chipOff.detail.includes('https://api.deepseek.com'), 'chip 说明显示实际 origin');
    ok('④ 数据去向条/chip：实际 origin 展示、官方精确判定、非法端点告警');
  }
  {
    // 附件文案：按钮 title/aria + 数据去向条 hint 含 Files 生命周期
    assert.ok(/应用模式：图片经 Files API 上传，默认 1 小时过期，对话结束后自动删除/.test(appSrc), 'app.js 按钮 title 含完整 Files 生命周期文案');
    assert.ok(/添加附件（应用模式：文本随消息发送；图片经 Files API 上传，默认 1 小时过期，对话结束后自动删除）/.test(appSrc), 'attach aria-label 同步 Files 生命周期');
    assert.ok(/id="appSearchBtn"[^>]*aria-label="[^"]*图片经 Files API 上传，默认 1 小时过期，对话结束后自动删除/.test(html), '#appSearchBtn aria-label 含 Files 生命周期');
    const on = VM.appDestView({ enabled: true, on: true, keyReady: true });
    assert.ok(on.attachHint.includes('文本附件') && on.attachHint.includes('Files API') && on.attachHint.includes('1 小时') && on.attachHint.includes('自动删除'), '数据去向条附件提示说明 Files 生命周期');
    assert.equal(VM.appModeAttachmentGate([{ type: 'image', name: 'p.png' }]).ok, true, 'UI 闸门允许图片');
    assert.ok(/appModeAttachmentGate\(attachments\)/.test(appSrc), 'send() 仍调用 appModeAttachmentGate（闸门保留但不拦图）');
    ok('④ 附件文案：按钮 title/aria、#appSearchBtn aria、数据去向条 hint 均含 Files 生命周期');
  }
  {
    // v0.16.0（U-IMG）：前端文档入口 / 前后端上限同源 / 服务端闸门与 vision 指引接线
    assert.ok(/id="fileInput"[^>]*accept="[^"]*\.pdf[^"]*\.docx[^"]*\.pptx/.test(html), '#fileInput accept 必须允许 PDF/Word/PPT');
    assert.ok(appSrc.includes("const MAX_DOC_BYTES=20*1024*1024;") && appSrc.includes("const MAX_ATTACHMENTS_DATAURL=36*1024*1024;"), '前端文档上限与服务端 MAX_WEB_DOCUMENT_BYTES / MAX_WEB_ATTACHMENTS_DATAURL 一致');
    assert.ok(appSrc.includes("const item={type:'document',name:f.name,dataUrl:'',pending:true};"), '前端文档附件走 dataURL 读取并标记 type=document');
    assert.ok(appSrc.includes("PDF/Word/PPT 文档仅支持应用模式"), '前端选择文档时未开应用模式要给出提示');
    assert.ok(appSrc.includes("非图片文档（PDF/Word/PPT）仅支持应用模式"), 'send() 对文档必须保留应用模式闸门（不静默丢）');
    assert.ok(serverSrc.includes('documentAppModeGate(body.attachments, body.appMode === true)'), 'server.js 必须用文档闸门拒绝普通 Agent 模式的非图片文档');
    assert.ok(serverSrc.includes('attachmentErrorWithVisionHint(built.error, cfg, modelName)'), 'server.js 必须用真实模型发现给图片拒绝补充 vision 模型指引');
    assert.ok(serverSrc.includes('async function attachmentErrorWithVisionHint('), 'server.js 必须定义 vision 模型指引辅助（从 availableModels + resolveVisionSupport 取真实模型）');
    ok('④ v0.16.0 文档入口：accept/前端上限/应用模式提示/服务端文档闸门/vision 模型提示接线');
  }
} finally {
  globalThis.fetch = originalFetch;
  if (savedEnv.MINGDAO_HOME === undefined) delete process.env.MINGDAO_HOME; else process.env.MINGDAO_HOME = savedEnv.MINGDAO_HOME;
  if (savedEnv.MINGDAO_APP_BASEURL === undefined) delete process.env.MINGDAO_APP_BASEURL; else process.env.MINGDAO_APP_BASEURL = savedEnv.MINGDAO_APP_BASEURL;
  if (savedEnv.DEEPSEEK_API_KEY === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = savedEnv.DEEPSEEK_API_KEY;
  if (savedEnv.MINGDAO_API_KEY === undefined) delete process.env.MINGDAO_API_KEY; else process.env.MINGDAO_API_KEY = savedEnv.MINGDAO_API_KEY;
}

console.log(`\n✅ test/web-app-files.js：${passed} 组 / 全部通过（Web Files 图片 + 文档生命周期 + hasFiles beta 头 + vision 指引 + 应用模式设置补齐）`);
process.exit(0);
