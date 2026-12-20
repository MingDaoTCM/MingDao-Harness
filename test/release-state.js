// 发布状态机自测（v0.12.6，审计 MDH-L-004 轻量版）。
//
// 纯函数：parseStatus / replaceStatus / parseRecords / appendRecord / canTransition / applyTransition /
// validateRecord / formatRecord；另有 1 条 CLI dry-run 行为测试（不写盘）。
//
// 用法：node test/release-state.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  STATES,
  normalizeState,
  parseStatus,
  replaceStatus,
  parseRecords,
  appendRecord,
  canTransition,
  validateRecord,
  formatRecord,
  applyTransition,
  parseCliArgs,
} from '../scripts/release-state.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
const ok = (name) => {
  passed++;
  console.log(`  ✓ ${name}`);
};

const HEAD = '# MingDao Harness v0.12.5 发布说明\n\n> 状态：**待发布**（tag `v0.12.5`）\n> 主题：**发布链修复**\n\n---\n\n## 1. 正文\n\n内容。\n';
const REC = {
  state: '已发布',
  commit: 'b4a16dc1234567890abcdef1234567890abcdef1',
  at: '2026-12-20T07:00:00.000Z',
  runner: 'local/darwin/node24',
  by: 'release-manager',
};

// ① 解析旧文案：「待发布」按「候选」读入；保留 tag 后缀。
{
  const st = parseStatus(HEAD);
  assert.ok(st, '应能解析状态行');
  assert.equal(st.state, '候选', '旧「待发布」必须按「候选」读入');
  assert.equal(st.rawState, '待发布');
  assert.equal(st.index, 2, '状态行应定位在第 3 行（索引 2）');
  assert.equal(normalizeState('待发布'), '候选');
  assert.equal(normalizeState(' 已发布 '), '已发布');
  assert.equal(normalizeState('乱写'), null);
  assert.deepEqual(STATES, ['候选', '已发布', '已验证']);
  assert.equal(parseStatus('# 无状态\n正文'), null, '没有状态行应返回 null');
  ok('① parseStatus / normalizeState：待发布→候选、定位行、非法状态返回 null');
}

// ② replaceStatus：只替换加粗状态词，tag/主题/正文逐字保留；缺状态行时在 H1 后插入。
{
  const out = replaceStatus(HEAD, '已发布');
  assert.ok(out.includes('> 状态：**已发布**（tag `v0.12.5`）'), '状态词应替换，tag 后缀必须保留');
  assert.ok(out.includes('> 主题：**发布链修复**'), '状态行之后的内容不得被改动');
  assert.ok(out.includes('## 1. 正文\n\n内容。\n'), '正文必须逐字保留');
  assert.equal(out.replace('**已发布**', '**待发布**'), HEAD, '除状态词外应逐字等价');
  const bare = '# 标题\n\n正文\n';
  const inserted = replaceStatus(bare, '候选');
  assert.ok(inserted.includes('> 状态：**候选**'), '无状态行时应插入一行');
  assert.ok(inserted.startsWith('# 标题\n'), '插入位置应在 H1 之后');
  assert.equal(replaceStatus(HEAD, '不存在的状态'), HEAD, '非法状态应原样返回');
  ok('② replaceStatus：保留 tag/正文，缺状态行时在 H1 后插入');
}

// ③ appendRecord：新建 `## 状态记录` 节，记录可被 parseRecords 原样解析。
{
  const once = appendRecord(HEAD, REC);
  assert.ok(once.includes('## 状态记录'), '第一次追加必须创建状态记录节');
  const recs = parseRecords(once);
  assert.equal(recs.length, 1);
  assert.equal(recs[0].state, '已发布');
  assert.equal(recs[0].commit, REC.commit);
  assert.equal(recs[0].at, REC.at);
  assert.equal(recs[0].runner, REC.runner);
  assert.equal(recs[0].by, REC.by);
  assert.equal(parseRecords(HEAD).length, 0, '没有状态记录节时应返回空数组');
  ok('③ appendRecord / parseRecords：新建节并回读字段一致');
}

