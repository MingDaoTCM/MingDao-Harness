// v0.13.0（审计 M-02 报告1）：/api/schedule 请求体 `permission:"auto"` 提权闸门 + worker 端复核。
//
// 旧契约为什么错：schedule 路由把 `body.permission` 原样交给 addSchedule*/chainSchedulesAsync，
// 无令牌（本机信任模式）下的本机进程 POST /api/schedule {action:'add', permission:'auto'} 就得到
// 一个免确认执行的后台任务——而 /api/chat 早在 v0.10.1（H-10）就规定：无令牌且 config 基线非 auto
// 时，请求体显式 auto 不生效。同一台机器、同一份信任模型，两个入口两套口径本身就是漏洞。
//
// 新契约（v0.13.0，与 chat/config 共用 src/web/permission-gate.js 的 resolveExplicitPermission）：
//   A. 无令牌 + config 基线非 auto：请求体 auto **403**（带 code + 可见原因），不落盘任何任务；
//      有访问令牌、或 config.json 基线本来就是 auto → 放行；
//      permission 只允许 ask/auto/readonly（对象/数字/其它字符串 → 400 INVALID_PERMISSION）；
//   B. 任务记录带权限来源（permissionOrigin='webui'，permissionGrant='token'|'config-baseline'），
//      worker 端按**当前 config** 复核：auto 仅 cli 来源 / token 授权 / 当前基线 auto 才生效，
//      否则降级 readonly 并在任务 note 里写明原因。
//
// 运行：node test/schedule-permission.js（离线：临时 home + 回环 Web 服务；不发任何模型请求）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (/** @type {string} */ p) => path.join(root, p);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const serverModule = await import(pathToFileURL(src('src/web/server.js')).href);
const { runWebServer, resolveTurnPermission, chatPermissionBodyRejection } = serverModule;
const { resolveExplicitPermission, permissionModeOf } = await import(pathToFileURL(src('src/web/permission-gate.js')).href);
const { recheckWorkerPermission } = await import(pathToFileURL(src('src/tasks/worker.js')).href);
const { addSchedule, stopDaemon } = await import(pathToFileURL(src('src/schedule.js')).href);

const results = [];
/** @param {string} name @param {() => any} fn */
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`✅ ${name}`);
  } catch (e) {
    results.push({ name, ok: false, error: e });
    console.log(`❌ ${name}\n   ${String(/** @type {any} */ (e)?.message || e).split('\n').join('\n   ')}`);
  }
}

const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-schedule-perm-'));
let homeSeq = 0;

/** @param {string} permission @param {{ authToken?: string }} [opts] */
async function withWeb(permission, opts, fn) {
  const home = path.join(baseTmp, 'h' + (++homeSeq));
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({ provider: 'custom', model: 'deepseek-chat', permission, autoTitle: false, notify: false })
  );
  const prevHome = process.env.MINGDAO_HOME;
  process.env.MINGDAO_HOME = home;
  /** @type {any} */
  let srv = null;
  try {
    srv = await runWebServer({ host: '127.0.0.1', port: 0, authToken: opts?.authToken });
    const port = srv.address().port;
    return await fn({ port, home });
  } finally {
    try {
      srv?.closeAllConnections?.();
    } catch {}
    if (srv) await new Promise((resolve) => srv.close(() => resolve(undefined)));
    try {
      stopDaemon(home);
    } catch {}
    process.env.MINGDAO_HOME = prevHome;
    await sleep(80); // 给 daemon 一点退出/释放文件的时间（清理失败不影响断言）
    try {
      fs.rmSync(home, { recursive: true, force: true });
    } catch {}
  }
}

/** @param {number} port @param {any} body @param {string} [token] */
async function postSchedule(port, body, token) {
  /** @type {any} */
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['X-MingDao-Token'] = token;
  const r = await fetch(`http://127.0.0.1:${port}/api/schedule`, { method: 'POST', headers, body: JSON.stringify(body) });
  let json = null;
  try {
    json = await r.json();
  } catch {}
  return { status: r.status, json };
}

