// v0.12.6（审计 H-01 / M-04）：Electron 导航 origin 前缀绕过 + IPC 不验证发送方 + 信任渲染层 root
// 的独立回归套件（零网络、零 electron、零图形环境）。
//
// 修复前的三处缺陷（审计原文）：
//   ① `will-navigate` 用 `String(url).startsWith(allowedOrigin)`：`http://127.0.0.1:<port>@evil.example/`
//      的字符串前缀为真，但 `new URL(...).origin` 是 `http://evil.example` → 远程页面进入窗口后
//      继承 preload 的 `__MDH_DESKTOP__` 能力；
//   ② 三个 IPC handler 不校验 `event.senderFrame.url` / `event.sender`；
//   ③ `root` 完全由渲染层传入，`resolveInside(root, target)` 只保证 target 在**调用方自己给的** root 里。
//
// 本套件钉住的判据（全部抽在 desktop/file-actions.js 的纯函数里，可零 electron 直测）：
//   · isAllowedAppOrigin  —— `new URL(url).origin === allowedOrigin` 精确比较；
//   · isTrustedIpcSender  —— 主窗口 webContents + 主框架 + 受信 origin（三道都要过）；
//   · trustedRootOf       —— 渲染层 root 必须落在主进程自持可信根内；
//   · createFileIpcGate   —— 三个 handler 的统一注册器（发送方/root/载荷校验只做一处）；
//   · 源码绊线            —— will-navigate/will-redirect、统一 wrapper、preload 不暴露 ipcRenderer；
//   · 行为级             —— 用假 ipcMain/event 跑整条门（拒绝/放行/日志/畸形载荷/fail-closed）。
//
// 诚实边界：真实 Electron 的 `event.senderFrame` 身份、`will-redirect` 触发时机与窗口导航行为
// 仍需真机/Playwright-electron 级验证（本套件无法起 Electron，见报告"未验证边界"）。
// run-all 条目（由 lead 加入 test/run-all.mjs，本文件不自行登记）：
//   ['desktop-origin-ipc', 'node', ['test/desktop-origin-ipc.js']],
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLinkSupport } from './_link-support.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const F = await import(pathToFileURL(path.join(root, 'desktop', 'file-actions.js')).href);
const mainSrc = fs.readFileSync(path.join(root, 'desktop', 'main.js'), 'utf8');
const fileActionsSrc = fs.readFileSync(path.join(root, 'desktop', 'file-actions.js'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(root, 'desktop', 'preload.cjs'), 'utf8');

// 源码绊线不能被打进注释里的"反向示例"骗到（main.js 的注释引用了修复前的 startsWith 写法）：
// 去掉整行注释（//、*、/* 开头）后再做代码级匹配。
const stripCommentLines = (/** @type {string} */ src) =>
  src
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
const mainCode = stripCommentLines(mainSrc);
const preloadCode = stripCommentLines(preloadSrc);
const fileActionsCode = stripCommentLines(fileActionsSrc);

let passed = 0;
const ok = (/** @type {string} */ name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

const ALLOWED = 'http://127.0.0.1:3210';

/** 临时目录登记表（断言失败也清掉，不把垃圾留在用户目录）。 */
const cleanups = [];
const tmp = (/** @type {string} */ tag) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `mingdao-origin-${tag}-`));
  cleanups.push(d);
  return d;
};

const links = createLinkSupport();

