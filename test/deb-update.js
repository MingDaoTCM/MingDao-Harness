// deb 安装形态自动更新的独立回归套件（v0.8.3）。
//
// 背景：Linux 上的 deb 安装（`/opt/MingDao Harness/`，无 `$APPIMAGE`）此前**不支持**自更新，
// 只弹"请到官网下载"。v0.8.3 给它接了一条独立通道：
//   feed（latest-linux-deb.yml）→ 语义化版本比较 → 下载 → sha512 **且** ed25519 来源签名
//   → 系统安装器 as user（没有安装器时回退 `pkexec dpkg -i`）→ 重启。
//   v0.13.1（UOS 20 真机）：安装器**绝不套 pkexec**（pkexec 清 GUI 环境 → 退出码 1）；没有安装器才回退 pkexec dpkg。
//
// 本套件固定住的是**纯函数边界 + 源码接线**（零网络、零 electron、零 root）：
//   ① feed URL / 极简 YAML 解析（正常 / 缺字段 / 脏行 / 非法版本）；
//   ② 语义化版本比较（升级 / 相同 / 回退 / 预发布小于同号正式版 / 非法串）；
//   ③ sha512（正确 / 篡改 / 空期望值）；
//   ④ `.sig` 文本两种格式（`ed25519:` 前缀 / 纯 base64）与坏输入；
//   ⑤ 安装计划形状（系统安装器 as user / 无安装器回退 pkexec dpkg -i，不用 apt；见 ⑪f）；
//   ⑥ main.js 接线绊线：deb 分支必须引用新清单、密钥环验签、pkexec、双校验失败删除；
//      同时 AppImage 的 electron-updater 路径必须原样还在（"只改 deb 分支"的证据）。
//
// 诚实边界：真实 `dpkg -i` 需要 root + polkit + 真实 .deb，CI 里无法验证（也不该验证）；
// 本套件只覆盖"决定装不装"的全部纯逻辑，安装动作本身留待发行侧人工验收（见 CHANGELOG）。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const D = await import(pathToFileURL(path.join(root, 'desktop', 'deb-update.js')).href);
const mainSrc = fs.readFileSync(path.join(root, 'desktop', 'main.js'), 'utf8');
const debSrc = fs.readFileSync(path.join(root, 'desktop', 'deb-update.js'), 'utf8');

let passed = 0;
const ok = (/** @type {string} */ name) => { passed += 1; console.log(`  ✓ ${name}`); };

const FEED_OK = [
  'version: 0.8.2',
  'path: mingdao-0.8.2-amd64.deb',
  'sha512: 3q2+7w==',
  'size: 76024290',
  'releaseDate: "2026-11-15T04:38:14.000Z"',
  '',
].join('\n');

// ---------- ① feed URL ----------
{
  assert.equal(D.debFeedUrl(), 'https://harness.mingdao.ai/updates/latest-linux-deb.yml', '默认 base 必须拼出官网清单地址');
  assert.equal(D.debFeedUrl('https://mirror.example/updates/'), 'https://mirror.example/updates/latest-linux-deb.yml', '带尾斜杠的 base 原样拼');
  assert.equal(D.debFeedUrl('https://mirror.example/updates'), 'https://mirror.example/updates/latest-linux-deb.yml', '缺尾斜杠的 base 必须补上');
  assert.equal(D.debFeedUrl(''), 'https://harness.mingdao.ai/updates/latest-linux-deb.yml', '空 base 回落默认（不拼出相对路径）');
  ok('① debFeedUrl：默认 / 带斜杠 / 缺斜杠 / 空值四种 base');
}

// ---------- ② feed 解析：正常 ----------
{
  const feed = D.parseDebFeed(FEED_OK);
  assert.ok(feed, '正常清单必须解析成功');
  assert.equal(feed.version, '0.8.2');
  assert.equal(feed.path, 'mingdao-0.8.2-amd64.deb', 'path 必须是清单里的文件名');
  assert.equal(feed.url, 'https://harness.mingdao.ai/downloads/mingdao-0.8.2-amd64.deb', 'url 必须由 downloads/<path> 拼出');
  assert.equal(feed.sha512, '3q2+7w==');
  assert.equal(feed.size, 76024290, 'size 必须是数字');
  ok('② parseDebFeed：正常清单（version/path/url/sha512/size 全字段）');
}

// ---------- ②b 线路选择后的下载目录（v0.9.2） ----------
{
  const hk = D.parseDebFeed(FEED_OK, { downloadsBase: 'https://harness.mingdao.ai/downloads/' });
  const sz = D.parseDebFeed(FEED_OK, { downloadsBase: 'https://harness.southdns.com/downloads/' });
  const szNoSlash = D.parseDebFeed(FEED_OK, { downloadsBase: 'https://harness.southdns.com/downloads' });
  assert.equal(sz?.url, 'https://harness.southdns.com/downloads/mingdao-0.8.2-amd64.deb', '选中深圳时安装包 url 必须拼到深圳 /downloads/');
  assert.equal(szNoSlash?.url, sz?.url, 'downloadsBase 缺尾斜杠/带尾斜杠必须拼出同一个 url（不能双斜杠）');
  assert.equal(hk?.url, 'https://harness.mingdao.ai/downloads/mingdao-0.8.2-amd64.deb');
  assert.equal(D.parseDebFeed(FEED_OK, { downloadsBase: '' })?.url, 'https://harness.mingdao.ai/downloads/mingdao-0.8.2-amd64.deb', '空 downloadsBase 必须回落香港');
  assert.equal(D.parseDebFeed(FEED_OK)?.url, hk?.url, '不传 downloadsBase 时行为与历史一致（默认香港）');
  ok('②b parseDebFeed：downloadsBase 可切到深圳（尾斜杠归一、空值回落香港、不传保持默认）');
}

// ---------- ③ feed 解析：缺字段 ----------
{
  assert.equal(D.parseDebFeed('version: 0.8.2\npath: a.deb\n'), null, '缺 sha512 必须整份拒绝（不能拿"无校验"的包去装）');
  assert.equal(D.parseDebFeed('version: 0.8.2\nsha512: x=\n'), null, '缺 path 必须拒绝');
  assert.equal(D.parseDebFeed('path: a.deb\nsha512: x=\n'), null, '缺 version 必须拒绝');
  assert.equal(D.parseDebFeed(''), null, '空文本必须拒绝');
  assert.equal(D.parseDebFeed(/** @type {any} */ (null)), null, '非字符串输入必须拒绝');
  ok('③ parseDebFeed：缺 sha512 / path / version、空文本、非字符串 → null');
}

// ---------- ④ feed 解析：脏行 ----------
{
  const dirty = [
    '# 这是注释，不能被当成键',
    '',
    '   ',
    '---',
    'version: "0.8.3"',
    'unexpected: 忽略我',
    'files:',
    '  - url: https://evil.example/x.deb',
    '    sha512: 攻击者想覆盖的嵌套值',
    'path: mingdao-0.8.3-amd64.deb',
    'sha512: goodb64==',
    'size: 12',
    'releaseDate: "2026-11-15T04:38:14.000Z"',
  ].join('\r\n');
  const feed = D.parseDebFeed(dirty);
  assert.ok(feed, '带注释/空行/CRLF/未知键/缩进块的清单仍应解析出顶层四键');
  assert.equal(feed.version, '0.8.3', '引号必须去掉');
  assert.equal(feed.sha512, 'goodb64==', '缩进块里的 sha512 绝不能覆盖顶层 sha512');
  assert.equal(feed.path, 'mingdao-0.8.3-amd64.deb');
  assert.equal(feed.size, 12);
  ok('④ parseDebFeed：脏行（注释/CRLF/未知键/嵌套块/引号）不污染顶层键');
}