// ④ 同状态重跑追加而不覆盖历史（可区分每次结果）；记录在下一个 `##` 前插入，不打乱后续章节。
{
  const once = appendRecord(HEAD, REC);
  const twice = appendRecord(once, { ...REC, state: '已验证', at: '2026-12-21T01:00:00.000Z', by: 'verify-release', note: '四平台一致' });
  const recs = parseRecords(twice);
  assert.equal(recs.length, 2, '两次记录必须都在（追加，不覆盖）');
  assert.equal(recs[0].state, '已发布');
  assert.equal(recs[1].state, '已验证');
  assert.equal(recs[1].note, '四平台一致');
  assert.ok(twice.indexOf('## 状态记录') > twice.indexOf('## 1. 正文'), '状态记录节应追加在文末');
  // 已有后续章节时，新记录插在状态记录节末尾、下一个 `##` 之前。
  const withTail = `${once}\n## 附录\n\n尾部\n`;
  const more = appendRecord(withTail, { ...REC, state: '已验证' });
  assert.ok(more.indexOf('- 2026-12-20T07:00:00.000Z | 状态：已发布') < more.indexOf('## 附录'), '已有记录必须留在状态记录节内');
  assert.ok(more.indexOf('状态：已验证') < more.indexOf('## 附录'), '新记录应插在下一个 ## 之前');
  assert.ok(more.includes('## 附录\n\n尾部\n'), '后续章节必须保留');
  ok('④ 同状态/多次更新追加记录、不覆盖历史、不打乱后续章节');
}

// ⑤ 状态机：候选→已发布→已验证 可前进；不能回退；同状态可重记；空状态可写入。
{
  assert.equal(canTransition('待发布', '已发布'), true, '待发布（候选）→已发布 允许');
  assert.equal(canTransition('已发布', '已验证'), true);
  assert.equal(canTransition('已验证', '已发布'), false, '已验证→已发布 必须拒绝（回退）');
  assert.equal(canTransition('已发布', '候选'), false, '已发布→候选 必须拒绝（回退）');
  assert.equal(canTransition('已发布', '已发布'), true, '同状态重记（重跑）允许');
  assert.equal(canTransition(null, '已发布'), true, '没有状态行时允许写入合法状态');
  assert.equal(canTransition('已发布', '乱写'), false, '非法状态不允许');
  const back = applyTransition(replaceStatus(HEAD, '已验证'), { ...REC, state: '已发布' });
  assert.equal(back.ok, false, 'applyTransition 必须拒绝回退');
  assert.ok(back.reason.includes('回退'), '拒绝原因应说明回退');
  assert.equal(back.markdown, replaceStatus(HEAD, '已验证'), '失败时不得改动 markdown');
  ok('⑤ 状态机：只前进/原地重记，回退被拒绝且不改内容');
}

// ⑥ applyTransition 全链路：候选→已发布 写状态 + 追加记录；已验证→已验证 追加新记录；非法记录拒绝。
{
  const r1 = applyTransition(HEAD, REC);
  assert.equal(r1.ok, true);
  assert.equal(r1.from, '候选');
  assert.equal(r1.to, '已发布');
  assert.ok(r1.markdown.includes('> 状态：**已发布**（tag `v0.12.5`）'));
  assert.equal(parseRecords(r1.markdown).length, 1);
  const r2 = applyTransition(r1.markdown, { ...REC, state: '已验证', at: '2026-12-21T00:00:00.000Z', note: 'verify-release 通过' });
  assert.equal(r2.ok, true);
  assert.equal(r2.from, '已发布');
  assert.equal(parseRecords(r2.markdown).length, 2, '第二次推进必须追加第二条记录');
  const bad = applyTransition(HEAD, { ...REC, commit: 'not-a-sha' });
  assert.equal(bad.ok, false, '非法 commit 必须拒绝');
  assert.equal(bad.markdown, HEAD, '非法记录不得改动 markdown');
  const badAt = applyTransition(HEAD, { ...REC, at: 'not-a-date' });
  assert.equal(badAt.ok, false, '非法时间必须拒绝');
  const badRunner = applyTransition(HEAD, { ...REC, runner: '  ' });
  assert.equal(badRunner.ok, false, '空 runner 必须拒绝');
  assert.equal(normalizeState(badRunner.reason), null);
  ok('⑥ applyTransition：写状态+追加记录；非法 commit/时间/runner 均拒绝且不改内容');
}

