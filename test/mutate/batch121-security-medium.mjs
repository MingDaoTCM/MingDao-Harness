// 批一百二十一（v0.13.0 安全中危收口）：v0.12.5 审计 M-03 / M-04 / M-06 / M-07 的变异验证。
//
// 目标：把这四项修复逐条改回缺陷，`test/security-medium.js` 必须当场红，且失败输出里出现
// 该条 `expect` 关键词（防止"红是红了，但不是你改坏的那条"）。
//
// 覆盖（20 条，横跨 4 项）：
//   M-03 权限匹配器：bash -c -- 不跳 `--`；cmd /k /r 不认；PowerShell -e/-enc/-EncodedCommand
//     不解码；PowerShell -Command 退化为旧宽泛匹配（-ExecutionPolicy 吞命令）；SHELL_WRAPPER
//     丢 PowerShell -e/-File/-f；allow 路径归一化旁路；allow fetch 归一化旁路；allow 路径 realpath 旁路；
//   M-04 provider SSRF：redirect:'manual' 退化为 follow；重定向目标 SSRF 校验短路；
//     跨源不剥凭据头；allowPrivate 一路带过重定向（本地→另一私网）；钉扎 lookup 不传给连接层；
//   M-06 Pack 指纹：符号链接分支失效（退化为 special）；link target 不进哈希；越界链接门失效；
//   M-07 同步口令升级：needsRehash 恒 false；doPair 不升级（rehash=null）；升级不递增 credentialVersion；
//     改密不吊销既有设备。
//
// 用法：node test/mutate/batch121-security-medium.mjs（或 node test/mutate/run.mjs batch121-security-medium）
import { makeMutator } from './lib.mjs';
import { probeSymlinkSupport } from '../_link-support.js';

const M = makeMutator();
const SUITE = () => M.suite('test/security-medium.js');
/** 符号链接依赖的变异：本机建不出链接时显式 skip（不计抓到、不误判逃逸）。 */
const NO_LINK = () => !probeSymlinkSupport();

const PERM = 'src/permissions.js';
const GF = 'src/providers/guarded-fetch.js';
const SKILL = 'src/skill-lib.js';
const PACKS = 'src/packs.js';
const SYNC = 'src/sync-server.js';

// ─────────────────────────────────────────────────────────────────────────────
// M-03 权限匹配器
// ─────────────────────────────────────────────────────────────────────────────

M.mutate({
  name: '① bash -c 之后不再跳过 `--`（审计原样 PoC：bash -c -- rm 放行）',
  file: PERM,
  from: "          if (rest[0] === '--') rest = rest.slice(1);",
  to: '          // 变异：不跳过 --（`--` 被当成 argv[0]）',
  expect: ['bash -c --'],
  run: SUITE,
});

M.mutate({
  name: '② cmd 只认 /c，不认 /k /r（审计原样 PoC：cmd /k del /q x 放行）',
  file: PERM,
  from: '          if (/^\\/[ckr]$/i.test(toks[i]) && toks[i + 1] !== undefined) {',
  to: '          if (/^\\/c$/i.test(toks[i]) && toks[i + 1] !== undefined) { // 变异：只认 /c',
  expect: ['cmd /k del /q x'],
  run: SUITE,
});

M.mutate({
  name: '③ PowerShell -e/-enc/-EncodedCommand 不解码（审计原样 PoC：powershell -e <base64> 放行）',
  file: PERM,
  from: '          if (/^-(?:e|ec|enc|encoded|encodedcommand)$/.test(name)) {',
  to: '          if (false && /^-(?:e|ec|enc|encoded|encodedcommand)$/.test(name)) { // 变异：不解码编码脚本',
  expect: ['remove-item *'],
  run: SUITE,
});

M.mutate({
  name: '④ PowerShell -Command 匹配退化为旧宽泛 `-*c*`（-ExecutionPolicy 的值被当成命令串，真命令被吞）',
  file: PERM,
  from: '          if (/^-(?:c|co|com|comm|comma|comman|command)$/.test(low)) {',
  to: '          if (/^-[a-z]*c[a-z]*$/.test(low)) { // 变异：旧宽泛匹配',
  expect: ['-ExecutionPolicy Bypass 之后的 -Command 必须归一'],
  run: SUITE,
});

