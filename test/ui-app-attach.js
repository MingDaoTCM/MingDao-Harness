// v0.13.2 M-08：Web 应用模式附件回归套件。
//
// 审计 M-08：server.js 已用 buildUserContent 生成 built.content / built.persistText 并把 built 传给
// runAppModeChat，但应用模式首轮只用 userMessage 建消息 → 文本附件首轮看不到、落盘却含附件；
// 图片在应用模式没有 Files API 路径，也没有明确拒绝/提示。
//
// 覆盖（零网络；真实 runAppModeChat + 真实 appendMessages + 内存 SSE 假 fetch）：
//   ① 文本附件：首轮请求的 user 正文 = built.persistText（含附件内容）——真的进了应用请求；
//   ② 落盘与发送逐字一致（user 消息 == 请求里的 user 正文）+ assistant 落盘 + done.ok；
//   ③ 第二轮历史带回首轮附件内容（首轮/后续轮不再"第一问没看到、第二问突然看到"）；
//   ④ 无附件：行为不变（请求 user 正文 = 问题原文，不出现附件标记）；
//   ⑤ 图片（built.content 含 image_url）→ v0.14.0（M-11）起上传 Files API → document(file) 块随本轮
//      发送 → 结束后 DELETE；落盘仍是 persistText 字符串；上传失败/清理失败见 test/web-app-files.js；
//   ⑥ appModeUserText 纯函数：优先 persistText / 图片不拒绝 / 文本数组 / 旧调用方回退；
//   ⑦ UI 闸门 appModeAttachmentGate（图片放行并计数、文本放行）+ appDestView / 按钮 hint 文案（Files API）；
//   ⑧ app.js / app-mode-run.js 接线绊线（发送前闸门、首轮用 appUser.text、落盘同源）。
//
// 运行：node test/ui-app-attach.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const webDir = path.join(srcDir, 'web');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-app-attach-'));
const savedEnv = {
  MINGDAO_HOME: process.env.MINGDAO_HOME,
  MINGDAO_APP_BASEURL: process.env.MINGDAO_APP_BASEURL,
  MINGDAO_APP_LOCATION: process.env.MINGDAO_APP_LOCATION,
  DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
  MINGDAO_API_KEY: process.env.MINGDAO_API_KEY,
};
process.env.MINGDAO_HOME = home;
process.env.MINGDAO_APP_BASEURL = 'https://example.invalid/approot';
delete process.env.MINGDAO_APP_LOCATION;
process.env.DEEPSEEK_API_KEY = 'sk-attach-' + 'x'.repeat(24);
delete process.env.MINGDAO_API_KEY;
fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });

const A = await import(pathToFileURL(path.join(webDir, 'attachments.js')).href);
const W = await import(pathToFileURL(path.join(webDir, 'app-mode-run.js')).href);
const S = await import(pathToFileURL(path.join(srcDir, 'session.js')).href);
const VM = await import(pathToFileURL(path.join(webDir, 'viewmodel.js')).href);
const appSrc = fs.readFileSync(path.join(webDir, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ui-app-attach[${name}]`);
};

const FRAMES = [
  { type: 'message_start', message: { usage: { input_tokens: 12 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '已读附件' } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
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
/** @param {any[]} frames */
function stubFetch(frames) {
  captured = [];
  globalThis.fetch = async (/** @type {any} */ _url, /** @type {any} */ init) => {
    captured.push({ url: String(_url), body: JSON.parse(String(init?.body || '{}')) });
    return sseResponse(frames);
  };
  return () => { globalThis.fetch = originalFetch; };
}

const APP_CFG = {
  provider: 'deepseek',
  model: 'deepseek-flash',
  appApi: { enabled: true, model: 'deepseek-flash', title: false, readUrl: false, search: false, thinking: false, safetyLevel: 'high' },
};

/**
 * 跑一轮真实 runAppModeChat（假 SSE；真 appendMessages 落盘；上传/删除可注入）。
 * @param {{messages?: any[], built: any, userMessage: string, file: string, taskId: string, uploadAppFile?: any, deleteAppFile?: any}} p
 */
async function runRound(p) {
  const sent = [];
  const finished = [];
  const entry = { status: 'running', startedAt: Date.now() };
  await W.runAppModeChat({
    cfg: APP_CFG,
    body: { appMode: true },
    session: { messages: p.messages || [], file: p.file },
    built: p.built,
    userMessage: p.userMessage,
    home,
    taskId: p.taskId,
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
    chatFailure: (/** @type {any} */ message) => new Error(String(message || 'chat failure')),
    finishChat: (/** @type {any} */ cause) => finished.push(cause || null),
    uploadAppFile: p.uploadAppFile,
    deleteAppFile: p.deleteAppFile,
  });
  return { sent, finished, entry };
}

try {
  // =========================================================================
  // ① 文本附件：首轮请求真的带上附件正文（built.persistText），落盘与发送一致
  // =========================================================================
  {
    const question = '请总结附件';
    const fileBody = '附件正文：M-08-文本附件-唯一标记-9f3a';
    const built = A.buildUserContent(question, [{ type: 'text', name: 'note.md', content: fileBody }], false);
    assert.equal(built.error, undefined, '（前置）文本附件应能构造 built');
    assert.ok(built.persistText.includes(fileBody), '（前置）built.persistText 含附件正文');
    assert.ok(built.content.includes(fileBody), '（前置）built.content 含附件正文');

    const restore = stubFetch(FRAMES);
    const file = path.join(home, 'sessions', 'app-attach-text.jsonl');
    let round;
    try {
      round = await runRound({ built, userMessage: question, file, taskId: 'attach-1' });
    } finally {
      restore();
    }
    assert.equal(round.finished.length, 1, '一轮只收尾一次');
    assert.equal(round.finished[0], null, '文本附件回合成功（finishChat 无 cause）');
    const done = round.sent.find((/** @type {any} */ f) => f.type === 'done');
    assert.ok(done && done.ok === true, '文本附件回合必须发 done.ok:true');
    assert.equal(round.entry.status, 'done', 'entry.status=done');

    assert.equal(captured.length, 1, '成功回合只发 1 次应用接口请求');
    const req = captured[0].body;
    const reqUsers = req.messages.filter((/** @type {any} */ m) => m.role === 'user');
    assert.equal(reqUsers.length, 1, '首轮请求只有一条 user 消息');
    assert.equal(reqUsers[0].content, built.persistText, '首轮 user 正文必须 = built.persistText（文本附件随 built 进请求）');
    assert.ok(reqUsers[0].content.includes(fileBody), '首轮请求正文必须真的含附件内容（不是只发了问题原文）');
    assert.ok(reqUsers[0].content.includes('[文件：note.md]'), '请求正文保留附件文件名标记（与落盘一致）');

    // 落盘与发送逐字一致
    const loaded = S.loadSession(file).messages;
    assert.deepEqual(loaded.map((m) => m.role), ['user', 'assistant'], '落盘 user + assistant 两条');
    assert.equal(loaded[0].content, reqUsers[0].content, '落盘 user 内容必须与请求里的 user 正文逐字一致（M-08）');
    assert.equal(loaded[0].content, built.persistText, '落盘 user 内容 = built.persistText');
    const asst1 = Array.isArray(loaded[1].content)
      ? loaded[1].content.map((/** @type {any} */ b) => (b && typeof b.text === 'string' ? b.text : '')).join('')
      : String(loaded[1].content);
    assert.ok(asst1.includes('已读附件'), 'assistant 正文落盘（done 前已持久化）');
    ok('① 文本附件首轮：请求 user 正文 = built.persistText（含附件正文）');
    ok('② 落盘与发送逐字一致 + assistant 落盘 + done.ok');

    // ② 第二轮：历史带回首轮附件内容（首轮/后续轮一致）
    const restore2 = stubFetch(FRAMES);
    let round2;
    try {
      round2 = await runRound({ messages: loaded, built: { persistText: '第二轮问题' }, userMessage: '第二轮问题', file, taskId: 'attach-2' });
    } finally {
      restore2();
    }
    assert.equal(round2.finished[0], null, '第二轮也成功');
    const req2Users = captured[0].body.messages.filter((/** @type {any} */ m) => m.role === 'user');
    assert.equal(req2Users.length, 2, '第二轮请求历史里应有 2 条 user（首轮 + 本轮）');
    assert.ok(req2Users[0].content.includes(fileBody), '第二轮历史里的首轮 user 仍含附件正文（不再"第二问突然看到"的割裂）');
    assert.equal(req2Users[1].content, '第二轮问题', '第二轮本轮 user 正常');
    ok('③ 第二轮历史带回首轮附件正文（首轮/后续轮一致）');
  }

  // =========================================================================
  // ② 无附件：行为不变
  // =========================================================================
  {
    const question = '普通问题';
    const built = A.buildUserContent(question, [], false);
    assert.equal(built.persistText, question, '（前置）无附件 persistText=问题原文');
    const restore = stubFetch(FRAMES);
    const file = path.join(home, 'sessions', 'app-attach-none.jsonl');
    try {
      await runRound({ built, userMessage: question, file, taskId: 'attach-none' });
    } finally {
      restore();
    }
    const req = captured[0].body;
    const reqUser = req.messages.filter((/** @type {any} */ m) => m.role === 'user').pop();
    assert.equal(reqUser.content, question, '无附件：请求 user 正文与改动前一致（问题原文）');
    assert.equal(/\u005b文件：/.test(reqUser.content), false, '无附件：不出现附件标记');
    assert.equal(S.loadSession(file).messages[0].content, question, '无附件：落盘 user = 问题原文');
    ok('④ 无附件：请求/落盘与改动前一致（问题原文，无附件标记）');
  }

  // =========================================================================
  // ③ 图片（v0.14.0 M-11）：上传 Files → document 引用 → 结束清理；落盘仍是 persistText 字符串
  // =========================================================================
  {
    const png = 'data:image/png;base64,' + Buffer.from('fake-png-bytes').toString('base64');
    const built = A.buildUserContent('看图', [{ type: 'image', name: 'pic.png', dataUrl: png }], true);
    assert.ok(Array.isArray(built.content), '（前置）有图片时 built.content 是图文数组');
    assert.ok(built.content.some((/** @type {any} */ p) => p.type === 'image_url'), '（前置）含 image_url part');
    /** @type {any[]} */
    const uploads = [];
    /** @type {any[]} */
    const deletes = [];
    const restore = stubFetch(FRAMES);
    const file = path.join(home, 'sessions', 'app-attach-image.jsonl');
    let round;
    try {
      round = await runRound({
        built, userMessage: '看图', file, taskId: 'attach-image',
        uploadAppFile: async (/** @type {any} */ o) => { uploads.push(o); return { ok: true, fileId: 'file_img_1' }; },
        deleteAppFile: async (/** @type {any} */ o) => { deletes.push(o); return { ok: true }; },
      });
    } finally {
      restore();
    }
    assert.equal(uploads.length, 1, '图片附件必须上传 Files API（一次）');
    assert.equal(uploads[0].purpose, 'rich_layout_recognition', '图片 purpose = rich_layout_recognition（CLI 同口径）');
    assert.equal(uploads[0].mime, 'image/png', '上传 MIME 取图片 dataURL');
    assert.equal(uploads[0].filename, 'pic.png', '上传文件名保留原名');
    assert.equal(uploads[0].expiresAfterSeconds, 3600, '默认 1 小时过期');
    assert.equal(captured.length, 1, '上传成功后只发 1 次应用接口请求');
    const reqUser = captured[0].body.messages.filter((/** @type {any} */ m) => m.role === 'user').pop();
    assert.ok(Array.isArray(reqUser.content), '带图片的本轮 user content 是内容块数组');
    assert.deepEqual(reqUser.content[0], { type: 'text', text: built.persistText }, 'text 块 = persistText（含 [图片：name] 占位）');
    assert.deepEqual(reqUser.content[1], { type: 'document', source: { type: 'file', file_id: 'file_img_1' } }, '图片也必须用 document(file) 块引用（DS-16）');
    assert.equal(round.finished[0], null, '图片回合成功');
    assert.equal(round.entry.status, 'done', 'entry.status=done');
    assert.equal(deletes.length, 1, '结束后必须 DELETE 本轮上传的 Files');
    assert.equal(deletes[0].fileId, 'file_img_1', 'DELETE 带 file_id');
    const loaded = S.loadSession(file).messages;
    assert.equal(loaded[0].content, built.persistText, '落盘 user 仍是 persistText 字符串（不是数组）');
    ok('⑤ 图片附件：上传 Files → document(file) 引用 → 结束清理；落盘仍是 persistText 字符串');
  }

  // =========================================================================
  // ④ appModeUserText 纯函数
  // =========================================================================
  {
    const textBuilt = { content: '问题\n\n[文件 a]\n正文', persistText: '问题\n\n[文件 a]\n正文\n[文件：a]' };
    assert.deepEqual(W.appModeUserText(textBuilt, '问题'), { ok: true, text: textBuilt.persistText, error: '' },
      'appModeUserText 优先 built.persistText（与落盘一致）');
    const imgBuilt = { content: [{ type: 'text', text: '看图' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }], persistText: '看图 [图片：x]' };
    const img = W.appModeUserText(imgBuilt, '看图');
    assert.deepEqual(img, { ok: true, text: '看图 [图片：x]', error: '' }, '图片不再拒绝：正文仍取 persistText（上传后按 document 块引用）');
    assert.deepEqual(W.appModeUserText(null, '旧调用方'), W.appModeUserText(null, '旧调用方'), '纯函数幂等');
    assert.deepEqual(W.appModeUserText(null, '旧调用方'), { ok: true, text: '旧调用方', error: '' }, '无 built → 回退 userMessage（旧调用方不变）');
    assert.deepEqual(W.appModeUserText({ persistText: '' }, '回退'), { ok: true, text: '回退', error: '' }, '空 persistText → 回退 userMessage');
    assert.deepEqual(W.appModeUserText({ content: '纯文本 content' }, '其它'), { ok: true, text: '纯文本 content', error: '' }, '只有 content 字符串时用 content');
    assert.equal(W.appModeUserText({ content: [{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }] }, '').text, 'A\n\nB', '无图片的文本 part 数组可拼接');
    assert.equal(W.appModeUserText({ content: [{ type: 'input_image', image_url: 'x' }] }, '').ok, true, 'input_image 也不拒绝（由 app-files 的 dataURL 校验兜底）');
    ok('⑥ appModeUserText：persistText 优先 / 图片不拒绝（Files 接力）/ 文本数组 / 旧调用方回退');
  }

  // =========================================================================
  // ⑤ UI 闸门：图片放行并计数（经 Files 上传）；文本附件放行；提示文案说明 Files 生命周期
  // =========================================================================
  {
    const gText = VM.appModeAttachmentGate([{ type: 'text', name: 'a.txt', content: 'x' }]);
    assert.equal(gText.ok, true, '纯文本附件 → UI 放行（随消息发送）');
    assert.equal(gText.texts, 1, '文本附件计数 1');
    const gImg = VM.appModeAttachmentGate([{ type: 'image', name: 'p.png', dataUrl: 'data:image/png;base64,AA' }, { type: 'text', name: 'a.txt', content: 'x' }]);
    assert.equal(gImg.ok, true, '含图片 → UI 放行（服务端上传 Files）');
    assert.equal(gImg.images, 1, '图片计数 1');
    assert.equal(gImg.texts, 1, '文本计数 1');
    assert.equal(gImg.error, '', '不再产生「不支持」错误');
    assert.equal(VM.appModeAttachmentGate([]).ok, true, '无附件放行');
    assert.equal(VM.appModeAttachmentGate(null).ok, true, 'null 附件安全放行');
    const on = VM.appDestView({ enabled: true, on: true, model: 'deepseek-flash', keyReady: true });
    assert.ok(on.attachHint.includes('文本附件') && on.attachHint.includes('Files API') && on.attachHint.includes('1 小时') && on.attachHint.includes('自动删除'), '数据去向条：文本随发 / 图片经 Files 上传（1 小时过期、自动删除）');
    assert.equal(VM.appDestView({ enabled: true, on: false, keyReady: true }).attachHint, '', '本轮关：不显示应用模式附件限制');
    ok('⑦ UI 闸门：文本/图片均放行（图片计数）/ appDestView 提示说明 Files API 生命周期');
  }

  // =========================================================================
  // ⑥ 接线绊线（app-mode-run.js + app.js + index.html）
  // =========================================================================
  {
    const runSrc = fs.readFileSync(path.join(webDir, 'app-mode-run.js'), 'utf8');
    assert.ok(/const appUser = appModeUserText\(built, userMessage\);/.test(runSrc), 'runAppModeChat 必须调 appModeUserText(built, userMessage)');
    assert.ok(/const currentUserContent = appUserContent\(appUser\.text, documentBlocks\);/.test(runSrc), '本轮 user content 由 appUser.text + document 块拼成');
    assert.ok(/buildAppMessages\(session\.messages, currentUserContent, \{ maxTurns \}\)/.test(runSrc), 'buildAppMessages 必须用 currentUserContent（不是 userMessage）');
    assert.ok(/const persistUser = \{ role: 'user', content: appUser\.text \};/.test(runSrc), '落盘 user 必须用同一 appUser.text（发送与落盘同源）');
    assert.ok(/send\(\{ type: 'error', message: appUser\.error \}\)/.test(runSrc), '图片拒绝必须发 error 帧');
    assert.ok(/if \(!appUser\.ok\)/.test(runSrc), 'appModeUserText 失败必须提前返回');

    const gateSrc = appSrc.slice(appSrc.indexOf('const appModeOn=!!$(\'#appSearchBtn\')'), appSrc.indexOf('const sentAttachments=attachments;'));
    assert.ok(/const appModeOn=!!\$\('#appSearchBtn'\)\?\.classList\.contains\('on'\);/.test(gateSrc), 'send() 要先算出本轮是否应用模式');
    assert.ok(/const attachGate=appModeAttachmentGate\(attachments\);/.test(gateSrc), 'send() 必须调 appModeAttachmentGate(attachments)');
    assert.ok(/if\(!attachGate\.ok\)\{ renderBanner\(\{text:'⚠ '\+attachGate\.error, warn:true\}\); return; \}/.test(gateSrc),
      '图片闸门必须在清空输入/附件之前 return（保留用户输入，移除图片即可继续）');
    assert.ok(appSrc.indexOf('if(!attachGate.ok)') < appSrc.indexOf('attachments=[]; renderAttachments();', appSrc.indexOf('const appModeOn=!!')), '闸门在 attachments 清空之前');
    assert.ok(/function applyAttachModeHint\(on\)\{[\s\S]{0,700}应用模式：图片经 Files API 上传，默认 1 小时过期，对话结束后自动删除/.test(appSrc),
      '附件按钮 title/aria 必须写清图片经 Files 上传、1 小时过期、自动删除');
    assert.ok(/应用模式：图片经 Files API 上传（默认保留 1 小时，对话结束后自动删除）/.test(appSrc),
      'fileInput change 必须提示图片经 Files 上传的生命周期');
    assert.ok(html.includes('id="fileInput"') && html.includes('id="appDestBar"'), '附件入口/去向条仍在 HTML 中');
    ok('⑧ 接线：server 用 appUser.text 建消息与落盘 / app.js 发送前闸门 + 提示文案');
  }

  // =========================================================================
  // ⑦ 首轮文本附件与 assistant 的数组 rawBlocks 落盘同时成立（不回归 C-1）
  // =========================================================================
  {
    const question = '继续总结';
    const body = '第二份附件-内容-body-77c1';
    const built = A.buildUserContent(question, [{ type: 'text', name: 'second.txt', content: body }], false);
    const restore = stubFetch(FRAMES);
    const file = path.join(home, 'sessions', 'app-attach-raw.jsonl');
    try {
      await runRound({ built, userMessage: question, file, taskId: 'attach-raw' });
    } finally {
      restore();
    }
    const loaded = S.loadSession(file).messages;
    assert.equal(loaded[0].content, captured[0].body.messages.filter((/** @type {any} */ m) => m.role === 'user').pop().content, '附件轮落盘 user = 请求 user');
    assert.ok(Array.isArray(loaded[1].content) ? loaded[1].content.some((/** @type {any} */ b) => b.type === 'text' && String(b.text).includes('已读附件')) : String(loaded[1].content).includes('已读附件'),
      'assistant 仍按 rawBlocks 数组落盘（C-1 不回归）');
    ok('⑨ 文本附件轮：user 发送=落盘，assistant rawBlocks 数组落盘不回归');
  }
} finally {
  // 还原环境（异常也不污染后续套件）。
  globalThis.fetch = originalFetch;
  if (savedEnv.MINGDAO_HOME === undefined) delete process.env.MINGDAO_HOME; else process.env.MINGDAO_HOME = savedEnv.MINGDAO_HOME;
  if (savedEnv.MINGDAO_APP_BASEURL === undefined) delete process.env.MINGDAO_APP_BASEURL; else process.env.MINGDAO_APP_BASEURL = savedEnv.MINGDAO_APP_BASEURL;
  if (savedEnv.MINGDAO_APP_LOCATION === undefined) delete process.env.MINGDAO_APP_LOCATION; else process.env.MINGDAO_APP_LOCATION = savedEnv.MINGDAO_APP_LOCATION;
  if (savedEnv.DEEPSEEK_API_KEY === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = savedEnv.DEEPSEEK_API_KEY;
  if (savedEnv.MINGDAO_API_KEY === undefined) delete process.env.MINGDAO_API_KEY; else process.env.MINGDAO_API_KEY = savedEnv.MINGDAO_API_KEY;
}

console.log(`\n✅ test/ui-app-attach.js：${passed} 组 / 全部通过`);
process.exit(0);