// ⑦ validateRecord / formatRecord：必填字段与格式。
{
  assert.deepEqual(validateRecord(REC), [], '合法记录不应有问题');
  assert.ok(validateRecord({ ...REC, commit: 'abc' }).some((p) => p.includes('commit')), '过短 commit 必须报错');
  assert.ok(validateRecord({ ...REC, commit: 'x'.repeat(41) }).some((p) => p.includes('commit')), '过长 commit 必须报错');
  assert.ok(validateRecord({ ...REC, at: '' }).some((p) => p.includes('at')), '空 at 必须报错');
  assert.ok(validateRecord({ ...REC, runner: '' }).some((p) => p.includes('runner')), '空 runner 必须报错');
  assert.ok(validateRecord({ ...REC, by: '' }).some((p) => p.includes('by')), '空 by 必须报错');
  assert.ok(validateRecord({ ...REC, state: '待发布' }).length === 0, '旧「待发布」在记录里归一为候选后合法');
  const line = formatRecord(REC);
  assert.ok(line.startsWith('- 2026-12-20T07:00:00.000Z | 状态：已发布 | commit：b4a16dc'), '记录行格式应稳定');
  assert.ok(line.includes('| runner：local/darwin/node24 | by：release-manager'));
  assert.throws(() => formatRecord({ ...REC, commit: 'zz' }), /非法状态记录/, 'formatRecord 对非法记录应抛错');
  ok('⑦ validateRecord / formatRecord：commit/at/runner/by 边界与行格式');
}

// ⑧ CLI dry-run：不写文件、JSON 输出 ok；CLI 拒绝回退（exit 1）。
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-release-state-'));
  try {
    const file = path.join(dir, 'RELEASE-NOTES-9.9.9.md');
    fs.writeFileSync(file, '# v9.9.9\n\n> 状态：**已发布**（tag `v9.9.9`）\n');
    const script = path.join(root, 'scripts', 'release-state.mjs');
    const before = fs.readFileSync(file, 'utf8');
    const dry = spawnSync(process.execPath, [script, '9.9.9', '--file', file, '--state', '已验证', '--commit', 'abcdef1234567', '--by', 'ci', '--runner', 'ubuntu-latest/node22', '--at', '2026-12-20T07:00:00.000Z', '--dry-run', '--json'], { encoding: 'utf8' });
    assert.equal(dry.status, 0, `dry-run 应 exit 0：${dry.stderr}`);
    const out = JSON.parse(dry.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.from, '已发布');
    assert.equal(out.to, '已验证');
    assert.equal(out.dryRun, true);
    assert.equal(fs.readFileSync(file, 'utf8'), before, '--dry-run 不得写文件');
    const back = spawnSync(process.execPath, [script, '9.9.9', '--file', file, '--state', '候选', '--commit', 'abcdef1234567', '--by', 'ci', '--runner', 'test'], { encoding: 'utf8' });
    assert.notEqual(back.status, 0, 'CLI 必须拒绝状态回退（非零退出）');
    assert.equal(fs.readFileSync(file, 'utf8'), before, '回退被拒时不得写文件');
    // 真实推进：写状态 + 追加记录。
    const go = spawnSync(process.execPath, [script, '9.9.9', '--file', file, '--state', '已验证', '--commit', 'abcdef1234567', '--by', 'ci', '--runner', 'ubuntu-latest/node22', '--at', '2026-12-20T07:00:00.000Z'], { encoding: 'utf8' });
    assert.equal(go.status, 0, `真实更新应 exit 0：${go.stderr}`);
    const after = fs.readFileSync(file, 'utf8');
    assert.ok(after.includes('> 状态：**已验证**'));
    assert.equal(parseRecords(after).length, 1);
    // --show（无 --state）输出当前状态。
    const show = spawnSync(process.execPath, [script, '9.9.9', '--file', file, '--json'], { encoding: 'utf8' });
    assert.equal(show.status, 0);
    assert.equal(JSON.parse(show.stdout).state, '已验证');
    const args = parseCliArgs(['0.12.6', '--state', '已发布', '--by', 'me', '--dry-run']);
    assert.equal(args.version, '0.12.6');
    assert.equal(args.state, '已发布');
    assert.equal(args.by, 'me');
    assert.equal(args.dryRun, true);
    ok('⑧ CLI：dry-run 不写盘、拒绝回退非零退出、真实更新写状态+记录、--show 可读');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`\nrelease-state：${passed} 组全部通过`);
