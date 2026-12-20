// 批一百一十（v0.12.6，审计 H-01 / M-04 / H-04 / MDH-M-006）：
//
// ① 【H-01 / M-04】Electron 桌面信任边界：
//    · will-navigate 用 `String(url).startsWith(allowedOrigin)` → `http://127.0.0.1:PORT@evil.example/`
//      userinfo 前缀绕过；同时不处理 will-redirect；
//    · 三个文件 IPC handler 不验证 senderFrame.url / 主框架 / 主窗口 webContents；
//    · 渲染层传入的 root 被直接当成 resolveInside 的边界（root 任意 = 围栏形同虚设）。
// ② 【H-04 / MDH-M-006】Windows 默认 Node 路径（`C:\Program Files\nodejs\node.exe`，含空格）下
//    test/smoke.js 的 hook 夹具仍裸插值 `${process.execPath}`（closeStdinCmd / hooks2 / hooks3），
//    cmd.exe 按空格拆词 → hook 无输出 → fail-closed block → `mingdao update` 必回滚。
//
// 对应回归测试：test/desktop-origin-ipc.js（25 项）与 test/smoke.js §113（hook 夹具 + 引号断言）。
// 覆盖（19 条）：origin 精确比较（5）/ IPC 发送方（4）/ 可信 root（3）/ 统一门（3）/ smoke 引号（4）。
//
// 用法：node test/mutate/batch110-desktop-origin-smoke.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const ORIGIN = () => M.suite('test/desktop-origin-ipc.js');
const SEC113 = () => M.section('113');

// ── ① origin：userinfo 前缀绕过回归（把精确 origin 比较换回 startsWith） ────────────────────
M.mutate({
  name: '① origin：精确 origin 比较换回 raw.startsWith(allowedOrigin)（userinfo 前缀绕过复活）',
  file: 'desktop/file-actions.js',
  from:
    "  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;\n" +
    '  if (u.username || u.password) return false; // 带 userinfo 的 URL 一律拒（含 user:pass@127.0.0.1）\n' +
    '  return u.origin === expected.origin;',
  to:
    "  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;\n" +
    '  return raw.startsWith(allowedOrigin); // 变异：旧的前缀判据（userinfo 形态可绕）',
  expect: ['userinfo 前缀绕过 URL 必须拒绝'],
  run: ORIGIN,
});

// ② 只比 hostname（丢端口）→ 错端口/端口前缀放行
M.mutate({
  name: '② origin：只比 hostname（丢掉端口）→ 错端口/端口前缀放行',
  file: 'desktop/file-actions.js',
  from: '  return u.origin === expected.origin;',
  to: '  return u.hostname === expected.hostname; // 变异：丢端口',
  expect: ['错端口必须拒'],
  run: ORIGIN,
});

// ③ 只比 host（丢协议）→ http↔https 放行
M.mutate({
  name: '③ origin：只比 host（丢协议）→ http↔https 放行',
  file: 'desktop/file-actions.js',
  from: '  return u.origin === expected.origin;',
  to: '  return u.host === expected.host; // 变异：丢协议',
  expect: ['http↔https 必须拒'],
  run: ORIGIN,
});

// ④ allowedOrigin 纯度校验失效 → 带路径/查询的 allowedOrigin 也被当成 origin
M.mutate({
  name: '④ origin：删掉 allowedOrigin 纯度校验 → 带路径/查询的 allowedOrigin 被接受',
  file: 'desktop/file-actions.js',
  from: "  if (expected.username || expected.password || expected.pathname !== '/' || expected.search || expected.hash) return false;",
  to: '  if (false) return false; // 变异：不校验 allowedOrigin 是否为纯 origin',
  expect: ['畸形 allowedOrigin 必须全拒'],
  run: ORIGIN,
});