// ---------- ⑤ feed 解析：非法版本 / 路径 ----------
{
  assert.equal(D.parseDebFeed('version: latest\npath: a.deb\nsha512: x=\n'), null, '版本非法必须整份拒绝');
  const slash = D.parseDebFeed('version: 0.8.3\npath: /mingdao-0.8.3-amd64.deb\nsha512: x=\n');
  assert.ok(slash, '起首斜杠的 path 应被规范化而不是拒绝');
  assert.equal(slash.path, 'mingdao-0.8.3-amd64.deb', 'path 起首斜杠必须去掉（否则 url 拼出双斜杠）');
  assert.equal(slash.url, 'https://harness.mingdao.ai/downloads/mingdao-0.8.3-amd64.deb');
  ok('⑤ parseDebFeed：非法版本 → null；path 起首斜杠被规范化');
}

// ---------- ⑥ isNewer：升级 / 相同 / 回退 ----------
{
  assert.equal(D.isNewer('0.8.3', '0.8.2'), true, '0.8.3 必须大于 0.8.2');
  assert.equal(D.isNewer('0.8.2', '0.8.2'), false, '同版本不是"有新版"');
  assert.equal(D.isNewer('0.8.1', '0.8.2'), false, '回退版本不是"有新版"');
  assert.equal(D.isNewer('0.9.0', '0.10.0'), false, '按数值比较而不是字符串比较（0.9.0 < 0.10.0）');
  ok('⑥ isNewer：升级 / 相同 / 回退 / 数值比较（0.9.0 < 0.10.0）');
}

// ---------- ⑦ isNewer：预发布 ----------
{
  assert.equal(D.isNewer('0.8.2-beta.1', '0.8.2'), false, '同号预发布必须小于正式版');
  assert.equal(D.isNewer('0.8.2', '0.8.2-beta.1'), true, '正式版必须大于同号预发布');
  assert.equal(D.isNewer('0.8.2-beta.2', '0.8.2-beta.1'), true, '预发布段按数值递增比较');
  assert.equal(D.isNewer('0.8.2-beta.1', '0.8.2-beta.2'), false, '预发布回退不是"有新版"');
  assert.equal(D.isNewer('0.8.3-beta.1', '0.8.2'), true, '核心版本更大时，预发布仍然是新版');
  ok('⑦ isNewer：-beta 小于同号正式版 / 预发布之间按段比较 / 大核版本仍升级');
}

// ---------- ⑧ isNewer：非法串 ----------
{
  for (const bad of ['', 'abc', '0.8', '0.8.2.1', 'v', '0.8.x', '01.8.2-beta_bad']) {
    assert.equal(D.isNewer(bad, '0.8.2'), false, `候选版本非法（${JSON.stringify(bad)}）必须返回 false，不能当成新版`);
    assert.equal(D.isNewer('0.8.2', bad), false, `当前版本非法（${JSON.stringify(bad)}）必须返回 false`);
  }
  ok('⑧ isNewer：非法版本串（空/少段/多段/字母）一律 false');
}

// ---------- ⑨ sha512 ----------
{
  const bytes = Buffer.from('mingdao-deb-fixture-bytes');
  const good = crypto.createHash('sha512').update(bytes).digest('base64');
  assert.equal(D.verifySha512Base64(bytes, good), true, '正确的 sha512 必须通过');
  assert.equal(D.verifySha512Base64(bytes, '  ' + good + '\n'), true, '期望值两侧空白应被容忍');
  assert.equal(D.verifySha512Base64(Buffer.from('mingdao-deb-fixture-bytez'), good), false, '改一个字节必须失败');
  assert.equal(D.verifySha512Base64(bytes, ''), false, '空期望值必须失败（不能把"清单没写校验"当成通过）');
  assert.equal(D.verifySha512Base64(/** @type {any} */ (null), good), false, '没有字节必须失败');
  assert.equal(D.verifySha512Base64(bytes, crypto.createHash('sha256').update(bytes).digest('base64')), false, '算法用错（sha256）必须失败');
  ok('⑨ verifySha512Base64：正确 / 空白容忍 / 篡改 / 空期望 / 无字节 / 错算法');
}

// ---------- ⑩ .sig 文本解析 ----------
{
  const sig = crypto.sign(null, Buffer.from('deb-bytes'), crypto.generateKeyPairSync('ed25519').privateKey);
  const b64 = sig.toString('base64');
  assert.equal(D.parseSigFile('ed25519:' + b64), b64, '`ed25519:` 前缀必须剥掉');
  assert.equal(D.parseSigFile(b64), b64, '纯 base64 必须原样通过');
  assert.equal(D.parseSigFile('ed25519: ' + b64.toUpperCase()), D.parseSigFile(b64.toUpperCase()), '大写 base64 也必须能解析');
  assert.equal(D.parseSigFile(`# generated by publish-update-sigs.mjs\ned25519:${b64}\n`), b64, '注释行必须跳过，只取首个非注释行');
  assert.equal(D.parseSigFile(''), null, '空文本不可用');
  assert.equal(D.parseSigFile('not base64 !!'), null, '非 base64 不可用');
  assert.equal(D.parseSigFile('AAAA'), null, '解码后不是 64 字节（ed25519 恒 64）必须不可用');
  assert.equal(D.parseSigFile(/** @type {any} */ (null)), null, '非字符串输入不可用');
  ok('⑩ parseSigFile：ed25519 前缀 / 纯 base64 / 注释 / 坏输入 / 短签名');
}

// ---------- ⑪ 安装计划 ----------
{
  // v0.13.2（审计 M-05(b)）：pkexec 分支改为「root 侧按 feed 的 sha512 复验 root 专属副本，再 dpkg -i 该副本」。
  const shaB64 = crypto.createHash('sha512').update('deb-bytes').digest('base64');
  const shaHex = crypto.createHash('sha512').update('deb-bytes').digest('hex');
  const plan = D.installPlan({ filePath: '/tmp/mingdao-update-0.8.3.deb', expectedSha512: shaB64 });
  assert.equal(plan.cmd, 'pkexec', '必须走 pkexec（图形会话里弹系统密码框）');
  assert.equal(plan.args[0], '/bin/sh', 'pkexec 的 program 必须是 /bin/sh（绝对路径；pkexec 的 PATH 不参与）');
  assert.equal(plan.args[1], '-c', '必须用 sh -c 跑特权侧复验脚本');
  assert.equal(plan.args[2], D.PRIVILEGED_VERIFY_INSTALL_SCRIPT, '脚本正文必须是单源常量（测试与实现同一份）');
  assert.equal(plan.args[3], 'sh', 'sh -c 的第 0 个参数必须是 sh（这样 $1 才是 .deb 路径）');
  assert.equal(plan.args[4], '/tmp/mingdao-update-0.8.3.deb', '.deb 路径必须是 argv 的 $1（绝不拼进 shell 文本）');
  assert.equal(plan.args[5], shaHex, '期望 sha512 必须是 feed 值的 128 位 hex（$2）');
  assert.equal(plan.args[6], 'dpkg', 'dpkg 路径必须是 $3（未探测到时为 dpkg；此时 manual 分支不会 spawn）');
  assert.equal(plan.args.length, 7, 'pkexec args 恰 7 项：sh -c <script> sh <deb> <sha> <dpkg>');
  assert.equal(plan.fallbackHint, 'sudo dpkg -i /tmp/mingdao-update-0.8.3.deb', '回落提示必须带真实路径，用户可直接复制执行');
  assert.equal(plan.args.includes('apt'), false, '安装计划不得出现 apt');
  assert.equal(plan.manual, false, '默认（有 pkexec）必须是自动安装，不能误判成手动');
  assert.throws(() => D.installPlan({}), /filePath/, '缺路径必须抛错（不能生成一条装空路径的命令）');
  assert.throws(() => D.installPlan({ filePath: '   ' }), /filePath/, '空白路径必须抛错');
  // v0.13.2（M-05(b)）：没有 feed 的期望 sha512 就不给自动 pkexec 安装（fail-closed，绝不静默跳过复验）。
  assert.throws(() => D.installPlan({ filePath: '/tmp/x.deb' }), /expectedSha512/, '自动 pkexec 安装缺 expectedSha512 必须抛错');
  assert.throws(() => D.installPlan({ filePath: '/tmp/x.deb', expectedSha512: 'not-a-sha' }), /expectedSha512/, 'expectedSha512 非法必须抛错');
  ok('⑪ installPlan：pkexec→root 侧 sh 复验脚本 argv 形状（sh -c script sh <deb> <sha> <dpkg>）/ fallbackHint / 缺 expectedSha512 fail-closed');
}

