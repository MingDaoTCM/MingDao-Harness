// v0.14.0（审计 §6.1 / L-01 / M-09）：桌面壳原生菜单只保留「帮助」+ 删菜单后的快捷键兜底 + 托盘降级退出。
//
// 本套件钉住的是**纯逻辑边界 + 源码接线**（零 Electron、零图形环境、零网络）：
//   ① `HELP_MENU_ITEMS` 5 项顺序 / 文案 / URL；
//   ② `helpMenuTemplate` 的顶级项、分隔线位置与各点击回调的分派（spies 断言）；
//   ③ `applicationMenuTemplate`：macOS = [appMenu, help]（系统 appMenu 必须保留），
//      Windows/Linux = [help]（唯一顶级菜单）；三平台都不得再出现 文件/编辑/视图/窗口；
//   ④ `shortcutAction` 的快捷键矩阵：Cmd/Ctrl+C/X/V/A/Z（Shift=redo）、Cmd/Ctrl+W 关闭窗口、
//      开发态 reload/F12、缩放与全屏、修饰键/键型/大小写边界；
//   ⑤ `shouldQuitOnAllClosed`：darwin/win32/linux × 有/无托盘（M-09 托盘降级退出）；
//   ⑥ main.js 源码绊线：菜单只经 help-menu.js 组装、不再有四个业务顶级菜单、autoHideMenuBar 按平台条件
//      （macOS 不隐藏系统菜单栏，Win/Linux 默认隐藏）+ setMenuBarVisibility(false) 仅在 Win/Linux、
//      before-input-event 接线各动作、buildTray 失败留痕/置降级标志、close 仅在托盘可用时拦截、
//      window-all-closed 调用 app.quit()、关于弹窗文案；
//      electron-builder.yml files 白名单含 help-menu.js（main.js 静态 import，漏打包 = 主进程起不来）。
//   ⑧ v0.14.1：桌面壳帮助入口可见（顶栏 ? 与原生「帮助」菜单两处并存，hb.hidden=false）、
//      mdh:check-updates 注册（无参数 / 受信发送方校验 / 触发 checkUpdatesFromMenu）、
//      preload 暴露 checkForUpdates 且只走该通道。
//
// 诚实边界（未验证项）：真实 Electron 的 before-input-event 在各平台/输入法/密码框/多行选区下的
// 分发行为、macOS 真机 Cmd+C/V/X/A/Z 与 Cmd+Q/Cmd+W/全屏、Windows/Linux Alt 唤出菜单栏，需真机
// 人工验收（审计 L-01）；本套件只证明「判定逻辑正确」与「main.js 已按判定接线」。
//
// 用法：node test/desktop-menu-help.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const H = await import(pathToFileURL(path.join(root, 'desktop', 'help-menu.js')).href);
const mainSrc = fs.readFileSync(path.join(root, 'desktop', 'main.js'), 'utf8');
const builderYml = fs.readFileSync(path.join(root, 'desktop', 'electron-builder.yml'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(root, 'desktop', 'preload.cjs'), 'utf8');
const appSrcForHelp = fs.readFileSync(path.join(root, 'src', 'web', 'app.js'), 'utf8');
const indexHtmlForHelp = fs.readFileSync(path.join(root, 'src', 'web', 'index.html'), 'utf8');

let passed = 0;
const ok = (/** @type {string} */ name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

// 去整行注释再做源码断言（注释里提到旧菜单名不算"还在构建"）。
const codeOnly = (/** @type {string} */ src) =>
  src
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
const mainCode = codeOnly(mainSrc);
const FORBIDDEN_TOP = ['文件', '编辑', '视图', '窗口'];

// ─────────────────────────────────────────────────────────────────────────────
// ① 帮助菜单单一数据源：5 项顺序 / 文案 / URL
// ─────────────────────────────────────────────────────────────────────────────
{
  const items = H.HELP_MENU_ITEMS;
  assert.ok(Array.isArray(items), 'HELP_MENU_ITEMS 必须是数组');
  assert.equal(items.length, 5, '帮助菜单必须恰好 5 项（官网/检查更新/文档/问题反馈/关于）');
  assert.deepEqual(
    items.map((i) => i.label),
    ['官网', '检查更新', '文档（Gitee）', '问题反馈', '关于MingDao Harness'],
    '帮助菜单 5 项顺序必须是 官网 → 检查更新 → 文档（Gitee） → 问题反馈 → 关于MingDao Harness'
  );
  const byKey = Object.fromEntries(items.map((i) => [i.key, i]));
  assert.equal(byKey.official.label, '官网', '第 1 项文案必须是「官网」');
  assert.equal(byKey.official.url, 'https://harness.mingdao.ai', '官网必须指向 https://harness.mingdao.ai');
  assert.equal(byKey.checkUpdates.label, '检查更新', '第 2 项文案必须是「检查更新」');
  assert.equal(byKey.docs.label, '文档（Gitee）', '第 3 项文案必须是「文档（Gitee）」');
  assert.equal(
    byKey.docs.url,
    'https://gitee.com/MingDaoTCM/MingDao-harness',
    '文档（Gitee）必须指向仓库根 https://gitee.com/MingDaoTCM/MingDao-harness（避免 docs 目录直链 404）'
  );
  assert.equal(byKey.feedback.label, '问题反馈', '第 4 项文案必须是「问题反馈」（去掉「（社区论坛）」）');
  assert.equal(byKey.feedback.url, 'https://harness.mingdao.ai/forum/', '问题反馈必须指向社区论坛 https://harness.mingdao.ai/forum/');
  assert.equal(byKey.about.label, '关于MingDao Harness', '关于项文案必须保留无空格写法「关于MingDao Harness」');
  // 只有 3 个外链项带 url；检查更新/关于走回调，不得挂外链。
  assert.equal('url' in byKey.checkUpdates, false, '「检查更新」不得配置外链 url（必须走 checkUpdates 回调）');
  assert.equal('url' in byKey.about, false, '「关于」不得配置外链 url（必须走关于弹窗）');
  assert.equal(
    items.filter((i) => typeof i.url === 'string').length,
    3,
    '只有 官网/文档（Gitee）/问题反馈 三项带 url 外链'
  );
  assert.equal(items.some((i) => i.type === 'separator'), false, '分隔线不属于数据项，应由 helpMenuTemplate 插入');
  ok('① HELP_MENU_ITEMS：5 项顺序 / 文案（无空格「关于MingDao Harness」、去「社区论坛」）/ 3 个外链 URL / 回调项不挂 url');
}

// ─────────────────────────────────────────────────────────────────────────────
// ② helpMenuTemplate：顶级项 / 分隔线 / 菜单结构
// ─────────────────────────────────────────────────────────────────────────────
{
  const tpl = H.helpMenuTemplate({});
  assert.equal(tpl.role, 'help', '帮助菜单顶级项必须是 role:help');
  assert.equal(tpl.label, '帮助', '帮助菜单顶级项文案必须是「帮助」');
  assert.ok(Array.isArray(tpl.submenu), '帮助菜单必须有 submenu');
  assert.equal(tpl.submenu.length, 6, '帮助子菜单必须是 5 项 + 1 条分隔线（共 6 项）');
  assert.deepEqual(
    tpl.submenu.map((it) => (it.type === 'separator' ? '—' : it.label)),
    ['官网', '检查更新', '文档（Gitee）', '问题反馈', '—', '关于MingDao Harness'],
    '帮助子菜单顺序必须是 官网/检查更新/文档（Gitee）/问题反馈/分隔线/关于MingDao Harness'
  );
  assert.deepEqual(tpl.submenu[4], { type: 'separator' }, '分隔线必须恰好一条、位于「问题反馈」与「关于MingDao Harness」之间（submenu[4]）');
  assert.equal(tpl.submenu.filter((it) => it.type === 'separator').length, 1, '分隔线必须恰好一条');
  for (const it of tpl.submenu) {
    if (it.type === 'separator') continue;
    assert.equal(typeof it.click, 'function', `帮助项「${it.label}」必须有 click 回调`);
  }
  ok('② helpMenuTemplate：role:help / label:帮助 / 5 项顺序 / 唯一分隔线位于问题反馈与关于之间');
}

// ─────────────────────────────────────────────────────────────────────────────
// ③ 回调分派：外链三项各开各的 URL；检查更新只调 checkUpdates；关于只调 showAbout
// ─────────────────────────────────────────────────────────────────────────────
{
  const opened = [];
  let updates = 0;
  let about = 0;
  const tpl = H.helpMenuTemplate({
    openExternal: (url) => opened.push(url),
    checkUpdates: () => {
      updates += 1;
    },
    showAbout: () => {
      about += 1;
    },
  });
  const click = (/** @type {string} */ label) => {
    const it = tpl.submenu.find((x) => x.label === label);
    assert.ok(it && typeof it.click === 'function', `（前置）找不到帮助项「${label}」`);
    it.click();
  };
  click('官网');
  assert.deepEqual(opened, ['https://harness.mingdao.ai'], '点击「官网」必须 openExternal 官网地址');
  click('文档（Gitee）');
  click('问题反馈');
  assert.deepEqual(
    opened,
    ['https://harness.mingdao.ai', 'https://gitee.com/MingDaoTCM/MingDao-harness', 'https://harness.mingdao.ai/forum/'],
    '点击「文档（Gitee）」「问题反馈」必须分别 openExternal 对应地址'
  );
  assert.equal(updates, 0, '（前置）尚未点击检查更新');
  click('检查更新');
  assert.equal(updates, 1, '点击「检查更新」必须调用 checkUpdates（不得改走外链或关于）');
  assert.equal(opened.length, 3, '点击「检查更新」不得触发 openExternal');
  assert.equal(about, 0, '点击「检查更新」不得弹出关于框');
  click('关于MingDao Harness');
  assert.equal(about, 1, '点击「关于MingDao Harness」必须调用 showAbout');
  assert.equal(opened.length, 3, '点击「关于」不得打开外链');
  assert.equal(updates, 1, '点击「关于」不得触发检查更新');

  // 默认依赖（未注入 / 非函数）时点击不得抛错——main.js 组装遗漏也不应崩菜单。
  assert.doesNotThrow(() => {
    for (const deps of [undefined, {}, { openExternal: 'not-a-function' }]) {
      const t0 = H.helpMenuTemplate(deps);
      for (const it of t0.submenu) if (typeof it.click === 'function') it.click();
    }
  }, 'helpMenuTemplate 未注入依赖时点击各项不得抛错（默认 no-op）');
  ok('③ 点击分派：3 个外链各开各的 URL / 检查更新只调 checkUpdates / 关于只调 showAbout / 缺省依赖不抛错');
}

// ─────────────────────────────────────────────────────────────────────────────
// ④ applicationMenuTemplate：macOS 保留 appMenu + help；Windows/Linux 仅 help
// ─────────────────────────────────────────────────────────────────────────────
{
  const macTop = H.applicationMenuTemplate('darwin', {});
  assert.equal(macTop.length, 2, 'macOS 顶级菜单必须是 [appMenu, 帮助]——系统 appMenu（Cmd+Q/隐藏）必须保留');
  assert.deepEqual(macTop[0], { role: 'appMenu' }, 'macOS 顶级菜单必须是 [appMenu, 帮助]——系统 appMenu（Cmd+Q/隐藏）必须保留');
  assert.equal(macTop[1].role, 'help', 'macOS 第二个顶级项必须是 role:help 的「帮助」');
  assert.equal(macTop[1].label, '帮助', 'macOS 帮助顶级项文案必须是「帮助」');

  // deps 必须透传到帮助子菜单（main.js 的三组回调经此生效）。
  const opened = [];
  const macWithDeps = H.applicationMenuTemplate('darwin', { openExternal: (u) => opened.push(u) });
  macWithDeps[1].submenu[0].click();
  assert.deepEqual(opened, ['https://harness.mingdao.ai'], 'applicationMenuTemplate 必须把 deps 透传给帮助子菜单的回调');

  const winTop = H.applicationMenuTemplate('win32', {});
  assert.equal(winTop.length, 1, 'Windows 顶级菜单必须只有「帮助」一个（不得含 appMenu）');
  assert.equal(winTop[0].role, 'help', 'Windows 唯一顶级项必须是 role:help');
  assert.equal(winTop[0].label, '帮助', 'Windows 唯一顶级项文案必须是「帮助」');

  const linuxTop = H.applicationMenuTemplate('linux', {});
  assert.equal(linuxTop.length, 1, 'Linux 顶级菜单必须只有「帮助」一个（不得含 appMenu）');
  assert.equal(linuxTop[0].role, 'help', 'Linux 唯一顶级项必须是 role:help');
  assert.equal(linuxTop[0].label, '帮助', 'Linux 唯一顶级项文案必须是「帮助」');

  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const item of H.applicationMenuTemplate(platform, {})) {
      assert.equal(
        FORBIDDEN_TOP.includes(item.label),
        false,
        `顶级菜单不得再出现 文件/编辑/视图/窗口（${platform} 出现「${item.label}」）`
      );
    }
  }
  ok('④ 顶级模板：macOS = [appMenu, help] / Windows = [help] / Linux = [help] / 三平台无 文件/编辑/视图/窗口 / deps 透传');
}

