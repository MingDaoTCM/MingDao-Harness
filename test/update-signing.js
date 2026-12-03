// 更新来源签名：密钥环 / 签名脚本 / 弹窗文案分层的独立回归套件（v0.6.36）。
//
// 背景：用户把"更新未验证来源签名"读成"没签名/没公证"。实际是两层：
//   ① Apple 公证（Developer ID + notarize + staple）——管 .app 能不能运行；
//   ② 更新来源签名（ed25519）——管"更新包是不是我们私钥签的"，防 feed 投毒换源。
// 本套件钉住：密钥环能验多把钥、坏签名必拒、签名脚本产物可被环验、文案必须把两层说清。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const U = await import(pathToFileURL(path.join(root, 'desktop', 'update-verify.js')).href);
const S = await import(pathToFileURL(path.join(root, 'scripts', 'sign-release-assets.mjs')).href);

let passed = 0;
const ok = (name) => { passed += 1; console.log(`  ✓ ${name}`); };

// ---------- ① 密钥环：多把钥都能验、坏签名必拒 ----------
{
  const mk = () => crypto.generateKeyPairSync('ed25519');
  const a = mk();
  const b = mk();
  const data = Buffer.from('update-artifact-bytes');
  const keys = [
    { id: 'old', pem: a.publicKey.export({ type: 'spki', format: 'pem' }) },
    { id: 'new', pem: b.publicKey.export({ type: 'spki', format: 'pem' }) },
  ];
  const sigA = crypto.sign(null, data, a.privateKey).toString('base64');
  const sigB = crypto.sign(null, data, b.privateKey).toString('base64');

  const ra = U.verifyArtifactSignatureWithKeyring({ bytes: data, signatureB64: sigA, keys });
  assert.equal(ra.ok, true, '旧钥签的包必须仍能验过（向后兼容）');
  assert.equal(ra.keyId, U.keyIdOf(a.publicKey.export({ type: 'spki', format: 'pem' })), 'keyId 必须是命中那把钥的指纹');
  ok('① 密钥环：旧钥签名可验（keyId = 命中钥指纹）');

  const rb = U.verifyArtifactSignatureWithKeyring({ bytes: data, signatureB64: sigB, keys });
  assert.equal(rb.ok, true, '新钥签名也必须验过');
  ok('② 密钥环：新钥签名可验（两把并存）');

  const tampered = Buffer.from('update-artifact-bytez');
  assert.equal(U.verifyArtifactSignatureWithKeyring({ bytes: tampered, signatureB64: sigB, keys }).ok, false, '改一个字节必须失败');
  assert.equal(U.verifyArtifactSignatureWithKeyring({ bytes: data, signatureB64: 'AAAA', keys }).ok, false, '非 64 字节签名必须失败');
  const wrong = crypto.sign(null, data, mk().privateKey).toString('base64');
  assert.equal(U.verifyArtifactSignatureWithKeyring({ bytes: data, signatureB64: wrong, keys }).ok, false, '环外密钥签名必须失败');
  ok('③ 密钥环：篡改 / 坏签名 / 环外密钥 全部拒绝');

  // 内置密钥环：至少两把（旧 legacy + 新 current），且都必须是 ed25519 公钥
  assert.ok(Array.isArray(U.UPDATE_PUBLIC_KEYS) && U.UPDATE_PUBLIC_KEYS.length >= 2, '内置密钥环必须≥2 把（旧+新，否则升级会断）');
  for (const k of U.UPDATE_PUBLIC_KEYS) {
    const key = crypto.createPublicKey(k.pem);
    assert.equal(key.asymmetricKeyType, 'ed25519', `内置公钥 ${k.id} 必须是 ed25519`);
  }
  ok('④ 内置密钥环：≥2 把且都是 ed25519');
}

