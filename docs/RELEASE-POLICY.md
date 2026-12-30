# 发布政策（Release Policy）

> 状态：**生效中**（v0.14.0 起；2026-12-29 制定）
> 依据：v0.13.2 代码审计 §7.3「持续：版本与发布治理」、M-13（版本迭代治理）、M-14（安装链供应链）、L-04（覆盖率基线元数据）
> 执行清单：[RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md)（发版动作）；本文件是**规则**，清单是**步骤**，两者冲突时以本文件为准并同步修清单。

## 0. 一句话

**版本号是承诺，不是计数器。** patch 仅缺陷修复，minor 承载功能（patch 不得夹带功能）；发版按固定列车走；版本号/安装 URL/摘要清单由机器校验；发完版必须自动发论坛公告并把真机验收台账清零。

## 1. 语义化版本纪律

本仓库遵循 SemVer `MAJOR.MINOR.PATCH`；1.0 前 `0.x` 的 minor 是「可能有不兼容变化」的功能版本，但**仍必须**在 CHANGELOG 顶部显式标注破坏性变更与迁移说明。

| 变更类型 | 允许的版本位 | 判据（满足任一即不是 patch） |
| --- | --- | --- |
| 缺陷修复（含安全修复） | **patch** | 仅修复与文档/测试同步；**无**新用户可见行为、新配置项/字段、新命令/参数、新协议字段、默认行为变化、数据结构迁移 |
| 新功能 / 新配置 schema / 新协议字段 / 新 UI 入口 / 默认行为变化 / 结构拆分带来的行为变化 | **minor** | 任何一项用户可感知的新增或变化；新增公开导出/API 同理 |
| 破坏性变更（不兼容） | **major**（1.0 前在 minor 中显式标注） | 需要迁移说明；CHANGELOG 顶部必须有「破坏性变更」段与迁移步骤 |
| 纯文档 / 测试 / CI / 依赖审计（不改运行时行为） | patch（可并入随后的版本） | 不得借 patch 夹带功能 |

**反面教材（本政策直接起因）**：v0.13.2 标为「patch」，实际包含 U4 虚拟化/SSE 重连、H-07 会话切换状态机、M-11 token budget、M-12 增量落盘、M-14 异步 IO、M-08 附件等大量新行为；v0.13.1 的 UOS 修复同日被 v0.13.2 纠正。按本政策，这两版应走 minor 或修正 patch 范围。**v0.14.0 是 minor**（新功能 + 结构/治理项）。

**发版前范围检查（人工确认，写进发版记录）**：列出自上个 tag 以来触及 `src/**`、`desktop/**`、`packs/**`、`config schema` 的提交；逐条落到上表。拿不准 → 按 minor 发。禁止「patch 版本承载功能」再次发生。

**破坏性变更**：CHANGELOG 对应版本章节第一段标「**破坏性变更**」并给迁移说明；发布说明同步；论坛公告保留该段。1.0 之前同样适用。

## 2. 发布列车（固定窗口 + RC soak）

- **固定窗口**：常规 minor 与常规 patch 每周固定窗口发布（当前约定：**周三**；与 [internal/RELEASE-TRAIN.md](internal/RELEASE-TRAIN.md) 不冲突时以本文件为准）。窗口外不发常规版。
- **RC 预发**：minor 必须先出 `vX.Y.Z-rc.N`（npm 用 `--tag rc` / 预发布标签，不推 `latest`），**RC soak ≥24h** 且覆盖真机冒烟（至少 Linux/macOS/Windows 各一台或 CI 对应腿 + 本机人工验收）后才可转正式版。
- **hotfix 例外**：紧急 hotfix 可走窗口外，但必须 ① 在发布说明写明「紧急修复」与原因；② 补一条状态记录；③ 若同日对同一 minor 连发多个版本，必须在发布说明/状态记录里说明为何不合并。**不得**同日无说明连发多个补丁（v0.13.2 审计：2026-12-13 五版、2026-12-27 三版）。
- **安全修复**：可豁免窗口与 RC soak，但仍需 release notes 标注「安全修复」、受影响版本与升级建议；不得借安全之名夹带功能。
- **发布节奏的上限**：同一 minor 一天最多一个正式版；RC 不计入。镜像/npm/官网/论坛是同一批产物，半发布状态按 [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md) §3.4 处理。

