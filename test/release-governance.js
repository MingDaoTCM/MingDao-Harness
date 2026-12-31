// 发布治理回归（v0.14.0 · 审计 M-13 / M-14 / L-04）：
//   ① README / README.en 安装命令钉 tag（无 raw/main/install.sh）；
//   ② docs/RELEASE-POLICY.md 的规则条款（patch/minor/破坏性、RC soak ≥24h、单一真源、
//      RELEASE-NOTES 迁移、机器校验、npm OIDC、论坛公告、MANUAL-ACCEPTANCE、ROI）；
//   ③ docs/RELEASE-CHECKLIST.md 的 SHA256SUMS 与 forum:announce 步骤（发版后必做）；
//   ④ docs/INSTALL-SUPPLY-CHAIN.md 的边界（README pin/SHA256SUMS 已做，install.sh 校验清单待做）；
//   ⑤ scripts/gen-sha256sums.mjs：纯函数 + 临时目录真跑（dry-run 不写盘、标准格式、按版本过滤、缺项报错）；
//   ⑥ scripts/coverage-baseline.json 元数据（v0.13.2 实测，地板未抬）+ describeBaselineMeta（只提示不 fail）。
//
// 全部本地（无网络、无 ssh）；临时目录用 os.tmpdir()。
// 用法：node test/release-governance.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildBaseline,
  describeBaselineMeta,
  describeCoverageEnv,
  evaluateRatchet,
} from '../scripts/coverage-report.mjs';
import {
  collectReleaseFiles,
  formatSha256Sums,
  isReleasePackageName,
  isSourceArchiveName,
  normalizeVersion,
  releasePackageNames,
  runGenSha256sums,
  sha256File,
} from '../scripts/gen-sha256sums.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));
let passed = 0;
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};
const capture = () => {
  const out = [];
  const errs = [];
  return { out, errs, log: (...a) => out.push(a.join(' ')), err: (...a) => errs.push(a.join(' ')) };
};

// ---------------------------------------------------------------------------
// ① README / README.en：安装命令钉 tag，无 raw/main/install.sh
// ---------------------------------------------------------------------------
{
  const TAG = 'v0.16.0';
  const readme = read('README.md');
  assert.ok(!readme.includes('raw/main/install.sh'), 'README 不得再引导 raw/main/install.sh（M-14）');
  assert.ok(!readme.includes('/main/install.sh'), 'README 不得再出现 /main/install.sh');
  assert.ok(!/raw\/main/.test(readme), 'README 不得再出现 raw/main（安装链应钉 tag）');
  assert.ok(
    readme.includes('https://gitee.com/MingDaoTCM/MingDao-harness/raw/v0.16.0/install.sh'),
    'README 的 Gitee 安装命令必须钉到 v0.16.0 tag 的 raw URL'
  );
  assert.ok(
    readme.includes('https://raw.githubusercontent.com/MingDaoTCM/MingDao-Harness/v0.16.0/install.sh'),
    'README 的 GitHub 安装命令必须钉到 v0.16.0 tag 的 raw URL'
  );
  assert.ok(
    readme.includes('git clone --branch v0.16.0 --depth 1 https://gitcode.com/MingDaoTCM/MingDao-Harness.git'),
    'README 的 GitCode 安装命令必须用 --branch v0.16.0 钉 tag（其 raw 接口有反爬）'
  );
  const manualClones = readme.split('\n').filter((l) => /^git clone .*MingDao-Harness\.git/.test(l));
  assert.ok(manualClones.length >= 3, 'README 手动克隆应保留三平台命令');
  for (const line of manualClones) {
    assert.ok(line.includes(`--branch ${TAG}`), `README 手动克隆必须钉 --branch ${TAG}：${line}`);
    assert.ok(line.includes('--depth 1'), `README 手动克隆应 --depth 1：${line}`);
  }
  assert.ok(readme.includes('tag 固定版本'), 'README 必须注明「tag 固定版本」');
  assert.ok(readme.includes('升级请跑 `mingdao update`'), 'README 必须注明升级跑 mingdao update');
  assert.ok(readme.includes('npm update -g mingdao-harness'), 'README 应保留 npm 形态升级说明');

  const en = read('README.en.md');
  assert.ok(!en.includes('raw/main/install.sh'), 'README.en 不得再出现 raw/main/install.sh');
  assert.ok(!/raw\/main/.test(en), 'README.en 不得再出现 raw/main');
  assert.ok(
    en.includes(`https://raw.githubusercontent.com/MingDaoTCM/MingDao-Harness/${TAG}/install.sh`),
    'README.en 的 Linux/macOS 安装命令必须钉到 v0.16.0 tag 的 raw URL'
  );
  assert.ok(/tag-pinned|pinned to the release tag/i.test(en), 'README.en 必须注明安装器钉发布 tag');
  assert.ok(/mingdao update/.test(en), 'README.en 必须注明升级跑 mingdao update');
  assert.ok(!/Current version: \*\*0\.6\.30\*\*/.test(en), 'README.en 的 Current version 不得停留在 0.6.30');
  assert.ok(!/release pipeline does not sign builds yet/.test(en), 'README.en 不得再写「发布流水线尚未签名」的旧说法（M-12）');
  ok('README / README.en：三平台安装 URL 钉 v0.16.0 tag、无 raw/main，注明 tag 固定 + mingdao update');
}