/** @param {string} home */
function jobFiles(home) {
  const dir = path.join(home, 'schedule');
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  } catch {
    return [];
  }
}

// ============================================================================
// P：纯函数闸门（chat / config / schedule 共用的唯一判定）
// ============================================================================
await check('P-01 resolveExplicitPermission：无令牌 + 基线 ask 时显式 auto 被拒，带 code 与可见原因', () => {
  const r = resolveExplicitPermission({ explicit: 'auto', authEnabled: false, baselineMode: 'ask' });
  assert.equal(r.allowed, false, '无令牌 + 基线非 auto 的显式 auto 必须被拒');
  assert.equal(r.code, 'PERMISSION_AUTO_REQUIRES_TOKEN', '拒绝必须带可见错误码');
  assert.ok(/令牌/.test(r.reason || ''), `拒绝原因必须说明需要访问令牌，实际：${r.reason}`);
});

await check('P-02 resolveExplicitPermission：有令牌 / 基线 auto 放行；ask/readonly/非法值不算提权', () => {
  assert.equal(resolveExplicitPermission({ explicit: 'auto', authEnabled: true, baselineMode: 'ask' }).allowed, true, '有令牌时显式 auto 应放行');
  assert.equal(resolveExplicitPermission({ explicit: 'auto', authEnabled: false, baselineMode: 'auto' }).allowed, true, '基线本来就是 auto 时不算请求体提权');
  assert.equal(resolveExplicitPermission({ explicit: 'readonly', authEnabled: false, baselineMode: 'ask' }).allowed, true, '收紧到 readonly 任何时候都允许');
  assert.equal(resolveExplicitPermission({ explicit: 'ask', authEnabled: false, baselineMode: 'ask' }).allowed, true, 'ask 不是提权');
  assert.equal(resolveExplicitPermission({ explicit: 'bogus', authEnabled: false, baselineMode: 'ask' }).allowed, true, '非法值不是提权（由入口自己忽略/400）');
  assert.equal(permissionModeOf({ mode: 'auto' }), 'auto', '对象形态 {mode} 要能规整（config 允许对象形态）');
  assert.equal(permissionModeOf('nope'), null, '非法枚举必须返回 null');
});

await check('P-03 chat 既有闸门不回归：无令牌 auto 仍被拒并回落 config，有令牌/基线 auto 仍放行', () => {
  const rejected = chatPermissionBodyRejection({ explicit: 'auto', authEnabled: false, baselineMode: 'ask' });
  assert.ok(rejected && rejected.includes('/api/chat') && rejected.includes('令牌'), 'chat 的拒绝仍须有原口径原因');
  assert.equal(chatPermissionBodyRejection({ explicit: 'auto', authEnabled: true, baselineMode: 'ask' }), null, 'chat 有令牌时显式 auto 仍放行');
  assert.equal(chatPermissionBodyRejection({ explicit: 'auto', authEnabled: false, baselineMode: 'auto' }), null, 'chat 基线 auto 时仍放行');
  const tp = resolveTurnPermission({ explicit: 'auto', configPermission: 'ask', authEnabled: false });
  assert.equal(tp.mode, 'ask', '无令牌时 chat 的显式 auto 仍回落 config（不是 403 而是降级 + banner）');
  assert.ok(tp.banner.includes('令牌'), 'chat 的 banner 仍说明被拒原因');
});