// ---------- ② 签名脚本：产物可被密钥环验证 ----------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sign-assets-'));
  try {
    const pair = crypto.generateKeyPairSync('ed25519');
    const artifact = path.join(dir, 'mingdao-test-1.2.3-x64.exe');
    fs.writeFileSync(artifact, 'fake-installer-bytes');
    fs.writeFileSync(path.join(dir, 'latest.yml'), 'version: 1.2.3\n');
    fs.writeFileSync(path.join(dir, 'README.txt'), 'should be ignored\n');

    const res = S.signReleaseAssets({ dir, privateKey: pair.privateKey });
    // v0.6.39 教训：默认**只签安装包**。两个 mac 构建各产一份 `latest-mac.yml`，
    // 都签会得到两个同名 `.sig` → `gh release upload` 422（附件名必须唯一），整个 publish job 红。
    assert.deepEqual(res.signed.sort(), ['mingdao-test-1.2.3-x64.exe'], '默认只签安装包（清单不签）');
    const withManifests = S.signReleaseAssets({ dir, outDir: path.join(dir, 'with-m'), privateKey: pair.privateKey, includeManifests: true });
    assert.deepEqual(withManifests.signed.sort(), ['latest.yml', 'mingdao-test-1.2.3-x64.exe'], '显式 includeManifests 时才签清单（调用方自负唯一性）');
    assert.equal(res.skipped.length, 0, `不应有失败：${JSON.stringify(res.skipped)}`);
    assert.equal(fs.existsSync(path.join(dir, 'README.txt.sig')), false, '非产物文件不得产出 .sig');

    const sig = fs.readFileSync(artifact + '.sig', 'utf8');
    assert.ok(sig.startsWith('ed25519:'), '.sig 必须以 ed25519: 前缀（与服务端解析对齐）');
    const keys = [{ id: 'test', pem: pair.publicKey.export({ type: 'spki', format: 'pem' }) }];
    const v = U.verifyArtifactSignatureWithKeyring({ filePath: artifact, signatureB64: sig, keys });
    assert.equal(v.ok, true, '签名脚本的产物必须能被密钥环验证（同一套字节约定）');
    ok('⑤ 签名脚本：只签产物、.sig 前缀正确、可被密钥环验证');

    fs.writeFileSync(artifact, 'fake-installer-bytez');
    const bad = U.verifyArtifactSignatureWithKeyring({ filePath: artifact, signatureB64: sig, keys });
    assert.equal(bad.ok, false, '签名后改动安装包必须验签失败');
    ok('⑥ 签名脚本：安装包被改后签名失效（不是"签了就一直算数"）');

    // CLI 形态也要失败（`process.exit(0)` 的静默跳过是真实风险：CI 会以为"签过了"）
    const { spawnSync } = await import('node:child_process');
    const cli = spawnSync(process.execPath, [path.join(root, 'scripts', 'sign-release-assets.mjs'), dir], {
      env: { ...process.env, UPDATE_SIGNING_KEY: '', UPDATE_SIGNING_KEY_FILE: '' },
      encoding: 'utf8',
    });
    assert.notEqual(cli.status, 0, `CLI 无密钥必须非零退出（实际 ${cli.status}）；stdout=${cli.stdout}`);
    assert.match(String(cli.stderr), /签名私钥/, 'CLI 必须说明缺私钥');
    ok('⑦b 签名 CLI：无密钥时非零退出且说明原因（不静默）');

    // ⑩ 递归：download-artifact 把每个 artifact 解到 `artifacts/<name>/` 子目录，
    //    首版脚本只扫单层 →「签名完成：0 个」却 exit 0（看起来成功、其实什么都没签）。
    {
      const nested = path.join(dir, 'nested');
      const win = path.join(nested, 'win-x64');
      const linux = path.join(nested, 'linux-x64');
      fs.mkdirSync(win, { recursive: true });
      fs.mkdirSync(linux, { recursive: true });
      fs.writeFileSync(path.join(win, 'a.exe'), 'a');
      fs.writeFileSync(path.join(win, 'latest.yml'), 'win');
      fs.writeFileSync(path.join(linux, 'b.deb'), 'b');
      fs.writeFileSync(path.join(linux, 'latest.yml'), 'linux');
      const r = S.signReleaseAssets({ dir: nested, privateKey: pair.privateKey });
      assert.equal(r.signed.length, 2, `子目录里的**安装包**必须全部签到（清单默认不签，实际 ${JSON.stringify(r.signed)}）`);
      assert.ok(fs.existsSync(path.join(win, 'a.exe.sig')), '签名必须写回**原相对目录**');
      assert.ok(fs.existsSync(path.join(linux, 'b.deb.sig')), '第二个子目录也要签');
      assert.equal(fs.existsSync(path.join(win, 'latest.yml.sig')), false, '清单默认不签（否则同名 .sig 会让上传 422）');
      // 扁平化重名：用 includeManifests 让两个同名 latest.yml 都参与（默认只签安装包时它们不签）
      const flat = S.signReleaseAssets({ dir: nested, outDir: path.join(dir, 'flat'), privateKey: pair.privateKey, flat: true, includeManifests: true });
      assert.ok(flat.skipped.some((x) => x.includes('重名')), '扁平化遇到重名必须报 skipped，不许静默覆盖');
      ok('⑩b 签名递归：子目录全签、保留相对路径、扁平化重名告警');
    }

    // 私钥缺省时必须**显式失败**（不能静默产出无签名发布）
    const r = S.loadSigningKey({ keyPem: '' });
    assert.equal(r.ok, false, '没有私钥时必须 ok:false');
    assert.match(String(r.error), /私钥/, '错误必须说明缺私钥');
    ok('⑦ 无签名私钥：显式失败（不静默）');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- ③ 弹窗文案：必须把"公证"与"来源签名"分开 ----------
{
  const warn = U.buildUpdateNotice({ decision: 'warn-and-install', version: '9.9.9' });
  assert.ok(warn.title.includes('未验证来源签名'), '标题仍须如实写明"未验证来源签名"');
  assert.ok(warn.detail.split('\n').length <= 2, '弹窗正文最多两行（v0.6.21 的约定）');
  assert.match(warn.detail, /公证|系统级代码签名/, '必须提到系统级签名/公证，避免被读成"没公证"');
  assert.match(warn.detail, /不受影响/, '必须明确"系统级签名不受影响"');
  assert.match(warn.detail, /MINGDAO_REQUIRE_UPDATE_SIGNATURE=1/, '必须给出收紧开关');
  ok('⑧ 文案：两行内说清「公证不受影响 / 来源签名未接入」并给出开关');

  // v0.7.0：发布链路自 0.6.45 起已接入签名，日志里不能再写「发布链路尚未接入签名」。
  // 完整解释与 buildUpdateNotice 必须用同一句事实（"没能取得本版更新的发布签名"）。
  const warnLog = U.evaluateUpdate({ signatureB64: '', requireSignature: false, version: '9.9.9' });
  assert.equal(warnLog.decision, 'warn-and-install', '无签名 + 默认档 → warn-and-install');
  assert.match(warnLog.logLine, /没能取得本版更新的发布签名/, 'logLine 必须与 buildUpdateNotice 一致：没能取得本版更新的发布签名');
  assert.doesNotMatch(warnLog.logLine, /发布链路尚未接入签名/, '发布链路已接入签名（0.6.45），logLine 不得再写"尚未接入签名"');
  ok('⑧b 文案：warn 日志不再写「发布链路尚未接入签名」（与弹窗同源）');

  const good = U.buildUpdateNotice({ decision: 'install', version: '9.9.9', keyId: 'abc123' });
  assert.ok(good.detail.includes('校验通过') && good.detail.includes('abc123'), '验签通过时必须写明 keyId');
  const rejected = U.buildUpdateNotice({ decision: 'reject', version: '9.9.9', reason: '签名与更新包字节不匹配' });
  assert.equal(rejected.allowInstall, false, '拒绝档不得允许安装');
  assert.ok(rejected.detail.includes('签名与更新包字节不匹配'), '拒绝必须给出原因');
  ok('⑨ 文案：install 写明 keyId / reject 写明原因且不允许安装');
}

// ---------- ⑩ 主路径回归：evaluateUpdate 必须走密钥环，而不是 legacy 单钥（审计报告2 H-02） ----------
{
  // 用一把临时 current 等价钥签测试字节，放进密钥环；模拟"发布侧用 current 私钥签、客户端用环验"。
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const bytes = Buffer.from('mdh-update-fixture-' + Date.now());
  const sig = crypto.sign(null, bytes, privateKey).toString('base64');
  const ring = [{ id: 'test-current', pem, role: 'current' }];

  const viaRing = U.evaluateUpdate({ bytes, signatureB64: sig, keys: ring, requireSignature: false });
  assert.equal(viaRing.decision, 'install', `密钥环命中必须 install：${viaRing.reason}`);
  assert.ok(viaRing.keyId && viaRing.keyId !== '?', '必须报告命中的 keyId 指纹');
  ok('⑩ 主路径：evaluateUpdate 走密钥环（keys）→ current 签发的更新验签通过 install');

  // 旧 main.js 的 bug：只用 legacy 单钥。这里用另一把无关钥模拟 legacy，签名的 current 钥不在其中 → 必 reject。
  const otherKey = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  const legacyOnly = U.evaluateUpdate({ bytes, signatureB64: sig, publicKeyPem: otherKey, requireSignature: false });
  assert.equal(legacyOnly.decision, 'reject', '单钥路径（旧 main.js 接线）对不在该钥的签名必须 reject');
  ok('⑩b 主路径：不再走单钥（否则 current 更新会被误拒）——单钥路径仍按既定策略 reject');
}

// ---------- ⑪ v0.11.0（审计 P1）：打包版默认 fail-closed（无签名=拒绝）；显式开关放行且告警 ----------
{
  // ① 打包版默认 → 必须验签
  const packed = U.resolveUpdateSignaturePolicy({ env: {}, packaged: true });
  assert.equal(packed.requireSignature, true, '打包版默认必须要求来源签名（旧默认 fail-open 已修）');
  assert.equal(packed.allowUnsigned, false, '打包版默认不得放行无签名');
  assert.equal(packed.source, 'packaged-default');
  // ② 开发/本地默认 → 不强制（否则本地调试必须伪造签名）
  const dev = U.resolveUpdateSignaturePolicy({ env: {}, packaged: false });
  assert.equal(dev.requireSignature, false, '开发/本地构建默认不强制（打包版才强制）');
  assert.equal(dev.source, 'dev-default');
  ok('⑪ 签名策略：打包版默认 require / 开发版默认不 require');

  // ③ 无签名 + 打包版默认 → reject（不是"警告后照装"）
  const noSigPacked = U.evaluateUpdate({ signatureB64: '', requireSignature: packed.requireSignature, version: '0.11.0' });
  assert.equal(noSigPacked.decision, 'reject', `无签名 + 打包版默认必须 reject（实际 ${noSigPacked.decision}）`);
  assert.equal(noSigPacked.allowInstall, false, 'reject 必须 allowInstall=false');
  assert.match(String(noSigPacked.reason), /MINGDAO_ALLOW_UNSIGNED_UPDATE=1/, '拒绝原因必须给出唯一的显式放行开关');
  ok('⑪b 无签名 + 打包版默认 → reject（不放行、给出显式开关说明）');

  // ④ 显式开关 → 放行（warn-and-install），且日志/文案显著告警
  const relaxed = U.resolveUpdateSignaturePolicy({ env: { MINGDAO_ALLOW_UNSIGNED_UPDATE: '1' }, packaged: true });
  assert.equal(relaxed.requireSignature, false, 'MINGDAO_ALLOW_UNSIGNED_UPDATE=1 必须覆盖打包版默认');
  assert.equal(relaxed.allowUnsigned, true);
  assert.equal(relaxed.source, 'allow-unsigned');
  assert.match(relaxed.warning, /安全告警/, '策略对象必须带显著告警文案');
  const allowed = U.evaluateUpdate({
    signatureB64: '',
    requireSignature: relaxed.requireSignature,
    allowUnsigned: relaxed.allowUnsigned,
    version: '0.11.0',
  });
  assert.equal(allowed.decision, 'warn-and-install', '显式开关下无签名 → 放行但如实告警');
  assert.equal(allowed.allowInstall, true);
  assert.match(allowed.logLine, /安全告警/, '日志必须显著告警（不能静默放行）');
  assert.match(allowed.logLine, /MINGDAO_ALLOW_UNSIGNED_UPDATE=1/, '日志必须写明是哪个开关放行的');
  assert.match(allowed.notice.detail, /显式放行/, '弹窗也必须说明这是显式放行，而不是"默认策略"');
  ok('⑪c 显式放行开关 → warn-and-install，且日志/弹窗显著告警');

  // ⑤ 显式 REQUIRE=1 在任何构建形态都收紧（含开发版）
  const forced = U.resolveUpdateSignaturePolicy({ env: { MINGDAO_REQUIRE_UPDATE_SIGNATURE: '1' }, packaged: false });
  assert.equal(forced.requireSignature, true, 'MINGDAO_REQUIRE_UPDATE_SIGNATURE=1 必须在开发版也生效');
  assert.equal(forced.source, 'require-env');
  // ⑥ 放行开关优先于 REQUIRE（break-glass 的确定性：两个都设时以放行为准，且必须告警）
  const both = U.resolveUpdateSignaturePolicy({ env: { MINGDAO_ALLOW_UNSIGNED_UPDATE: '1', MINGDAO_REQUIRE_UPDATE_SIGNATURE: '1' }, packaged: true });
  assert.equal(both.requireSignature, false, '两个开关都设时以显式放行为准（且日志告警）');
  assert.equal(both.allowUnsigned, true);
  ok('⑪d REQUIRE=1 对开发版也生效；放行开关优先于 REQUIRE 且必带告警');
}

console.log(`\n更新来源签名：${passed} 项通过`);

console.log(`\n更新来源签名：${passed} 项通过`);
