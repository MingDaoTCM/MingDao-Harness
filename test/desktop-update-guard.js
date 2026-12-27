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

console.log(`\n桌面更新配置守卫（v0.13.1）：${passed} 项通过`);
