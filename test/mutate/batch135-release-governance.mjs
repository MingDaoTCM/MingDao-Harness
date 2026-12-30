// 批一百三十五（v0.14.0 · 审计 M-13 / M-14 / L-04 + 用户「论坛公告自动补上最新版本说明」）：
// 发布治理与安装链供应链的变异守卫。覆盖四块：
//   · scripts/forum-announce.mjs：标题固定、幂等判据（board/删除/精确标题/--force）、记录形状（pinned）、
//     公告压缩（状态记录不进公告、6000 字上限）、远端 python（先备份 posts.jsonl）；
//   · scripts/gen-sha256sums.mjs：按版本过滤安装包、标准 sha256sum 格式（两空格/排序）、源码归档识别（版本+mac zip 排除）、
//     install.sh 必须入清单、--dry-run 不写盘、缺源码归档 fail-closed；
//   · README / 文档：README 安装 URL 钉 v0.14.0（不得回退 main）、tag 固定说明；RELEASE-POLICY 的 patch 纪律与
//     RC soak ≥24h；RELEASE-CHECKLIST 的「发版后必做」论坛公告与 sha256sum -c；INSTALL-SUPPLY-CHAIN 的「尚不校验」如实边界；
//   · 覆盖率基线：地板 74.8% 不抬升、srcFiles 108、describeBaselineMeta 版本落后提示、buildBaseline 写 version。
//
// 断言来源：test/forum-announce.js（11 项）、test/release-governance.js（10 项）；基线均纯本地（无网络/无 ssh）。
// 判据：每条变异先跑未变异基线；基线绿 + 变异后任一断言失败即抓到（expect 只做归因）。
//
// 用法：node test/mutate/batch135-release-governance.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const FORUM = () => M.suite('test/forum-announce.js');
const GOV = () => M.suite('test/release-governance.js');

// ─────────────────────────────────────────────────────────────────────────────
// scripts/forum-announce.mjs —— 8 条
// ─────────────────────────────────────────────────────────────────────────────

// ① 标题不再固定「发布说明」：公告与 --dry-run 的幂等判据（同标题）对不上
M.mutate({
  name: '① forum：announcementTitle 的固定后缀被改（发布说明 → 发布公告）',
  file: 'scripts/forum-announce.mjs',
  from: '  return `MingDao Harness v${normalizeVersion(version)} 发布说明`;',
  to: '  return `MingDao Harness v${normalizeVersion(version)} 发布公告`; // 变异：标题不再固定',
  expect: ['标题必须固定为 MingDao Harness'],
  run: FORUM,
});

// ② 幂等判据把「已删除帖」也算作已存在 → 删除后重发会被错误 skip
M.mutate({
  name: '② forum：findExistingAnnouncement 忽略 deleted 标记（已删除帖也算已存在）',
  file: 'scripts/forum-announce.mjs',
  from: '    if (p.deleted === true) continue;',
  to: '    // 变异：已删除帖也算已存在',
  expect: ['应命中 announce 板块未删除'],
  run: FORUM,
});

// ③ 幂等判据忽略板块：其它板块的同标题帖会让公告被误判为已发
M.mutate({
  name: '③ forum：findExistingAnnouncement 忽略 boardId（feedback 同标题也算已存在）',
  file: 'scripts/forum-announce.mjs',
  from: "    if (p.boardId && p.boardId !== 'announce') continue;",
  to: '    // 变异：不限制板块',
  expect: ['应命中 announce 板块未删除'],
  run: FORUM,
});

// ④ 公告不置顶（pinned:false）：论坛公告沉底，用户看不到最新版本说明
M.mutate({
  name: '④ forum：buildPostRecord 的 pinned 改为 false（公告不置顶）',
  file: 'scripts/forum-announce.mjs',
  from: '    pinned: true,',
  to: '    pinned: false, // 变异：公告不置顶',
  expect: ['公告必须置顶'],
  run: FORUM,
});

// ⑤ 状态记录（机器记录）被公告出去：把内部状态行当用户内容发布
M.mutate({
  name: '⑤ forum：buildAnnouncement 不再截断「## 状态记录」（机器记录进公告）',
  file: 'scripts/forum-announce.mjs',
  from: '    if (/^##\\s+状态记录/.test(line)) break; // 到文件尾的机器记录，不进公告',
  to: '    // 变异：状态记录不再截断，机器记录进入公告',
  expect: ['状态记录（机器记录）不应进入公告'],
  run: FORUM,
});