// ⑤ URL 解析失败 fail-open → 非法 URL 被放行
M.mutate({
  name: '⑤ origin：URL 解析失败改成 return true（fail-open）',
  file: 'desktop/file-actions.js',
  from: '  let u;\n  try {\n    u = new URL(raw);\n  } catch {\n    return false;\n  }',
  to: '  let u;\n  try {\n    u = new URL(raw);\n  } catch {\n    return true; // 变异：解析失败也放行\n  }',
  expect: ['userinfo 变体（嵌套主机名）必须拒'],
  run: ORIGIN,
});

// ── ② IPC 发送方校验 ───────────────────────────────────────────────────────────────────────
// ⑥ 删掉主框架身份校验 → 同源 iframe 也能调 IPC
M.mutate({
  name: '⑥ IPC：删掉 senderFrame === mainFrame 主框架校验 → 同源 iframe 可调 IPC',
  file: 'desktop/file-actions.js',
  from: '    if (!sameWebFrame(frame, mainFrame)) return false;',
  to: '    // 变异：不再校验主框架身份（同源 iframe 可通过）',
  expect: ['同源但非主框架（iframe）必须拒'],
  run: ORIGIN,
});

// ⑦ 删掉发送方 origin 校验 → 跨源页面（导航守卫失效时）仍可用 preload 能力
M.mutate({
  name: '⑦ IPC：删掉 senderFrame.url 的 origin 校验 → 跨源主框架也能调 IPC',
  file: 'desktop/file-actions.js',
  from: '    return isAllowedAppOrigin(frame.url, allowedOrigin);',
  to: '    return true; // 变异：不再校验发送方 origin',
  expect: ['跨源主框架必须拒'],
  run: ORIGIN,
});

// ⑧ 删掉 event.sender === mainWindow.webContents 校验 → 别的 webContents 也能调
M.mutate({
  name: '⑧ IPC：删掉 event.sender === mainWindow.webContents 校验 → 其它 webContents 可调',
  file: 'desktop/file-actions.js',
  from: '    if (event.sender !== wc) return false;',
  to: '    // 变异：不再校验 sender 是主窗口 webContents',
  expect: ['event.sender 不是 mainWindow.webContents → 拒'],
  run: ORIGIN,
});

// ⑨ getter 抛错时 fail-open（框架已销毁/畸形事件不再一律拒）
M.mutate({
  name: '⑨ IPC：isTrustedIpcSender 的 catch 改成 return true（畸形/已销毁框架 fail-open）',
  file: 'desktop/file-actions.js',
  from:
    '    if (typeof frame.url !== \'string\' || !frame.url) return false;\n' +
    '    return isAllowedAppOrigin(frame.url, allowedOrigin);\n' +
    '  } catch {\n' +
    '    return false;\n' +
    '  }\n' +
    '}',
  to:
    '    if (typeof frame.url !== \'string\' || !frame.url) return false;\n' +
    '    return isAllowedAppOrigin(frame.url, allowedOrigin);\n' +
    '  } catch {\n' +
    '    return true; // 变异：getter 抛错也放行\n' +
    '  }\n' +
    '}',
  expect: ['getter 抛错 → 拒'],
  run: ORIGIN,
});

// ── ③ 主进程可信 root（渲染层 root 不能任意指定） ──────────────────────────────────────────
// ⑩ 信任根判定退化成不带分隔符的 startsWith → 前缀近似兄弟目录（trusted-evil）被放行
M.mutate({
  name: '⑩ root：可信根包含判定退化成不带分隔符的 startsWith → 兄弟目录 /a/b-evil 放行',
  file: 'desktop/file-actions.js',
  from: '    if (nr === nt || nr.startsWith(withSep)) return { ok: true, root: realRoot };',
  to: '    if (nr.startsWith(nt)) return { ok: true, root: realRoot }; // 变异：前缀近似兄弟目录也放行',
  expect: ['前缀近似兄弟目录（trusted-evil）必须拒'],
  run: ORIGIN,
});

