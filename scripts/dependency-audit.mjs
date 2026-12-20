// 桌面依赖审计门禁（v0.12.6，审计 H-01 / MDH-H-002-A）。
//
// 两道口径，**都 fail-closed**：
//   ① production：`npm audit --omit=dev`（真正随安装包分发的运行时依赖：electron-updater 链）；
//   ② dev/build：全量 `npm audit` 里不属于 production 的部分（Electron 本体 + electron-builder
//      构建链）。它们不随 npm 运行时安装，但 Electron 会被打进安装包，构建链在 CI/发布机上执行——
//      所以不能一句"dev 依赖不算"带过：**每一条公告都必须在 `desktop/dependency-exceptions.json`
//      里有登记**（公告 URL / 可达性 / 负责人 / 到期日），否则门禁红。
//
// 规则：
//   · 任何 findings 没有对应例外 → 失败；
//   · 例外缺字段（owner/expires/reachability/advisories）或到期日格式非法 → 失败；
//   · 例外**过期**且对应公告仍存在 → 失败（到期必须复核：修掉、换版本、或由负责人重新评估续期）；
//   · npm audit 自身失败/输出不可解析 → 失败（绝不把"审计跑挂了"当通过）。
//
// 用法：
//   node scripts/dependency-audit.mjs             # 人读输出，0 = 全部已覆盖，1 = 门禁失败
//   node scripts/dependency-audit.mjs --json      # 机器可读
//   node scripts/dependency-audit.mjs --dir desktop
//   node scripts/dependency-audit.mjs --now 2027-01-01   # 测试/演练用（冻结时钟）
//
// 纯函数（`collectFindings` / `validateExceptions` / `evaluateAudit`）导出给 test/dependency-audit.js。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');

export const EXCEPTIONS_REL = 'desktop/dependency-exceptions.json';
export const REQUIRED_EXCEPTION_FIELDS = ['package', 'scope', 'advisories', 'owner', 'expires', 'reachability'];

/** 从公告 URL 取 GHSA id（`.../GHSA-xxxx` → `GHSA-xxxx`）。取不到返回 ''。 */
export function advisoryId(url) {
  const m = /GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}/i.exec(String(url || ''));
  return m ? m[0] : '';
}

/** 把 `npm audit --json` 的结果拆成「包 + 公告」粒度（via 里的字符串只是传递依赖名，不是公告）。 */
export function collectFindings(auditJson) {
  const out = [];
  const seen = new Set();
  for (const [pkg, v] of Object.entries(auditJson?.vulnerabilities || {})) {
    for (const via of v?.via || []) {
      if (!via || typeof via !== 'object') continue;
      const id = advisoryId(via.url);
      if (!id) continue;
      const key = `${pkg}|${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        package: pkg,
        advisory: id,
        url: via.url,
        severity: via.severity || v.severity || 'unknown',
        title: via.title || '',
        range: via.range || '',
        direct: v.isDirect === true,
      });
    }
  }
  out.sort((a, b) => a.package.localeCompare(b.package) || a.advisory.localeCompare(b.advisory));
  return out;
}

const SEVERITIES = ['critical', 'high', 'moderate', 'low', 'info'];
/** 严重度分桶（未知严重度归 info，仍会被门禁要求登记）。 */
export function countBySeverity(findings) {
  const out = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
  for (const f of findings) out[SEVERITIES.includes(f.severity) ? f.severity : 'info']++;
  return out;
}

/** 校验例外清单结构；返回问题数组（空 = 合法）。 */
export function validateExceptions(doc) {
  const problems = [];
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.exceptions)) {
    return ['desktop/dependency-exceptions.json 必须形如 { "exceptions": [...] }'];
  }
  const ids = new Set();
  for (const [i, ex] of doc.exceptions.entries()) {
    const at = `exceptions[${i}]${ex?.id ? `(${ex.id})` : ''}`;
    for (const k of REQUIRED_EXCEPTION_FIELDS) {
      const v = ex?.[k];
      const empty = v === undefined || v === null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && v.length === 0);
      if (empty) problems.push(`${at} 缺少必填字段 ${k}`);
    }
    if (ex?.scope !== 'production' && ex?.scope !== 'dev') problems.push(`${at} scope 只能是 production 或 dev`);
    if (ex && !/^\d{4}-\d{2}-\d{2}$/.test(String(ex.expires || ''))) problems.push(`${at} expires 必须是 YYYY-MM-DD`);
    else if (ex && Number.isNaN(Date.parse(`${ex.expires}T00:00:00Z`))) problems.push(`${at} expires 不是合法日期`);
    if (ex && Array.isArray(ex.advisories)) {
      for (const a of ex.advisories) {
        if (!/^GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}$/i.test(String(a))) problems.push(`${at} advisories 含非法公告 id：${a}`);
        if (!/^https:\/\/github\.com\/advisories\//.test(String(ex.urls?.[a] || ''))) {
          // urls 是建议字段：公告 URL 必须能追溯。允许旧条目只有 id 但文档里要列 URL → 这里要求一一对应。
          problems.push(`${at} 缺少公告 URL（urls["${a}"] 应指向 https://github.com/advisories/${a}）`);
        }
      }
    }
    if (ex?.id) {
      if (ids.has(ex.id)) problems.push(`${at} id 重复`);
      ids.add(ex.id);
    }
  }
  return problems;
}

