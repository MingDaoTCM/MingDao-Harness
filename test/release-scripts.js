// 发布脚本守卫（v0.12.6，审计 H-06 / M-10 / MDH-L-001）。
//
// 钉住三件事：
//   ① `postversion` 不再 `--no-verify`、不再 `|| true` —— 且**真的会因钩子失败而失败**（临时 git 仓行为测试）；
//   ② `preversion` / `prepublishOnly` 失败关闭（无 `|| true` / `--no-verify` / `exit 0` 吞失败）；
//   ③ 文档不再漂移：SECURITY.md 当前支持版本/默认更新签名策略、ARCHITECTURE.md 版本与模块数、
//      README 价格倍率、CONFIG(.en).md 的 appApi 字段参考。
//
// 用法：node test/release-scripts.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// v0.16.0（审计 S-6）：SECURITY 支持版本断言与 scripts/doc-lint.mjs 共用同一份纯函数，
// 不再硬编码 0.14.x——bump 前（开发窗口）/ bump 后都能过，写错版本号即红。
import { checkSecuritySupportedVersion } from '../scripts/doc-lint-security.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));
let passed = 0;
const ok = (name) => {
  passed++;
  console.log(`  ✓ ${name}`);
};

// ─────────────────────────────────────────────────────────────────────────
// ① postversion 的静态守卫
// ─────────────────────────────────────────────────────────────────────────
{
  const script = String(pkg.scripts?.postversion || '');
  assert.ok(script.length > 0, 'package.json 必须有 postversion 脚本');
  assert.ok(!script.includes('--no-verify'), 'postversion 不得使用 --no-verify 绕过提交钩子（H-06）');
  assert.ok(!/\|\|\s*true/.test(script), 'postversion 不得用 || true 吞掉提交失败（H-06）');
  assert.ok(/git\s+commit\b/.test(script), 'postversion 必须真的执行 git commit');
  assert.ok(/git\s+add\b[\s\S]*&&\s*git\s+commit\b/.test(script), 'postversion 的 git add 失败也必须阻断 git commit（&& 串联）');
  assert.ok(!/;\s*true\s*$/.test(script) && !/exit\s+0\s*$/.test(script), 'postversion 末尾不得无条件成功');
  for (const name of ['preversion', 'prepublishOnly']) {
    const pre = String(pkg.scripts?.[name] || '');
    assert.ok(pre.length > 0, `package.json 必须有 ${name} 脚本`);
    assert.ok(!/--no-verify|\|\|\s*true|;\s*true\s*$|exit\s+0\s*$/.test(pre), `${name} 必须失败关闭（不得吞掉失败）`);
  }
  ok('postversion 无 --no-verify / || true，且 git add && git commit；preversion/prepublishOnly 失败关闭');
}