// ============================================================================
// N：无令牌 + config 基线 ask（默认形态）
// ============================================================================
await withWeb('ask', {}, async ({ port, home }) => {
  await check('N-01 无令牌 + 基线 ask：POST add permission=auto → 403，不落盘任务', async () => {
    const r = await postSchedule(port, { action: 'add', question: '提权任务 ADD-AUTO', every: '1h', permission: 'auto' });
    assert.equal(r.status, 403, `add auto 必须 403（实际 ${r.status} ${JSON.stringify(r.json)}）`);
    assert.equal(r.json?.code, 'PERMISSION_AUTO_REQUIRES_TOKEN', '拒绝必须带可见错误码');
    assert.equal(r.json?.permissionAutoAllowed, false, '拒绝须显式声明 auto 不允许');
    assert.ok(/\/api\/schedule/.test(r.json?.error || '') && /令牌/.test(r.json?.error || ''), `错误须指出入口与需要令牌：${r.json?.error}`);
    assert.equal(jobFiles(home).length, 0, '被拒绝的请求不得留下任何 schedule/<id>.json');
  });

  await check('N-02 无令牌 + 基线 ask：POST chain permission=auto → 403，不落盘任务', async () => {
    const r = await postSchedule(port, { action: 'chain', questions: ['链A', '链B'], permission: 'auto' });
    assert.equal(r.status, 403, `chain auto 必须 403（实际 ${r.status} ${JSON.stringify(r.json)}）`);
    assert.equal(r.json?.code, 'PERMISSION_AUTO_REQUIRES_TOKEN', 'chain 同口径带错误码');
    assert.equal(jobFiles(home).length, 0, '被拒绝的链式不得落盘任何任务');
  });

  await check('N-03 非法 permission 枚举 → 400 INVALID_PERMISSION（字符串/对象都拒）', async () => {
    const bad = await postSchedule(port, { action: 'add', question: '非法权限', every: '1h', permission: 'root' });
    assert.equal(bad.status, 400, `非法枚举应 400（实际 ${bad.status}）`);
    assert.equal(bad.json?.code, 'INVALID_PERMISSION', '应带 INVALID_PERMISSION 错误码');
    const obj = await postSchedule(port, { action: 'add', question: '非法对象权限', every: '1h', permission: { mode: 'auto' } });
    assert.equal(obj.status, 400, `对象形态不是合法枚举，应 400（实际 ${obj.status}）`);
    assert.equal(jobFiles(home).length, 0, '非法枚举不得落盘任务');
  });

  await check('N-04 无令牌仍可创建 readonly / ask / 缺省任务（收紧不受限）', async () => {
    const ro = await postSchedule(port, { action: 'add', question: '只读任务', every: '1h', permission: 'readonly' });
    assert.equal(ro.status, 200, `readonly 应允许（实际 ${ro.status} ${JSON.stringify(ro.json)}）`);
    const roJob = jobFiles(home).find((j) => j.id === ro.json?.id);
    assert.ok(roJob, 'readonly 任务应落盘');
    assert.equal(roJob.permission, 'readonly', '落盘 permission 必须是 readonly');
    assert.equal(roJob.permissionOrigin, 'webui', 'Web 创建的任务来源必须记 webui');
    assert.equal(roJob.permissionGrant, null, '非 auto 不应带授权依据');
    const rmRo = await postSchedule(port, { action: 'remove', id: ro.json?.id });
    assert.equal(rmRo.status, 200, '清理只读任务应 200');

    const ask = await postSchedule(port, { action: 'add', question: '询问任务', every: '1h', permission: 'ask' });
    assert.equal(ask.status, 200, `ask 应允许（实际 ${ask.status}）`);
    const askJob = jobFiles(home).find((j) => j.id === ask.json?.id);
    assert.equal(askJob?.permission, 'ask', 'ask 任务应原样落盘');
    await postSchedule(port, { action: 'remove', id: ask.json?.id });

    const none = await postSchedule(port, { action: 'add', question: '默认任务', every: '1h' });
    assert.equal(none.status, 200, `不带 permission 应允许（实际 ${none.status}）`);
    const noneJob = jobFiles(home).find((j) => j.id === none.json?.id);
    assert.equal(noneJob?.permission, null, '未显式给 permission 时落盘 null（沿用 config 基线）');
    assert.equal(noneJob?.permissionOrigin, null, '未显式给 permission 时无来源标记');
    await postSchedule(port, { action: 'remove', id: none.json?.id });
  });

  await check('N-05 被拒的 auto 不会污染后续正常请求（无残留任务）', async () => {
    const r = await postSchedule(port, { action: 'add', question: '再次 auto', every: '1h', permission: 'auto' });
    assert.equal(r.status, 403, '仍应 403');
    const ok = await postSchedule(port, { action: 'add', question: '随后 readonly', every: '1h', permission: 'readonly' });
    assert.equal(ok.status, 200, '被拒后同服务仍可创建 readonly 任务');
    await postSchedule(port, { action: 'remove', id: ok.json?.id });
  });
});