## 3. 单一真源（CHANGELOG 与发布说明）

- **唯一时间线**：`CHANGELOG.md` 是版本历史唯一真源；每个版本**恰好一个** `## vX.Y.Z` 章节。目标由 `doc-lint` 断言版本章节唯一（当前 v0.13.2 仍有重复章节待清理，见 §4 表格的待办状态）。禁止手写重复章节。
- **生成方式**：CHANGELOG 由脚本从提交/版本标签（或 PR 标签）生成/追加；`scripts/bump-changelog.mjs` 是当前入口，`version` 生命周期钩子负责写入。版本章节的日期、标题、变更条目由脚本产出，人只审阅与补充迁移说明。
- **发布说明**：`RELEASE-NOTES-<version>.md` 是面向用户的该版本说明（三平台 Release 正文与论坛公告共用来源）。它必须与 CHANGELOG 该版本章节内容一致（同一批变更），不得只改一处。
- **RELEASE-NOTES 归入 `docs/release-notes/` 迁移计划**（M-12/M-13 要求；本版先落规则与兼容读取，不搬历史文件）：
  1. **阶段 0（当前，v0.14.0）**：根目录 `RELEASE-NOTES-*.md` 保持不动；`scripts/forum-announce.mjs` 已同时支持 `RELEASE-NOTES-<v>.md` 与 `docs/release-notes/RELEASE-NOTES-<v>.md`（根目录优先）。迁移不改变任何现有脚本行为。
  2. **阶段 1（v0.14.x 内）**：新建 `docs/release-notes/`；把历史版本（除当前版本）`git mv` 进去；同步更新所有读取方：`scripts/release-state.mjs`、`scripts/verify-release.mjs`、`scripts/publish-mirror-releases.sh`、`scripts/bump-changelog.mjs`、`scripts/forum-announce.mjs`、`test/release-state.js`、`test/release-scripts.js`、`test/verify-release.js`。`RELEASE-NOTES-<current>.md` 暂留根目录作为兼容入口。
  3. **阶段 2（下个 minor 前）**：根目录只保留 `CHANGELOG.md` 与当前版本发布说明；`doc-lint` 断言根目录非当前版本的 `RELEASE-NOTES-*` 为 0，且 `docs/release-notes/` 内每个版本唯一。
  4. **阶段 3**：停止在根目录新增发布说明；新版本直接写 `docs/release-notes/`，根目录仅保留一个指向当前版本的说明或软链。
  5. 迁移完成前，**任何**读取 `RELEASE-NOTES-*.md` 的脚本都必须走「根目录 → `docs/release-notes/`」双路径解析，禁止只认单一路径。

## 4. 版本验证机器化

**发版前/发版后必须由机器校验的项**（失败即红；命令在 [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md)）：

