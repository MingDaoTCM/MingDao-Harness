// 桌面依赖审计门禁的自测（v0.13.0，审计 H-01 / MDH-H-002-B）。
//
// 纯函数测试（不联网）：用合成的 npm audit JSON 钉住 fail-closed 规则；
// 再用真实的 desktop/dependency-exceptions.json 校验登记完整性、到期日，以及
// 「v0.13.0 升级后 audit 0 条 → 例外清空、旧例外全删、空清单仍 fail-closed」。
// 真实 `npm audit` 由 CI 的 dependency-audit workflow 跑（node scripts/dependency-audit.mjs）。
//
// 用法：node test/dependency-audit.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  evaluateAudit,
  validateExceptions,
  collectFindings,
  countBySeverity,
  isExpired,
  advisoryId,
} from '../scripts/dependency-audit.mjs';
import { buildSbom, componentsFromLock, sha256 } from '../scripts/desktop-sbom.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
let passed = 0;
const ok = (name) => {
  passed++;
  console.log(`  ✓ ${name}`);
};

const GHSA_A = 'GHSA-aaaa-1111-bbbb';
const GHSA_B = 'GHSA-cccc-2222-dddd';
const GHSA_C = 'GHSA-eeee-3333-ffff';
const NOW = new Date('2026-12-20T12:00:00Z');

/** 合成 npm audit 输出：advisories 里是 [包, 公告id, 严重度, 是否直接] 的列表。 */
function makeAudit(advisories) {
  const vulnerabilities = {};
  for (const [pkg, id, severity = 'high', direct = false] of advisories) {
    const v = (vulnerabilities[pkg] ||= { severity, isDirect: direct, via: [] });
    v.via.push({
      source: 1,
      name: pkg,
      dependency: pkg,
      title: `advisory ${id}`,
      url: `https://github.com/advisories/${id}`,
      severity,
      range: '<99.0.0',
    });
  }
  return { vulnerabilities };
}

function makeExceptions(items) {
  return {
    exceptions: items.map((it, i) => ({
      id: `EXC-TEST-${i}`,
      package: it.pkg,
      scope: it.scope || 'dev',
      severity: it.severity || 'high',
      advisories: it.advisories || [it.advisory],
      urls: Object.fromEntries((it.advisories || [it.advisory]).map((a) => [a, `https://github.com/advisories/${a}`])),
      owner: it.owner === undefined ? 'test-owner' : it.owner,
      expires: it.expires === undefined ? '2027-04-30' : it.expires,
      reachability: it.reachability === undefined ? '仅构建期/测试夹具' : it.reachability,
    })),
  };
}

// ① collectFindings：只要 via 里带公告 URL 的对象；字符串 via 不是公告；按 包+公告 去重。
{
  const audit = {
    vulnerabilities: {
      tar: {
        severity: 'critical',
        isDirect: false,
        via: [
          'some-transitive-package',
          { url: `https://github.com/advisories/${GHSA_A}`, severity: 'high', title: 't', range: '<1' },
          { url: `https://github.com/advisories/${GHSA_A}`, severity: 'high', title: 't', range: '<1' },
        ],
      },
    },
  };
  const f = collectFindings(audit);
  assert.equal(f.length, 1, '同一 包+公告 只算一条；字符串 via 不是公告');
  assert.equal(f[0].package, 'tar');
  assert.equal(f[0].advisory, GHSA_A);
  assert.equal(advisoryId('https://github.com/advisories/GHSA-aaaa-1111-bbbb'), GHSA_A);
  assert.equal(advisoryId('not-a-url'), '');
  assert.deepEqual(countBySeverity(f), { critical: 0, high: 1, moderate: 0, low: 0, info: 0 });
  ok('collectFindings：公告粒度/去重/严重度分桶正确');
}

// ② production 未登记 → 门禁失败（fail-closed）。
{
  const productionAudit = makeAudit([['semver', GHSA_A, 'moderate', false]]);
  const r = evaluateAudit({ productionAudit, fullAudit: productionAudit, exceptionsDoc: { exceptions: [] }, now: NOW });
  assert.equal(r.ok, false, 'production 公告未登记必须让门禁失败（未登记不允许通过）');
  assert.equal(r.violations[0].kind, 'unlisted');
  assert.equal(r.violations[0].scope, 'production');
  assert.ok(r.violations[0].detail.includes('未登记'), '失败详情必须说明未登记');
  ok('production 未登记公告 → 失败（unlisted）');
}

