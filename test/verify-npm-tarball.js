// scripts/verify-npm-tarball.mjs 的全文件比对单测（v0.13.2 / 审计报告1 M-15）。
//
// 背景：v0.9.0 npm tarball 漂移事故（npm 上是更早的工作树快照）后加的核对脚本，此前只比对
// 5 个"关键文件"——src/** 的绝大部分、skills/、packs/、docs 即使与 tag 不一致也照样 exit 0。
// v0.13.2 改为**全文件 hash 比对**：期望 = tag 树 `npm pack --dry-run --json` 的完整清单，
// 实际 = registry tarball 解包后的全部文件；多一个/少一个/差一个字节都不行。
//
// 本套件不连网、不 npm pack、不碰 registry：只 import 脚本导出的纯函数 + 源码绊线。
// 运行：node test/verify-npm-tarball.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const M = await import(pathToFileURL(path.join(root, 'scripts', 'verify-npm-tarball.mjs')).href);
const src = fs.readFileSync(path.join(root, 'scripts', 'verify-npm-tarball.mjs'), 'utf8');

let passed = 0;
const ok = (/** @type {string} */ name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

// ① sha256 基本向量
{
  assert.equal(M.sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'sha256("abc") 必须是标准向量');
  assert.equal(M.sha256(Buffer.from('abc')), M.sha256('abc'), 'Buffer 与字符串同一结果');
  ok('① sha256：标准向量 + Buffer/字符串一致');
}

// ② npm pack --dry-run --json 输出解析（npm 7–11 数组 / npm 12 对象 / `./` 前缀 / 去重 / 坏输入）
{
  const arr = JSON.stringify([
    { name: 'mingdao-harness', version: '1.2.3', files: [{ path: 'package.json' }, { path: './src/a.js' }, { path: 'src/b.js' }, { path: 'src/a.js' }] },
  ]);
  assert.deepEqual(M.parsePackListJson(arr), ['package.json', 'src/a.js', 'src/b.js'], '数组形态（npm ≤11）：取 files[].path、去 ./ 前缀、去重');
  const obj = JSON.stringify({
    'mingdao-harness': { name: 'mingdao-harness', version: '1.2.3', files: [{ path: 'package.json' }, { path: 'src/x.js' }] },
  });
  assert.deepEqual(M.parsePackListJson(obj), ['package.json', 'src/x.js'], '对象形态（npm 12）：按包名键取 files[].path');
  const strings = JSON.stringify([{ files: ['a.js', './b.js'] }]);
  assert.deepEqual(M.parsePackListJson(strings), ['a.js', 'b.js'], 'files 条目是字符串也认');
  assert.deepEqual(M.parsePackListJson(''), [], '空输出 → 空清单（调用方据此 fail-closed）');
  assert.deepEqual(M.parsePackListJson('not json'), [], '坏 JSON → 空清单（不抛）');
  assert.deepEqual(M.parsePackListJson('{"x":{"files":null}}'), [], 'files 缺失 → 空清单');
  ok('② parsePackListJson：npm 数组/对象两种形态、./ 前缀、去重、字符串条目、坏输入空清单');
}

// ③ tar 条目规范化：目录跳过、package/ 前缀、越界条目/重复条目必须报问题
{
  const listing = ['package/', 'package/package.json', 'package/src/', 'package/src/a.js', ''].join('\n');
  const n = M.normalizeTarEntries(listing);
  assert.deepEqual(n.files, ['package.json', 'src/a.js'], '只收 package/ 下的文件条目并去前缀（目录条目跳过）');
  assert.deepEqual(n.problems, [], '正常 tarball 无问题');
  const bad = M.normalizeTarEntries(['package/a.js', 'other/x.js', 'package/a.js', 'package/'].join('\n'));
  assert.ok(bad.problems.some((p) => p.includes('不在 package/ 下') && p.includes('other/x.js')), '不在 package/ 下的条目必须报问题（tarball 结构可疑）');
  assert.ok(bad.problems.some((p) => p.includes('重复条目') && p.includes('a.js')), '重复条目必须报问题');
  assert.deepEqual(bad.files, ['a.js'], '越界/重复条目不计入文件清单');
  ok('③ normalizeTarEntries：目录跳过 / 去 package/ 前缀 / 越界条目与重复条目 → problems');
}

// ④ 全文件比对：相同才 ok；缺文件 / 多文件 / 内容不同 / 关键文件缺失 → 各自的问题
{
  const tag = { 'package.json': 'h1', 'src/a.js': 'h2', 'docs/x.md': 'h3' };
  const same = M.compareTarballToTag({ tarballFiles: { ...tag }, tagFiles: { ...tag }, critical: ['package.json'] });
  assert.deepEqual(same.problems, [], '完全一致 → 无问题');
  assert.equal(same.ok, true, '一致 → ok=true');
  assert.equal(same.compared, 3, 'compared = tarball 文件数');
  assert.equal(same.criticalChecked, 1, 'criticalChecked = 关键文件数');

  const missing = M.compareTarballToTag({ tarballFiles: { 'package.json': 'h1' }, tagFiles: { ...tag }, critical: [] });
  assert.equal(missing.ok, false, 'tag 有、tarball 没有 → ok 必须 false');
  assert.ok(missing.problems.some((p) => p.includes('src/a.js') && p.includes('缺失')), 'tag 有、tarball 没有 → 必须报"缺失"');

  const extra = M.compareTarballToTag({ tarballFiles: { ...tag, 'src/evil.js': 'h9' }, tagFiles: { ...tag }, critical: [] });
  assert.equal(extra.ok, false, 'tarball 有、tag 没有 → ok 必须 false（publish 用了不在 tag 的工作树）');
  assert.ok(extra.problems.some((p) => p.includes('src/evil.js') && p.includes('多出')), 'tarball 有、tag 没有 → 必须报"多出"（publish 用了不在 tag 的工作树）');

  const changed = M.compareTarballToTag({ tarballFiles: { ...tag, 'src/a.js': 'DIFFERENT' }, tagFiles: { ...tag }, critical: [] });
  assert.equal(changed.ok, false, '内容不同 → ok 必须 false');
  assert.ok(changed.problems.some((p) => p.includes('src/a.js') && p.includes('≠')), '内容不同 → 必须报 hash 不一致');
  assert.equal(changed.problems.length, 1, '只差一个文件 → 只报一条（不重复计数）');

  const critical = M.compareTarballToTag({ tarballFiles: { 'src/a.js': 'h2' }, tagFiles: { 'src/a.js': 'h2' }, critical: ['package.json', 'src/a.js', 'src/missing.js'] });
  assert.ok(critical.problems.some((p) => p.includes('package.json') && p.includes('关键文件在 tarball 里缺失')), '关键文件在 tarball 缺失必须报');
  assert.ok(critical.problems.some((p) => p.includes('src/missing.js') && p.includes('关键文件在 tarball 里缺失')), '关键文件两侧都没有必须报（防止 critical 清单本身失效）');
  const criticalTag = M.compareTarballToTag({ tarballFiles: { 'package.json': 'h1' }, tagFiles: {}, critical: ['package.json'] });
  assert.ok(criticalTag.problems.some((p) => p.includes('package.json') && p.includes('tag 的 npm pack 清单里缺失')), '关键文件在 tag 的 npm pack 清单里缺失必须报');

  // fail-closed：空 / 空 tag 清单 + 非空 critical → 必须不 ok；空 tarball + 空 tag + 无 critical → ok（无文件可比的退化情形由调用方 expectedPaths 非空守卫挡住）
  const empty = M.compareTarballToTag({ tarballFiles: {}, tagFiles: {}, critical: ['package.json'] });
  assert.equal(empty.ok, false, '空 tarball 不能 ok（关键文件缺失）');
  assert.equal(M.compareTarballToTag({ tarballFiles: {}, tagFiles: {}, critical: [] }).ok, true, '无 critical 的空对空是退化一致（调用方另查 expectedPaths 非空）');
  ok('④ compareTarballToTag：一致才 ok；缺失 / 多出 / 内容不同 / 关键文件缺失 / 空 tarball 全部 fail-closed');
}

// ⑤ 源码绊线：必须是全文件比对（tag 树 git archive + npm pack 清单），不是旧的关键文件子集
{
  assert.match(src, /export function compareTarballToTag/, '必须导出全文件比较纯函数（可单测）');
  assert.match(src, /git', \['-C', root, 'archive', '--format=tar', TAG\]/, '期望清单必须来自 tag 树（git archive），不是工作树');
  assert.match(src, /'npm', \['pack', '--dry-run', '--json', '--ignore-scripts'\]/, '必须用 tag 树上的 npm pack --dry-run --json 取期望文件清单（--ignore-scripts 不跑生命周期）');
  assert.match(src, /compareTarballToTag\(\{ tarballFiles, tagFiles, critical: CRITICAL \}\)/, '主流程必须调用全文件比对');
  assert.match(src, /collectDirHashes\(pkgDir\)/, '实际清单必须来自 registry tarball 解包后的全部文件');
  assert.match(src, /normalizeTarEntries\(tarListing\)/, '必须检查 tar 条目（越界/重复）');
  assert.match(src, /全文件一致（逐文件 sha256 比对/, '成功输出必须写明是逐文件 sha256 比对');
  assert.match(src, /tag 的 npm pack 清单/, '必须报告 tag 期望清单的文件数');
  // 旧实现的"只比对 CRITICAL 关键文件"循环不得回来（从 tarball 读取 → 与 tag 比 → 只循环关键文件）。
  assert.equal(/for \(const rel of CRITICAL\)[\s\S]{0,200}tagFile\(rel\)/.test(src), false, '不得退回"只比对关键文件"的旧实现');
  assert.equal(/\btagFile\(/.test(src), false, '旧 tagFile()（git show 单文件）已被 tag 树全量清单取代');
  ok('⑤ 源码绊线：tag 树 git archive + npm pack 全量清单 + 逐文件 sha256；旧的"只比关键文件"实现已移除');
}

// ⑥ 源码绊线：CLI 入口守卫（import 时不得执行 main / 不得 npm pack）
{
  assert.match(src, /const invokedDirectly = \(\(\) => \{/, '脚本必须有 invokedDirectly 入口守卫（test import 时不得执行 main）');
  assert.match(src, /if \(invokedDirectly\) \{/, '只有直接运行才执行 main');
  ok('⑥ 源码绊线：invokedDirectly 入口守卫（import 纯函数不触发 npm pack / 网络）');
}

console.log(`\nverify-npm-tarball 全文件比对（v0.13.2 M-15）：${passed} 项通过`);
