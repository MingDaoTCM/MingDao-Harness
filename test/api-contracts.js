// API 域契约测试（Phase C C1）：按域验证路由契约——路径/方法/状态码/关键字段。
// 离线可跑：keyless 启动 + 空临时 home；网络相关域（skill-library 注册表、sync 远端）验证
// 其错误路径与结构契约，不依赖真实外网。
// 运行：node test/api-contracts.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-contract-'));
process.env.MINGDAO_HOME = home;

let passed = 0;
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ 契约[${name}]`);
};

const { runWebServer } = await import(pathToFileURL(path.join(srcDir, 'web', 'server.js')).href);
const { saveConfig } = await import(pathToFileURL(path.join(srcDir, 'config.js')).href);
saveConfig({ provider: 'deepseek', model: 'deepseek-v4-flash', permission: 'ask', sandbox: 'off', contextBudget: 128000 });
// v0.6.19（§3.76）：端口交给内核分配（listen(0)），禁止写死——固定端口在 CI 并发时 EADDRINUSE。
const srv = await runWebServer({ host: '127.0.0.1', port: 0, authToken: null });
// runWebServer 已 await listen 成功才 resolve；仅防御性等待（早期版本语义）
if (!srv.listening) await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const get = async (p, opts) => {
  const res = await fetch(base + p, opts);
  const j = await res.json().catch(() => ({}));
  return { status: res.status, j };
};
const post = async (p, body, opts) => {
  const res = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...opts });
  const j = await res.json().catch(() => ({}));
  return { status: res.status, j };
};

// —— 静态壳域（orchestrator 内嵌） ——
{
  const html = await (await fetch(base + '/')).text();
  assert.ok(html.includes('MingDao'), '首页 HTML 应可加载');
  const appjs = await (await fetch(base + '/app.js')).text();
  assert.ok(appjs.includes('renderDashboard') && appjs.includes('pkList'), 'SPA JS 应完整');
  // v0.2.8 C2：ES Modules 拆分后，工具/常量模块应可独立加载
  const utiljs = await (await fetch(base + '/util.js')).text();
  assert.ok(utiljs.includes('renderMarkdown') && utiljs.includes('esc'), 'util.js 应伺服 Markdown/转义工具');
  const constjs = await (await fetch(base + '/constants.js')).text();
  assert.ok(constjs.includes('MAX_IMAGE_BYTES') && constjs.includes('MAX_CONCURRENT'), 'constants.js 应伺服共享常量');
  const mf = await (await fetch(base + '/manifest.webmanifest')).json();
  assert.equal(mf.name, 'MingDao Harness', 'PWA manifest 正确');
  const sw = await (await fetch(base + '/sw.js')).text();
  assert.ok(sw.includes('mingdao-v5'), 'ServiceWorker 缓存版本正确');
  const icon = await fetch(base + '/icon-192.png');
  assert.equal(icon.status, 200, '图标应 200');
  const notfound = await get('/api/nope');
  assert.equal(notfound.status, 404, '未知 API 应 404');
  ok('static：壳资源 + 404 兜底');
}

// —— config 域 ——
{
  const st = await get('/api/state');
  assert.equal(st.status, 200);
  assert.ok(st.j.ok === true && Array.isArray(st.j.models) && Array.isArray(st.j.sessions), '/api/state 结构');
  assert.equal(st.j.keyReady, false, '无 Key 时 keyReady=false');
  assert.ok(Array.isArray(st.j.permissions) && ['ask', 'auto', 'readonly'].every((x) => st.j.permissions.includes(x)), '权限模式枚举');
  assert.ok(st.j.reasoning && typeof st.j.reasoning.supported === 'boolean' && Array.isArray(st.j.reasoning.options) && typeof st.j.reasoning.effort === 'string', '/api/state reasoning 字段');
  const badReasoning = await post('/api/config', { reasoningEffort: 'nope' });
  assert.equal(badReasoning.status, 400, '非法思考强度应 400');
  // 按模型独立：合法档位写当前模型（reasoningByModel），/api/state 回读一致
  const okReasoning = await post('/api/config', { reasoningEffort: 'low' });
  assert.equal(okReasoning.status, 200, '合法思考强度应 200');
  assert.equal(okReasoning.j.reasoningEffort, 'low', '响应回显按模型档位');
  const st2 = await get('/api/state');
  assert.equal(st2.j.reasoning.effort, 'low', '思考强度按当前模型持久化并回读');
  const mc = await get('/api/models-config');
  assert.ok(Array.isArray(mc.j.providers) && mc.j.providers.length >= 2 && Array.isArray(mc.j.customModels), '/api/models-config 结构');
  assert.ok(mc.j.providers.every((p) => p.name && p.label && p.keyState), '服务商条目字段完整');
  const badModel = await post('/api/config', { model: 'no-such-model-xyz' });
  assert.equal(badModel.status, 400, '无 Key 模型切换应 400');
  const badPerm = await post('/api/config', { permission: 'nope' });
  assert.equal(badPerm.status, 400, '非法权限模式应 400');
  const badCustom = await post('/api/models-config', { action: 'addCustom', name: 'bad name!', baseUrl: 'http://x' });
  assert.equal(badCustom.status, 400, '非法自定义模型名应 400');
  const badAction = await post('/api/models-config', { action: 'nope' });
  assert.equal(badAction.status, 400, '未知操作应 400');
  // v0.3.2：分层超时 round-trip（firstTokenMs/streamIdleMs/totalMs 秒→毫秒落盘，GET 回读）
  const setTo = await post('/api/config', { timeout: { firstTokenMs: 900000, streamIdleMs: 60000, totalMs: 3600000 } });
  assert.equal(setTo.status, 200, '设置分层超时应 200');
  const toState = await get('/api/state');
  assert.ok(toState.j.timeout && toState.j.timeout.firstTokenMs === 900000 && toState.j.timeout.streamIdleMs === 60000 && toState.j.timeout.totalMs === 3600000, '分层超时应落盘并回读');
  // 清理：删除超时覆盖，恢复自适应默认
  await post('/api/config', { timeout: { firstTokenMs: null, streamIdleMs: null, totalMs: null } });
  const toCleared = await get('/api/state');
  assert.ok(!(toCleared.j.timeout && Object.keys(toCleared.j.timeout).length), '超时覆盖删除后回退自适应');
  // v0.4.0：Agent Preset 列表契约。
  // v0.6.16（负责人产品决策）：**删除内置「只读代码审计」预设**。负责人的原话：
  //   "代码审计只是他作为一项较大型较长的任务对 MDH 进行的**测试**；发行版面向**普通大众**，
  //    不是某种任务的定制——用户可能执行不同任务、不一定用本地模型、也不一定用来审计代码。"
  // 因此内置预设**只保留 local-model**，它的定位是：**只提供参数类默认值——不携带人格、
  // 不限制工具、不涉及权限**。需要"只读"的用户请自行组合**权限档**（readonly）与**工具白名单**
  // （tools），而不是靠内置预设。`local-audit` 老名字仍以**别名**指向 local-model（改名兼容但不静默）；
  // `readonly-audit` 必须已不存在（加载为空、且不设别名——删除就是删除）。
  const presets = await get('/api/presets');
  assert.equal(presets.status, 200, '/api/presets 应 200');
  assert.ok(presets.j.ok && Array.isArray(presets.j.presets), '/api/presets 结构');
  const builtin = presets.j.presets.filter((/** @type {any} */ p) => p.source === 'builtin');
  const builtinNames = builtin.map((/** @type {any} */ p) => p.name).sort();
  assert.deepEqual(builtinNames, ['local-model'], '内置预设只应有 local-model（发行版不做任务定制：只读代码审计预设已删除）');
  assert.ok(!presets.j.presets.some((/** @type {any} */ p) => p.name === 'readonly-audit'), '内置 readonly-audit 必须已不存在（加载应为空）');
  const lm = presets.j.presets.find((/** @type {any} */ p) => p.name === 'local-model');
  assert.ok(lm, '内置 local-model 应列出');
  // 内置预设不得携带**任何**权限字段：`permission` 是覆盖语义（会沉默压过用户在界面上选的档），
  // `recommendedPermission` 是权限偏好暗示——发行版的内置预设两者都不用，权限选择权完全在用户。
  assert.ok(!('permission' in lm), '内置预设不得带 permission 字段（覆盖语义，只会造成"沉默覆盖用户权限选择"）');
  assert.ok(!('recommendedPermission' in lm), '内置预设不得带 recommendedPermission 字段：本地模型预设不得携带权限建议——它只是参数预设，不该替用户表达权限偏好');
  assert.ok(!('systemPrompt' in lm), '本地模型预设不得携带审计人格（负责人原话：本地模型只是代替云模型 API，功能一样，不是审计专用）');
  assert.ok(!('tools' in lm), '本地模型预设不得限制工具白名单（那会让本地模型"功能不一致"）');
  // 上面这条"权限字段纪律"对**每一个**内置预设都必须成立（现在只有 local-model；将来新增内置预设时由这里兜底）。
  for (const p of builtin) {
    assert.ok(!('permission' in p), `内置预设不得带 permission 字段：${p.name}`);
    assert.ok(!('recommendedPermission' in p), `内置预设不得带 recommendedPermission 字段：${p.name}`);
  }
  // 参数（maxRounds/maxOutputTokens/contextBudget）不在 /api/presets 的透出字段里——直接读**随包分发的那份文件**，
  // 钉住"这个名字下的内容确实是保守参数"（只透出 name/label 的空壳预设会在这里红）。
  const lmFile = JSON.parse(fs.readFileSync(path.join(root, 'presets', 'local-model.json'), 'utf8'));
  assert.ok(Number(lmFile.maxRounds) > 0 && Number(lmFile.maxOutputTokens) > 0 && Number(lmFile.contextBudget) > 0,
    `本地模型预设必须真的带上"让本地模型跑得动"的参数（maxRounds/maxOutputTokens/contextBudget），实际：${JSON.stringify(lmFile)}`);
  assert.ok(Array.isArray(lm.aliases) && lm.aliases.includes('local-audit'), '老名字 local-audit 必须以**别名**形式写在新预设上（不得静默消失：下游与测试都引用过它）');
  // 别名解析（HTTP 层已透出 aliases，这里再钉内核行为）：老名字 local-audit → local-model，
  // 且返回值带 `aliasedFrom`（WebUI banner/日志据此告诉用户"已更名"，改名兼容但不静默）。
  const presetsMod = await import(pathToFileURL(path.join(srcDir, 'presets.js')).href);
  const viaAlias = presetsMod.loadPreset(null, 'local-audit');
  assert.ok(viaAlias && viaAlias.name === 'local-model', `老名字 local-audit 必须解析到 local-model，实际：${viaAlias && viaAlias.name}`);
  assert.equal(viaAlias.aliasedFrom, 'local-audit', '别名调用必须留下"从哪个老名字来的"标记（改名兼容但不静默）');
  // readonly-audit 必须已删除：同名预设加载为空，且**不设别名**（不得悄悄指到别的预设）。
  assert.equal(presetsMod.loadPreset(null, 'readonly-audit'), null, 'readonly-audit 必须已不存在：加载应为空（内置只读代码审计预设已删除）');
  assert.equal(presetsMod.canonicalPresetName('readonly-audit'), 'readonly-audit', 'readonly-audit 不得有别名（删除就是删除，不悄悄指到别的预设）');
  assert.ok(!fs.existsSync(path.join(root, 'presets', 'readonly-audit.json')), 'presets/readonly-audit.json 必须已删除（随包分发目录里不得再有它）');
  // 字段支持保留：第三方预设仍可声明 recommendedPermission（仍是"建议"，不参与判定、不改档）；
  // **内置预设不使用它**（避免任何形式的权限覆盖/偏好暗示）。这条防"顺手把字段从白名单里删掉"。
  assert.ok(presetsMod.validatePreset({ name: 'third-party-demo', recommendedPermission: 'readonly' }).ok, '第三方预设声明 recommendedPermission 仍应被接受（字段支持保留，只是内置预设不使用）');
  // 列表本身的结构契约（放在上面三条之后：内置预设缺失时先报"应列出"，而不是"列表为空"）
  assert.ok(presets.j.presets.length >= 1, '/api/presets 至少列出一个预设');
  assert.ok(presets.j.presets.every((/** @type {any} */ p) => p.name && p.label && p.source), '预设条目字段完整');
  ok('config：state/config/models-config/presets 契约（含 v0.3.2 分层超时 + v0.4.0 预设 + v0.6.14/16 内置预设不涉及权限（不覆盖、不建议）+ v0.6.16 内置只留 local-model、readonly-audit 已删除、local-audit 走别名）');
}

// —— sessions 域 ——
{
  const ls = await get('/api/sessions');
  assert.ok(ls.j.ok && Array.isArray(ls.j.sessions), '/api/sessions 结构');
  const miss = await get('/api/session?file=no-such-session.json');
  assert.equal(miss.status, 404, '不存在会话应 404');
  const noFile = await get('/api/session');
  assert.equal(noFile.status, 400, '缺 file 应 400');
  // S-01（v0.12.6）：delete/rename 统一先走 resolveSessionFile（只接受 sessions 下 .jsonl 普通文件）。
  // 旧断言用 'no-such.json' 测 404 只是「basename 后恰好不存在」；现在非 .jsonl 名先被 400 拒绝。
  const del = await post('/api/session', { action: 'delete', file: 'no-such.jsonl' });
  assert.equal(del.status, 404, '删除不存在会话应 404（合法 .jsonl 名但不存在）');
  const delBadName = await post('/api/session', { action: 'delete', file: 'no-such.json' });
  assert.equal(delBadName.status, 400, '非 .jsonl 的 file 名应 400');
  // 未知 action：先解析会话（合法存在的 .jsonl）→ 400「未知操作」，且会话不得被误改/误删。
  fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(home, 'sessions', 'contract-action.jsonl'), JSON.stringify({ role: 'user', content: '契约测试' }) + '\n', { mode: 0o600 });
  const badAct = await post('/api/session', { action: 'nope', file: 'contract-action.jsonl' });
  assert.equal(badAct.status, 400, '未知操作应 400');
  assert.ok(fs.existsSync(path.join(home, 'sessions', 'contract-action.jsonl')), '未知操作不得改动/删除会话');
  // 真正致命的输入（. = sessions、.. = MINGDAO_HOME）：解析阶段就 400，且 home/sessions 必须仍在。
  for (const evil of ['.', '..', '../credentials.json']) {
    const r = await post('/api/session', { action: 'delete', file: evil });
    assert.equal(r.status, 400, `delete file=${JSON.stringify(evil)} 应 400`);
  }
  assert.ok(fs.existsSync(home) && fs.existsSync(path.join(home, 'sessions')), '路径穿越不得删除 home/sessions');
  const finNoFile = await post('/api/session-finalize', {});
  assert.equal(finNoFile.status, 400, 'finalize 缺 file 应 400');
  const draft = await post('/api/draft', { file: 's1', text: '草稿内容' });
  assert.equal(draft.status, 200);
  const dg = await get('/api/draft?file=s1');
  assert.equal(dg.j.text, '草稿内容', '草稿写入即读');
  const dg2 = await get('/api/draft?file=s1');
  assert.equal(dg2.j.text, '', '草稿读取即清除');
  ok('sessions：sessions/session/draft 契约');
}

// —— skills 域 ——
{
  const sk = await get('/api/skills');
  assert.ok(sk.j.ok && Array.isArray(sk.j.skills), '/api/skills 结构');
  const lib = await get('/api/skill-library');
  assert.ok(lib.j.ok && Array.isArray(lib.j.library) && lib.j.library.length >= 20, '技能库 20+');
  assert.ok(lib.j.library.every((s) => s.name && s.description), '技能条目字段');
  const badInstall = await post('/api/skills', { action: 'install', name: 'no-such-skill-xyz' });
  assert.equal(badInstall.status, 400, '未知技能安装应 400');
  const presets = await get('/api/mcp-presets');
  assert.ok(presets.j.ok && Array.isArray(presets.j.presets) && presets.j.presets.length > 0, 'MCP 预设非空');
  ok('skills：skills/skill-library/mcp-presets 契约');
}

// —— schedule 域 ——
{
  const sch = await get('/api/schedule');
  assert.ok(sch.j.ok && Array.isArray(sch.j.jobs), '/api/schedule 结构');
  const add = await post('/api/schedule', { action: 'add', question: '契约测试任务', every: '1h' });
  assert.equal(add.status, 200, add.j.error || '');
  assert.ok(add.j.id, 'add 应返回 id');
  const pause = await post('/api/schedule', { action: 'pause', id: add.j.id });
  assert.equal(pause.status, 200);
  const badAdd = await post('/api/schedule', { action: 'add', question: '' });
  assert.equal(badAdd.status, 400, '空任务应 400');
  const rm = await post('/api/schedule', { action: 'remove', id: add.j.id });
  assert.equal(rm.status, 200);
  const tasks = await get('/api/tasks');
  assert.ok(tasks.j.ok && Array.isArray(tasks.j.tasks) && Array.isArray(tasks.j.background) && typeof tasks.j.maxConcurrent === 'number', '/api/tasks 结构');
  ok('schedule：schedule/tasks 契约');
}

// —— sync 域 ——
{
  const st = await get('/api/sync');
  assert.ok(st.j.ok === true && st.j.loggedIn === false, '未登录状态结构');
  const badUrl = await post('/api/sync', { action: 'login', url: 'http://127.0.0.1:1', username: 'u', password: 'p' });
  assert.equal(badUrl.status, 400, '私网同步端点应被 SSRF 拦截');
  const badAct = await post('/api/sync', { action: 'nope' });
  assert.equal(badAct.status, 400, '未知操作应 400');
  const conflicts = await get('/api/sync-conflicts');
  assert.ok(conflicts.j.ok && Array.isArray(conflicts.j.conflicts), '/api/sync-conflicts 结构');
  ok('sync：sync 状态/SSRF/冲突契约');
}

// —— workspace 域 ——
{
  const ws = await get('/api/workspaces');
  assert.ok(ws.j.ok && Array.isArray(ws.j.workspaces) && ws.j.cwd, '/api/workspaces 结构');
  const add = await post('/api/workspaces', { action: 'add', name: '契约空间', dir: path.join(home, 'ws1') });
  assert.equal(add.status, 200, add.j.error || '');
  const dup = await post('/api/workspaces', { action: 'add', name: '契约空间', dir: path.join(home, 'ws2') });
  assert.equal(dup.status, 200, '重名登记 = 更新目录（200）');
  // v0.6.3（P0-3）：返回 realpath 归一化后的规范路径（围栏按真实路径判定，返回同口径）
  assert.equal(path.resolve(dup.j.dir), fs.realpathSync(path.join(home, 'ws2')), '重名后目录应更新（规范路径）');
  const badName = await post('/api/workspaces', { action: 'add', name: 'a/b', dir: path.join(home, 'ws3') });
  assert.equal(badName.status, 400, '含路径分隔符的名称应 400');
  const rel = await get('/api/fs-browse?dir=relative/path');
  assert.equal(rel.status, 400, '相对路径应 400');
  const outside = await get('/api/fs-browse?dir=/etc');
  assert.equal(outside.status, 403, '越界目录应 403');
  // 评估 6.1 回归（v0.4.3）：.. 段穿越——未规范化前 /home/u/../../etc 能通过 startsWith 前缀比较、
  // stat 却解析到 /etc；修复后先 path.resolve 再比较，应 403。
  const traversal = await get('/api/fs-browse?dir=' + encodeURIComponent(path.join(os.homedir(), '..', '..', 'etc')));
  assert.equal(traversal.status, 403, '.. 段穿越应 403（先 resolve 后比较）');
  // 浏览根各平台不同（Windows 收紧为 桌面/文档/下载，家目录本身不在根内）——
  // 用服务器工作目录（恒为合法根）做正向用例
  const wsRoot = (await get('/api/workspaces')).j.cwd;
  const browse = await get('/api/fs-browse?dir=' + encodeURIComponent(wsRoot));
  assert.ok(browse.j.ok === true && Array.isArray(browse.j.entries), '工作目录浏览结构');
  ok('workspace：workspaces/fs-browse 契约');
}

// —— misc 域 ——
{
  const mem = await get('/api/memory');
  assert.ok(mem.j.ok === true, '/api/memory GET 结构');
  await post('/api/memory', { content: '偏好一\n偏好一\n偏好二' });
  const dedupe = await post('/api/memory', { action: 'dedupe' });
  assert.equal(dedupe.status, 200);
  assert.equal(dedupe.j.removed, 1, '去重应移除 1 行');
  const cache = await get('/api/cache-stats');
  assert.ok(cache.j.ok && cache.j.summary && cache.j.breakdown && Array.isArray(cache.j.recent), '/api/cache-stats 结构');
  assert.ok(cache.j.breakdown.byModel && cache.j.breakdown.byTool && Array.isArray(cache.j.breakdown.byDay), '分账维度结构（B3）');
  const perm = await post('/api/permission', { taskId: 'no-such-task', answer: 'allow' });
  assert.equal(perm.status, 409, '无挂起确认应 409');
  const abort = await post('/api/abort', {});
  assert.equal(abort.status, 200, 'abort 全量中断应 200');
  // body 上限（质检 A4 回归：此前 readBody 忽略 limit 参数，1MB 限制形同虚设）——
  // 普通 JSON 接口超 1MB 必须 413；chat 保留 40MB 通道（附件 base64）
  const big = 'x'.repeat(1024 * 1024 + 10);
  const over = await fetch(base + '/api/memory', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: big }) });
  assert.equal(over.status, 413, '普通接口 >1MB body 应 413（readBody limit 生效）');
  // chat 契约：POST 无 body 也应返回 SSE 错误事件而非挂起
  const chatRes = await fetch(base + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(chatRes.status, 200);
  assert.ok(String(chatRes.headers.get('content-type')).includes('text/event-stream'), 'chat 应返回 SSE');
  const chatBody = await chatRes.text();
  assert.ok(chatBody.includes('error') || chatBody.includes('data:'), 'SSE 事件流应有内容');
  ok('misc：memory/cache-stats/permission/abort/chat 契约');
}

await new Promise((r) => srv.close(r));
delete process.env.MINGDAO_HOME;
fs.rmSync(home, { recursive: true, force: true });
console.log(`\nAPI 域契约测试全部通过：${passed} 项 ✓`);
