# 安装链供应链 pin（v0.14.0 · 审计 M-14 / 报告3 M-05）

> 审计原话（v0.12.5 报告3 M-05）：安装链只校验了 nvm 安装器，**业务源码仍按可变的 `main` 获取且无版本/摘要约束**。
> v0.13.2 把**源码取源**钉到 tag；**v0.14.0（审计 M-14）**把 README 的**引导脚本 URL** 也钉到 tag，并新增 `SHA256SUMS` 生成器。
> 本文记录这两轮的改动、验证方式与**未做的边界**（不把「钉了 tag」说成「安装器已验摘要/签名」）。
>
> **v0.15.0（2026-12-30 minor）同步**：README / README.en 的 tag pin、`install.sh` 的 `MINGDAO_DEFAULT_VERSION`、`test/release-governance.js` 的 README pin 断言同步到 `v0.15.0`（v0.14.2 已发布；机制与 `v0.14.0` 相同，本次不改 SHA256SUMS / 安装链逻辑）。
>
> **v0.16.0（2026-12-31 minor）同步**：README / README.en 的 tag pin、`install.sh` 的 `MINGDAO_DEFAULT_VERSION`、`test/release-governance.js` 的 README pin 断言同步到 `v0.16.0`（v0.15.0 已发布；机制与 `v0.14.0` 相同，本次不改 SHA256SUMS / 安装链逻辑）。

## 0. v0.14.0 更新摘要（审计 M-14）

| 项 | v0.13.2 状态 | v0.14.0 状态 |
| --- | --- | --- |
| README 的 install.sh 引导 URL | Gitee / GitHub 的安装命令仍指向可变 `main` 分支的 `install.sh`；GitCode 为默认分支克隆 | **三平台全部钉 `v0.14.0`**：Gitee `https://gitee.com/MingDaoTCM/MingDao-harness/raw/v0.14.0/install.sh`；GitHub `https://raw.githubusercontent.com/MingDaoTCM/MingDao-Harness/v0.14.0/install.sh`；GitCode 改为 `git clone --branch v0.14.0 --depth 1 …`（raw 接口有反爬）。手动克隆同样 `--branch v0.14.0 --depth 1` |
| 引导脚本下载时的版本 | 脚本本身取自可变 `main` | 脚本取自 tag 的 raw URL；脚本内 `MINGDAO_DEFAULT_VERSION` 仍须随版本 bump 同步（**v0.14.0 发版时从 `v0.13.2` 改到 `v0.14.0`**，本轮未改 `install.sh`） |
| 安装器自身校验清单 | 无 | **仍未做**（见 §4 第 1 条）：`install.sh` 不下载/不校验 `SHA256SUMS`；`SHA256SUMS` 目前供用户手动 `sha256sum -c` |
| 产物摘要清单 | 无 | **新增** `scripts/gen-sha256sums.mjs <version> --dir <downloads>` → 标准 `sha256sum` 格式 `SHA256SUMS`（7 个安装包 + 存在时的 `.blockmap` + `install.sh` + 源码归档），`--dry-run` 只打印不写 |
| README 的「升级」说明 | 未在安装处明确 | 安装处注明 **tag 固定版本**；升级跑 `mingdao update`（git 形态）或 `npm update -g mingdao-harness`（npm 形态） |

README 相关改动位于 `README.md`「Linux / macOS」「Windows」「自更新」与 `README.en.md` Quickstart；`docs/RELEASE-CHECKLIST.md` §3.2.1 写明了 `SHA256SUMS` 在发布流程中的执行时机（产物齐全后、四平台验收/论坛公告前），§3.5 是发版后论坛公告。

## 1. 旧行为（审计证据）

`install.sh` 在仓库外运行时（`curl` 下载后执行、或 `~/.mingdao/repo` 已存在时）：

- `git clone --depth 1 <repo>`：默认分支 = 可变的 `main`；
- 或下载 `<平台>/archive/main.tar.gz`（GitHub 为 `refs/heads/main.tar.gz`）——同样是可变的 `main`；
- 已有 `~/.mingdao/repo` 时 `git pull --ff-only`：永远跟远端默认分支；
- 唯一的 SHA-256 校验（v0.11.1 审计 H-6）覆盖的是 **nvm `install.sh`**（`NVM_INSTALL_SHA256`），与业务源码无关。

→ 镜像/账号被控时，一行安装命令拿到的业务源码可以变；用户无从核对「装到的是哪个版本」。

## 2. 改动（只动 `install.sh` 的取源部分；nvm 校验、离线模式、npm link 均未动）