// ⑪ 允许 root 是可信根的父目录 → root=/（盘根 / 家目录）即整体提权
M.mutate({
  name: '⑪ root：允许 root 是可信根的父目录 → root 取盘根/家目录即提权',
  file: 'desktop/file-actions.js',
  from: '    if (nr === nt || nr.startsWith(withSep)) return { ok: true, root: realRoot };',
  to: '    if (nr === nt || nt.startsWith(nr) || nr.startsWith(withSep)) return { ok: true, root: realRoot }; // 变异：父目录也放行',
  expect: ['可信根的父目录必须拒'],
  run: ORIGIN,
});

// ⑫ 去掉 realpath 规范化 → 可信根内指向外部的软链被当成"在根内"
M.mutate({
  name: '⑫ root：去掉 root 的 realpath 规范化 → 指向可信根外部的软链可逃逸',
  file: 'desktop/file-actions.js',
  from: '  const realRoot = realDirOf(root);\n  if (!realRoot) return { ok: false, reason: \'root 不存在或不是目录\' };',
  to: '  const realRoot = typeof root === \'string\' && path.isAbsolute(root) && root.trim() ? root : null; // 变异：不 realpath\n  if (!realRoot) return { ok: false, reason: \'root 不存在或不是目录\' };',
  // macOS 的 os.tmpdir() 是软链：不 realpath 的 root 会先在 ⑫ 的正例（可信根自身）上失配；
  // Linux 上 /tmp 是实路径，会在 ⑮ 的软链逃逸上被抓。两个关键字都收（按平台任一命中即可）。
  expect: ['root === 可信根 → 通过并回传 realpath', '可信根内的软链指向外部 → realpath 在外 → 拒'],
  run: ORIGIN,
});

// ── ④ 统一 IPC 门（三个 handler 共用） ──────────────────────────────────────────────────────
// ⑬ 门里删掉发送方校验 → 任意 senderFrame 都能进来
M.mutate({
  name: '⑬ gate：删掉统一门里的 isTrustedIpcSender 校验 → 伪造 senderFrame 可调 handler',
  file: 'desktop/file-actions.js',
  from: '      if (!isTrustedIpcSender(event, { allowedOrigin, mainWindow })) {',
  to: '      if (false) { // 变异：不再校验发送方',
  expect: ['非受信 senderFrame.url → 统一拒绝文案'],
  run: ORIGIN,
});

// ⑭ 门里删掉可信 root 校验 → 渲染层任意 root 直接进 handler
M.mutate({
  name: '⑭ gate：删掉统一门里的 trustedRootOf 校验 → 渲染层任意 root 进入 handler',
  file: 'desktop/file-actions.js',
  from: '      if (!trust.ok) {\n        writeLog(\'[file-actions] 拒绝非受信 root channel=\' + channel);\n        return denyRoot(channel, p.path);\n      }',
  to: '      if (false) { // 变异：不再校验可信 root\n        writeLog(\'[file-actions] 拒绝非受信 root channel=\' + channel);\n        return denyRoot(channel, p.path);\n      }',
  expect: ['不可信 root 必须拒'],
  run: ORIGIN,
});

// ⑮ 可信根清单读不到时 fail-open → 把盘根当成可信根
M.mutate({
  name: '⑮ gate：readTrustedRoots 抛错时 catch 改成信任盘根（读不到清单即 fail-open）',
  // v0.12.6（M-11 Windows 腿实测）：本变异"信盘根"取的是 `process.cwd()` 的盘根，而 GitHub Windows
  // runner 的 cwd 在 D:\、os.tmpdir() 在 C:\ → 变异后 D:\ 仍不覆盖 C:\ 下的可信测试目录，
  // trustedRootOf 照常拒 → 测试仍绿（该变异在 Windows 上不可观测）。POSIX 上 cwd 盘根即 `/`，必须抓到。
  skipWhen: () => process.platform === 'win32',
  file: 'desktop/file-actions.js',
  from: "      } catch {\n        roots = []; // 读不到可信根 → 清单为空 → 一律拒（fail-closed）\n      }",
  to: "      } catch {\n        roots = [path.parse(process.cwd()).root]; // 变异：读不到清单就信盘根\n      }",
  expect: ['readTrustedRoots 抛错 → fail-closed 拒绝'],
  run: ORIGIN,
});