// ─────────────────────────────────────────────────────────────────────────────
// ⑤ shortcutAction：删除编辑/视图菜单后的快捷键矩阵
// ─────────────────────────────────────────────────────────────────────────────
{
  const k = (/** @type {string} */ key, /** @type {Record<string, boolean>} */ mods = {}) => ({ type: 'keyDown', key, ...mods });
  const S = (/** @type {any} */ input, /** @type {string} */ platform, /** @type {boolean} */ isDev = false) => H.shortcutAction(input, platform, isDev);
  const act = (/** @type {any} */ input, /** @type {string} */ platform, /** @type {boolean} */ isDev = false) => S(input, platform, isDev)?.action ?? null;
  const MODS = [
    ['darwin', { meta: true }],
    ['win32', { control: true }],
    ['linux', { control: true }],
  ];

  // 剪贴板/全选：三平台 × 四键
  for (const [key, action] of [
    ['c', 'copy'],
    ['x', 'cut'],
    ['v', 'paste'],
    ['a', 'selectAll'],
  ]) {
    for (const [platform, mod] of MODS) {
      const d = S(k(key, mod), platform);
      assert.ok(d, `剪贴板快捷键 ${key} 必须被接管（${platform}）——删除「编辑」菜单后的兜底`);
      assert.equal(d.action, action, `剪贴板快捷键 ${key} 必须映射到 ${action}（${platform}）`);
      assert.equal(d.preventDefault, true, `剪贴板快捷键 ${key} 必须 preventDefault（${platform}）`);
    }
  }

  // 撤销/重做（Shift = redo）
  for (const [platform, mod] of MODS) {
    assert.equal(act(k('z', mod), platform), 'undo', `Cmd/Ctrl+Z 必须映射到 undo（${platform}）`);
    assert.equal(act(k('z', { ...mod, shift: true }), platform), 'redo', `Cmd/Ctrl+Shift+Z 必须映射到 redo（${platform}）`);
    assert.equal(act(k('Z', mod), platform), 'undo', `大写键名 Cmd/Ctrl+Z 也必须映射到 undo（${platform}）`);
  }

  // 边界：Shift 不误触发 C/X/V/A；Alt 不接管；只认平台对应修饰键；非 keyDown 不接管
  for (const [key, action] of [
    ['c', 'copy'],
    ['x', 'cut'],
    ['v', 'paste'],
    ['a', 'selectAll'],
  ]) {
    for (const [platform, mod] of MODS) {
      assert.equal(act(k(key, { ...mod, shift: true }), platform), null, `Shift+${key} 不得误触发 ${action}（${platform}）`);
      assert.equal(act(k(key, { ...mod, alt: true }), platform), null, `带 Alt 的 ${key} 组合不得接管（${platform}）`);
    }
  }
  assert.equal(act(k('c', { control: true }), 'darwin'), null, 'macOS 仅 Ctrl+C 不得当作 copy（必须 Cmd+C）');
  assert.equal(act(k('c', { meta: true }), 'win32'), null, 'Windows 仅 Meta+C 不得当作 copy（必须 Ctrl+C）');
  assert.equal(act(k('c', { meta: true }), 'linux'), null, 'Linux 仅 Meta+C 不得当作 copy（必须 Ctrl+C）');
  assert.equal(act({ type: 'keyUp', key: 'c', meta: true }, 'darwin'), null, '非 keyDown 事件（keyUp/keyPress）不得接管');
  assert.equal(act(null, 'darwin'), null, '空 input 不得抛错/接管');

  // 关闭窗口：原「窗口 → 关闭窗口」菜单（role:'close'）的 Cmd/Ctrl+W 加速键
  for (const [platform, mod] of MODS) {
    assert.equal(act(k('w', mod), platform), 'closeWindow', 'Cmd/Ctrl+W 必须映射到 closeWindow（原「窗口→关闭窗口」菜单已删）');
    assert.equal(act(k('w', { ...mod, shift: true }), platform), null, `Shift+${platform === 'darwin' ? 'Cmd' : 'Ctrl'}+W 不得误触发关闭窗口`);
  }

  // 开发态 reload / F12；生产态不接管
  assert.equal(act(k('r', { meta: true }), 'darwin', true), 'reload', '开发态 Cmd/Ctrl+R 必须触发 reload');
  assert.equal(act(k('r', { control: true }), 'win32', true), 'reload', '开发态 Cmd/Ctrl+R 必须触发 reload');
  assert.equal(act(k('r', { control: true }), 'linux', true), 'reload', '开发态 Cmd/Ctrl+R 必须触发 reload');
  assert.equal(act(k('r', { meta: true }), 'darwin', false), null, '生产态 Cmd/Ctrl+R 不得接管 reload');
  assert.equal(act(k('r', { control: true }), 'win32', false), null, '生产态 Cmd/Ctrl+R 不得接管 reload');
  assert.equal(act(k('r', { control: true }), 'linux', false), null, '生产态 Cmd/Ctrl+R 不得接管 reload');

  const f12mac = S(k('F12'), 'darwin', true);
  assert.ok(f12mac, '开发态 F12 必须触发 toggleDevTools（无需修饰键）');
  assert.equal(f12mac.action, 'toggleDevTools', '开发态 F12 必须触发 toggleDevTools（无需修饰键）');
  assert.equal(f12mac.preventDefault, true, '开发态 F12 必须 preventDefault');
  assert.equal(act(k('F12'), 'win32', true), 'toggleDevTools', '开发态 F12 必须触发 toggleDevTools（无需修饰键）');
  assert.equal(act(k('F12'), 'linux', true), 'toggleDevTools', '开发态 F12 必须触发 toggleDevTools（无需修饰键）');
  assert.equal(act(k('F12'), 'darwin', false), null, '生产态 F12 不得接管');
  assert.equal(act(k('F12'), 'win32', false), null, '生产态 F12 不得接管');
  assert.equal(act(k('F12'), 'linux', false), null, '生产态 F12 不得接管');

  // 缩放（生产态也保留；无菜单后能力不丢）
  for (const [platform, mod] of MODS) {
    assert.equal(act(k('=', mod), platform), 'zoomIn', '缩放快捷键必须映射：Cmd/Ctrl+=/+/−/0 → zoomIn/zoomOut/resetZoom');
    assert.equal(act(k('+', { ...mod, shift: true }), platform), 'zoomIn', '缩放快捷键必须映射：Cmd/Ctrl+=/+/−/0 → zoomIn/zoomOut/resetZoom');
    assert.equal(act(k('-', mod), platform), 'zoomOut', '缩放快捷键必须映射：Cmd/Ctrl+=/+/−/0 → zoomIn/zoomOut/resetZoom');
    assert.equal(act(k('0', mod), platform), 'resetZoom', '缩放快捷键必须映射：Cmd/Ctrl+=/+/−/0 → zoomIn/zoomOut/resetZoom');
  }
  assert.equal(act(k('=', { meta: true }), 'darwin', false), 'zoomIn', '生产态缩放快捷键仍须生效（无视图菜单后保留）');

  // 全屏：macOS Cmd+Ctrl+F；Windows/Linux F11
  assert.equal(act(k('f', { meta: true, control: true }), 'darwin'), 'toggleFullscreen', '全屏快捷键必须映射：macOS Cmd+Ctrl+F、Windows/Linux F11 → toggleFullscreen');
  assert.equal(act(k('F11'), 'win32'), 'toggleFullscreen', '全屏快捷键必须映射：macOS Cmd+Ctrl+F、Windows/Linux F11 → toggleFullscreen');
  assert.equal(act(k('F11'), 'linux'), 'toggleFullscreen', '全屏快捷键必须映射：macOS Cmd+Ctrl+F、Windows/Linux F11 → toggleFullscreen');
  assert.equal(act(k('f', { meta: true }), 'darwin'), null, 'macOS 仅 Cmd+F 不得触发全屏（需 Cmd+Ctrl+F）');
  assert.equal(act(k('F11', { control: true }), 'win32'), null, 'Ctrl+F11 不得误触发全屏');
  assert.equal(act(k('F11'), 'darwin'), null, 'macOS F11 不得触发全屏');
  ok('⑤ shortcutAction：copy/cut/paste/selectAll/undo/redo/closeWindow + Shift/Alt/修饰键边界 + 开发态 reload/F12 + 缩放 + 全屏');
}