M.mutate({
  name: '⑤ denyStrict 的 SHELL_WRAPPER 丢 PowerShell -e / -File / -f（包装形态不再整体拒绝）',
  file: PERM,
  from: '-(?:e|ec|enc|encoded|encodedcommand|f|fi|fil|file))(?=[',
  to: '-(?:zzz))(?=[',
  expect: ['denyStrict 下包装形态必须整体拒绝'],
  run: SUITE,
});

M.mutate({
  name: '⑥ allow 路径规则绕过归一化（退回原始字符串前缀匹配：/proj/public/../secret.txt 放行）',
  file: PERM,
  from: '    if (!forDeny && (PATH_RULE_TOOLS.has(name) || (args && typeof args.path === \'string\' && args.path.trim() && have === String(args.path).trim()))) {',
  to: '    if (false && (PATH_RULE_TOOLS.has(name) || (args && typeof args.path === \'string\' && args.path.trim() && have === String(args.path).trim()))) { // 变异：allow 路径不归一',
  expect: ['不得借 allow 前缀放行'],
  run: SUITE,
});

M.mutate({
  name: '⑦ allow fetch 规则绕过归一化（退回原始前缀匹配：api.deepseek.com@evil.example 放行）',
  file: PERM,
  from: "    if (!forDeny && name === 'fetch') return allowFetchMatches(want, have);",
  to: "    if (false && name === 'fetch') return allowFetchMatches(want, have); // 变异：allow fetch 不归一",
  expect: ['userinfo（api.deepseek.com@evil.example）必须拒绝'],
  run: SUITE,
});

M.mutate({
  name: '⑧ allow 路径的 realpath 旁路（只做词法路径：public/ 内指向目录外的 symlink 借前缀放行）',
  file: PERM,
  from: '  return addDirSep(ok ? real : norm);',
  to: '  return addDirSep(norm); // 变异：不做 realpath',
  expect: ['不得被 allow 放行'],
  run: SUITE,
  skipWhen: NO_LINK,
});

// ─────────────────────────────────────────────────────────────────────────────
// M-04 provider 运行时 SSRF
// ─────────────────────────────────────────────────────────────────────────────

M.mutate({
  name: '⑨ provider 抓取的 redirect 由 manual 退化为 follow（undici 自动跟 3xx 且不复检）',
  file: GF,
  from: "  let curInit = { ...(init || {}), redirect: 'manual' };",
  to: "  let curInit = { ...(init || {}), redirect: 'follow' }; // 变异",
  expect: ['redirect:manual'],
  run: SUITE,
});

M.mutate({
  name: '⑩ 重定向目标的 SSRF 判定短路（302 到 169.254.169.254 被跟随）',
  file: GF,
  from: "      const firstHopDnsMiss = hop === 0 && verdict.kind === 'dns-error';\n      if (!firstHopDnsMiss) {",
  to: "      const firstHopDnsMiss = hop === 0 && verdict.kind === 'dns-error';\n      if (false) { // 变异：不拒绝被判定为私网/元数据的目标",
  expect: ['302 到元数据必须被拒'],
  run: SUITE,
});

M.mutate({
  name: '⑪ 跨源重定向不再剥离凭据头（Authorization / x-api-key 泄漏给重定向目标）',
  file: GF,
  from: '    if (prep.strip) curInit = { ...curInit, headers: prep.headers };',
  to: '    if (false) curInit = { ...curInit, headers: prep.headers }; // 变异：跨源不剥凭据头',
  expect: ['跨源第二跳不得携带 Authorization'],
  run: SUITE,
});

M.mutate({
  name: '⑫ allowPrivate 一路带过重定向（本地模型 → 另一私网主机不再拒绝）',
  file: GF,
  from: '    const privateAllowed = allowPrivateBase && (hop === 0 || curUrl.origin === firstOrigin);',
  to: '    const privateAllowed = allowPrivateBase; // 变异：allowPrivate 无差别放行所有跳',
  expect: ['本地模型 302 到另一私网主机必须拒绝'],
  run: SUITE,
});