// ─────────────────────────────────────────────────────────────────────────
// ② 行为测试：在临时 git 仓里真跑 postversion，失败的 pre-commit 钩子必须让它非零退出
// ─────────────────────────────────────────────────────────────────────────
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-release-scripts-'));
  try {
    const gitEnv = {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: path.join(tmp, 'no-global-gitconfig'),
      GIT_AUTHOR_NAME: 'release-scripts-test',
      GIT_AUTHOR_EMAIL: 'release-scripts@example.invalid',
      GIT_COMMITTER_NAME: 'release-scripts-test',
      GIT_COMMITTER_EMAIL: 'release-scripts@example.invalid',
    };
    const git = (args) => spawnSync('git', args, { cwd: tmp, encoding: 'utf8', env: gitEnv });
    assert.equal(git(['init', '-q']).status, 0, '临时仓 git init 失败');
    git(['config', 'user.email', 'release-scripts@example.invalid']);
    git(['config', 'user.name', 'release-scripts-test']);

    // 临时 package.json：只保留被测的 postversion（不跑真实 preversion 的 smoke/bench）。
    const tmpPkg = {
      name: 'release-scripts-fixture',
      version: '9.9.9',
      private: true,
      scripts: { postversion: pkg.scripts.postversion },
    };
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify(tmpPkg, null, 2) + '\n');
    fs.writeFileSync(path.join(tmp, 'package-lock.json'), '{}\n');
    fs.writeFileSync(path.join(tmp, 'CHANGELOG.md'), '## v9.9.9\n');
    fs.mkdirSync(path.join(tmp, 'desktop'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'desktop', 'package.json'), '{"version":"9.9.9"}\n');
    fs.writeFileSync(path.join(tmp, 'desktop', 'package-lock.json'), '{}\n');
    fs.mkdirSync(path.join(tmp, 'packs'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'packs', 'keep.txt'), 'x\n');
    assert.equal(git(['add', '-A']).status, 0, '临时仓 git add 失败');
    assert.equal(git(['commit', '-q', '-m', 'init']).status, 0, '临时仓初始提交失败');

    // 改动待提交文件。
    fs.writeFileSync(path.join(tmp, 'CHANGELOG.md'), '## v9.9.9\n\n- changed\n');
    // v0.14.0（Windows 腿实测）：Windows 上 npm.cmd **不能**用无 shell 的 spawnSync 调
    // （Node ≥18.20.2 / CVE-2024-27980 起同步 EINVAL → status=null → 本套件在 Windows 基线全红，
    // batch113 的 5 条变异因此 baseline-red）。与 test/run-all.mjs 同口径：显式 cmd.exe /d /s /c
    // + windowsVerbatimArguments + shell:false（不用 shell:true，避免 DEP0190 弃用告警）。
    const runPostversion = () => {
      if (process.platform === 'win32') {
        return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"npm run postversion --silent"'], {
          cwd: tmp,
          encoding: 'utf8',
          env: gitEnv,
          shell: false,
          windowsVerbatimArguments: true,
        });
      }
      return spawnSync('npm', ['run', 'postversion', '--silent'], { cwd: tmp, encoding: 'utf8', env: gitEnv });
    };
    const count = () => Number(git(['rev-list', '--count', 'HEAD']).stdout.trim());

    // 失败的 pre-commit 钩子：postversion 必须非零退出（--no-verify / || true 会让它假装成功）。
    const hook = path.join(tmp, '.git', 'hooks', 'pre-commit');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\necho "pre-commit hook: 拒绝提交（测试）" >&2\nexit 1\n');
    fs.chmodSync(hook, 0o755);
    const before = count();
    const failedHook = runPostversion();
    assert.notEqual(failedHook.status, 0,
      `postversion 必须因 pre-commit 钩子失败而非零退出（H-06）；实际 exit=${failedHook.status}\n${failedHook.stdout}\n${failedHook.stderr}`);
    assert.equal(count(), before, 'pre-commit 失败时不得产生版本提交');
    ok('postversion 在 pre-commit 钩子失败时非零退出、不产生提交');

    // 去掉钩子 → 应能正常提交（证明删掉绕过没有把正常发布链弄坏）。
    fs.unlinkSync(hook);
    fs.writeFileSync(path.join(tmp, 'CHANGELOG.md'), '## v9.9.9\n\n- changed again\n');
    const good = runPostversion();
    assert.equal(good.status, 0, `postversion 在无钩子时应正常提交；实际 exit=${good.status}\n${good.stdout}\n${good.stderr}`);
    assert.equal(count(), before + 1, 'postversion 成功时应恰好新增一个版本提交');
    const commitSubject = git(['log', '-1', '--pretty=%s']).stdout.trim();
    if (process.platform === 'win32') {
      // v0.14.0（Windows 腿实测）：npm 在 Windows 用 cmd.exe 跑脚本 → package.json 里 POSIX 风格的
      // `$npm_package_version` 不会被展开（原样进提交信息）。这是 npm 脚本的平台差异，不是
      // postversion 逻辑问题；Windows 只断言形态（POSIX 上仍严格等于 chore: release v9.9.9）。
      assert.match(
        commitSubject,
        /^chore: release v(\$npm_package_version|9\.9\.9)$/,
        'postversion 提交信息应为 chore: release v<version>（Windows 下 npm 不展开 $npm_package_version）'
      );
    } else {
      assert.equal(commitSubject, 'chore: release v9.9.9', 'postversion 提交信息应为 chore: release v<version>');
    }
    ok('postversion 在钩子通过时正常提交（chore: release v9.9.9）');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ─────────────────────────────────────────────────────────────────────────
