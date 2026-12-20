// 变异判定自测（v0.12.6，审计 M-11）。
//
// 钉住 `test/mutate/lib.mjs` 的 judgeMutation 纯函数：
//   · 关键词命中 + 退出非 0 + 基线绿 → 抓到；
//   · 非关键词但同一套件先撞的其它断言（退出非 0、基线绿）→ 也算抓到（via=assertion / nonzero）；
//   · **未变异基线不绿 → 本次结果无效**（baseline-red，避免"套件本来就红"的假阳性）；
//   · 平台能力跳过 → skipped，**不计入抓到**；与基线相同的跳过标记不得被当成通过；
//   · 退出 0 即使输出含 expect 关键词 → 逃逸（旧逻辑会因关键词误判）。
//
// 另做一次真实集成：用 makeMutator 在临时树上跑「变异命中关键词」「变异不命中关键词但套件失败」
// 「平台跳过（skipWhen）」三条，核对 results 的 skipped/ok 字段与 report() 文案。
//
// 用法：node test/mutate-judge.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { judgeMutation, countSkipMarkers, SKIP_MARKER_RE } from './mutate/lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let passed = 0;
const ok = (name) => {
  passed++;
  console.log(`  ✓ ${name}`);
};
const GREEN = { status: 0, output: 'all 12 tests passed' };
const FAIL_KW = { status: 1, output: 'AssertionError: 期望 400 但得到 200\n    at test/foo.js:10' };
const FAIL_OTHER = { status: 1, output: 'AssertionError [ERR_ASSERTION]: E5a 锁必须先拿到\n    at test/foo.js:406' };

// ① 关键词命中 + 退出非 0 + 基线绿 → caught / keyword。
{
  const v = judgeMutation({ status: 1, output: 'AssertionError: keep 负数 必须 400', expect: ['keep 负数 必须 400'], baseline: GREEN });
  assert.equal(v.ok, true, '关键词命中且基线绿应算抓到');
  assert.equal(v.outcome, 'caught');
  assert.equal(v.via, 'keyword');
  assert.equal(v.skipped, false);
  assert.equal(v.baselineOk, true);
  ok('① 关键词命中 + 退出非 0 + 基线绿 → caught(via=keyword)');
}

// ② 未命中 expect 关键词，但同一套件先撞了别的断言（基线绿）→ 仍算抓到（via=assertion）。
{
  const v = judgeMutation({ status: 1, output: 'AssertionError [ERR_ASSERTION]: E5a 锁必须先拿到', expect: ['E5b 的期望文案'], baseline: GREEN });
  assert.equal(v.ok, true, '同一套件先撞的其它断言也算抓到（不再因关键词失配记逃逸）');
  assert.equal(v.via, 'assertion');
  assert.equal(v.skipped, false);
  ok('② 关键词失配但同一套件断言失败 + 基线绿 → caught(via=assertion)');
}

// ③ 退出非 0、无断言字样、基线绿 → 仍抓到（via=nonzero；基线绿证明失败由变异引入）。
{
  const v = judgeMutation({ status: 1, output: 'TypeError: Cannot read properties of undefined', expect: ['nope'], baseline: GREEN });
  assert.equal(v.ok, true);
  assert.equal(v.via, 'nonzero');
  ok('③ 退出非 0 + 无断言字样 + 基线绿 → caught(via=nonzero)');
}

// ④ 退出 0：即使输出含 expect 关键词，也是逃逸（旧逻辑的关键词误判回归）。
{
  const v = judgeMutation({ status: 0, output: 'all passed; keep 负数 必须 400 mentioned in a log', expect: ['keep 负数 必须 400'], baseline: GREEN });
  assert.equal(v.ok, false, '退出 0 不得因输出含关键词就被算抓到');
  assert.equal(v.outcome, 'escaped');
  assert.equal(v.skipped, false);
  ok('④ 退出 0 + 输出含关键词 → escaped（关键词不能替代非零退出）');
}

// ⑤ 平台跳过：退出 0 且输出新增跳过标记 → skipped，不计抓到；退出非 0 时仍按抓到处理。
{
  const skipOut = '  ℹ F1-13 跳过符号链接子用例：本机不支持创建符号链接（EPERM）\n  ℹ 已跳过：本机不支持符号链接 —— W12 read 经符号链接越界\n  12 项通过';
  const v = judgeMutation({ status: 0, output: skipOut, expect: ['W12：符号链接必须拒绝'], baseline: GREEN });
  assert.equal(v.ok, false, '平台跳过不得计入抓到');
  assert.equal(v.outcome, 'skipped');
  assert.equal(v.skipped, true);
  assert.equal(v.baselineOk, true);
  const caught = judgeMutation({ status: 1, output: `AssertionError: W12 必须拒绝\n${skipOut}`, expect: ['W12 必须拒绝'], baseline: GREEN });
  assert.equal(caught.ok, true, '退出非 0 时即使有跳过标记也应按抓到处理');
  assert.equal(caught.skipped, false);
  ok('⑤ 退出 0 + 新增跳过标记 → skipped（不计抓到）；退出非 0 → caught');
}

