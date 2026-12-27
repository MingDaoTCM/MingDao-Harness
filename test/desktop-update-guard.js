// v0.13.1（真机：macOS 本机 `--dir` 开发构建点「检查更新」报 raw ENOENT: .../Contents/Resources/app-update.yml）。
//
// 根因：`electron-builder --dir` 只产出未打包目录，**不生成** `resources/app-update.yml`
// （那是正式安装包/发布产物才有的自动更新 feed 配置）。本地开发构建走 electron-updater 就会读它并抛 ENOENT。
// 修法（两处守卫，均在 electron-updater 初始化之前）：
//   · `setupAutoUpdate()`          缺 → updLog(...跳过自动更新) + return；
//   · `checkUpdatesFromMenu()`     在 deb 分支之后、electron-updater 之前 → 清晰对话框
//                                  （标题「此构建不支持自动更新」/ 正文 / detail 带当前版本+官网+日志路径）。
//   deb 安装形态（LINUX_NO_APPIMAGE）走独立 deb 通道，**不受此守卫影响**。
//
// 本套件钉住：`desktop/updater-config.js` 纯函数（临时目录 + 注入 existsSync）+ main.js 源码接线
// （守卫位置/顺序/文案/return）+ electron-builder files 白名单（静态 import 必须打包）。
//
// 用法：node test/desktop-update-guard.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const U = await import(pathToFileURL(path.join(root, 'desktop', 'updater-config.js')).href);
const mainSrc = fs.readFileSync(path.join(root, 'desktop', 'main.js'), 'utf8');
const updaterCfgSrc = fs.readFileSync(path.join(root, 'desktop', 'updater-config.js'), 'utf8');
const builderYml = fs.readFileSync(path.join(root, 'desktop', 'electron-builder.yml'), 'utf8');