// ─────────────────────────────────────────────────────────────────────────────
// M-06 Pack 信任指纹 / 符号链接
// ─────────────────────────────────────────────────────────────────────────────

M.mutate({
  name: '⑬ skillDirHash 的符号链接分支失效（链接退化成 special:other，换目标不改变指纹）',
  file: SKILL,
  from: '      else if (e.isSymbolicLink()) {',
  to: '      else if (false && e.isSymbolicLink()) { // 变异：符号链接不记 link 条目',
  expect: ['同一路径的符号链接换目标必须改变指纹'],
  run: SUITE,
});

M.mutate({
  name: '⑭ 符号链接只记类型、不记链接目标（替换链接目标不改变指纹）',
  file: SKILL,
  from: "        out.push([rel, 'link:' + crypto.createHash('sha256').update(target).digest('hex')]);",
  to: "        out.push([rel, 'link:']); // 变异：link target 不进指纹",
  expect: ['同一路径的符号链接换目标必须改变指纹'],
  run: SUITE,
});

M.mutate({
  name: '⑮ escapingSymlink 不判越界（含指向目录外链接的 Pack 可被信任）',
  file: PACKS,
  from: "      if (resolved !== root && !resolved.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) {\n        return childRel;\n      }",
  to: "      if (resolved !== root && !resolved.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) {\n        // 变异：不判定越界链接\n      }",
  expect: ['含指向目录外链接的 Pack 不得被信任'],
  run: SUITE,
  skipWhen: NO_LINK,
});

// ─────────────────────────────────────────────────────────────────────────────
// M-07 同步旧 sha256 口令升级
// ─────────────────────────────────────────────────────────────────────────────

M.mutate({
  name: '⑯ verifyPassword 对旧 sha256 命中时 needsRehash 恒 false（配对成功不升级）',
  file: SYNC,
  from: '  if (safeEqualHex(hash, sha(`${salt}:${password}`))) return { ok: true, needsRehash: true };',
  to: '  if (safeEqualHex(hash, sha(`${salt}:${password}`))) return { ok: true, needsRehash: false }; // 变异：不要求升级',
  expect: ['不得沿用旧盐'],
  run: SUITE,
});

M.mutate({
  name: '⑰ doPair 的 rehash 恒为 null（旧哈希账号配对成功但永不升级）',
  file: SYNC,
  from: "  const rehash = verified.needsRehash\n    ? { salt: crypto.randomBytes(12).toString('hex'), hash: '' }\n    : null;",
  to: '  const rehash = null; // 变异：锁外不算新盐/新哈希 → 锁内不升级',
  expect: ['不得沿用旧盐'],
  run: SUITE,
});

M.mutate({
  name: '⑱ 配对升级不递增 credentialVersion（凭证版本单调性破坏）',
  file: SYNC,
  from: '        salt: rehash.salt,\n        hash: rehash.hash,\n        credentialVersion: expectedVersion + 1,\n        updatedAt: Date.now(),',
  to: '        salt: rehash.salt,\n        hash: rehash.hash,\n        credentialVersion: expectedVersion, // 变异：不递增\n        updatedAt: Date.now(),',
  expect: ['升级必须递增 credentialVersion'],
  run: SUITE,
});

M.mutate({
  name: '⑲ 改密不再吊销既有设备 token（设备吊销语义回归）',
  file: SYNC,
  from: '    delete devices[username];\n    writeDevices(devices);',
  to: '    // 变异：改密不吊销既有设备\n    writeDevices(devices);',
  expect: ['改密后旧设备 token 必须被吊销'],
  run: SUITE,
});

M.mutate({
  name: '⑳ 钉扎 lookup 不再传给连接层（校验过的地址与实际连接地址脱钩 → DNS rebinding 窗口回归）',
  file: GF,
  from: '    if (pinned && pinned.length) {',
  to: '    if (false && pinned && pinned.length) { // 变异：不钉扎，交给系统 DNS 二次解析',
  expect: ['DNS 钉扎'],
  run: SUITE,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
