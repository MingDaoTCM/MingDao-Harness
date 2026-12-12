// 编辑用户消息后重发：服务端**原子截断 + 可撤销恢复**的回归套件（UI v2 §13.1）。
//
// 前端交互（`docs/DESIGN-UI-v2.md` §13.1）：编辑某条用户消息 → 从该条起重跑，其后的对话与
// 工具结果被移除，10s 内可撤销。本套件钉住服务端那两个能力的契约与安全边界：
//
//   `POST /api/session/truncate` `{file, keep}` → `{ok, changed, kept, removed, backupId}`
//   `POST /api/session/restore`  `{file, backupId}` → `{ok, restored}`
//
// 要证明的事：
//   ① 落盘结果正确（保留前缀逐条一致、removed 准确、事件侧车与消息文件**对拍一致**——与
//      `scripts/event-parity.mjs` 同一判据：新格式日志 + replayToMessages + diffMessages）；
//   ② `keep` 的完整校验矩阵（0 ≤ keep ≤ length 的整数；越界/非整数/缺省都明确 4xx）；
//   ③ 恢复是**逐条一致**的往返，且备份**一次性**（成功即删，二次恢复 4xx）；
//   ④ `file` 的目录穿越/绝对路径/符号链接逃逸全部 4xx（且不跟随链接改写目标）；
//   ⑤ `backupId` 非法 / 不存在 / 跨 basename 全部 4xx（跨 basename 天然取不到）；
//   ⑥ 失败语义：备份/撤销目录不可用时**原会话一个字节不动**（不许"部分截断"）；
//   ⑦ 并发：两个 truncate 同时到达 → 严格串行，至少一个成功，最终消息数组与事件重放一致。
//
// 运行：node test/session-truncate.js（离线；真实 HTTP 服务 + 真实临时 MINGDAO_HOME）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeRealSymlink, LINK_UNSUPPORTED_NOTE } from './_link-support.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');

// 隔离 home：必须在 import 配置/服务器之前设好（runWebServer 用它 ensureHome）。
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-truncate-'));
const home = path.join(base, 'home');
const sessionsDir = path.join(home, 'sessions');
fs.mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
process.env.MINGDAO_HOME = home;
delete process.env.MINGDAO_EVENT_LOG;
delete process.env.MINGDAO_EVENT_SOURCE;

const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);
const E = await load('session-events.js');
const S = await load('session.js');
const { saveConfig } = await load('config.js');
const { runWebServer } = await load('web/server.js');
E.setEventLogEnabled(true); // 测试进程独立于服务进程的开关：两侧默认都要写事件侧车

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

saveConfig({ provider: 'deepseek', model: 'deepseek-v4-flash', permission: 'ask', sandbox: 'off', contextBudget: 128000 });

const srv = await runWebServer({ host: '127.0.0.1', port: 0, authToken: null });
if (!srv.listening) await new Promise((r) => srv.once('listening', r));
const baseUrl = `http://127.0.0.1:${srv.address().port}`;

/** POST JSON。 @param {string} p @param {any} body @returns {Promise<{status:number, body:any}>} */
async function post(p, body) {
  const res = await fetch(baseUrl + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  /** @type {any} */
  let j = {};
  try {
    j = await res.json();
  } catch {}
  return { status: res.status, body: j };
}
/** @param {string} file @param {any} keep */
const truncate = (file, keep) => post('/api/session/truncate', { file, keep });
/** @param {string} file @param {any} backupId */
const restore = (file, backupId) => post('/api/session/restore', { file, backupId });

/** 解析一个 JSONL 会话文件（坏行即断言失败：任何写入都不允许留下半截行）。 @param {string} file @returns {any[]} */
function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    out.push(JSON.parse(line));
  }
  return out;
}

/** 造一个会话（真实 appendMessages：主文件 + 事件侧车都写）。 @param {any[]} messages @returns {string} */
function newSession(messages) {
  const s = S.createSession(home);
  S.appendMessages(s.file, messages.map((m) => ({ ...m })));
  return s.file;
}

/** `.undo/` 里属于该会话名的备份文件。 @param {string} name @returns {string[]} */
function undoEntries(name) {
  const dir = path.join(sessionsDir, '.undo');
  try {
    return fs.readdirSync(dir).filter((f) => f.startsWith(`${name}.`));
  } catch {
    return [];
  }
}