// ============================================================================
// T：有访问令牌 + config 基线 ask → 允许 auto，并记 token 授权依据
// ============================================================================
await withWeb('ask', { authToken: 'test-token-123456' }, async ({ port, home }) => {
  await check('T-01 有令牌 + 基线 ask：add auto → 200，落盘 auto / webui / grant=token', async () => {
    const r = await postSchedule(port, { action: 'add', question: '令牌授权 auto', every: '1h', permission: 'auto' }, 'test-token-123456');
    assert.equal(r.status, 200, `有令牌时 auto 应允许（实际 ${r.status} ${JSON.stringify(r.json)}）`);
    const job = jobFiles(home).find((j) => j.id === r.json?.id);
    assert.ok(job, '任务应落盘');
    assert.equal(job.permission, 'auto', '落盘权限须为 auto');
    assert.equal(job.permissionOrigin, 'webui', '来源须记 webui');
    assert.equal(job.permissionGrant, 'token', '授权依据须记 token');
    // 端到端契约：worker 端按这条 job 记录复核，应放行 auto（即使 config 基线仍是 ask）。
    const w = recheckWorkerPermission({
      permission: job.permission,
      permissionOrigin: job.permissionOrigin,
      permissionGrant: job.permissionGrant,
      configPermission: 'ask',
    });
    assert.equal(w.mode, 'auto', 'token 授权的 job 在 worker 复核时应放行 auto');
    assert.equal(w.downgraded, false, '不应被降级');
    await postSchedule(port, { action: 'remove', id: r.json?.id }, 'test-token-123456');
  });

  await check('T-02 有令牌时缺令牌的请求仍 401（鉴权不被绕过）', async () => {
    const r = await postSchedule(port, { action: 'add', question: '无令牌请求', every: '1h', permission: 'auto' });
    assert.equal(r.status, 401, `有令牌模式下不发 token 应 401（实际 ${r.status}）`);
    assert.equal(jobFiles(home).length, 0, '未授权请求不得落盘任务');
  });
});

// ============================================================================
// A：无令牌但 config.json 基线本来就是 auto → 放行，并记 config-baseline
// ============================================================================
await withWeb('auto', {}, async ({ port, home }) => {
  await check('A-01 基线 auto + 无令牌：add auto → 200，grant=config-baseline；当前基线仍 auto 时 worker 放行', async () => {
    const r = await postSchedule(port, { action: 'add', question: '基线授权 auto', every: '1h', permission: 'auto' });
    assert.equal(r.status, 200, `config 基线已 auto 时请求体 auto 不算提权（实际 ${r.status} ${JSON.stringify(r.json)}）`);
    const job = jobFiles(home).find((j) => j.id === r.json?.id);
    assert.ok(job, '任务应落盘');
    assert.equal(job.permission, 'auto', '落盘权限须为 auto');
    assert.equal(job.permissionGrant, 'config-baseline', '授权依据须记 config-baseline');
    const w = recheckWorkerPermission({
      permission: job.permission,
      permissionOrigin: job.permissionOrigin,
      permissionGrant: job.permissionGrant,
      configPermission: 'auto',
    });
    assert.equal(w.mode, 'auto', '当前 config 基线仍为 auto 时 worker 应放行');
    await postSchedule(port, { action: 'remove', id: r.json?.id });
  });

  await check('A-02 基线随后被改为 ask：worker 端复核必须把旧 job 的 auto 降级 readonly', async () => {
    // 模拟“创建时基线 auto、执行时 config 已改回 ask”：只能拿 job 字段 + 当前 config 判。
    const w = recheckWorkerPermission({ permission: 'auto', permissionOrigin: 'webui', permissionGrant: 'config-baseline', configPermission: 'ask' });
    assert.equal(w.mode, 'readonly', '当前基线不再是 auto 时，config-baseline 授权不再有效 → 降级只读');
    assert.equal(w.downgraded, true, '必须标记 downgraded');
    assert.ok(/worker 复核/.test(w.note) && /只读/.test(w.note), `note 必须可见地说明降级原因：${w.note}`);
  });
});

