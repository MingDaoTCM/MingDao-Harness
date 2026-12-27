// 批九十七（v0.11.0 patch）：安全与 Web 边界审计修复的变异验证（道3：安全/Web）。
//
// 目标：把本版 7 个安全/Web 边界修复逐条改回缺陷，对应回归套件必须当场红，且失败输出里
// 出现该条 `expect` 关键词（关键词 = 断言原文，防止「红是红了，但不是你改坏的那条」）。
//
// 覆盖（10 条）：
//   ① 无令牌沙箱降级门禁失效（与 permission=auto 口径不对称的原始缺陷）；
//   ② 写配置先改内存后写盘（500「未保存」但进程已生效）；
//   ③ Authorization 只掩 Bearer（Basic/Digest/Token 明文进审计/同步）；
//   ④ env 例外排除整个 pwd 段（*_PWD 透传给模型 bash，日志侧却掩）；
//   ⑤ hook 崩溃/不存在时 fail-open（approve 而不是 block）；
//   ⑥ 「可空原子 + 下界重复」整类漏判（`^(a?){30,}$` 放行 → 长文本冻结事件循环）；
//   ⑦ 路径围栏不排除家目录里的凭证/私钥目录（cwd=~ 时零确认读 credentials.json）；
//   ⑧ /api/chat 先 writeHead(200 SSE) 再读 body（坏 JSON/超限都回 200 + error 帧）；
//   ⑨ 断连监听注册太晚（预检窗口里客户端 RST 后仍产生幽灵回合）；
//   ⑩ 断连后 await 边界不收手（锁释放后仍继续请求模型）。
//
// 用法：node test/mutate/batch97-web-security-v0110.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const SAVE_FAIL = () => M.suite('test/config-save-failure.js');
const CRED = () => M.suite('test/credential-hardening.js');
const HOOKS = () => M.suite('test/hooks-hardening.js');
const FREEZE = () => M.suite('test/freeze-hardening.js');
const FENCE = () => M.suite('test/workspace-fence.js');
const WEB = () => M.suite('test/web-robustness.js');

// ① 无令牌沙箱降级门禁失效：safe → off 不再 403（本机任意进程可关沙箱）。
M.mutate({
  name: '① 无令牌沙箱降级门禁失效（safe→off 放行）',
  file: 'src/web/routes/domains/config.js',
  from: '      if (sandboxRank[sbx] < sandboxRank[curSbx] && !tokenAuthEnabled) {',
  to: '      if (false) { // 变异：无令牌降级门禁失效',
  expect: ['无令牌降级沙箱'],
  run: SAVE_FAIL,
});

// ② 写配置先改内存后写盘：500「未保存」但进程内 cfg 已经生效。
M.mutate({
  name: '② 写配置先改内存后写盘（500 但已生效）',
  file: 'src/web/routes/domains/config.js',
  from: "    if (!(await persistConfig(draft))) return true;\n    for (const k of ['model', 'permission', 'sandbox', 'routing', 'contextBudget', 'timeout', 'reasoningByModel', 'notify', 'sync', 'appApi']) {\n      if (draft[k] === undefined) delete cfg[k];\n      else cfg[k] = draft[k];\n    }",
  to: "    // 变异：先提交内存再写盘（原始缺陷形态）\n    for (const k of ['model', 'permission', 'sandbox', 'routing', 'contextBudget', 'timeout', 'reasoningByModel', 'notify', 'sync', 'appApi']) {\n      if (draft[k] === undefined) delete cfg[k];\n      else cfg[k] = draft[k];\n    }\n    if (!(await persistConfig(draft))) return true;",
  expect: ['写盘失败时内存 cfg 必须保持原值'],
  run: SAVE_FAIL,
});

// ③ Authorization 只掩 Bearer：Basic/Digest/Token 的值整段明文。
M.mutate({
  name: '③ Authorization 只掩 Bearer（Basic/Digest 明文）',
  file: 'src/redact.js',
  from: `(?:Bearer|Basic|Token)`,
  to: `(?:Bearer)`,
  expect: ['Basic 裸头 的凭据值必须被掩码'],
  run: CRED,
});

