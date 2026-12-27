# v0.13.2 发布门禁机器化 + 桌面更新 TOCTOU：做到哪、还差什么

> 依据：`v0.12.5审计/MingDao-Harness-v0.12.5-代码审计报告.md` **M-05**（桌面更新 TOCTOU）与 **M-15**（发布门禁）。
> 原则：**未做就写未做**；"已修"必须指到实现 + 测试 + 变异；"机器化"必须指到 workflow/脚本里的失败即红的断言。
> 覆盖版本：v0.13.2（与 UOS 20 安装器 argv 修复同一版）。

## 0. 一页结论

| 子项 | 状态 | 机器证据 |
| --- | --- | --- |
| M-05(a) 验签 `await` 期间退出可安装未验签包 | **已修** | `desktop/update-verify.js` 状态机 + `desktop/main.js` 入口置 false；`test/desktop-update-guard.js` ⑩–⑫；`batch125` |
| M-05(b) `pkexec` 授权等待期间 `.deb` 可被同用户替换 | **已修（pkexec 分支）**，系统安装器分支有明示边界 | root 侧 `sha512sum` 复验 root 专属副本后 `dpkg -i` 该副本；`test/deb-update.js` ⑪g–⑪i、⑰；`batch125` |
| M-15 tag 树 = main | **已机器化** | `desktop.yml` test job「断言 tag 树 = main」；`test/release-gates-0.13.2.js` 行为级 5 场景 |
| M-15 npm tarball 全文件比对 | **已机器化** | `scripts/verify-npm-tarball.mjs`：tag 树 `npm pack` 清单 vs registry tarball 逐文件 sha256；`test/verify-npm-tarball.js`；实测 0.13.1 = 170/170 |
| M-15 npm OIDC trusted publishing / `--provenance` | **未做** | 需 npm 侧配置（见 §3.2）——不能只改仓内脚本 |
| M-15 tag 签名（annotated tag 未签名） | **未做** | 需密钥与签名流程（见 §3.3） |
| M-15 禁止移动已发布 tag | **未做（仅流程约定）** | 无机器记录比对（见 §3.4） |
| M-15 `prepublishOnly` 仅三套测试 | **未改** | 仍 smoke + e2e-local + e2e-schedule（见 §3.5） |

## 1. M-05 桌面更新 TOCTOU

### 1.1 (a) `autoInstallOnAppQuit` 在验签 `await` 期间仍为 true

**漏洞**：`update-downloaded` → `await verifyDownloadedUpdate(info)`（取 `.sig` 要联网，可能几秒）→
只在**验签失败**分支才 `autoUpdater.autoInstallOnAppQuit = false`。等待期间它仍是 electron-updater 的
默认 `true` → 用户退出即安装**尚未验签**的包。

**修**：
- 纯函数状态机（单源）`desktop/update-verify.js`：`UPDATE_INSTALL_GATE_STATES`、
  `autoInstallOnAppQuitForState(state)`（**只有 `confirmed` 为 true**）、`nextUpdateInstallState(state, event)`。
  状态：`idle → entered → verified → confirmed`，另有 `rejected` / `cancelled`；`entered` 不可 `confirm`。
- `desktop/main.js` 的 `update-downloaded` 处理器：**入口、任何 `await` 之前** `nextUpdateInstallState('idle','download-complete')`
  → `entered` 并立刻把 `autoInstallOnAppQuit` 置 `autoInstallOnAppQuitForState(entered)`（= false）。
  验签后转 `verified` / `rejected`（都 false）；用户点「立即重启安装」才转 `confirmed` → true，紧接 `quitAndInstall()`；
  用户点「稍后」转 `cancelled` → false 并 return。拒绝分支仍显式再写一次 `= false`（不依赖入口顺序）。
- 测试：`test/desktop-update-guard.js` ⑩（穷举 (state,event)：只有 `verified + confirm` 能进入 `confirmed`，
  非 `confirmed` 一律 false）、⑪（入口赋值必须早于 handler 里第一个 `await`；无裸 `= true`）、
  ⑫（只有 response 0 经 confirm 才 true + `quitAndInstall`；取消分支转 cancelled 并 return）。
  源码级 + 状态机级双守卫；`test/mutate/batch125` 把入口顺序/状态机改回缺陷必须红。

### 1.2 (b) `pkexec` 授权等待期间 `.deb` 被同用户进程替换