// ⑥ 公告正文预算失效：直接按 maxChars 留正文，末尾「完整发布说明」地址被截掉
M.mutate({
  name: '⑥ forum：buildAnnouncement 的正文预算不再扣导语/地址/截断标记（超限时截掉发布说明地址）',
  file: 'scripts/forum-announce.mjs',
  from: "  const available = maxChars - intro.length - footer.length - 2 * 2; // 两处 '\\n\\n'",
  to: '  const available = maxChars; // 变异：不扣导语/地址/截断标记',
  expect: ['超限时仍应保留完整发布说明地址'],
  run: FORUM,
});

// ⑦ --force 被忽略：同标题已存在时永远 skip，无法追加新帖
M.mutate({
  name: '⑦ forum：decideAnnouncement 忽略 --force（已存在永远 skip）',
  file: 'scripts/forum-announce.mjs',
  from: "  return existing && !force ? 'skip' : 'publish';",
  to: "  return existing ? 'skip' : 'publish'; // 变异：--force 被忽略",
  expect: ['--force 时允许追加'],
  run: FORUM,
});

// ⑧ 远端脚本不备份 posts.jsonl：写坏/写重复时没有回滚副本
M.mutate({
  name: '⑧ forum：远端 python 删除 shutil.copy2（写前不备份 posts.jsonl）',
  file: 'scripts/forum-announce.mjs',
  from: "  '        shutil.copy2(path, backup)',",
  to: "  '        # 变异：不备份 posts.jsonl',",
  expect: ['远端脚本必须先备份 posts.jsonl'],
  run: FORUM,
});

// ─────────────────────────────────────────────────────────────────────────────
// scripts/gen-sha256sums.mjs —— 8 条
// ─────────────────────────────────────────────────────────────────────────────

// ⑨ 安装包过滤不按版本：旧版/别版安装包混进本版 SHA256SUMS
M.mutate({
  name: '⑨ sha256sums：isReleasePackageName 不再按目标版本过滤（旧版安装包混入清单）',
  file: 'scripts/gen-sha256sums.mjs',
  from: '  return base.includes(n) || base.some((b) => n === `${b}.blockmap`);',
  to: '  return /^(?:mingdao-|MingDao\\.Harness-|mingdao-setup-).*\\.(?:exe|dmg|deb|AppImage|zip|blockmap)$/.test(n); // 变异：不限版本',
  expect: ['不得把本版安装包当成 0.13.2'],
  run: GOV,
});

// ⑩ 摘要行单空格：不是标准 sha256sum 格式（sha256sum -c 无法解析）
M.mutate({
  name: '⑩ sha256sums：formatSha256Sums 用单空格分隔（非标准 sha256sum 格式）',
  file: 'scripts/gen-sha256sums.mjs',
  from: '    lines.push(`${hash}  ${name}`);',
  to: '    lines.push(`${hash} ${name}`); // 变异：单空格',
  expect: ['SHA256SUMS 必须是标准 sha256sum 格式'],
  run: GOV,
});

// ⑪ 清单不排序：同一批产物两次生成顺序不同，无法稳定比对
M.mutate({
  name: '⑪ sha256sums：formatSha256Sums 排序比较器失效（清单顺序不稳定）',
  file: 'scripts/gen-sha256sums.mjs',
  from: '    return na < nb ? -1 : na > nb ? 1 : 0;',
  to: '    return 0; // 变异：不排序',
  expect: ['SHA256SUMS 必须是标准 sha256sum 格式'],
  run: GOV,
});

// ⑫ 源码归档识别丢版本：旧版源码归档（0.13.2）也进本版清单
M.mutate({
  name: '⑫ sha256sums：isSourceArchiveName 不再校验目标版本（旧版/非本版归档当源码归档）',
  file: 'scripts/gen-sha256sums.mjs',
  from: "  return new RegExp(`^mingdao[-.]?harness[-._]v?${esc}\\\\.(?:tar\\\\.gz|tgz|zip)$`, 'i').test(n);",
  to: "  return /^mingdao[-.]?harness/i.test(n); // 变异：不校验版本",
  expect: ['不得把安装包/旧归档当源码归档'],
  run: GOV,
});

// ⑬ install.sh 没进清单：引导脚本本身不在 SHA256SUMS 覆盖范围
M.mutate({
  name: '⑬ sha256sums：collectReleaseFiles 不再把 install.sh 收进清单',
  file: 'scripts/gen-sha256sums.mjs',
  from: "  picked.push({ file: path.resolve(installSh), name: path.basename(installSh), kind: 'installer-script' });",
  to: '  // 变异：install.sh 不进清单',
  expect: ['清单必须包含 install.sh'],
  run: GOV,
});