// ---------------------------------------------------------------------------
// ② RELEASE-POLICY：M-13 规则条款齐全
// ---------------------------------------------------------------------------
{
  const policy = read('docs/RELEASE-POLICY.md');
  const must = [
    ['patch 仅缺陷修复', 'RELEASE-POLICY 必须写明「patch 仅缺陷修复」'],
    ['minor 承载功能', 'RELEASE-POLICY 必须写明 minor 承载功能'],
    ['破坏性变更', 'RELEASE-POLICY 必须要求破坏性变更显式标注'],
    ['24h', 'RELEASE-POLICY 必须写明 RC soak ≥24h'],
    ['固定窗口', 'RELEASE-POLICY 必须写明发布列车固定窗口'],
    ['docs/release-notes/', 'RELEASE-POLICY 必须写 RELEASE-NOTES 归入 docs/release-notes/ 的迁移计划'],
    ['CHANGELOG.md', 'RELEASE-POLICY 必须写明 CHANGELOG 单一真源'],
    ['版本章节唯一', 'RELEASE-POLICY 必须写明版本章节唯一'],
    ['install.sh', 'RELEASE-POLICY 必须覆盖 install.sh 版本一致校验'],
    ['SHA256SUMS', 'RELEASE-POLICY 必须覆盖 SHA256SUMS'],
    ['.sig', 'RELEASE-POLICY 必须覆盖 .sig 签名'],
    ['npm OIDC', 'RELEASE-POLICY 必须把 npm OIDC/provenance 列为运维待办'],
    ['运维待办', 'RELEASE-POLICY 必须明确标注运维待办'],
    ['forum:announce', 'RELEASE-POLICY 必须写明发布后论坛公告自动发（forum:announce）'],
    ['MANUAL-ACCEPTANCE', 'RELEASE-POLICY 必须写明 MANUAL-ACCEPTANCE 清零'],
    ['ROI', 'RELEASE-POLICY 必须写 ROI 优先级'],
    ['v0.13.2', 'RELEASE-POLICY 应以 v0.13.2 为例说明 patch 承载功能的问题'],
  ];
  for (const [needle, msg] of must) assert.ok(policy.includes(needle), msg);
  assert.ok(/每周.*周三|周三/.test(policy), 'RELEASE-POLICY 应给出固定发布窗口（周三）');
  assert.ok(/v0\.14\.0 是 minor/.test(policy), 'RELEASE-POLICY 应明确 v0.14.0 是 minor');
  assert.ok(/tag 树 = main/.test(policy), 'RELEASE-POLICY 应列出 tag 树 = main 的机器断言');
  assert.ok(/verify-npm-tarball/.test(policy), 'RELEASE-POLICY 应列出 npm tarball 全文件校验');
  assert.ok(/verify-release/.test(policy), 'RELEASE-POLICY 应列出四平台一致性校验');
  ok('RELEASE-POLICY：语义化版本/发布列车/RC 24h/单一真源/迁移计划/机器校验/论坛公告/验收/ROI 条款齐全');
}