// ③ dev/build 未登记 → 同样失败（不能一句"dev 依赖"带过）。
{
  const fullAudit = makeAudit([['electron', GHSA_B, 'high', true]]);
  const r = evaluateAudit({ productionAudit: { vulnerabilities: {} }, fullAudit, exceptionsDoc: { exceptions: [] }, now: NOW });
  assert.equal(r.ok, false, 'dev/build 公告未登记也必须失败');
  assert.equal(r.violations[0].scope, 'dev');
  assert.equal(r.violations[0].kind, 'unlisted');
  ok('dev/build 未登记公告 → 失败（不因是 dev 依赖而放行）');
}

// ④ 已登记且未到期 → 通过，且 production 与 dev 分栏。
{
  const productionAudit = makeAudit([['semver', GHSA_A, 'moderate']]);
  const fullAudit = makeAudit([['semver', GHSA_A, 'moderate'], ['electron', GHSA_B, 'high', true]]);
  const exceptionsDoc = makeExceptions([
    { pkg: 'semver', advisory: GHSA_A, scope: 'production', severity: 'moderate' },
    { pkg: 'electron', advisory: GHSA_B, scope: 'dev' },
  ]);
  const r = evaluateAudit({ productionAudit, fullAudit, exceptionsDoc, now: NOW });
  assert.equal(r.ok, true, '全部公告已在有效例外内时应通过');
  assert.equal(r.findings.production.length, 1);
  assert.equal(r.findings.dev.length, 1, '与 production 重叠的公告不得在 dev 重复计数');
  assert.equal(r.matched.length, 2);
  assert.equal(r.violations.length, 0);
  assert.deepEqual(r.counts.production, { critical: 0, high: 0, moderate: 1, low: 0, info: 0 });
  ok('有效例外覆盖 production + dev → 通过，且两栏不重复计数');
}

// ⑤ 例外到期 → 失败（到期不能当永久忽略）。
{
  const productionAudit = makeAudit([['semver', GHSA_A, 'moderate']]);
  const exceptionsDoc = makeExceptions([{ pkg: 'semver', advisory: GHSA_A, scope: 'production', expires: '2026-11-30' }]);
  const r = evaluateAudit({ productionAudit, fullAudit: productionAudit, exceptionsDoc, now: NOW });
  assert.equal(r.ok, false, '到期例外对应的公告仍在时必须失败（到期）');
  assert.equal(r.violations[0].kind, 'expired');
  assert.ok(r.violations[0].detail.includes('到期'), '失败详情必须说明到期');
  assert.equal(isExpired('2026-11-30', NOW), true);
  assert.equal(isExpired('2027-04-30', NOW), false);
  ok('例外已过期 → 失败（expired，到期必须复核）');
}

// ⑥ 例外记录不完整（owner / expires / reachability / 公告 URL）→ 失败。
{
  const bad = makeExceptions([{ pkg: 'electron', advisory: GHSA_B, owner: '', reachability: '' }]);
  bad.exceptions[0].urls = {};
  const problems = validateExceptions(bad);
  assert.ok(problems.some((p) => p.includes('owner')), '缺 owner 必须报错');
  assert.ok(problems.some((p) => p.includes('reachability')), '缺 reachability 必须报错');
  assert.ok(problems.some((p) => p.includes('公告 URL')), '缺公告 URL 必须报错');
  bad.exceptions[0].expires = '2027/04/30';
  assert.ok(validateExceptions(bad).some((p) => p.includes('expires')), '非法到期日必须报错');
  const r = evaluateAudit({ productionAudit: { vulnerabilities: {} }, fullAudit: { vulnerabilities: {} }, exceptionsDoc: bad, now: NOW });
  assert.equal(r.ok, false, '例外清单结构非法必须让门禁失败');
  ok('例外缺字段 / 非法到期日 / 缺公告 URL → 失败');
}

