// 发布状态与验证记录（v0.12.6，审计 M-10 / MDH-L-004 轻量版）。
//
// 现状：`RELEASE-NOTES-<ver>.md` 顶部写着「状态：**待发布**」，发完以后没人改（M-10 点名）。
// 这个脚本把状态行与「状态记录」变成可以一条命令更新、可被测试钉住的东西：
//
//   · 状态机：候选 → 已发布 → 已验证（只能前进或原地重记；旧文案「待发布」按「候选」读入）；
//   · 每次更新在 `## 状态记录` 下追加一条记录：时间 | 状态 | commit | runner | by | note；
//     同状态重跑会追加新记录（可区分每次结果），不会覆盖历史；
//   · `verify-release.mjs` 四平台校验成功时会调用本脚本把状态推进到「已验证」并写上本次 commit；
//   · 纯函数（parseStatus/replaceStatus/parseRecords/appendRecord/canTransition/applyTransition）
//     导出给 test/release-state.js 直接断言；文件读写只在 CLI 薄层。
//
// 用法：
//   node scripts/release-state.mjs 0.12.5                       # 显示当前状态与记录
//   node scripts/release-state.mjs 0.12.5 --state 已发布 \
//        --by github-actions --runner ubuntu-latest/node22      # 更新状态并追加记录
//   node scripts/release-state.mjs 0.12.5 --state 已验证 --note "verify-release 通过"
//   node scripts/release-state.mjs 0.12.5 --state 已发布 --dry-run --json
//   --commit <sha>  --at <ISO>  --file <path>  --no-append
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');

export const STATES = Object.freeze(['候选', '已发布', '已验证']);
export const LEGACY_STATES = Object.freeze({ 待发布: '候选', 已发布: '已发布', 已验证: '已验证', 候选: '候选' });
export const RECORDS_HEADING = '## 状态记录';
const ORDER = { 候选: 0, 已发布: 1, 已验证: 2 };

/** 统一状态名；不认识返回 null。旧「待发布」→「候选」。 */
export function normalizeState(value) {
  const s = String(value ?? '').trim().replace(/^\*+|\*+$/g, '').trim();
  return Object.prototype.hasOwnProperty.call(LEGACY_STATES, s) ? LEGACY_STATES[s] : null;
}

/**
 * 读状态行：第一行形如 `> 状态：**待发布**（tag `v0.12.5`）` 的引用块。
 * 只做行级解析（不依赖整篇正则）；找不到返回 null。
 * @returns {{state:string, legacy:string, rawState:string, line:string, index:number}|null}
 */
export function parseStatus(markdown) {
  const lines = String(markdown ?? '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith('> 状态：')) continue;
    const bold = /\*\*([^*]+)\*\*/.exec(line.slice('> 状态：'.length));
    const rawState = (bold ? bold[1] : line.slice('> 状态：'.length).trim()).trim();
    const state = normalizeState(rawState);
    if (!state) continue;
    return { state, legacy: rawState, rawState, line, index: i };
  }
  return null;
}

/**
 * 把状态行替换成 `state`（保留 tag/后续说明）。找不到状态行时在 H1 后插入一行。
 * @returns {string} 新 markdown；state 非法时返回原文（调用方应先用 normalizeState 校验）
 */
export function replaceStatus(markdown, state) {
  const next = normalizeState(state);
  if (!next) return String(markdown ?? '');
  const text = String(markdown ?? '');
  const lines = text.split('\n');
  const cur = parseStatus(text);
  if (cur) {
    lines[cur.index] = cur.line.replace(/\*\*([^*]+)\*\*/, `**${next}**`);
    return lines.join('\n');
  }
  // 没有状态行：插在 H1 之后（空一行），保持其余内容字节不变。
  const h1 = lines.findIndex((l) => l.startsWith('# '));
  const at = h1 >= 0 ? h1 + 1 : 0;
  lines.splice(at, 0, '', `> 状态：**${next}**`);
  return lines.join('\n');
}

/** 合法记录：state + commit(7–40 hex) + at(可解析 ISO) + runner + by。返回问题数组。 */
export function validateRecord(record) {
  const problems = [];
  if (!record || typeof record !== 'object') return ['记录必须是对象'];
  const state = normalizeState(record.state);
  if (!state) problems.push(`state 只能是 ${STATES.join(' / ')}，收到 ${JSON.stringify(record.state)}`);
  if (!/^[0-9a-f]{7,40}$/i.test(String(record.commit || ''))) problems.push('commit 必须是 7–40 位十六进制 SHA');
  if (!record.at || Number.isNaN(Date.parse(String(record.at)))) problems.push('at 必须是可解析的 ISO 时间');
  if (!String(record.runner || '').trim()) problems.push('runner 不能为空（例如 ubuntu-latest / node22 或本地标识）');
  if (!String(record.by || '').trim()) problems.push('by 不能为空（操作人或流水线标识）');
  return problems;
}

