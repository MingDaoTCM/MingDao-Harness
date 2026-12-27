// v0.13.2（审计报告1 M-15）：发布门禁机器化 —— 「tag 树 = main」断言的行为级回归。
//
// 背景：ci.yml 以「tag 树 = 已在 main 通过 CI 的树」为由取消 tag 全量 CI（ci.yml:8-14），
// 但工作流里从来没有对应断言；desktop.yml 的旧 tag 门禁只校验 tag == v${package.version}
// → 推一个**不在 main 上**的提交打 tag 也能发桌面版；main 后来改了 src/test/packs/scripts，
// 旧 tag 也照样能发。现在 desktop.yml 的 test job（publish needs 它）在 tag==version 之后
// 加了一步「断言 tag 树 = main」：
//   ① fetch origin main；② tag commit 必须是 origin/main 的祖先；
//   ③ src/test/packs/scripts 在 origin/main 与 tag 之间零差异。
//
// 本套件做两件事：
//   ① 源码绊线：这一步在 test job 里、在 run-all/publish 门禁链上、checkout 有 fetch-depth: 0；
//   ② 行为级：把 YAML 里那段 shell 原样抽出来，在临时 git 仓库里跑 5 个场景（tag=main / 仅文档前进 /
//      src 前进 / tag 不在 main / tag=main tip）→ 必须该过过、该红红。
//
// 运行：node test/release-gates-0.13.2.js
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const yml = fs.readFileSync(path.join(root, '.github', 'workflows', 'desktop.yml'), 'utf8');