// ⑦ 真实例外清单（v0.13.0 / MDH-H-002-B）：升级后 audit 0 条 → 例外为空；空清单不得变成自动放行。
{
  const doc = readJson('desktop/dependency-exceptions.json');
  const problems = validateExceptions(doc);
  assert.deepEqual(problems, [], `真实例外清单必须合法：${problems.join('；')}`);
  assert.deepEqual(doc.exceptions, [], 'v0.13.0 升级后全量 audit 为 0：旧 6 条例外必须全部删除（不得留作历史）');
  const none = { vulnerabilities: {} };
  const pass = evaluateAudit({ productionAudit: none, fullAudit: none, exceptionsDoc: doc, now: NOW });
  assert.equal(pass.ok, true, '0 公告 + 空例外清单必须通过');
  // 空例外清单不是自动放行：旧 electron / tar 公告若回流，或任意新公告，必须 unlisted → 失败。
  for (const [pkg, advisory] of [['electron', GHSA_B], ['tar', GHSA_A], ['brand-new-pkg', GHSA_C]]) {
    const r = evaluateAudit({ productionAudit: none, fullAudit: makeAudit([[pkg, advisory, 'high']]), exceptionsDoc: doc, now: NOW });
    assert.equal(r.ok, false, `${pkg} 出现未登记公告（例外为空）时必须失败`);
    assert.equal(r.violations[0].kind, 'unlisted', '失败类型必须是 unlisted');
    assert.equal(r.violations[0].scope, 'dev');
  }
  ok('真实例外清单：v0.13.0 清空（0 条例外 / 0 公告）；空清单仍 fail-closed，新公告立即 unlisted');
}

// ⑧ MDH-H-002-B 升级边界：Electron 45 / electron-builder 26 / electron-updater 6.8.12 + 版本限定 overrides。
{
  const desktopPkg = readJson('desktop/package.json');
  const lock = readJson('desktop/package-lock.json');
  const locked = (name) => lock.packages?.[`node_modules/${name}`]?.version || '';
  // lockfile v3 的 packages 条目多数不带 name：从 key 的最后一个 node_modules/ 之后取包名。
  const nameOf = (key) => key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
  const all = Object.entries(lock.packages || {})
    .filter(([k, p]) => k && p && p.version)
    .map(([k, p]) => ({ name: nameOf(k), version: p.version }));
  const versionsOf = (name) => [...new Set(all.filter((p) => p.name === name).map((p) => p.version))].sort();

  assert.match(String(desktopPkg.devDependencies?.electron || ''), /^\^?45\./, 'Electron 应升到受支持的 45.x 主线');
  assert.equal(locked('electron'), '45.8.2', 'lock 里 Electron 应为 45.8.2（升级时 45.x 最新稳定版）');
  assert.match(String(desktopPkg.devDependencies?.['electron-builder'] || ''), /^\^?26\.18\./, 'electron-builder 应升到 26.18.x');
  assert.equal(locked('electron-builder'), '26.18.1', 'lock 里 electron-builder 应为 26.18.1（v26 dist-tag 最新 patch）');
  assert.ok(locked('electron-updater') >= '6.8.12', `electron-updater 应升级到 >=6.8.12（实际 ${locked('electron-updater')}）`);
  assert.ok(!desktopPkg.dependencies?.['electron-updater']?.includes('6.8.9'), 'electron-updater 的 range 不应再钉在 6.8.9');
  assert.equal(locked('builder-util-runtime'), '9.7.1', 'builder-util-runtime 应统一到 9.7.1（electron-builder 26 链内）');
  assert.equal(locked('electron-updater'), '6.8.12', 'electron-updater 保持当前修复版 6.8.12（v26 dist-tag）');

  // Electron 45 / tar 8 要求 Node >=22.12；desktop 包声明 engines，CI build job 用 Node 22。
  assert.match(String(desktopPkg.engines?.node || ''), />=22\.12\.0/, 'desktop engines.node 应声明 >=22.12.0（Electron 45 的要求）');

  // 受控 overrides：版本限定（只替换 vulnerable 的 9/10.x minimatch 与 7.x semver 与 tar 7.x / 8.2.0–8.2.1）。
  assert.equal(desktopPkg.overrides?.['minimatch@>=9.0.0 <11.0.1'], '11.0.27', 'minimatch 9/10 应被 override 到 11.0.27');
  assert.equal(desktopPkg.overrides?.['semver@>=7.0.0 <7.8.6'], '7.8.6', 'semver 7.x 应被 override 到 7.8.6（含 electron-updater 链）');
  assert.equal(desktopPkg.overrides?.['tar@>=7.5.7 <8.2.2'], '8.2.3', 'tar 7.x 与 8.2.0–8.2.1 应被 override 到 8.2.3（GHSA-h4px-73qx-fmc4）');
  assert.equal(desktopPkg.overrides?.['electron-updater']?.semver, undefined, '旧写法（仅 electron-updater 下嵌套 semver）应已被版本限定 override 取代');

  // 锁文件实际落到了修复版本；旧 vulnerable 副本（electron 31 / tar <8.2.2 / minimatch 9|10 / semver 7.7.x）不在树内。
  assert.deepEqual(versionsOf('tar'), ['8.2.3'], 'lock 里所有 tar 都应是 8.2.3（>=8.2.2，修 GHSA-h4px-73qx-fmc4）');
  assert.deepEqual(versionsOf('minimatch'), ['11.0.27', '3.1.5', '5.1.9'].sort(), '只替换 9/10.x；老调用方的 minimatch 3.1.5 / 5.1.9 应保留');
  assert.deepEqual(versionsOf('semver'), ['5.7.3', '6.3.2', '7.8.6'].sort(), '只替换 7.x；5.7.3 / 6.3.2 应保留');
  assert.deepEqual(versionsOf('electron'), ['45.8.2'], '旧 Electron 31 不应仍在 lock');
  assert.equal(lock.packages?.['node_modules/extract-zip'], undefined, '旧 extract-zip 应随 Electron 45 移除');
  for (const [name, version] of all.map((p) => [p.name, p.version])) {
    if (name === 'semver' && /^7\./.test(version)) assert.equal(version, '7.8.6', `semver 7.x 必须全部是 7.8.6（实际 ${version}）`);
    if (name === 'minimatch') assert.ok(!/^(9|10)\./.test(version), `minimatch 9/10 不应残留（实际 ${version}）`);
  }
  ok('MDH-H-002-B：electron 45.8.2 + builder 26.18.1 + updater 6.8.12；版本限定 override（tar 8.2.3 / minimatch 11.0.27 / semver 7.8.6）');
}

