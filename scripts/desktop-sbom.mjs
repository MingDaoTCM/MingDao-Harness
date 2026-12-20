// 桌面依赖 SBOM 生成器（v0.12.6，审计 H-01 / MDH-H-002-A）。
//
// 从 `desktop/package-lock.json` 直接生成 CycloneDX 1.5 风格的 JSON（不联网、不依赖 node_modules），
// 并把 **commit** 与 **lockfile 的 sha256** 绑进 metadata —— 没有这两个字段的 SBOM 无法证明
// "这份清单对应当前这棵树"。默认输出 `desktop/sbom.json`（已 .gitignore，不入库；CI 作为 artifact 上传）。
//
// 用法：
//   node scripts/desktop-sbom.mjs                       # 写 desktop/sbom.json
//   node scripts/desktop-sbom.mjs --out dist/sbom.json
//   node scripts/desktop-sbom.mjs --commit <sha>        # 默认取 GITHUB_SHA 或 git rev-parse HEAD
//   node scripts/desktop-sbom.mjs --json                # 打印到 stdout（不写文件）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');

export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** lockfile `packages` → 组件列表（不含根 ""）。纯函数，供测试。 */
export function componentsFromLock(lock) {
  const packages = lock?.packages && typeof lock.packages === 'object' ? lock.packages : {};
  const out = [];
  for (const [key, p] of Object.entries(packages)) {
    if (!key) continue; // 根项目自身在 metadata.component
    const name = p?.name || key.replace(/^.*node_modules\//, '');
    if (!name || !p?.version) continue;
    const dev = p.dev === true;
    out.push({
      type: 'library',
      'bom-ref': `${name}@${p.version}`,
      name,
      version: p.version,
      purl: `pkg:npm/${name.replace('@', '%40').replace('/', '%2F')}@${p.version}`,
      ...(p.integrity ? { hashes: [{ alg: 'SHA-512', content: String(p.integrity).replace(/^sha512-/, '') }] } : {}),
      properties: [
        { name: 'mdh:dependency-scope', value: dev ? 'dev' : 'production' },
        ...(p.optional ? [{ name: 'mdh:optional', value: 'true' }] : []),
      ],
    });
  }
  // 用 `bom-ref` 的码点序（而非 localeCompare）：跨 OS/locale 稳定，CI artifact 的 diff 才可复现。
  out.sort((a, b) => (a['bom-ref'] < b['bom-ref'] ? -1 : a['bom-ref'] > b['bom-ref'] ? 1 : 0));
  return out;
}

export function buildSbom({ lock, commit, lockSha256, generatedAt = new Date().toISOString(), tool = 'mingdao-desktop-sbom' } = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'desktop', 'package.json'), 'utf8'));
  const components = componentsFromLock(lock);
  const prod = components.filter((c) => c.properties.some((p) => p.name === 'mdh:dependency-scope' && p.value === 'production')).length;
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    metadata: {
      timestamp: generatedAt,
      tools: [{ vendor: 'MingDao-Harness', name: tool, version: pkg.version }],
      component: {
        type: 'application',
        'bom-ref': `mingdao-desktop@${pkg.version}`,
        name: 'mingdao-desktop',
        version: pkg.version,
      },
      properties: [
        { name: 'mdh:git-commit', value: commit || 'unknown' },
        { name: 'mdh:lockfile', value: 'desktop/package-lock.json' },
        { name: 'mdh:lockfile-sha256', value: lockSha256 || '' },
        { name: 'mdh:components', value: String(components.length) },
        { name: 'mdh:production-components', value: String(prod) },
      ],
    },
    components,
  };
}

export function parseCliArgs(argv) {
  const readValue = (flag, fallback) => {
    const eq = argv.find((a) => a.startsWith(`${flag}=`));
    if (eq) return eq.slice(flag.length + 1);
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
  };
  return {
    out: readValue('--out', path.join(repoRoot, 'desktop', 'sbom.json')),
    lock: readValue('--lock', path.join(repoRoot, 'desktop', 'package-lock.json')),
    commit: readValue('--commit', process.env.GITHUB_SHA || ''),
    stdout: argv.includes('--json'),
  };
}

function resolveCommit(explicit) {
  if (explicit) return explicit;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!fs.existsSync(opts.lock)) {
    console.error(`✗ 找不到 lockfile：${opts.lock}`);
    process.exit(1);
  }
  const raw = fs.readFileSync(opts.lock);
  let lock;
  try {
    lock = JSON.parse(raw.toString('utf8'));
  } catch (e) {
    console.error(`✗ lockfile 不是合法 JSON：${String(e?.message || e)}`);
    process.exit(1);
  }
  const sbom = buildSbom({ lock, commit: resolveCommit(opts.commit), lockSha256: sha256(raw) });
  const text = JSON.stringify(sbom, null, 2) + '\n';
  if (opts.stdout) {
    process.stdout.write(text);
    return;
  }
  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, text);
  console.log(`✓ SBOM：${path.relative(repoRoot, opts.out)}（${sbom.components.length} 个组件，commit ${sbom.metadata.properties[0].value.slice(0, 12)}，lock sha256 ${sha256(raw).slice(0, 12)}…）`);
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
  try {
    main();
  } catch (e) {
    console.error(`✗ SBOM 生成失败：${String(e?.stack || e)}`);
    process.exit(1);
  }
}