// ---------- ⑪b 没有 pkexec 的精简发行版（v0.9.2） ----------
{
  const manual = D.installPlan({ filePath: '/tmp/mingdao-update-0.9.2.deb', pkexecAvailable: false });
  assert.equal(manual.manual, true, '探测不到 pkexec 时必须标记手动安装（main.js 据此弹"手动安装"对话框，不 spawn 必然 ENOENT 的命令）');
  assert.equal(manual.cmd, 'pkexec', '计划形状保持不变（诊断信息仍要能说明本该用什么命令）');
  assert.equal(manual.fallbackHint, 'sudo dpkg -i /tmp/mingdao-update-0.9.2.deb', '手动安装必须给出可直接复制的 sudo dpkg -i');
  assert.equal(
    D.installPlan({ filePath: '/tmp/x.deb', pkexecAvailable: true, expectedSha512: crypto.createHash('sha512').update('deb-bytes').digest('base64') }).manual,
    false,
    '探测到 pkexec → 自动安装'
  );
  // manual 分支不 spawn，所以不要求 expectedSha512（缺 pkexec 时仍要能弹手动安装指引）。
  assert.equal(manual.manual, true, 'manual 分支不要求 expectedSha512（不 spawn，只给指引）');
  ok('⑪b installPlan：pkexecAvailable=false → manual=true + 可复制的 sudo dpkg -i；true → 自动');
}

// ---------- ⑪c 真机事故（v0.12.2）：pkexec 退出码 127 = 找不到 dpkg ----------
{
  const shaB64 = crypto.createHash('sha512').update('deb-bytes').digest('base64');
  const shaHex = crypto.createHash('sha512').update('deb-bytes').digest('hex');
  // 有绝对路径就用绝对路径（绕开 pkexec 的 PATH 查找）
  const abs = D.installPlan({
    filePath: '/tmp/x.deb', pkexecPath: '/usr/bin/pkexec', dpkgPath: '/usr/bin/dpkg', expectedSha512: shaB64,
  });
  assert.equal(abs.cmd, '/usr/bin/pkexec', '探测到 pkexec 绝对路径时必须用绝对路径');
  // v0.13.2（M-05(b)）：dpkg 绝对路径现在作为 $3 传给 root 侧脚本（仍是绝对路径，127 的根因之一）。
  assert.equal(abs.args[4], '/tmp/x.deb', 'deb 路径作为 $1 传入');
  assert.equal(abs.args[5], shaHex, 'sha512 hex 作为 $2 传入');
  assert.equal(abs.args[6], '/usr/bin/dpkg', '探测到 dpkg 绝对路径时必须用绝对路径（$3）');
  assert.equal(abs.fallbackHint, 'sudo /usr/bin/dpkg -i /tmp/x.deb', '回落命令也要用绝对路径');
  assert.equal(abs.manual, false);

  // 探到 dpkg 不存在 → 直接 manual(no-dpkg)，不再 spawn 一个必然 127 的命令
  const noDpkg = D.installPlan({ filePath: '/tmp/x.deb', pkexecAvailable: true, pkexecPath: '/usr/bin/pkexec', dpkgAvailable: false });
  assert.equal(noDpkg.manual, true, '没有 dpkg 必须 manual');
  assert.equal(noDpkg.reason, 'no-dpkg', '原因要能区分（据此提示改用 AppImage）');
  assert.equal(noDpkg.fallbackHint, 'sudo dpkg -i /tmp/x.deb', '没有 dpkg 时仍给出通用命令供诊断');

  // 缺 pkexec 的原因优先（v0.9.2 语义不变）
  const noPk = D.installPlan({ filePath: '/tmp/x.deb', pkexecAvailable: false, dpkgAvailable: true });
  assert.equal(noPk.reason, 'no-pkexec');
  assert.equal(D.installPlan({ filePath: '/tmp/x.deb', expectedSha512: shaB64 }).reason, '', '两个都在时没有 reason');
  ok('⑪c installPlan：绝对路径优先 / no-dpkg 与 no-pkexec 原因可区分（真机 127 回归）');
}

// ---------- ⑪d 退出码解释（126 授权 vs 127 找不到 dpkg 必须分开说） ----------
{
  assert.equal(D.explainInstallExit(0).ok, true, '0 = 成功');
  const auth = D.explainInstallExit(126);
  assert.equal(auth.ok, false);
  assert.match(auth.message, /126/, '必须显示原始码便于对日志');
  assert.match(auth.hint, /授权|弹窗/, '126 要引导重新授权/polkit 代理');
  const missing = D.explainInstallExit(127);
  assert.match(missing.message, /127/);
  assert.match(missing.title + missing.message, /dpkg/, '127 必须直说 dpkg 找不到（真机事故原文）');
  assert.match(missing.hint, /AppImage/, '127 要给可行动建议（非 Debian 系改用 AppImage）');
  assert.equal(D.explainInstallExit(null).ok, false, 'null（未拿到退出码）按失败处理');
  assert.match(D.explainInstallExit(-1).title, /未能启动/, '未启动要区分');
  assert.match(D.explainInstallExit(2).message, /2/, '其它非零码要带出原始码');
  ok('⑪d explainInstallExit：0/126/127/-1/其它 五类语义与提示');
}

// ---------- ⑪e /etc/os-release 与发行版判定（诊断不再靠猜） ----------
{
  const ubuntu = D.parseOsRelease('PRETTY_NAME="Ubuntu 24.04.1 LTS"\nID=ubuntu\nID_LIKE=debian\nVERSION_ID="24.04"\n');
  assert.equal(ubuntu.id, 'ubuntu');
  assert.equal(ubuntu.idLike, 'debian');
  assert.equal(ubuntu.name, 'Ubuntu 24.04.1 LTS', '引号必须剥掉');
  assert.equal(D.isDebianFamily(ubuntu), true);
  const arch = D.parseOsRelease('NAME="Arch Linux"\nPRETTY_NAME="Arch Linux"\nID=arch\n');
  assert.equal(D.isDebianFamily(arch), false, 'Arch 不属于 Debian 系（127 的高发场景）');
  assert.equal(D.parseOsRelease('').id, undefined, '空文本不抛');
  assert.equal(D.parseOsRelease(null).name, undefined, 'null 不抛');
  assert.equal(D.isDebianFamily({ id: 'debian' }), true);
  assert.equal(D.isDebianFamily({ idLike: 'ubuntu' }), true);
  assert.equal(D.isDebianFamily({}), false);
  ok('⑪e parseOsRelease / isDebianFamily：诊断与"换 AppImage"建议的依据');
}

