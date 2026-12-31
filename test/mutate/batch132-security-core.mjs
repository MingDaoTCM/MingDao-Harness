// 批一百三十二（v0.14.0）：安全内核三项（H-02 跨模式协议投影 / H-03 bash 沙箱屏蔽与 cwd=/ 守卫 /
// M-10 完整 CSP）的变异验证。
//
// 目标：把每项修复逐个改回缺陷，对应套件必须当场红，且失败输出里出现该条 `expect` 关键词
// （关键词 = 断言原文，防止"红是红了，但不是你改坏的那条"）。
//
// 覆盖（18 条）：
//   H-02（6 条，test/cross-mode-projection.js）：Agent 路径不投影（原缺陷）/ 空投影返回 undefined /
//        角色守卫被删（user 图文数组被误投影）/ 投影原地改入参（磁盘真源被改）/ restore 拿回文本而非
//        原始块（压缩重写丢 signature）/ contentForAgent 用 String(数组) → [object Object]；
//   H-03（7 条，test/sandbox-secrets.js）：遮蔽排在 cwd bind 之前（被 --bind 盖回）/ 文件型凭证不用
//        /dev/null（读到宿主文件）/ 不检查存在性 / 不遮蔽 $MINGDAO_HOME / safe+根目录不降级 /
//        readonly 也走可写 bind / safe 档不断网；
//   M-10（5 条，test/web-security-headers.js）：删 base-uri / 主题内联脚本 hash 漂移 / script-src 加
//        unsafe-inline / 删 frame-ancestors / HTML 壳不再下发 CSP（路由出口漏挂）。
//
// 说明：H-03 的 runBash 集成路径（cwd=/ 时实际降级、沙箱内 cat 失败）需 Linux+bwrap，本机 macOS
// 显式跳过；本批只用跨平台可观测的纯函数（buildBwrapArgs / guardSandboxCwd / sandboxMaskPaths）做
// 变异锚点，确保本地与 CI 结论一致。
//
// 用法：node test/mutate/batch132-security-core.mjs（或 node test/mutate/run.mjs batch132-security-core）
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const CROSS = () => M.suite('test/cross-mode-projection.js');
const SANDBOX = () => M.suite('test/sandbox-secrets.js');
const HEADERS = () => M.suite('test/web-security-headers.js');
const SERVER = 'src/web/server.js';
const PROJ = 'src/web/app-projection.js'; // ②–⑥ 锚在 contentForAgent/projectHistoryForAgent（仍在 web/app-projection.js；A-2 只迁走 projectAppContent/appContentToText）
const BASH = 'src/tools/bash.js';
const CONST = 'src/web/constants.js';
const API = 'src/web/routes/api.js';

// ── H-02：跨模式协议投影 ────────────────────────────────────────────────────
// ① Agent 路径不再投影：assistant.content 仍是 Anthropic 块数组 → OpenAI 兼容端点 400（H-02 原缺陷）。
M.mutate({
  name: '① server.js 不在 Agent 请求边界投影（H-02 原缺陷）',
  file: SERVER,
  from: `    const agentHistory = projectHistoryForAgentWithRestore(messages); messages = agentHistory.messages; // v0.14.0（审计 H-02）：跨模式协议投影——应用模式的 Anthropic 块数组→纯文本，只投影请求副本（磁盘真源与 signature 原样）；restore 供 onCompact；详见 app-projection.js`,
  to: `    const agentHistory = projectHistoryForAgentWithRestore(messages); // 变异：不投影——Agent 请求仍带 Anthropic 块数组`,
  expect: ['assistant.content 必须是字符串'],
  run: CROSS,
});

// ② 空投影返回 undefined：空数组消息会变成非法 content（协议要求字符串）。
M.mutate({
  name: '② contentForAgent 空数组不返回空串',
  file: PROJ,
  from: "  return text || '';",
  to: '  return text || undefined; // 变异：空投影不返回空串',
  expect: ['空数组应投影为空串'],
  run: CROSS,
});