// ④ env 例外排除整个 pwd 段：MYSQL_PWD/REDIS_PWD 透传给模型 bash。
M.mutate({
  name: '④ *_PWD 被 env 侧放行（pwd 段例外）',
  file: 'src/redact.js',
  from: `  if (name === 'PWD') return false;`,
  to: `  if (/PWD$/i.test(name)) return false; // 变异：整个 pwd 段例外`,
  expect: ['MYSQL_PWD 必须被判为敏感 env'],
  run: CRED,
});

// ⑤ hook 崩溃 fail-open：非 0 退出且无输出仍按 approve。
M.mutate({
  name: '⑤ hook 崩溃 fail-open（非 0 退出且无输出仍 approve）',
  file: 'src/hooks.js',
  from: '        if (!String(out).trim() && code !== 0) {',
  to: '        if (false) { // 变异：非 0 退出且无输出仍 approve',
  expect: ['hook exit 3 必须 fail-closed'],
  run: HOOKS,
});

// ⑥ 「可空原子 + 下界重复」漏判：`^(a?){30,}$` 被放行。
M.mutate({
  name: '⑥ 可空组下界重复漏判（^(a?){30,}$ 放行）',
  file: 'src/regex-safety.js',
  from: 'g.quant && g.quant.min > 1 &&',
  to: 'g.quant && g.quant.min > 999999 &&',
  expect: ['恶意 pattern 必须被拒：^(a?){30,}$'],
  run: FREEZE,
});

// ⑦ 围栏不排除凭证目录：cwd=家目录时 read('.mingdao/credentials.json') 返回明文。
M.mutate({
  name: '⑦ 围栏不排除凭证/私钥目录（cwd=~ 零确认读凭证）',
  file: 'src/tools/fs-tools.js',
  from: '  if (isSensitiveTarget(raw, roots)) {',
  to: '  if (false) { // 变异：不排除凭证/私钥目录',
  expect: ['W16：cwd=家目录时 read(.mingdao/credentials.json) 必须拒绝'],
  run: FENCE,
});

// ⑧ /api/chat 先开 SSE 200 再读 body：坏 JSON/超限都变成 200 + error 帧。
M.mutate({
  name: '⑧ /api/chat 请求体错误仍以 200 SSE 开流',
  file: 'src/web/routes/domains/misc.js',
  from: '      const status = Number(e?.status) >= 400 ? Number(e.status) : 400;',
  to: '      const status = 200; // 变异：错误也先 200',
  expect: ['坏 JSON 必须 400'],
  run: WEB,
});

// ⑨ 断连监听注册太晚：预检/发起窗口里客户端 RST 后仍产生幽灵回合。
// v0.11.1：断连监听已从 server.js#handleChat 抽到 web/chat-lifecycle.js，锚点随源码走（缺陷语义不变）。
M.mutate({
  name: '⑨ 断连监听缺失（预检窗口 RST 后仍是幽灵回合）',
  file: 'src/web/chat-lifecycle.js',
  from: "  res.on('close', onClientClose);",
  to: '  void onClientClose; // 变异：不挂断连监听',
  expect: ['断连后回合必须按失败收尾', '断连后不得留下幽灵 running 回合'],
  run: WEB,
});

// ⑩ await 边界不收手：断连标志已置，但 ensureLive() 永远返回 true → 锁释放后照常请求模型。
M.mutate({
  name: '⑩ 断连后 await 边界不收手（幽灵回合继续请求模型）',
  file: 'src/web/chat-lifecycle.js',
  from: '    if (!closed) return true;',
  to: '    if (true) return true; // 变异：await 边界不再收手',
  expect: ['断连后回合必须按失败收尾', '断连后不得再向模型发起回合请求'],
  run: WEB,
});

if (!M.report()) process.exit(1);