// ============================================================================
// W：worker 端权限复核纯函数
// ============================================================================
await check('W-01 可信来源：cli 来源的 auto 放行（CLI `mingdao run --permission auto` 不回归）', () => {
  const w = recheckWorkerPermission({ permission: 'auto', permissionOrigin: 'cli', configPermission: 'ask' });
  assert.equal(w.mode, 'auto', 'CLI 显式 auto 必须仍生效');
  assert.equal(w.downgraded, false, 'CLI 来源不应降级');
  const legacy = recheckWorkerPermission({ permission: 'auto', permissionOrigin: 'cli', configPermission: { mode: 'readonly' } });
  assert.equal(legacy.mode, 'auto', '对象形态的 config 基线不影响 CLI 来源 auto');
});

await check('W-02 无令牌 Web / 旧任务：auto 在 worker 端降级 readonly 并写明原因', () => {
  for (const origin of ['webui', 'legacy']) {
    const w = recheckWorkerPermission({ permission: 'auto', permissionOrigin: origin, configPermission: 'ask' });
    assert.equal(w.mode, 'readonly', `${origin} 来源的 auto 无令牌时必须降级只读`);
    assert.equal(w.downgraded, true, '必须标记 downgraded');
    assert.ok(/只读/.test(w.note) && /auto/.test(w.note), `note 必须说明 auto 被降级只读：${w.note}`);
  }
  // 缺省来源（null / 未传 --permission-origin）：只有直接 `mingdao run-worker --permission auto`
  // （不经 startTask）会这样，那是终端用户显式指定（ledger-source ⑦ 的既有契约）；schedule 旧任务
  // 由调用方显式传 'legacy'，不会被这里放行。
  const noOrigin = recheckWorkerPermission({ permission: 'auto', permissionOrigin: null, configPermission: 'ask' });
  assert.equal(noOrigin.mode, 'auto', '缺省来源（null）按 CLI 直连放行（run-worker --permission auto）');
});

await check('W-03 token 授权 / 当前基线 auto：worker 端放行 auto（即使 config 基线是 ask）', () => {
  const tokenGrant = recheckWorkerPermission({ permission: 'auto', permissionOrigin: 'webui', permissionGrant: 'token', configPermission: 'ask' });
  assert.equal(tokenGrant.mode, 'auto', 'token 授权应放行');
  const baseline = recheckWorkerPermission({ permission: 'auto', permissionOrigin: 'webui', permissionGrant: 'config-baseline', configPermission: 'auto' });
  assert.equal(baseline.mode, 'auto', '当前基线 auto 应放行');
  const cfgAuto = recheckWorkerPermission({ configPermission: 'auto' });
  assert.equal(cfgAuto.mode, 'auto', '未显式给 permission、走 config 基线 auto 的旧语义不变');
});