// ---------------------------------------------------------------------------
// ③ RELEASE-CHECKLIST：SHA256SUMS 与论坛公告（发版后必做）
// ---------------------------------------------------------------------------
{
  const checklist = read('docs/RELEASE-CHECKLIST.md');
  assert.ok(checklist.includes('RELEASE-POLICY.md'), 'RELEASE-CHECKLIST 应引用 RELEASE-POLICY.md');
  assert.ok(checklist.includes('npm run forum:announce -- <version>'), 'RELEASE-CHECKLIST 必须有 `npm run forum:announce -- <version>` 步骤');
  assert.ok(/发版后必做/.test(checklist), 'RELEASE-CHECKLIST 必须把论坛公告标为「发版后必做」');
  assert.ok(/幂等/.test(checklist), 'RELEASE-CHECKLIST 必须说明论坛公告脚本幂等');
  assert.ok(checklist.includes('node scripts/forum-announce.mjs <version> --dry-run'), 'RELEASE-CHECKLIST 应先干跑论坛公告');
  assert.ok(checklist.includes('gen-sha256sums.mjs <version>'), 'RELEASE-CHECKLIST 必须写 SHA256SUMS 生成命令');
  assert.ok(checklist.includes('(cd <downloads 目录> && sha256sum -c SHA256SUMS)'), 'RELEASE-CHECKLIST 必须要求 sha256sum -c 校验');
  assert.ok(/§3\.2\.1|3\.2\.1/.test(checklist), 'RELEASE-CHECKLIST 应有 SHA256SUMS 的独立步骤（3.2.1）');
  assert.ok(/raw\/main|raw.*v0\.14\.0|v0\.14\.0/.test(checklist), 'RELEASE-CHECKLIST 应注明 README 安装 URL 钉本次 tag');
  assert.ok(/版本范围检查/.test(checklist), 'RELEASE-CHECKLIST 应有发布前版本范围检查（M-13）');
  ok('RELEASE-CHECKLIST：SHA256SUMS（3.2.1）+ 论坛公告（发版后必做，幂等）+ 版本范围检查');
}

// ---------------------------------------------------------------------------
// ④ INSTALL-SUPPLY-CHAIN：边界如实（README pin/SHA256SUMS 已做；install.sh 校验清单待做）
// ---------------------------------------------------------------------------
{
  const supply = read('docs/INSTALL-SUPPLY-CHAIN.md');
  assert.ok(!/raw\/main\/install\.sh/.test(supply), 'INSTALL-SUPPLY-CHAIN 不得还把 README 引导写成 raw/main/install.sh');
  assert.ok(/README 引导 URL 已钉 tag/.test(supply), 'INSTALL-SUPPLY-CHAIN 必须写明 README 引导 URL 已钉 tag');
  assert.ok(/SHA256SUMS/.test(supply) && /gen-sha256sums\.mjs/.test(supply), 'INSTALL-SUPPLY-CHAIN 必须写明 SHA256SUMS 已做');
  assert.ok(/install\.sh[^\n]*尚不校验[^\n]*SHA256SUMS|尚不校验[^\n]*SHA256SUMS/s.test(supply), 'INSTALL-SUPPLY-CHAIN 必须如实写 install.sh 尚不校验 SHA256SUMS（待做）');
  assert.ok(/v0\.14\.0/.test(supply), 'INSTALL-SUPPLY-CHAIN 应记录 v0.14.0 的 README tag pin');
  assert.ok(/mingdao update/.test(supply), 'INSTALL-SUPPLY-CHAIN 应保留 mingdao update 仍拉 main 的边界');
  ok('INSTALL-SUPPLY-CHAIN：README tag pin / SHA256SUMS 已做，install.sh 校验清单明确待做');
}