| 不变量 | 机器检查（现状） | 状态 |
| --- | --- | --- |
| tag ↔ `package.json` ↔ `desktop/package.json` ↔ `install.sh` 的 `MINGDAO_DEFAULT_VERSION` 一致 | `desktop.yml` tag==version + `scripts/sync-versions.mjs`；`test/install-sh-supply-chain.js` / `test/live-contract-logic.js` 断言 install.sh 常量不落后；`scripts/verify-release.mjs` 校验四平台 tag/main | 已机器化（install.sh 常量需每次 bump 手动同步，测试兜底） |
| README 安装 URL 绑定**当前 tag**（不得指向可变的 `main`；当前钉 `v0.15.0`） | `test/release-governance.js`（无 `main` 安装 URL、三平台 URL 钉 `v0.15.0`）；发布前由发版人把 README 的 tag 与待发版本对齐 | 已做（v0.14.0 起；v0.15.0 已同步）；后续版本 bump 时同步更新并把断言改为当前 tag |
| 发布产物摘要清单 `SHA256SUMS`（三平台安装包 + install.sh + 源码归档） | `node scripts/gen-sha256sums.mjs <version> --dir <downloads>`；`sha256sum -c SHA256SUMS` | 已做（v0.14.0）；**install.sh 自身引导校验仍待做** |
| 更新包来源签名 `.sig` | `scripts/publish-update-sigs.mjs` + `desktop/update-verify.js`（ed25519，钉公钥）；feed 与 `.sig` 顺序见清单 | 已机器化（发布链路）；OS 代码签名/公证仍待做 |
| npm 包内容 = tag 树 | `node scripts/verify-npm-tarball.mjs <version>`（全文件 sha256） | 已机器化 |
| 四平台一致（GitHub/Gitee/GitCode/npm） | `node scripts/verify-release.mjs <version>`（exit 0/1/2 三态） | 已机器化 |
| tag 树 = main（发布路径零差异） | `desktop.yml`「断言 tag 树 = main」 | 已机器化（v0.13.2 起） |
| 版本章节唯一 / README 安装 URL 不指向 `main` / 文档不漂移 | `scripts/doc-lint.mjs`（模块数、模型 id 等）；`test/release-governance.js`（README URL/文档边界） | **部分已机器化**：README URL 断言在本版测试；版本章节唯一断言待并入 doc-lint（当前 CHANGELOG 的重复章节待清理） |
| npm OIDC trusted publishing / `--provenance` | 无 | **运维待办**（启用步骤见 §9.1；需 npmjs 侧 Trusted Publisher + CI `id-token: write` 发布作业；未配好前不盲加 `--provenance`） |
| tag 签名（`git tag -s` + workflow `verify-tag`） | 无（现为未签名 annotated tag） | **运维待办**（启用步骤见 §9.2；需签名密钥与密钥管理） |
| 禁止移动已发布 tag | 无机器记录比对（仅流程约定） | **待做**（发布后记录 tag 指向的 commit；异常发修正版本） |

**发布流程中的顺序**：`npm run typecheck` + `node scripts/preflight.mjs` + `node scripts/doc-lint.mjs` + 全量测试/变异 → README/安装文档 pin 到目标 tag → 人工验收 → tag → Desktop 构建/Release → MirrorSync → `publish-update-sigs` → feed/官网 → `gen-sha256sums` 生成 `SHA256SUMS` 并发布 → `verify-release` + `verify-npm-tarball` → 论坛公告。

## 5. 用户反馈闭环

- **论坛公告必须自动发**：每个版本发布完成后运行 `npm run forum:announce -- <version>`（幂等：announce 板块已有同标题则 skip；`--dry-run` 先看；`--force` 仅用于确认要追加同标题新帖）。这是**发版后必做**步骤（见 [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md)）。公告正文从 `RELEASE-NOTES-<version>.md` 自动压缩（默认上限 6000 字，保留主要标题/要点），标题固定 `MingDao Harness v<version> 发布说明`。脚本细节见 [scripts/forum-announce.mjs](../scripts/forum-announce.mjs)。
- **反馈归类**：GitHub Issues / Gitee Issues / 论坛反馈按版本归类；每次 patch 发布说明写明「用户真机问题 → 根因 → 修复 → 是否需要用户确认」。真机暴露的问题不得只在内部记录。
- **真机验收台账**：[MANUAL-ACCEPTANCE.md](MANUAL-ACCEPTANCE.md) 的 ⏳/⬜ 项在发版前清零；不能清零的必须写「延期到哪个版本 + 原因 + 风险」，并在发布说明「未验证/未做」中如实列出。发版后新发现的真机问题进入下一版清单，不口头带过。
- **论坛公告与发布说明同源**：公告只从发布说明生成，不另写一份；发布说明改了，重发公告用 `--force` 前须确认旧帖是否需人工处理（脚本不编辑旧帖）。

## 6. ROI 优先级（每轮迭代的排序规则）