// ---------- ⑪f 系统安装器 / 不可变系统（v0.12.4 真机 + v0.13.1 UOS 20 真机修正） ----------
{
  // 真机原样：UOS 25 Professional
  const uosReal = '/usr/libexec/deepin-immutable-ctl/immutable-adapter.sh';
  assert.equal(D.isImmutableDpkg(uosReal), true, 'UOS/Deepin adapter 必须识别为不可变系统');
  assert.equal(D.isImmutableDpkg('/usr/bin/dpkg'), false, '普通 dpkg 不能被误判');
  assert.equal(D.isImmutableDpkg(''), false, '空值不抛且不误判');

  // v0.13.1（UOS Desktop 20 真机）：**只要探到系统安装器 → 就用它，且以当前用户直接运行、绝不套 pkexec**
  // ——无论是否 immutable。pkexec 会清 DISPLAY/XAUTHORITY/… 等 GUI 环境 → deepin-deb-installer 退出码 1；
  // 同一台机器上普通用户手动运行 `deepin-deb-installer <deb>` 是成功的。
  const uos20 = D.installPlan({
    filePath: '/tmp/x.deb', pkexecPath: '/usr/bin/pkexec', dpkgPath: '/usr/bin/dpkg',
    dpkgRealPath: '/usr/bin/dpkg', immutable: false, systemInstaller: '/usr/bin/deepin-deb-installer',
  });
  assert.equal(uos20.kind, 'system-installer', 'UOS 20（非不可变）探到系统安装器时必须走 system-installer');
  assert.equal(uos20.cmd, '/usr/bin/deepin-deb-installer', '系统安装器必须以当前用户直接运行（不套 pkexec）——pkexec 清 GUI 环境（UOS 20 退出码 1）');
  // v0.13.2（UOS 20 真机：v0.13.1 仍退出码 1，手动双击同一个 .deb 正常）：
  // Node `spawn(cmd, args)` 组成 argv = [cmd, ...args] → cmd 已是安装器时 args **只能是 [deb]**。
  // v0.13.1 留了 pkexec 时代的 `[installer, p]` → argv=[installer, installer, deb]（把安装器自己当待安装文件）→ 退出码 1。
  assert.deepEqual(uos20.args, ['/tmp/x.deb'], '安装器 as user：args 只能是 [deb]（Node spawn 的 argv=[cmd,...args]；再带 installer 自身 → UOS 20 退出码 1）');
  assert.ok(!uos20.args.includes(uos20.cmd), 'args 不得包含安装器自身（cmd 已占 argv[0]）');
  assert.equal(uos20.fallbackHint, '/usr/bin/deepin-deb-installer /tmp/x.deb', 'system-installer 的 fallbackHint 必须是 <installer> <deb>（不带 pkexec）');
  assert.equal(uos20.manual, false, '有安装器就不该让用户手动');

  // 不可变系统 + 安装器：同样 as user（不是 pkexec）。
  const ins = D.installPlan({
    filePath: '/tmp/x.deb', pkexecPath: '/usr/bin/pkexec', dpkgPath: '/usr/bin/dpkg',
    dpkgRealPath: uosReal, immutable: true, systemInstaller: '/usr/bin/deepin-deb-installer',
  });
  assert.equal(ins.kind, 'system-installer', '不可变系统有安装器时必须走 system-installer');
  assert.equal(ins.cmd, '/usr/bin/deepin-deb-installer', '系统安装器必须以当前用户直接运行（不套 pkexec）');
  assert.deepEqual(ins.args, ['/tmp/x.deb'], '安装器 as user：args 只能是 [deb]（同 UOS 20）');
  assert.ok(!ins.args.includes('/usr/bin/deepin-deb-installer'), 'args 不得包含安装器自身');
  assert.equal(ins.manual, false, '有安装器就不该让用户手动');
  assert.equal(ins.fallbackHint, '/usr/bin/deepin-deb-installer /tmp/x.deb', 'system-installer 的 fallbackHint 必须是 <installer> <deb>（不带 pkexec）');

  // v0.13.2：argv 形态断言 —— Node spawn(cmd, args) 组成 argv = [cmd, ...args]；
  // 安装器把 argv[1] 当待安装文件，所以 argv[1] 必须是 .deb（v0.13.1 的 argv[1] 是安装器自身 → 退出码 1）。
  for (const plan of [uos20, ins]) {
    const argv = [plan.cmd, ...plan.args];
    assert.equal(argv.length, 2, 'argv 必须恰好是 [installer, deb] 两项');
    assert.equal(argv[1], '/tmp/x.deb', 'argv[1] 必须是 .deb 路径（不是安装器自身）');
  }

  // 不可变且没有安装器 → manual(immutable)，绝不 spawn 一个必然失败的 adapter
  const im = D.installPlan({
    filePath: '/tmp/x.deb', pkexecPath: '/usr/bin/pkexec', dpkgPath: '/usr/bin/dpkg',
    dpkgRealPath: uosReal,
  });
  assert.equal(im.manual, true, '不可变且无安装器必须 manual');
  assert.equal(im.reason, 'immutable', '原因必须可区分（据此提示开发者模式）');
  assert.equal(im.kind, 'immutable');

  // 没有安装器 → 才回退 pkexec dpkg（普通 Debian 不受影响）
  const shaB64f = crypto.createHash('sha512').update('deb-bytes').digest('base64');
  const shaHexf = crypto.createHash('sha512').update('deb-bytes').digest('hex');
  const deb = D.installPlan({
    filePath: '/tmp/x.deb', pkexecPath: '/usr/bin/pkexec', dpkgPath: '/usr/bin/dpkg', dpkgRealPath: '/usr/bin/dpkg.real',
    expectedSha512: shaB64f,
  });
  assert.equal(deb.kind, 'pkexec', '没有系统安装器时才回退 pkexec dpkg');
  assert.equal(deb.cmd, '/usr/bin/pkexec');
  // v0.13.2（M-05(b)）：回退 pkexec 不再直接 dpkg -i，而是 root 侧按 feed sha512 复验副本后安装。
  assert.deepEqual(deb.args.slice(0, 4), ['/bin/sh', '-c', D.PRIVILEGED_VERIFY_INSTALL_SCRIPT, 'sh'], 'pkexec → /bin/sh -c <root 复验脚本> sh');
  assert.equal(deb.args[4], '/tmp/x.deb');
  assert.equal(deb.args[5], shaHexf);
  assert.equal(deb.args[6], '/usr/bin/dpkg');
  assert.equal(deb.args.length, 7);
  assert.equal(deb.manual, false);

  // 系统安装器退出 0 = 已交付（GUI 可能还没装完），不能当"安装完成"
  const handed = D.explainInstallExit(0, 'system-installer');
  assert.equal(handed.ok, true);
  assert.equal(handed.handedOff, true, '安装器退出 0 必须标记 handedOff（不能提示"安装完成，立即重启"）');
  assert.match(handed.message, /请在系统安装器里按提示完成安装/, 'handedOff 文案要引导用户在系统安装器里完成安装');
  assert.equal(D.explainInstallExit(0).handedOff, undefined, '普通 pkexec 成功才是真正安装完成');

  // 不可变的失败文案必须给"开发者模式"路径
  const exIm = D.explainInstallExit(127, 'immutable');
  assert.match(exIm.message, /不可变/, '必须说明是不可变系统');
  assert.match(exIm.hint, /开发者模式/, '必须给开发者模式路径（UOS 真机唯一解法之一）');
  const exIns = D.explainInstallExit(126, 'system-installer');
  assert.match(exIns.title + exIns.hint, /安装器/, '系统安装器失败要给"双击 deb 用安装器"的替代路径');
  assert.match(exIns.hint, /不套 pkexec/, '系统安装器失败文案要写明以当前用户直接运行（不套 pkexec）');
  ok('⑪f 安装器优先（as user，不套 pkexec）/ 不可变无安装器 manual(immutable) / 无安装器回退 pkexec dpkg / handedOff / 文案');
}