try {
  // ---------- ① origin 精确比较：userinfo 前缀绕过必须死 ----------
  {
    // 回归断言直接打在 Node 的 WHATWG URL 上：字符串前缀为真的 URL，真实 origin 是攻击者主机。
    const evil = 'http://127.0.0.1:3210@evil.example/';
    assert.equal(evil.startsWith(ALLOWED), true, '（前置）该 URL 的字符串前缀确实能以旧 startsWith 判据骗过');
    assert.equal(new URL(evil).origin, 'http://evil.example', '（前置）真实 origin 是攻击者主机，不是回环');
    assert.equal(new URL(evil).origin === ALLOWED, false, '（前置）精确 origin 比较必须不相等');
    assert.equal(F.isAllowedAppOrigin(evil, ALLOWED), false, 'userinfo 前缀绕过 URL 必须拒绝');
    // 同款变体：userinfo 用别的数/主机名、附加端口差一截
    assert.equal(F.isAllowedAppOrigin('http://127.0.0.1:3210@127.0.0.1:3210.evil.example/', ALLOWED), false, 'userinfo 变体（嵌套主机名）必须拒（解析失败按拒处理）');
    assert.equal(F.isAllowedAppOrigin('http://127.0.0.1:32100.x@evil.example/', ALLOWED), false, 'userinfo 变体（端口前缀主机）必须拒');
    ok('① origin：userinfo 前缀绕过（127.0.0.1:PORT@evil.example）被精确 origin 比较拒绝');
  }

  // ---------- ② origin 正例：本 origin 的路径/查询/片段/裸 origin 都放行 ----------
  {
    assert.equal(F.isAllowedAppOrigin(ALLOWED, ALLOWED), true, '裸 origin 必须放行');
    assert.equal(F.isAllowedAppOrigin(ALLOWED + '/', ALLOWED), true, '根路径必须放行');
    assert.equal(F.isAllowedAppOrigin(ALLOWED + '/?token=abc', ALLOWED), true, '带查询串（页面真实地址）必须放行');
    assert.equal(F.isAllowedAppOrigin(ALLOWED + '/chat#x', ALLOWED), true, '带路径/片段必须放行');
    assert.equal(F.isAllowedAppOrigin(new URL(ALLOWED + '/x'), ALLOWED), true, 'URL 实例也接受');
    // 允许协议为 https 的 allowedOrigin 时同源才放行（构造上支持，不是写死 http）
    assert.equal(F.isAllowedAppOrigin('https://127.0.0.1:3210/x', 'https://127.0.0.1:3210'), true, 'https allowedOrigin 的 https URL 同源必须放行');
    ok('② origin 正例：本 origin 的裸地址 / 路径 / 查询 / 片段全部放行（含 URL 实例与 https allowedOrigin）');
  }

  // ---------- ③ origin 拒绝：同 host 带 userinfo / 错端口 / 相似主机名 / 子域 ----------
  {
    assert.equal(F.isAllowedAppOrigin('http://user:pass@127.0.0.1:3210/', ALLOWED), false, '同 host 但带 userinfo 的 URL 一律拒');
    assert.equal(F.isAllowedAppOrigin('http://127.0.0.1:3211/', ALLOWED), false, '错端口必须拒');
    assert.equal(F.isAllowedAppOrigin('http://127.0.0.1:32100/', ALLOWED), false, '端口前缀（32100）必须拒');
    assert.equal(F.isAllowedAppOrigin('http://127.0.0.1:3210.evil.example/', ALLOWED), false, '主机名后缀相似形态必须拒');
    assert.equal(F.isAllowedAppOrigin('http://127.0.0.1.evil.example:3210/', ALLOWED), false, '相似主机名必须拒');
    assert.equal(F.isAllowedAppOrigin('http://evil.example:3210/', ALLOWED), false, '换主机必须拒');
    assert.equal(F.isAllowedAppOrigin('http://sub.127.0.0.1:3210/', ALLOWED), false, '子域形态必须拒');
    assert.equal(F.isAllowedAppOrigin('http://localhost:3210/', ALLOWED), false, 'allowedOrigin 是 127.0.0.1 时 localhost 不同源，必须拒');
    assert.equal(F.isAllowedAppOrigin('http://[::1]:3210/', ALLOWED), false, 'IPv6 回环与 127.0.0.1 不同源，必须拒');
    ok('③ origin 拒绝：userinfo 同 host / 错端口 / 端口前缀 / 主机名后缀 / 子域 / localhost / IPv6');
  }

  // ---------- ④ origin 拒绝：http↔https 与非 http(s) scheme ----------
  {
    assert.equal(F.isAllowedAppOrigin('https://127.0.0.1:3210/', ALLOWED), false, 'http↔https 必须拒');
    assert.equal(F.isAllowedAppOrigin('http://127.0.0.1:3210/', 'https://127.0.0.1:3210'), false, 'allowedOrigin 为 https 时 http 必须拒');
    for (const u of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,<script>alert(1)</script>',
      'blob:http://127.0.0.1:3210/abc',
      'ws://127.0.0.1:3210/',
      'wss://127.0.0.1:3210/',
      'chrome://gpu',
      'about:blank',
    ]) {
      assert.equal(F.isAllowedAppOrigin(u, ALLOWED), false, `非 http(s) scheme 必须拒：${u}`);
    }
    ok('④ origin 拒绝：http↔https、javascript:/file:/data:/blob:/ws:/wss:/chrome:/about: 全部拒');
  }

  // ---------- ⑤ origin 拒绝：解析失败 / 畸形输入 / 畸形 allowedOrigin ----------
  {
    for (const u of ['', '   ', 'not a url', '//127.0.0.1:3210/x', 'http://', 'http://127.0.0.1:99999/', null, undefined, 42, {}, []]) {
      assert.equal(F.isAllowedAppOrigin(/** @type {any} */ (u), ALLOWED), false, `非法 URL 输入必须拒：${JSON.stringify(u)}`);
    }
    for (const a of ['', null, undefined, 42, 'not-a-url', 'javascript:alert(1)', 'file:///tmp', ALLOWED + '/path', ALLOWED + '/?x=1']) {
      assert.equal(F.isAllowedAppOrigin(ALLOWED + '/', /** @type {any} */ (a)), false, `畸形 allowedOrigin 必须全拒：${JSON.stringify(a)}`);
    }
    ok('⑤ origin 拒绝：解析失败 / 空白 / 非字符串 / 畸形 allowedOrigin（带路径/查询或非 http）全拒');
  }

  // ---------- ⑥ origin：WHATWG 归一到同一个回环 origin 的写法放行（不是跨源） ----------
  {
    // 这些写法经 WHATWG URL 归一后 host 就是 127.0.0.1:3210 —— 与 allowedOrigin **同一个源**。
    // 断言它们为 true 是为了钉住判据是"比较 origin"而不是"字符串比 host"（否则反而误拒正常回环写法）。
    assert.equal(new URL('http://2130706433:3210/').origin, ALLOWED, '（前置）十进制 IP 归一到 127.0.0.1');
    assert.equal(F.isAllowedAppOrigin('http://2130706433:3210/', ALLOWED), true, '十进制回环 IP 与 allowedOrigin 同源，放行');
    assert.equal(F.isAllowedAppOrigin('http://127.1:3210/', ALLOWED), true, '短回环 IP 与 allowedOrigin 同源，放行');
    // 反斜杠会被 WHATWG 当成路径分隔符：整串仍落在回环 host 上（不是 userinfo 绕过）。
    assert.equal(new URL('http://127.0.0.1:3210\\@evil.example/').origin, ALLOWED, '（前置）反斜杠形态归一后仍是本 origin');
    assert.equal(F.isAllowedAppOrigin('http://127.0.0.1:3210\\@evil.example/', ALLOWED), true, '反斜杠形态是回环路径（/@evil.example），同源放行');
    ok('⑥ origin：十进制/短写回环 IP 与反斜杠形态经 WHATWG 归一后仍是本 origin（证明不是字符串比 host）');
  }

  // ---------- ⑦ IPC 发送方：主窗口主框架 + 受信 origin → 通过 ----------
  {
    const frame = { url: ALLOWED + '/?token=secret-token-xyz', frameTreeNodeId: 1, processId: 10, routingId: 2 };
    const wc = { mainFrame: frame };
    const mainWindow = { webContents: wc };
    assert.equal(F.isTrustedIpcSender({ sender: wc, senderFrame: frame }, { allowedOrigin: ALLOWED, mainWindow }), true, '主窗口主框架的同源事件必须通过');
    ok('⑦ IPC 发送方正例：event.sender === mainWindow.webContents 且 senderFrame === mainFrame 且 origin 精确一致');
  }

  // ---------- ⑧ IPC 发送方：非受信 origin 的主框架（含 userinfo 绕过）→ 拒 ----------
  {
    const frame = { url: 'http://evil.example/?x=1', frameTreeNodeId: 1 };
    const wc = { mainFrame: frame };
    const mainWindow = { webContents: wc };
    assert.equal(F.isTrustedIpcSender({ sender: wc, senderFrame: frame }, { allowedOrigin: ALLOWED, mainWindow }), false, '跨源主框架必须拒');
    // 导航守卫若失效，页面被导航到 userinfo 形态的地址：origin 实为 evil.example，IPC 仍必须拒。
    const bypass = { url: 'http://127.0.0.1:3210@evil.example/', frameTreeNodeId: 1 };
    const wc2 = { mainFrame: bypass };
    assert.equal(F.isTrustedIpcSender({ sender: wc2, senderFrame: bypass }, { allowedOrigin: ALLOWED, mainWindow: { webContents: wc2 } }), false, 'userinfo 绕过形态的 senderFrame.url 必须拒（纵深防御）');
    // 其它回环端口（本机别的服务）也不行
    const otherPort = { url: 'http://127.0.0.1:3211/', frameTreeNodeId: 1 };
    const wc3 = { mainFrame: otherPort };
    assert.equal(F.isTrustedIpcSender({ sender: wc3, senderFrame: otherPort }, { allowedOrigin: ALLOWED, mainWindow: { webContents: wc3 } }), false, '错端口 senderFrame 必须拒');
    ok('⑧ IPC 发送方：跨源 senderFrame / userinfo 绕过形态 / 错端口 → 全部拒绝');
  }

  // ---------- ⑨ IPC 发送方：同源 iframe 也拒（主框架身份） ----------
  {
    const mainFrame = { url: ALLOWED + '/', frameTreeNodeId: 1 };
    const iframe = { url: ALLOWED + '/frame.html', frameTreeNodeId: 2 };
    const wc = { mainFrame };
    const mainWindow = { webContents: wc };
    assert.equal(F.isTrustedIpcSender({ sender: wc, senderFrame: iframe }, { allowedOrigin: ALLOWED, mainWindow }), false, '同源但非主框架（iframe）必须拒');
    // frameTreeNodeId 兜底：同一个框架的另一个 JS 包装对象仍算主框架；不同 id 一律不算。
    const sameFrameClone = { url: ALLOWED + '/', frameTreeNodeId: 1 };
    assert.equal(F.isTrustedIpcSender({ sender: wc, senderFrame: sameFrameClone }, { allowedOrigin: ALLOWED, mainWindow }), true, 'frameTreeNodeId 相同视为同一主框架（身份兜底）');
    assert.equal(F.isTrustedIpcSender({ sender: wc, senderFrame: { url: ALLOWED + '/', frameTreeNodeId: 99 } }, { allowedOrigin: ALLOWED, mainWindow }), false, 'frameTreeNodeId 不同 → 非主框架，拒');
    ok('⑨ IPC 发送方：同源 iframe 也拒；frameTreeNodeId 相同时才按主框架接受（身份兜底）');
  }

  // ---------- ⑩ IPC 发送方：其它 webContents / 缺字段 / 类型不对 → 拒 ----------
  {
    const mainFrame = { url: ALLOWED + '/', frameTreeNodeId: 1 };
    const wc = { mainFrame };
    const mainWindow = { webContents: wc };
    assert.equal(F.isTrustedIpcSender({ sender: { mainFrame }, senderFrame: mainFrame }, { allowedOrigin: ALLOWED, mainWindow }), false, 'event.sender 不是 mainWindow.webContents → 拒');
    assert.equal(F.isTrustedIpcSender({ sender: wc, senderFrame: null }, { allowedOrigin: ALLOWED, mainWindow }), false, 'senderFrame 为 null → 拒');
    assert.equal(F.isTrustedIpcSender({ sender: wc }, { allowedOrigin: ALLOWED, mainWindow }), false, '缺 senderFrame → 拒');
    assert.equal(F.isTrustedIpcSender({ sender: wc, senderFrame: { url: '', frameTreeNodeId: 1 } }, { allowedOrigin: ALLOWED, mainWindow }), false, 'senderFrame.url 为空 → 拒');
    assert.equal(F.isTrustedIpcSender({ sender: wc, senderFrame: { url: 'about:blank', frameTreeNodeId: 1 } }, { allowedOrigin: ALLOWED, mainWindow }), false, 'about:blank 的主框架 → 拒');
    assert.equal(F.isTrustedIpcSender({ sender: wc, senderFrame: mainFrame }, { allowedOrigin: ALLOWED, mainWindow: { webContents: {} } }), false, 'mainWindow 没有 mainFrame → 拒');
    ok('⑩ IPC 发送方：其它 webContents / senderFrame null / 空 url / about:blank / 缺 mainFrame → 全拒');
  }

  // ---------- ⑪ IPC 发送方：畸形对象 / getter 抛错 / 缺参 → fail-closed ----------
  {
    const mainFrame = { url: ALLOWED + '/', frameTreeNodeId: 1 };
    const wc = { mainFrame };
    const mainWindow = { webContents: wc };
    const throwingFrame = {};
    Object.defineProperty(throwingFrame, 'url', { get() { throw new Error('frame destroyed'); } });
    const throwingFrame2 = {};
    Object.defineProperty(throwingFrame2, 'frameTreeNodeId', { get() { throw new Error('destroyed'); } });
    const throwingEvent = { sender: wc };
    Object.defineProperty(throwingEvent, 'senderFrame', { get() { throw new Error('destroyed'); } });
    assert.equal(F.isTrustedIpcSender(null, { allowedOrigin: ALLOWED, mainWindow }), false, 'event=null → 拒');
    assert.equal(F.isTrustedIpcSender(undefined, { allowedOrigin: ALLOWED, mainWindow }), false, 'event=undefined → 拒');
    assert.equal(F.isTrustedIpcSender({ sender: wc, senderFrame: mainFrame }, null), false, 'options 缺失 → 拒');
    assert.equal(F.isTrustedIpcSender({ sender: wc, senderFrame: mainFrame }, { allowedOrigin: ALLOWED }), false, '缺 mainWindow → 拒');
    assert.equal(F.isTrustedIpcSender(throwingEvent, { allowedOrigin: ALLOWED, mainWindow }), false, 'event.senderFrame getter 抛错 → 拒');
    assert.equal(F.isTrustedIpcSender({ sender: wc, senderFrame: throwingFrame }, { allowedOrigin: ALLOWED, mainWindow }), false, 'frame.url getter 抛错 → 拒');
    assert.equal(F.isTrustedIpcSender({ sender: wc, senderFrame: throwingFrame2 }, { allowedOrigin: ALLOWED, mainWindow }), false, 'frame.frameTreeNodeId getter 抛错 → 拒');
    ok('⑪ IPC 发送方 fail-closed：null/缺参/缺 mainWindow/getter 抛错（框架已销毁）一律拒');
  }

  // ---------- ⑫ trustedRootOf 正例：等于可信根 / 其子目录 / 尾斜杠 → 返回 canonical realpath ----------
  {
    const base = tmp('roots-ok');
    const trusted = path.join(base, 'trusted');
    const sub = path.join(trusted, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    const realTrusted = fs.realpathSync(trusted);
    const realSub = fs.realpathSync(sub);
    assert.deepEqual(F.trustedRootOf(trusted, [trusted]), { ok: true, root: realTrusted }, 'root === 可信根 → 通过并回传 realpath');
    assert.deepEqual(F.trustedRootOf(trusted + path.sep, [trusted]), { ok: true, root: realTrusted }, '尾斜杠也必须通过（realpath 归一）');
    assert.deepEqual(F.trustedRootOf(sub, [trusted]), { ok: true, root: realSub }, '可信根的子目录 → 通过（只会收窄范围）并回传自身 realpath（不收宽到父根）');
    assert.deepEqual(F.trustedRootOf(sub, new Set([trusted])), { ok: true, root: realSub }, 'trustedRoots 传 Set 也接受');
    // 多可信根：命中其中任意一个即可
    const second = path.join(base, 'second');
    fs.mkdirSync(second);
    assert.deepEqual(F.trustedRootOf(second, [trusted, second]), { ok: true, root: fs.realpathSync(second) }, '多个可信根命中任意一个即可');
    ok('⑫ trustedRootOf 正例：等于可信根 / 子目录 / 尾斜杠 / Set 输入 → 通过并返回 canonical root（子目录不收宽到父根）');
  }

  // ---------- ⑬ trustedRootOf 拒绝：父目录 / 前缀近似兄弟 / 外部目录 / `..` 穿越 ----------
  {
    const base = tmp('roots-deny');
    const trusted = path.join(base, 'trusted');
    const sub = path.join(trusted, 'sub');
    const other = path.join(base, 'other');
    const sibling = trusted + '-evil';
    fs.mkdirSync(sub, { recursive: true });
    fs.mkdirSync(other, { recursive: true });
    fs.mkdirSync(sibling, { recursive: true });
    assert.equal(F.trustedRootOf(base, [trusted]).ok, false, '可信根的父目录必须拒（否则 root=家目录/盘根即提权）');
    assert.equal(F.trustedRootOf(sibling, [trusted]).ok, false, '前缀近似兄弟目录（trusted-evil）必须拒（不是 startsWith 字符串比较）');
    assert.equal(F.trustedRootOf(other, [trusted]).ok, false, '完全在外的目录必须拒');
    assert.equal(F.trustedRootOf(path.join(trusted, '..', 'other'), [trusted]).ok, false, '`..` 穿越到外部必须拒');
    assert.equal(F.trustedRootOf(path.join(sub, '..', '..', 'other'), [trusted]).ok, false, '多级 `..` 穿越必须拒');
    assert.equal(F.trustedRootOf(path.join(base, 'nope'), [trusted]).ok, false, '可信根下不存在的目录（realpath 失败）必须拒');
    ok('⑬ trustedRootOf 拒绝：父目录 / 兄弟前缀目录 / 外部目录 / `..` 穿越 / 不存在子目录');
  }

  // ---------- ⑭ trustedRootOf 拒绝：非法 root / 文件当 root / 无效可信条目被忽略 ----------
  {
    const base = tmp('roots-bad');
    const trusted = path.join(base, 'trusted');
    fs.mkdirSync(trusted, { recursive: true });
    const file = path.join(trusted, 'a.txt');
    fs.writeFileSync(file, 'x');
    for (const bad of ['', '   ', null, undefined, 42, {}, [], 'relative/path', path.join(trusted, 'a\0b')]) {
      assert.equal(F.trustedRootOf(/** @type {any} */ (bad), [trusted]).ok, false, `非法 root 必须拒：${JSON.stringify(bad)}`);
    }
    assert.equal(F.trustedRootOf(file, [trusted]).ok, false, 'root 是普通文件 → 拒');
    assert.equal(F.trustedRootOf(trusted, null).ok, false, 'trustedRoots=null → 空清单 → 拒');
    assert.equal(F.trustedRootOf(trusted, 'not-a-list').ok, false, 'trustedRoots 非列表 → 空清单 → 拒');
    // 无效的可信根条目（不存在/文件/相对）被忽略，不会把清单判成"空=全放行"。
    assert.equal(F.trustedRootOf(trusted, ['', null, path.join(base, 'missing'), file, 'relative', trusted]).ok, true, '无效条目忽略，有效条目仍生效');
    assert.equal(F.trustedRootOf(trusted, ['', null, path.join(base, 'missing'), file, 'relative']).ok, false, '可信清单全是无效条目 → 拒（绝不 fail-open）');
    // 文件系统根不在可信清单时不能当 root（审计 PoC 的 `root='C:\\'` / `/`）。
    const fsRoot = path.parse(base).root;
    assert.equal(F.trustedRootOf(fsRoot, [trusted]).ok, false, '盘根/文件系统根不在可信清单时必须拒');
    ok('⑭ trustedRootOf：非法 root / 文件当 root / null 或非列表 trustedRoots / 无效可信条目 / 盘根 → 全拒（fail-closed）');
  }

  // ---------- ⑮ trustedRootOf：符号链接逃逸（realpath 判定） ----------
  {
    // 用 realpath 之后的 base：macOS 的 os.tmpdir() 是 /var → /private/var 的软链，
    // 若 base 不归一，"root 不 realpath" 的变异会被这条软链巧合地挡住（测试就抓不到它了）。
    const base = fs.realpathSync(tmp('roots-link'));
    const trusted = path.join(base, 'trusted');
    const outside = path.join(base, 'outside');
    fs.mkdirSync(trusted, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
    let symlinkChecked = false;
    if (links.supported()) {
      const linkOut = path.join(trusted, 'link-out');
      assert.ok(links.makeLink(outside, linkOut, 'dir'), '本机支持软链时创建目录软链必须成功');
      assert.equal(F.trustedRootOf(linkOut, [trusted]).ok, false, '可信根内的软链指向外部 → realpath 在外 → 拒');
      const inner = path.join(trusted, 'inner');
      fs.mkdirSync(inner, { recursive: true });
      const linkIn = path.join(trusted, 'link-in');
      assert.ok(links.makeLink(inner, linkIn, 'dir'), '创建指向可信根内部的软链必须成功');
      const r = F.trustedRootOf(linkIn, [trusted]);
      assert.equal(r.ok, true, '软链指向可信根内部 → realpath 仍在可信根内 → 通过');
      assert.equal(r.ok && r.root, fs.realpathSync(inner), '返回的 root 必须是 realpath（不是软链路径）');
      symlinkChecked = true;
    }
    ok(`⑮ trustedRootOf：符号链接逃逸按 realpath 拒绝${symlinkChecked ? '' : '（本机不支持软链，仅跳过软链子断言）'}`);
  }

  // ---------- ⑯ 统一门正例：可信发送方 + 可信 root → handler 收到规范化 root ----------
  {
    const base = tmp('gate-ok');
    const trusted = path.join(base, 'trusted');
    fs.mkdirSync(trusted, { recursive: true });
    const realTrusted = fs.realpathSync(trusted);
    const mainFrame = { url: ALLOWED + '/', frameTreeNodeId: 1 };
    const wc = { mainFrame };
    const mainWindow = { webContents: wc };
    /** @type {Array<{ch: string, fn: any}>} */
    const handled = [];
    const ipcMain = {
      removed: /** @type {string[]} */ ([]),
      removeHandler(/** @type {string} */ ch) { this.removed.push(ch); },
      handle(/** @type {string} */ ch, /** @type {any} */ fn) { handled.push({ ch, fn }); },
    };
    const logs = [];
    const register = F.createFileIpcGate({
      ipcMain,
      allowedOrigin: ALLOWED,
      mainWindow,
      readTrustedRoots: async () => [trusted],
      log: (/** @type {string} */ l) => logs.push(l),
      deny: (/** @type {string} */ ch, /** @type {any} */ target) => ({ ok: false, error: '越界路径', ch, target }),
    });
    let handlerCalls = 0;
    let seenPayload = null;
    let seenRoot = null;
    register('mdh:test-ok', async (/** @type {any} */ payload, /** @type {string} */ r) => {
      handlerCalls += 1;
      seenPayload = payload;
      seenRoot = r;
      return { ok: true, echo: payload.path };
    });
    assert.deepEqual(handled.map((h) => h.ch), ['mdh:test-ok'], 'register 必须用同一通道名 ipcMain.handle');
    assert.deepEqual(ipcMain.removed, ['mdh:test-ok'], '注册前必须先 removeHandler（重复注册守卫）');
    const fn = handled[0].fn;
    const payload = { path: path.join(trusted, 'a.txt'), root: trusted };
    const res = await fn({ sender: wc, senderFrame: mainFrame }, payload);
    assert.deepEqual(res, { ok: true, echo: payload.path }, '受信事件 + 可信 root：handler 的返回值原样透传');
    assert.equal(handlerCalls, 1, '受信事件必须真的调用 handler');
    assert.equal(seenRoot, realTrusted, 'handler 收到的 root 必须是主进程规范化后的 realpath（不是渲染层原串）');
    assert.deepEqual(seenPayload, payload, 'handler 收到原始载荷（含 path/defaultName 等字段）');
    assert.equal(logs.length, 0, '放行路径不写拒绝日志');
    ok('⑯ 统一门正例：先 removeHandler 再 handle；受信事件 + 可信 root → handler 收到 canonical root 且结果透传');
  }

  // ---------- ⑰ 统一门：伪造 senderFrame.url 非受信 → 拒绝，handler 不执行，日志不含敏感信息 ----------
  {
    const base = tmp('gate-sender');
    const trusted = path.join(base, 'trusted');
    fs.mkdirSync(trusted, { recursive: true });
    const mainFrame = { url: ALLOWED + '/?token=secret-token-xyz', frameTreeNodeId: 1 };
    const wc = { mainFrame };
    const mainWindow = { webContents: wc };
    /** @type {Map<string, any>} */
    const handlers = new Map();
    const ipcMain = {
      removeHandler(/** @type {string} */ ch) { handlers.delete(ch); },
      handle(/** @type {string} */ ch, /** @type {any} */ fn) { handlers.set(ch, fn); },
    };
    const logs = [];
    const register = F.createFileIpcGate({
      ipcMain,
      allowedOrigin: ALLOWED,
      mainWindow,
      readTrustedRoots: async () => [trusted],
      log: (/** @type {string} */ l) => logs.push(l),
    });
    let called = 0;
    register('mdh:test-sender', async () => { called += 1; return { ok: true }; });
    const fn = handlers.get('mdh:test-sender');
    // 伪造：导航守卫若失效把页面带到 evil，senderFrame.url 就是 evil —— 必须拒。
    const forgedFrame = { url: 'http://127.0.0.1:3210@evil.example/', frameTreeNodeId: 1 };
    const r1 = await fn({ sender: wc, senderFrame: forgedFrame }, { path: path.join(trusted, 'x'), root: trusted });
    assert.deepEqual(r1, { ok: false, error: '拒绝：非受信来源' }, '非受信 senderFrame.url → 统一拒绝文案');
    // 伪造：同源 iframe（senderFrame≠mainFrame）→ 拒。
    const iframe = { url: ALLOWED + '/', frameTreeNodeId: 2 };
    const r2 = await fn({ sender: wc, senderFrame: iframe }, { path: path.join(trusted, 'x'), root: trusted });
    assert.deepEqual(r2, { ok: false, error: '拒绝：非受信来源' }, '同源 iframe 也按"非受信来源"拒');
    // 伪造：别的 webContents → 拒。
    const r3 = await fn({ sender: { mainFrame }, senderFrame: mainFrame }, { path: path.join(trusted, 'x'), root: trusted });
    assert.deepEqual(r3, { ok: false, error: '拒绝：非受信来源' }, '其它 webContents 也按"非受信来源"拒');
    assert.equal(called, 0, '发送方校验失败时 handler 绝不能被调用（零系统调用）');
    // 日志只记通道名：不泄露 token（在合法 frame URL 里）/ 伪造 URL / 路径。
    assert.ok(logs.length >= 3, '每次拒绝都应写一条审计日志');
    for (const line of logs) {
      assert.ok(line.includes('mdh:test-sender'), '审计日志必须能定位通道');
      assert.ok(line.includes('非受信 IPC 来源'), '审计日志必须说明拒绝原因');
      assert.ok(!line.includes('secret-token-xyz'), '审计日志不得泄露访问令牌');
      assert.ok(!line.includes('evil.example'), '审计日志不得写攻击者 URL');
      assert.ok(!line.includes(path.join(trusted, 'x')), '审计日志不得写交付物路径');
    }
    ok('⑰ 统一门：伪造 senderFrame.url（userinfo 形态）/ 同源 iframe / 其它 webContents → {ok:false,error:"拒绝：非受信来源"}，handler 不执行，日志仅通道名');
  }

  // ---------- ⑱ 统一门：受信发送方 + 不可信 root → 拒绝，handler 不执行 ----------
  {
    const base = tmp('gate-root');
    const trusted = path.join(base, 'trusted');
    const outside = path.join(base, 'outside');
    fs.mkdirSync(trusted, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    const mainFrame = { url: ALLOWED + '/', frameTreeNodeId: 1 };
    const wc = { mainFrame };
    const mainWindow = { webContents: wc };
    /** @type {Map<string, any>} */
    const handlers = new Map();
    const ipcMain = {
      removeHandler(/** @type {string} */ ch) { handlers.delete(ch); },
      handle(/** @type {string} */ ch, /** @type {any} */ fn) { handlers.set(ch, fn); },
    };
    /** @type {string[]} */
    const logs = [];
    /** @type {Array<{channel: string, target: any}>} */
    const denied = [];
    const register = F.createFileIpcGate({
      ipcMain,
      allowedOrigin: ALLOWED,
      mainWindow,
      readTrustedRoots: async () => [trusted],
      log: (/** @type {string} */ l) => logs.push(l),
      deny: (/** @type {string} */ ch, /** @type {any} */ target) => { denied.push({ channel: ch, target }); return { ok: false, error: '越界路径' }; },
    });
    let called = 0;
    register('mdh:test-root', async () => { called += 1; return { ok: true }; });
    const fn = handlers.get('mdh:test-root');
    const secretTarget = path.join(outside, 'secret.txt');
    // 审计 PoC 形态：root 由渲染层任意指定为盘根/外部目录，target 在其内 —— 旧实现会放行。
    for (const badRoot of [outside, path.dirname(trusted), path.parse(base).root, 'relative-root']) {
      const r = await fn({ sender: wc, senderFrame: mainFrame }, { path: secretTarget, root: badRoot });
      assert.deepEqual(r, { ok: false, error: '越界路径' }, `不可信 root 必须拒：${badRoot}`);
    }
    // 换 root 为自己家目录/临时目录也不行（不在主进程可信清单里）
    const rHome = await fn({ sender: wc, senderFrame: mainFrame }, { path: secretTarget, root: os.homedir() });
    assert.deepEqual(rHome, { ok: false, error: '越界路径' }, '渲染层把 root 换成 home 目录也必须拒');
    assert.equal(called, 0, 'root 校验失败时 handler 绝不能被调用');
    assert.ok(denied.length >= 5, '每次 root 拒绝都应走 deny（保持 {ok:false,error:"越界路径"} 文案与审计日志）');
    assert.equal(denied[0].channel, 'mdh:test-root', 'deny 必须收到通道名（拒绝日志可定位）');
    assert.ok(logs.some((l) => l.includes('拒绝非受信 root') && l.includes('mdh:test-root')), 'root 拒绝必须写"非受信 root"审计日志（只记通道名）');
    for (const l of logs) {
      assert.ok(!l.includes('secret.txt'), 'root 拒绝日志不得写目标路径');
      assert.ok(!l.includes(outside), 'root 拒绝日志不得写渲染层给的 root 路径');
    }
    ok('⑱ 统一门：受信发送方 + 任意 root（外部目录/父目录/盘根/相对路径/home）→ 拒，handler 不执行，deny 保持"越界路径"');
  }

  // ---------- ⑲ 统一门：畸形载荷 / readTrustedRoots 抛错 / 异步清单 → fail-closed ----------
  {
    const base = tmp('gate-bad');
    const trusted = path.join(base, 'trusted');
    fs.mkdirSync(trusted, { recursive: true });
    const mainFrame = { url: ALLOWED + '/', frameTreeNodeId: 1 };
    const wc = { mainFrame };
    const mainWindow = { webContents: wc };
    /** @type {Map<string, any>} */
    const handlers = new Map();
    const ipcMain = {
      removeHandler(/** @type {string} */ ch) { handlers.delete(ch); },
      handle(/** @type {string} */ ch, /** @type {any} */ fn) { handlers.set(ch, fn); },
    };
    /** @type {string[]} */
    const logs = [];
    let failRead = false;
    const register = F.createFileIpcGate({
      ipcMain,
      allowedOrigin: ALLOWED,
      mainWindow,
      readTrustedRoots: async () => { if (failRead) throw new Error('registry locked'); return [trusted]; },
      log: (/** @type {string} */ l) => logs.push(l),
      deny: () => ({ ok: false, error: '越界路径' }),
    });
    let called = 0;
    register('mdh:test-bad', async () => { called += 1; return { ok: true }; });
    const fn = handlers.get('mdh:test-bad');
    // 畸形载荷当空对象（不因 TypeError 崩主进程）→ root 缺失 → 拒。
    for (const badPayload of [null, undefined, 42, 'str', [], true]) {
      const r = await fn({ sender: wc, senderFrame: mainFrame }, badPayload);
      assert.deepEqual(r, { ok: false, error: '越界路径' }, `畸形载荷必须被当空对象并拒绝：${JSON.stringify(badPayload)}`);
    }
    // 可信根清单读取抛错 → 空清单 → 一律拒（绝不因读不到清单而放行）。
    failRead = true;
    const rThrow = await fn({ sender: wc, senderFrame: mainFrame }, { path: path.join(trusted, 'a.txt'), root: trusted });
    assert.deepEqual(rThrow, { ok: false, error: '越界路径' }, 'readTrustedRoots 抛错 → fail-closed 拒绝');
    assert.equal(called, 0, '上述失败路径 handler 都不能执行');
    ok('⑲ 统一门 fail-closed：畸形载荷（null/数字/数组…）→ 当空对象拒绝；readTrustedRoots 抛错 → 空清单全拒；handler 始终不执行');
  }

  // ---------- ⑳ 源码绊线：导航守卫用精确 origin（无 startsWith(allowedOrigin)）+ will-redirect ----------
  {
    // 代码（去注释后）里不得再出现对 allowedOrigin 的字符串前缀比较。
    assert.doesNotMatch(mainCode, /\.startsWith\(\s*allowedOrigin\s*\)/, 'will-navigate 不得再用 startsWith(allowedOrigin)');
    assert.doesNotMatch(mainCode, /String\(url\)\.startsWith\(allowedOrigin\)/, '不得再 String(url).startsWith(allowedOrigin)');
    // will-navigate 与 will-redirect 都要挂同一个精确 origin 守卫。
    assert.match(mainCode, /win\.webContents\.on\('will-navigate', guardNavigation\)/, 'will-navigate 必须挂 guardNavigation');
    assert.match(mainCode, /win\.webContents\.on\('will-redirect', guardNavigation\)/, 'will-redirect 必须挂同一个 guardNavigation（服务端 3xx 也要拦）');
    assert.match(mainCode, /if \(isAllowedAppOrigin\(url, allowedOrigin\)\) return;/, '导航守卫必须先判 isAllowedAppOrigin（精确 origin）');
    assert.match(mainCode, /e\.preventDefault\(\);\s*\n\s*appLog\('\[nav\] 拒绝窗口内导航到非受信来源/, '非受信导航必须先 preventDefault');
    // v0.13.0（MDH-H-002-B，Electron 45）：导航 URL 优先读事件对象 `e.url`（新签名），旧位置参数兜底；
    // console-message 同理优先读 `details.message`。防止未来 Electron 移除旧参数时守卫静默失效。
    assert.match(mainCode, /const url = e && typeof e\.url === 'string' \? e\.url : legacyUrl;/, '导航守卫应优先读事件对象 e.url（旧 url 参数只作兜底）');
    assert.match(mainCode, /typeof details\?\.message === 'string' \? details\.message : legacyMessage/, 'console-message 应优先读事件对象 details.message（旧 message 参数只作兜底）');
    assert.match(mainCode, /appLog\('\[nav\] 拒绝窗口内导航[\s\S]{0,160}openExternalSafe\(url\);/, '拒绝后交给系统浏览器（openExternalSafe 仍限 http(s)）');
    // did-fail-load 的 reload 守卫也换成精确 origin（不再 startsWith('http://127.0.0.1:')）。
    assert.doesNotMatch(mainCode, /startsWith\('http:\/\/127\.0\.0\.1:'\)/, 'did-fail-load 不得再放行任意 127.0.0.1 端口');
    assert.match(mainCode, /code !== -3 && isAllowedAppOrigin\(url, allowedOrigin\) && guardCrash\(\)/, 'did-fail-load 的自动重载也必须过精确 origin');
    assert.match(mainCode, /u\.protocol === 'http:' \|\| u\.protocol === 'https:'/, '外链仍必须限 http(s)（原有 openExternalSafe 不回归）');
    ok('⑳ 源码绊线：will-navigate + will-redirect 共用 isAllowedAppOrigin 守卫；无 startsWith(allowedOrigin)；did-fail-load 收紧；外链仍限 http(s)');
  }

  // ---------- ㉑ 源码绊线：三个 handler 统一走 createFileIpcGate，无直接 ipcMain.handle ----------
  {
    assert.match(mainCode, /const registerFileIpc = createFileIpcGate\(\{[\s\S]{0,260}allowedOrigin,[\s\S]{0,160}mainWindow: win,[\s\S]{0,160}readTrustedRoots: collectTrustedRoots,[\s\S]{0,160}log: appLog,[\s\S]{0,160}deny: denyFileAction,/, '统一门必须接 allowedOrigin / mainWindow / readTrustedRoots / log / deny');
    for (const ch of ['mdh:reveal-file', 'mdh:save-file-as', 'mdh:open-file']) {
      assert.ok(mainCode.includes(`registerFileIpc('${ch}'`), `${ch} 必须经统一 wrapper 注册`);
      assert.ok(!mainCode.includes(`ipcMain.handle('${ch}'`), `${ch} 不得绕过 wrapper 直接 ipcMain.handle`);
      assert.ok(!mainCode.includes(`ipcMain.removeHandler('${ch}')`), `${ch} 的 removeHandler 必须由 wrapper 做（集中一处）`);
    }
    // 目录选择器（同为 IPC）也校验发送方（纵深防御；返回 null 与用户取消同形）。
    assert.match(mainCode, /ipcMain\.handle\('mdh:pick-directory', async \(evt, startDir\) => \{[\s\S]{0,600}if \(!isTrustedIpcSender\(evt, \{ allowedOrigin, mainWindow: win \}\)\)/, 'mdh:pick-directory 也必须校验 IPC 发送方');
    // 统一门内部：发送方 → 载荷归一 → 可信 root → handler 的顺序（发送方失败时 handler 绝不执行）。
    const gateStart = fileActionsCode.indexOf('export function createFileIpcGate');
    assert.ok(gateStart >= 0, '（前置）必须导出 createFileIpcGate');
    const gate = fileActionsCode.slice(gateStart);
    const iSender = gate.indexOf('isTrustedIpcSender(event, { allowedOrigin, mainWindow })');
    const iPayload = gate.indexOf("payload && typeof payload === 'object' ? payload : {}");
    const iRoot = gate.indexOf('trustedRootOf(p.root, roots)');
    const iHandler = gate.indexOf('return handler(p, trust.root)');
    assert.ok(iSender > 0, '统一门必须调 isTrustedIpcSender');
    assert.ok(iPayload > iSender, '统一门必须在发送方校验之后归一载荷');
    assert.ok(iRoot > iPayload, '统一门必须在发送方校验之后校验可信 root');
    assert.ok(iHandler > iRoot, '统一门必须最后才调 handler（发送方/root 失败时不执行）');
    assert.ok(gate.includes("return { ok: false, error: '拒绝：非受信来源' };"), '发送方失败必须返回 {ok:false,error:"拒绝：非受信来源"}');
    assert.ok(gate.includes('ipcMain.removeHandler(channel)'), '统一门必须先 removeHandler（重复注册守卫）');
    assert.ok(gate.includes("writeLog('[file-actions] 拒绝非受信 IPC 来源 channel=' + channel)"), '发送方拒绝必须写只含通道名的审计日志');
    assert.ok(gate.includes("writeLog('[file-actions] 拒绝非受信 root channel=' + channel)"), 'root 拒绝必须写只含通道名的审计日志');
    ok('㉑ 源码绊线：三 handler 全走 registerFileIpc（无直接 ipcMain.handle）；pick-directory 也验发送方；门内顺序 发送方→载荷→root→handler');
  }

  // ---------- ㉒ 源码绊线：可信 root 来自主进程自持清单（cwd + workspaces.json + session-workspaces.json） ----------
  {
    assert.match(mainCode, /async function collectTrustedRoots\(\) \{[\s\S]{0,1400}const roots = \[process\.cwd\(\)\]/, '可信 root 必须含启动 cwd（/api/artifact 的围栏根）');
    assert.match(mainCode, /async function collectTrustedRoots\(\) \{[\s\S]{0,1600}loadWorkspaces\(\)/, '可信 root 必须读 <MINGDAO_HOME>/workspaces.json 里的登记工作空间');
    assert.match(mainCode, /async function collectTrustedRoots\(\) \{[\s\S]{0,2000}loadSessionWorkspaces\(\)/, '可信 root 必须读 <MINGDAO_HOME>/session-workspaces.json 里的会话目录');
    // 可信清单不得由渲染层载荷拼出来（root 只能来自上面的主进程来源）。
    assert.doesNotMatch(mainCode, /roots\.push\([^)]*(payload|p\.root|startDir)/, '不得用渲染层传入的 payload/root/startDir 扩充可信清单');
    // pickDirectory 的返回值只回给渲染层当"用户选择"，不直接进可信清单（登记后经 workspaces.json 才可信）。
    assert.ok(!/collectTrustedRoots[\s\S]{0,200}pickDirectory/.test(mainCode), 'pickDirectory 返回的路径不得绕过登记表直接成为可信根');
    assert.ok(fileActionsCode.includes('export function trustedRootOf'), 'file-actions.js 必须导出 trustedRootOf');
    assert.ok(fileActionsCode.includes('export function isTrustedIpcSender'), 'file-actions.js 必须导出 isTrustedIpcSender');
    assert.ok(fileActionsCode.includes('export function isAllowedAppOrigin'), 'file-actions.js 必须导出 isAllowedAppOrigin');
    ok('㉒ 源码绊线：可信 root 只来自主进程自持的 cwd + workspaces.json + session-workspaces.json；不用渲染层 payload/startDir 扩充');
  }

  // ---------- ㉓ 行为级：用 electron 桩加载 preload，暴露面无 ipcRenderer，fileActions 三通道与载荷不变 ----------
  {
    const Module = (await import('node:module')).default;
    /** @type {Array<[string, any]>} */
    const exposed = [];
    /** @type {Array<[string, any]>} */
    const invokes = [];
    const orig = Module.prototype.require;
    Module.prototype.require = function (/** @type {any} */ id) {
      if (id === 'electron') {
        return {
          contextBridge: { exposeInMainWorld: (/** @type {string} */ k, /** @type {any} */ v) => exposed.push([k, v]) },
          ipcRenderer: { invoke: (/** @type {string} */ ch, /** @type {any} */ arg) => { invokes.push([ch, arg]); return Promise.resolve(null); } },
        };
      }
      return orig.apply(this, arguments);
    };
    try {
      (await import('node:module')).createRequire(import.meta.url)(path.join(root, 'desktop', 'preload.cjs'));
    } finally {
      Module.prototype.require = orig;
    }
    assert.equal(exposed.length, 1, 'preload 只应暴露一个全局对象');
    const [name, api] = exposed[0];
    assert.equal(name, '__MDH_DESKTOP__');
    // v0.14.1：新增 checkForUpdates（帮助菜单「检查更新」/ 顶栏 ⤓ 在桌面壳内触发主进程真实检查；无入参、无敏感返回）。
    assert.deepEqual(Object.keys(api).sort(), ['checkForUpdates', 'fileActions', 'isDesktop', 'pickDirectory'], '暴露面必须只有四个白名单键');
    assert.equal(api.ipcRenderer, undefined, 'ipcRenderer 本体绝不能被暴露到 window');
    assert.equal(api.isDesktop, true, 'isDesktop 必须是 true');
    assert.deepEqual(Object.keys(api.fileActions).sort(), ['open', 'reveal', 'saveAs'], 'fileActions 只暴露三个窄方法');
    await api.fileActions.reveal('/tmp/a.txt', '/tmp/root');
    assert.deepEqual(invokes.at(-1), ['mdh:reveal-file', { path: '/tmp/a.txt', root: '/tmp/root' }], 'reveal 通道/载荷形状不变（root 仍随载荷送，由主进程复核）');
    await api.fileActions.saveAs('/tmp/a.txt', '/tmp/root', 'a.txt');
    assert.deepEqual(invokes.at(-1), ['mdh:save-file-as', { path: '/tmp/a.txt', root: '/tmp/root', defaultName: 'a.txt' }], 'saveAs 通道/载荷形状不变');
    await api.fileActions.open('/tmp/a.txt', '/tmp/root');
    assert.deepEqual(invokes.at(-1), ['mdh:open-file', { path: '/tmp/a.txt', root: '/tmp/root' }], 'open 通道/载荷形状不变');
    // v0.14.1：checkForUpdates 只触发 mdh:check-updates（无参；结果由主进程原生对话框呈现，不经渲染层）。
    assert.equal(typeof api.checkForUpdates, 'function', 'preload 必须暴露 checkForUpdates 函数');
    await api.checkForUpdates();
    assert.deepEqual(invokes.at(-1), ['mdh:check-updates', undefined], 'checkForUpdates 必须走 mdh:check-updates 通道且不携带参数');
    // 静态面：__MDH_DESKTOP__ 对象字面量里不得出现 ipcRenderer 作为键/值（只允许箭头函数里 .invoke）。
    assert.ok(!/^\s*ipcRenderer\s*[:,]/m.test(preloadCode), 'preload 不得把 ipcRenderer 作为暴露键/值');
    assert.ok(!/ipcRenderer\s*:\s*ipcRenderer/.test(preloadCode), 'preload 不得把 ipcRenderer 原样暴露');
    ok('㉓ 行为级 preload：暴露键仅 {pickDirectory,isDesktop,fileActions,checkForUpdates}；无 ipcRenderer 本体；三通道载荷形状不变；checkForUpdates 无参走 mdh:check-updates');
  }

  // ---------- ㉔ 纯函数层：零 electron / 零网络 / 只依赖 Node 内置 fs/path（可被普通 Node 直接 import） ----------
  {
    assert.doesNotMatch(fileActionsCode, /from ['"]electron['"]|require\(['"]electron['"]\)/, 'file-actions.js 不得 import electron（否则单测起不来）');
    assert.doesNotMatch(fileActionsCode, /node:https?|\bfetch\s*\(/, 'file-actions.js 不得联网');
    const imports = [...fileActionsSrc.matchAll(/^import .*?from ['"]([^'"]+)['"];?$/gm)].map((m) => m[1]);
    assert.deepEqual(imports.sort(), ['node:fs', 'node:path'], 'file-actions.js 只依赖 Node 内置 fs/path');
    // 纯函数入口确实导出且可调用（零 electron 也能 import —— 本文件顶部已经成功 import）。
    for (const fn of ['isAllowedAppOrigin', 'isTrustedIpcSender', 'trustedRootOf', 'createFileIpcGate']) {
      assert.equal(typeof F[fn], 'function', `file-actions.js 必须导出 ${fn}`);
    }
    ok('㉔ 纯函数层：零 electron / 零网络 / 仅 node:fs+node:path；四个安全判据均已导出可直测');
  }

  // ---------- ㉕ 行为级握手：真实 workspace.js 的登记表/会话表能喂出可信根 ----------
  {
    const prevHome = process.env.MINGDAO_HOME;
    const home = tmp('home');
    process.env.MINGDAO_HOME = home;
    try {
      // 直接按 main.js collectTrustedRoots 读的字段口径写两份登记文件，再用**真实的**
      // workspace.js loaders 读回来 → 必须能作为 trustedRootOf 的可信根（字段名/路径口径一致）。
      const projA = path.join(home, 'projA');
      const projB = path.join(home, 'projB');
      fs.mkdirSync(projA, { recursive: true });
      fs.mkdirSync(projB, { recursive: true });
      fs.writeFileSync(path.join(home, 'workspaces.json'), JSON.stringify({ A: { dir: projA, createdAt: 1, lastUsed: 2 } }));
      fs.writeFileSync(path.join(home, 'session-workspaces.json'), JSON.stringify({ 's.jsonl': { dir: projB, name: 'B', at: 1 } }));
      const ws = await import(pathToFileURL(path.join(root, 'src', 'workspace.js')).href);
      const roots = [
        ...Object.values(ws.loadWorkspaces()).map((/** @type {any} */ w) => w && w.dir).filter(Boolean),
        ...Object.values(ws.loadSessionWorkspaces()).map((/** @type {any} */ w) => w && w.dir).filter(Boolean),
        process.cwd(),
      ];
      assert.equal(roots.length, 3, '（前置）两份登记表应各读出 1 个目录 + 启动 cwd（口径与 main 的 collectTrustedRoots 一致）');
      assert.equal(F.trustedRootOf(projA, roots).ok, true, 'workspaces.json 登记的目录必须能通过 trustedRootOf');
      assert.equal(F.trustedRootOf(projB, roots).ok, true, 'session-workspaces.json 的会话目录必须能通过 trustedRootOf');
      assert.equal(F.trustedRootOf(path.join(home, 'not-registered'), roots).ok, false, '同 home 下未登记的目录仍必须拒（不是"可信根的子目录都行"）');
      assert.equal(F.trustedRootOf(home, roots).ok, false, '登记目录的父目录（home）必须拒');
    } finally {
      if (prevHome === undefined) delete process.env.MINGDAO_HOME;
      else process.env.MINGDAO_HOME = prevHome;
    }
    ok('㉕ 行为级握手：真实 workspace.js 的 loadWorkspaces / loadSessionWorkspaces 的 dir 口径能通过 trustedRootOf，未登记目录仍拒');
  }
} finally {
  for (const d of cleanups) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* 临时目录清理失败不影响结论 */
    }
  }
}

console.log(`\n桌面导航 origin / IPC 发送方 / 可信 root（v0.12.6 H-01 / M-04）：${passed} 项通过`);