1. **止血**：H 级安全/数据正确性问题（如 v0.13.2 审计的 H-01/H-02/H-03）——先修，不排功能。
2. **可测试性**：补能回归的测试/变异守卫/门禁（没有守卫的修复等于没修）。
3. **结构拆分**：按 5.4 拆 `app.js` / `server.js#handleChat` / `agent.js`；结构债务未下降时**不在**巨型文件里继续加分支——每新增一个功能分支，至少要拆出对应纯函数模块并配测试。
4. **新功能**：最后。新增功能必须带发布说明、测试、真机验收项；预算按「功能随 minor 发」执行。
5. **文档/治理**：可与上述并行（低成本、高杠杆），但不能挤占 H 级修复与测试。

## 7. 违规与例外

- 违反本政策（如 patch 夹带功能、跳过 RC soak、漏发论坛公告/`SHA256SUMS`）→ 在 `CHANGELOG` 或下个版本的发布说明中记录并纠正；不追溯改写已发布版本，必要时发修正版本。
- 紧急安全修复走例外需在发布说明/状态记录注明；例外不得成为常态。
- 本政策由负责人/发版维护者执行；`doc-lint` 与测试能机器判定的条目以失败为红，其余在发版评审时人工确认并留痕。

## 8. 相关文档

- [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md)：发版逐步清单（唯一准入流程）
- [INSTALL-SUPPLY-CHAIN.md](INSTALL-SUPPLY-CHAIN.md)：安装链 pin、SHA256SUMS、未做边界
- [RELEASE-GATES-0.13.2.md](RELEASE-GATES-0.13.2.md)：发布门禁机器化的现状与缺口
- [internal/RELEASE-TRAIN.md](internal/RELEASE-TRAIN.md)：历史发版序列与补发步骤
- [MANUAL-ACCEPTANCE.md](MANUAL-ACCEPTANCE.md)：真机验收台账

## 9. npm OIDC / tag 签名：启用步骤（v0.15.0 起排期，运维待闭环）

> 这两项是**外部条件**型运维项：仓库侧代码已就绪，缺的是 npmjs 账号与签名密钥的配置。启用前**不盲加** `--provenance`，避免「发版时才发现没配」而破坏既有 `npm publish` 流程。

### 9.1 npm OIDC trusted publishing（`--provenance`）

1. npmjs.com 侧：包名 `mingdao-harness` → Settings → Access → 新建 Trusted Publisher，绑定 `MingDaoTCM/MingDao-Harness`、workflow 名 `npm-publish.yml`、分支 `main`、环境可选。
2. 仓库侧：新增 `.github/workflows/npm-publish.yml`，关键项：`permissions: { id-token: write, contents: read }`、`on: workflow_dispatch`（先手动，验证通过后再挂 tag 触发）、`npm publish --provenance --access public`（**必须从 tag 树发布**，见 RELEASE-CHECKLIST §二）。
3. 首次启用后：`npm view mingdao-harness@<v> dist-tags.latest` + `npm audit` 不变；`verify-npm-tarball` 仍照跑（它比对 registry tarball 与 tag 树，与 provenance 正交）。
4. 回退：若 trusted publishing 未就绪，维持现状（人工 `npm publish` + `verify-npm-tarball`），**不得**中途切一半。

### 9.2 tag 签名（`git tag -s` + `verify-tag`）

1. 生成 ed25519 签名子钥（或复用已脱敏的发布钥），公钥不入仓；私钥经 CI secret（`TAG_SIGNING_KEY`）注入或仅本机签。
2. 打 tag 改为 `git tag -s -m "MingDao Harness v<version>" v<version>`；`desktop.yml`/发布清单加一步 `git verify-tag v<version>`（失败即红）。
3. 边界：签名只证明「tag 由持有私钥者签发」，不能替代「tag 内容 = main」机器断言与 npm tarball 全文件比对——三者叠加才是完整供应链。

> 状态：**v0.15.0 已把上述步骤写入政策并排期**；实际启用依赖 npmjs 侧 Trusted Publisher 与签名密钥到位，届时在 RELEASE-NOTES 单独记录，不视为本版功能。
- [scripts/forum-announce.mjs](../scripts/forum-announce.mjs) / [scripts/gen-sha256sums.mjs](../scripts/gen-sha256sums.mjs)
- [CHANGELOG.md](../CHANGELOG.md)