// ---------------------------------------------------------------------------
// ⑤ SHA256SUMS 纯函数：版本过滤、命名、格式
// ---------------------------------------------------------------------------
{
  assert.equal(normalizeVersion('v0.14.0'), '0.14.0', 'SHA256SUMS 版本号可带 v 前缀');
  assert.throws(() => normalizeVersion('../x'), /版本号不合法/, 'SHA256SUMS 必须拒绝非法版本号');
  const names = releasePackageNames('0.14.0');
  assert.equal(names.length, 7, '应覆盖 7 个安装包（exe / 2 dmg / deb / AppImage / 2 mac zip）');
  for (const n of names) {
    assert.equal(isReleasePackageName(n, '0.14.0'), true, `应识别本版安装包：${n}`);
    assert.equal(isReleasePackageName(`${n}.blockmap`, '0.14.0'), true, `应识别本版 blockmap：${n}.blockmap`);
    assert.equal(isReleasePackageName(n, '0.13.2'), false, `不得把本版安装包当成 0.13.2：${n}`);
  }
  assert.equal(isReleasePackageName('mingdao-0.13.2-amd64.deb', '0.14.0'), false, '旧版安装包不得进入本版清单');
  assert.equal(isReleasePackageName('latest.yml', '0.14.0'), false, 'latest*.yml 是可变指针，不进 SHA256SUMS');
  for (const n of ['MingDao-Harness-0.14.0.tar.gz', 'MingDao-Harness-0.14.0.zip', 'MingDao-harness-v0.14.0.tar.gz', 'mingdao-harness-0.14.0.tgz']) {
    assert.equal(isSourceArchiveName(n, '0.14.0'), true, `应识别源码归档：${n}`);
  }
  for (const n of ['MingDao.Harness-0.14.0-mac.zip', 'MingDao.Harness-0.14.0-arm64-mac.zip', 'MingDao-Harness-0.13.2.tar.gz', 'mingdao-0.14.0-amd64.deb']) {
    assert.equal(isSourceArchiveName(n, '0.14.0'), false, `不得把安装包/旧归档当源码归档：${n}`);
  }
  const text = formatSha256Sums([
    { hash: 'b'.repeat(64), name: 'b.txt' },
    { hash: 'a'.repeat(64), name: 'a.txt' },
  ]);
  assert.equal(text, `${'a'.repeat(64)}  a.txt\n${'b'.repeat(64)}  b.txt\n`, 'SHA256SUMS 必须是标准 sha256sum 格式（两空格、按文件名排序、末尾换行）');
  assert.throws(() => formatSha256Sums([{ hash: 'xyz', name: 'a' }]), /64 位小写十六进制/, '非 64 位 hex 必须拒绝');
  assert.throws(() => formatSha256Sums([{ hash: 'a'.repeat(64), name: 'a b' }]), /文件名不合法/, '含空格的文件名必须拒绝（会破坏 sha256sum 格式）');
  assert.throws(
    () => formatSha256Sums([{ hash: 'a'.repeat(64), name: 'a.txt' }, { hash: 'a'.repeat(64), name: 'a.txt' }]),
    /文件名重复/,
    '重复文件名必须拒绝'
  );
  assert.throws(() => formatSha256Sums([]), /没有可写入/, '空清单必须拒绝');
  ok('gen-sha256sums 纯函数：7 安装包/blockmap/源码归档过滤、旧版排除、标准 sha256sum 格式、非法输入拒绝');
}

