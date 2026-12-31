// 批一百四十七（v0.16.0，A-3/E-1 第一刀）：Pack 受控能力面 + permissions 强制。
//
// 覆盖「写少一层就静默失效」的关键点：
//   ① fs 前缀边界（丢掉分隔符边界 → /a/b 命中 /a/bcv）
//   ② fs realpath（不做 realpath → 符号链接/别名路径逃逸；Windows 无符号链接可观测面，跳过）
//   ③ net 通配（通配不要求点边界 → evil-example.org / 裸域也能过）
//   ④ net 协议（不限 http/https → file:/ftp: 也能过白名单）
//   ⑤ env 白名单（未声明键也放行）
//   ⑥ 未声明 = 拒绝（空 permissions 时 fs 默认放行）
//   ⑦ storage 私有目录（storage 可访问全盘 → `..` 逃逸落盘）
//   ⑧ `ctx.fetch(`/`toolCtx.fetch(` 算受控 API（不算直接全局 fetch → 误报/口径错）
//   ⑨ 隔离报告如实写「同进程」（谎报进程级隔离）
//   ⑩ 隔离报告静态扫描（不列未声明能力）
//   ⑪ 受控 fetch 未声明域必须先拒绝（跳过 net 白名单 → 真的调用了 fetch）
//   ⑫ `--isolation` 纯静态（分支写反 → 落到执行 pack.mjs）
//   ⑬ `--runtime` 仍执行运行时校验（H-9 opt-in 语义；失效 → 变成只静态）
//
// 全部在 `test/pack-permissions.js` 上真跑，必须红且命中对应关键词。
// 用法：node test/mutate/batch147-pack-runtime.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const RUN = () => M.suite('test/pack-permissions.js');

// ① fs 前缀边界：`/a/b` 不得命中 `/a/bcv`（这里 data 不得命中 data2）
M.mutate({
  name: '① fs 前缀边界丢掉分隔符（/a/b 命中 /a/bcv）',
  file: 'src/pack-permissions.js',
  from: '  return t.startsWith(p + path.sep);',
  to: '  return t.startsWith(p); // 变异：丢掉分隔符边界',
  expect: ['U1：前缀边界必须按分隔符比较（data 不得命中 data2）'],
  run: RUN,
});

// ② fs realpath 失效：符号链接逃逸（POSIX 可观测；Windows 跳过）
M.mutate({
  name: '② fs 不做 realpath（符号链接/别名路径逃逸）',
  file: 'src/pack-permissions.js',
  from: [
    '    const real = realTargetPath(abs);',
    '    const hit = fsPart.prefixes.find((/** @type {{ raw: string, path: string }} */ entry) => withinPrefix(real, entry.path));',
  ].join('\n'),
  to: [
    '    const real = abs; // 变异：不做 realpath（符号链接/别名路径逃逸）',
    '    const hit = fsPart.prefixes.find((/** @type {{ raw: string, path: string }} */ entry) => withinPrefix(real, entry.path));',
  ].join('\n'),
  expect: [
    'U1：相对路径按 packDir 解析后落在允许前缀内应放行',
    'U3：指向目录外的符号链接（文件）必须拒绝',
  ],
  skipWhen: () => process.platform === 'win32',
  run: RUN,
});

// ③ net 通配：`*.example.org` 必须要求点边界且不匹配裸域
M.mutate({
  name: '③ net 通配不要求点边界（裸域/后缀伪装域也能过）',
  file: 'src/pack-permissions.js',
  from: "      r.wildcard ? host.endsWith('.' + r.host) : host === r.host",
  to: '      r.wildcard ? host.endsWith(r.host) : host === r.host // 变异：通配不要求点边界',
  expect: ['U4：通配不匹配裸域 example.org 本身（fail-closed）'],
  run: RUN,
});

// ④ net 协议：只允许 http/https
M.mutate({
  name: '④ net 不限制协议（file:/ftp: 也能过白名单）',
  file: 'src/pack-permissions.js',
  from: [
    "    if (u.protocol !== 'http:' && u.protocol !== 'https:') {",
    "      return deny('net.fetch', rawUrl, netPart.declared, `只允许 http/https（实际 ${u.protocol}）`);",
    '    }',
  ].join('\n'),
  to: [
    '    if (false) { // 变异：不限制协议（file:/ftp: 也能过白名单）',
    "      return deny('net.fetch', rawUrl, netPart.declared, `只允许 http/https（实际 ${u.protocol}）`);",
    '    }',
  ].join('\n'),
  expect: ['U4：非 http(s) 请求必须拒绝'],
  run: RUN,
});

// ⑤ env 白名单：未声明键必须拒绝
M.mutate({
  name: '⑤ env 白名单失效（未声明键也放行）',
  file: 'src/pack-permissions.js',
  from: "    if (!envPart.keys.includes(k)) return deny('env', key, envPart.declared, `环境变量 ${JSON.stringify(k)} 未在 permissions.env 声明`);",
  to: "    if (false) return deny('env', key, envPart.declared, `环境变量 ${JSON.stringify(k)} 未在 permissions.env 声明`); // 变异：env 白名单不生效",
  expect: ['U5：未声明键拒绝 + 文案含 pack/键/声明'],
  run: RUN,
});