/**
 * 事件侧车 ↔ 消息文件对拍（与 `scripts/event-parity.mjs` 同一判据）：
 * 新格式日志才可完整回溯；`replayToMessages` 的结果必须与 `.jsonl` **逐条等价**。
 * @param {string} file
 */
function parity(file) {
  const eventFile = E.eventFileFor(file);
  assert.equal(fs.existsSync(eventFile), true, `重写后必须存在事件侧车：${path.basename(eventFile)}`);
  const read = E.readEvents(eventFile);
  assert.equal(read.ok, true, `事件侧车必须可读：${read.error}`);
  const newFormat = read.events.some((ev) => ev.type === 'session.start' && Number(ev.data?.format) >= E.EVENT_LOG_FORMAT);
  assert.equal(newFormat, true, '事件侧车必须是新格式（带 session.start.format），否则不能完整回溯');
  const d = E.diffMessages(readJsonl(file), E.replayToMessages(read.events));
  assert.equal(d.ok, true, `事件重放必须与消息文件逐条一致：${d.reason}`);
  return read.events;
}

const USER_A = { role: 'user', content: '第一条用户消息' };
const ASST_A = { role: 'assistant', content: '第一条助手回复' };
const USER_B = { role: 'user', content: '第二条用户消息' };
const THREE = [USER_A, ASST_A, USER_B];

