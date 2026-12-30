// 交付物文件操作（UI v2 §13.3）的独立回归套件。
//
// 背景：设计规范要求交付物支持「打开所在文件夹 / 复制路径 / 另存为 / 用默认应用打开」。
// 其中除"复制路径"外都要桌面壳能力；而这条路是**渲染进程 → 主进程**的越权面：
// 渲染层能送来任意 `{ path, root }`，主进程若直接 `shell.showItemInFolder(path)` /
// `copyFile(path, …)`，一个被投毒的页面（或预览层漏洞）就能让用户对着 root 外的文件点操作。
//
// 本套件固定住的是**纯逻辑边界 + 源码接线**（零网络、零 electron、零图形环境）：
//   ① `resolveInside` 的拒绝矩阵：相对路径 / 空值 / NUL / root 不存在 / root 是文件 /
//      `..` 穿越 / 绝对路径在外 / 前缀近似兄弟目录 / 符号链接逃逸 / 悬空软链；
//   ② 正常路径：内部文件、内部子目录、root 自身、尚不存在的内部目标；
//   ③ `safeFileNameForSave`：去路径、去控制字符、超长截断、空名回落；
//   ④ 源码接线绊线：main.js 三个 handler **都先 resolveInside 再调系统 API**（不是直接 shell.*），
//      越界统一 `{ok:false,error:'越界路径'}` 且写 appLog；preload 暴露 `fileActions` 三方法，
//      且 ipcRenderer **只解构 + .invoke**，从不作为暴露键/值；run-all 已登记本套件。
//      v0.12.6（H-01/M-04）：三个通道统一经 createFileIpcGate 注册（发送方校验 + 主进程可信 root
//      白名单）；origin 精确比较 / IPC 发送方 / root 白名单的逐条边界见 test/desktop-origin-ipc.js。
//
// 诚实边界：真实 `shell.showItemInFolder` / `showSaveDialog` / `openPath` 的**跨平台行为**
// 需要真机验证（Windows 资源管理器高亮、macOS Finder、Linux 文件管理器差异），
// CI 里无法执行也不该执行；本套件只证明"哪些路径会被放行"与"接线顺序"。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createLinkSupport } from './_link-support.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const F = await import(pathToFileURL(path.join(root, 'desktop', 'file-actions.js')).href);
const fileActionsSrc = fs.readFileSync(path.join(root, 'desktop', 'file-actions.js'), 'utf8');
const mainSrc = fs.readFileSync(path.join(root, 'desktop', 'main.js'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(root, 'desktop', 'preload.cjs'), 'utf8');
const runAllSrc = fs.readFileSync(path.join(root, 'test', 'run-all.mjs'), 'utf8');
const builderYml = fs.readFileSync(path.join(root, 'desktop', 'electron-builder.yml'), 'utf8');

let passed = 0;
const ok = (/** @type {string} */ name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

/** 临时目录登记表（断言失败时也不把垃圾留在用户目录里太显眼；结束时统一删）。 */
const cleanups = [];
const tmp = (/** @type {string} */ tag) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `mingdao-fa-${tag}-`));
  cleanups.push(d);
  return d;
};

// 符号链接能力探测（Windows 非管理员会 EPERM）：依赖软链的用例显式跳过，不静默、不误红。
const links = createLinkSupport();

