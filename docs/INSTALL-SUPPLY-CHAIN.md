# 安装链供应链 pin（v0.13.2 · 审计报告3 M-05）

> 审计原话（v0.12.5 报告3 M-05）：安装链只校验了 nvm 安装器，**业务源码仍按可变的 `main` 获取且无版本/摘要约束**。
> 本文记录 v0.13.2 的改动、验证方式与**未做的边界**（不把「钉了 tag」说成「已做内容摘要/签名」）。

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
  - 发布 bump 守卫：`MINGDAO_DEFAULT_VERSION` 不得**落后**于 `package.json` 的版本（允许提前到目标 tag，当前 package 0.13.1 / 常量 v0.13.2；每次 bump 必须同步此常量，否则 §8 红）。
- 离线/就地安装路径未改：`is_repo "$SCRIPT_DIR"` 时仍就地安装、不联网；`--offline` 分支不动；npm link / 软链安装不动。

### 发布时要注意

- **每次版本 bump（`package.json`）都要同步 `install.sh` 的 `MINGDAO_DEFAULT_VERSION`**（当前已设为目标版 `v0.13.2`）；否则独立运行会去取旧 tag，§8 守卫也会红。
- `v0.13.2` 的 tag 必须先发布，独立安装默认值才能解析到；在此之前真机跑新 `install.sh` 需显式 `MINGDAO_VERSION=v0.13.1`（或先发 tag）。

## 4. 未做边界（如实）

1. **tag 名 ≠ 内容摘要**：仍没有「官方源码 sha256 / 签名清单」。同名 tag 被强推、或镜像/账号被控后返回与官方不同的源码（同时改掉 `package.json` 版本号），本改动**发现不了**；`verify_source_version` 只防「拿错版本/归档串台」，不是密码学保证。审计建议的「tag + hash / 签名」中，本次只做到 **tag**。
2. **引导脚本自身仍从 `main` 获取**（README 的安装命令，**不在本任务改动范围**）：
   - `README.md:59`（Gitee）、`README.md:65`（GitHub）的 `raw/main/install.sh`；`README.md:62` 的 `git clone` 也是默认 main。
   - 建议集成时改成 tag raw URL，例如：
     - `https://raw.githubusercontent.com/MingDaoTCM/MingDao-Harness/v0.13.2/install.sh`
     - `https://gitee.com/MingDaoTCM/MingDao-harness/raw/v0.13.2/install.sh`
     - GitCode 克隆后 `git checkout v0.13.2`（或改用 tag 归档）。
   - 在 README 改之前，「下载到的 install.sh 本身」仍是可变 `main` 的信任根；脚本内的 pin 只能保证**它去取的源码**钉在 tag。
3. **`mingdao update`（装好后的自更新）仍拉 `main`**：`src/update.js:232` 是 `git pull --ff-only origin main`（本项目自更新设计；不在 M-05 的安装源码范围内）。安装 pin 不改变自更新行为。
4. **Windows 安装器**（`install.ps1` / `install.bat`）不自动拉仓库源码（不涉及本 pin）；未改。
5. **没有做真实端到端联网安装**（会改动 `~/.mingdao/repo` 并执行 `npm link`）：本次验证是静态断言 + 抽出真实函数/解析块的 bash 行为 + 三平台 tag URL 实测；未在本机走一遍 `curl install.sh → clone → npm link` 全流程。
6. 源码包（无 `git`）路径只有 `package.json` 版本自洽 + HTTPS/TLS 与 tag 归档 URL；没有逐文件摘要/commit SHA 校验（`git` 路径由 tag 保证 commit 身份）。
7. `MINGDAO_VERSION` 覆盖会**削弱** pin（可指定任意 ref，包括 `main`）：这是给已发布 tag/预发验证的显式逃生口，不属于默认路径。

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
```