// ---------------------------------------------------------------------------
// ⑥ SHA256SUMS 真跑（临时目录）：--dry-run 不写盘、写入后可逐行校验、按版本过滤
// ---------------------------------------------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-sha256sums-'));
  try {
    const files = {
      'mingdao-setup-0.14.0-x64.exe': 'exe-bytes',
      'mingdao-setup-0.14.0-x64.exe.blockmap': 'exe-blockmap',
      'mingdao-0.14.0-amd64.deb': 'deb-bytes',
      'mingdao-0.14.0-arm64.dmg': 'dmg-bytes',
      'MingDao.Harness-0.14.0-mac.zip': 'mac-zip-bytes',
      'MingDao-Harness-0.14.0.tar.gz': 'source-tar',
      'MingDao-Harness-0.14.0.zip': 'source-zip',
      'install.sh': '#!/bin/sh\necho install\n',
      'mingdao-0.13.2-amd64.deb': 'old-deb-should-not-be-included',
      'latest.yml': 'version: 0.14.0\n',
    };
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(tmp, name), content);

    const c1 = capture();
    const dry = runGenSha256sums(['0.14.0', '--dir', tmp, '--dry-run'], c1);
    assert.equal(dry.dryRun, true, '--dry-run 应标记 dryRun');
    assert.equal(fs.existsSync(path.join(tmp, 'SHA256SUMS')), false, '--dry-run 不得写任何文件');
    assert.ok(c1.errs.join('\n').includes('dry-run'), '--dry-run 摘要应说明未写入');
    const dryNames = c1.out.join('\n').split('\n').map((l) => l.slice(66));
    assert.ok(!c1.out.join('\n').includes('0.13.2'), '清单不得混入旧版安装包（0.13.2）');
    assert.ok(!c1.out.join('\n').includes('latest.yml'), '清单不得包含 latest*.yml（可变指针）');
    for (const n of ['MingDao-Harness-0.14.0.tar.gz', 'MingDao-Harness-0.14.0.zip', 'MingDao.Harness-0.14.0-mac.zip', 'install.sh', 'mingdao-0.14.0-amd64.deb', 'mingdao-setup-0.14.0-x64.exe.blockmap']) {
      assert.ok(dryNames.includes(n), `清单必须包含 ${n}（实际：${dryNames.join(',')}）`);
    }
    assert.equal(dryNames.length, 8, '应恰好 8 个文件：4 个本版安装包 + 1 blockmap + 2 源码归档 + install.sh（不含旧版/feed）');

    const c2 = capture();
    const wrote = runGenSha256sums(['0.14.0', '--dir', tmp], c2);
    assert.equal(wrote.dryRun, false, '未带 --dry-run 应写文件');
    const sumFile = path.join(tmp, 'SHA256SUMS');
    assert.equal(fs.existsSync(sumFile), true, '应生成 <dir>/SHA256SUMS');
    const text = fs.readFileSync(sumFile, 'utf8');
    assert.equal(text, wrote.text, '落盘内容应与返回的 text 一致');
    const lines = text.trimEnd().split('\n');
    assert.equal(lines.length, 8, 'SHA256SUMS 行数应等于选中文件数');
    for (const line of lines) {
      const m = /^([0-9a-f]{64})  ([^\s]+)$/.exec(line);
      assert.ok(m, `每行必须是标准 sha256sum 格式：${line}`);
      assert.equal(m[1], sha256File(path.join(tmp, m[2])), `摘要必须与磁盘文件一致：${m[2]}`);
    }
    assert.deepEqual(lines.map((l) => l.slice(66)), [...lines.map((l) => l.slice(66))].sort(), 'SHA256SUMS 必须按文件名排序');
    // 外部 --archive 指定源码归档 + 自定义 --out
    const extra = path.join(tmp, 'extra-source.tar.gz');
    fs.writeFileSync(extra, 'extra-source');
    const out2 = path.join(tmp, 'OUT.txt');
    const c3 = capture();
    const withArchive = runGenSha256sums(['0.14.0', '--dir', tmp, '--archive', extra, '--out', out2], c3);
    assert.ok(withArchive.text.includes('extra-source.tar.gz'), '--archive 指定的源码归档必须进入清单');
    assert.equal(fs.existsSync(out2), true, '--out 应写自定义路径');
    assert.equal(fs.existsSync(path.join(tmp, 'SHA256SUMS')), true, '旧 SHA256SUMS 不应被 --out 删除');
    ok('gen-sha256sums 真跑：--dry-run 不写盘、本版 8 文件按版本过滤、写入可逐行核对、--archive/--out 生效');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// ⑦ SHA256SUMS fail-closed：缺目录/缺安装包/缺 install.sh/缺源码归档