/** 到期日是否已过（按 UTC 当天结束）。 */
export function isExpired(expires, now = new Date()) {
  const end = Date.parse(`${expires}T23:59:59Z`);
  return Number.isFinite(end) && now.getTime() > end;
}

/**
 * 门禁纯函数。
 * @param {{productionAudit:any, fullAudit:any, exceptionsDoc:any, now?:Date}} input
 */
export function evaluateAudit({ productionAudit, fullAudit, exceptionsDoc, now = new Date() }) {
  const prodFindings = collectFindings(productionAudit);
  const allFindings = collectFindings(fullAudit);
  const prodKeys = new Set(prodFindings.map((f) => `${f.package}|${f.advisory}`));
  const devFindings = allFindings.filter((f) => !prodKeys.has(`${f.package}|${f.advisory}`));

  const structureProblems = validateExceptions(exceptionsDoc);
  const exceptions = Array.isArray(exceptionsDoc?.exceptions) ? exceptionsDoc.exceptions : [];
  const violations = structureProblems.map((p) => ({ kind: 'invalid-exception', detail: p }));
  const matched = [];
  const usedIds = new Set();

  for (const [scope, findings] of [['production', prodFindings], ['dev', devFindings]]) {
    for (const f of findings) {
      const ex = exceptions.find(
        (e) => e && e.scope === scope && e.package === f.package && Array.isArray(e.advisories) && e.advisories.includes(f.advisory)
      );
      if (!ex) {
        violations.push({
          kind: 'unlisted',
          scope,
          package: f.package,
          advisory: f.advisory,
          severity: f.severity,
          detail: `${scope} 依赖 ${f.package} 的 ${f.advisory}（${f.severity}）未登记在例外清单中：${f.url}`,
        });
        continue;
      }
      usedIds.add(ex.id || `${ex.package}:${ex.scope}`);
      if (isExpired(ex.expires, now)) {
        violations.push({
          kind: 'expired',
          scope,
          package: f.package,
          advisory: f.advisory,
          severity: f.severity,
          exception: ex.id,
          detail: `例外 ${ex.id || f.package}（${f.package} / ${f.advisory}）已于 ${ex.expires} 到期且公告仍在：请修复、升级或重新评估后更新到期日`,
        });
        continue;
      }
      matched.push({ scope, package: f.package, advisory: f.advisory, severity: f.severity, exception: ex.id, expires: ex.expires, owner: ex.owner });
    }
  }

  const soon = now.getTime() + 30 * 24 * 3600 * 1000;
  const expiringSoon = exceptions
    .filter((e) => e && /^\d{4}-\d{2}-\d{2}$/.test(String(e.expires || '')) && !isExpired(e.expires, now) && Date.parse(`${e.expires}T23:59:59Z`) <= soon)
    .map((e) => ({ id: e.id, package: e.package, expires: e.expires, owner: e.owner }));

  return {
    ok: violations.length === 0,
    now: now.toISOString(),
    findings: { production: prodFindings, dev: devFindings },
    counts: { production: countBySeverity(prodFindings), dev: countBySeverity(devFindings) },
    exceptions: { total: exceptions.length, used: usedIds.size },
    matched,
    expiringSoon,
    violations,
  };
}

// ---------------------------------------------------------------------------
// CLI（薄 I/O）：跑两次 npm audit，读例外清单，打印结果。
// ---------------------------------------------------------------------------