// ③ 文档漂移守卫（M-10 / MDH-L-001）
// ─────────────────────────────────────────────────────────────────────────
{
  const current = String(pkg.version || '');
  const sec = read('SECURITY.md');
  const secCheck = checkSecuritySupportedVersion({
    pkgVersion: current,
    securityText: sec,
    planExists: (f) => fs.existsSync(path.join(root, f)),
  });
  assert.deepEqual(secCheck.problems, [], `SECURITY.md 的当前支持版本必须含 package.json 当前 minor（或处于合法开发窗口）：${secCheck.problems.join('；')}`);
  assert.ok(!/\*\*0\.6\.x\*\*\s*\(current/.test(sec), 'SECURITY.md 不得再把 0.6.x 标为当前支持版本');
  assert.ok(/打包版.*默认.*reject|packaged-build\s+default\s+is\s+`reject`/s.test(sec), 'SECURITY.md 默认更新签名策略必须写明「打包版默认拒绝未签名」');
  assert.ok(/MINGDAO_ALLOW_UNSIGNED_UPDATE/.test(sec), 'SECURITY.md 必须写明 break-glass 环境变量（MINGDAO_ALLOW_UNSIGNED_UPDATE）');
  assert.ok(!/default is to install but explicitly report/.test(sec), 'SECURITY.md 不得再写旧的 warn-and-install 默认策略');
  ok(`SECURITY.md：支持版本 ${secCheck.summary}、打包版默认拒绝未签名、break-glass 口径一致`);

  const arch = read('docs/ARCHITECTURE.md');
  // 与 scripts/doc-lint.mjs 同一口径：数工作树里全部 src/**/*.js（含尚未 git add 的新模块——文档必须跟上）。
  const actualModules = fs.readdirSync(path.join(root, 'src'), { recursive: true }).filter((f) => String(f).endsWith('.js')).length;
  const claimed = /覆盖 `src\/` 全部 \*\*(\d+)\*\* 个模块/.exec(arch);
  assert.ok(claimed, 'docs/ARCHITECTURE.md 必须写明「覆盖 src/ 全部 **N** 个模块」');
  assert.equal(Number(claimed[1]), actualModules, `ARCHITECTURE.md 模块数（${claimed[1]}）必须等于实际 src/**/*.js 数（${actualModules}）`);
  const verLine = /版本口径：v(\d+\.\d+\.\d+)/.exec(arch);
  assert.ok(verLine, 'docs/ARCHITECTURE.md 必须写明版本口径');
  assert.ok(Number(verLine[1].split('.')[1]) >= 12, `ARCHITECTURE.md 版本口径不得停留在 v0.6.x（实际 v${verLine[1]}）`);
  assert.ok(!/v0\.6\.30/.test(verLine[0]), 'ARCHITECTURE.md 不得再写 v0.6.30');
  ok(`ARCHITECTURE.md：模块数 ${actualModules} 与实际一致、版本口径 v${verLine[1]}`);

  const readme = read('README.md');
  const hitLines = readme.split('\n').filter((l) => /命中|缓存/.test(l) && /1\/(10|30)/.test(l));
  assert.ok(!hitLines.some((l) => /1\/10/.test(l)), `README.md 缓存命中倍率不得再写 1/10（与 src/models.js 的 1/30 不一致）：${hitLines.filter((l) => /1\/10/.test(l)).join(' | ')}`);
  assert.ok(hitLines.some((l) => /1\/30/.test(l)), 'README.md 必须保留 1/30 的缓存命中倍率');
  ok('README.md：缓存命中倍率统一为 1/30（无 1/10 残留）');

  for (const rel of ['docs/CONFIG.md', 'docs/CONFIG.en.md']) {
    const doc = read(rel);
    assert.ok(/appApi/.test(doc), `${rel} 必须包含 appApi 字段参考`);
    for (const field of ['enabled', 'model', 'search', 'readUrl', 'thinking', 'safetyLevel', 'title', 'baseUrl', 'cleanupFiles', 'fileExpiresSeconds']) {
      assert.ok(new RegExp('`' + field + '`').test(doc), `${rel} 的 appApi 参考缺字段 ${field}`);
    }
  }
  ok('CONFIG.md / CONFIG.en.md：appApi 十个字段齐全');

  const notes = read('RELEASE-NOTES-0.12.5.md');
  const status = /^> 状态：\*\*([^*]+)\*\*/m.exec(notes);
  assert.ok(status, 'RELEASE-NOTES-0.12.5.md 必须有状态行');
  assert.ok(['已发布', '已验证'].includes(status[1]), `RELEASE-NOTES-0.12.5.md 状态不得停留在「${status[1]}」（M-10；用 scripts/release-state.mjs 更新）`);
  assert.ok(/## 状态记录/.test(notes), 'RELEASE-NOTES-0.12.5.md 必须有机器可读的状态记录（release-state）');
  ok(`RELEASE-NOTES-0.12.5.md：状态为「${status[1]}」且有状态记录`);
}

console.log(`\nrelease-scripts：${passed} 组全部通过`);