// ③ 角色守卫被删：user 的 OpenAI 多模态图文数组也被当 Anthropic 块投影成文本。
M.mutate({
  name: '③ projectHistoryForAgent 删掉 role==assistant 守卫（user 图文数组被误投影）',
  file: PROJ,
  from: '  return messages.map((m) => (m && m.role === \'assistant\' && Array.isArray(m.content) ? { ...m, content: contentForAgent(m.content) } : m));',
  to: '  return messages.map((m) => (m && Array.isArray(m.content) ? { ...m, content: contentForAgent(m.content) } : m)); // 变异：不区分角色',
  expect: ['user 图文数组必须原样保留'],
  run: CROSS,
});

// ④ 投影原地改入参：session.messages 真源被字符串化，应用模式下一轮拿不回 signature。
M.mutate({
  name: '④ projectHistoryForAgent 原地修改入参（磁盘真源被字符串化）',
  file: PROJ,
  from: '  return messages.map((m) => (m && m.role === \'assistant\' && Array.isArray(m.content) ? { ...m, content: contentForAgent(m.content) } : m));',
  to: '  return messages.map((m) => (m && m.role === \'assistant\' && Array.isArray(m.content) ? ((m.content = contentForAgent(m.content)), m) : m)); // 变异：原地改入参',
  expect: ['不得修改入参'],
  run: CROSS,
});

// ⑤ restore 拿回的是投影文本而非原始块：自动压缩重写会话文件时 rawBlocks/signature 丢失。
M.mutate({
  name: '⑤ restore 还原成投影文本而非原始协议块',
  file: PROJ,
  from: '          rawContent.set(copy, m.content);',
  to: '          rawContent.set(copy, copy.content); // 变异：restore 拿回的是投影文本',
  expect: ['restore 必须把 assistant 还原成原始协议块'],
  run: CROSS,
});

// ⑥ contentForAgent 直接 String(数组)：出现 [object Object]，正文/检索内容全丢。
M.mutate({
  name: '⑥ contentForAgent 用 String(数组) → [object Object]',
  file: PROJ,
  from: '  const text = appContentToText(content);',
  to: '  const text = String(content); // 变异：String(数组) → [object Object]',
  expect: ['投影不得出现 [object Object]'],
  run: CROSS,
});