**漏洞**：v0.11.0 只在 `spawn` 前由父进程 `readFile` 复验；复验通过 → `pkexec` 弹密码框的几十秒里，
同用户进程可把 `/tmp` 下的 `.deb` 替换 → root 的 `dpkg -i` 装替换包。

**修（方案 1：特权侧复验；hash 来自 feed，不是本地可变文件）**：
- `desktop/deb-update.js`：`PRIVILEGED_VERIFY_INSTALL_SCRIPT` + `PRIVILEGED_VERIFY_EXIT`（90/91/92）+ `sha512Base64ToHex()`。
- `installPlan` 的 pkexec 分支不再 `pkexec <dpkg> -i <deb>`，而是：
  `pkexec /bin/sh -c <脚本> sh <deb路径> <feed 的 sha512 hex> <dpkg 绝对路径>`（**argv 数组**，路径不进脚本正文）。
  `expectedSha512`（feed 的 base64）是自动 pkexec 安装的**必填**项，缺/非法直接 `TypeError`（fail-closed）。
- root 侧脚本：`set -eu`；期望 hash 必须 128 位 hex；dpkg 必须绝对路径且可执行；探测 `sha512sum`；
  `mktemp -d /tmp/mingdao-deb-verify.XXXXXX`（**不用 `$TMPDIR`**）建 root 专属 0700 目录 →
  `cp` 原 `.deb` 到副本 → 对**副本** `sha512sum` → 与 argv 里的期望值比较 →
  通过才对**同一份 root 副本** `dpkg -i`（不存在"校验 A、安装 B"的二次读取）；失败在 `dpkg` 之前非零退出；
  EXIT trap 清理副本。
- 退出码：`90` sha512 不一致（未执行 dpkg）/ `91` 缺 sha512sum 或 root 副本创建/复制/算 hash 失败 /
  `92` 期望 sha512 不可用 / `127` dpkg 非绝对路径或不可执行。`explainInstallExit` 新增 90/91/92 文案
  （明确"未执行 dpkg" + 下一步）；`main.js` 用 `stdio: ['ignore','ignore','pipe']` 捕获 root 侧 stderr，
  写 `desktop.log` 并进失败弹窗。
- 测试（`test/deb-update.js`）：
  - ⑪/⑪b/⑪c/⑪f：args 形状 = `['/bin/sh','-c',脚本,'sh',deb,hex,dpkg]`；缺/非法 `expectedSha512` 抛错；manual 不要求；
  - ⑪g：`sha512Base64ToHex` 与 crypto 同值 / 空白容忍 / 坏输入空串；`explainInstallExit(90/91/92)` 文案；
  - ⑪h：脚本静态不变量（`$1/$2/$3` argv 传参、固定 `/tmp`、对副本 hash 再装副本、`exit 90` 在 `dpkg -i` 之前、缺 sha512sum → 91、删掉 `$deb` 安装路径、路径含空格/`$`/`'`/反引号不拼进脚本）；
  - ⑪i：**真实运行** root 侧脚本（假 dpkg 记录调用）：匹配 → exit 0 且 `dpkg -i` 的是 root 副本（内容一致、退出后清理）；
    授权期间文件被替换（sha 不匹配）→ exit 90 且**不调用 dpkg** + 明确 stderr；含元字符路径仍成功；
    dpkg 非绝对路径/不可执行 → 127、期望 hash 非法 → 92、缺 sha512sum → 91，均不调用 dpkg。
  - ⑰：`main.js` 把 `expectedSha512: feed.sha512` 交给 `installPlan`、argv 数组 spawn、stderr 捕获/落日志/进失败弹窗。
- **原 `spawn` 前的父进程复验保留**（readFile 后 sha512 + ed25519），作为深度防御；root 侧复验解决的是它之后的窗口。

**边界（必须知道）**：
- `system-installer` 分支（UOS 20 真机验证过的路径）**不经过** root 复验脚本：`cmd=<安装器>`、`args=[deb]`，
  以当前用户直接运行、由**系统安装器**自己提权与读取。它读的仍是 `/tmp` 下用户可写的 `.deb`——这半条路径的
  TOCTOU 由**系统安装器**（它的授权/校验/读取策略）负责，本仓代码不再有插入点。保留该分支是因为 v0.13.1/0.13.2
  真机证据：`pkexec` 会清 GUI 环境，套 pkexec 的安装器退出码 1。**未在真机验证系统安装器自身的校验强度**。
