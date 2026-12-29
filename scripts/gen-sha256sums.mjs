// 发布产物摘要清单（SHA256SUMS）生成器（v0.14.0 · 审计 M-14 / 供应链）。
//
// 背景：`install.sh` 的源码取源已钉发布 tag、README 引导 URL 也钉 tag，但「下载到的安装包 / 源码归档 /
// install.sh 本身是否就是官方那一份」此前没有官方摘要清单（docs/INSTALL-SUPPLY-CHAIN.md 已如实承认）。
// 本脚本按目标版本从发布产物目录收集：安装包（+ .blockmap 差量素材）、install.sh、源码归档，
// 输出**标准 `sha256sum` 格式**（`<64位hex><两个空格><文件名>`，按文件名排序，每行一个），
// 供 `sha256sum -c SHA256SUMS` 直接校验。
//
// 用法：
//   node scripts/gen-sha256sums.mjs 0.14.0 --dir /path/to/downloads
//   node scripts/gen-sha256sums.mjs 0.14.0 --dir ./downloads --dry-run      # 只打印清单，不写文件
//   node scripts/gen-sha256sums.mjs 0.14.0 --dir ./downloads \
//        --archive ./archives/MingDao-Harness-0.14.0.tar.gz --out ./downloads/SHA256SUMS
//   node scripts/gen-sha256sums.mjs 0.14.0 --dir ./downloads --install-sh ./install.sh
//
// 产物选择（只认目标版本，避免把旧版/别的版本混进清单）：
//   · 安装包：mingdao-setup-<v>-x64.exe / mingdao-<v>-{arm64,x64}.dmg /
//     mingdao-<v>-amd64.deb / mingdao-<v>-x86_64.AppImage /
//     MingDao.Harness-<v>-{arm64-,}mac.zip，以及它们的 `.blockmap` 差量素材（存在才收）。
//   · install.sh：默认仓库根 `install.sh`（可用 --install-sh 指定）；清单里写文件名 `install.sh`。
//   · 源码归档：目录里形如 `MingDao-Harness-<v>.tar.gz|.zip`（GitHub/Gitee/GitCode 的 tag 归档命名，
//     可带 v 前缀）的源码归档；或显式 `--archive <path>`（可多次）。**至少需要一个**，否则默认报错
//     （--allow-missing-source 可显式放行，仅生成安装包清单——不推荐）。
//   · 不带版本号的 latest*.yml 是可变指针、不是本版固定产物，不进本清单（发布 feed 由 gen-update-feeds 生成）。
//
// 发布流程何时跑：Release 安装包就绪并收割到 downloads 目录后、官网 SHA256SUMS 发布前（见
// docs/RELEASE-CHECKLIST.md §3.2 与 docs/INSTALL-SUPPLY-CHAIN.md）。生成后把 SHA256SUMS 与产物放同一目录
// （或随 Release/官网发布）；`sha256sum -c SHA256SUMS` 的通过结果才算数。
//
// 边界：本脚本只生成清单，**不签名**（install.sh 的引导自校验、清单签名 / 与 .sig 的关系仍待做，
// 见 docs/INSTALL-SUPPLY-CHAIN.md「未做边界」）；不联网下载任何文件。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.join(here, '..');
/** 默认产物目录（仓库根下的 downloads/；可 --dir 或 MINGDAO_DOWNLOADS_DIR 覆盖）。 */
export const DEFAULT_DOWNLOADS_DIR = path.join(repoRoot, 'downloads');

/** 规范化/校验版本号（允许前导 v；只接受 X.Y.Z 或 X.Y.Z-预发布）。 */
export function normalizeVersion(raw) {
  const s = String(raw ?? '').trim().replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(s) || s.includes('..')) {
    throw new Error(`版本号不合法：${JSON.stringify(String(raw ?? ''))}（期望 X.Y.Z，如 0.14.0）`);
  }
  return s;
}

/** 目标版本的三平台/两架构安装包文件名（7 个；.blockmap 由调用方补）。 */
export function releasePackageNames(version) {
  const v = normalizeVersion(version);
  return [
    `mingdao-setup-${v}-x64.exe`,
    `mingdao-${v}-arm64.dmg`,
    `mingdao-${v}-x64.dmg`,
    `mingdao-${v}-amd64.deb`,
    `mingdao-${v}-x86_64.AppImage`,
    `MingDao.Harness-${v}-arm64-mac.zip`,
    `MingDao.Harness-${v}-mac.zip`,
  ];
}