// ── H-03：bash 沙箱屏蔽 + safe cwd=/ 守卫 ────────────────────────────────────
// ⑦ 遮蔽排在 cwd bind 之前：bwrap 后挂载优先，`--bind $HOME $HOME` 把遮蔽盖回去（H-03 家目录可写）。
M.mutate({
  name: '⑦ 敏感路径遮蔽排在 --bind cwd 之前（被可写工作目录盖回）',
  file: BASH,
  // v0.16.0（S-7）：cwdInsideMdh 改用 realpath 后比较；from 同步当前实现（含 realOrNull/insideOrSame 块）。
  from: `  if (mode === 'safe') {
    // 工作目录可写 + /tmp 可写 + 断网
    args.push('--bind', cwd, cwd, '--unshare-net');
  } else {
    // readonly：工作目录也只读
    args.push('--ro-bind', cwd, cwd);
  }
  // ★ 遮蔽必须排在 cwd bind 之后：bwrap 后挂载优先，借此压住 \`--bind $HOME $HOME\` 等更早的挂载。
  // v0.15.0（RR-2）：cwd 落在 $MINGDAO_HOME 内时改用单文件/子目录遮蔽（避免整目录 tmpfs 清空 cwd）。
  const mdh = opts?.mdhHome || mingdaoHome();
  const cwdAbs = path.resolve(cwd);
  // v0.16.0 S-7：判定必须比较 **realpath**——cwd 经符号链接进入 ~/.mingdao 时字符串前缀看不到
  // （旧实现判 false → 退回整目录 \`--tmpfs mdh\` → 把工作目录一起清空）。对**存在**路径先 realpath
  // 再比较；任一侧 realpath 失败（路径不存在/权限不足）保守回退旧的字符串前缀判定，不扩大误判面。
  const realOrNull = (/** @type {string} */ p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return null;
    }
  };
  const cwdReal = realOrNull(cwdAbs);
  const mdhReal = realOrNull(mdh);
  const insideOrSame = (/** @type {string} */ a, /** @type {string} */ b) => a === b || a.startsWith(b + path.sep);
  const cwdInsideMdh = mdh
    ? cwdReal && mdhReal
      ? insideOrSame(cwdReal, mdhReal)
      : insideOrSame(cwdAbs, mdh)
    : false;
  for (const p of sandboxMaskPaths({ home: opts?.home, mdhHome: opts?.mdhHome, exists: opts?.exists, mdhFilesOnly: cwdInsideMdh })) {
    if (isDirectory(p)) args.push('--tmpfs', p);
    else args.push('--ro-bind', '/dev/null', p);
  }`,
  to: `  // 变异：遮蔽排在 cwd bind 之前——\`--bind $HOME $HOME\` 会把遮蔽盖回去
  for (const p of sandboxMaskPaths({ home: opts?.home, mdhHome: opts?.mdhHome, exists: opts?.exists, mdhFilesOnly: false })) {
    if (isDirectory(p)) args.push('--tmpfs', p);
    else args.push('--ro-bind', '/dev/null', p);
  }
  if (mode === 'safe') {
    // 工作目录可写 + /tmp 可写 + 断网
    args.push('--bind', cwd, cwd, '--unshare-net');
  } else {
    // readonly：工作目录也只读
    args.push('--ro-bind', cwd, cwd);
  }`,
  expect: ['必须排在 --bind cwd 之后'],
  run: SANDBOX,
});

// ⑧ 文件型凭证（~/.netrc 等）不用 /dev/null 遮蔽：改为 tmpfs 挂载点/不遮蔽，宿主文件仍可读。
M.mutate({
  name: '⑧ 文件型凭证不再用 --ro-bind /dev/null 遮蔽',
  file: BASH,
  from: "    else args.push('--ro-bind', '/dev/null', p);",
  to: "    else args.push('--tmpfs', p); // 变异：文件凭证用目录挂载（/dev/null 遮蔽失效）",
  expect: ['.netrc 文件遮蔽必须排在 --bind cwd 之后'],
  run: SANDBOX,
});

// ⑨ 不检查存在性：不存在的路径也进遮蔽参数（bwrap 挂载点错误/无效参数）。
M.mutate({
  name: '⑨ sandboxMaskPaths 不检查路径存在性',
  file: BASH,
  from: '    if (exists(abs)) out.push(abs);',
  to: '    out.push(abs); // 变异：不检查存在性（不存在的路径也进遮蔽参数）',
  expect: ['遮蔽名单应含 MINGDAO_HOME'],
  run: SANDBOX,
});

// ⑩ 不遮蔽 $MINGDAO_HOME：credentials.json/config.json/ledger-key.json 在沙箱内可读可写。
M.mutate({
  name: '⑩ sandboxMaskPaths 不遮蔽 $MINGDAO_HOME',
  file: BASH,
  from: '      candidates.push(mdh);',
  to: '      // 变异：不遮蔽 $MINGDAO_HOME',
  expect: ['遮蔽名单应含 MINGDAO_HOME'],
  run: SANDBOX,
});

// ⑪ safe + 文件系统根不降级：`--bind / /` 让整机可写（H-03 补充场景）。
M.mutate({
  name: '⑪ guardSandboxCwd 对 safe+根目录不降级（整机可写）',
  file: BASH,
  from: "  return m === 'safe' && isRoot ? { mode: 'readonly', cwd: abs, rootDowngraded: true } : { mode: m, cwd: abs, rootDowngraded: false };",
  to: '  return { mode: m, cwd: abs, rootDowngraded: false }; // 变异：safe + 根目录不降级',
  expect: ['safe + 根目录必须降级 readonly'],
  run: SANDBOX,
});