/** 一行记录：`- 2026-… | 状态：已发布 | commit：abc1234 | runner：… | by：… | note：…` */
export function formatRecord(record) {
  const problems = validateRecord(record);
  if (problems.length) throw new Error(`非法状态记录：${problems.join('；')}`);
  const state = normalizeState(record.state);
  const parts = [
    String(record.at),
    `状态：${state}`,
    `commit：${record.commit}`,
    `runner：${String(record.runner).replace(/\s+/g, ' ').trim()}`,
    `by：${String(record.by).replace(/\s+/g, ' ').trim()}`,
  ];
  if (record.note) parts.push(`note：${String(record.note).replace(/\s+/g, ' ').trim()}`);
  return `- ${parts.join(' | ')}`;
}

/**
 * 解析 `## 状态记录` 下的记录行。字段以 ` | ` 分隔、键为「状态/commit/runner/by/note」。
 * @returns {{state:string, commit:string, at:string, runner:string, by:string, note?:string, raw:string}[]}
 */
export function parseRecords(markdown) {
  const lines = String(markdown ?? '').split('\n');
  const start = lines.findIndex((l) => l.trim() === RECORDS_HEADING);
  if (start < 0) return [];
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^##\s/.test(line)) break;
    if (!line.startsWith('- ')) continue;
    const fields = {};
    for (const part of line.slice(2).split(' | ')) {
      // 时间戳里也有 `:`（2026-12-20T07:00:00Z），所以键不能以数字开头——否则会把时间拆成键/值。
      const m = /^([^\d：:][^：:]*)[：:](.*)$/.exec(part.trim());
      if (m) fields[m[1].trim()] = m[2].trim();
      else if (!fields.at) fields.at = part.trim();
    }
    out.push({
      state: normalizeState(fields['状态']) || fields['状态'] || '',
      at: fields.at || '',
      commit: fields['commit'] || '',
      runner: fields['runner'] || '',
      by: fields['by'] || '',
      ...(fields['note'] ? { note: fields['note'] } : {}),
      raw: line,
    });
  }
  return out;
}

/** 在 `## 状态记录` 末尾追加一条记录；没有该节时在文末新建。 */
export function appendRecord(markdown, record) {
  const line = formatRecord(record);
  const text = String(markdown ?? '');
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trim() === RECORDS_HEADING);
  if (start < 0) {
    const trimmed = text.replace(/\n+$/, '');
    return `${trimmed}\n\n${RECORDS_HEADING}\n\n${line}\n`;
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) {
      end = i;
      break;
    }
  }
  // 找到该节最后一条记录/非空行之后插入。
  let insertAt = end;
  while (insertAt > start + 1 && lines[insertAt - 1].trim() === '') insertAt--;
  lines.splice(insertAt, 0, line);
  return lines.join('\n');
}

/** 状态机：只允许前进（候选→已发布→已验证）或原地重记；旧「待发布」等同候选。 */
export function canTransition(from, to) {
  const a = normalizeState(from);
  const b = normalizeState(to);
  if (!b) return false;
  if (!a) return true; // 没有状态行/无法识别：允许写入一个合法状态
  return ORDER[b] >= ORDER[a];
}

/**
 * 应用一次状态变更（纯函数）。失败时不改内容，返回 {ok:false, reason}。
 * @param {string} markdown
 * @param {{state:string, commit:string, at:string, runner:string, by:string, note?:string, append?:boolean}} record
 */
export function applyTransition(markdown, record) {
  const to = normalizeState(record?.state);
  if (!to) return { ok: false, reason: `未知状态 ${JSON.stringify(record?.state)}（合法：${STATES.join(' / ')}）`, markdown: String(markdown ?? '') };
  const problems = validateRecord({ ...record, state: to });
  if (problems.length) return { ok: false, reason: problems.join('；'), markdown: String(markdown ?? '') };
  const cur = parseStatus(markdown);
  const from = cur ? cur.state : null;
  if (!canTransition(from, to)) {
    return { ok: false, reason: `状态不能回退：${from} → ${to}（状态机只允许 候选 → 已发布 → 已验证）`, markdown: String(markdown ?? '') };
  }
  const normalized = { ...record, state: to };
  let next = replaceStatus(markdown, to);
  if (record.append !== false) next = appendRecord(next, normalized);
  return { ok: true, from: from || '（无状态行）', to, markdown: next };
}