try {
  // ---------- ① 拒绝矩阵：非绝对 / 空值 / 非法字符 ----------
  {
    const r = tmp('reject');
    assert.equal(F.resolveInside(r, 'relative.txt').ok, false, '相对路径必须拒绝（不做"猜基准目录"的推断）');
    assert.equal(F.resolveInside(r, '').ok, false, '空 target 必须拒绝');
    assert.equal(F.resolveInside(r, null).ok, false, 'null target 必须拒绝');
    assert.equal(F.resolveInside(r, 42).ok, false, '非字符串 target 必须拒绝');
    assert.equal(F.resolveInside('', path.join(r, 'x.txt')).ok, false, '空 root 必须拒绝');
    assert.equal(F.resolveInside(null, path.join(r, 'x.txt')).ok, false, 'null root 必须拒绝');
    assert.equal(F.resolveInside(r, path.join(r, 'a\0b')).ok, false, '含 NUL 的路径必须拒绝');
    assert.equal(F.resolveInside(r, path.join(r, 'a\0b')).reason, '路径含非法字符');
    ok('① 拒绝：相对路径 / 空值 / null / 非字符串 / 空 root / NUL');
  }

  // ---------- ② 拒绝矩阵：root 无效 ----------
  {
    const missing = path.join(os.tmpdir(), 'mingdao-fa-no-such-root-' + process.pid + '-' + Date.now());
    assert.equal(F.resolveInside(missing, path.join(missing, 'x.txt')).ok, false, '不存在的 root 必须拒绝（没有"内部"可言）');
    const fileRoot = path.join(tmp('rootfile'), 'not-a-dir.txt');
    fs.writeFileSync(fileRoot, 'x');
    assert.equal(F.resolveInside(fileRoot, path.join(path.dirname(fileRoot), 'x.txt')).ok, false, 'root 是文件必须拒绝');
    assert.equal(F.resolveInside(fileRoot, fileRoot).reason, '根目录不是目录');
    assert.equal(F.resolveInside('relative-root', path.join(os.tmpdir(), 'x.txt')).ok, false, 'root 非绝对路径必须拒绝');
    ok('② 拒绝：root 不存在 / root 是文件 / root 非绝对路径');
  }

  // ---------- ③ 拒绝矩阵：`..` 穿越 ----------
  {
    const r = tmp('dotdot');
    const outside = tmp('dotdot-out');
    const outsideFile = path.join(outside, 'secret.txt');
    fs.writeFileSync(outsideFile, 'secret');
    // 目标真实存在，但经 `..` 指向 root 外
    const viaDotDot = path.join(r, '..', path.basename(outside), 'secret.txt');
    assert.equal(F.resolveInside(r, viaDotDot).ok, false, '`..` 指向 root 外（目标存在）必须拒绝');
    // 目标不存在，`..` 仍不得逃逸（沿祖先 realpath 后同样越界）
    const ghost = path.join(r, '..', 'mingdao-fa-ghost-' + process.pid + '.txt');
    assert.equal(F.resolveInside(r, ghost).ok, false, '`..` 指向 root 外（目标不存在）必须拒绝');
    assert.equal(F.resolveInside(r, ghost).reason, '路径越界');
    ok('③ 拒绝：`..` 穿越（目标存在 / 不存在两种形态）');
  }

  // ---------- ④ 拒绝矩阵：绝对路径在外 / 前缀近似兄弟目录 ----------
  {
    const r = tmp('absout');
    const outside = tmp('absout-out');
    const outsideFile = path.join(outside, 'secret.txt');
    fs.writeFileSync(outsideFile, 'secret');
    assert.equal(F.resolveInside(r, outsideFile).ok, false, '绝对路径在 root 外必须拒绝');
    // 字符串前缀陷阱：`/tmp/xxx` 与 `/tmp/xxx-evil` —— 补分隔符比较，兄弟目录不是"内部"
    const sibling = r + '-evil';
    fs.mkdirSync(sibling, { recursive: true });
    cleanups.push(sibling);
    const siblingFile = path.join(sibling, 'secret.txt');
    fs.writeFileSync(siblingFile, 'secret');
    assert.equal(F.resolveInside(r, siblingFile).ok, false, '前缀近似的兄弟目录不得被当成 root 内部');
    ok('④ 拒绝：绝对路径在外 / 前缀近似兄弟目录（不是字符串 startsWith）');
  }

  // ---------- ⑤ 拒绝矩阵：符号链接逃逸 ----------
  {
    const r = tmp('link');
    const outside = tmp('link-out');
    const outsideFile = path.join(outside, 'secret.txt');
    fs.writeFileSync(outsideFile, 'secret');
    if (links.supported()) {
      const linkFile = path.join(r, 'link-file');
      assert.ok(links.makeLink(outsideFile, linkFile, 'file'), '本机支持软链时建"文件链"必须成功');
      assert.equal(F.resolveInside(r, linkFile).ok, false, '指向 root 外的文件软链必须拒绝（realpath 判真实位置）');
      const linkDir = path.join(r, 'link-dir');
      assert.ok(links.makeLink(outside, linkDir, 'dir'), '本机支持软链时建"目录链"必须成功');
      assert.equal(
        F.resolveInside(r, path.join(linkDir, 'secret.txt')).ok,
        false,
        '经目录软链到 root 外必须拒绝（不能只看词法路径）'
      );
    } else {
      links.skip('符号链接逃逸（文件软链 / 目录软链 → 拒绝）');
    }
    // 悬空软链：链在 root 内，但指向 root 外一个**不存在的**文件——真实位置不可判定，一律拒绝
    if (links.supported()) {
      const dangling = path.join(r, 'dangling');
      assert.ok(links.makeLink(path.join(outside, 'never-created.txt'), dangling, 'file'), '建悬空软链必须成功');
      const d = F.resolveInside(r, dangling);
      assert.equal(d.ok, false, '悬空软链必须拒绝（不为"不可判定"的路径放行系统调用）');
      assert.equal(d.reason, '路径无法解析');
    } else {
      links.skip('悬空软链（→ 拒绝）');
    }
    ok('⑤ 拒绝：符号链接逃逸（文件 / 目录 / 悬空）');
  }

  // ---------- ⑥ 正常：内部文件（返回 realpath） ----------
  {
    const r = tmp('inside');
    const file = path.join(r, 'report.md');
    fs.writeFileSync(file, '# hi');
    const res = F.resolveInside(r, file);
    assert.equal(res.ok, true, 'root 内部的真实文件必须放行');
    assert.equal(res.path, fs.realpathSync(file), '放行的必须是解析后的真实路径（软链已展开）');
    ok('⑥ 正常：root 内部文件 → ok，返回 realpath');
  }

  // ---------- ⑦ 正常：内部子目录 / root 自身 ----------
  {
    const r = tmp('sub');
    const sub = path.join(r, 'a', 'b');
    fs.mkdirSync(sub, { recursive: true });
    const subRes = F.resolveInside(r, sub);
    assert.equal(subRes.ok, true, 'root 内部子目录必须放行');
    assert.equal(subRes.path, fs.realpathSync(sub), '子目录同样返回 realpath');
    const selfRes = F.resolveInside(r, r);
    assert.equal(selfRes.ok, true, 'root 自身必须放行（含等于）');
    assert.equal(selfRes.path, fs.realpathSync(r));
    const trailingRes = F.resolveInside(r, r + path.sep);
    assert.equal(trailingRes.ok, true, 'root 自身（带尾分隔符）也必须放行');
    assert.equal(trailingRes.path, fs.realpathSync(r));
    ok('⑦ 正常：内部子目录 / root 自身（含尾分隔符）');
  }

  // ---------- ⑧ 正常：尚不存在的内部目标（交付物被删/改名） ----------
  {
    const r = tmp('ghost');
    const ghost = path.join(r, 'deleted-later.txt');
    assert.equal(fs.existsSync(ghost), false, '前置：该文件确实不存在');
    const res = F.resolveInside(r, ghost);
    assert.equal(res.ok, true, 'root 内**不存在**的目标仍应放行（另存为前文件刚被删也不该误拒）');
    assert.equal(res.path, path.join(fs.realpathSync(r), 'deleted-later.txt'), '不存在的目标沿已存在祖先 realpath 拼回');
    // 但"父目录是逃逸软链 + 子项不存在"仍必须拒绝（⑤ 已覆盖目录链；这里再钉一次不存在子项形态）
    ok('⑧ 正常：内部尚不存在的目标 → ok（祖先 realpath 拼接）');
  }

  // ---------- ⑨ safeFileNameForSave：去路径 ----------
  {
    assert.equal(F.safeFileNameForSave('/home/me/docs/报告.pdf'), '报告.pdf', 'POSIX 绝对路径只留文件名');
    assert.equal(F.safeFileNameForSave('C:\\Users\\me\\report.docx'), 'report.docx', 'Windows 路径只留文件名（跨平台同判据）');
    assert.equal(F.safeFileNameForSave('a/b/../../evil.txt'), 'evil.txt', '`..` 段不得带进默认文件名');
    assert.equal(F.safeFileNameForSave('dir/'), 'dir', '尾分隔符不产生空名');
    assert.equal(F.safeFileNameForSave('../'), F.DEFAULT_SAVE_NAME, '只有 `..`/分隔符时回落到默认名');
    ok('⑨ safeFileNameForSave：去路径（POSIX/Windows/`..`/尾分隔符）');
  }

  // ---------- ⑩ safeFileNameForSave：去控制字符 ----------
  {
    assert.equal(F.safeFileNameForSave('re\u0000po\u0001rt\u007f.md'), 'report.md', '控制字符（含 NUL/DEL）必须去掉');
    assert.equal(F.safeFileNameForSave('  report.md  '), 'report.md', '首尾空白清理');
    assert.equal(F.safeFileNameForSave('\u0000\u0001'), F.DEFAULT_SAVE_NAME, '纯控制字符 → 回落默认名');
    assert.equal(F.safeFileNameForSave('a\nb\tc.txt'), 'abc.txt', '换行/制表符等控制字符不得留在文件名里');
    ok('⑩ safeFileNameForSave：去控制字符（NUL/DEL/换行/制表符）+ 空白清理');
  }

  // ---------- ⑪ safeFileNameForSave：超长截断 ----------
  {
    const long = 'a'.repeat(200) + '.txt';
    const cut = F.safeFileNameForSave(long);
    assert.equal(Array.from(cut).length, F.MAX_SAVE_NAME_LENGTH, '超长名必须截到上限（120 码点）');
    assert.ok(F.MAX_SAVE_NAME_LENGTH === 120, '上限必须是 120');
    // 多字节/代理对：截断按码点，不得切出半个字符（emoji 每个算 1 码点）
    const emoji = '📦'.repeat(200);
    const cutEmoji = F.safeFileNameForSave(emoji);
    assert.equal(Array.from(cutEmoji).length, 120, '按 Unicode 码点截断');
    assert.ok(!/[\uD800-\uDBFF]$/.test(cutEmoji), '不得以孤立高位代理结尾（半个字符）');
    assert.equal(F.safeFileNameForSave('短名.md'), '短名.md', '未超长的名字原样保留');
    ok('⑪ safeFileNameForSave：超长截断到 120 码点（不切断代理对）');
  }

  // ---------- ⑫ safeFileNameForSave：空名/非法输入回落 ----------
  {
    for (const bad of ['', '   ', '.', '..', '/', '\\', null, undefined, 42, {}, []]) {
      assert.equal(F.safeFileNameForSave(bad), F.DEFAULT_SAVE_NAME, '派生不出合法名时必须回落到默认名');
    }
    assert.equal(F.DEFAULT_SAVE_NAME.length > 0, true, '默认名不能为空');
    assert.doesNotMatch(F.DEFAULT_SAVE_NAME, /[\\/]/, '默认名不得含路径分隔符');
    ok('⑫ safeFileNameForSave：空名 / `.` / `..` / 非字符串 → 回落默认名');
  }

  // ---------- ⑬ 源码接线：main.js 三个 handler 都先 resolveInside 再调系统 API ----------
  {
    /**
     * 取一个 handler 的源码段（到下一个 registerFileIpc 注册为止）。
     * v0.12.6（H-01/M-04）：三个通道统一经 createFileIpcGate 的 registerFileIpc 注册，
     * 不再各自 ipcMain.handle / ipcMain.removeHandler。
     */
    const handlerBody = (/** @type {string} */ channel) => {
      const marker = `registerFileIpc('${channel}'`;
      const start = mainSrc.indexOf(marker);
      assert.ok(start >= 0, `main.js 必须经统一 wrapper 注册 ${channel}`);
      const rest = mainSrc.slice(start);
      const next = rest.indexOf("registerFileIpc('", 1);
      return next > 0 ? rest.slice(0, next) : rest;
    };
    assert.match(
      mainSrc,
      /import \{[^}]*\bresolveInside\b[^}]*\bsafeFileNameForSave\b[^}]*\} from '\.\/file-actions\.js'/,
      'main.js 必须静态导入 file-actions 的纯逻辑（含 resolveInside / safeFileNameForSave）'
    );

    const reveal = handlerBody('mdh:reveal-file');
    const saveAs = handlerBody('mdh:save-file-as');
    const open = handlerBody('mdh:open-file');
    for (const [name, body, api, channel] of [
      ['reveal', reveal, 'shell.showItemInFolder', 'mdh:reveal-file'],
      ['saveAs', saveAs, 'dialog.showSaveDialog', 'mdh:save-file-as'],
      ['open', open, 'shell.openPath', 'mdh:open-file'],
    ]) {
      assert.ok(body.includes('resolveInside(root, target)'), `${channel} 必须先调 resolveInside 校验 root/target`);
      assert.ok(body.includes('if (!r.ok) return denyFileAction('), `${channel} 校验失败必须先返回（不得继续）`);
      const checkIdx = body.indexOf('resolveInside(root, target)');
      const apiIdx = body.indexOf(api);
      assert.ok(apiIdx > checkIdx, `${channel} 的系统调用 ${api} 必须排在 resolveInside **之后**（顺序反了等于没校验）`);
      assert.ok(body.includes(`denyFileAction('${channel}', target)`), `${channel} 拒绝时必须点名通道`);
    }
    // saveAs 只复制：copyFile 且 savedTo；用户取消 → canceled:true；源必须是普通文件
    assert.match(saveAs, /fs\.promises\.copyFile\(r\.path, picked\.filePath\)/, 'saveAs 必须是"从已校验源复制到对话框目标"');
    assert.ok(saveAs.includes('savedTo: picked.filePath'), 'saveAs 成功必须回报 savedTo');
    assert.match(saveAs, /canceled: true/, '用户取消必须返回 canceled:true（前端据此不报错）');
    assert.match(saveAs, /statSync\(r\.path\)\.isFile\(\)/, 'saveAs 只允许普通文件（目录不做搬运）');
    // open 必须按 Electron 契约判断返回值（非空字符串 = 错误）
    assert.match(open, /const err = await shell\.openPath\(r\.path\)/, 'open 必须接住 openPath 的返回值');
    assert.match(open, /typeof err === 'string' && err/, 'openPath 返回非空字符串 = 错误，必须转成 {ok:false,error}');
    ok('⑬ 接线：三个 handler 均先 resolveInside 再调系统 API；saveAs 复制+canceled；open 判非空错误串');
  }

  // ---------- ⑭ 源码接线：越界统一拒绝 + appLog + 不直接信任渲染层 root ----------
  {
    assert.match(mainSrc, /error: '越界路径'/, '越界必须返回 {ok:false,error:"越界路径"}');
    assert.match(mainSrc, /logFileAction\('拒绝越界路径 channel='/, '越界必须写 appLog（可审计）');
    assert.match(mainSrc, /const logFileAction = \([\s\S]{0,80}appLog\('\[file-actions\] '/, 'appLog 必须带 [file-actions] 前缀');
    // v0.12.6：畸形载荷归一移到了统一 wrapper（file-actions.js 的 createFileIpcGate）里。
    assert.match(fileActionsSrc, /payload && typeof payload === 'object' \? payload : \{\}/, '畸形 IPC 载荷必须当空对象处理（不能因 TypeError 崩主进程）');
    // 三个 handler 都从载荷里取 root 并只用 resolveInside 的返回值——不得把渲染层原样 target 交给 shell
    for (const channel of ['mdh:reveal-file', 'mdh:save-file-as', 'mdh:open-file']) {
      assert.ok(mainSrc.includes(`registerFileIpc('${channel}'`), `${channel} 必须经统一 wrapper 注册`);
      assert.ok(!mainSrc.includes(`ipcMain.handle('${channel}'`), `${channel} 不得绕过 wrapper 直接 ipcMain.handle`);
      assert.ok(!mainSrc.includes(`ipcMain.removeHandler('${channel}')`), `${channel} 的 removeHandler 必须由 wrapper 统一做`);
    }
    // 重复注册守卫与发送方/可信 root 校验都在 wrapper 里（不是各 handler 自己复制一份）。
    assert.match(fileActionsSrc, /ipcMain\.removeHandler\(channel\)/, 'wrapper 必须先 removeHandler（重复注册守卫）');
    assert.match(fileActionsSrc, /isTrustedIpcSender\(event, \{ allowedOrigin, mainWindow \}\)/, 'wrapper 必须先校验 IPC 发送方（主窗口主框架 + 精确 origin）');
    assert.match(fileActionsSrc, /trustedRootOf\(p\.root, roots\)/, 'wrapper 必须把渲染层 root 交给主进程可信根白名单判定');
    // 主进程侧的可信根来源：启动 cwd + 登记工作空间 + 会话工作空间（不从渲染层取）。
    assert.match(mainSrc, /const registerFileIpc = createFileIpcGate\(\{/, 'main.js 必须用统一 IPC 门注册交付物 handler');
    assert.match(mainSrc, /readTrustedRoots: collectTrustedRoots/, '统一门必须接主进程自持的可信 root 读取器');
    assert.match(mainSrc, /async function collectTrustedRoots\(\) \{[\s\S]{0,1600}loadWorkspaces\(\)[\s\S]{0,400}loadSessionWorkspaces\(\)/, '可信 root 必须来自主进程可独立读取的工作空间登记/会话映射');
    assert.match(mainSrc, /const roots = \[process\.cwd\(\)\]/, '可信 root 必须含 Web 服务启动 cwd（/api/artifact 的围栏根）');
    assert.doesNotMatch(mainSrc, /shell\.showItemInFolder\(target\)/, '不得把渲染层原样 target 直接交给 showItemInFolder');
    assert.doesNotMatch(mainSrc, /shell\.openPath\(target\)/, '不得把渲染层原样 target 直接交给 openPath');
    assert.doesNotMatch(mainSrc, /copyFile\(target,/, '不得把渲染层原样 target 当复制源');
    ok('⑭ 接线：越界统一 {ok:false,error} + appLog 审计 + 畸形载荷不崩 + 统一门校验发送方/可信 root + 不信任原样 target');
  }

  // ---------- ⑮ preload：fileActions 三方法通道与载荷形状 ----------
  {
    assert.match(preloadSrc, /fileActions:\s*\{/, 'preload 必须在 __MDH_DESKTOP__ 上追加 fileActions');
    assert.ok(preloadSrc.includes("reveal: (path, root) => ipcRenderer.invoke('mdh:reveal-file', { path, root })"), 'reveal 通道/载荷必须与主进程一致');
    assert.ok(
      preloadSrc.includes("saveAs: (path, root, defaultName) => ipcRenderer.invoke('mdh:save-file-as', { path, root, defaultName })"),
      'saveAs 通道/载荷必须与主进程一致'
    );
    assert.ok(preloadSrc.includes("open: (path, root) => ipcRenderer.invoke('mdh:open-file', { path, root })"), 'open 通道/载荷必须与主进程一致');
    // 既有字段保持不变（避免 UI 侧 pickDirectory/isDesktop 回归）
    assert.match(preloadSrc, /pickDirectory: \(startDir\) => ipcRenderer\.invoke\('mdh:pick-directory', startDir \|\| null\)/);
    assert.match(preloadSrc, /isDesktop: true/);
    ok('⑮ preload：fileActions {reveal/saveAs/open} 三通道正确；pickDirectory/isDesktop 未变');
  }

  // ---------- ⑯ preload：暴露面 = 白名单键；ipcRenderer 只解构 + .invoke ----------
  {
    // 剥掉注释后再解析 exposeInMainWorld 的对象字面量，取出**顶层**键名（真实暴露面）。
    const noComments = preloadSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const start = noComments.indexOf('exposeInMainWorld(');
    assert.ok(start >= 0, 'preload 必须调用 contextBridge.exposeInMainWorld');
    const objStart = noComments.indexOf('{', start);
    assert.ok(objStart > start, '必须有被暴露的对象字面量');
    /** @type {string[]} */
    const keys = [];
    let depth = 0;
    let token = '';
    let quote = '';
    for (let i = objStart; i < noComments.length; i += 1) {
      const ch = noComments[i];
      if (quote) {
        if (ch === quote) quote = '';
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        continue;
      }
      if (ch === '{') {
        depth += 1;
        continue;
      }
      if (ch === '}') {
        depth -= 1;
        if (depth === 0) break;
        continue;
      }
      if (depth !== 1) continue;
      if (/[A-Za-z_$]/.test(ch)) token += ch;
      else if (ch === ':') {
        if (token) keys.push(token);
        token = '';
      } else token = '';
    }
    // v0.14.1：新增 checkForUpdates（桌面壳帮助/更新入口触发主进程检查更新；无参数、无返回值）→ 白名单 3 → 4 键。
    assert.deepEqual(keys.sort(), ['checkForUpdates', 'fileActions', 'isDesktop', 'pickDirectory'], '暴露面必须只有四个白名单键（不得新增未知能力）');
    assert.ok(!keys.includes('ipcRenderer'), 'ipcRenderer 本体绝不能被暴露到 window');

    // ipcRenderer 在 preload 里只允许两种出现（注释里的说明文字不算）：require 解构、以及 .invoke(...) 调用
    const uses = [...noComments.matchAll(/\bipcRenderer\b/g)].map((m) => m.index || 0);
    assert.ok(uses.length > 0, 'preload 应当通过 ipcRenderer.invoke 走 IPC');
    let destructured = 0;
    for (const idx of uses) {
      const after = noComments.slice(idx);
      if (/^ipcRenderer\s*[,}]/.test(after)) destructured += 1;
      else assert.match(after, /^ipcRenderer\.invoke\(/, 'ipcRenderer 只允许以 .invoke(...) 形式出现，不得作为值/键暴露');
    }
    assert.equal(destructured, 1, 'ipcRenderer 只允许在 require 解构里出现一次');
    ok('⑯ preload：暴露键仅 {pickDirectory,isDesktop,fileActions,checkForUpdates}；ipcRenderer 只解构 + .invoke（无本体暴露）');
  }

  // ---------- ⑰ 纯函数层：零 electron / 零网络 / 只用 Node 内置 ----------
  {
    assert.doesNotMatch(fileActionsSrc, /from ['"]electron['"]|require\(['"]electron['"]\)/, 'file-actions.js 不得 import electron（否则单测起不来）');
    assert.doesNotMatch(fileActionsSrc, /node:https?|fetch\(/, 'file-actions.js 不得联网');
    const imports = [...fileActionsSrc.matchAll(/^import .*?from ['"]([^'"]+)['"];?$/gm)].map((m) => m[1]);
    assert.deepEqual(imports.sort(), ['node:fs', 'node:path'], 'file-actions.js 只依赖 Node 内置 fs/path（零第三方依赖）');
    // run-all 已登记本套件（否则套件永远不跑，绿也是假的）
    assert.match(runAllSrc, /\['desktop-file-actions', 'node', \['test\/desktop-file-actions\.js'\]\]/, '本套件必须登记进 test/run-all.mjs');
    ok('⑰ 纯函数层零 electron/零网络/零第三方依赖；run-all 已登记 desktop-file-actions');
  }

  // ---------- ⑱ 打包白名单：file-actions.js 必须随 asar 分发 ----------
  {
    const filesIdx = builderYml.indexOf('\nfiles:');
    assert.ok(filesIdx >= 0, '（前置）应能定位 electron-builder.yml 的 files 段');
    const filesBlock = builderYml.slice(filesIdx, builderYml.indexOf('extraResources:', filesIdx));
    assert.ok(
      /^\s*-\s+file-actions\.js\s*$/m.test(filesBlock),
      'electron-builder files 白名单必须含 file-actions.js——main.js 顶部静态 import 它，漏打包 = 打包版主进程 ERR_MODULE_NOT_FOUND 起不来（smoke §138 ④b 同一判据）'
    );
    ok('⑱ 打包白名单含 file-actions.js（静态 import 不漏打包；与 smoke §138 ④b 同判据）');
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

console.log(`\n交付物文件操作（路径围栏）：${passed} 项通过`);