/** 是否为该版本的安装包（或它的 .blockmap 差量素材）。 */
export function isReleasePackageName(name, version) {
  const base = releasePackageNames(version);
  const n = String(name ?? '');
  return base.includes(n) || base.some((b) => n === `${b}.blockmap`);
}

/** 是否为该版本的源码归档（tag 归档命名；排除 macOS 安装包 zip）。 */
export function isSourceArchiveName(name, version) {
  const v = normalizeVersion(version);
  const n = String(name ?? '');
  if (!/\.(?:tar\.gz|tgz|zip)$/i.test(n)) return false;
  if (/-(?:arm64-)?mac\.zip$/i.test(n)) return false;
  const esc = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^mingdao[-.]?harness[-._]v?${esc}\\.(?:tar\\.gz|tgz|zip)$`, 'i').test(n);
}

/** 计算单个文件的 sha256（hex，小写）。 */
export function sha256File(file) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(file));
  return h.digest('hex');
}

/**
 * 收集并哈希发布产物。返回 `[{ file, name, kind, hash }]`，name 为清单里的文件名（basename）。
 * fail-closed：目录/install.sh/安装包/源码归档缺失均报错，不生成残缺清单。
 * @param {{ version: string, dir: string, installSh?: string, archives?: string[], allowMissingSource?: boolean }} opts
 */
export function collectReleaseFiles({ version, dir, installSh = path.join(repoRoot, 'install.sh'), archives = [], allowMissingSource = false } = {}) {
  const v = normalizeVersion(version);
  const absDir = path.resolve(String(dir ?? ''));
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`产物目录不存在或不是目录：${absDir}（用 --dir 指定 downloads 目录）`);
  }
  const names = fs
    .readdirSync(absDir)
    .filter((n) => {
      try {
        return fs.statSync(path.join(absDir, n)).isFile();
      } catch {
        return false;
      }
    })
    .sort();
  /** @type {Array<{ file: string, name: string, kind: string }>} */
  const picked = [];
  for (const name of names) {
    if (!isReleasePackageName(name, v)) continue;
    picked.push({ file: path.join(absDir, name), name, kind: name.endsWith('.blockmap') ? 'blockmap' : 'package' });
  }
  if (!picked.some((e) => e.kind === 'package')) {
    throw new Error(`在 ${absDir} 里没找到 v${v} 的安装包（期望以下之一：${releasePackageNames(v).join('、')}）`);
  }

  // install.sh：默认仓库根；显式传入时也必须存在。
  if (!installSh || !fs.existsSync(installSh) || !fs.statSync(installSh).isFile()) {
    throw new Error(`找不到 install.sh：${installSh || '（空）'}（用 --install-sh 指定；它是安装链的引导脚本，必须在清单里）`);
  }
  picked.push({ file: path.resolve(installSh), name: path.basename(installSh), kind: 'installer-script' });

  /** @type {Array<{ file: string, name: string, kind: string }>} */
  const sources = [];
  for (const a of archives) {
    const abs = path.resolve(String(a));
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`--archive 指定的源码归档不存在：${abs}`);
    sources.push({ file: abs, name: path.basename(abs), kind: 'source' });
  }
  for (const name of names) {
    if (isSourceArchiveName(name, v)) sources.push({ file: path.join(absDir, name), name, kind: 'source' });
  }
  // 同名去重：同一路径只收一次；同名不同路径直接报错（清单里一行只能对应一个文件）。
  const byName = new Map();
  for (const e of [...picked, ...sources]) {
    const prev = byName.get(e.name);
    if (prev && path.resolve(prev.file) !== path.resolve(e.file)) {
      throw new Error(`清单文件名冲突：${e.name}（${prev.file} 与 ${e.file}）——请避免同名文件`);
    }
    if (!prev) byName.set(e.name, e);
  }
  const deduped = [...byName.values()];
  const sourceCount = deduped.filter((e) => e.kind === 'source').length;
  if (sourceCount === 0 && !allowMissingSource) {
    throw new Error(
      `没找到 v${v} 的源码归档（期望目录里有形如 MingDao-Harness-${v}.tar.gz / .zip 的文件，或 --archive <path>）。` +
        '源码归档是供应链校验的一部分；确实只生成安装包清单时显式加 --allow-missing-source。'
    );
  }
  return deduped.map((e) => ({ ...e, hash: sha256File(e.file) }));
}

/**
 * 渲染标准 `sha256sum` 格式：按文件名排序，`<hash>  <name>`，末尾换行。
 * @param {Array<{ hash: string, name: string }>} entries
 */
export function formatSha256Sums(entries) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('没有可写入 SHA256SUMS 的产物');
  const seen = new Set();
  const lines = [];
  for (const e of entries) {
    const hash = String(e?.hash ?? '');
    const name = String(e?.name ?? '');
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`sha256 不是 64 位小写十六进制：${JSON.stringify(hash)}（${name}）`);
    if (!name || /[\r\n\t ]/.test(name)) throw new Error(`文件名不合法（不能含空白/换行）：${JSON.stringify(name)}`);
    if (seen.has(name)) throw new Error(`SHA256SUMS 里文件名重复：${name}`);
    seen.add(name);
    lines.push(`${hash}  ${name}`);
  }
  lines.sort((a, b) => {
    const na = a.slice(66);
    const nb = b.slice(66);
    return na < nb ? -1 : na > nb ? 1 : 0;
  });
  return lines.join('\n') + '\n';
}

function argValue(argv, name, fallback = '') {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
}

function argValues(argv, name) {
  const out = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === name && i + 1 < argv.length) out.push(argv[i + 1]);
  }
  return out;
}

/**
 * 主流程（导出供测试直接驱动，不依赖 process.exit；返回 `{text, out, entries, dryRun}`）。
 * @param {string[]} argv
 * @param {{ log?: (...a:any[])=>void, err?: (...a:any[])=>void }} [io]
 */
export function runGenSha256sums(argv = process.argv.slice(2), io = {}) {
  const log = io.log || ((...a) => console.log(...a));
  const err = io.err || ((...a) => console.error(...a));
  const valueOpts = new Set(['--dir', '--out', '--install-sh', '--archive']);
  /** @type {string[]} */
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (valueOpts.has(a)) {
      i += 1; // 跳过该选项的值（即使它看起来像版本号）
      continue;
    }
    if (a.startsWith('--')) continue;
    positional.push(a);
  }
  const versionArg = positional[0] || '';
  if (!versionArg) {
    err('用法：node scripts/gen-sha256sums.mjs <version> [--dir <downloads>] [--out <SHA256SUMS>] [--install-sh <path>] [--archive <path>]... [--dry-run] [--allow-missing-source]');
    throw new Error('缺少版本号');
  }
  const version = normalizeVersion(versionArg);
  const dryRun = argv.includes('--dry-run');
  const allowMissingSource = argv.includes('--allow-missing-source');
  const dir = path.resolve(argValue(argv, '--dir', process.env.MINGDAO_DOWNLOADS_DIR || DEFAULT_DOWNLOADS_DIR));
  // install.sh 的来源：显式 --install-sh > 产物目录里的 install.sh > 仓库根 install.sh。
  const installShExplicit = argValue(argv, '--install-sh', '');
  const installSh = path.resolve(
    installShExplicit || (fs.existsSync(path.join(dir, 'install.sh')) ? path.join(dir, 'install.sh') : path.join(repoRoot, 'install.sh'))
  );
  const out = path.resolve(argValue(argv, '--out', path.join(dir, 'SHA256SUMS')));
  const archives = argValues(argv, '--archive');

  const entries = collectReleaseFiles({ version, dir, installSh, archives, allowMissingSource });
  const text = formatSha256Sums(entries);
  const kinds = entries.reduce((acc, e) => ((acc[e.kind] = (acc[e.kind] || 0) + 1), acc), {});
  const summary = `v${version}：安装包 ${kinds.package || 0} + blockmap ${kinds.blockmap || 0} + install.sh ${kinds['installer-script'] || 0} + 源码归档 ${kinds.source || 0}，共 ${entries.length} 个文件`;
  if (dryRun) {
    // 干跑：stdout 只输出清单本身（可直接重定向），摘要走 stderr，不写任何文件。
    err(`（dry-run）${summary}；将写入 ${out}（未写入）`);
    log(text.trimEnd());
    return { text, out, entries, dryRun: true, version };
  }
  if (!fs.existsSync(path.dirname(out))) throw new Error(`输出目录不存在：${path.dirname(out)}`);
  const tmp = `${out}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, out);
  log(`✓ 已生成 SHA256SUMS：${out}（${summary}）`);
  log('  校验：在同目录执行 `sha256sum -c SHA256SUMS`（macOS：`shasum -a 256 -c SHA256SUMS`）');
  return { text, out, entries, dryRun: false, version };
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
    runGenSha256sums(process.argv.slice(2));
  } catch (e) {
    console.error(`✗ gen-sha256sums 失败：${String(e?.message || e)}`);
    process.exit(1);
  }
}
