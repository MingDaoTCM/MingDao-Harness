// 文档版本守卫的纯函数（v0.16.0，审计 S-6）：由 scripts/doc-lint.mjs 调用。
//
// 为什么单独成模块：doc-lint.mjs 是「跑整个仓库检查 → process.exit」的脚本，无法在单测里
// 用**漂移夹具**验证判据；把 S-6 的两条断言写成纯函数后，test/process-guards.js 可以逐条
// 喂入「漂移的 SECURITY / 重复的 CHANGELOG」夹具，变异批也能把判据逐条改坏验证守卫会红。
//
// 背景：v0.15.0 的 SECURITY.md 仍写 `0.14.x (current: 0.14.2)`，doc-lint 却全绿——
// 上一轮建议的「支持版本含当前 minor」断言没落地，文档版本漂移反复出现。

const SECURITY_ROW_RE = /^\|\s*\*\*(\d+)\.(\d+)\.x\*\*\s*\(current:\s*\*\*(\d+)\.(\d+)\.(\d+)\*\*\)\s*\|\s*Yes\s*\|/gm;

/**
 * 断言「SECURITY.md 声明的当前支持版本包含 package.json 当前 minor」（fail-closed）。
 *
 * 口径：
 *   · Supported versions 表必须**恰好一行** `| **X.Y.x** (current: **X.Y.Z**) | Yes |`，
 *     且 current 的 minor 与 X.Y.x 声明一致（防表内自相矛盾）；解析到 0 行或多行都判红
 *     （「没匹配到」不能等于「全部正确」——doc-lint 自己踩过空守卫的坑）；
 *   · 该 minor 必须等于 package.json 的当前 minor；**开发窗口**允许恰好领先一个 minor
 *     （bump 前 SECURITY 先写 0.16.x、package.json 仍为 0.15.0），但前提是对应版本的
 *     `docs/PLAN-vX.Y.0.md` 存在——领先必须有一份在做的计划，否则判红。
 *     发布 bump 后两者相等，无需再改 SECURITY；下一轮开发再领先一个 minor 并补新 PLAN。
 *
 * @param {{ pkgVersion: any, securityText: any, planExists: (planFile: string) => boolean }} input
 * @returns {{ problems: string[], summary: string }}
 */
export function checkSecuritySupportedVersion({ pkgVersion, securityText, planExists }) {
  /** @type {string[]} */
  const problems = [];
  const pv = /^(\d+)\.(\d+)\.(\d+)/.exec(String(pkgVersion || ''));
  if (!pv) {
    problems.push(`package.json 的 version 无法解析：${pkgVersion}`);
    return { problems, summary: '（package.json version 无法解析）' };
  }
  const [pkgMajor, pkgMinor] = [Number(pv[1]), Number(pv[2])];
  const rows = [...String(securityText || '').matchAll(SECURITY_ROW_RE)];
  if (rows.length !== 1) {
    problems.push(
      `SECURITY.md 的 Supported versions 表应恰好有 1 行受支持版本（格式：**X.Y.x** (current: **X.Y.Z**) | Yes），实际 ${rows.length} 行`
    );
    return { problems, summary: `（表行解析失败，实际 ${rows.length} 行）` };
  }
  const [secMajor, secMinor, curMajor, curMinor, curPatch] = rows[0].slice(1, 6).map(Number);
  if (secMajor !== curMajor || secMinor !== curMinor) {
    problems.push(`SECURITY.md 支持版本声明自相矛盾：${secMajor}.${secMinor}.x 与 current ${curMajor}.${curMinor}.${curPatch} 不是同一 minor`);
  }
  const planFile = `docs/PLAN-v${secMajor}.${secMinor}.0.md`;
  const sameAsPkg = secMajor === pkgMajor && secMinor === pkgMinor;
  let devAhead = false;
  try {
    devAhead = secMajor === pkgMajor && secMinor === pkgMinor + 1 && Boolean(planExists(planFile));
  } catch {
    devAhead = false;
  }
  if (!sameAsPkg && !devAhead) {
    problems.push(
      `SECURITY.md 支持版本漂移：写的是 ${secMajor}.${secMinor}.x，package.json 当前是 ${pkgMajor}.${pkgMinor}.x` +
        `（仅允许开发窗口领先一个 minor 且 ${planFile} 存在）`
    );
  }
  return {
    problems,
    summary: `${secMajor}.${secMinor}.x / current ${curMajor}.${curMinor}.${curPatch}，package.json ${pkgMajor}.${pkgMinor}.x`,
  };
}

/**
 * 断言 CHANGELOG 章节唯一性：同一版本号不得出现两个 `## vX.Y.Z` 章节。
 * 读不到任何版本章节也判红（解析退化 fail-closed）。
 * @param {{ changelogText: any }} input
 * @returns {{ problems: string[], summary: string }}
 */
export function checkChangelogUniqueness({ changelogText }) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Map<string, number>} */
  const seen = new Map();
  for (const m of String(changelogText || '').matchAll(/^##\s+v?(\d+\.\d+\.\d+)\b/gm)) {
    seen.set(m[1], (seen.get(m[1]) || 0) + 1);
  }
  const dups = [...seen.entries()].filter(([, n]) => n > 1);
  if (dups.length) problems.push(`CHANGELOG.md 存在重复版本章节：${dups.map(([v, n]) => `v${v} × ${n}`).join('、')}`);
  if (!seen.size) problems.push('CHANGELOG.md 未找到任何 `## vX.Y.Z` 版本章节（解析退化，fail-closed）');
  return { problems, summary: `${seen.size} 个版本，重复 ${dups.length} 个` };
}
