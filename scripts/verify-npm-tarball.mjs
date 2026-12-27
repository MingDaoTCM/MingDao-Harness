#!/usr/bin/env node
// 发布后核对：npm 上**已发布**的 tarball 是否真的来自 tag 树。
//
// 为什么需要它（2026-11-15 v0.9.0 事故）：发布流程里 tag 被重打过两次（修 pack 引擎窗口、
// 补 `desktop/deb-update.js` 的打包白名单），而 `npm publish` 用的是**更早**的工作树快照。
// 结果 npm 上的 0.9.0 里 `packs/example-hello/pack.json` 的引擎窗口仍是 `>=0.4.6 <0.9`——
// 恰好**排除了 0.9.0 自己**，`mingdao pack install example-hello` 会拒绝加载。
// 全部现有门禁都没发现，因为它们检查的是**工作树**，不是"用户实际拿到的东西"。
//
// v0.13.2（审计报告1 M-15）：旧实现只比对 5 个"关键文件"——其余上百个文件（src/** 的绝大部分、
// skills/、packs/、文档……）即使与 tag 不一致也照样 exit 0。现在改为**全文件 hash 比对**：
//   · 期望清单 = **tag 树**上 `npm pack --dry-run --json --ignore-scripts` 会打进去的全部文件
//     （tag 树由 `git archive <tag>` 解出，不是工作树——工作树可以有未提交改动）；
//   · 实际清单 = 从 registry 拉下来的 tarball 解包后的全部文件；
//   · 逐文件 sha256 比对：tarball 里多一个文件、少一个文件、内容差一个字节 → 都是问题（exit 1）；
//   · 旧的 CRITICAL 关键文件清单保留为**额外**断言（关键文件必须在两侧都存在），不再作为唯一边界。
//
// 用法：
//   node scripts/verify-npm-tarball.mjs <版本号> [--tag v<版本号>]
//   例：node scripts/verify-npm-tarball.mjs 0.9.0
//
// 判据：从 registry 拉 tarball → 对**每个**文件比对 sha256 与 tag 树（`npm pack` 清单）。
// 任何一处不一致即 exit 1，并打印 diff 摘要（不打印文件正文，避免泄密/刷屏）。
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 必须与 tag 逐字一致的关键文件（额外断言；全文件比对已覆盖它们的存在与内容，这里保留为显式清单）。 */
export const CRITICAL = [
  'package.json',
  'packs/example-hello/pack.json',
  'packs/example-hello/pack.mjs',
  'src/deepseek-app.js',
  'src/app-protocol.js',
  // 注意：`desktop/**` 不在 npm 包的 `files` 白名单里（桌面壳只随安装包分发），核对它必然"缺失"。
  // 这里只核对**会装进用户机器**的那部分；desktop 的校验归 desktop 打包与 update-signing 门禁。
];

/** sha256(hex)。 @param {Buffer | Uint8Array | string} buf @returns {string} */
export function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * 从 `npm pack --dry-run --json` 的输出里取文件清单（npm 7–11 是数组；npm 12 是按包名键的对象）。
 * @param {string} text
 * @returns {string[]} 相对路径（去掉 `./` 前缀；保持 npm 给出的顺序去重）
 */