// ⑨ SBOM：从 lock 生成、绑定 commit 与 lockfile sha256、组件排序且不写入仓库。
{
  const lockRaw = fs.readFileSync(path.join(root, 'desktop', 'package-lock.json'));
  const lock = JSON.parse(lockRaw.toString('utf8'));
  const sbom = buildSbom({ lock, commit: 'abc1234def5678', lockSha256: sha256(lockRaw), generatedAt: '2026-12-20T00:00:00.000Z' });
  const components = componentsFromLock(lock);
  assert.ok(components.length > 100, `SBOM 组件应覆盖 lock 的全部依赖（实际 ${components.length}）`);
  assert.equal(sbom.metadata.properties.find((p) => p.name === 'mdh:git-commit').value, 'abc1234def5678', 'SBOM 必须绑定 commit');
  assert.equal(sbom.metadata.properties.find((p) => p.name === 'mdh:lockfile-sha256').value, crypto.createHash('sha256').update(lockRaw).digest('hex'), 'SBOM 必须绑定 lockfile sha256');
  assert.equal(sbom.bomFormat, 'CycloneDX');
  const names = components.map((c) => `${c.name}@${c.version}`);
  assert.deepEqual(names, [...names].sort(), 'SBOM 组件必须按 bom-ref 码点序稳定排序（diff 友好）');
  assert.ok(components.some((c) => c.name === 'electron-updater' && c.version === '6.8.12'), 'SBOM 必须包含 electron-updater 6.8.12');
  assert.ok(/desktop\/sbom\.json/.test(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')), 'desktop/sbom.json 必须被 .gitignore 忽略（不入库）');
  ok(`SBOM：${components.length} 个组件、绑定 commit/lock sha256、排序稳定、产物不入库`);
}

console.log(`\ndependency-audit：${passed} 组全部通过`);