// ⑭ --dry-run 也写盘：干跑不再安全（会覆盖已有 SHA256SUMS）
M.mutate({
  name: '⑭ sha256sums：--dry-run 分支被绕过（干跑也写 SHA256SUMS）',
  file: 'scripts/gen-sha256sums.mjs',
  from: '  if (dryRun) {\n    // 干跑：stdout 只输出清单本身（可直接重定向），摘要走 stderr，不写任何文件。',
  to: '  if (false) { // 变异：dry-run 也写盘\n    // 干跑：stdout 只输出清单本身（可直接重定向），摘要走 stderr，不写任何文件。',
  expect: ['--dry-run 应标记 dryRun'],
  run: GOV,
});

// ⑮ 缺源码归档不报错：生成「只有安装包」的残缺清单，供应链覆盖静默缩水
M.mutate({
  name: '⑮ sha256sums：缺源码归档时不再 fail-closed（静默生成残缺 SHA256SUMS）',
  file: 'scripts/gen-sha256sums.mjs',
  from: '  if (sourceCount === 0 && !allowMissingSource) {',
  to: '  if (false) { // 变异：缺源码归档也放行',
  expect: ['没找到 v0.14.0 的源码归档'],
  run: GOV,
});

// ⑯ 缺 install.sh 不报错：引导脚本缺失仍生成清单
M.mutate({
  name: '⑯ sha256sums：install.sh 缺失检查被移除（缺引导脚本仍继续）',
  file: 'scripts/gen-sha256sums.mjs',
  from: '  if (!installSh || !fs.existsSync(installSh) || !fs.statSync(installSh).isFile()) {',
  to: '  if (false) { // 变异：不检查 install.sh 是否存在',
  expect: ['找不到 install.sh'],
  run: GOV,
});

// ─────────────────────────────────────────────────────────────────────────────
// README / 文档 —— 7 条
// ─────────────────────────────────────────────────────────────────────────────

// ⑰ README Gitee 安装命令回退 main：引导脚本变回可变分支
// v0.14.1（tag 树实测）：锚点不写死版本号（此前写 raw/v0.14.0 → bump 后 README 变 v0.14.1，
// 变异点找不到 → shard 失败）。只替换 `.../raw/` 前缀为 `.../raw/main/`，bump 后仍能命中；
// 回退结果含 `raw/main`，由 release-governance 的「不得出现 raw/main」断言捕获。
M.mutate({
  name: '⑰ README：Gitee 安装命令从 raw/<tag> 回退到 raw/main（M-14 回归）',
  file: 'README.md',
  from: 'https://gitee.com/MingDaoTCM/MingDao-harness/raw/',
  to: 'https://gitee.com/MingDaoTCM/MingDao-harness/raw/main/',
  expect: ['README 不得再出现 raw/main'],
  run: GOV,
});

// ⑱ README 去掉「tag 固定版本」说明：用户不知道装的是钉定版本 / 升级走 mingdao update
// v0.14.1：锚点只取到冒号前，不写死版本号（bump 后仍命中）。
M.mutate({
  name: '⑱ README：删除「tag 固定版本」说明（安装处不再提示钉 tag 与升级方式）',
  file: 'README.md',
  from: '> **tag 固定版本**：上面 URL / 克隆命令里的',
  to: '> **版本说明**：上面 URL / 克隆命令里的',
  expect: ['README 必须注明「tag 固定版本」'],
  run: GOV,
});

// ⑲ RELEASE-POLICY 的 RC soak 从 24h 缩到 2h：预发验证窗口失效
M.mutate({
  name: '⑲ RELEASE-POLICY：RC soak ≥24h 被改成 ≥2h（预发验证窗口失效）',
  file: 'docs/RELEASE-POLICY.md',
  from: '**RC soak ≥24h**',
  to: '**RC soak ≥2h**',
  expect: ['RELEASE-POLICY 必须写明 RC soak ≥24h'],
  run: GOV,
});

// ⑳ RELEASE-POLICY 放松 patch 纪律：允许 patch 承载功能（v0.13.2 的老问题回归）
M.mutate({
  name: '⑳ RELEASE-POLICY：patch 仅缺陷修复 → patch 可承载功能（M-13 纪律失效）',
  file: 'docs/RELEASE-POLICY.md',
  from: 'patch 仅缺陷修复，minor 承载功能（patch 不得夹带功能）',
  to: 'patch 可承载功能，minor 也可承载功能（patch 不再限制）',
  expect: ['RELEASE-POLICY 必须写明「patch 仅缺陷修复」'],
  run: GOV,
});