// ⑫ readonly 档也走可写 bind：只读沙箱承诺失效（工作目录可写）。
M.mutate({
  name: '⑫ readonly 档也走 --bind（工作目录可写）',
  file: BASH,
  from: `  if (mode === 'safe') {
    // 工作目录可写 + /tmp 可写 + 断网`,
  to: `  if (true) {
    // 变异：readonly 也走可写 bind（工作目录可写）`,
  expect: ['readonly 档必须 --ro-bind cwd cwd'],
  run: SANDBOX,
});

// ⑬ safe 档不断网：隔离承诺失效（可回环外传被遮蔽目录以外的宿主文件）。
M.mutate({
  name: '⑬ safe 档不再 --unshare-net',
  file: BASH,
  from: "    args.push('--bind', cwd, cwd, '--unshare-net');",
  to: "    args.push('--bind', cwd, cwd); // 变异：safe 档不断网",
  expect: ['safe 档必须断网'],
  run: SANDBOX,
});

// ── M-10：完整 CSP 纵深 ─────────────────────────────────────────────────────
// ⑭ 删 base-uri 'none'：<base> 劫持相对 URL 的纵深消失。
M.mutate({
  name: "⑭ CSP 删掉 base-uri 'none'",
  file: CONST,
  from: `    "base-uri 'none'",\n`,
  to: '',
  expect: ["base-uri 'none'"],
  run: HEADERS,
});

// ⑮ 主题内联脚本 hash 漂移：改 index.html 内联脚本忘改常量（或反之）→ 浏览器拦掉主题预注入。
M.mutate({
  name: '⑮ 主题内联脚本 sha256 常量与 index.html 实际内容不一致',
  file: CONST,
  from: "export const THEME_INLINE_SCRIPT_SHA256 = 'sha256-smTl9SVsXKsFUWSuNHxo/Ejgd4Mu9TQjxlX8y9yA1qw=';",
  to: "export const THEME_INLINE_SCRIPT_SHA256 = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='; // 变异：hash 漂移",
  expect: ['必须等于 index.html 内联脚本的实际 sha256'],
  run: HEADERS,
});

// ⑯ script-src 放行 unsafe-inline：CSP 的脚本执行纵深失效（内联事件/注入脚本可执行）。
M.mutate({
  name: "⑯ script-src 加入 'unsafe-inline'",
  file: CONST,
  from: "    `script-src 'self' '${THEME_INLINE_SCRIPT_SHA256}'`,",
  to: "    `script-src 'self' 'unsafe-inline' '${THEME_INLINE_SCRIPT_SHA256}'`, // 变异：放行内联脚本",
  expect: ['script-src 只允许'],
  run: HEADERS,
});

// ⑰ 删 frame-ancestors 'none'：点击劫持防护（v0.4.6 的原始承诺）被回退。
M.mutate({
  name: "⑰ CSP 删掉 frame-ancestors 'none'（点击劫持防护回退）",
  file: CONST,
  from: `    "frame-ancestors 'none'",\n`,
  to: '',
  expect: ["frame-ancestors 'none'"],
  run: HEADERS,
});

// ⑱ HTML 壳路由不再下发 SECURITY_HEADERS：常量再全，出口漏挂也等于没有 CSP。
M.mutate({
  name: '⑱ 路由 HTML 壳不再下发 CSP 安全头',
  file: API,
  from: "        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS });",
  to: "        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); // 变异：HTML 壳不下发 CSP",
  expect: ['GET / 的 CSP 响应头必须等于 SECURITY_HEADERS 单源常量'],
  run: HEADERS,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