- 没有在真机（Linux 桌面 + polkit + 真 `.deb`）验证新的 `pkexec /bin/sh -c ...` 路径的授权弹窗与真实 `dpkg -i`；
  只在 macOS 上真实执行了脚本 + 假 dpkg（⑪i，Linux CI 同样执行）。UOS/DeepSeek 安装器路径无改动。
- `fallbackHint` 仍是 `sudo <dpkg> -i <路径>`（给用户手动复制的指引，不经过 root 侧脚本）。

## 2. M-15：已机器化的发布门禁

### 2.1 tag 树 = main（`desktop.yml` test job）

- `test` job 的 `actions/checkout` 加 `fetch-depth: 0`（`git merge-base` / `git diff` 需要共同祖先；浅克隆会假失败）。
- 新增步骤「断言 tag 树 = main（tag 在 main 上 + 发布路径零差异）」，排在 `tag == v${version}` 之后、
  依赖审计/preflight/smoke/run-all 之前；失败 `exit 1` → `test` job 红 → `publish`（`needs: [build, test, mutate]`）不发布：
  1. `git fetch --no-tags origin main`；
  2. `git merge-base --is-ancestor "$TAG_SHA" origin/main`，否则 `::error title=tag 不在 main 上` + exit 1；
  3. `git diff --exit-code origin/main.."$TAG_SHA" -- src test packs scripts`，非空则 `::error title=tag 树与 main 不一致` + exit 1。
- 只比发布路径：tag 之后 main 上的纯文档提交（CHANGELOG / 发布状态等）不算漂移；main 改了 `src/test/packs/scripts`
  则旧 tag 被拒。`scripts` 纳入（旧清单只写 src/test/packs）。
- 回归：`test/release-gates-0.13.2.js` ①（YAML 源码绊线：位置/顺序/fetch-depth/两条断言/原有门禁都在）
  + ②（**把 YAML 里的 shell 原样抽出来**，在临时 git 仓库跑 5 场景：tag=main ✓、main 仅文档前进 ✓、
  main 前进 src ✗、tag 不在 main ✗、tag=main tip ✓）。
- 未在 GitHub Actions 实跑验证（本地用同一段 shell 做了行为级验证；下一次 tag 是首次实跑）。

### 2.2 npm tarball 全文件 hash 比对（`scripts/verify-npm-tarball.mjs`）

- 旧实现只比对 5 个关键文件（`src/**` 大部分、`skills/`、`packs/`、文档即使漂移也 exit 0）。
- 现在：**期望清单** = `git archive <tag>` 解出的 tag 树上 `npm pack --dry-run --json --ignore-scripts` 的
  完整文件清单（不是工作树）；**实际清单** = registry 拉下的 tarball 解包后的全部文件；
  **逐文件 sha256**。tarball 少一个、多一个、差一个字节都是问题（exit 1）。
  另检查 tar 条目（必须在 `package/` 下、无重复）与版本号一致；旧 `CRITICAL` 5 个关键文件保留为额外断言。
- 支持 npm 7–11（数组）与 npm 12（按包名键的对象）的 `--json` 输出形状。
- 回归：`test/verify-npm-tarball.js`（纯函数：pack JSON 两种形状、tar 条目规范化、全文件比对
  缺失/多出/内容不同/关键文件缺失/空 tarball；源码绊线）。
- **实测（本机，真实 registry）**：`node scripts/verify-npm-tarball.mjs 0.13.1` → exit 0：
  「全文件一致（逐文件 sha256 比对 170 个文件，其中关键文件 5 个；tag 的 npm pack 清单 170 个）」
  （审计时期口径是「5 个关键文件 + 共 168/170」；现在 170/170 全覆盖）。
- 发布后仍必须跑（`docs/RELEASE-CHECKLIST.md`）；不一致 → 不改 tag，发修正版本。

## 3. M-15：未做 / 仍需外部条件的部分（如实）

### 3.1 ~~tag 树 = main~~ → 已做（见 §2.1）

### 3.2 npm OIDC trusted publishing / `--provenance`：**未做**

- 需要 **npm 侧配置**：npmjs.com 上为本包配置 Trusted Publisher（绑定 GitHub 仓库 + workflow 文件名 + 环境），
  并需要一个有 `id-token: write` 权限的 CI 发布作业。当前仓内**没有 npm publish workflow**（`npm publish` 由维护者手工执行）。
- `--provenance` 在非 OIDC 环境/未配置 trusted publisher 时会直接失败；在没配好 npm 侧之前盲加 `--provenance`
  会打断现有发布流程 → 本轮**不改**发布命令、不编造 provenance。