// ---------------------------------------------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-sha256sums-bad-'));
  try {
    assert.throws(
      () => runGenSha256sums(['0.14.0', '--dir', path.join(tmp, 'nope'), '--dry-run'], capture()),
      /产物目录不存在/,
      '目录不存在必须报错'
    );
    assert.throws(() => runGenSha256sums(['0.14.0', '--dir', tmp, '--dry-run'], capture()), /没找到 v0\.14\.0 的安装包/, '缺本版安装包必须报错');
    fs.writeFileSync(path.join(tmp, 'mingdao-0.14.0-amd64.deb'), 'deb');
    assert.throws(() => runGenSha256sums(['0.14.0', '--dir', tmp, '--dry-run'], capture()), /没找到 v0\.14\.0 的源码归档/, '缺源码归档必须报错（默认 fail-closed）');
    const cAllow = capture();
    const allowed = runGenSha256sums(['0.14.0', '--dir', tmp, '--dry-run', '--allow-missing-source'], cAllow);
    assert.ok(allowed.text.includes('mingdao-0.14.0-amd64.deb'), '--allow-missing-source 可显式放行（仅安装包+install.sh）');
    assert.ok(!allowed.text.includes('MingDao-Harness'), '放行时不应凭空出现源码归档');
    assert.throws(
      () => runGenSha256sums(['0.14.0', '--dir', tmp, '--dry-run', '--install-sh', path.join(tmp, 'no-install.sh')], capture()),
      /找不到 install\.sh/,
      'install.sh 缺失必须报错'
    );
    assert.throws(() => runGenSha256sums(['../0.14.0', '--dir', tmp, '--dry-run'], capture()), /版本号不合法/, '非法版本号必须报错');
    assert.throws(() => runGenSha256sums(['--dry-run'], capture()), /缺少版本号/, '缺版本号必须报错');
    assert.throws(() => collectReleaseFiles({ version: '0.14.0', dir: tmp, installSh: path.join(tmp, 'no-install.sh'), allowMissingSource: true }), /找不到 install\.sh/, 'collectReleaseFiles 同样 fail-closed');
    ok('gen-sha256sums fail-closed：缺目录/缺安装包/缺源码归档/缺 install.sh/非法版本都报错，--allow-missing-source 显式放行');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// ⑧ 覆盖率基线元数据（L-04）：v0.13.2 实测，地板保持 74.8% 不抬升
// ---------------------------------------------------------------------------
{
  const baseline = JSON.parse(read('scripts/coverage-baseline.json'));
  assert.equal(baseline.schemaVersion, 1, '基线 schemaVersion 仍为 1');
  assert.equal(baseline.version, '0.14.2', '基线 version 必须更新为当前发布版本 0.14.2（L-04）');
  assert.equal(baseline.commit, 'd3af08a8f8856b004214679824db0ae3f61fd2fa', '基线应记录生成时的提交 SHA（L-04）');
  assert.equal(baseline.srcFiles, 112, '基线 srcFiles 必须更新为 v0.14.2+v0.15.0 M-08 实测的 112');
  assert.equal(baseline.generatedAt, '2026-12-30T12:24:00.000Z', '基线 generatedAt 应为 v0.14.2 实测日期 2026-12-30');
  assert.equal(baseline.measured.version, '0.14.2', 'measured.version 应为 0.14.2');
  assert.equal(baseline.measured.srcFiles, 112, 'measured.srcFiles 应为 112');
  assert.equal(baseline.measured.generatedAt, baseline.generatedAt, '顶层与 measured 的 generatedAt 应一致');
  assert.equal(baseline.floor.version, '0.12.0', 'floor 应保留 v0.12.0 来源');
  assert.equal(baseline.floor.srcFiles, 103, 'floor 应保留 v0.12.0 的 srcFiles 103');
  assert.equal(baseline.floor.generatedAt, '2026-12-12T14:59:11.858Z', 'floor 应保留 v0.12.0 实测时间');

  // 地板未抬升：metrics 原样保留 v0.12.0 实测值（本轮只更新元数据/说明）
  assert.equal(baseline.metrics['code-lines'].pct, 74.8, '地板 code-lines 必须保持 74.8%（本轮不抬升）');
  assert.equal(baseline.metrics['code-lines'].covered, 24500, '地板 code-lines covered 必须保持 24500');
  assert.equal(baseline.metrics['code-lines'].total, 32735, '地板 code-lines total 必须保持 32735');
  assert.equal(baseline.metrics['all-lines'].pct, 52.5, '地板 all-lines 必须保持 52.5%');
  assert.equal(baseline.metrics.functions.pct, 81.8, '地板 functions 必须保持 81.8%');
  assert.equal(baseline.metrics.functions.covered, 2239, '地板 functions covered 必须保持 2239');
  assert.equal(baseline.metrics.functions.total, 2736, '地板 functions total 必须保持 2736');

  // 实测值（v0.14.2 发布说明 §3 / CI ubuntu20 覆盖率腿）
  assert.equal(baseline.measured['code-lines'].covered, 29291, '实测 code-lines covered 应为 29291');
  assert.equal(baseline.measured['code-lines'].total, 38504, '实测 code-lines total 应为 38504');
  assert.equal(baseline.measured['code-lines'].pct, 76.1, '实测 code-lines 应为 76.1%');
  assert.equal(baseline.measured['all-lines'].pct, 53.0, '实测 all-lines 应为 53.0%');
  assert.equal(baseline.measured.functions.pct, 82.9, '实测 functions 应为 82.9%');
  assert.ok(/L-04/.test(baseline.note), 'note 应写明本次是审计 L-04 元数据刷新');
  assert.ok(/不抬升|未抬升/.test(baseline.note), 'note 必须写明地板未抬升');
  ok('coverage-baseline.json：version/srcFiles/generatedAt 更新为 v0.14.2，measured 含 76.1/53.0/82.9，地板仍 74.8%');
}

// ---------------------------------------------------------------------------
// ⑨ describeBaselineMeta：版本/srcFiles 落后时提示（只提示，不 fail；不改棘轮）
// ---------------------------------------------------------------------------
{
  const same = describeBaselineMeta({ version: '0.13.2', srcFiles: 108 }, { pkgVersion: '0.13.2', srcCount: 108 });
  assert.equal(same.stale, false, '版本与 srcFiles 一致时不应提示');
  assert.equal(same.detail, '', '一致时 detail 应为空');

  const ver = describeBaselineMeta({ version: '0.13.2', srcFiles: 108 }, { pkgVersion: '0.14.0', srcCount: 108 });
  assert.equal(ver.stale, true, '基线版本落后于当前 package 版本时必须提示');
  assert.ok(ver.detail.includes('0.13.2') && ver.detail.includes('0.14.0'), '版本提示应同时给出基线与当前版本');

  const src = describeBaselineMeta({ version: '0.13.2', srcFiles: 108 }, { pkgVersion: '0.13.2', srcCount: 110 });
  assert.equal(src.stale, true, '基线 srcFiles 与当前 src 文件数不一致时必须提示');
  assert.ok(src.detail.includes('108') && src.detail.includes('110'), 'srcFiles 提示应同时给出基线与当前文件数');

  const missingVer = describeBaselineMeta({ srcFiles: 108 }, { pkgVersion: '0.14.0', srcCount: 108 });
  assert.equal(missingVer.stale, true, '基线缺 version 时必须提示');
  assert.ok(/未记录 version/.test(missingVer.detail), '缺 version 的提示文案应明确「未记录 version」');

  const missingSrc = describeBaselineMeta({ version: '0.13.2' }, { pkgVersion: '0.13.2', srcCount: 108 });
  assert.equal(missingSrc.stale, true, '基线缺 srcFiles 时必须提示');
  assert.ok(/未记录 srcFiles/.test(missingSrc.detail), '缺 srcFiles 的提示文案应明确「未记录 srcFiles」');

  assert.equal(describeBaselineMeta(null, { pkgVersion: '0.14.0', srcCount: 108 }).stale, false, '无基线时不提示（由其它逻辑处理）');

  const fallback = describeBaselineMeta({ measured: { version: '0.13.2' }, srcFiles: 108 }, { pkgVersion: '0.13.2', srcCount: 108 });
  assert.equal(fallback.stale, false, '顶层缺 version 时应回退 measured.version');
  const legacy = describeBaselineMeta({ version: 1, releaseVersion: '0.13.2', srcFiles: 108 }, { pkgVersion: '0.13.2', srcCount: 108 });
  assert.equal(legacy.stale, false, '旧基线（version:1 + releaseVersion）应兼容读取 releaseVersion');

  // 只提示不 fail：元数据不一致不得放宽/收紧棘轮（仍按 metrics 地板卡）
  const baselineWithMeta = { version: '0.12.0', srcFiles: 103, metrics: { 'code-lines': { pct: 74.8 } } };
  const row = evaluateRatchet({ 'code-lines': { covered: 70, total: 100, pct: 70 } }, baselineWithMeta).find((r) => r.metric === 'code-lines');
  assert.equal(row.ok, false, '元数据提示不得放宽棘轮（70% < 74.8% 仍失败）');

  // 环境对比（v0.13.2 M-17-c）仍独立工作
  assert.equal(describeCoverageEnv({ node: 'v24.20.0', platform: 'darwin arm64' }, { node: 'v24.20.0', platform: 'darwin arm64' }).mismatch, false, '环境一致不应提示');

  // buildBaseline 支持写入 releaseVersion/commit（--update-baseline 会带上），不传则不写
  const totals = {
    'code-lines': { covered: 3, total: 4 },
    'all-lines': { covered: 4, total: 10 },
    functions: { covered: 2, total: 3 },
  };
  const built = buildBaseline(totals, { releaseVersion: '0.14.0', commit: 'abc1234', srcFiles: 109, note: 'n' });
  assert.equal(built.version, '0.14.0', 'buildBaseline 应写入 version（发布版本）');
  assert.equal(built.schemaVersion, 1, 'buildBaseline schemaVersion 仍为 1');
  assert.equal(built.commit, 'abc1234', 'buildBaseline 应写入 commit');
  assert.equal(built.srcFiles, 109, 'buildBaseline 应写入 srcFiles');
  const bare = buildBaseline(totals);
  assert.equal(bare.version, 1, '未传 releaseVersion 时 version 应退回 schema 占位 1（兼容旧基线）');
  assert.equal(bare.schemaVersion, 1, '未传 releaseVersion 时 schemaVersion 仍为 1');
  assert.equal(Object.hasOwn(bare, 'commit'), false, '未传 commit 时不应写该字段');
  ok('describeBaselineMeta：版本/文件数/缺字段提示、只提示不改棘轮；buildBaseline 写 version/commit');
}

// ---------------------------------------------------------------------------
// ⑩ package.json scripts 与文档互链
// ---------------------------------------------------------------------------
{
  assert.equal(pkg.scripts?.['forum:announce'], 'node scripts/forum-announce.mjs', 'package.json 必须有 forum:announce 脚本');
  assert.equal(pkg.scripts?.['release:sha256sums'], 'node scripts/gen-sha256sums.mjs', 'package.json 应有 release:sha256sums 脚本');
  for (const f of ['docs/RELEASE-POLICY.md', 'docs/RELEASE-CHECKLIST.md', 'docs/INSTALL-SUPPLY-CHAIN.md', 'scripts/forum-announce.mjs', 'scripts/gen-sha256sums.mjs', 'test/forum-announce.js']) {
    assert.equal(fs.existsSync(path.join(root, f)), true, `交付文件应存在：${f}`);
  }
  ok('package.json scripts（forum:announce / release:sha256sums）与交付文件齐全');
}

console.log(`\nrelease-governance：${passed} 项全部通过`);