| 点 | 旧 | 新（v0.13.2） |
| --- | --- | --- |
| 版本来源 | 无，永远 `main` | `MINGDAO_VERSION`：显式环境变量 > 仓库内 `package.json` 的版本（`v${version}`）> 内置 `MINGDAO_DEFAULT_VERSION`（`v0.13.2`，独立运行/无 package.json 时用） |
| 新克隆 | `git clone --depth 1 <url>`（main） | `git clone --depth 1 --branch "$tag" <url>` |
| 源码包 | 三平台 `main` 归档 URL | 三平台 **tag 归档 URL**（`REPO_URLS` 用 `%TAG%` 占位，`url_for` 内插） |
| 已有 `~/.mingdao/repo` | `git pull --ff-only`（跟 main） | `git fetch --depth 1 --quiet origin "$tag"` + `git checkout --quiet --detach FETCH_HEAD`；取不到/切不动 → `die`（**中止，不继续用旧树**） |
| 版本自洽 | 无 | `verify_source_version`：自动获取的源码 `package.json` 的 `version` 必须等于 tag 的 `vX.Y.Z`（不一致 → `die`）；显式覆盖成非 `vX.Y.Z` ref 时跳过 |
| 参数安全 | — | `MINGDAO_VERSION` 只允许 `[A-Za-z0-9._/-]`，不能以 `-` 开头、不能含 `..`（防拼 URL/git 选项注入）；非法 → `die` |
| 失败提示 | 「无法获取仓库…」 | 说明目标 tag、可能未发布/未同步/写错，并给出手动克隆该 tag 的出路 |

三平台 tag 归档 URL（v0.13.2 起的形态）：

- GitHub：`https://github.com/MingDaoTCM/MingDao-Harness/archive/refs/tags/%TAG%.tar.gz`
- Gitee：`https://gitee.com/MingDaoTCM/MingDao-harness/repository/archive/%TAG%.tar.gz`
- GitCode：`https://gitcode.com/MingDaoTCM/MingDao-Harness/-/archive/%TAG%/MingDao-Harness-%TAG%.tar.gz`

验证（2026-12-27，本机）：

- 对 `v0.13.1` 三个 tag URL 实发请求——GitHub `200`、GitCode `200`、Gitee `GET 200`（约 4.5MB gzip；`HEAD` 返 405 是 Gitee 的限制，`curl -fsSL` 走 GET 正常）。URL 形态确认可用。
- Gitee 实测 `git clone --depth 1 --branch v0.13.1` 成功（`package.json` version=0.13.1）；在默认 main 的浅克隆上 `git fetch --depth 1 --quiet origin v0.13.1` + `git checkout --quiet --detach FETCH_HEAD` 成功（HEAD `c960dc3`，version 0.13.1）——正是 `fetch_repo` 新路径的两条命令。
- GitHub `git clone` 本机首试 `Recv failure: Operation timed out`（网络，未重试）；其 tag 归档 URL 为 200。
- **未做**：真实跑完 `curl install.sh → clone → npm link` 的整条安装流程（会改 `~/.mingdao/repo` 与全局链接）。上两条是抽出的真实命令 + 真实远端验证。

## 3. 正确性 / 回归

- `node test/install-sh-supply-chain.js`：**6 组全绿**（nvm `v0.40.1` 钉版 + 官方 SHA-256 + 先校验后执行 + 镜像 opt-in + `bash -n` + 真实函数行为；未放宽任何既有断言）。
- `node test/live-contract-logic.js` §8：静态 + 真 `bash` 行为（26 组断言之一）——
  - `REPO_URLS` 无 `main`、三平台均为 tag 归档；真实 `url_for` 对 `v9.9.9` 输出三个 tag URL；
  - clone 必须 `--branch "$tag"`；已有仓库不得再 `pull --ff-only`、必须 fetch tag + `checkout --detach FETCH_HEAD`；
  - 抽出真实 pin 解析块用 bash 跑：无 package.json → 内置常量；有仓库 → `v${package.json.version}`；`MINGDAO_VERSION=v0.13.1` 可覆盖；非法 / 以 `-` 开头 → 非 0；
  - 发布 bump 守卫：`MINGDAO_DEFAULT_VERSION` 不得**落后**于 `package.json` 的版本（允许提前到目标 tag，当前 package 0.13.2 / 常量 v0.13.2（v0.14.0 发版时必须同步到 v0.14.0）；每次 bump 必须同步此常量，否则 §8 红）。