// ⑥ 与基线相同的跳过标记（套件本来就跳过某个无关子用例）→ 不得算 skipped，仍是逃逸。
{
  const skipOut = '  ⚠ 已跳过：本机沙箱不可用（需 Linux + bubblewrap）——C-02b 反例\n  12 项通过';
  const v = judgeMutation({ status: 0, output: skipOut, expect: ['某断言'], baseline: { status: 0, output: skipOut } });
  assert.equal(v.ok, false);
  assert.equal(v.outcome, 'escaped', '基线里本来就有的跳过不能把一次真实逃逸洗成 skipped');
  assert.equal(v.skipped, false);
  ok('⑥ 跳过标记与基线相同 → 仍 escaped（跳过必须基线新增或批次显式 skipWhen）');
}

// ⑦ skipWhen：批次显式声明本机不可观测 → skipped，不计抓到、不算逃逸。
{
  const v = judgeMutation({ status: 0, output: 'all passed', expect: ['x'], baseline: GREEN, skipWhen: true });
  assert.equal(v.ok, false, 'skipWhen 跳过不得计入抓到（ok 必须为 false）');
  assert.equal(v.skipped, true);
  assert.equal(v.outcome, 'skipped');
  assert.equal(v.via, 'skipWhen');
  ok('⑦ skipWhen=true → skipped（显式计数，不计抓到）');
}

// ⑧ 未变异基线不绿 → baseline-red：既不算抓到也不算跳过，避免"套件本来就红"的假阳性。
{
  const v = judgeMutation({ status: 1, output: 'AssertionError: E5b 期望文案', expect: ['E5b 期望文案'], baseline: { status: 1, output: 'AssertionError: E5a 已红' } });
  assert.equal(v.ok, false, '基线红时不得把失败归功于变异');
  assert.equal(v.outcome, 'baseline-red');
  assert.equal(v.skipped, false);
  assert.equal(v.baselineOk, false);
  assert.ok(String(v.why).includes('基线'), 'why 应说明基线不绿');
  ok('⑧ 未变异基线不绿 → baseline-red（结果无效，不算抓到）');
}

// ⑨ 拿不到基线（run 不经过 suite/section）：退回关键词判据并标注 baselineOk=null。
{
  const hit = judgeMutation({ status: 1, output: 'AssertionError: X', expect: ['X'], baseline: null });
  assert.equal(hit.ok, true);
  assert.equal(hit.via, 'keyword');
  assert.equal(hit.baselineOk, null);
  const miss = judgeMutation({ status: 1, output: 'AssertionError: X', expect: ['Y'], baseline: null });
  assert.equal(miss.ok, false, '无基线且关键词不中时不得算抓到');
  assert.equal(miss.outcome, 'escaped');
  ok('⑨ 无基线：仅关键词命中算抓到（baselineOk=null），否则逃逸');
}

// ⑩ 跳过标记识别：只认显式跳过文案，不误伤普通 "skipped" 断言/字段名。
{
  assert.ok(SKIP_MARKER_RE.test('  ℹ 已跳过：本机不支持符号链接 —— W12 read 经符号链接越界'));
  assert.ok(SKIP_MARKER_RE.test('  ⚠ 跳过：E4 的 mode 位断言（真 Windows 上 chmod 不改变 stat.mode）'));
  assert.ok(SKIP_MARKER_RE.test('  ℹ W11 withinRoot：…（软链子项已跳过）'));
  assert.equal(countSkipMarkers('read.skipped === 0 断言通过；未知 type 仍按旧策略跳过并计入 skipped'), 0, '"skipped" 字段/普通文案不是平台跳过标记');
  ok('⑩ SKIP_MARKER_RE：识别显式跳过文案，不误伤 skipped 字段/断言');
}