function runNpmAudit(dir, extraArgs) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const r = spawnSync(npm, ['audit', '--json', ...extraArgs], {
    cwd: dir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, npm_config_audit: 'true' },
  });
  const raw = String(r.stdout || '');
  let json;
  try {
    json = JSON.parse(raw.slice(raw.indexOf('{')));
  } catch {
    return { error: `npm audit ${extraArgs.join(' ')} 输出无法解析（exit=${r.status}）：${String(r.stderr || raw).slice(0, 400)}` };
  }
  if (!json || typeof json !== 'object') return { error: `npm audit ${extraArgs.join(' ')} 输出为空` };
  if (json.error) return { error: `npm audit ${extraArgs.join(' ')} 报错：${JSON.stringify(json.error).slice(0, 400)}` };
  return { json };
}

export function parseCliArgs(argv) {
  const readValue = (flag, fallback) => {
    const eq = argv.find((a) => a.startsWith(`${flag}=`));
    if (eq) return eq.slice(flag.length + 1);
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
  };
  return {
    json: argv.includes('--json'),
    dir: path.resolve(repoRoot, readValue('--dir', 'desktop')),
    exceptions: path.resolve(repoRoot, readValue('--exceptions', EXCEPTIONS_REL)),
    now: readValue('--now', ''),
  };
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const now = opts.now ? new Date(`${opts.now}T12:00:00Z`) : new Date();
  if (opts.now && Number.isNaN(now.getTime())) {
    console.error(`✗ --now 不是合法日期：${opts.now}`);
    process.exit(1);
  }
  if (!fs.existsSync(opts.dir)) {
    console.error(`✗ 找不到桌面目录：${opts.dir}`);
    process.exit(1);
  }
  let exceptionsDoc;
  try {
    exceptionsDoc = JSON.parse(fs.readFileSync(opts.exceptions, 'utf8'));
  } catch (e) {
    console.error(`✗ 无法读取例外清单 ${path.relative(repoRoot, opts.exceptions)}：${String(e?.message || e)}`);
    process.exit(1);
  }
  const prod = runNpmAudit(opts.dir, ['--omit=dev']);
  const all = runNpmAudit(opts.dir, []);
  if (prod.error || all.error) {
    console.error(`✗ 依赖审计无法完成（fail-closed）：${prod.error || all.error}`);
    process.exit(1);
  }
  const result = evaluateAudit({ productionAudit: prod.json, fullAudit: all.json, exceptionsDoc, now });
  const out = { ...result, exceptionsFile: path.relative(repoRoot, opts.exceptions) };
  if (opts.json) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    const { production: pc, dev: dc } = result.counts;
    console.log('桌面依赖审计门禁（v0.12.6，H-01）');
    console.log(`  production（npm audit --omit=dev）：${result.findings.production.length} 条公告  ` +
      `critical=${pc.critical} high=${pc.high} moderate=${pc.moderate} low=${pc.low} info=${pc.info}`);
    console.log(`  dev/build（全量 audit 去掉 production）：${result.findings.dev.length} 条公告  ` +
      `critical=${dc.critical} high=${dc.high} moderate=${dc.moderate} low=${dc.low} info=${dc.info}`);
    console.log(`  例外清单：${result.exceptions.total} 条例外，覆盖 ${result.matched.length}/${result.findings.production.length + result.findings.dev.length} 条公告（${out.exceptionsFile}）`);
    for (const e of result.expiringSoon) console.log(`  ⚠ 30 天内到期：${e.id}（${e.package}）${e.expires}，负责人 ${e.owner}`);
    if (result.violations.length) {
      for (const v of result.violations) console.log(`  ✗ ${v.detail}`);
      console.log(`\n✗ 依赖审计门禁失败：${result.violations.length} 项未通过`);
    } else if (result.findings.production.length === 0 && result.findings.dev.length === 0) {
      console.log('\n✓ 依赖审计门禁通过：当前无已知公告');
    } else {
      console.log('\n✓ 依赖审计门禁通过：全部公告均在有效例外清单内（到期复核）');
    }
  }
  process.exit(result.ok ? 0 : 1);
}

const invokedDirectly = (() => {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  main().catch((e) => {
    console.error(`✗ 依赖审计门禁异常（fail-closed）：${String(e?.stack || e)}`);
    process.exit(1);
  });
}
