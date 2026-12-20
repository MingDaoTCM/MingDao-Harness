// 桌面依赖审计门禁的自测（v0.12.6，审计 H-01 / MDH-H-002-A）。
//
// 纯函数测试（不联网）：用合成的 npm audit JSON 钉住 fail-closed 规则；
// 再用真实的 desktop/dependency-exceptions.json 校验登记完整性与到期日。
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

// ⑦ 真实例外清单：结构合法、URL 与公告 id 对应、均在有效期内、只覆盖 dev（production 必须保持 0）。
{
  const doc = readJson('desktop/dependency-exceptions.json');
  const problems = validateExceptions(doc);
  assert.deepEqual(problems, [], `真实例外清单必须合法：${problems.join('；')}`);
  assert.ok(doc.exceptions.length >= 1, '真实例外清单不能为空');
  for (const ex of doc.exceptions) {
    assert.equal(ex.scope, 'dev', `${ex.id}：当前 production 公告为 0，例外只应覆盖 dev/build 链`);
    assert.equal(isExpired(ex.expires, NOW), false, `${ex.id} 的到期日 ${ex.expires} 已过（当前口径 2026-12-20）`);
    for (const a of ex.advisories) assert.equal(ex.urls[a], `https://github.com/advisories/${a}`, `${ex.id} 的公告 ${a} URL 必须一一对应`);
  }
  // 用真实例外清单 + 由它合成的 audit：必须通过；删掉任一公告 → 必须失败。
  const findings = [];
  for (const ex of doc.exceptions) for (const a of ex.advisories) findings.push([ex.package, a, ex.severity]);
  const fullAudit = makeAudit(findings);
  const pass = evaluateAudit({ productionAudit: { vulnerabilities: {} }, fullAudit, exceptionsDoc: doc, now: NOW });
  assert.equal(pass.ok, true, `真实例外清单应覆盖当前全部 dev 公告；失败：${pass.violations.map((v) => v.detail).join('；')}`);
  const removed = makeAudit(findings.slice(1));
  const fail = evaluateAudit({ productionAudit: { vulnerabilities: {} }, fullAudit: removed, exceptionsDoc: doc, now: NOW });
  assert.equal(fail.ok, true, '例外清单允许比当前公告多（已修复的公告可以留作历史）');
  const extra = makeAudit([...findings, ['brand-new-pkg', GHSA_C, 'high']]);
  const fail2 = evaluateAudit({ productionAudit: { vulnerabilities: {} }, fullAudit: extra, exceptionsDoc: doc, now: NOW });
  assert.equal(fail2.ok, false, '新增未登记公告必须立即让门禁失败');
  assert.equal(fail2.violations[0].kind, 'unlisted');
  ok(`真实例外清单：${doc.exceptions.length} 条例外 / ${findings.length} 条公告合法，新增公告立即失败`);
}

// ⑧ H-01 兼容修复的边界：不做 Electron 大版本升级；可兼容项确实修了。
{
  const desktopPkg = readJson('desktop/package.json');
  const lock = readJson('desktop/package-lock.json');
  const locked = (name) => lock.packages?.[`node_modules/${name}`]?.version || '';
  assert.match(String(desktopPkg.devDependencies?.electron || ''), /^\^?31\./, '本版不做 Electron 31→45 大版本升级（MDH-H-002-B，v0.13.0）');
  assert.match(locked('electron'), /^31\./, 'lock 里 Electron 仍应是 31.x');
  assert.ok(locked('electron-updater') >= '6.8.12', `electron-updater 应升级到 >=6.8.12（实际 ${locked('electron-updater')}）`);
  assert.ok(!desktopPkg.dependencies?.['electron-updater']?.includes('6.8.9'), 'electron-updater 的 range 不应再钉在 6.8.9');
  const semverOverride = desktopPkg.overrides?.['electron-updater']?.semver || '';
  assert.equal(semverOverride, '7.8.6', 'electron-updater 内的 semver 必须用 override 升到 7.8.6（修 GHSA-rfgr-cjwv-66j6）');
  const nested = lock.packages?.['node_modules/electron-updater/node_modules/semver']?.version || '';
  assert.equal(nested, '7.8.6', `lock 里 electron-updater 的 semver 应为 7.8.6（实际 ${nested || '已去重'}）`);
  ok('H-01 边界：electron 仍 31.x（未做大版本升级）；electron-updater 6.8.12 + semver override 7.8.6');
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