// ⑪ 真实集成（临时树）：makeMutator 的基线/skipWhen/非关键词失败判定与 report 文案。
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-mutate-judge-'));
  try {
    fs.mkdirSync(path.join(tmp, 'test', 'mutate'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
    // v0.12.6：临时树也要有 `"type":"module"`——夹具里的 `test/demo-*.js` 用 ESM 语法；
    // 真仓库根有 package.json，临时树没有 → Node 18（无自动模块语法探测）会报
    // "Cannot use import statement outside a module"，未变异基线/变异套件一律 exit 1
    // （CI ubuntu-latest / node 18 实测：抓到 0/4，三条 baseline-red）。
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type: 'module' }) + '\n');
    for (const f of ['lib.mjs', 'check.mjs']) fs.copyFileSync(path.join(here, 'mutate', f), path.join(tmp, 'test', 'mutate', f));
    fs.writeFileSync(path.join(tmp, 'src', 'demo.js'), 'export const MODE = "ORIGINAL";\n');
    // 套件：MODE !== ORIGINAL 时先撞 E5a（非 expect 关键词），命中 E5a 后不再走到 expect 的文案。
    fs.writeFileSync(
      path.join(tmp, 'test', 'demo-other.js'),
      [
        "import assert from 'node:assert/strict';",
        "import { MODE } from '../src/demo.js';",
        "try {",
        "  assert.equal(MODE, 'ORIGINAL', 'E5a 先撞的其它断言');",
        "  console.log('all pass');",
        "} catch (e) {",
        "  console.error(String(e && e.stack || e));",
        "  process.exit(1);",
        "}",
        '',
      ].join('\n')
    );
    // 套件：MODE !== ORIGINAL 时退出 0 并打印平台跳过文案（模拟能力跳过）。
    fs.writeFileSync(
      path.join(tmp, 'test', 'demo-skip.js'),
      [
        "import { MODE } from '../src/demo.js';",
        "if (MODE !== 'ORIGINAL') { console.log('  ℹ 已跳过：本机不支持符号链接 —— W12 read 经符号链接越界'); } else { console.log('  ℹ 已跳过：本机不支持符号链接 —— W12 read 经符号链接越界'); }",
        "console.log('all pass');",
        '',
      ].join('\n')
    );
    // 套件：常态红（基线不绿）。
    fs.writeFileSync(path.join(tmp, 'test', 'demo-red.js'), "console.error('AssertionError: 基线就红');\nexit(1);\n");
    // 批脚本：① 命中关键词 ② 非关键词失败 ③ skipWhen ④ 基线红
    fs.writeFileSync(
      path.join(tmp, 'test', 'mutate', 'batch-99-judge.mjs'),
      [
        "import { makeMutator } from './lib.mjs';",
        'const M = makeMutator({ quiet: true });',
        'const DEMO = () => M.suite(\'test/demo-other.js\');',
        'M.mutate({ name: \'① 关键词命中\', file: \'src/demo.js\', from: \'ORIGINAL\', to: \'MUTATED\', expect: [\'E5a 先撞的其它断言\'], run: DEMO });',
        'M.mutate({ name: \'② 关键词失配但套件先红\', file: \'src/demo.js\', from: \'ORIGINAL\', to: \'MUTATED\', expect: [\'不存在的关键词\'], run: DEMO });',
        'M.mutate({ name: \'③ 平台跳过 skipWhen\', file: \'src/demo.js\', from: \'ORIGINAL\', to: \'MUTATED\', expect: [\'x\'], skipWhen: true, run: DEMO });',
        'M.mutate({ name: \'④ 基线红\', file: \'src/demo.js\', from: \'ORIGINAL\', to: \'MUTATED\', expect: [\'AssertionError\'], run: () => M.suite(\'test/demo-red.js\') });',
        'const ok = M.report();',
        'process.exit(ok ? 0 : 1);',
        '',
      ].join('\n')
    );
    const r = spawnSync(process.execPath, ['test/mutate/batch-99-judge.mjs'], {
      cwd: tmp,
      encoding: 'utf8',
      env: { ...process.env, MINGDAO_MUTATE_LOCK_DIR: path.join(tmp, 'lock') },
    });
    const out = `${r.stdout}\n${r.stderr}`;
    assert.notEqual(r.status, 0, `基线红应让批次非零退出；输出：${out}`);
    assert.match(out, /抓到 2\/4（跳过 1，逃逸 1）/, 'report 必须分列抓到/跳过/逃逸，且跳过不计入抓到');
    assert.match(out, /⏭ 跳过 1 条/, '报告必须单列跳过条目');
    assert.match(out, /④ 基线红/, '基线红的条目必须出现在逃逸/无效清单中');
    assert.ok(!/① 关键词命中.*跳过|② 关键词失配.*跳过/.test(out), '命中的条目不得被计为跳过');
    assert.equal(fs.readFileSync(path.join(tmp, 'src', 'demo.js'), 'utf8'), 'export const MODE = "ORIGINAL";\n', '跑完必须还原被变异文件');
    ok('⑪ 集成：抓到 2/4、跳过 1、基线红 1；report 分列且还原文件');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

console.log(`\nmutate-judge：${passed} 组全部通过`);