let passed = 0;
const ok = (/** @type {string} */ name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

/** 切出某个 job 的 YAML 片段（2 空格缩进的 job 名 → 下一个同级 job）。 */
function job(name) {
  const m = new RegExp(`^  ${name}:\\s*$`, 'm').exec(yml);
  assert.ok(m, `（前置）desktop.yml 必须仍有 ${name} job`);
  const rest = yml.slice(m.index + m[0].length);
  const next = /^  [A-Za-z][\w-]*:\s*$/m.exec(rest);
  return rest.slice(0, next ? next.index : rest.length);
}

const testJob = job('test');
const mutateJob = job('mutate');
const publishJob = job('publish');

const GATE_NAME = '断言 tag 树 = main（tag 在 main 上 + 发布路径零差异）';

/** 从 YAML 里抽出某一步的 `run: |` 脚本正文（去掉 10 空格缩进）。 */
function stepRun(yamlText, stepName) {
  const start = yamlText.indexOf(`      - name: ${stepName}`);
  if (start < 0) return '';
  const runHead = '        run: |\n';
  const runIdx = yamlText.indexOf(runHead, start);
  if (runIdx < 0) return '';
  const body = [];
  for (const line of yamlText.slice(runIdx + runHead.length).split('\n')) {
    if (line.trim() === '') {
      body.push('');
      continue;
    }
    if (!line.startsWith('          ')) break;
    body.push(line.slice(10));
  }
  return body.join('\n').trim() + '\n';
}

// ① 源码绊线：门禁在 test job、在 publish 依赖链上、失败必须 exit 1。
{
  assert.ok(testJob.includes(`- name: ${GATE_NAME}`), 'test job 必须有「断言 tag 树 = main」这一步');
  assert.equal(mutateJob.includes(GATE_NAME), false, '门禁不该放 mutate job（那是纯变异矩阵）');
  assert.equal(publishJob.includes(GATE_NAME), false, '门禁不该放 publish job（要赶在发布前，test job 失败 → publish 不跑）');
  assert.match(publishJob, /needs:\s*\[build,\s*test,\s*mutate\]/, 'publish 必须仍 needs [build, test, mutate]（门禁红 → 不发布）');

  // 顺序：tag==version → tag 树=main → 依赖审计 → preflight/smoke/strict → doc-lint → run-all。
  const idxVersion = testJob.indexOf('校验 tag 与版本一致');
  const idxGate = testJob.indexOf(GATE_NAME);
  const idxAudit = testJob.indexOf('桌面依赖审计门禁');
  const idxPreflight = testJob.indexOf('发布前门禁（preflight + 冒烟 + strict 棘轮）');
  const idxDoc = testJob.indexOf('文档守卫（doc-lint）');
  const idxRunAll = testJob.indexOf('全量测试套件（run-all，与 ci.yml 同口径）');
  assert.ok(idxVersion >= 0 && idxGate > idxVersion, 'tag 树=main 必须排在校验 tag==version 之后');
  assert.ok(idxAudit > idxGate && idxPreflight > idxAudit && idxDoc > idxPreflight && idxRunAll > idxDoc, '门禁顺序：tag 树=main → 依赖审计 → preflight/smoke/strict → doc-lint → run-all');

  // 必须真的 fetch origin main 并做两条断言；只打印不算门禁。
  assert.ok(testJob.includes('git fetch --no-tags origin main'), '必须 fetch origin main（不能拿打包机本地 main 当依据）');
  assert.ok(testJob.includes('git merge-base --is-ancestor "$TAG_SHA" origin/main'), '必须断言 tag commit 是 origin/main 的祖先（tag 在 main 上）');
  assert.ok(testJob.includes('git diff --exit-code origin/main.."$TAG_SHA" -- src test packs scripts'), '必须断言 src/test/packs/scripts 在 origin/main 与 tag 之间零差异');
  assert.equal(testJob.includes('git diff --exit-code origin/main.."$TAG_SHA" -- src test packs\n'), false, '路径必须含 scripts（审计 M-15 的发布路径全集）');
  const gateRun = stepRun(testJob, GATE_NAME);
  assert.ok(gateRun.includes('set -euo pipefail'), '门禁脚本必须 set -euo pipefail（失败关闭）');
  assert.equal((gateRun.match(/exit 1/g) || []).length >= 2, true, '两条断言失败都必须 exit 1（不只是打印 ::error）');
  assert.ok(gateRun.includes('::error title=tag 不在 main 上::'), 'tag 不在 main 时必须打 ::error 注解');
  assert.ok(gateRun.includes('::error title=tag 树与 main 不一致::'), 'tag 树与 main 不一致时必须打 ::error 注解');

  // fetch-depth: 0 只在 test job 的 checkout 上（浅克隆没有共同祖先 → 断言会假失败）。
  assert.match(testJob, /- uses: actions\/checkout@[\w-]+ # v4\.4\.0\n        with:\n          # [^\n]*\n          # [^\n]*\n          fetch-depth: 0/, 'test job 的 checkout 必须设 fetch-depth: 0（merge-base/diff 需要完整历史）');
  assert.equal(/fetch-depth: 0/.test(job('build')), false, 'build job 不需要 fetch-depth: 0');
  assert.equal(/fetch-depth: 0/.test(mutateJob), false, 'mutate job 不需要 fetch-depth: 0');
  assert.equal(/fetch-depth: 0/.test(publishJob), false, 'publish job 不需要 fetch-depth: 0');

  // 原有门禁步骤一个都不能丢。
  for (const keep of ['校验 tag 与版本一致', '桌面依赖审计门禁', '发布前门禁（preflight + 冒烟 + strict 棘轮）', '文档守卫（doc-lint）', '全量测试套件（run-all，与 ci.yml 同口径）']) {
    assert.ok(testJob.includes(keep), `原有 tag 门禁步骤不得丢失：${keep}`);
  }
  ok('① desktop.yml 源码绊线：test job 新增 tag 树=main（fetch origin main + ancestor + 发布路径零差异 + exit 1）；fetch-depth: 0 仅 test job；原有门禁全在、publish needs 不变');
}

// ② 行为级：把 YAML 里那段 shell 原样抽出来，在临时 git 仓库里跑 5 个场景。
{
  const gateScript = stepRun(testJob, GATE_NAME);
  assert.ok(gateScript.length > 100, '（前置）应能从 YAML 抽出 tag 树=main 的 run 脚本');

  const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  const bashUsable = process.platform !== 'win32' && spawnSync('bash', ['-c', 'git --version'], { encoding: 'utf8', env: gitEnv }).status === 0;
  if (!bashUsable) {
    console.log('  ⚠ 跳过 ②：本机没有 bash/git（Windows 或极简环境）；源码绊线 ① 仍覆盖该门禁');
  } else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-taggate-'));
    try {
      const origin = path.join(tmp, 'origin.git');
      const work = path.join(tmp, 'work');
      git(tmp, ['init', '--bare', '-q', origin]);
      git(tmp, ['clone', '-q', origin, work]);
      git(work, ['checkout', '-q', '-b', 'main']);
      git(work, ['config', 'user.email', 'taggate@example.invalid']);
      git(work, ['config', 'user.name', 'taggate']);
      git(work, ['config', 'commit.gpgsign', 'false']);
      const write = (/** @type {string} */ rel, /** @type {string} */ text) => {
        fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
        fs.writeFileSync(path.join(work, rel), text);
      };
      const commit = (/** @type {string} */ msg) => {
        git(work, ['add', '-A']);
        git(work, ['commit', '-q', '-m', msg]);
        return git(work, ['rev-parse', 'HEAD']);
      };
      const pushMain = () => git(work, ['push', '-q', 'origin', 'main']);
      const runGate = (/** @type {string} */ sha) =>
        spawnSync('bash', ['-c', gateScript], { cwd: work, encoding: 'utf8', env: { ...process.env, TAG_SHA: sha } });
      const out = (/** @type {any} */ r) => `${String(r.stdout || '')}${String(r.stderr || '')}`;

      // A：main 的第一个提交（tarball 类文件 + 普通源文件）。
      write('src/a.js', 'export const v = 1;\n');
      write('README.md', 'demo\n');
      const A = commit('A');
      pushMain();

      // 场景 1：tag = main 的提交（tag 就在 main 上，发布路径零差异）→ 必须通过。
      let r = runGate(A);
      assert.equal(r.status, 0, 'tag == main 提交 → 门禁必须通过：' + out(r));
      assert.match(out(r), /tag 是 origin\/main 的祖先/, '通过时必须打印结论（可审计）');

      // 场景 2：main 只前进了文档（README）→ 允许（只比发布路径 src/test/packs/scripts）。
      write('README.md', 'demo v2\n');
      commit('docs only');
      pushMain();
      r = runGate(A);
      assert.equal(r.status, 0, 'main 只前进文档 → tag 仍应是"同一棵发布树"，必须通过：' + out(r));

      // 场景 3：main 前进了 src → 旧 tag 已不是 main 的发布树 → 必须红（且提示"tag 树与 main 不一致"）。
      write('src/a.js', 'export const v = 2;\n');
      const C = commit('src change');
      pushMain();
      r = runGate(A);
      assert.notEqual(r.status, 0, 'main 的 src 已前进 → 旧 tag 必须被拒（tag 树 ≠ main 的发布树）');
      assert.match(out(r), /tag 树与 main 不一致/, '必须给出"tag 树与 main 不一致"的明确错误');
      assert.match(out(r), /src\/a\.js/, 'diff 输出必须能看出是哪个发布路径不一致（src/a.js）');

      // 场景 4：tag 指向 main 之外的提交（孤儿分支）→ 必须红（"tag 不在 main 上"）。
      git(work, ['checkout', '-q', '--orphan', 'side']);
      git(work, ['rm', '-rfq', '--ignore-unmatch', '.']);
      write('src/a.js', 'export const side = true;\n');
      const D = commit('side commit');
      r = runGate(D);
      assert.notEqual(r.status, 0, 'tag 不在 main 上 → 必须被拒');
      assert.match(out(r), /tag 不在 main 上/, '必须给出"tag 不在 main 上"的明确错误');

      // 场景 5：tag 指向当前 main tip → 必须通过（防止门禁"永远红"）。
      git(work, ['checkout', '-q', 'main']);
      r = runGate(C);
      assert.equal(r.status, 0, 'tag == 当前 main tip → 门禁必须通过（不是永远红）：' + out(r));
      ok('② 行为级（临时 git 仓库，原样 YAML shell）：tag=main ✓ / main 仅文档前进 ✓ / main 前进 src ✗ / tag 不在 main ✗ / tag=main tip ✓');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
}

// ③ M-15 文档：机器化到什么程度、还差什么（防止"做了就忘了写没做"）。
{
  const gatesDoc = path.join(root, 'docs', 'RELEASE-GATES-0.13.2.md');
  const checklist = fs.readFileSync(path.join(root, 'docs', 'RELEASE-CHECKLIST.md'), 'utf8');
  assert.ok(fs.existsSync(gatesDoc), '必须有 docs/RELEASE-GATES-0.13.2.md（M-05/M-15 做到哪/还差什么）');
  const g = fs.readFileSync(gatesDoc, 'utf8');
  assert.ok(g.includes('tag 树 = main'), '门禁文档必须写清 tag 树 = main 已机器化');
  assert.ok(g.includes('verify-npm-tarball') && g.includes('全文件'), '文档必须写清 npm tarball 已升级为全文件 hash 比对');
  assert.ok(g.includes('trusted publishing') && g.includes('provenance') && g.includes('未做'), '文档必须写明 npm OIDC trusted publishing / provenance 未做（需 npm 侧配置）');
  assert.ok(g.includes('tag 签名') && g.includes('未签名'), '文档必须写明 tag 签名仍未做（现状 annotated tag 未签名）');
  assert.ok(g.includes('M-05'), '文档必须覆盖 M-05（桌面更新 TOCTOU）的修法与边界');
  assert.ok(g.includes('系统安装器'), '文档必须写清系统安装器 as user 路径的 TOCTOU 边界');
  assert.ok(/prepublishOnly/.test(g), '文档必须写明 prepublishOnly 仍只跑 3 套测试（未改）');
  assert.ok(checklist.includes('tag 树 = main'), 'RELEASE-CHECKLIST 必须提到 tag 树 = main 机器门禁');
  assert.ok(checklist.includes('verify-npm-tarball') && checklist.includes('全文件'), 'RELEASE-CHECKLIST 必须更新 npm tarball 核对为全文件比对');
  ok('③ M-15 文档：RELEASE-GATES-0.13.2 / RELEASE-CHECKLIST 写清「已机器化 / 未做（npm OIDC+provenance、tag 签名、prepublishOnly、tag 禁移）」');
}

console.log(`\ntag 树 = main 发布门禁（v0.13.2 M-15）：${passed} 项通过`);