export function parsePackListJson(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const meta = Array.isArray(parsed) ? parsed[0] : parsed && typeof parsed === 'object' ? Object.values(parsed)[0] : null;
  const files = Array.isArray(meta?.files) ? meta.files : [];
  /** @type {string[]} */
  const out = [];
  for (const f of files) {
    const rel = String(typeof f === 'string' ? f : f?.path ?? '').replace(/^\.\//, '');
    if (rel && !out.includes(rel)) out.push(rel);
  }
  return out;
}

/**
 * 规范化 `tar tzf` 的条目列表：只收 `package/` 下的**文件**条目（目录条目以 `/` 结尾，跳过），
 * 返回去掉 `package/` 前缀的相对路径。同时报告"不在 package/ 下"与重复条目（重复 = 可疑 tarball）。
 * @param {string} listing `tar tzf` 的原始输出
 * @returns {{files: string[], problems: string[]}}
 */
export function normalizeTarEntries(listing) {
  const problems = [];
  /** @type {string[]} */
  const files = [];
  const seen = new Set();
  for (const rawLine of String(listing ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.endsWith('/')) continue; // 目录条目
    let rel;
    if (line.startsWith('package/')) rel = line.slice('package/'.length);
    else if (line === 'package') continue;
    else {
      problems.push(`tar 条目不在 package/ 下：${line}`);
      continue;
    }
    if (seen.has(rel)) {
      problems.push(`tar 里出现重复条目：${rel}`);
      continue;
    }
    seen.add(rel);
    files.push(rel);
  }
  return { files, problems };
}

/**
 * 全文件比对（纯函数）：tarball 的 {相对路径 → sha256} 必须与 tag 树 `npm pack` 清单的**完全相等**。
 *   · tag 有、tarball 没有 → 缺文件；
 *   · tarball 有、tag 没有 → 多出文件（publish 用了不在 tag 里的工作树）；
 *   · 两边都有但 hash 不同 → 内容漂移；
 *   · CRITICAL 关键文件必须在两侧都存在。
 * @param {{tarballFiles?: Record<string, string>, tagFiles?: Record<string, string>, critical?: string[]}} input
 * @returns {{problems: string[], compared: number, criticalChecked: number, ok: boolean}}
 */
export function compareTarballToTag({ tarballFiles = {}, tagFiles = {}, critical = CRITICAL } = {}) {
  /** @type {string[]} */
  const problems = [];
  const tKeys = Object.keys(tarballFiles).sort();
  const gKeys = Object.keys(tagFiles).sort();
  for (const rel of gKeys) {
    if (!Object.prototype.hasOwnProperty.call(tarballFiles, rel)) {
      problems.push(`${rel}：tarball 里**缺失**（tag 的 npm pack 清单里有，${tagFiles[rel].slice(0, 12)}…）`);
      continue;
    }
    if (tarballFiles[rel] !== tagFiles[rel]) {
      problems.push(`${rel}：tarball ${String(tarballFiles[rel]).slice(0, 12)}… ≠ tag ${String(tagFiles[rel]).slice(0, 12)}…`);
    }
  }
  for (const rel of tKeys) {
    if (!Object.prototype.hasOwnProperty.call(tagFiles, rel)) {
      problems.push(`${rel}：tarball **多出**（tag 的 npm pack 清单里没有，${String(tarballFiles[rel]).slice(0, 12)}…）`);
    }
  }
  for (const rel of critical) {
    if (!Object.prototype.hasOwnProperty.call(tarballFiles, rel)) problems.push(`${rel}：关键文件在 tarball 里缺失`);
    else if (!Object.prototype.hasOwnProperty.call(tagFiles, rel)) problems.push(`${rel}：关键文件在 tag 的 npm pack 清单里缺失（tag 打错？）`);
  }
  return { problems, compared: tKeys.length, criticalChecked: critical.length, ok: problems.length === 0 };
}

/** 递归收集目录下所有文件（含符号链接：以 `symlink:<target>` 参与 hash 比对）。 */
function collectDirHashes(dir) {
  /** @type {Record<string, string>} */
  const out = {};
  /** @param {string} cur @param {string} rel */
  const walk = (cur, rel) => {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      const abs = path.join(cur, ent.name);
      if (ent.isDirectory()) walk(abs, r);
      else if (ent.isSymbolicLink()) out[r] = sha256(`symlink:${fs.readlinkSync(abs)}`);
      else if (ent.isFile()) out[r] = sha256(fs.readFileSync(abs));
    }
  };
  walk(dir, '');
  return out;
}

