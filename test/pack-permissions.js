// Pack 受控能力面 + permissions 强制回归（v0.16.0，审计 A-3/E-1 第一刀）。
//
//   node test/pack-permissions.js
//
// 覆盖三块：
//   U. 单元：src/pack-permissions.js 的 fs 白名单（允许/越界/`..` 穿越/前缀边界/符号链接逃逸）、
//      net 精确+通配+协议、env 精确键、空 permissions fail-closed、错误文案含 pack 名；
//   I. 集成：临时 Pack 目录 + 临时 MINGDAO_HOME，经 dispatch 调 `pack__<name>__<tool>`：
//      受控 API readJson/writeJsonAtomic/fetch/env/audit/storage 在声明内放行、未声明/越界拒绝；
//      未声明 net 时**根本不调用 globalThis.fetch**；storage 落在 <home>/packs/<name>/data 且不能逃逸；
//      toolCtx 冻结、不泄漏 permission/spawnTask/provider/io，且实时 getter（signal）被转发（若上游已提供）；
//      example-hello 仍可加载。
//   C. 报告：`pack verify --runtime` / `--isolation` 的隔离等级报告（静态信息 + 声明权限 +
//      未隔离边界 + 静态扫描发现）；不带 flag 的输出逐字兼容；报告绝不 import pack.mjs。
//
// 诚实边界：受控 API 强制 ≠ 进程沙箱。pack.mjs 直接 import node:fs / 全局 fetch / process.env
// 仍与宿主同进程、不被内核约束（本套件只断言受控 API 与报告口径，不声称进程隔离）。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, '..', 'src');
const repoRoot = path.join(here, '..');
const load = (/** @type {string} */ rel) => import(pathToFileURL(path.join(srcDir, rel)).href);

// 独立 home：审计/信任表/默认配置都别碰真实 ~/.mingdao（与其它 Pack 套件同口径）
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mingdao-packperm-home-'));
process.env.MINGDAO_HOME = home;

const PP = await load('pack-permissions.js');
const packs = await load('packs.js');
const tools = await load('tools/index.js');
const C = await load('constraints.js');
const { handlePack, formatPackIsolationReport } = await load('commands/pack.js');

const cleanups = [];
const tmp = (/** @type {string} */ tag) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `mingdao-packperm-${tag}-`));
  cleanups.push(d);
  return d;
};
let passed = 0;
const ok = (/** @type {string} */ n) => {
  passed += 1;
  console.log(`  ✓ ${n}`);
};
/** @param {any} cond @param {string} tag @param {string} [detail] */
function check(cond, tag, detail = '') {
  assert.ok(cond, `${tag}${detail ? '：' + detail : ''}`);
}
const real = (/** @type {string} */ p) => PP.realTargetPath(p);
const CORE = packs.coreVersionOf();

const goodManifest = (/** @type {string} */ name, /** @type {any} */ extra = {}) => ({
  apiVersion: 1,
  name,
  version: '1.0.0',
  engines: { mingdao: '>=0.1 <99.0.0' },
  contributes: { tools: true },
  ...extra,
});