let passed = 0;
const ok = (/** @type {string} */ name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

// 去整行注释再做顺序断言：注释里提到 `import('electron-updater')` 不算接线。
const codeOnly = (/** @type {string} */ src) =>
  src
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
const mainCode = codeOnly(mainSrc);

const setupStart = mainCode.indexOf('function setupAutoUpdate()');
// 注释已在 codeOnly 里剥掉：用 setupAutoUpdate 之后的真实代码行（冒烟自检）作边界。
const setupEnd = mainCode.indexOf("if (process.env.MINGDAO_DESKTOP_SMOKE === '1')", setupStart);
assert.ok(setupStart >= 0 && setupEnd > setupStart, '（前置）应能定位 setupAutoUpdate 函数');
const setupSlice = mainCode.slice(setupStart, setupEnd);

const chkStart = mainCode.indexOf('async function checkUpdatesFromMenu()');
const chkEnd = mainCode.indexOf('async function verifyDownloadedUpdate', chkStart);
assert.ok(chkStart >= 0 && chkEnd > chkStart, '（前置）应能定位 checkUpdatesFromMenu 函数');
const chkSlice = mainCode.slice(chkStart, chkEnd);

// ① 纯函数：路径拼接
{
  assert.equal(U.APP_UPDATE_CONFIG_FILE, 'app-update.yml', '配置文件名单一来源应是 app-update.yml');
  assert.equal(U.appUpdateConfigPath('/res'), path.join('/res', 'app-update.yml'), '路径必须是 <resourcesPath>/app-update.yml');
  assert.equal(U.appUpdateConfigPath('/res/'), path.join('/res', 'app-update.yml'), '尾斜杠必须归一（不出现 //）');
  for (const bad of ['', '   ', undefined, null, 42, {}]) {
    assert.equal(U.appUpdateConfigPath(bad), '', `空/非法 resourcesPath 必须返回空串：${String(bad)}`);
  }
  ok('① appUpdateConfigPath：<resourcesPath>/app-update.yml / 尾斜杠 / 空输入');
}

// ② 纯函数：真实临时目录（有/无 app-update.yml）+ 空路径 + 抛错 fail-closed
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-upcfg-'));
  try {
    assert.equal(U.updaterConfigPresent({ resourcesPath: dir }), false, '缺 app-update.yml（--dir 开发构建）必须判 false');
    fs.writeFileSync(path.join(dir, 'app-update.yml'), 'provider: generic\nurl: https://example.invalid/updates/\n');
    assert.equal(U.updaterConfigPresent({ resourcesPath: dir }), true, '正式安装包带 app-update.yml → true');
    assert.equal(U.updaterConfigPresent({ resourcesPath: '' }), false, '空 resourcesPath → false（不把读不到当有）');
    assert.equal(U.updaterConfigPresent({}), false, 'Node 下 process.resourcesPath 不存在 → false');
    assert.equal(
      U.updaterConfigPresent({ resourcesPath: dir, existsSync: () => { throw new Error('EACCES'); } }),
      false,
      '探测抛错 → false（fail-closed）'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  ok('② updaterConfigPresent：临时目录 有/无 / 空路径 / 默认 Node 环境 / 抛错 fail-closed');
}

// ③ 纯函数：精确探测 <resourcesPath>/app-update.yml（不认相似文件名）；注入 existsSync 收到的路径
{
  const calls = [];
  const fakeExists = (/** @type {string} */ p) => { calls.push(p); return true; };
  assert.equal(U.updaterConfigPresent({ resourcesPath: '/Applications/X.app/Contents/Resources', existsSync: fakeExists }), true);
  assert.deepEqual(
    calls,
    [path.join('/Applications/X.app/Contents/Resources', 'app-update.yml')],
    '必须精确探测 <resourcesPath>/app-update.yml 这一个路径'
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-upcfg-sim-'));
  try {
    fs.writeFileSync(path.join(dir, 'app-update.yml.bak'), 'x');
    fs.writeFileSync(path.join(dir, 'app-update.yml.old'), 'x');
    assert.equal(U.updaterConfigPresent({ resourcesPath: dir }), false, '只认 app-update.yml，不认 .bak / .old 等相似名');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  ok('③ updaterConfigPresent：精确探测 <resourcesPath>/app-update.yml（不认相似文件名）');
}

// ④ 纯函数层零 electron / 零网络 / 零子进程
{
  assert.doesNotMatch(updaterCfgSrc, /from\s+['"]electron['"]|require\(['"]electron['"]\)/, 'updater-config.js 不得依赖 electron（可零图形环境单测）');
  assert.doesNotMatch(updaterCfgSrc, /node:https?['"]|node:child_process['"]/, '判定层不得联网/起子进程');
  assert.match(updaterCfgSrc, /from\s+['"]node:fs['"]/, '只读文件存在性用 node:fs');
  assert.match(updaterCfgSrc, /from\s+['"]node:path['"]/, '路径拼接用 node:path');
  ok('④ 纯函数层：零 electron / 零网络 / 零子进程（只有 node:fs + node:path）');
}

// ⑤ 接线：main.js 静态 import；electron-builder files 白名单必须包含（漏打包 = 主进程 ERR_MODULE_NOT_FOUND）
{
  assert.match(
    mainCode,
    /import\s*\{\s*updaterConfigPresent\s*\}\s*from\s*'\.\/updater-config\.js'/,
    'main.js 必须静态 import updaterConfigPresent（来自 ./updater-config.js）'
  );
  const filesIdx = builderYml.indexOf('\nfiles:');
  assert.ok(filesIdx >= 0, '（前置）应能定位 electron-builder.yml 的 files 段');
  const filesBlock = builderYml.slice(filesIdx, builderYml.indexOf('extraResources:', filesIdx));
  assert.ok(
    /^\s*-\s+updater-config\.js\s*$/m.test(filesBlock),
    'electron-builder.yml files 白名单必须包含 updater-config.js——main.js 静态 import 它，漏打包 = 主进程 ERR_MODULE_NOT_FOUND'
  );
  assert.ok(fs.existsSync(path.join(root, 'desktop', 'updater-config.js')), '（前置）desktop/updater-config.js 必须存在');
  ok('⑤ 接线：main.js 静态 import updater-config.js + electron-builder files 白名单包含（打包不会漏）');
}

// ⑥ setupAutoUpdate：缺 app-update.yml → updLog + return，且发生在 electron-updater 初始化之前
{
  const early = setupSlice.indexOf("if (!app.isPackaged || process.env.MINGDAO_NO_AUTOUPDATE === '1') return;");
  const guard = setupSlice.indexOf('if (!updaterConfigPresent()) {');
  const log = setupSlice.indexOf('本构建缺少 app-update.yml（本地 --dir 开发构建），跳过自动更新');
  const ret = setupSlice.indexOf('return;', guard);
  const imp = setupSlice.indexOf("import('electron-updater')");
  assert.ok(early >= 0, '（前置）setupAutoUpdate 仍保留 isPackaged / MINGDAO_NO_AUTOUPDATE 早退');
  assert.ok(guard > early, 'setupAutoUpdate 的 app-update.yml 守卫必须在 isPackaged/NO_AUTOUPDATE 早退之后');
  assert.ok(log > guard, '缺配置时必须记一行含「本构建缺少 app-update.yml（本地 --dir 开发构建），跳过自动更新」的日志');
  assert.ok(ret > log && imp > ret, '缺配置分支必须 return，且位置在 import(electron-updater) 初始化之前');
  assert.match(
    setupSlice,
    /if \(!updaterConfigPresent\(\)\) \{\s*\n\s*updLog\('本构建缺少 app-update\.yml[^']*'\);\s*\n\s*return;\s*\n\s*\}/,
    '缺配置分支必须是「updLog(...) + return;」——不得落进 electron-updater 初始化（否则仍会 raw ENOENT）'
  );
  ok('⑥ setupAutoUpdate：缺 app-update.yml → updLog + return，位于 electron-updater 初始化之前');
}

// ⑦ checkUpdatesFromMenu 顺序：deb 分支 → app-update.yml 守卫 → ensureUpdateEndpoint / electron-updater
{
  const deb = chkSlice.indexOf('await runDebUpdateFlow({ fromMenu: true });');
  const guard = chkSlice.indexOf('if (!updaterConfigPresent()) {');
  const ep = chkSlice.indexOf('await ensureUpdateEndpoint();');
  const imp = chkSlice.indexOf("import('electron-updater')");
  assert.ok(deb >= 0, '（前置）checkUpdatesFromMenu 仍保留 deb 分支 runDebUpdateFlow({ fromMenu: true })');
  assert.ok(guard > deb, 'checkUpdatesFromMenu：deb 分支必须在 app-update.yml 守卫之前（deb 通道不依赖 app-update.yml）');
  assert.ok(ep > guard, 'checkUpdatesFromMenu：app-update.yml 守卫必须在 ensureUpdateEndpoint 之前');
  assert.ok(imp > guard, 'checkUpdatesFromMenu：app-update.yml 守卫必须在 import(electron-updater) 之前（不放 raw ENOENT）');
  ok('⑦ 顺序：deb 分支 → app-update.yml 守卫 → ensureUpdateEndpoint / electron-updater');
}

// ⑧ 缺配置对话框：标题 / 正文 / detail（当前版本+官网+日志）/ return / 不走「更新失败」
{
  const guardStart = chkSlice.indexOf('if (!updaterConfigPresent()) {');
  const tryAt = chkSlice.indexOf('\n  try {', guardStart);
  assert.ok(guardStart >= 0 && tryAt > guardStart, '（前置）应能切出 checkUpdatesFromMenu 的缺配置守卫块');
  const guardBlock = chkSlice.slice(guardStart, tryAt);
  assert.ok(guardBlock.includes("title: '此构建不支持自动更新'"), '缺配置对话框标题必须是「此构建不支持自动更新」');
  assert.ok(
    guardBlock.includes('当前是本地开发构建（缺少 app-update.yml），不能自动更新；请使用正式安装包，或到官网下载最新安装包'),
    '缺配置对话框正文必须说明本地开发构建 + 请使用正式安装包/官网下载'
  );
  assert.ok(guardBlock.includes('当前版本：v${ver}'), 'detail 必须带当前版本');
  assert.ok(guardBlock.includes('updateDownloadPage()'), 'detail 必须带官网下载链接（跟随选中线路）');
  assert.ok(guardBlock.includes('desktopLogFile()'), 'detail 必须带日志路径');
  assert.ok(/需要\s*\n?\s*return;/.test(guardBlock) || /\n\s*return;\s*\n/.test(guardBlock), '缺配置分支处理完必须 return——不得落进 electron-updater');
  assert.ok(!guardBlock.includes('showUpdateFailure'), '缺配置是开发构建提示，不走「更新失败」告警（不是网络/校验失败）');
  ok('⑧ 缺配置对话框：标题/正文/当前版本/官网/日志路径 + return（不再 raw ENOENT）');
}

// ⑨ 守卫范围：只在 setupAutoUpdate / checkUpdatesFromMenu 两处；deb 通道不受此守卫影响
{
  const occurrences = [...mainCode.matchAll(/if \(!updaterConfigPresent\(\)\) \{/g)].length;
  assert.equal(occurrences, 2, 'updaterConfigPresent 守卫只应出现在 setupAutoUpdate 与 checkUpdatesFromMenu 两处');
  assert.ok(
    chkSlice.indexOf('if (LINUX_NO_APPIMAGE) {') < chkSlice.indexOf('if (!updaterConfigPresent()) {'),
    'deb 分支（LINUX_NO_APPIMAGE）必须早于守卫——deb 形态仍走 runDebUpdateFlow，不被 app-update.yml 守卫拦住'
  );
  // 正式安装包（config 存在）继续走原 electron-updater 路径：守卫之后仍有 checkForUpdates 调用。
  assert.ok(chkSlice.indexOf('autoUpdater.checkForUpdates()') > chkSlice.indexOf('if (!updaterConfigPresent()) {'), '正式包（有 app-update.yml）仍走 electron-updater.checkForUpdates()');
  ok('⑨ 守卫范围：只在两处；deb 分支不受影响；正式包继续走 electron-updater');
}

// ─────────────────────────────────────────────────────────────────────────────
// v0.13.2（审计 M-05(a)）：`autoInstallOnAppQuit` 的 TOCTOU —— 验签 await 期间退出可装未验签包。
//
// 旧实现：update-downloaded → await verifyDownloadedUpdate(info)（取 .sig 联网，可能几秒）→
// 只在"验签失败"分支才 autoInstallOnAppQuit=false。等待期间 autoInstallOnAppQuit 仍是
// electron-updater 的默认 true → 用户退出即安装**尚未验签**的包。
// 修：入口、任何 await 之前立刻置 false；只有用户点了「立即重启安装」才允许 true。
// 状态机单源在 update-verify.js（autoInstallOnAppQuitForState / nextUpdateInstallState）。
// ─────────────────────────────────────────────────────────────────────────────

const UV = await import(pathToFileURL(path.join(root, 'desktop', 'update-verify.js')).href);
const dlStart = mainCode.indexOf("autoUpdater.on('update-downloaded', async (info) => {");
const dlEnd = mainCode.indexOf('autoUpdater.checkForUpdates().catch', dlStart);
assert.ok(dlStart >= 0 && dlEnd > dlStart, '（前置）应能定位 setupAutoUpdate 的 update-downloaded 处理器');
const dlSlice = mainCode.slice(dlStart, dlEnd);

// ⑩ 纯函数状态机：只有 confirmed 允许 true；遍历所有转移，只有 verified --confirm--> confirmed。
{
  const states = [...UV.UPDATE_INSTALL_GATE_STATES];
  assert.deepEqual(states, ['idle', 'entered', 'verified', 'rejected', 'cancelled', 'confirmed'], '状态集合必须完整且稳定');
  assert.equal(UV.autoInstallOnAppQuitForState('confirmed'), true, '只有 confirmed（用户已确认）才允许退出时安装');
  for (const s of states.filter((x) => x !== 'confirmed')) {
    assert.equal(UV.autoInstallOnAppQuitForState(s), false, `非 confirmed 状态 ${s} 必须不允许退出时安装（fail-closed）`);
  }
  for (const s of ['', null, undefined, 'CONFIRMED', 'confirmed ', 'other', 0, {}]) {
    assert.equal(UV.autoInstallOnAppQuitForState(/** @type {any} */ (s)), false, `未知/变形状态必须 false：${String(s)}`);
  }

  // 正常路径：等待验签（entered）与"验签通过等用户点"（verified）都必须 false；确认后才 true。
  let s = 'idle';
  s = UV.nextUpdateInstallState(s, 'download-complete');
  assert.equal(s, 'entered', '收到 update-downloaded → entered');
  assert.equal(UV.autoInstallOnAppQuitForState(s), false, 'await 验签期间（entered）必须 false——这正是旧实现漏掉的窗口');
  s = UV.nextUpdateInstallState(s, 'verify-pass');
  assert.equal(s, 'verified');
  assert.equal(UV.autoInstallOnAppQuitForState(s), false, '验签通过但用户未确认（verified）仍必须 false');
  s = UV.nextUpdateInstallState(s, 'confirm');
  assert.equal(s, 'confirmed', '用户确认 → confirmed');
  assert.equal(UV.autoInstallOnAppQuitForState(s), true, '用户确认后才允许 true');
  assert.equal(UV.nextUpdateInstallState(s, 'cancel'), 'confirmed', 'confirmed 是终态（之后的 cancel 不能把它改回去）');

  // 拒绝 / 取消 / 绕过尝试：都不能到 confirmed。
  assert.equal(UV.nextUpdateInstallState('entered', 'verify-reject'), 'rejected', '验签失败 → rejected');
  assert.equal(UV.nextUpdateInstallState('verified', 'cancel'), 'cancelled', '用户点「稍后」→ cancelled');
  assert.equal(UV.nextUpdateInstallState('entered', 'cancel'), 'cancelled', '验签期间取消 → cancelled');
  for (const from of states) {
    assert.equal(UV.nextUpdateInstallState(from, 'confirm'), from === 'verified' ? 'confirmed' : from, `${from} + confirm 只有 verified 能到 confirmed`);
  }
  assert.equal(UV.nextUpdateInstallState('rejected', 'confirm'), 'rejected', 'rejected + confirm 不得放行');
  assert.equal(UV.nextUpdateInstallState('cancelled', 'confirm'), 'cancelled', 'cancelled + confirm 不得放行');
  assert.equal(UV.nextUpdateInstallState('entered', 'confirm'), 'entered', 'entered + confirm 不得跳过验签');
  assert.equal(UV.nextUpdateInstallState('idle', 'confirm'), 'idle', 'idle + confirm 不得放行');
  assert.equal(UV.nextUpdateInstallState('verified', 'download-complete'), 'verified', '未定义事件不改变状态');

  // 穷举：任何 (state,event) 组合，落到 confirmed 当且仅当 verified + confirm；否则 autoInstall 必为 false。
  const events = ['download-complete', 'verify-pass', 'verify-reject', 'confirm', 'cancel', '', 'unknown', 'CONFIRM'];
  for (const from of states) {
    for (const ev of events) {
      const to = UV.nextUpdateInstallState(from, ev);
      assert.ok(states.includes(to), `转移结果必须是合法状态：${from}+${ev} → ${to}`);
      if (to === 'confirmed') {
        assert.ok((from === 'verified' && ev === 'confirm') || from === 'confirmed', `只有 verified+confirm 能**进入** confirmed，confirmed 为终态（实际 ${from}+${ev}）`);
      }
      if (UV.autoInstallOnAppQuitForState(to)) assert.equal(to, 'confirmed', 'true 只属于 confirmed');
    }
  }
  for (const ev of events) {
    assert.equal(UV.nextUpdateInstallState('garbage', ev), 'garbage', '未知状态 + 任意事件都不改变状态（绝不默认放行）');
    assert.equal(UV.nextUpdateInstallState('', ev), '', '空状态 + 任意事件都不改变状态（绝不默认放行）');
    assert.equal(UV.autoInstallOnAppQuitForState('garbage'), false, '未知状态的 autoInstall 必为 false');
  }
  ok('⑩ M-05(a) 状态机（纯函数）：entered/verified 均 false、只有 verified--confirm-->confirmed 才 true；拒绝/取消/跳过验签都到不了 confirmed');
}

// ⑪ 源码顺序：入口、任何 await 之前就置 false（fail-closed 的窗口必须为 0）。
{
  assert.match(mainCode, /import\s*\{[^}]*autoInstallOnAppQuitForState[^}]*nextUpdateInstallState[^}]*\}\s*from\s*'\.\/update-verify\.js'/, 'main.js 必须从 update-verify.js 导入状态机（单源）');
  assert.ok(dlSlice.length > 0);
  const letState = dlSlice.indexOf("let installGateState = nextUpdateInstallState('idle', 'download-complete')");
  const entryAssign = dlSlice.indexOf('autoUpdater.autoInstallOnAppQuit = autoInstallOnAppQuitForState(installGateState)');
  const firstAwait = dlSlice.indexOf('await ');
  const verifyCall = dlSlice.indexOf('await verifyDownloadedUpdate(info)');
  assert.ok(letState >= 0, 'update-downloaded 入口必须初始化门禁状态（idle + download-complete → entered）');
  assert.ok(entryAssign > letState, '入口必须立刻用状态机把 autoInstallOnAppQuit 置为 entered 的值（false）');
  assert.ok(firstAwait > entryAssign, 'autoInstallOnAppQuit=false 必须发生在**任何 await 之前**（旧实现先 await verifyDownloadedUpdate 再关 → 窗口）');
  assert.ok(verifyCall > entryAssign, '验签调用必须在入口关闭 autoInstallOnAppQuit 之后');
  const gateState = dlSlice.indexOf("installGateState = nextUpdateInstallState(installGateState, gate.allowInstall === false ? 'verify-reject' : 'verify-pass')");
  assert.ok(gateState > verifyCall, '验签结果必须经状态机转移（verify-reject / verify-pass）');
  assert.ok(dlSlice.indexOf('autoUpdater.autoInstallOnAppQuit = autoInstallOnAppQuitForState(installGateState)', gateState) > gateState, '验签后必须按状态机重新赋值（verified 仍 false）');
  // 拒绝分支仍显式写 false（独立于入口顺序；也是 smoke §135 的既有守卫）。
  assert.ok(/if \(gate\.allowInstall === false\) \{[\s\S]{0,500}autoUpdater\.autoInstallOnAppQuit = false;/.test(dlSlice), '拒绝分支必须显式关掉 autoInstallOnAppQuit');
  assert.equal(dlSlice.includes('autoInstallOnAppQuit = true'), false, '不得再出现无条件的 autoInstallOnAppQuit = true（只能经状态机 confirmed）');
  ok('⑪ M-05(a) 源码顺序：update-downloaded 入口（首个 await 之前）已置 false；验签后才转移状态；拒绝分支显式 false；无裸 true');
}

// ⑫ 放行路径：只有用户点「立即重启安装」（response 0）后，经状态机 confirm 才置 true，紧接 quitAndInstall。
{
  const confirmState = dlSlice.indexOf("installGateState = nextUpdateInstallState(installGateState, 'confirm')");
  const confirmAssign = dlSlice.indexOf('autoUpdater.autoInstallOnAppQuit = autoInstallOnAppQuitForState(installGateState)', confirmState);
  const quitAt = dlSlice.indexOf('autoUpdater.quitAndInstall()');
  assert.ok(confirmState > 0, '用户确认后必须经状态机 confirm 转移');
  assert.ok(confirmAssign > confirmState, 'confirm 之后必须按状态机把 autoInstallOnAppQuit 置 true');
  assert.ok(quitAt > confirmAssign, '置 true 必须在 quitAndInstall 之前、且只在用户确认后的分支里');
  // 取消分支（response !== 0）必须先转移状态再 return —— 不得把 true 留给"稍后"。
  const cancelIdx = dlSlice.indexOf('if (r.response !== 0) {');
  assert.ok(cancelIdx > 0, '就绪弹窗必须有"非 0 响应 → 不安装"的早退分支');
  const cancelBlock = dlSlice.slice(cancelIdx, dlSlice.indexOf('\n            }', cancelIdx) + 14);
  assert.ok(cancelBlock.includes("nextUpdateInstallState(installGateState, 'cancel')"), '用户点「稍后」必须转移为 cancelled');
  assert.ok(cancelBlock.includes('autoInstallOnAppQuitForState(installGateState)'), '取消分支必须按状态机赋值（cancelled → false）');
  assert.ok(cancelBlock.includes('return;'), '取消分支必须 return（不得继续到 quitAndInstall）');
  assert.ok(cancelIdx < confirmState, '取消早退必须排在确认放行之前');
  ok('⑫ M-05(a) 放行路径：仅 response 0 经 confirm 才 true + quitAndInstall；取消分支转 cancelled 并 return');
}

console.log(`\n桌面更新配置守卫（v0.13.1 + v0.13.2 M-05(a)）：${passed} 项通过`);