// ─────────────────────────────────────────────────────────────────────────────
// ⑥ shouldQuitOnAllClosed：darwin/win32/linux × 有/无托盘（M-09）
// ─────────────────────────────────────────────────────────────────────────────
{
  for (const hasTray of [true, false]) {
    assert.equal(
      H.shouldQuitOnAllClosed('darwin', hasTray),
      false,
      `macOS 关闭全部窗口不得退出（即使没有托盘；hasTray=${hasTray}；Dock/activate 可重新打开）`
    );
    assert.equal(
      H.shouldQuitOnAllClosed('win32', hasTray),
      !hasTray,
      `Windows 无托盘关闭全部窗口必须退出、有托盘应驻留托盘（hasTray=${hasTray}）`
    );
    assert.equal(
      H.shouldQuitOnAllClosed('linux', hasTray),
      !hasTray,
      `Linux 无托盘关闭全部窗口必须退出、有托盘应驻留托盘（hasTray=${hasTray}）`
    );
  }
  ok('⑥ shouldQuitOnAllClosed：darwin 恒 false / win32·linux 无托盘 true（退出）、有托盘 false（驻留）');
}

// ─────────────────────────────────────────────────────────────────────────────
// ⑦ main.js 源码接线绊线
// ─────────────────────────────────────────────────────────────────────────────
{
  // 静态 import 单一数据源
  assert.match(
    mainCode,
    /import\s*\{[^}]*applicationMenuTemplate[^}]*shortcutAction[^}]*shouldQuitOnAllClosed[^}]*\}\s*from\s*'\.\/help-menu\.js'/,
    'main.js 必须从 help-menu.js 静态导入 applicationMenuTemplate / shortcutAction / shouldQuitOnAllClosed'
  );

  // buildMenu / showAboutDialog
  const menuStart = mainCode.indexOf('function buildMenu()');
  const menuEnd = mainCode.indexOf('function showAboutDialog()', menuStart);
  assert.ok(menuStart >= 0 && menuEnd > menuStart, '（前置）应能定位 buildMenu / showAboutDialog');
  const menuSlice = mainCode.slice(menuStart, menuEnd);
  assert.ok(
    menuSlice.includes('applicationMenuTemplate(process.platform'),
    'buildMenu 必须经 applicationMenuTemplate(process.platform, …) 组装（帮助菜单单一数据源）'
  );
  assert.ok(
    menuSlice.includes('Menu.buildFromTemplate(template)') && menuSlice.includes('Menu.setApplicationMenu('),
    'buildMenu 必须 Menu.buildFromTemplate + Menu.setApplicationMenu 设置应用菜单'
  );
  assert.ok(menuSlice.includes('openExternal: (url) => shell.openExternal(url)'), 'buildMenu 必须把外链回调接到 shell.openExternal');
  assert.ok(menuSlice.includes('checkUpdates: () =>'), 'buildMenu 必须把「检查更新」接到 checkUpdatesFromMenu');
  assert.ok(menuSlice.includes('showAbout: () => showAboutDialog()'), 'buildMenu 必须把「关于」接到 showAboutDialog');
  for (const label of FORBIDDEN_TOP) {
    assert.equal(
      mainCode.includes(`label: '${label}'`),
      false,
      `main.js 不得再构建 文件/编辑/视图/窗口 顶级菜单（发现 label: '${label}'）`
    );
  }

  const aboutEnd = mainCode.indexOf('function loadIcon(', menuEnd);
  assert.ok(aboutEnd > menuEnd, '（前置）应能定位 showAboutDialog 结尾');
  const aboutSlice = mainCode.slice(menuEnd, aboutEnd);
  assert.ok(aboutSlice.includes('dialog.showMessageBox('), '关于弹窗必须用 dialog.showMessageBox');
  assert.ok(aboutSlice.includes('app.getVersion()'), '关于弹窗必须显示当前版本（app.getVersion()）');
  assert.ok(
    aboutSlice.includes('零依赖 DeepSeek-V4 智能体框架') && aboutSlice.includes('https://harness.mingdao.ai'),
    '关于弹窗必须包含简介与官网（沿用既有文案）'
  );

  // v0.14.1：菜单栏按平台条件——macOS 的系统菜单栏（appMenu + 帮助）必须始终可见；
  // 只有 Windows/Linux 才隐藏窗口内菜单栏（Alt 唤出「帮助」，见 setMenuBarVisibility）。
  assert.match(
    mainCode,
    /autoHideMenuBar:\s*process\.platform !== 'darwin'\s*,/,
    "BrowserWindow 必须 autoHideMenuBar: process.platform !== 'darwin'（macOS 不隐藏系统菜单栏；Win/Linux 默认隐藏、Alt 唤出）"
  );
  assert.equal(
    /autoHideMenuBar:\s*(?:true|false)\b/.test(mainCode),
    false,
    '不得写死 autoHideMenuBar: true/false 字面量（必须按平台条件；macOS 不隐藏系统菜单栏）'
  );
  // 语义：该表达式 darwin → false（系统菜单栏可见）、win32/linux → true（默认隐藏，Alt 唤出）。
  const autoHideExpr = (mainCode.match(/autoHideMenuBar:\s*(process\.platform !== 'darwin'),/) || [])[1];
  assert.ok(autoHideExpr, '（前置）应能提取 autoHideMenuBar 的平台表达式');
  const autoHideOn = (/** @type {string} */ platform) => Function('process', `return (${autoHideExpr});`)({ platform });
  assert.equal(autoHideOn('darwin'), false, 'macOS 上 autoHideMenuBar 必须为 false（系统菜单栏里的「帮助」始终可见）');
  assert.equal(autoHideOn('win32'), true, 'Windows 上 autoHideMenuBar 必须为 true（菜单栏默认隐藏，Alt 唤出）');
  assert.equal(autoHideOn('linux'), true, 'Linux 上 autoHideMenuBar 必须为 true（菜单栏默认隐藏，Alt 唤出）');
  // 只有 Windows/Linux 才调用 setMenuBarVisibility(false)；不得有无条件调用（macOS 无窗口内菜单栏，也不得隐藏系统菜单栏）。
  const visCalls = mainCode.split('\n').filter((l) => /win\.setMenuBarVisibility\(false\)/.test(l));
  assert.equal(visCalls.length, 1, 'createWindow 必须恰好调用一次 win.setMenuBarVisibility(false)（仅 Windows/Linux）');
  assert.match(
    visCalls[0],
    /if \(process\.platform !== 'darwin'\) win\.setMenuBarVisibility\(false\);/,
    "只有 Windows/Linux 才能调用 win.setMenuBarVisibility(false)（macOS 无窗口内菜单栏，不得隐藏系统菜单栏）"
  );
  assert.equal(/win\.setMenuBarVisibility\(true\)/.test(mainCode), false, '不得把菜单栏设为常显（Win/Linux 默认隐藏、Alt 唤出）');

  // before-input-event 快捷键兜底
  const bipStart = mainCode.indexOf("win.webContents.on('before-input-event'");
  const bipEnd = mainCode.indexOf('win.webContents.session.setPermissionRequestHandler', bipStart);
  assert.ok(bipStart >= 0 && bipEnd > bipStart, 'createWindow 必须注册 before-input-event 快捷键兜底（删除编辑/视图菜单后）');
  const bipSlice = mainCode.slice(bipStart, bipEnd);
  assert.ok(
    bipSlice.includes('shortcutAction(input, process.platform, isDev)'),
    'before-input-event 必须经 shortcutAction(input, process.platform, isDev) 判定（快捷键兜底）'
  );
  assert.ok(bipSlice.includes('event.preventDefault()'), 'before-input-event 命中映射后必须 event.preventDefault()');
  for (const call of [
    'wc.copy()',
    'wc.cut()',
    'wc.paste()',
    'wc.selectAll()',
    'wc.undo()',
    'wc.redo()',
    'wc.reload()',
    'wc.toggleDevTools()',
    'wc.setZoomLevel(',
    'win.setFullScreen(',
    'win.close()',
  ]) {
    assert.ok(bipSlice.includes(call), `before-input-event 必须接线 ${call}（删除菜单后的快捷键能力）`);
  }

  // buildTray：图标缺失 → 降级标志 + 留痕 + return（不得继续 new Tray）
  const trayStart = mainCode.indexOf('function buildTray()');
  const trayEnd = mainCode.indexOf('function showMainWindow()', trayStart);
  assert.ok(trayStart >= 0 && trayEnd > trayStart, '（前置）应能定位 buildTray');
  const traySlice = mainCode.slice(trayStart, trayEnd);
  const iconFailAt = traySlice.indexOf('if (!icon)');
  const flagAt = traySlice.indexOf('trayDegraded = true');
  const logAt = traySlice.indexOf("appLog('托盘图标缺失：关闭窗口将直接退出')");
  const newTrayAt = traySlice.indexOf('new Tray(icon)');
  assert.ok(
    iconFailAt >= 0 && flagAt > iconFailAt && logAt > iconFailAt,
    '托盘图标缺失分支必须置 trayDegraded=true 并写 appLog（M-09）'
  );
  assert.ok(logAt < newTrayAt, '托盘图标缺失必须 return（不得继续 new Tray）');
  assert.ok(traySlice.slice(iconFailAt, newTrayAt).includes('return;'), '托盘图标缺失分支必须在 new Tray 之前 return');
  // 托盘菜单保持原有「退出 MingDao Harness」
  assert.ok(traySlice.includes("label: '退出 MingDao Harness'"), '托盘菜单必须保留原有「退出 MingDao Harness」');
  assert.ok(traySlice.includes('quitting = true; app.quit()'), '托盘「退出 MingDao Harness」必须置 quitting 后 app.quit()');

  // close：只在托盘可用时 preventDefault + hide；无托盘（降级）不拦截
  const closeStart = mainCode.indexOf("win.on('close'");
  const closeEnd = mainCode.indexOf("win.webContents.on('before-input-event'", closeStart);
  assert.ok(closeStart >= 0 && closeEnd > closeStart, '（前置）应能定位 close 处理器');
  const closeSlice = mainCode.slice(closeStart, closeEnd);
  assert.ok(
    closeSlice.includes('!quitting && tray && !trayDegraded'),
    'close 处理器必须只在托盘可用（!quitting && tray && !trayDegraded）时 preventDefault+hide；无托盘不得拦截'
  );
  assert.ok(closeSlice.includes('e.preventDefault()') && closeSlice.includes('win.hide()'), 'close 处理器在托盘可用时必须 preventDefault + hide');

  // window-all-closed：按 shouldQuitOnAllClosed 判定，无托盘时 app.quit()
  const wacStart = mainCode.indexOf("app.on('window-all-closed'");
  assert.ok(wacStart >= 0, '（前置）应能定位 window-all-closed');
  const wacSlice = mainCode.slice(wacStart);
  assert.ok(
    wacSlice.includes('shouldQuitOnAllClosed(process.platform, !!tray && !trayDegraded)'),
    'window-all-closed 必须按 shouldQuitOnAllClosed(process.platform, 托盘可用) 判定是否退出'
  );
  assert.ok(wacSlice.includes('app.quit()'), 'window-all-closed 必须在无托盘（降级）时调用 app.quit()（M-09：关闭窗口后不得进程残留）');

  // 打包白名单：main.js 静态 import 的新模块必须随包（smoke §138 同款推导守卫）
  const filesIdx = builderYml.indexOf('\nfiles:\n');
  const extraIdx = builderYml.indexOf('\nextraResources:\n', filesIdx);
  assert.ok(filesIdx >= 0 && extraIdx > filesIdx, '（前置）应能定位 electron-builder.yml 的 files 段');
  const filesSlice = builderYml.slice(filesIdx, extraIdx);
  assert.match(
    filesSlice,
    /^\s*-\s+help-menu\.js\s*$/m,
    'electron-builder.yml 的 files 白名单必须包含 help-menu.js（main.js 静态 import，漏打包 = 打包版主进程起不来）'
  );
  ok('⑦ 源码绊线：import 单源 / 无四个业务顶级菜单 / 关于弹窗 / autoHideMenuBar 按平台条件（macOS 不隐藏）+ setMenuBarVisibility 仅 Win/Linux / before-input-event 全部动作 / buildTray 降级留痕 / close 条件 / window-all-closed / 打包白名单');
}