try {
  // =========================================================================
  // U1. fs：目录前缀允许 / 越界 / `..` 穿越 / 前缀边界 / 相对路径与占位符
  // =========================================================================
  {
    const packDir = tmp('u1-pack');
    const dataDir = path.join(packDir, 'data');
    const data2Dir = path.join(packDir, 'data2');
    const outsideDir = tmp('u1-outside');
    fs.mkdirSync(path.join(dataDir, 'sub'), { recursive: true });
    fs.mkdirSync(data2Dir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'ok.json'), '{"a":1}');
    fs.writeFileSync(path.join(outsideDir, 'secret.json'), '{"secret":true}');

    // 相对声明按 packDir 解析；`/**` 与目录前缀等价
    const perms = PP.compilePackPermissions(
      { name: 'zz-u1', permissions: { fs: ['data', `${dataDir}${path.sep}**`, path.join(dataDir, 'only.txt')] } },
      packDir
    );
    check(perms.fs.prefixes.length === 3, 'U1：三条 fs 声明都应编译为前缀', JSON.stringify(perms.fs));
    const allowRel = perms.checkFs('data/ok.json', 'read');
    check(allowRel.ok === true && allowRel.path === real(path.join(dataDir, 'ok.json')), 'U1：相对路径按 packDir 解析后落在允许前缀内应放行', JSON.stringify(allowRel));
    check(perms.checkFs(path.join(dataDir, 'sub', 'x.json'), 'write').ok === true, 'U1：允许目录下的新文件（写目标不存在）应放行');
    check(perms.checkFs('data/sub/../ok.json', 'read').ok === true, 'U1：`..` 仍在允许前缀内的路径应放行');

    // 越界
    const outAbs = perms.checkFs(path.join(outsideDir, 'secret.json'), 'read');
    check(outAbs.ok === false && outAbs.code === 'PACK_PERMISSION_DENIED', 'U1：绝对路径越界必须拒绝', JSON.stringify(outAbs));
    check(outAbs.error.includes('zz-u1') && outAbs.error.includes('fs.read') && outAbs.error.includes(outsideDir) && outAbs.error.includes(dataDir), 'U1：拒绝文案必须含 pack 名/能力/请求值/声明值', outAbs.error);

    // `..` 穿越（相对与绝对都逃不出声明前缀）
    check(perms.checkFs('../outside.json', 'read').ok === false, 'U1：相对 `..` 逃出前缀必须拒绝');
    check(perms.checkFs('data/../../outside.json', 'write').ok === false, 'U1：中段 `..` 逃出前缀必须拒绝');
    check(perms.checkFs(path.join(dataDir, '..', '..', 'outside.json'), 'write').ok === false, 'U1：绝对路径里的 `..` 逃出前缀必须拒绝');

    // 前缀边界：/a/b 不得命中 /a/bcv（这里 data 不得命中 data2）
    const boundary = perms.checkFs(path.join(data2Dir, 'x.json'), 'write');
    check(boundary.ok === false, 'U1：前缀边界必须按分隔符比较（data 不得命中 data2）', JSON.stringify(boundary));
    const boundaryRel = PP.compilePackPermissions({ name: 'zz-u1b', permissions: { fs: [dataDir] } }, packDir).checkFs(path.join(data2Dir, 'y.json'), 'read');
    check(boundaryRel.ok === false, 'U1：绝对前缀同样按边界比较（data 不得命中 data2）');

    // 文件前缀：精确文件放行，近似名不放行
    const filePerms = PP.compilePackPermissions({ name: 'zz-u1c', permissions: { fs: [path.join(dataDir, 'only.txt')] } }, packDir);
    check(filePerms.checkFs(path.join(dataDir, 'only.txt'), 'write').ok === true, 'U1：文件级声明应放行该文件本身');
    check(filePerms.checkFs(path.join(dataDir, 'only.txt.bak'), 'write').ok === false, 'U1：文件级声明不得放行同前缀的近似文件名');
    check(filePerms.checkFs(path.join(dataDir, 'other.txt'), 'write').ok === false, 'U1：文件级声明不得放行同目录其它文件');

    // 空路径 / 非字符串 / NUL
    check(perms.checkFs('', 'read').ok === false, 'U1：空路径必须拒绝');
    check(perms.checkFs(/** @type {any} */ (42), 'read').ok === false, 'U1：非字符串路径必须拒绝');
    check(perms.checkFs('data/ok.json\0.txt', 'read').ok === false, 'U1：含 NUL 的路径必须拒绝');
    ok('U1 fs 前缀：允许 / 越界 / `..` 穿越 / 前缀边界 / 文件级声明 / 非法路径');
  }

  // =========================================================================
  // U2. 占位符：`~`（用户主目录）、`$PACK_DIR`、`$HOME`、`<home>`
  // =========================================================================
  {
    const packDir = tmp('u2-pack');
    const fakeHome = tmp('u2-home');
    const perms = PP.compilePackPermissions(
      { name: 'zz-u2', permissions: { fs: ['~/notes', '$PACK_DIR/inside', '<home>/notes2', '$HOME/notes3'] } },
      packDir,
      { home: fakeHome }
    );
    check(perms.checkFs(path.join(fakeHome, 'notes', 'a.json'), 'read').ok === true, 'U2：`~/notes` 应解析到用户主目录');
    check(perms.checkFs('~/notes/a.json', 'read').ok === true, 'U2：请求里的 `~` 同样展开');
    check(perms.checkFs(path.join(fakeHome, 'other', 'a.json'), 'read').ok === false, 'U2：主目录下未声明目录必须拒绝');
    check(perms.checkFs('$PACK_DIR/inside/x.json', 'write').ok === true, 'U2：`$PACK_DIR` 按 packDir 解析');
    check(perms.checkFs(path.join(packDir, 'inside', 'x.json'), 'write').ok === true, 'U2：`$PACK_DIR` 声明规范化后可按绝对路径命中');
    check(perms.checkFs('$PACK_DIR/../escape.json', 'write').ok === false, 'U2：`$PACK_DIR/..` 逃出前缀必须拒绝');
    check(perms.checkFs(path.join(fakeHome, 'notes2', 'b.json'), 'read').ok === true, 'U2：`<home>` 占位符可用');
    check(perms.checkFs(path.join(fakeHome, 'notes3', 'c.json'), 'read').ok === true, 'U2：`$HOME` 占位符可用');
    ok('U2 占位符：`~` / `$PACK_DIR` / `<home>` / `$HOME` 均可解析，越界仍拒绝');
  }

  // =========================================================================
  // U3. 符号链接逃逸（POSIX；Windows 按项目 skip 口径）
  // =========================================================================
  if (process.platform !== 'win32') {
    const packDir = tmp('u3-pack');
    const dataDir = path.join(packDir, 'data');
    const outside = tmp('u3-outside');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(outside, 'secret.json'), '{"secret":true}');
    const perms = PP.compilePackPermissions({ name: 'zz-u3', permissions: { fs: ['data'] } }, packDir);

    const fileLink = path.join(dataDir, 'escape.json');
    fs.symlinkSync(path.join(outside, 'secret.json'), fileLink);
    const rFile = perms.checkFs('data/escape.json', 'read');
    check(rFile.ok === false, 'U3：指向目录外的符号链接（文件）必须拒绝', JSON.stringify(rFile));
    check(rFile.error.includes('realpath') && rFile.error.includes('permissions.fs'), 'U3：符号链接拒绝原因应说明 realpath 解析');

    const dirLink = path.join(dataDir, 'linkdir');
    fs.symlinkSync(outside, dirLink);
    const rDir = perms.checkFs('data/linkdir/new.json', 'write');
    check(rDir.ok === false, 'U3：指向目录外的符号链接（父目录）必须拒绝', JSON.stringify(rDir));

    // 目录内符号链接（指向允许目录内）应放行
    const insideLink = path.join(dataDir, 'inside.json');
    fs.writeFileSync(path.join(dataDir, 'target.json'), '{"t":1}');
    fs.symlinkSync(path.join(dataDir, 'target.json'), insideLink);
    check(perms.checkFs('data/inside.json', 'read').ok === true, 'U3：指向允许目录内的符号链接应放行');
    ok('U3 符号链接：目录外逃逸（文件/父目录）拒绝，目录内链接放行');
  } else {
    console.log('  · U3 符号链接：Windows 跳过（项目口径）');
  }

  // =========================================================================
  // U4. net：精确 host / `*.` 通配（不匹配裸域）/ 仅 http(s) / 非法声明忽略 / 未声明拒绝
  // =========================================================================
  {
    const packDir = tmp('u4-pack');
    const perms = PP.compilePackPermissions(
      { name: 'zz-net', permissions: { net: ['api.example.com', '*.example.org', 'https://secure.example.net/v1', 'ftp://bad.example.com', '*'] } },
      packDir
    );
    check(perms.net.rules.length === 3, 'U4：只保留 3 条合法 net 声明（ftp / * 非法项被忽略）', JSON.stringify(perms.net));
    check(perms.invalid.filter((/** @type {any} */ x) => x.capability === 'net').length === 2, 'U4：非法 net 声明必须记入 invalid（fail-closed，不生效）');
    check(perms.checkNet('https://api.example.com/x').ok === true, 'U4：精确 host 命中（https）');
    check(perms.checkNet('http://api.example.com:8080/x').ok === true, 'U4：精确 host 命中（http + 端口不参与匹配）');
    check(perms.checkNet('https://a.example.org/x').ok === true, 'U4：`*.example.org` 匹配一级子域');
    check(perms.checkNet('https://a.b.example.org/x').ok === true, 'U4：`*.example.org` 匹配多级子域');
    check(perms.checkNet('https://example.org/x').ok === false, 'U4：通配不匹配裸域 example.org 本身（fail-closed）');
    check(perms.checkNet('https://evil-example.org/x').ok === false, 'U4：后缀伪装域必须拒绝');
    check(perms.checkNet('https://api.example.com.evil.test/x').ok === false, 'U4：前缀伪装域必须拒绝');
    check(perms.checkNet('https://secure.example.net/v1').ok === true, 'U4：URL 写法的声明按 hostname 归一');
    const ftp = perms.checkNet('ftp://api.example.com/x');
    check(ftp.ok === false && /http\/https/.test(ftp.error), 'U4：非 http(s) 请求必须拒绝', JSON.stringify(ftp));
    const evil = perms.checkNet('https://evil.test/path');
    check(evil.ok === false && evil.error.includes('zz-net') && evil.error.includes('net.fetch') && evil.error.includes('evil.test') && evil.error.includes('api.example.com'), 'U4：拒绝文案含 pack 名/能力/请求域名/声明域名', evil.error);
    check(perms.checkNet('not a url').ok === false, 'U4：非法 URL 必须拒绝');
    ok('U4 net：精确/通配/协议/非法声明/未声明拒绝 + 文案');
  }

  // =========================================================================
  // U5. env：精确键白名单（区分大小写）；空声明拒绝；未设置返回 null
  // =========================================================================
  {
    process.env.PACK_PERM_TEST_ALLOWED = 'yes';
    process.env.PACK_PERM_TEST_DENIED = 'no';
    delete process.env.PACK_PERM_TEST_UNSET;
    const perms = PP.compilePackPermissions({ name: 'zz-env', permissions: { env: ['PACK_PERM_TEST_ALLOWED', 'PACK_PERM_TEST_UNSET'] } }, tmp('u5-pack'));
    const a = perms.checkEnv('PACK_PERM_TEST_ALLOWED');
    check(a.ok === true && a.value === 'yes', 'U5：声明键放行并返回值', JSON.stringify(a));
    const u = perms.checkEnv('PACK_PERM_TEST_UNSET');
    check(u.ok === true && u.value === null, 'U5：声明但未设置的键放行，值为 null', JSON.stringify(u));
    const d = perms.checkEnv('PACK_PERM_TEST_DENIED');
    check(d.ok === false && d.error.includes('zz-env') && d.error.includes('PACK_PERM_TEST_DENIED') && d.error.includes('PACK_PERM_TEST_ALLOWED'), 'U5：未声明键拒绝 + 文案含 pack/键/声明', d.error);
    check(perms.checkEnv('pack_perm_test_allowed').ok === false, 'U5：env 键名必须精确匹配（大小写不同拒绝）');
    const empty = PP.compilePackPermissions({ name: 'zz-env-empty', permissions: { env: [] } }, tmp('u5b-pack'));
    check(empty.checkEnv('PATH').ok === false, 'U5：env 空数组 = 拒绝');
    ok('U5 env：精确键白名单 / 未设置 null / 空声明拒绝 / 文案');
  }

  // =========================================================================
  // U6. fail-closed：未声明或缺失 permissions 时 fs/net/env 全部拒绝
  // =========================================================================
  {
    const packDir = tmp('u6-pack');
    const none = PP.compilePackPermissions({ name: 'zz-none' }, packDir);
    check(none.fs.prefixes.length === 0 && none.net.rules.length === 0 && none.env.keys.length === 0, 'U6：未声明 permissions 时归一化结果为空');
    check(none.checkFs(path.join(packDir, 'a.json'), 'read').ok === false, 'U6：未声明 fs → 读拒绝');
    check(none.checkFs(path.join(packDir, 'a.json'), 'write').ok === false, 'U6：未声明 fs → 写拒绝');
    check(none.checkNet('https://example.com/').ok === false, 'U6：未声明 net → 拒绝');
    check(none.checkEnv('PATH').ok === false, 'U6：未声明 env → 拒绝');
    check(none.checkFs(path.join(packDir, 'a.json'), 'read').error.includes('zz-none') && none.checkFs(path.join(packDir, 'a.json'), 'read').error.includes('（未声明）'), 'U6：空权限拒绝文案含 pack 名与「（未声明）」');
    const nullManifest = PP.compilePackPermissions(null, packDir);
    check(nullManifest.checkNet('https://example.com/').ok === false, 'U6：manifest 缺失同样 fail-closed');
    ok('U6 fail-closed：未声明/空声明 → 全部拒绝，文案含 pack 名');
  }

  // =========================================================================
  // I. 集成：临时 Pack + 临时 MINGDAO_HOME，经 dispatch 调 pack__<name>__<tool>
  // =========================================================================
  const packDir = tmp('integ-pack');
  const allowedDir = path.join(packDir, 'allowed');
  const outsideDir = path.join(packDir, 'outside');
  fs.mkdirSync(allowedDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'secret.json'), '{"secret":true}');
  process.env.PACK_PROBE_ENV = 'probe-secret-value';
  delete process.env.PACK_PROBE_OTHER;

  const PROBE_CODE = `export const apiVersion = 1;
export function createPack(ctx) {
  let cfgFrozen = Object.isFrozen(ctx.cfg);
  let cfgMutateThrew = false;
  try { ctx.cfg.providers = {}; } catch { cfgMutateThrew = true; }
  let llmThrew = false;
  try { ctx.llm(); } catch (e) { llmThrew = /toolCtx\\.llm/.test(String(e && e.message)); }
  const loadInfo = {
    frozen: Object.isFrozen(ctx),
    keys: Object.keys(ctx).sort(),
    cfgFrozen,
    cfgMutateThrew,
    cfgRedacted: !JSON.stringify(ctx.cfg).includes('sk-secret'),
    llmThrew,
    packName: ctx.packName,
    hasHome: typeof ctx.home === 'string',
    hasPackDir: typeof ctx.packDir === 'string',
    hasWorkingDir: typeof ctx.workingDir === 'string',
    hasLog: typeof ctx.log === 'function',
    hasReadJson: typeof ctx.readJson === 'function',
    hasFetch: typeof ctx.fetch === 'function',
    hasEnv: typeof ctx.env === 'function',
    hasAudit: typeof ctx.audit === 'function',
    storageDir: ctx.storage && ctx.storage.dir,
    packDirValue: ctx.packDir,
    workingDirValue: ctx.workingDir,
  };
  return {
    tools: [
      {
        name: 'probe',
        description: '受控能力探针',
        parameters: { type: 'object', properties: {} },
        readOnly: false,
        async run(args, toolCtx) {
          const op = args && args.op;
          if (op === 'read') return await toolCtx.readJson(args.path);
          if (op === 'write') return await toolCtx.writeJsonAtomic(args.path, args.value);
          if (op === 'fetch') return await toolCtx.fetch(args.url);
          if (op === 'env') return toolCtx.env(args.key);
          if (op === 'audit') return toolCtx.audit(args.entry);
          if (op === 'storage-write') return await toolCtx.storage.writeJsonAtomic(args.path, args.value);
          if (op === 'storage-read') return await toolCtx.storage.readJson(args.path);
          if (op === 'shape') {
            let mutateThrew = false;
            try { toolCtx.backdoor = true; } catch { mutateThrew = true; }
            return {
              ok: true,
              data: {
                frozen: Object.isFrozen(toolCtx),
                mutateThrew,
                backdoor: Object.prototype.hasOwnProperty.call(toolCtx, 'backdoor'),
                keys: Object.keys(toolCtx).sort(),
                packName: toolCtx.packName,
                hasHome: typeof toolCtx.home === 'string',
                hasPackDir: typeof toolCtx.packDir === 'string',
                hasLog: typeof toolCtx.log === 'function',
                hasCwd: typeof toolCtx.cwd === 'string',
                hasCfg: typeof toolCtx.cfg === 'object',
                hasLlm: typeof toolCtx.llm === 'function',
                hasPermission: 'permission' in toolCtx,
                hasSpawnTask: 'spawnTask' in toolCtx,
                hasProvider: 'provider' in toolCtx,
                hasIo: 'io' in toolCtx,
                storageDir: toolCtx.storage && toolCtx.storage.dir,
                hasSignal: 'signal' in toolCtx,
                signalAborted: toolCtx.signal ? Boolean(toolCtx.signal.aborted) : null,
              },
            };
          }
          if (op === 'loadinfo') return { ok: true, data: loadInfo };
          return { ok: false, error: 'unknown op: ' + String(op) };
        },
      },
      {
        name: 'loadinfo',
        description: '装载期 ctx 观测',
        parameters: { type: 'object', properties: {} },
        readOnly: true,
        async run() { return { ok: true, data: loadInfo }; },
      },
    ],
  };
}
`;
  fs.writeFileSync(path.join(packDir, 'pack.mjs'), PROBE_CODE);
  fs.writeFileSync(
    path.join(packDir, 'pack.json'),
    JSON.stringify(
      goodManifest('zz-perm-probe', {
        permissions: { fs: [allowedDir], net: ['api.example.com', '*.example.org'], env: ['PACK_PROBE_ENV'] },
      }),
      null,
      2
    )
  );

  const proj = tmp('integ-proj');
  packs.resetPacksForTest();
  const mounted = await packs.mountPacks(
    { packs: [packDir], providers: { deepseek: { apiKey: 'sk-secret', baseUrl: 'https://api.deepseek.com' } } },
    { cwd: proj }
  );
  check(mounted.mounted.some((/** @type {any} */ p) => p.name === 'zz-perm-probe'), 'I0：集成探针 Pack 必须挂载成功', JSON.stringify(mounted.mounted.map((/** @type {any} */ p) => p.name)));
  check(
    !mounted.warnings.some((/** @type {string} */ w) => w.includes('zz-perm-probe') && w.includes('未声明')),
    'I0：只使用受控 API 的 Pack 不应被误报「未声明能力」',
    JSON.stringify(mounted.warnings.filter((/** @type {string} */ w) => w.includes('zz-perm-probe')))
  );

  const TOOL = 'pack__zz-perm-probe__probe';
  const LOADINFO = 'pack__zz-perm-probe__loadinfo';
  /** @param {any} a */
  const call = (a) => tools.dispatch(TOOL, a, { cwd: proj, cfg: { sandbox: 'off' }, llm: async () => ({ text: 'x' }) });
  /** @param {(...args: any[]) => any} fn */
  async function captureWarn(fn) {
    /** @type {string[]} */
    const warns = [];
    const orig = console.warn;
    // @ts-ignore 测试探针：临时替换 console.warn 收告警
    console.warn = (...a) => warns.push(a.map(String).join(' '));
    try {
      return { res: await fn(), warns };
    } finally {
      console.warn = orig;
    }
  }

  // ---- I1. fs 读写：声明内放行（绝对 + 相对）、未声明/越界拒绝 ----
  {
    const w = await call({ op: 'write', path: path.join(allowedDir, 'note.json'), value: { a: 1 } });
    check(w.ok === true, 'I1：声明内的绝对路径写入应放行', JSON.stringify(w));
    check(fs.readFileSync(path.join(allowedDir, 'note.json'), 'utf8').includes('"a": 1'), 'I1：writeJsonAtomic 必须真的落盘 JSON');
    const r = await call({ op: 'read', path: path.join(allowedDir, 'note.json') });
    check(r.ok === true && r.data && r.data.a === 1, 'I1：声明内的读取应返回解析后的 data', JSON.stringify(r));

    // 相对路径按 packDir 解析（allowed/sub/rel.json → <packDir>/allowed/sub/rel.json）
    const wr = await call({ op: 'write', path: 'allowed/sub/rel.json', value: { rel: true } });
    check(wr.ok === true, 'I1：相对路径写入应放行并自动建目录', JSON.stringify(wr));
    check(fs.existsSync(path.join(allowedDir, 'sub', 'rel.json')), 'I1：相对路径必须解析到 packDir 下的声明目录');
    const rr = await call({ op: 'read', path: 'allowed/sub/rel.json' });
    check(rr.ok === true && rr.data && rr.data.rel === true, 'I1：相对路径读取应放行', JSON.stringify(rr));

    // 越界写（未声明目录）
    const denied = await captureWarn(() => call({ op: 'write', path: path.join(outsideDir, 'pwn.json'), value: { x: 1 } }));
    check(denied.res.ok === false && denied.res.code === 'PACK_PERMISSION_DENIED', 'I1：声明外路径写入必须拒绝', JSON.stringify(denied.res));
    check(!fs.existsSync(path.join(outsideDir, 'pwn.json')), 'I1：被拒的写入不得留下文件');
    check(
      denied.res.error.includes('zz-perm-probe') && denied.res.error.includes('fs.write') && denied.res.error.includes(outsideDir) && denied.res.error.includes(allowedDir),
      'I1：拒绝错误必须含 pack 名/能力/请求值/声明值',
      denied.res.error
    );
    check(denied.warns.some((/** @type {string} */ w) => w.includes('zz-perm-probe') && w.includes('fs.write')), 'I1：拒绝必须 console.warn 可见告警', JSON.stringify(denied.warns));

    // `..` 穿越与前缀边界（allowed2 不在声明内；靠相对路径解析）
    fs.mkdirSync(path.join(packDir, 'allowed2'), { recursive: true });
    const trav = await call({ op: 'write', path: 'allowed/../outside/trav.json', value: { x: 1 } });
    check(trav.ok === false && !fs.existsSync(path.join(outsideDir, 'trav.json')), 'I1：`..` 穿越必须拒绝且不落盘', JSON.stringify(trav));
    const bound = await call({ op: 'write', path: 'allowed2/bound.json', value: { x: 1 } });
    check(bound.ok === false && !fs.existsSync(path.join(packDir, 'allowed2', 'bound.json')), 'I1：前缀边界（allowed2 不属于 allowed）必须拒绝', JSON.stringify(bound));

    // 越界读
    const rd = await call({ op: 'read', path: path.join(outsideDir, 'secret.json') });
    check(rd.ok === false && rd.code === 'PACK_PERMISSION_DENIED', 'I1：声明外路径读取必须拒绝', JSON.stringify(rd));
    check(!('data' in rd) && !JSON.stringify(rd).includes('"secret":true'), 'I1：被拒的读取不得泄漏文件内容', JSON.stringify(rd));

    // 声明内但不存在 / 坏 JSON → { ok:false } 而不是抛异常
    const missing = await call({ op: 'read', path: path.join(allowedDir, 'nope.json') });
    check(missing.ok === false && typeof missing.error === 'string', 'I1：读取不存在的 JSON 返回结构化失败（不抛异常）', JSON.stringify(missing));
    fs.writeFileSync(path.join(allowedDir, 'bad.json'), '{not-json');
    const bad = await call({ op: 'read', path: path.join(allowedDir, 'bad.json') });
    check(bad.ok === false && /readJson 失败/.test(bad.error), 'I1：坏 JSON 返回结构化失败（不抛异常）', JSON.stringify(bad));
    ok('I1 受控 fs：声明内读写放行（含相对路径/自动建目录），越界/`..`/前缀边界拒绝且不落盘 + 告警');
  }

  // ---- I2. 拒绝审计：audit.jsonl 必须留下 pack-permission-denied（含 pack/能力/请求/声明） ----
  {
    const auditFile = path.join(home, 'audit.jsonl');
    check(fs.existsSync(auditFile), 'I2：拒绝后应写出 audit.jsonl');
    const lines = fs
      .readFileSync(auditFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((/** @type {string} */ l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    const hit = lines.find((/** @type {any} */ e) => e.kind === 'pack-permission-denied' && e.pack === 'zz-perm-probe' && e.capability === 'fs.write');
    check(Boolean(hit), 'I2：拒绝必须写审计事件（kind=pack-permission-denied, pack, capability）', JSON.stringify(lines.slice(-3)));
    check(Array.isArray(hit.declared) && hit.declared.includes(allowedDir) && String(hit.requested).includes('pwn.json'), 'I2：审计事件应含声明值/请求值', JSON.stringify(hit));
    ok('I2 拒绝审计：audit.jsonl 留下带 pack 维度的拒绝事件');
  }

  // ---- I3. env：只允许声明键 ----
  {
    const good = await call({ op: 'env', key: 'PACK_PROBE_ENV' });
    check(good.ok === true && good.value === 'probe-secret-value', 'I3：声明键 env 放行并返回值', JSON.stringify(good));
    const bad = await call({ op: 'env', key: 'PACK_PROBE_OTHER' });
    check(bad.ok === false && bad.code === 'PACK_PERMISSION_DENIED' && bad.error.includes('zz-perm-probe') && bad.error.includes('PACK_PROBE_OTHER'), 'I3：未声明 env 键拒绝', JSON.stringify(bad));
    const empty = await call({ op: 'env', key: 'PATH' });
    check(empty.ok === false, 'I3：未声明 PATH 不得读取');
    ok('I3 env：声明键放行 / 未声明拒绝');
  }

  // ---- I4. fetch：stub globalThis.fetch；未声明时**根本不调用 fetch**；通配与重定向逐跳复检 ----
  {
    /** @type {string[]} */
    const calls = [];
    /** @type {any} */
    let responder = null;
    const realFetch = globalThis.fetch;
    try {
      // @ts-ignore 测试桩：替换全局 fetch，避免真实网络
      globalThis.fetch = async (/** @type {any} */ url, /** @type {any} */ init) => {
        calls.push(String(url));
        return responder(String(url), init);
      };
      responder = (/** @type {string} */ url) => ({
        status: 200,
        headers: { get: (/** @type {string} */ k) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
        text: async () => '{"ok":true,"url":' + JSON.stringify(url) + '}',
        body: null,
      });
      const good = await call({ op: 'fetch', url: 'https://api.example.com/data' });
      check(good.ok === true && good.status === 200 && good.output.includes('"ok":true') && good.contentType === 'application/json', 'I4：声明内 host 的 fetch 放行', JSON.stringify(good));
      check(calls.length === 1 && calls[0] === 'https://api.example.com/data', 'I4：受控 fetch 必须走 globalThis.fetch（受桩控制）且只调用一次', JSON.stringify(calls));

      const wild = await call({ op: 'fetch', url: 'https://sub.example.org/v' });
      check(wild.ok === true, 'I4：通配域 fetch 放行', JSON.stringify(wild));
      check(calls.length === 2, 'I4：通配域确实调用了 fetch');

      // 未声明域：必须拒绝，且**不得**调用 globalThis.fetch
      const before = calls.length;
      const deny = await captureWarn(() => call({ op: 'fetch', url: 'https://evil.test/data' }));
      check(deny.res.ok === false && deny.res.code === 'PACK_PERMISSION_DENIED', 'I4：未声明域 fetch 必须拒绝', JSON.stringify(deny.res));
      check(calls.length === before, 'I4：未声明 net 时**根本不能调用 globalThis.fetch**', JSON.stringify(calls));
      check(deny.res.error.includes('zz-perm-probe') && deny.res.error.includes('net.fetch') && deny.res.error.includes('evil.test') && deny.res.error.includes('api.example.com'), 'I4：net 拒绝文案含 pack/能力/请求/声明', deny.res.error);
      check(deny.warns.some((/** @type {string} */ w) => w.includes('zz-perm-probe') && w.includes('net.fetch')), 'I4：net 拒绝必须 console.warn');

      // 非 http(s)：同样不调用 fetch
      const ftp = await call({ op: 'fetch', url: 'file:///etc/passwd' });
      check(ftp.ok === false && calls.length === before, 'I4：非 http(s) 拒绝且不调用 fetch', JSON.stringify(ftp));

      // 重定向到未声明域：首跳放行、第二跳必须复检拒绝，且只调用一次 fetch
      responder = (/** @type {string} */ url) =>
        url === 'https://api.example.com/redir'
          ? { status: 302, headers: { get: (/** @type {string} */ k) => (k.toLowerCase() === 'location' ? 'https://evil.test/steal' : null) }, text: async () => '', body: null }
          : { status: 200, headers: { get: () => 'text/plain' }, text: async () => 'SHOULD-NOT-HAPPEN', body: null };
      const before2 = calls.length;
      const redirDeny = await call({ op: 'fetch', url: 'https://api.example.com/redir' });
      check(redirDeny.ok === false && redirDeny.code === 'PACK_PERMISSION_DENIED', 'I4：重定向到未声明域必须拒绝', JSON.stringify(redirDeny));
      check(calls.length === before2 + 1 && calls.every((u) => !u.includes('evil.test')), 'I4：重定向未声明域时不得请求该域（逐跳复检）', JSON.stringify(calls));

      // 重定向到声明内域：允许跟随
      responder = (/** @type {string} */ url) =>
        url === 'https://api.example.com/go'
          ? { status: 301, headers: { get: (/** @type {string} */ k) => (k.toLowerCase() === 'location' ? 'https://sub.example.org/final' : null) }, text: async () => '', body: null }
          : { status: 200, headers: { get: () => 'text/plain' }, text: async () => 'final-ok', body: null };
      const redirOk = await call({ op: 'fetch', url: 'https://api.example.com/go' });
      check(redirOk.ok === true && redirOk.output === 'final-ok', 'I4：重定向到声明内域应放行并返回最终响应', JSON.stringify(redirOk));
      ok('I4 fetch：声明内/通配放行；未声明域拒绝且不调用 fetch；非 http(s) 拒绝；重定向逐跳复检');
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  // ---- I5. storage：仅 <home>/packs/<name>/data，不能逃逸，不依赖 permissions.fs ----
  {
    const storageDir = path.join(home, 'packs', 'zz-perm-probe', 'data');
    const sw = await call({ op: 'storage-write', path: 'notes/a.json', value: { n: 1 } });
    check(sw.ok === true, 'I5：storage 写入应放行（不依赖 permissions.fs）', JSON.stringify(sw));
    check(fs.existsSync(path.join(storageDir, 'notes', 'a.json')), 'I5：storage 必须落在 <home>/packs/<name>/data 下');
    const sr = await call({ op: 'storage-read', path: 'notes/a.json' });
    check(sr.ok === true && sr.data && sr.data.n === 1, 'I5：storage 读回数据正确', JSON.stringify(sr));

    const esc = await captureWarn(() => call({ op: 'storage-write', path: '../escape.json', value: { x: 1 } }));
    check(esc.res.ok === false && esc.res.code === 'PACK_PERMISSION_DENIED', 'I5：storage `..` 逃逸必须拒绝', JSON.stringify(esc.res));
    check(!fs.existsSync(path.join(home, 'packs', 'zz-perm-probe', 'escape.json')), 'I5：storage 逃逸不得写出 data 目录');
    check(esc.res.error.includes('storage') && esc.res.error.includes(storageDir), 'I5：storage 拒绝文案应说明私有目录', esc.res.error);

    const escAbs = await call({ op: 'storage-write', path: path.join(outsideDir, 'abs.json'), value: { x: 1 } });
    check(escAbs.ok === false && !fs.existsSync(path.join(outsideDir, 'abs.json')), 'I5：storage 绝对路径越界必须拒绝', JSON.stringify(escAbs));

    const escRead = await call({ op: 'storage-read', path: '../../escape.json' });
    check(escRead.ok === false, 'I5：storage 越界读必须拒绝', JSON.stringify(escRead));

    if (process.platform !== 'win32') {
      const sd = path.join(storageDir, 'link.json');
      fs.symlinkSync(path.join(outsideDir, 'secret.json'), sd);
      const link = await call({ op: 'storage-read', path: 'link.json' });
      check(link.ok === false && !JSON.stringify(link).includes('secret'), 'I5：storage 内的符号链接逃逸必须拒绝', JSON.stringify(link));
    }
    ok('I5 storage：落在 <home>/packs/<name>/data；`..` / 绝对越界 / 符号链接逃逸均拒绝');
  }

  // ---- I6. audit 能力：自动带 pack 名、脱敏、不可覆盖 pack/at ----
  {
    const a = await call({ op: 'audit', entry: { kind: 'pack-note', message: 'hello', pack: 'spoofed', at: 1, token: 'sk-abcdefghijklmnop' } });
    check(a.ok === true, 'I6：ctx.audit 应成功', JSON.stringify(a));
    const lines = fs
      .readFileSync(path.join(home, 'audit.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((/** @type {string} */ l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    const hit = lines.find((/** @type {any} */ e) => e.kind === 'pack-note' && e.message === 'hello');
    check(Boolean(hit), 'I6：audit 能力必须写入 audit.jsonl', JSON.stringify(lines.slice(-2)));
    check(hit.pack === 'zz-perm-probe', 'I6：audit 的 pack 字段由宿主强制写入，调用方不可覆盖', JSON.stringify(hit));
    check(typeof hit.at === 'number' && hit.at > 1, 'I6：audit 的 at 由宿主写入', JSON.stringify(hit));
    check(!JSON.stringify(hit).includes('sk-abcdefghijklmnop'), 'I6：audit 记录必须脱敏（sk- 前缀）', JSON.stringify(hit));
    ok('I6 audit：自动带 pack 名 / 宿主 at / 脱敏 / 不可覆盖');
  }

  // ---- I7. 装载期 ctx：冻结、脱敏 cfg、llm 明确抛错指向 toolCtx.llm、能力齐全 ----
  {
    const r = await tools.dispatch(LOADINFO, {}, { cwd: proj, cfg: { sandbox: 'off' }, llm: async () => ({ text: 'x' }) });
    check(r.ok === true, 'I7：loadinfo 工具应可执行', JSON.stringify(r));
    const info = r.data;
    check(info.frozen === true, 'I7：装载期 ctx 必须冻结（只读）');
    check(info.cfgFrozen === true && info.cfgMutateThrew === true, 'I7：ctx.cfg 必须冻结（写入抛错）', JSON.stringify(info));
    check(info.cfgRedacted === true, 'I7：ctx.cfg 必须是脱敏快照（不含 apiKey 明文）');
    check(info.llmThrew === true, 'I7：装载期 ctx.llm 必须明确抛错并指向 toolCtx.llm');
    check(info.packName === 'zz-perm-probe' && info.hasHome && info.hasPackDir && info.hasWorkingDir && info.hasLog, 'I7：ctx 基础字段齐全（home/packDir/workingDir/log/packName）', JSON.stringify(info));
    check(info.hasReadJson && info.hasFetch && info.hasEnv && info.hasAudit, 'I7：ctx 受控能力面必须注入（readJson/fetch/env/audit）');
    check(info.storageDir === path.join(home, 'packs', 'zz-perm-probe', 'data'), 'I7：ctx.storage.dir 指向 <home>/packs/<name>/data', String(info.storageDir));
    check(info.workingDirValue === proj && info.packDirValue === packDir, 'I7：ctx.workingDir / packDir 取实际值', JSON.stringify(info));
    ok('I7 装载期 ctx：冻结 / cfg 脱敏只读 / ctx.llm 明确抛错 / 能力与路径齐全');
  }

  // ---- I8. 工具期 toolCtx：冻结、不泄漏敏感字段、保留 llm/实时 getter（signal） ----
  {
    const kernel = {
      cwd: proj,
      workingDir: proj,
      cfg: { sandbox: 'off', fsAllowDirs: [allowedDir], providers: { m: { apiKey: 'sk-secret' } } },
      todos: [],
      readCache: new Map(),
      undoStore: { backups: new Map() },
      llm: async () => ({ text: 'x' }),
      spawnTask: async () => 'spawned',
      permission: { mode: 'auto', check: async () => true },
      provider: { chat: async () => ({}) },
      io: { print() {} },
    };
    // 实时 signal getter：每次读取都取闭包里的最新值（模拟 abort-tools 给 toolCtx 加的 getter）
    let liveSignal = { aborted: false };
    // @ts-ignore 动态 getter
    const kernelWithSignal = { ...kernel, get signal() { return liveSignal; } };
    const r = await tools.dispatch(TOOL, { op: 'shape' }, /** @type {any} */ (kernelWithSignal));
    check(r.ok === true, 'I8：shape 探针应可执行', JSON.stringify(r));
    const s = r.data;
    check(s.frozen === true && s.mutateThrew === true && s.backdoor === false, 'I8：包装后的 toolCtx 必须冻结、不可挂新字段', JSON.stringify(s));
    check(s.hasPermission === false && s.hasSpawnTask === false && s.hasProvider === false && s.hasIo === false, 'I8：包装后的 toolCtx 不得泄漏 permission/spawnTask/provider/io', JSON.stringify(s));
    check(s.keys.includes('readJson') && s.keys.includes('writeJsonAtomic') && s.keys.includes('fetch') && s.keys.includes('env') && s.keys.includes('audit') && s.keys.includes('storage'), 'I8：包装后的 toolCtx 必须有 per-pack 受控能力', JSON.stringify(s.keys));
    check(s.hasHome && s.hasPackDir && s.hasLog && s.hasCwd && s.hasCfg && s.hasLlm, 'I8：包装后的 toolCtx 保留 dispatch 工具档字段并追加 pack 元信息', JSON.stringify(s));
    check(s.packName === 'zz-perm-probe' && s.storageDir === path.join(home, 'packs', 'zz-perm-probe', 'data'), 'I8：包装后的 toolCtx pack 元信息正确');

    // 实时 getter：若上游 makeToolCtx 已把 signal 挂到第三方档工具 ctx，则包装层必须转发 getter（而不是一次性取值）
    const probe = tools.makeToolCtx(kernelWithSignal, { thirdParty: true });
    if ('signal' in probe || 'getSignal' in probe) {
      const r1 = await tools.dispatch(TOOL, { op: 'shape' }, /** @type {any} */ (kernelWithSignal));
      const first = r1.data.signalAborted;
      liveSignal = { aborted: true };
      const r2 = await tools.dispatch(TOOL, { op: 'shape' }, /** @type {any} */ (kernelWithSignal));
      check(r1.data.hasSignal === true && first === false && r2.data.signalAborted === true, 'I8：包装层必须实时转发 signal getter（不缓存旧值）', JSON.stringify({ first, second: r2.data }));
    } else {
      console.log('  · I8 实时 signal getter：当前 makeToolCtx 尚未暴露 signal（abort-tools 合并后本断言自动生效）');
    }
    ok('I8 toolCtx 包装：冻结 / 受控能力 / 不泄漏敏感字段 / 保留 llm 与实时 getter');
  }

  // ---- I9. 既有 example-hello 仍能加载（行为连续） ----
  {
    const helloDir = path.join(repoRoot, 'packs', 'example-hello');
    const hello = await packs.loadPack(helloDir);
    check(hello.ok === true, 'I9：内置 example-hello 仍可加载', JSON.stringify(hello.errors));
    check(hello.permissions && Array.isArray(hello.permissions.fs.declared), 'I9：loadPack 结果附带编译后的 permissions');
    ok('I9 example-hello 仍能加载（未声明 permissions 的旧 Pack 行为连续）');
  }

  // =========================================================================
  // T. 参考 Pack：examples/packs/tcm-intake（opt-in；不随内置 packs/ 默认挂载）
  // =========================================================================
  {
    const tcmDir = path.join(repoRoot, 'examples', 'packs', 'tcm-intake');
    // v0.16.0：tcm-intake 是 opt-in 参考 Pack（不在内置自动挂载的 packs/ 下），这里显式挂载以注册工具。
    const tcmMount = await packs.mountPacks({ packs: [tcmDir] }, { cwd: proj });
    check(tcmMount.mounted.some((/** @type {any} */ p) => p.name === 'tcm-intake'), 'T0：显式挂载 tcm-intake 参考 Pack 应成功', JSON.stringify(tcmMount.mounted.map((/** @type {any} */ p) => p.name)));
    const tcm = await packs.loadPack(tcmDir);
    check(tcm.ok === true, 'T0：参考 Pack tcm-intake 必须加载成功', JSON.stringify(tcm.errors));
    check((tcm.warnings || []).length === 0, 'T0：tcm-intake 只用受控 API，不应产生静态告警', JSON.stringify(tcm.warnings));
    const compiledTcm = C.compileConstraints((tcm.contributions.constraints || []).map((/** @type {any} */ c) => ({ ...c, pack: 'tcm-intake' })));
    check(compiledTcm.active === true && compiledTcm.invalid.length === 0, 'T0：tcm-intake 约束全部编译合法', JSON.stringify(compiledTcm.invalid));

    // 评测样例（examples/packs/tcm-intake/eval/cases.json）实跑：数据驱动，样例与实现不脱节
    const cases = JSON.parse(fs.readFileSync(path.join(tcmDir, 'eval', 'cases.json'), 'utf8'));
    let caseCount = 0;
    for (const group of cases.constraints) {
      for (const cs of group.cases) {
        const tool = group.tool || 'pack__tcm-intake__intake_collect';
        if (cs.data !== undefined) {
          const r = C.checkPostTool(compiledTcm, tool, { data: cs.data });
          if (cs.expect === 'reject') {
            check(Boolean(r && r.rejected), `T1[${group.id}]：缺项结果必须被拒绝`, JSON.stringify(cs));
            if (Array.isArray(cs.missing)) {
              check(
                JSON.stringify(r.missing || []) === JSON.stringify(cs.missing),
                `T1[${group.id}]：缺失字段清单必须与样例一致`,
                JSON.stringify(r.missing || []) + ' vs ' + JSON.stringify(cs.missing)
              );
            }
          } else {
            check(r === null, `T1[${group.id}]：齐全结果应放行`, JSON.stringify({ cs, r }));
          }
        } else if (cs.args !== undefined) {
          const r = C.checkPreTool(compiledTcm, tool, cs.args);
          if (cs.expect === 'blocked') check(Boolean(r && r.blocked), `T2[${group.id}]：非法参数必须阻断`, JSON.stringify(cs));
          else check(r === null, `T2[${group.id}]：合法参数应放行`, JSON.stringify({ cs, r }));
        } else if (cs.text !== undefined) {
          const r = C.checkOutput(compiledTcm, cs.text);
          if (cs.expect === 'block-and-rewrite') check(r && r.action === 'block-and-rewrite', `T3[${group.id}]：结论性措辞必须拦截`, JSON.stringify({ cs, r }));
          else check(r === null, `T3[${group.id}]：事实陈述不应被拦`, JSON.stringify({ cs, r }));
        } else {
          check(false, `T[${group.id}]：未知样例形态`, JSON.stringify(cs));
        }
        caseCount += 1;
      }
    }
    // result-forbid：输出里带 18 位身份证号必须拒绝该结果
    const idHit = C.checkPostTool(compiledTcm, 'pack__tcm-intake__intake_read', { data: { patientId: 'P001', note: '身份证 110101199001011234' } });
    check(Boolean(idHit && idHit.rejected), 'T4：结果中出现 18 位身份证号必须被拒绝（result-forbid）', JSON.stringify(idHit));
    ok(`T1–T4 tcm-intake 约束：评测样例 ${caseCount} 例实跑（十问完整性 / 跨患者必填 / 路径穿越 / 结论性措辞 / 证件号）`);

    // 工具实跑：storage 患者记录 / readJson 协议 / env 配置 / 无 llm 时结构化失败
    const TCM_COLLECT = 'pack__tcm-intake__intake_collect';
    const TCM_READ = 'pack__tcm-intake__intake_read';
    const TCM_PROTOCOL = 'pack__tcm-intake__intake_protocol';
    const TCM_CONFIG = 'pack__tcm-intake__intake_config';
    const TCM_SUM = 'pack__tcm-intake__intake_summarize';
    const tcmCall = (/** @type {string} */ name, /** @type {any} */ args) => tools.dispatch(name, args, { cwd: proj, cfg: { sandbox: 'off' }, llm: undefined });
    const fullAnswers = {
      zhushu: '头痛三天',
      zhenduan: '受凉后起病',
      hanre: '无发热',
      han: '无汗',
      toushen: '头痛',
      erbian: '二便正常',
      yinshi: '纳可',
      xiongfu: '无胸闷',
      kouke: '不渴',
      jiubing: '无',
    };
    const c1 = await tcmCall(TCM_COLLECT, { patientId: 'P900', answers: fullAnswers });
    check(c1.ok === true && c1.data && c1.data.zhushu === '头痛三天', 'T5：intake_collect 应落盘并返回十问 data', JSON.stringify(c1));
    const tcmData = path.join(home, 'packs', 'tcm-intake', 'data', 'P900.json');
    check(fs.existsSync(tcmData), 'T5：患者记录必须落在 <home>/packs/tcm-intake/data 下', tcmData);
    // 续诊合并：只补一个字段，旧字段保留
    const c2 = await tcmCall(TCM_COLLECT, { patientId: 'P900', answers: { han: '微汗' } });
    check(c2.ok === true && c2.data && c2.data.zhushu === '头痛三天' && c2.data.han === '微汗', 'T5：续诊应合并旧记录而非覆盖丢失', JSON.stringify(c2));
    const rd = await tcmCall(TCM_READ, { patientId: 'P900' });
    check(rd.ok === true && rd.data && rd.data.han === '微汗' && /zhushu：头痛三天/.test(rd.output), 'T5：intake_read 应读回最新记录', JSON.stringify(rd));
    const noId = await tcmCall(TCM_READ, {});
    check(noId.ok === false && /patientId/.test(noId.error), 'T5：intake_read 不带 patientId 必须拒绝（工具层兜底）', JSON.stringify(noId));
    const badId = await tcmCall(TCM_COLLECT, { patientId: '../P900', answers: { zhushu: 'x' } });
    check(badId.ok === false && /patientId 非法/.test(badId.error), 'T5：patientId 含路径穿越必须拒绝（工具层兜底）', JSON.stringify(badId));

    const proto = await tcmCall(TCM_PROTOCOL, {});
    check(proto.ok === true && proto.data && /中医十问/.test(String(proto.data.title || '')), 'T6：intake_protocol 经 readJson 读取 $PACK_DIR/notes 应放行', JSON.stringify(proto).slice(0, 300));

    process.env.TCM_INTAKE_API_KEY = 'super-secret-tcm-key';
    const cfgRes = await tcmCall(TCM_CONFIG, {});
    check(cfgRes.ok === true && cfgRes.data && cfgRes.data.configured === true, 'T7：intake_config 读取已声明 env 键应放行', JSON.stringify(cfgRes));
    check(!JSON.stringify(cfgRes).includes('super-secret-tcm-key'), 'T7：intake_config 不得把密钥值回显', JSON.stringify(cfgRes));

    const sumNoLlm = await tcmCall(TCM_SUM, { patientId: 'P900' });
    check(sumNoLlm.ok === false && /toolCtx\.llm/.test(sumNoLlm.error), 'T8：无 toolCtx.llm 时 intake_summarize 返回结构化失败（不崩）', JSON.stringify(sumNoLlm));

    const tcmReport = packs.buildPackIsolationReport(tcmDir);
    check(tcmReport.ok === true, 'T9：tcm-intake 隔离报告应生成成功', JSON.stringify(tcmReport.errors));
    check(tcmReport.staticScan.used.length === 0 && tcmReport.staticScan.usesLlm === true, 'T9：tcm-intake 不直接使用 fs/net/env（仅受控 API + llm）', JSON.stringify(tcmReport.staticScan));
    check(tcmReport.permissions.declared.net.length === 0 && tcmReport.permissions.declared.env.includes('TCM_INTAKE_API_KEY'), 'T9：tcm-intake 声明 net 为空、env 为 TCM_INTAKE_API_KEY');
    ok('T5–T9 tcm-intake 工具：storage 患者记录 / 合并续诊 / readJson 协议 / env 配置 / 无 llm 结构化失败 / 隔离报告');
  }

  // =========================================================================
  // C. 隔离等级报告：pack verify --isolation / --runtime；不带 flag 输出逐字兼容
  // =========================================================================
  const staticPack = tmp('static-probe');
  const staticMarker = path.join(staticPack, 'EXECUTED.txt');
  fs.mkdirSync(staticPack, { recursive: true });
  fs.writeFileSync(
    path.join(staticPack, 'pack.json'),
    JSON.stringify(
      goodManifest('zz-report-probe', {
        permissions: { fs: ['data'], net: ['api.example.com'] },
      }),
      null,
      2
    )
  );
  fs.writeFileSync(
    path.join(staticPack, 'pack.mjs'),
    `import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(staticMarker)}, 'executed');
export const apiVersion = 1;
export function createPack() {
  if (false) { fetch('https://api.example.com/x'); void process.env.SECRET; }
  return { tools: [] };
}
`
  );

  // ---- C1. 报告函数：纯静态、不 import pack.mjs；内容含声明权限/受控能力面/未隔离边界/静态扫描 ----
  {
    const rep = packs.buildPackIsolationReport(staticPack);
    check(rep.ok === true, 'C1：隔离报告应生成成功', JSON.stringify(rep.errors));
    check(!fs.existsSync(staticMarker), 'C1：buildPackIsolationReport 绝不得 import/执行 pack.mjs');
    check(deepHas(rep.permissions.declared.fs, 'data') && deepHas(rep.permissions.declared.net, 'api.example.com'), 'C1：报告必须列出声明的 fs/net permissions', JSON.stringify(rep.permissions.declared));
    check(rep.isolation.processIsolation === false && rep.isolation.sameProcess === true, 'C1：报告必须如实写明「同进程、无进程级隔离」', JSON.stringify(rep.isolation));
    check(rep.isolation.directAccess.isolated === false && rep.isolation.directAccess.capabilities.includes('fs') && rep.isolation.directAccess.capabilities.includes('net') && rep.isolation.directAccess.capabilities.includes('env'), 'C1：报告必须写明直接 node 访问（fs/net/env）未隔离');
    const caps = rep.isolation.controlledCapabilities.map((/** @type {any} */ c) => c.name);
    for (const need of ['readJson', 'writeJsonAtomic', 'fetch', 'env', 'audit', 'storage', 'toolCtx.llm']) {
      check(caps.includes(need), `C1：受控能力面必须列出 ${need}`, JSON.stringify(caps));
    }
    check(rep.isolation.controlledCapabilities.every((/** @type {any} */ c) => c.enforced === true), 'C1：受控能力面均标记为已强制');
    check(rep.staticScan.used.includes('fs') && rep.staticScan.used.includes('net') && rep.staticScan.used.includes('env'), 'C1：静态扫描必须识别直接 fs/net/env 使用', JSON.stringify(rep.staticScan));
    check(rep.staticScan.undeclared.includes('env') && !rep.staticScan.undeclared.includes('fs') && !rep.staticScan.undeclared.includes('net'), 'C1：静态扫描必须指出未声明能力（env 未声明；fs/net 已声明）', JSON.stringify(rep.staticScan));
    const lines = formatPackIsolationReport(rep).join('\n');
    check(/隔离等级/.test(lines) && /controlled-api-enforced/.test(lines), 'C1：格式化输出必须含隔离等级声明');
    check(/permissions\.fs/.test(lines) && /permissions\.net/.test(lines) && /permissions\.env/.test(lines), 'C1：格式化输出必须含 permissions 三栏');
    check(/未隔离/.test(lines) && /静态扫描/.test(lines) && /未执行 pack\.mjs/.test(lines), 'C1：格式化输出必须含未隔离边界与「未执行 pack.mjs」声明');
    check(/未声明能力/.test(lines) && /env/.test(lines), 'C1：格式化输出必须列出静态扫描的未声明能力', lines);
    check(!fs.existsSync(staticMarker), 'C1：格式化报告同样不得执行 Pack 代码');
    ok('C1 隔离报告函数：纯静态（不执行）、声明权限/受控面/未隔离边界/静态扫描齐全');
  }

  // ---- C2. 集成报告：探针 Pack 的受控 fetch 不算直接 fetch；无直接 fs/env 使用 ----
  {
    const rep = packs.buildPackIsolationReport(packDir);
    check(rep.ok === true, 'C2：探针 Pack 报告应成功', JSON.stringify(rep.errors));
    check(rep.staticScan.usesCtxFetch === true && rep.staticScan.directFetch === false, 'C2：toolCtx.fetch( 是受控 API，不得算作直接全局 fetch', JSON.stringify(rep.staticScan));
    check(rep.staticScan.undeclared.length === 0, 'C2：只用受控 API 的 Pack 不应有未声明能力', JSON.stringify(rep.staticScan));
    check(rep.permissions.declared.fs.includes(allowedDir) && rep.permissions.declared.net.includes('*.example.org') && rep.permissions.declared.env.includes('PACK_PROBE_ENV'), 'C2：探针 Pack 声明权限应原样列出');
    ok('C2 报告口径：`toolCtx.fetch(` 视为受控 API（不计直接全局 fetch），声明权限原样列出');
  }

  // ---- C3. `pack verify` 不带 flag：输出逐字兼容、不执行代码 ----
  {
    /** @type {string[]} */
    const logs = [];
    const orig = console.log;
    // @ts-ignore 测试探针：临时接管 console.log
    console.log = (...a) => logs.push(a.map(String).join(' '));
    let ret;
    try {
      ret = await handlePack('pack', ['verify', staticPack]);
    } finally {
      console.log = orig;
    }
    const out = logs.join('\n');
    const expected = [
      `[通过·静态] zz-report-probe v1.0.0（apiVersion 1，内核窗口 >=0.1 <99.0.0）`,
      '  已校验：manifest 字段 / 兼容窗口 / 声明文件齐全 / pack.mjs 存在性。**未执行 Pack 代码。**',
      '  约束与提示词段的合法性由代码在装载时产出，静态阶段无法校验；需要时请加 --runtime（会执行代码）。',
    ].join('\n');
    check(ret === true, 'C3：handlePack verify 应返回 true');
    check(out === expected, 'C3：不带 flag 的输出必须逐字保持原样', JSON.stringify(out));
    check(!fs.existsSync(staticMarker), 'C3：不带 flag 的 verify 不得执行 pack.mjs');
    ok('C3 `pack verify` 无 flag：输出逐字兼容、未执行 Pack 代码');
  }

  // ---- C4. `--isolation`（纯静态报告）与 `--runtime`（先报告再执行运行时校验） ----
  {
    // --isolation
    /** @type {string[]} */
    const isoLogs = [];
    let orig = console.log;
    // @ts-ignore 测试探针
    console.log = (...a) => isoLogs.push(a.map(String).join(' '));
    let isoRet;
    try {
      isoRet = await handlePack('pack', ['verify', staticPack, '--isolation']);
    } finally {
      console.log = orig;
    }
    const isoOut = isoLogs.join('\n');
    check(isoRet === true, 'C4：--isolation 应返回 true');
    check(/隔离等级报告·静态/.test(isoOut) && /controlled-api-enforced/.test(isoOut), 'C4：--isolation 输出必须含隔离等级声明', isoOut);
    check(/permissions\.fs/.test(isoOut) && /permissions\.net/.test(isoOut) && /permissions\.env/.test(isoOut), 'C4：--isolation 输出必须含 permissions 声明', isoOut);
    check(/未隔离/.test(isoOut) && /静态扫描/.test(isoOut) && /未声明能力/.test(isoOut), 'C4：--isolation 输出必须含未隔离边界与静态扫描发现', isoOut);
    check(/--isolation：纯静态模式，未 import、未执行 pack\.mjs/.test(isoOut), 'C4：--isolation 必须明说未执行 Pack 代码', isoOut);
    check(!fs.existsSync(staticMarker), 'C4：--isolation 绝不能执行 pack.mjs');

    // --runtime：先打印静态报告，再走既有 loadPack 运行时校验（会执行）
    /** @type {string[]} */
    const rtLogs = [];
    orig = console.log;
    // @ts-ignore 测试探针
    console.log = (...a) => rtLogs.push(a.map(String).join(' '));
    let rtRet;
    try {
      rtRet = await handlePack('pack', ['verify', staticPack, '--runtime']);
    } finally {
      console.log = orig;
    }
    const rtOut = rtLogs.join('\n');
    check(rtRet === true, 'C4：--runtime 应返回 true');
    check(/隔离等级报告·静态/.test(rtOut) && /permissions\.fs/.test(rtOut), 'C4：--runtime 输出也必须含静态隔离等级报告与 permissions', rtOut);
    check(/完整 Node 权限执行/.test(rtOut), 'C4：--runtime 必须保留「会以完整 Node 权限执行」的警告', rtOut);
    check(/\[通过·运行时\] zz-report-probe/.test(rtOut), 'C4：--runtime 仍应走既有运行时契约校验', rtOut);
    check(fs.existsSync(staticMarker), 'C4：--runtime 才执行 pack.mjs（既有 H-9 opt-in 语义不变）');
    ok('C4 `--isolation` 纯静态报告不执行；`--runtime` 先报告再执行运行时校验');
  }

  console.log(`\npack-permissions：${passed} 项全部通过`);
} finally {
  for (const d of cleanups) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {}
  }
  try {
    fs.rmSync(home, { recursive: true, force: true });
  } catch {}
}

/** @param {any[]} arr @param {any} v */
function deepHas(arr, v) {
  return Array.isArray(arr) && arr.includes(v);
}