// ── ⑤ smoke hook 夹具：process.execPath 必须加引号（H-04 / MDH-M-006） ─────────────────────
// ⑯ helper 去掉 JSON.stringify → 含空格/&/非 ASCII 的 exe 路径裸插值进 shell
M.mutate({
  name: '⑯ smoke：nodeHookCmd 不再 JSON.stringify(exePath) → exe 路径裸插值（空格/&/非 ASCII 拆词）',
  file: 'test/smoke.js',
  from: '        `${JSON.stringify(exePath)} -e ${JSON.stringify(js)}`;',
  to: '        `${exePath} -e ${JSON.stringify(js)}`;',
  expect: ['hook cmd 必须用 JSON.stringify 包裹 exe 路径'],
  run: SEC113,
});

// ⑰ closeStdinCmd 退回裸插值 `${process.execPath}`（H-04 第一处原始形态）
M.mutate({
  name: '⑰ smoke：closeStdinCmd 退回裸插值 `${process.execPath}` → Windows 含空格路径 hook 被拆词',
  file: 'test/smoke.js',
  from: '      const closeStdinCmd = nodeHookCmd(process.execPath, "require(\'node:fs\').closeSync(0); setTimeout(()=>{}, 300)");',
  to: '      const closeStdinCmd = `${process.execPath} -e "require(\'node:fs\').closeSync(0); setTimeout(()=>{}, 300)"`;',
  expect: ['每个 hook 命令都必须以 JSON.stringify(execPath) 加引号开头'],
  run: SEC113,
});

// ⑱ hooks2Cmd 退回裸插值（H-04 原始三处之一；对照 B 的 approve 期望在 Windows 会必败）
M.mutate({
  name: '⑱ smoke：hooks2Cmd 退回裸插值 `${process.execPath}`（H-04 原始三处之一）',
  file: 'test/smoke.js',
  from: '      const hooks2Cmd = nodeHookCmd(process.execPath, "process.stdout.write(\'{\\"decision\\":\\"approve\\"}\')");',
  to: '      const hooks2Cmd = `${process.execPath} -e "process.stdout.write(\'{\\"decision\\":\\"approve\\"}\')"`;',
  expect: ['每个 hook 命令都必须以 JSON.stringify(execPath) 加引号开头'],
  run: SEC113,
});

// ⑲ hooks3Cmd 退回裸插值（H-04 原始三处之一）
M.mutate({
  name: '⑲ smoke：hooks3Cmd 退回裸插值 `${process.execPath}`（H-04 原始三处之一）',
  file: 'test/smoke.js',
  from: '      const hooks3Cmd = nodeHookCmd(process.execPath, "let s=\'\';process.stdin.on(\'data\',d=>s+=d);process.stdin.on(\'end\',()=>process.stdout.write(s.includes(\'payload-marker\')?\'{\\"decision\\":\\"approve\\"}\':\'{\\"decision\\":\\"block\\"}\'))");',
  to: '      const hooks3Cmd = `${process.execPath} -e "let s=\'\';process.stdin.on(\'data\',d=>s+=d);process.stdin.on(\'end\',()=>process.stdout.write(s.includes(\'payload-marker\')?\'{\\"decision\\":\\"approve\\"}\':\'{\\"decision\\":\\"block\\"}\'))"`;',
  expect: ['每个 hook 命令都必须以 JSON.stringify(execPath) 加引号开头'],
  run: SEC113,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