// ─────────────────────────────────────────────────────────────────────────────
// ⑧ v0.14.1：桌面壳帮助入口可见 + 检查更新 IPC（mdh:check-updates）+ preload 暴露面
// ─────────────────────────────────────────────────────────────────────────────
{
  // —— 桌面壳也显示 Web 顶栏 ? 帮助入口（与原生「帮助」菜单两处并存，5 项语义一致）——
  const initHelpStart = appSrcForHelp.indexOf('function initEnhanceChrome');
  const initHelpEnd = appSrcForHelp.indexOf('// v0.13.0 U2 / U3 接线', initHelpStart);
  assert.ok(initHelpStart >= 0 && initHelpEnd > initHelpStart, '（前置）应能定位 initEnhanceChrome 帮助入口接线');
  const initHelpSlice = appSrcForHelp.slice(initHelpStart, initHelpEnd);
  assert.ok(
    initHelpSlice.includes('hb.hidden = false;'),
    '桌面壳也必须显示 Web 帮助按钮（initEnhanceChrome 显式 hb.hidden = false；v0.14.1 用户反馈界面找不到帮助）'
  );
  assert.equal(/hb\.hidden\s*=\s*true/.test(initHelpSlice), false, '不得在桌面壳隐藏 Web 帮助按钮（v0.14.1 修复前桌面壳 hb.hidden = true）');
  assert.ok(initHelpSlice.includes('hb.onclick = () => toggleHelpMenu();'), '桌面壳顶栏 ? 必须接线到 toggleHelpMenu（与原生帮助菜单两处并存）');
  assert.ok(indexHtmlForHelp.includes('id="helpBtn"'), 'index.html 顶栏帮助入口 #helpBtn 必须存在（桌面壳也渲染同一 WebUI）');
  const helpMenuAt = indexHtmlForHelp.indexOf('id="helpMenu"');
  assert.ok(helpMenuAt > 0, 'index.html 帮助菜单 #helpMenu 必须存在（#helpBtn 与 #helpMenu 两处入口并存）');
  const helpMenuHtml = indexHtmlForHelp.slice(helpMenuAt);
  for (const act of ['official', 'update', 'docs', 'feedback', 'about']) {
    assert.ok(helpMenuHtml.includes(`data-help-act="${act}"`), `#helpMenu 必须含第 ${act} 项（5 项与原生帮助菜单一致）`);
  }

  // —— main.js：mdh:check-updates 注册（无参数、受信发送方校验、触发既有 checkUpdatesFromMenu）——
  const updStart = mainCode.indexOf("ipcMain.removeHandler('mdh:check-updates');");
  assert.ok(updStart >= 0, 'main.js 必须注册 mdh:check-updates（先 ipcMain.removeHandler 防重复注册）');
  const updEnd = mainCode.indexOf('const fileActionErr', updStart);
  assert.ok(updEnd > updStart, '（前置）应能定位 mdh:check-updates 注册块结尾');
  const updSlice = mainCode.slice(updStart, updEnd);
  const updHandlerMatch = updSlice.match(/ipcMain\.handle\('mdh:check-updates', async \(evt\) => \{([\s\S]*?)\n  \}\);/);
  assert.ok(
    updHandlerMatch,
    'mdh:check-updates 必须经 ipcMain.handle 注册，handler 签名只接事件对象 evt（无业务参数）'
  );
  const updHandler = updHandlerMatch[1];
  const trustAt = updSlice.indexOf('isTrustedIpcSender(evt, { allowedOrigin, mainWindow: win })');
  const invokeAt = updSlice.indexOf('void checkUpdatesFromMenu();');
  assert.ok(
    trustAt >= 0,
    'mdh:check-updates handler 必须先用 isTrustedIpcSender(evt, { allowedOrigin, mainWindow: win }) 校验发送方（主窗口主框架 + 精确受信 origin）'
  );
  assert.ok(invokeAt > trustAt, 'mdh:check-updates 必须在校验通过后才触发 checkUpdatesFromMenu()（拒绝分支不得触发检查更新）');
  assert.ok(
    /if \(!isTrustedIpcSender\(evt, \{ allowedOrigin, mainWindow: win \}\)\) \{/.test(updHandler),
    'mdh:check-updates 必须用 !isTrustedIpcSender(...) 作为拒绝条件（校验失败即拒绝）'
  );
  assert.ok(/return \{ ok: false, error: [^}]+ \};/.test(updHandler), 'mdh:check-updates 拒绝分支必须返回 { ok: false, error: ... }');
  assert.ok(
    /void checkUpdatesFromMenu\(\);[\s\S]{0,80}return \{ ok: true \};/.test(updHandler),
    'mdh:check-updates 校验通过后必须触发 checkUpdatesFromMenu() 并返回 { ok: true }'
  );
  assert.equal(
    /\b(startDir|root|path|payload)\b/.test(updHandler),
    false,
    'mdh:check-updates 不得读取/使用任何业务参数（能力面最小：无参数）'
  );
  assert.equal(
    (updSlice.match(/ipcMain\.handle\('mdh:check-updates'/g) || []).length,
    1,
    'mdh:check-updates 只能注册一次（重复注册会抛错）'
  );

  // —— preload：暴露 checkForUpdates，且只走 mdh:check-updates（箭头函数、无参数）——
  assert.match(
    preloadSrc,
    /checkForUpdates:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('mdh:check-updates'\),/,
    'preload 必须暴露 checkForUpdates 且只走 mdh:check-updates 通道（无参数；结果由主进程原生对话框呈现）'
  );
  assert.equal(/checkForUpdates[^\n]*ipcRenderer\.invoke\('mdh:pick-directory'/.test(preloadSrc), false, 'checkForUpdates 不得错走 mdh:pick-directory 通道');
  assert.equal(
    (preloadSrc.match(/ipcRenderer\.invoke\('mdh:check-updates'/g) || []).length,
    1,
    'mdh:check-updates 通道只允许在 checkForUpdates 一处 invoke'
  );
  ok('⑧ v0.14.1：桌面壳帮助入口可见（hb.hidden=false；顶栏 ? 与原生帮助菜单两处并存）/ mdh:check-updates 注册·受信校验·无参数·触发 checkUpdatesFromMenu / preload checkForUpdates 只走该通道');
}

console.log(`\n桌面菜单改版 + 快捷键兜底 + 托盘降级（v0.14.0 §6.1 / M-09）：${passed} 项通过`);