- 离线/就地安装路径未改：`is_repo "$SCRIPT_DIR"` 时仍就地安装、不联网；`--offline` 分支不动；npm link / 软链安装不动。

## 2.1 v0.14.0：`SHA256SUMS` 摘要清单与 README tag pin

### 生成（`scripts/gen-sha256sums.mjs`）

```bash
# 产物目录里应已有：本版 7 个安装包（+ 存在的 .blockmap）、install.sh、源码归档（tag 归档）
# 先干跑：stdout 是标准 sha256sum 清单，不写文件；摘要（stderr）列出各类文件数
node scripts/gen-sha256sums.mjs 0.14.0 --dir <downloads 目录> --dry-run
# 生成：默认写 <downloads 目录>/SHA256SUMS（--out 可改），原子写（tmp + rename）
node scripts/gen-sha256sums.mjs 0.14.0 --dir <downloads 目录>
# 同目录校验（标准 sha256sum 格式：<64hex>  <文件名>，按文件名排序）
(cd <downloads 目录> && sha256sum -c SHA256SUMS)   # macOS: shasum -a 256 -c SHA256SUMS
```

- **收什么**（只认目标版本，旧版/别版不会混入）：7 个安装包 `mingdao-setup-<v>-x64.exe`、`mingdao-<v>-{arm64,x64}.dmg`、`mingdao-<v>-amd64.deb`、`mingdao-<v>-x86_64.AppImage`、`MingDao.Harness-<v>-{arm64-,}mac.zip`，以及存在时的 `*.blockmap`；`install.sh`（显式 `--install-sh` > 产物目录里的 `install.sh` > 仓库根 `install.sh`）；源码归档（目录里的 `MingDao-Harness-<v>.tar.gz|.zip` 等 tag 归档命名，或 `--archive <path>`，可多次）。
- **不收**：不带版本号的 `latest*.yml`（可变指针，由 `gen-update-feeds` 生成，另有 `.sig` 验签体系）；`SHA256SUMS` 自身；macOS 的 `-mac.zip` 不会被误当源码归档。
- **fail-closed**：缺产物目录、缺本版安装包、缺 `install.sh`、缺源码归档（默认；`--allow-missing-source` 可显式放行）都退出非 0，不生成残缺清单。
- **边界**：只生成清单，不签名、不联网下载；源码归档需发版人先下载/放置。`install.sh` 不会读取该清单。
- 回归：`test/release-governance.js`（`--dry-run` 不写盘、标准格式、版本过滤、缺项报错、`sha256sum -c` 可校验）。

### README 引导 URL（v0.14.0）

| 平台 | 安装命令（`README.md`） | 固定到 |
| --- | --- | --- |
| Gitee | `curl -fsSL -o /tmp/mingdao-install.sh https://gitee.com/MingDaoTCM/MingDao-harness/raw/v0.14.0/install.sh && bash /tmp/mingdao-install.sh gitee` | tag `v0.14.0` |
| GitHub | `curl -fsSL -o /tmp/mingdao-install.sh https://raw.githubusercontent.com/MingDaoTCM/MingDao-Harness/v0.14.0/install.sh && bash /tmp/mingdao-install.sh github` | tag `v0.14.0` |
| GitCode | `git clone --branch v0.14.0 --depth 1 https://gitcode.com/MingDaoTCM/MingDao-Harness.git MingDao-Harness && cd MingDao-Harness && bash install.sh` | tag `v0.14.0` |

`README.md` / `README.en.md` 的安装命令已全部钉到发布 tag，不再指向可变 `main` 分支（`test/release-governance.js` 断言）；安装处注明「tag 固定版本；升级跑 `mingdao update`」。升级后 `mingdao update` 仍拉 `main`（见 §4 第 3 条，行为未变）。

**发版时**：把 README 的 `v0.14.0` 与 `install.sh` 的 `MINGDAO_DEFAULT_VERSION` 同步到目标 tag；`test/release-governance.js` 当前断言 README 指向 `v0.14.0`（下一版需同步更新测试与 README，或由 doc-lint 接管）。

### 发布时要注意

- **每次版本 bump（`package.json`）都要同步 `install.sh` 的 `MINGDAO_DEFAULT_VERSION`**（当前 package 0.13.2 / 常量 `v0.13.2`；**v0.14.0 发版时必须先改到 `v0.14.0`**，否则 README 的 tag 引导脚本会去取旧 tag）；否则独立运行会去取旧 tag，`test/install-sh-supply-chain.js` / `test/live-contract-logic.js` 的 bump 守卫也会红。
- `v0.14.0` 的 tag 必须先发布，README 的 `raw/v0.14.0/install.sh` 与 `install.sh` 默认常量才能解析到；在此之前真机跑新 `install.sh` 需显式 `MINGDAO_VERSION=v0.13.2`（或先用已发布的 v0.13.2 安装命令）。