await check('W-04 ask 仍降级 readonly；readonly 不动；对象形态与非法值回落 config（既有语义不回归）', () => {
  const ask = recheckWorkerPermission({ permission: 'ask', permissionOrigin: 'webui', configPermission: 'ask' });
  assert.equal(ask.mode, 'readonly', 'ask 后台任务仍按只读执行');
  assert.equal(ask.note, 'ask 权限下后台任务按只读执行', 'ask 的原有 note 文案不变');
  const ro = recheckWorkerPermission({ permission: 'readonly', configPermission: 'ask' });
  assert.equal(ro.permission, 'readonly', 'readonly 保持');
  const objAsk = recheckWorkerPermission({ permission: { mode: 'ask' }, configPermission: 'auto' });
  assert.equal(objAsk.mode, 'readonly', '对象形态的 ask 也必须降级（v0.6.7 的既有修复）');
  const bogus = recheckWorkerPermission({ permission: 'bogus', configPermission: 'ask' });
  assert.equal(bogus.mode, 'readonly', '非法 permission 回落 config（ask → readonly），不得把 bogus 传下去');
  const bogusAuto = recheckWorkerPermission({ permission: 'bogus', configPermission: 'auto' });
  assert.equal(bogusAuto.mode, 'auto', '非法 permission 回落基线 auto');
});

// ============================================================================
// M：模型层（schedule.js）的枚举校验与 CLI 默认来源
// ============================================================================
await check('M-01 addSchedule 模型层：非法 permission 直接报错（不落盘、不起 daemon）', async () => {
  const home = path.join(baseTmp, 'model-bad');
  fs.mkdirSync(home, { recursive: true });
  try {
    const r = addSchedule(home, '非法权限任务', { every: '1h', permission: 'root' });
    assert.ok(r.error && /权限模式/.test(r.error), `非法 permission 必须被模型层拒绝，实际：${JSON.stringify(r)}`);
    assert.equal(jobFiles(home).length, 0, '非法 permission 不得落盘任务');
  } finally {
    // 变异后走不到 prepareSchedule 的拒绝分支时可能已起 daemon / 落盘任务：清理掉，别把临时进程留给后续套件。
    try {
      stopDaemon(home);
    } catch {}
    await sleep(80);
    try {
      fs.rmSync(home, { recursive: true, force: true });
    } catch {}
  }
});

await check('M-02 直接 addSchedule（CLI / 进程内调用）默认来源 cli → worker 复核放行 auto', async () => {
  const home = path.join(baseTmp, 'model-cli');
  fs.mkdirSync(home, { recursive: true });
  const r = addSchedule(home, 'CLI 来源 auto 任务', { every: '1h', permission: 'auto' });
  try {
    assert.ok(r.id, `应能创建任务，实际：${JSON.stringify(r)}`);
    const job = jobFiles(home).find((j) => j.id === r.id);
    assert.equal(job?.permission, 'auto', '落盘权限 auto');
    assert.equal(job?.permissionOrigin, 'cli', '直接 addSchedule（CLI）默认来源必须是 cli');
    assert.equal(job?.permissionGrant, null, 'CLI 不需要 grant');
    const w = recheckWorkerPermission({
      permission: job.permission,
      permissionOrigin: job.permissionOrigin,
      permissionGrant: job.permissionGrant,
      configPermission: 'ask',
    });
    assert.equal(w.mode, 'auto', 'CLI 创建的任务在 worker 复核时必须放行 auto');
  } finally {
    try {
      stopDaemon(home);
    } catch {}
    await sleep(80);
    try {
      fs.rmSync(home, { recursive: true, force: true });
    } catch {}
  }
});

// ---------- 汇总 ----------
try {
  fs.rmSync(baseTmp, { recursive: true, force: true });
} catch {}
const failed = results.filter((r) => !r.ok);
console.log(`\n调度权限加固（M-02）：${results.length - failed.length}/${results.length} 项通过`);
if (failed.length) {
  console.log('失败项：');
  for (const r of failed) console.log(` - ${r.name}: ${String(/** @type {any} */ (r.error)?.message || r.error)}`);
  process.exit(1);
}
process.exit(0);