// ---------------------------------------------------------------------------
// CLI（薄 I/O）
// ---------------------------------------------------------------------------

export function parseCliArgs(argv) {
  const readValue = (flag, fallback) => {
    const eq = argv.find((a) => a.startsWith(`${flag}=`));
    if (eq) return eq.slice(flag.length + 1);
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
  };
  const positional = argv.filter((a, i) => !a.startsWith('-') && !(i > 0 && argv[i - 1].startsWith('--') && !argv[i - 1].includes('=')));
  return {
    version: positional[0] || '',
    state: readValue('--state', ''),
    by: readValue('--by', process.env.GITHUB_ACTOR || ''),
    runner: readValue('--runner', ''),
    commit: readValue('--commit', ''),
    at: readValue('--at', ''),
    note: readValue('--note', ''),
    file: readValue('--file', ''),
    dryRun: argv.includes('--dry-run'),
    json: argv.includes('--json'),
    noAppend: argv.includes('--no-append'),
    help: argv.includes('--help') || argv.includes('-h'),
  };
}

function defaultRunner() {
  if (process.env.GITHUB_ACTIONS === 'true') return `github-actions/${process.env.RUNNER_OS || process.platform}/node${process.versions.node.split('.')[0]}`;
  return `local/${process.platform}/node${process.versions.node.split('.')[0]}`;
}

function defaultBy() {
  try {
    return os.userInfo().username || 'unknown';
  } catch {
    return 'unknown';
  }
}

function defaultCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('用法：node scripts/release-state.mjs <version> [--state 候选|已发布|已验证] [--by who] [--runner runner] [--commit sha] [--at ISO] [--note text] [--dry-run] [--json] [--no-append]');
    return;
  }
  if (!opts.version) {
    console.error('✗ 缺少版本号（例如 0.12.6）');
    process.exit(1);
  }
  const file = path.resolve(opts.file || path.join(repoRoot, `RELEASE-NOTES-${opts.version}.md`));
  if (!fs.existsSync(file)) {
    console.error(`✗ 找不到发布说明：${path.relative(repoRoot, file)}`);
    process.exit(1);
  }
  const markdown = fs.readFileSync(file, 'utf8');
  const current = parseStatus(markdown);
  if (!opts.state) {
    const out = {
      version: opts.version,
      file: path.relative(repoRoot, file),
      state: current?.state || null,
      rawStatus: current?.rawState || null,
      records: parseRecords(markdown),
    };
    if (opts.json) console.log(JSON.stringify(out, null, 2));
    else {
      console.log(`版本 ${opts.version}：${out.state || '（无状态行）'}${current && current.rawState !== current.state ? `（原文：${current.rawState}）` : ''}`);
      if (out.records.length) {
        console.log(`状态记录 ${out.records.length} 条：`);
        for (const r of out.records) console.log(`  ${r.at} | ${r.state} | ${r.commit} | ${r.runner} | ${r.by}${r.note ? ` | ${r.note}` : ''}`);
      } else console.log('（尚无状态记录）');
    }
    return;
  }
  const record = {
    state: opts.state,
    commit: opts.commit || defaultCommit(),
    at: opts.at || new Date().toISOString(),
    runner: opts.runner || defaultRunner(),
    by: opts.by || defaultBy(),
    ...(opts.note ? { note: opts.note } : {}),
    append: !opts.noAppend,
  };
  const result = applyTransition(markdown, record);
  if (!result.ok) {
    console.error(`✗ 未更新 ${path.relative(repoRoot, file)}：${result.reason}`);
    process.exit(1);
  }
  if (opts.json) console.log(JSON.stringify({ version: opts.version, ok: true, from: result.from, to: result.to, record, changed: result.markdown !== markdown, dryRun: opts.dryRun }, null, 2));
  else console.log(`${opts.dryRun ? '（dry-run）' : ''}✓ RELEASE-NOTES-${opts.version}.md 状态：${result.from} → ${result.to}（commit ${record.commit.slice(0, 12)}，${record.runner}，by ${record.by}）`);
  if (!opts.dryRun) fs.writeFileSync(file, result.markdown);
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
    console.error(`✗ release-state 失败：${String(e?.stack || e)}`);
    process.exit(1);
  }
}