try {
  // =========================================================================
  // ① 正常截断：3 条 → keep 1，落盘 1 条、removed:2、backupId 有值、备份=原始内容
  // =========================================================================
  {
    const file = newSession(THREE);
    const name = path.basename(file);
    const before = readJsonl(file);
    assert.equal(before.length, 3, '夹具：会话应有 3 条消息');
    const eventBefore = fs.readFileSync(E.eventFileFor(file), 'utf8');

    const r = await truncate(name, 1);
    assert.equal(r.status, 200, `正常截断应 200：${JSON.stringify(r.body)}`);
    assert.equal(r.body.ok, true, '响应必须 ok:true');
    assert.equal(r.body.changed, true, '正常截断必须 changed:true');
    assert.equal(r.body.kept, 1, 'kept 必须是 1');
    assert.equal(r.body.removed, 2, 'removed 必须是 2');
    assert.match(String(r.body.backupId), /^\d{10,}$/, `backupId 必须是毫秒时间戳串，实际：${r.body.backupId}`);

    const after = readJsonl(file);
    assert.equal(after.length, 1, `落盘必须只剩 1 条，实际 ${after.length} 条`);
    assert.deepEqual(after, before.slice(0, 1), '保留的必须是原前 1 条（内容逐字一致）');

    const undoMain = path.join(sessionsDir, '.undo', `${name}.${r.body.backupId}.jsonl`);
    const undoEvent = path.join(sessionsDir, '.undo', `${name}.${r.body.backupId}.events.ndjson`);
    assert.equal(fs.existsSync(undoMain), true, '撤销备份主文件必须存在');
    assert.deepEqual(readJsonl(undoMain), before, '备份里必须是截断前的原始 3 条');
    assert.equal(fs.existsSync(undoEvent), true, '事件侧车也必须一并备份');
    assert.equal(fs.readFileSync(undoEvent, 'utf8'), eventBefore, '事件侧车备份必须与截断前逐字节一致');
    parity(file);
    ok('① 正常截断 3→1：落盘 1 条、removed:2、backupId 有值、备份=原始内容、事件侧车对拍一致');
  }

  // =========================================================================
  // ② keep=0：清空消息，但备份里仍保留原始 3 条（可完整撤销）
  // =========================================================================
  {
    const file = newSession(THREE);
    const name = path.basename(file);
    const before = readJsonl(file);
    const r = await truncate(name, 0);
    assert.equal(r.status, 200, `keep=0 应 200：${JSON.stringify(r.body)}`);
    assert.equal(r.body.changed, true, 'keep=0 必须 changed:true');
    assert.equal(r.body.kept, 0, 'kept 必须是 0');
    assert.equal(r.body.removed, 3, 'removed 必须是 3');
    assert.equal(readJsonl(file).length, 0, 'keep=0 后消息文件必须为空（0 行）');
    const undoMain = path.join(sessionsDir, '.undo', `${name}.${r.body.backupId}.jsonl`);
    assert.deepEqual(readJsonl(undoMain), before, 'keep=0 的备份仍必须是原始 3 条');
    parity(file);
    ok('② keep=0：消息全清、removed:3、备份保留原始 3 条');
  }

  // =========================================================================
  // ③ keep === messages.length：无操作（changed:false、文件字节不变、不产生备份）
  // =========================================================================
  {
    const file = newSession(THREE);
    const name = path.basename(file);
    const beforeBytes = fs.readFileSync(file);
    const r = await truncate(name, 3);
    assert.equal(r.status, 200, `keep=length 应 200：${JSON.stringify(r.body)}`);
    assert.equal(r.body.ok, true, '无操作也必须 ok:true');
    assert.equal(r.body.changed, false, 'keep=length 必须 changed:false');
    assert.equal(r.body.removed, 0, '无操作 removed 必须是 0');
    assert.equal(r.body.backupId, null, '无操作不得产生 backupId');
    assert.deepEqual(fs.readFileSync(file), beforeBytes, '无操作不得改动会话文件（逐字节一致）');
    assert.deepEqual(undoEntries(name), [], '无操作不得产生任何备份');
    ok('③ keep=length 无操作：changed:false、文件逐字节不变、无备份');
  }

  // =========================================================================
  // ④ keep 越界：负数 / > length 一律 400 且原样
  // =========================================================================
  {
    const file = newSession(THREE);
    const name = path.basename(file);
    const beforeBytes = fs.readFileSync(file);
    const neg = await truncate(name, -1);
    const big = await truncate(name, 4);
    for (const [label, r] of [['负数', neg], ['超上界', big]]) {
      assert.equal(r.status, 400, `keep ${label} 必须 400：${JSON.stringify(r.body)}`);
      assert.equal(r.body.ok, false, `keep ${label} 必须 ok:false`);
      assert.ok(typeof r.body.error === 'string' && r.body.error.length > 0, `keep ${label} 必须带可读原因`);
    }
    assert.deepEqual(fs.readFileSync(file), beforeBytes, '校验失败不得改动会话文件');
    ok('④ keep 越界（负数 / >length）：明确 400 + 原样');
  }

  // =========================================================================
  // ⑤ keep 非整数 / 缺省 / null：400（不把垃圾当 0 或 length）
  // =========================================================================
  {
    const file = newSession(THREE);
    const name = path.basename(file);
    const beforeBytes = fs.readFileSync(file);
    const cases = [
      ['小数', 1.5],
      ['字符串', '1'],
      ['null', null],
      ['缺省', undefined],
    ];
    for (const [label, keep] of cases) {
      const r = await truncate(name, keep);
      assert.equal(r.status, 400, `keep ${label} 必须 400：${JSON.stringify(r.body)}`);
      assert.equal(r.body.ok, false, `keep ${label} 必须 ok:false`);
    }
    assert.deepEqual(fs.readFileSync(file), beforeBytes, '非法 keep 不得改动会话文件');
    ok('⑤ keep 非整数/缺省/null：全部明确 400（不静默归一化）');
  }

  // =========================================================================
  // ⑥ file 目录穿越 / 绝对路径 / 非会话文件名：必须**明确 400**（纯文件名校验），
  //    不是「反正找不到所以 404」——否则 `../x.jsonl` 会被静默降级成「会话不存在」。
  // =========================================================================
  {
    const cases = ['../evil.jsonl', '../x.jsonl', 'a/b.jsonl', 'a\\b.jsonl', '/tmp/abs.jsonl', '..', '.', 'noext', 'x.events.ndjson'];
    for (const bad of cases) {
      const r = await truncate(bad, 0);
      assert.equal(r.status, 400, `file=${JSON.stringify(bad)} 必须是 400（纯文件名校验）`);
      assert.equal(r.body.ok, false, `file=${JSON.stringify(bad)} 必须 ok:false`);
    }
    ok('⑥ file 穿越/绝对路径/非 .jsonl/事件侧车名：全部明确 400');
  }

  // =========================================================================
  // ⑦ 符号链接逃逸：链接到会话目录外的文件 → 4xx，且绝不跟随改写目标
  // =========================================================================
  {
    const outside = path.join(base, 'outside-target.jsonl');
    const outsideContent = JSON.stringify({ role: 'user', content: 'OUTSIDE 不应被改写' }) + '\n';
    fs.writeFileSync(outside, outsideContent, { mode: 0o600 });
    const name = 'link-escape.jsonl';
    const linkPath = path.join(sessionsDir, name);
    if (!makeRealSymlink(outside, linkPath, 'file')) {
      ok(`⑦ 符号链接逃逸：${LINK_UNSUPPORTED_NOTE}，跳过本机用例`);
    } else {
      const r = await truncate(name, 0);
      assert.ok(r.status >= 400 && r.status < 500, `符号链接必须 4xx，实际 ${r.status}：${JSON.stringify(r.body)}`);
      assert.equal(r.body.ok, false, '符号链接必须 ok:false');
      assert.equal(fs.readFileSync(outside, 'utf8'), outsideContent, '链接目标一个字节都不得被改写（拒绝跟随）');
      fs.unlinkSync(linkPath);
      ok('⑦ 符号链接逃逸：4xx 且绝不跟随改写目标');
    }
  }

  // =========================================================================
  // ⑧ backupId 非法（形态不对）：400
  // =========================================================================
  {
    const file = newSession(THREE);
    const name = path.basename(file);
    const beforeBytes = fs.readFileSync(file);
    for (const bad of ['abc', '123', '', '../x', null, 1234567890123]) {
      const r = await restore(name, bad);
      assert.equal(r.status, 400, `backupId=${JSON.stringify(bad)} 必须 400：${JSON.stringify(r.body)}`);
      assert.equal(r.body.ok, false, `backupId=${JSON.stringify(bad)} 必须 ok:false`);
    }
    assert.deepEqual(fs.readFileSync(file), beforeBytes, '非法 backupId 不得改动会话文件');
    ok('⑧ backupId 非法（非毫秒时间戳串/数字/null/空）：400 + 原样');
  }

  // =========================================================================
  // ⑨ backupId 不存在（形态合法）：404 且原样
  // =========================================================================
  {
    const file = newSession(THREE);
    const name = path.basename(file);
    const beforeBytes = fs.readFileSync(file);
    const r = await restore(name, '1700000000000');
    assert.ok(r.status >= 400 && r.status < 500, `不存在的 backupId 必须 4xx，实际 ${r.status}：${JSON.stringify(r.body)}`);
    assert.equal(r.body.ok, false, '不存在的 backupId 必须 ok:false');
    assert.deepEqual(fs.readFileSync(file), beforeBytes, '恢复失败不得改动会话文件');
    ok('⑨ backupId 不存在：4xx + 原样');
  }

  // =========================================================================
  // ⑩ 跨 basename：A 的备份不能被用来恢复 B（且 A 自己的备份仍可用）
  // =========================================================================
  {
    const fileA = newSession(THREE);
    const nameA = path.basename(fileA);
    const fileB = newSession([USER_A, ASST_A]);
    const nameB = path.basename(fileB);
    const beforeB = readJsonl(fileB);
    const ra = await truncate(nameA, 1);
    assert.equal(ra.status, 200, `A 截断应成功：${JSON.stringify(ra.body)}`);
    const backupId = ra.body.backupId;
    const cross = await restore(nameB, backupId);
    assert.ok(cross.status >= 400 && cross.status < 500, `跨 basename 恢复必须 4xx，实际 ${cross.status}：${JSON.stringify(cross.body)}`);
    assert.deepEqual(readJsonl(fileB), beforeB, 'B 会话不得被 A 的备份改写');
    // A 的备份必须仍然可用（跨会话恢复尝试不能顺手删掉它）
    const own = await restore(nameA, backupId);
    assert.equal(own.status, 200, `A 自己的备份必须仍可恢复：${JSON.stringify(own.body)}`);
    assert.equal(own.body.restored, 3, 'A 恢复后必须是 3 条');
    ok('⑩ 跨 basename 恢复：4xx + B 原样 + A 的备份未被误删（仍可恢复）');
  }

  // =========================================================================
  // ⑪ 恢复往返：truncate → restore 后消息数与内容逐条一致、事件侧车对拍一致
  // =========================================================================
  {
    const file = newSession(THREE);
    const name = path.basename(file);
    const before = readJsonl(file);
    const rt = await truncate(name, 1);
    assert.equal(rt.status, 200, `截断应成功：${JSON.stringify(rt.body)}`);
    assert.equal(readJsonl(file).length, 1, '往返中间态：1 条');

    const r = await restore(name, rt.body.backupId);
    assert.equal(r.status, 200, `恢复应成功：${JSON.stringify(r.body)}`);
    assert.equal(r.body.ok, true, '恢复响应必须 ok:true');
    assert.equal(r.body.restored, 3, 'restored 必须是 3');

    const after = readJsonl(file);
    assert.equal(after.length, before.length, `恢复后消息数必须回到 ${before.length}`);
    assert.deepEqual(after, before, '恢复后每条消息（含 ts/字段顺序语义）必须与截断前逐条一致');
    parity(file);
    ok('⑪ 恢复往返：消息数与内容逐条一致、事件侧车对拍一致');
  }

  // =========================================================================
  // ⑫ 备份一次性：恢复成功后备份被删，二次恢复 4xx
  // =========================================================================
  {
    const file = newSession(THREE);
    const name = path.basename(file);
    const rt = await truncate(name, 2);
    const backupId = rt.body.backupId;
    const undoMain = path.join(sessionsDir, '.undo', `${name}.${backupId}.jsonl`);
    assert.equal(fs.existsSync(undoMain), true, '恢复前备份必须存在');
    const first = await restore(name, backupId);
    assert.equal(first.status, 200, `首次恢复应成功：${JSON.stringify(first.body)}`);
    assert.equal(fs.existsSync(undoMain), false, '恢复成功后备份主文件必须被删除（一次性）');
    const second = await restore(name, backupId);
    assert.ok(second.status >= 400 && second.status < 500, `二次恢复必须 4xx，实际 ${second.status}：${JSON.stringify(second.body)}`);
    ok('⑫ 备份一次性：首次恢复成功即删，二次恢复 4xx');
  }

  // =========================================================================
  // ⑬ 损坏/空备份：明确 4xx，绝不用空数组覆盖（否则清空用户历史）
  // =========================================================================
  {
    const file = newSession(THREE);
    const name = path.basename(file);
    const beforeBytes = fs.readFileSync(file);
    const undoDir = path.join(sessionsDir, '.undo');
    fs.mkdirSync(undoDir, { recursive: true, mode: 0o700 });
    const tsEmpty = '1700000000001';
    const tsBad = '1700000000002';
    fs.writeFileSync(path.join(undoDir, `${name}.${tsEmpty}.jsonl`), '');
    fs.writeFileSync(path.join(undoDir, `${name}.${tsBad}.jsonl`), '{"role":"user","content":"ok"}\n{"broken\n');
    for (const [label, id] of [['空备份', tsEmpty], ['坏行备份', tsBad]]) {
      const r = await restore(name, id);
      assert.ok(r.status >= 400 && r.status < 500, `${label} 必须 4xx，实际 ${r.status}：${JSON.stringify(r.body)}`);
      assert.equal(r.body.ok, false, `${label} 必须 ok:false`);
    }
    assert.deepEqual(fs.readFileSync(file), beforeBytes, '损坏备份不得改动会话文件');
    fs.unlinkSync(path.join(undoDir, `${name}.${tsEmpty}.jsonl`));
    fs.unlinkSync(path.join(undoDir, `${name}.${tsBad}.jsonl`));
    ok('⑬ 空备份/坏行备份：4xx + 绝不覆盖会话');
  }

  // =========================================================================
  // ⑭ 旧会话（无事件侧车）：截断/恢复都可用；rewriteSession 会补建侧车且对拍一致
  // =========================================================================
  {
    const name = 'legacy-no-events.jsonl';
    const file = path.join(sessionsDir, name);
    const before = THREE.map((m) => ({ ...m }));
    fs.writeFileSync(file, before.map((m) => JSON.stringify(m)).join('\n') + '\n', { mode: 0o600 });
    assert.equal(fs.existsSync(E.eventFileFor(file)), false, '夹具：旧会话没有事件侧车');

    const t = await truncate(name, 1);
    assert.equal(t.status, 200, `旧会话截断应成功：${JSON.stringify(t.body)}`);
    assert.equal(readJsonl(file).length, 1, '旧会话截断后 1 条');
    assert.deepEqual(
      undoEntries(name).filter((f) => f.endsWith('.jsonl')),
      [`${name}.${t.body.backupId}.jsonl`],
      '旧会话没有事件侧车 → 只备份主文件'
    );
    parity(file); // rewriteSession 会补建事件侧车（session.start + messages.replace）

    const r = await restore(name, t.body.backupId);
    assert.equal(r.status, 200, `旧会话恢复应成功：${JSON.stringify(r.body)}`);
    assert.deepEqual(readJsonl(file), before, '旧会话恢复后逐条一致');
    parity(file);
    ok('⑭ 旧会话无事件侧车：截断/恢复可用，侧车补建后仍对拍一致');
  }

  // =========================================================================
  // ⑮ 空会话：keep=0 是无操作；keep=1 → 400
  // =========================================================================
  {
    const name = 'empty-session.jsonl';
    const file = path.join(sessionsDir, name);
    fs.writeFileSync(file, '', { mode: 0o600 });
    const noop = await truncate(name, 0);
    assert.equal(noop.status, 200, `空会话 keep=0 应 200：${JSON.stringify(noop.body)}`);
    assert.equal(noop.body.changed, false, '空会话 keep=0 必须 changed:false（无操作）');
    const bad = await truncate(name, 1);
    assert.equal(bad.status, 400, `空会话 keep=1 必须 400：${JSON.stringify(bad.body)}`);
    assert.equal(fs.readFileSync(file, 'utf8'), '', '空会话失败路径不得改动文件');
    ok('⑮ 空会话：keep=0 无操作（changed:false）、keep=1 明确 400');
  }

  // =========================================================================
  // ⑯ 并发：两个 truncate 同时到达 → 会话锁串行化，至少一个成功，最终自洽
  // =========================================================================
  {
    const file = newSession(THREE);
    const name = path.basename(file);
    const results = await Promise.all([truncate(name, 1), truncate(name, 2)]);
    for (const r of results) {
      assert.ok(
        (r.status === 200 && r.body.ok === true) || (r.status >= 400 && r.status < 500 && r.body.ok === false),
        `并发响应必须是明确成功或明确 4xx（不许 5xx/悬挂）：${r.status} ${JSON.stringify(r.body)}`
      );
    }
    const success = results.filter((r) => r.status === 200 && r.body.ok === true);
    assert.ok(success.length >= 1, `两个并发 truncate 至少一个必须成功：${JSON.stringify(results.map((r) => r.body))}`);
    // 后到者看到的是先到者的结果：keep=1 若后执行则从 2 条里再切到 1；keep=2 若后执行则因 >remaining 明确 400。
    // 因此无论调度顺序，终态都必须是 keep=1 的结果 —— 这正是「串行化而非互相覆盖」的判据。
    const after = readJsonl(file);
    assert.equal(after.length, 1, `并发终态必须自洽为 1 条（实际 ${after.length}）`);
    assert.equal(after[0].role, 'user', '并发终态必须是原第一条的 role');
    assert.equal(after[0].content, USER_A.content, '并发终态必须是原第一条的正文');
    parity(file);
    ok('⑯ 并发两个 truncate：至少一个成功、终态自洽（1 条）且事件重放一致');
  }

  // =========================================================================
  // ⑰ 失败语义：撤销目录被普通文件占用 → 明确失败且原会话一个字节不动
  // =========================================================================
  {
    const file = newSession(THREE);
    const name = path.basename(file);
    const beforeBytes = fs.readFileSync(file);
    const undoDir = path.join(sessionsDir, '.undo');
    const stash = path.join(base, 'undo-stash');
    fs.renameSync(undoDir, stash);
    fs.writeFileSync(undoDir, 'not a directory', { mode: 0o600 });
    try {
      const r = await truncate(name, 1);
      assert.ok(r.status >= 400, `撤销目录不可用时必须 4xx/5xx，实际 ${r.status}：${JSON.stringify(r.body)}`);
      assert.equal(r.body.ok, false, '撤销目录不可用时必须 ok:false');
      assert.equal(typeof r.body.error, 'string', '失败必须带可读原因');
      assert.deepEqual(fs.readFileSync(file), beforeBytes, '失败路径原会话必须一个字节不动（不许部分截断）');
    } finally {
      fs.unlinkSync(undoDir);
      fs.renameSync(stash, undoDir);
    }
    ok('⑰ 撤销目录不可用：明确失败且原会话原样（无部分截断）');
  }
} finally {
  await new Promise((r) => srv.close(r));
  fs.rmSync(base, { recursive: true, force: true });
}

console.log(`\nsession-truncate：${passed} 项全部通过`);
process.exit(0);