// ㉑ RELEASE-CHECKLIST 把论坛公告从「发版后必做」降为「可选」
M.mutate({
  name: '㉑ RELEASE-CHECKLIST：论坛公告从「发版后必做」降为「可选」（用户要求回归）',
  file: 'docs/RELEASE-CHECKLIST.md',
  from: '### 3.5 发版后必做：论坛公告（v0.14.0 起；自动 + 幂等）\n\n> 用户要求「以后官网论坛公告自动补上最新版本说明文档」。**发版后必做**（不是可选）',
  to: '### 3.5 论坛公告（v0.14.0 起；自动 + 幂等）\n\n> 用户要求「以后官网论坛公告自动补上最新版本说明文档」。**可选**（不是必须）',
  expect: ['RELEASE-CHECKLIST 必须把论坛公告标为「发版后必做」'],
  run: GOV,
});

// ㉒ RELEASE-CHECKLIST 去掉 sha256sum -c 校验命令：生成清单但不验证
M.mutate({
  name: '㉒ RELEASE-CHECKLIST：删除 sha256sum -c SHA256SUMS 校验命令（只生成不校验）',
  file: 'docs/RELEASE-CHECKLIST.md',
  from: '(cd <downloads 目录> && sha256sum -c SHA256SUMS)   # macOS: shasum -a 256 -c SHA256SUMS',
  to: '# 变异：跳过 sha256sum 校验',
  expect: ['RELEASE-CHECKLIST 必须要求 sha256sum -c 校验'],
  run: GOV,
});

// ㉓ INSTALL-SUPPLY-CHAIN 把「install.sh 尚不校验 SHA256SUMS」谎报为「已校验」
M.mutate({
  name: '㉓ INSTALL-SUPPLY-CHAIN：把 install.sh 尚不校验 SHA256SUMS 写成「已校验」（夸大边界）',
  file: 'docs/INSTALL-SUPPLY-CHAIN.md',
  from: '1. **`install.sh` 尚不校验 `SHA256SUMS`（v0.14.0 仍待做）**',
  to: '1. **`install.sh` 已校验 `SHA256SUMS`（v0.14.0 已做）**',
  expect: ['INSTALL-SUPPLY-CHAIN 必须如实写'],
  run: GOV,
});

// ─────────────────────────────────────────────────────────────────────────────
// 覆盖率基线元数据（L-04）—— 4 条
// ─────────────────────────────────────────────────────────────────────────────

// ㉔ 地板被悄悄抬到 76.0%：功能开发期会误伤新代码（本轮明确不抬）
M.mutate({
  name: '㉔ coverage：基线地板 code-lines 74.8% → 76.0%（本轮不应抬升地板）',
  file: 'scripts/coverage-baseline.json',
  from: '      "pct": 74.8',
  to: '      "pct": 76.0',
  expect: ['地板 code-lines 必须保持 74.8%'],
  run: GOV,
});

// ㉕ srcFiles 元数据回退到 103：L-04 的旧元数据回归
M.mutate({
  name: '㉕ coverage：baseline.srcFiles 112 → 103（L-04 元数据回退）',
  file: 'scripts/coverage-baseline.json',
  from: '  "srcFiles": 112,\n  "note": "v0.15.0 元数据刷新',
  to: '  "srcFiles": 103,\n  "note": "v0.15.0 元数据刷新',
  expect: ['基线 srcFiles 必须更新为 v0.14.2+v0.15.0 M-08 实测的 112'],
  run: GOV,
});

// ㉖ describeBaselineMeta 永不提示：版本/文件数落后被静默吞掉（L-04 的提示能力失效）
M.mutate({
  name: '㉖ coverage：describeBaselineMeta 恒返回 stale:false（版本/文件数落后不再提示）',
  file: 'scripts/coverage-report.mjs',
  from: "  return { stale: hints.length > 0, hints, detail: hints.join('；'), baselineVersion: baseVer, baselineSrcFiles: baseCount };",
  to: "  return { stale: false, hints, detail: hints.join('；'), baselineVersion: baseVer, baselineSrcFiles: baseCount }; // 变异：永不提示",
  expect: ['基线版本落后于当前 package 版本时必须提示'],
  run: GOV,
});

// ㉗ buildBaseline 不写发布版本 version：--update-baseline 后元数据永远缺失，提示失效
M.mutate({
  name: '㉗ coverage：buildBaseline 不写发布版本 version（--update-baseline 后元数据缺失）',
  file: 'scripts/coverage-report.mjs',
  from: '    version: releaseVersion || 1,',
  to: '    version: 1, // 变异：不写发布版本 version',
  expect: ['buildBaseline 应写入 version'],
  run: GOV,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