## 4. 未做边界（如实）

1. **`install.sh` 尚不校验 `SHA256SUMS`（v0.14.0 仍待做）**：清单已能生成/发布，用户可手动 `sha256sum -c SHA256SUMS`；但安装器下载归档后**不会**取同 tag 的 `SHA256SUMS` 校验再解压。`install.sh` 不在本轮改动范围。建议下轮（v0.14.x）：下载归档 → 取同 tag 的 `SHA256SUMS` → 校验失败即 `die`；同时给 `git clone` 路径加 commit SHA 校验（或等 tag 签名落地）。
2. **tag 名 ≠ 密码学身份**：`SHA256SUMS` 解决的是「下载到的文件是否与发布的清单一致」，不是「发布者是谁」。同名 tag 被强推、或镜像/账号被控后同时替换归档与 `SHA256SUMS`，本改动仍**发现不了**（`verify_source_version` 只防「拿错版本/归档串台」）。tag 签名（`git tag -s` + `git verify-tag`）与 npm provenance/OIDC 仍为**运维待办**（见 [RELEASE-POLICY.md](RELEASE-POLICY.md) §4）；在它们落地前，「tag + SHA256SUMS」是完整性校验而非来源认证。
3. **README 引导 URL 已钉 tag（v0.14.0 完成）**：Gitee/GitHub 用 `raw/v0.14.0/install.sh`，GitCode 与手动克隆用 `git clone --branch v0.14.0 --depth 1`；指向可变 `main` 分支的引导 URL 已从 README/README.en 清理，`test/release-governance.js` 断言。**仍需每次发版同步**：README 的 tag（当前 v0.14.0）与 `install.sh` 的 `MINGDAO_DEFAULT_VERSION`（当前 v0.13.2，v0.14.0 发版时改）；否则引导脚本与源码 pin 会错位。安装处的「升级跑 `mingdao update`」已注明。
4. **`mingdao update`（装好后的自更新）仍拉 `main`**：`src/update.js` 的 `git pull --ff-only origin main`（本项目自更新设计；不在安装 pin 范围内）。安装 pin 不改变自更新行为。
5. **Windows 安装器**（`install.ps1` / `install.bat`）不自动拉仓库源码（不涉及源码 pin）；未改。README 的 Windows 段落已注明克隆/归档用 `v0.14.0` tag。
6. **没有做真实端到端联网安装**（会改动 `~/.mingdao/repo` 并执行 `npm link`）：本轮验证是静态断言 + 抽出真实函数/解析块的 bash 行为 + `gen-sha256sums` 临时目录实测 + `sha256sum -c` 校验；未在本机走一遍 `curl install.sh → clone → npm link` 全流程，也未在真实 `v0.14.0` tag 上验证（tag 尚未创建；README 已前向指向 v0.14.0）。
7. **源码包（无 `git`）路径**：有 tag 归档 URL + HTTPS/TLS + `package.json` 版本自洽；`SHA256SUMS` 覆盖源码归档，但安装器不校验（见第 1 条），也没有 commit SHA 校验（`git` 路径由 tag 保证 commit 身份）。
8. **`MINGDAO_VERSION` 覆盖会削弱 pin**（可指定任意 ref，包括 `main`）：这是给已发布 tag/预发验证的显式逃生口，不属于默认路径。

## 5. 复现命令

```bash
# 默认（当前目录是仓库）→ 就地安装；独立运行默认取内置 v0.13.2
bash install.sh

# 指定已发布 tag（示例）
MINGDAO_VERSION=v0.13.1 bash install.sh github

# 守卫
bash -n install.sh
node test/install-sh-supply-chain.js
node test/live-contract-logic.js

# v0.14.0：README tag pin / SHA256SUMS / 覆盖率基线元数据（纯本地，无网络）
node test/release-governance.js

# SHA256SUMS：用临时目录放本版安装包 + install.sh + 源码归档后干跑（示例）
node scripts/gen-sha256sums.mjs 0.14.0 --dir <downloads 目录> --dry-run
# 发版后论坛公告（幂等；v0.13.2 已存在 → 应显示 skip）
node scripts/forum-announce.mjs 0.13.2 --dry-run
node scripts/forum-announce.mjs <新版本> --dry-run
```