// ⑥ 未声明 = 拒绝：空 permissions 时 fs 不得默认放行
M.mutate({
  name: '⑥ 未声明 permissions 时 fs 默认放行（fail-open）',
  file: 'src/pack-permissions.js',
  from: [
    '    const hit = fsPart.prefixes.find((/** @type {{ raw: string, path: string }} */ entry) => withinPrefix(real, entry.path));',
    '    if (!hit) {',
  ].join('\n'),
  to: [
    '    const hit = fsPart.prefixes.find((/** @type {{ raw: string, path: string }} */ entry) => withinPrefix(real, entry.path));',
    "    if (!hit && !fsPart.prefixes.length) return { ok: true, path: real, mode: m2, matched: '*' }; // 变异：未声明 fs 时默认放行",
    '    if (!hit) {',
  ].join('\n'),
  expect: ['U6：未声明 fs → 读拒绝'],
  run: RUN,
});

// ⑦ storage 私有目录：`..` 逃逸必须拒绝（storage 不能访问全盘）
M.mutate({
  name: '⑦ storage 私有目录围栏失效（`..` 逃逸落盘）',
  file: 'src/packs.js',
  from: '  const perms = compilePackPermissions({ name, permissions: { fs: [dir] } }, dir);',
  to: "  const perms = compilePackPermissions({ name, permissions: { fs: ['/'] } }, dir); // 变异：storage 可访问全盘",
  expect: ['I5：storage `..` 逃逸必须拒绝'],
  run: RUN,
});

// ⑧ 静态扫描：ctx.fetch( / toolCtx.fetch( 是受控 API，不算直接全局 fetch
M.mutate({
  name: '⑧ 把 toolCtx.fetch( 误算成直接全局 fetch（受控 API 口径错）',
  file: 'src/packs.js',
  from: "  const withoutCtxFetch = src.replace(/\\b(?:ctx|toolCtx)\\s*\\.\\s*fetch\\s*\\(/g, '');",
  to: '  const withoutCtxFetch = src; // 变异：把 ctx.fetch( 也算直接 fetch',
  expect: ['C2：toolCtx.fetch( 是受控 API，不得算作直接全局 fetch'],
  run: RUN,
});

// ⑨ 隔离报告：必须如实写「同进程、无进程级隔离」
M.mutate({
  name: '⑨ 隔离报告谎报进程级隔离（processIsolation=true）',
  file: 'src/packs.js',
  from: ['      processIsolation: false,', '      sameProcess: true,'].join('\n'),
  to: ['      processIsolation: true, // 变异：谎报进程级隔离', '      sameProcess: true,'].join('\n'),
  expect: ['C1：报告必须如实写明「同进程、无进程级隔离」'],
  run: RUN,
});

// ⑩ 隔离报告：静态扫描必须列出未声明能力
M.mutate({
  name: '⑩ 隔离报告不列未声明能力（静态扫描发现被清空）',
  file: 'src/packs.js',
  from: '  const undeclared = undeclaredCapabilities(scan.used, manifest);',
  to: '  const undeclared = []; // 变异：报告不列未声明能力',
  expect: ['C1：静态扫描必须指出未声明能力（env 未声明；fs/net 已声明）'],
  run: RUN,
});

// ⑪ 受控 fetch：未声明域必须先拒绝（不能先调用 fetch）
M.mutate({
  name: '⑪ 受控 fetch 跳过 net 白名单（未声明域真的调用了 fetch）',
  file: 'src/packs.js',
  from: [
    "    const first = compiled.checkNet(typeof rawUrl === 'string' ? rawUrl : String(rawUrl ?? ''));",
    '    if (!first.ok) return denyFrom(first);',
  ].join('\n'),
  to: "    const first = { ok: true, url: typeof rawUrl === 'string' ? rawUrl : String(rawUrl ?? '') }; // 变异：跳过 net 白名单",
  expect: ['I4：未声明域 fetch 必须拒绝'],
  run: RUN,
});

// ⑫ --isolation 必须纯静态（不执行 pack.mjs）
M.mutate({
  name: '⑫ --isolation 分支条件写反（落到执行 pack.mjs）',
  file: 'src/commands/pack.js',
  from: [
    '    if (isolation && !runtime) {',
    "      safeLog('  （--isolation：纯静态模式，未 import、未执行 pack.mjs）');",
    '      return true;',
    '    }',
  ].join('\n'),
  to: [
    '    if (isolation && runtime) { // 变异：--isolation 分支条件写反 → --isolation 走到执行',
    "      safeLog('  （--isolation：纯静态模式，未 import、未执行 pack.mjs）');",
    '      return true;',
    '    }',
  ].join('\n'),
  expect: ['C4：--isolation 必须明说未执行 Pack 代码'],
  run: RUN,
});

// ⑬ --runtime 仍须走运行时契约校验（H-9 opt-in 语义不变）
M.mutate({
  name: '⑬ --runtime 不再执行 pack.mjs（运行时校验退化成只静态）',
  file: 'src/commands/pack.js',
  from: "    const runtime = args.includes('--runtime');",
  to: '    const runtime = false; // 变异：--runtime 不再触发运行时校验',
  expect: ['C4：--runtime 输出也必须含静态隔离等级报告与 permissions'],
  run: RUN,
});

if (!M.report()) process.exit(1);