- 现状：npm 发布仍是人工 `npm publish` + 发布后 `verify-npm-tarball`（现已全文件）；供应链签名的这一环缺位。
- 下一步（需要负责人/外部配置）：配 npm Trusted Publisher → 新增 npm publish 的 CI job（`id-token: write`）→
  `npm publish --provenance` → 再跑全文件比对。

### 3.3 tag 签名：**未做**

- 现状：历史与当前 tag 是 **annotated tag 但未签名**（`git tag -v` 无签名可验）；最近提交也未验证签名。
- 未做原因：需要长期保管的签名密钥（GPG/SSH tag signing）与发布流程改造（`git tag -s` + workflow 里 `git verify-tag`）。
  本轮不动密钥/流程，避免破坏正在使用的 tag 门禁。
- 下一步：确定签名密钥保管/轮换 → 发布命令改 `git tag -s` → `desktop.yml` 的 tag 门禁加 `git verify-tag`（需要把公钥/允许的指纹放进仓库或 secret）。

### 3.4 禁止移动已发布 tag：**未做（仅流程约定）**

- 没有"上次已发布 tag 的 commit 记录"可比对，无法机器判断 tag 是否被强制移动。现行约定：已发布 tag 不改，
  有问题发修正版本（patch）。`verify-release` 能发现 tag/main 不一致，但不防"tag 本身被改写"。
- 下一步：发布后把 tag→commit 记录进不可变台账（如 Release 正文/`release-state` 附录），下次发布对比。

### 3.5 `prepublishOnly` 仍只跑三套：**未改**

- `package.json` 的 `prepublishOnly` 仍是 `smoke + e2e-local + e2e-schedule`；不是全门禁。
- 未改原因：全量门禁（run-all 100 套 + 变异 4 片）在本机约 25 分钟，`npm publish` 是手工单步、`prepublishOnly`
  是同步阻塞；本轮把「npm 制品必须与 tag 全文件一致」做成发布后强制核对，而发布前全门禁仍由
  `RELEASE-CHECKLIST` §一 + tag 门禁 + verify-npm-tarball 承担。是否把全门禁塞进 `prepublishOnly` 需负责人定
  （会影响每次 npm 发布时长）。
- 若后续要机器化：把 `prepublishOnly` 指向 `node scripts/preflight.mjs && node test/run-all.mjs && node scripts/doc-lint.mjs`
  （并在 checklist 里保留），或在 CI 发布 job 之前挂同一组 steps。

### 3.6 其他仍靠人 / 仍缺的

- `ci.yml` 未改：它以「tag 树 = 已在 main 通过 CI 的树」为由取消 tag 全量 CI——这个前提现在由 `desktop.yml`
  的 test job 机器断言；tag 上的 preflight/smoke/strict/doc-lint/run-all/mutate 仍在 `desktop.yml` 跑。
- 真实 npm 0.13.2 tarball 的全文件核对：等 0.13.2 发布后执行（目前实测的是 0.13.1）。
- `verify-npm-tarball` 的 tag 期望清单依赖本机 npm 版本对同一 `package.json` 的 packlist；若 npm 大版本改变
  packlist 规则可能造成假红（已支持两种 --json 形状；真红时看 diff 输出定位）。

## 4. 本轮测试 / 变异（M-05 + M-15）

- `test/deb-update.js`：24 → **31 项**（新增 ⑪g / ⑪h / ⑪i-1..4 / ⑰ 等；含真实执行 root 侧脚本的 4 组）。
- `test/desktop-update-guard.js`：9 → **12 项**（新增 ⑩ 状态机、⑪ 源码顺序、⑫ 放行/取消路径）。
- 新 `test/verify-npm-tarball.js`（6 项）与 `test/release-gates-0.13.2.js`（3 项，含 5 个 git 场景）——
  **未并入 `test/run-all.mjs`（该文件不在本道写范围）；由 lead 汇总接入**。
- 新 `test/mutate/batch125-desktop-toctou-gate.mjs`：见该文件头注释（条数/命中数由 lead 汇总进 README 的
  「变异总数」；本道不改 `test/mutate/README.md`）。
- 未验证边界：真实 Linux 桌面 polkit/`pkexec` 弹窗 + 真实 `dpkg -i` 的 root 侧脚本路径；UOS 系统安装器自身
  对 /tmp 文件替换的防护；GitHub Actions 上 `fetch-depth: 0` + 新门禁的首次实跑；0.13.2 发布后的 npm 全文件核对；
  tag 签名/OIDC 属未做项。