function main() {
  const args = process.argv.slice(2);
  const VERSION = args.find((a) => /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(a));
  const tagArg = args.indexOf('--tag');
  const TAG = tagArg >= 0 ? String(args[tagArg + 1] || '').trim() : VERSION ? `v${VERSION}` : '';
  if (!VERSION) {
    console.error('用法：node scripts/verify-npm-tarball.mjs <版本号> [--tag v<版本号>]');
    process.exit(2);
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'npm-tarball-check-'));
  try {
    // ① 从 registry 拉已发布的 tarball 并解包（package/ 下 = 用户实际拿到的全部文件）。
    const tgz = execFileSync('npm', ['pack', `mingdao-harness@${VERSION}`, '--silent'], {
      cwd: dir,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    }).trim().split('\n').pop();
    const tgzPath = path.join(dir, tgz);
    if (!fs.existsSync(tgzPath)) throw new Error(`npm pack 未产出 tarball：${tgz}`);
    execFileSync('tar', ['xzf', tgzPath, '-C', dir]);
    const pkgDir = path.join(dir, 'package');
    const tarListing = execFileSync('tar', ['tzf', tgzPath], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const normalized = normalizeTarEntries(tarListing);

    // ② 期望：tag 树（git archive，不是工作树）上 `npm pack --dry-run --json` 的完整文件清单。
    const tagTar = execFileSync('git', ['-C', root, 'archive', '--format=tar', TAG], { maxBuffer: 256 * 1024 * 1024 });
    const tagDir = path.join(dir, 'tag');
    fs.mkdirSync(tagDir, { recursive: true });
    execFileSync('tar', ['xf', '-', '-C', tagDir], { input: tagTar, maxBuffer: 256 * 1024 * 1024 });
    const packOut = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      cwd: tagDir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    const expectedPaths = parsePackListJson(packOut);
    if (!expectedPaths.length) throw new Error(`无法从 tag ${TAG} 的 npm pack 清单里取到期望文件（npm 输出形状变了？）`);

    /** @type {Record<string, string>} */
    const tagFiles = {};
    /** @type {string[]} */
    const tagProblems = [];
    for (const rel of expectedPaths) {
      const abs = path.join(tagDir, rel);
      if (!fs.existsSync(abs)) {
        tagProblems.push(`${rel}：tag 的 npm pack 清单里有，但 git archive 解出的 tag 树里没有该文件`);
        continue;
      }
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) tagFiles[rel] = sha256(`symlink:${fs.readlinkSync(abs)}`);
      else tagFiles[rel] = sha256(fs.readFileSync(abs));
    }

    const tarballFiles = collectDirHashes(pkgDir);
    const result = compareTarballToTag({ tarballFiles, tagFiles, critical: CRITICAL });
    const problems = [...normalized.problems, ...tagProblems, ...result.problems];

    // 版本号本身也必须一致（防止把旧 tarball 当成新版本发布）。
    try {
      const pj = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
      if (String(pj.version) !== VERSION) problems.push(`package.json version=${pj.version} ≠ 目标 ${VERSION}`);
    } catch (err) {
      problems.push(`package.json 无法解析：${String(/** @type {any} */ (err)?.message || err)}`);
    }

    if (problems.length) {
      console.error(
        `✗ npm ${VERSION} 的 tarball 与 tag ${TAG} 不一致（${problems.length} 处，tarball ${result.compared} 个文件 / tag pack 清单 ${expectedPaths.length} 个文件）：`
      );
      for (const p of problems) console.error(`   · ${p}`);
      console.error('   → 说明 publish 用的不是该 tag 的工作树；需要重新发布一个修正版本（不要改 tag）。');
      process.exitCode = 1;
    } else {
      console.log(
        `✓ npm ${VERSION} 的 tarball 与 tag ${TAG} 全文件一致（逐文件 sha256 比对 ${result.compared} 个文件，其中关键文件 ${result.criticalChecked} 个；tag 的 npm pack 清单 ${expectedPaths.length} 个）`
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
  } catch (err) {
    console.error(`✗ verify-npm-tarball 自身异常：${String(/** @type {any} */ (err)?.message || err)}`);
    process.exit(2);
  }
}