// ---------- ⑪g 特权侧复验（v0.13.2 / 审计 M-05(b)）：hash 表示 / 脚本安全不变量 / 失败文案 ----------
{
  const bytes = Buffer.from('mingdao-deb-bytes');
  const b64 = crypto.createHash('sha512').update(bytes).digest('base64');
  const hex = crypto.createHash('sha512').update(bytes).digest('hex');
  assert.equal(D.sha512Base64ToHex(b64), hex, 'feed 的 base64 sha512 必须转成 sha512sum 的 128 位 hex');
  assert.equal(D.sha512Base64ToHex('  ' + b64 + '\n'), hex, '两侧空白容忍（与 parseDebFeed 的 trim 同口径）');
  for (const bad of ['', 'not-base64', 'AAAA', Buffer.alloc(63).toString('base64'), Buffer.alloc(65).toString('base64'), null, undefined, 42]) {
    assert.equal(D.sha512Base64ToHex(/** @type {any} */ (bad)), '', `非法期望 sha512 必须返回空串（fail-closed）：${String(bad)}`);
  }
  for (const [code, name] of [[D.PRIVILEGED_VERIFY_EXIT.MISMATCH, '90'], [D.PRIVILEGED_VERIFY_EXIT.UNAVAILABLE, '91'], [D.PRIVILEGED_VERIFY_EXIT.BAD_EXPECTED, '92']]) {
    const ex = D.explainInstallExit(code, 'pkexec');
    assert.equal(ex.ok, false, `特权侧复验退出码 ${name} 必须失败`);
    assert.match(ex.message, /未执行 dpkg/, `退出码 ${name} 的文案必须点明 dpkg 未执行（复验失败不能和"安装失败"混淆）`);
    assert.ok(ex.title && ex.hint, `退出码 ${name} 必须有标题与下一步指引`);
    assert.equal(D.explainInstallExit(code, 'system-installer').title, '系统安装器未能完成安装', `退出码 ${name} 只属于 pkexec 分支（system-installer 保持自己的文案）`);
  }
  assert.match(D.explainInstallExit(90).message, /sha512/, '90 必须直说 sha512 不一致');
  assert.match(D.explainInstallExit(91).message, /sha512sum/, '91 必须直说缺 sha512sum / 复验无法完成');
  assert.match(D.explainInstallExit(92).message, /sha512/, '92 必须直说期望 sha512 不可用');
  ok('⑪g sha512Base64ToHex（base64→hex 与 crypto 同值 / 空白 / 坏输入空串）+ explainInstallExit 90/91/92（未执行 dpkg / 明确文案）');
}

// ---------- ⑪h 特权侧复验脚本的静态安全不变量（argv 传参 / root 副本 / fail-closed 顺序） ----------
{
  const S = D.PRIVILEGED_VERIFY_INSTALL_SCRIPT;
  assert.equal(typeof S, 'string');
  assert.ok(S.includes('deb=${1:-}') && S.includes('want=${2:-}') && S.includes('dpkgbin=${3:-}'), '脚本必须只从 $1/$2/$3 取 deb / sha512 / dpkg（argv 传参，不拼 shell 文本；缺参按空串 fail-closed）');
  assert.equal(S.includes('TMPDIR'), false, '临时目录不得用调用方可影响的 $TMPDIR（固定 /tmp 下由 root mktemp -d 0700）');
  assert.match(S, /mktemp -d \/tmp\/mingdao-deb-verify\.XXXXXX/, 'root 专属临时目录必须是 /tmp 下的 mktemp -d 0700（sticky 位防同用户替换）');
  assert.match(S, /cp -- "\$deb" "\$copy"/, '必须先把 .deb 复制到 root 专属目录（对副本算 hash / 装副本）');
  // v0.14.0（Windows 腿实测）：`copy` 必须指向 root 专属目录里的固定文件名 `$d/update.deb`。
  // ⑪i 的真实执行在 Windows 上跳过（无 /bin/sh）→ 没有这条静态断言时 batch125 ⑭
  // （copy 直接指向 /tmp 原文件）在 Windows 上 exit 0 逃逸。Linux/macOS 仍由 ⑪i-1 行为断言兜底。
  assert.match(S, /copy="\$d\/update\.deb"/, '副本路径必须是 root 专属目录里的固定名 $d/update.deb（不得直接指向 $deb 原路径）');
  assert.match(S, /got=\$\(sha512sum -- "\$copy"\)/, '必须对 **副本** 算 sha512sum（不是 /tmp 原文件）');
  assert.match(S, /if \[ "\$got" != "\$want" \]; then/, '副本 sha512 必须与 argv 里 feed 的期望值逐字比较');
  assert.match(S, /"\$dpkgbin" -i "\$copy"/, '通过后必须对 **同一份 root 副本** dpkg -i（不存在"校验 A、安装 B"）');
  assert.equal(/"\$dpkgbin" -i "\$deb"/.test(S), false, '绝不能 dpkg -i 用户可写的原路径 $deb');
  assert.ok(S.indexOf('exit 90') > S.indexOf('"$got" != "$want"') && S.indexOf('exit 90') < S.indexOf('"$dpkgbin" -i "$copy"'), 'sha512 不匹配 → exit 90 必须发生在 dpkg -i 之前');
  assert.match(S, /command -v sha512sum/, '必须探测 sha512sum 是否可用（否则明确报错 91，不静默跳过复验）');
  assert.match(S, /command -v sha512sum[\s\S]{0,400}exit 91/, '缺 sha512sum → exit 91（fail-closed）');
  assert.match(S, /case "\$dpkgbin" in[\s\S]{0,120}\/\*\)/, 'dpkg 路径必须是绝对路径（防止 root 侧 PATH 解析）');
  assert.match(S, /if \[ ! -x "\$dpkgbin" \]/, 'dpkg 必须可执行（否则 127）');
  assert.match(S, /trap 'rm -rf -- "\$d"' EXIT/, 'root 副本必须在退出时清理（EXIT trap）');
  assert.match(S, /set -eu/, '脚本必须 set -eu（任何一步失败都不继续安装）');
  // 引用安全：构造一条含空格 / $ / 单引号 / 反引号的路径 → 路径只能出现在 argv[4]，绝不进脚本正文。
  const weird = "/tmp/weird dir/$x 'q'/a `id` $HOME.deb";
  const plan = D.installPlan({ filePath: weird, expectedSha512: crypto.createHash('sha512').update('x').digest('base64') });
  assert.equal(plan.args[4], weird, '含 shell 元字符的路径必须原样作为单个 argv 参数（$1）');
  assert.equal(plan.args[2].includes('weird dir'), false, '路径绝不能拼进 sh -c 的脚本正文');
  assert.equal(plan.args[2].includes('$HOME'), false, '路径中的 $HOME 绝不能被脚本解释');
  assert.equal(plan.args[3], 'sh', '$0 必须是 sh（$1 才是路径）');
  assert.equal(plan.args.includes(weird), true, '路径只以 argv 数组元素形式出现（spawn 数组，不经过 shell 解析）');
  ok('⑪h 特权侧脚本静态不变量：$1/$2/$3 argv / 固定 /tmp root 副本 / 对副本 hash 再装副本 / 失败 90/91/127 先于 dpkg / 路径含元字符不拼进脚本');
}

// ---------- ⑪i 特权侧复验脚本真实执行（POSIX；假 dpkg 记录调用）：不匹配不装 / 匹配才装 / 引用安全 ----------
{
  const shUsable =
    process.platform !== 'win32' &&
    fs.existsSync('/bin/sh') &&
    spawnSync('/bin/sh', ['-c', 'command -v sha512sum'], { encoding: 'utf8' }).status === 0;
  if (!shUsable) {
    console.log('  ⚠ 跳过 ⑪i：本机没有 /bin/sh + sha512sum（Windows / 精简环境）；脚本真实执行只在 Linux/macOS 覆盖');
  } else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-priv-script-'));
    try {
      const marker = path.join(tmp, 'dpkg-args.txt');
      const capture = path.join(tmp, 'captured.deb');
      const fakeDpkg = path.join(tmp, 'fake-dpkg');
      // 假 dpkg：记录收到的 argv（$1=-i、$2=root 副本路径），并把"将要安装的文件"内容存下来。
      fs.writeFileSync(
        fakeDpkg,
        '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$FAKE_DPKG_MARKER"\ncp -- "$2" "$FAKE_DPKG_CAPTURE"\nexit 0\n',
        { mode: 0o755 }
      );
      const runScript = (args, extraEnv = {}) =>
        spawnSync('/bin/sh', ['-c', D.PRIVILEGED_VERIFY_INSTALL_SCRIPT, 'sh', ...args], {
          encoding: 'utf8',
          env: { ...process.env, FAKE_DPKG_MARKER: marker, FAKE_DPKG_CAPTURE: capture, ...extraEnv },
        });
      const sha256hex = (/** @type {string} */ s) => crypto.createHash('sha512').update(s).digest('hex');
      const reset = () => { fs.rmSync(marker, { force: true }); fs.rmSync(capture, { force: true }); };
      const good = path.join(tmp, 'good.deb');
      const goodBytes = 'GOOD-DEB-BYTES';
      fs.writeFileSync(good, goodBytes);
      const goodHex = sha256hex(goodBytes);

      // ① 匹配 → exit 0 → dpkg 收到 -i + root 副本（不是原路径），内容一致，临时目录退出后已清理。
      let r = runScript([good, goodHex, fakeDpkg]);
      assert.equal(r.status, 0, 'sha512 匹配 → 脚本 exit 0：' + r.stderr);
      const rec1 = fs.readFileSync(marker, 'utf8').trim().split('\n');
      assert.equal(rec1[0], '-i', '匹配时必须以 dpkg -i 安装');
      assert.notEqual(rec1[1], good, 'dpkg 装的必须是 root 副本，不是 /tmp 原文件');
      assert.ok(rec1[1].startsWith('/tmp/mingdao-deb-verify.') && rec1[1].endsWith('/update.deb'), '副本必须在 root 专属 /tmp/mingdao-deb-verify.* 目录');
      assert.equal(fs.readFileSync(capture, 'utf8'), goodBytes, 'dpkg 读到的副本内容必须与原始 .deb 一致');
      assert.equal(fs.existsSync(path.dirname(rec1[1])), false, '脚本退出后 root 临时副本必须被清理（EXIT trap）');
      assert.match(r.stderr, /特权侧复验通过/, '成功时 stderr 必须留一行可观测的"特权侧复验通过"');
      ok('⑪i-1 特权侧脚本真实执行：sha512 匹配 → exit 0 → dpkg -i root 专属副本（内容一致）→ 临时目录清理');

      // ② 同名文件被替换（模拟"授权等待期间被换包"）→ 旧 hash 不匹配 → exit 90 → 绝不调用 dpkg。
      reset();
      fs.writeFileSync(good, 'REPLACED-BY-ATTACKER');
      r = runScript([good, goodHex, fakeDpkg]);
      assert.equal(r.status, 90, '文件被替换后 sha512 不匹配必须 exit 90：' + r.stderr);
      assert.equal(fs.existsSync(marker), false, 'sha512 不匹配时绝不调用 dpkg（marker 不存在）');
      assert.match(r.stderr, /sha512 与更新清单不一致/, '不匹配必须 stderr 明确报错');
      assert.match(r.stderr, /可能已被替换/, 'stderr 要说明"授权等待期间可能已被替换"');
      fs.writeFileSync(good, goodBytes); // 还原
      ok('⑪i-2 特权侧脚本真实执行：授权期间被替换（sha 不匹配）→ exit 90 → 不调用 dpkg + 明确 stderr');

      // ③ 路径含空格 / $ / 单引号 / 反引号 → 作为单个 argv 原样传入，仍能复验并安装同一份内容。
      reset();
      const weirdDir = path.join(tmp, "weird $x 'q' dir");
      fs.mkdirSync(weirdDir);
      const weird = path.join(weirdDir, 'up date $HOME `id` \'x\'.deb');
      fs.writeFileSync(weird, 'WEIRD-BYTES');
      r = runScript([weird, sha256hex('WEIRD-BYTES'), fakeDpkg]);
      assert.equal(r.status, 0, '路径含空格/$/单引号/反引号也必须成功（argv 传参，不经 shell 解析）：' + r.stderr);
      const rec3 = fs.readFileSync(marker, 'utf8').trim().split('\n');
      assert.equal(rec3[0], '-i');
      assert.notEqual(rec3[1], weird);
      assert.equal(fs.readFileSync(capture, 'utf8'), 'WEIRD-BYTES', '含元字符路径也必须装的是同一份正确内容');
      ok('⑪i-3 特权侧脚本真实执行：路径含空格 / $ / 单引号 / 反引号 → 原样 argv 传参并装对内容');

      // ④ 失败面：dpkg 非绝对路径 → 127；dpkg 不存在 → 127；期望 hash 非法 → 92；缺 sha512sum → 91。均不调用 dpkg。
      reset();
      r = runScript([good, goodHex, 'dpkg']);
      assert.equal(r.status, 127, 'dpkg 非绝对路径必须 exit 127：' + r.stderr);
      assert.match(r.stderr, /不是绝对路径/, '127 的 stderr 必须说清 dpkg 路径不是绝对路径');
      assert.equal(fs.existsSync(marker), false, '127 时不得调用 dpkg');
      r = runScript([good, goodHex, path.join(tmp, 'no-such-dpkg')]);
      assert.equal(r.status, 127, 'dpkg 不可执行必须 exit 127：' + r.stderr);
      assert.match(r.stderr, /dpkg 不可执行/, '127 的 stderr 必须说清 dpkg 不可执行');
      r = runScript([good, 'abc', fakeDpkg]);
      assert.equal(r.status, 92, '期望 sha512 非 128 位 hex 必须 exit 92：' + r.stderr);
      assert.match(r.stderr, /期望的 sha512 缺失或格式不对/, '92 的 stderr 必须说清期望 sha512 不可用');
      r = runScript([good, goodHex, fakeDpkg], { PATH: path.join(tmp, 'empty-path') });
      assert.equal(r.status, 91, 'PATH 里没有 sha512sum 必须 exit 91：' + r.stderr);
      assert.match(r.stderr, /缺少 sha512sum/, '91 的 stderr 必须说清缺 sha512sum');
      assert.equal(fs.existsSync(marker), false, '所有失败面都不得调用 dpkg（marker 不存在）');
      ok('⑪i-4 特权侧脚本真实执行：dpkg 非绝对路径/不可执行 → 127；期望 hash 非法 → 92；缺 sha512sum → 91；全部 fail-closed 不调用 dpkg');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
}

// ---------- ⑪c `.sig` 候选 URL（v0.9.2：跟随选中线路） ----------
{
  const candidates = D.sigUrlCandidates({
    sigName: 'mingdao-0.9.2-amd64.deb',
    feedUrl: 'https://harness.southdns.com/downloads/mingdao-0.9.2-amd64.deb',
    updatesBase: 'https://harness.southdns.com/updates/',
  });
  assert.deepEqual(
    candidates,
    [
      'https://harness.southdns.com/updates/mingdao-0.9.2-amd64.deb.sig',
      'https://harness.southdns.com/downloads/mingdao-0.9.2-amd64.deb.sig',
    ],
    '签名候选必须是「feed 目录优先 + 安装包同目录兜底」，且都跟随选中线路'
  );
  assert.deepEqual(
    D.sigUrlCandidates({ sigName: 'a.deb', feedUrl: 'https://x/downloads/a.deb', updatesBase: 'https://x/updates' }),
    ['https://x/updates/a.deb.sig', 'https://x/downloads/a.deb.sig'],
    'updatesBase 缺尾斜杠必须补齐'
  );
  assert.deepEqual(
    D.sigUrlCandidates({ sigName: 'a.deb' }),
    ['https://harness.mingdao.ai/updates/a.deb.sig'],
    '不传 updatesBase 时回落默认官网 feed（历史行为）'
  );
  assert.deepEqual(
    D.sigUrlCandidates({ sigName: 'a.deb', feedUrl: 'https://x/downloads/a.deb', updatesBase: 'https://x/downloads/' }),
    ['https://x/downloads/a.deb.sig'],
    '同一 URL 的候选必须去重（不能重复请求同一个 404）'
  );
  assert.deepEqual(D.sigUrlCandidates({}), [], '空输入 → 无候选（调用方按"没有签名"处理）');
  ok('⑪c sigUrlCandidates：feed 目录优先 + 同目录兜底、补尾斜杠、空输入空数组');
}

// ---------- ⑫ 源码接线绊线：deb 分支必须真的接上（不是只有纯函数） ----------
{
  assert.match(mainSrc, /latest-linux-deb\.yml/, 'main.js 必须引用 deb 清单（否则 deb 通道永远不生效）');
  assert.match(mainSrc, /from '\.\/deb-update\.js'/, 'main.js 必须 import 本模块');
  assert.match(mainSrc, /verifyArtifactSignatureWithKeyring/, 'main.js 必须用密钥环验签（不只是 sha512）');
  assert.match(mainSrc, /UPDATE_PUBLIC_KEYS/, '验签必须用内置密钥环');
  assert.match(mainSrc, /verifySha512Base64/, 'main.js 必须做 sha512 完整性校验');
  assert.match(mainSrc, /parseSigFile/, 'main.js 必须解析 .sig 文本');
  assert.match(mainSrc, /pkexec/, 'main.js 必须用 pkexec 提权安装');
  assert.match(mainSrc, /spawn\(/, 'main.js 必须 spawn 安装进程并等待退出码');
  ok('⑫ 源码绊线：main.js 的 deb 通道引用清单 / 密钥环验签 / sha512 / pkexec / spawn');
}

// ---------- ⑬ 源码绊线：双校验失败必须删除文件、绝不安装 ----------
{
  assert.match(mainSrc, /const shaOk = verifySha512Base64\([\s\S]{0,2500}verifyArtifactSignatureWithKeyring/, 'sha512 与验签必须成对出现在同一段校验逻辑里');
  assert.match(mainSrc, /unlinkSync/, '校验失败必须删除下载文件');
  // 删除必须发生在"安装确认"之前：unlink 的源码位置要早于 pkexec 的 spawn 位置
  const unlinkAt = mainSrc.indexOf('unlinkSync');
  const installAt = mainSrc.indexOf("installPlan(");
  assert.ok(unlinkAt > 0 && installAt > 0 && unlinkAt < installAt, '删除坏文件必须发生在安装之前（先校验后安装）');
  assert.match(mainSrc, /400 \* 1024 \* 1024/, '下载必须有 400 MiB 上限');
  assert.match(mainSrc, /setProgressBar/, '下载必须有窗口进度（无窗口时忽略）');
  ok('⑬ 源码绊线：双校验 → 失败 unlink → 再谈安装；400 MiB 上限 + 进度条');
}

// ---------- ⑭ 源码绊线：deb 分支的用户可见流程与回落文案 ----------
{
  for (const text of ['下载并安装', '稍后', '已校验通过', '立即安装', '立即重启']) {
    assert.ok(mainSrc.includes(text), `deb 分支缺少用户可见文案「${text}」`);
  }
  // v0.9.2：官网/下载链接不再写死（线路选择后要跟着变）——单源是 endpoint.js 的 downloadPageUrl()，
  // 其默认值就是官方 http://harness.mingdao.ai/#downloads（套件 ②/③ 已钉住 URL 拼接）。
  assert.ok(mainSrc.includes('updateDownloadPage()'), 'deb 分支的「去官网下载」必须走 downloadPageUrl（跟随选中线路），不得再写死 URL');
  assert.ok(debSrc.includes('https://harness.mingdao.ai/updates/'), 'deb-update.js 必须保留官方 feed 默认值（回退香港与历史行为）');
  assert.ok(mainSrc.includes('plan.fallbackHint'), '安装失败弹窗必须展示可复制的回落命令（fallbackHint）');
  // v0.12.2：fallbackHint 用**探测到的 dpkg 路径**（绝对路径优先），所以不再是写死的 'sudo dpkg -i '。
  assert.ok(debSrc.includes("'sudo ' + dpkgArg + ' -i '"), 'fallbackHint 必须是可复制执行的 sudo <dpkg> -i 命令');
  assert.ok(mainSrc.includes("whichTool('dpkg')"), 'v0.12.2：必须探测 dpkg（真机 127 的根因是只探测了 pkexec）');
  assert.ok(mainSrc.includes("whichTool('pkexec')"), '必须继续探测 pkexec');
  assert.ok(mainSrc.includes('explainInstallExit('), 'v0.12.2：126/127 必须分别解释（不能再统一说"安装未完成"）');
  assert.ok(mainSrc.includes('readOsRelease()') && mainSrc.includes('isDebianFamily('), 'v0.12.2：失败对话框必须带 OS 与发行版判定');
  assert.ok(mainSrc.includes('dpkgAvailable: !!dpkgPath'), '探测到的 dpkg 结果必须传进 installPlan（否则等于没探）');
  // v0.12.4：UOS 不可变系统适配的源码绊线
  assert.ok(mainSrc.includes('isImmutableDpkg('), 'v0.12.4：必须识别不可变系统 adapter（UOS）');
  assert.ok(/for \(const name of \['deepin-deb-installer', 'uos-deb-installer', 'kylin-deb-installer'\]\)/.test(mainSrc), 'v0.12.4：必须真的**遍历探测**发行版 deb 安装器（不是只在注释里提到）');
  assert.ok(mainSrc.includes('handedOff'), 'v0.12.4：系统安装器退出 0 只能算“已交给安装器”，不得弹“安装完成”');
  // v0.13.1（UOS 20 真机）：系统安装器**一律以当前用户直接运行（不套 pkexec）**；没有安装器才回退 pkexec dpkg。
  assert.ok(/cmd:\s*installer/.test(debSrc), 'installPlan 必须以 installer 本身作为 cmd（as user，不套 pkexec）');
  assert.ok(!/cmd:\s*pk \|\| 'pkexec',\s*\n\s*args: \[installer, p\]/.test(debSrc), '不得再把系统安装器套在 pkexec 下（pkexec 清 GUI 环境 → UOS 20 退出码 1）');
  assert.ok(debSrc.indexOf('if (installer) {') > 0 && debSrc.indexOf('if (installer) {') < debSrc.indexOf('const reason = !hasPkexec'), '没有安装器时才回退 pkexec dpkg（installer 分支必须在 pkexec 回退之前）');
  assert.ok(mainSrc.includes('${systemInstaller} ${filePath}'), '失败对话框必须给出可复制的 <installer> <path> 命令（不套 pkexec）');
  assert.ok(mainSrc.includes('或双击 .deb 用软件包安装器'), '失败对话框必须提示可双击 .deb 用软件包安装器');
  assert.ok(mainSrc.includes('不套 pkexec'), 'main.js 文案/注释要写明系统安装器不套 pkexec（UOS 20 教训）');
  assert.doesNotMatch(mainSrc, /deb 安装不支持自动更新/, 'v0.8.3 起 main.js 不得再宣称"deb 安装不支持自动更新"');
  assert.ok(mainSrc.includes('app.relaunch()'), '安装成功后必须能立即重启（app.relaunch + app.exit）');
  assert.match(mainSrc, /退出码/, '安装退出码必须落日志（便于售后定位 126/127）');
  ok('⑭ 源码绊线：确认 → 校验通过 → 立即安装 → 立即重启；失败回落 sudo 命令 + 下载页（跟随线路）');
}

// ---------- ⑭b 源码绊线：deb 流程的可观测性与卡死修复（v0.9.2） ----------
{
  assert.match(mainSrc, /DEB_IDLE_TIMEOUT_MS/, 'deb 下载必须传空闲超时（跨海链路卡住不能干等 5 分钟）');
  assert.match(mainSrc, /idleTimeoutMs: DEB_IDLE_TIMEOUT_MS/, '空闲超时参数必须真的接到下载调用上');
  assert.match(mainSrc, /getUpdateResource\('\/updates\/' \+ DEB_FEED_FILE/, 'deb 清单必须走带镜像回退的取资源函数');
  assert.match(mainSrc, /showUpdateFailure\(/, '失败必须走统一失败弹窗（带「打开日志」）');
  assert.match(mainSrc, /打开日志/, 'deb 失败弹窗必须有「打开日志」按钮');
  for (const st of ['stage=feed', 'stage=confirm', 'stage=download', 'stage=save', 'stage=verify', 'stage=sig', 'stage=install']) {
    assert.ok(mainSrc.includes(st), `deb 流程缺少可定位日志 ${st}`);
  }
  assert.match(mainSrc, /which pkexec/, '安装前必须探测 which pkexec（精简发行版没有 polkit）');
  ok('⑭b 源码绊线：空闲超时 / 镜像回退取资源 / 统一失败弹窗+打开日志 / 七段 stage 日志 / pkexec 探测');
}

// ---------- ⑮ 源码绊线：AppImage 路径一行未动 ----------
{
  assert.match(mainSrc, /import\('electron-updater'\)/, 'AppImage 路径必须仍走 electron-updater');
  assert.match(mainSrc, /process\.env\.APPIMAGE/, 'AppImage 路径的环境判定必须仍在');
  assert.match(mainSrc, /quitAndInstall\(\)/, 'AppImage 路径的安装动作必须仍在');
  assert.match(mainSrc, /autoUpdater\.on\('update-downloaded'/, 'AppImage 的下载完成事件必须仍在');
  ok('⑮ 源码绊线：AppImage 的 electron-updater 分支原样保留（只新增 deb 通道）');
}

// ---------- ⑯ 纯函数层不碰 electron / 不联网 ----------
{
  assert.doesNotMatch(debSrc, /from\s+['"]electron['"]/, 'deb-update.js 不得 import electron（否则单测需要图形环境）');
  assert.doesNotMatch(debSrc, /from\s+['"]node:https?['"]/, 'deb-update.js 不得直接联网（feed 拉取在 main.js）');
  assert.doesNotMatch(debSrc, /from\s+['"]node:child_process['"]/, 'deb-update.js 不得自己 spawn（安装动作在 main.js）');
  assert.match(debSrc, /from ['"]node:crypto['"]/, '只允许 node:crypto');
  ok('⑯ 纯函数层：零 electron / 零网络 / 零子进程，只有 node:crypto');
}

// ---------- ⑰ 源码绊线（v0.13.2 / M-05(b)）：main.js 把 feed sha512 交给特权侧复验 + 捕获 stderr ----------
{
  assert.match(mainSrc, /expectedSha512: feed\.sha512/, 'main.js 必须把 **feed** 的 sha512 交给 installPlan（期望哈希不能来自本地 .deb）');
  assert.match(mainSrc, /installPlan\(\{[\s\S]{0,400}expectedSha512: feed\.sha512/, 'expectedSha512 必须传给 installPlan');
  assert.match(mainSrc, /spawn\(plan\.cmd, plan\.args, \{ stdio: \['ignore', 'ignore', 'pipe'\] \}\)/, 'spawn 必须用 argv 数组（不是 shell 字符串），并捕获 stderr');
  assert.match(mainSrc, /child\.stderr\?\.on\('data'/, '必须收集 root 侧复验脚本的 stderr（失败原因）');
  assert.match(mainSrc, /特权侧输出/, '失败弹窗/日志必须展示 root 侧输出（明确报错）');
  assert.match(mainSrc, /installStderr/, 'stderr 必须落日志（installStderr）');
  assert.match(debSrc, /args: \['\/bin\/sh', '-c', PRIVILEGED_VERIFY_INSTALL_SCRIPT, 'sh', p, shaHex \|\| '', dpkgArg\]/, 'installPlan 必须用 argv 数组：sh -c <脚本> sh <路径> <hex> <dpkg>（不得把路径拼进脚本）');
  // 系统安装器 as user 路径保持原样（v0.13.1/0.13.2 真机唯一可行路径）——TOCTOU 边界由系统安装器负责。
  assert.match(debSrc, /kind: 'system-installer'/, '系统安装器 as user 分支不得被这次改动拿掉');
  ok('⑰ 源码绊线（M-05(b)）：feed 的 sha512 → installPlan → root 复验脚本；argv 数组 spawn + stderr 捕获/落日志/进失败弹窗；系统安装器分支原样');
}

console.log(`\ndeb 安装形态自动更新：${passed} 项通过`);
