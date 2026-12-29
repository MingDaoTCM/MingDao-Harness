# 发版清单（Release Checklist）

> 多版本补齐的**执行顺序**见 `internal/RELEASE-TRAIN.md`（先补历史版本再有序推进，不跳步）。
> npm 首次发布/补发见该文件第 2 步（必须**从 tag** 发布，并用 `--tag backfill` 避免 latest 回退）。

> 起因：2026-09-11 明确发版纪律。**本清单是发版的唯一准入流程**——任何一步没做，就不算发布完成。
> 纪律的核心是两条：**发布前必须由人验收**，以及**发布是「四平台 + 官网」的同一批产物**，
> 不允许「GitHub 发了、镜像/npm/官网还是旧版本」这种半发布状态。
>
> **规则在 [RELEASE-POLICY.md](RELEASE-POLICY.md)**（v0.14.0 起）：patch 仅缺陷修复、minor 承载功能、破坏性变更显式标注；固定窗口 + RC soak ≥24h；版本验证机器化；用户反馈闭环。本清单是**执行步骤**，两者冲突时以政策为准并同步修清单。

### 0.1 「四平台」的定义（2026-09-13 负责人明确）

| 渠道 | 接收什么 | 怎么发 |
| --- | --- | --- |
| **GitHub** | 代码（main + tag）+ Release（安装包长期保留） | `git push origin main` + tag 触发 `desktop.yml` |
| **Gitee** | 代码（main + tag）+ Release（**不附安装包**） | `bash scripts/publish-mirror-releases.sh` |
| **GitCode** | 同上 | 同上（同一脚本） |
| **npm** | **版本化包**（不是代码分支） | `npm publish`（见 RELEASE-TRAIN §2；补发用 `--tag backfill`），**发布后必须** `node scripts/verify-npm-tarball.mjs <version>` 且 exit 0 |

> ⚠ **npm 不能「推分支」**：它只接收带版本号的包。所以「代码改动」推的是三个 git 平台，
> 而**每次发版必须四个渠道齐全**——npm 只在发版时加入。别把这两件事混为一谈。
>
> 这条纪律此前只停留在口头，于是负责人不得不专门提醒「应该推送四平台，要包括 npm，以后记住」。
> **口头约定记不住，脚本才记得住**：发版最后一步必须跑下面这条，它会把四个渠道逐项验一遍。

---

## 〇.0 最近一次发布复盘（v0.6.0，2026-09-12）

本次发布**我自己犯了两个错**，都记在这里：

1. **升版本时漏了 `desktop/package.json`** —— 被 smoke 里那条「桌面版版本必须与根一致」的
   静态护栏当场拦下（v0.4.6 审计加的版本漂移防护）。护栏起了作用，说明它值得保留。
2. **更该记的是操作失误**：我把 `node test/smoke.js | tail -1` 串进了 `&&` 链——
   **管道取的是 `tail` 的退出码**，于是 smoke 明明失败、链条照跑，我对着坏提交打了 tag，
   随后不得不删 tag 重打。教训：**判成败要看 `$?`，不要用管道尾部命令代替**；
   写成 `cmd > out 2>&1; echo $?` 或 `set -o pipefail`。

另外新增了 `MingDao-Harness-Site/scripts/update-downloads.mjs`：下载区的机械字段（版本/链接/体积/
sha256/apt 命令/平台标签）自动更新，替代手工逐个替换；数据源取 GitHub Release 的 `digest`，
保证 GitHub / 服务器 / 官网三方一致。

## 〇、铁律（三条，先记住）

1. **未自检不发版**：全门禁必须绿（见 §1）。
2. **未经人工验收不发版**：必须先在 `http://127.0.0.1:3820` 起 WebUI 让负责人实际点一遍并明确确认，
   确认之前**不创建 tag、不推 tag、不建 Release**。
3. **三平台 + 官网同一批产物**：GitHub / Gitee / GitCode 的 Release 附件与官网下载页指向
   **同一次构建**（同一批 sha256）；缺任何一处都算未发布完成。

> 附件政策（2026-09-11 修订）：**安装包长期保留**，不再从 Release 删除。
> 因此 `scripts/github-release-cleanup.mjs` 默认拒绝执行（需 `--force-delete-assets` 才动手），
> 任何「同步后清理附件」的旧步骤都不要再跑。

---

## 一、发布前自检（必做，全绿才继续）

```bash
cd MingDao-Harness
export MINGDAO_HOME=$(mktemp -d)     # 绝不动真实 ~/.mingdao

npm run typecheck                    # 期望 0 错误
npm run typecheck:strict             # 期望 当前 0 / 基线 0
node test/smoke.js                   # 期望 全部通过（当前 156+ 组断言）
node test/e2e-local.js               # 期望 全通过
node test/e2e-web.js                 # 期望 全通过
node test/e2e-schedule.js            # 期望 全通过
node test/api-contracts.js           # 期望 全通过
npm run bench                        # 期望 5 个基准 0 失败
node src/cli.js diagnose             # 自检报告（脱敏）
```

补充检查：
- [ ] `package.json` 版本号 = 本次要发布的版本；`CHANGELOG.md` 有对应条目
- [ ] `RELEASE-NOTES-<version>.md` 已写好（三平台正文共用）
- [ ] `node src/cli.js --version` 与版本号一致
- [ ] 工作区干净（`git status` 无未提交改动），且已推到 `origin/main`
- [ ] **在标准 Windows 账户（未开 Developer Mode / 非管理员）上 `npm test` 全绿**（见 §1.3）
- [ ] **版本范围检查**（v0.14.0 起，按 [RELEASE-POLICY.md](RELEASE-POLICY.md) §1）：列出上个 tag 以来触及 `src/**`/`desktop/**`/`packs/**`/配置 schema 的提交，逐条确认 patch 仅缺陷修复；任何新功能/新配置/协议字段/默认行为变化 → minor（本版 v0.14.0 为 minor）
- [ ] **README 安装 URL 钉到本次 tag**（`v<version>`；不得指向可变的 `main` 分支），`install.sh` 的 `MINGDAO_DEFAULT_VERSION` 已同步（见 [INSTALL-SUPPLY-CHAIN.md](INSTALL-SUPPLY-CHAIN.md)）；`node scripts/doc-lint.mjs` 通过
- [ ] **覆盖率基线元数据**：若版本号/`src/**` 文件数已变化，`coverage-report` 会提示「基线元数据落后」；本轮不强制抬地板，但发布说明/基线 `note` 要写明（见 [RELEASE-POLICY.md](RELEASE-POLICY.md) §4）

---

### 1.3 Windows 实机验收（必做，2026-09-23 新增）

**CI 五腿全绿 ≠ Windows 上真的能跑。** 两次真实事故都源于"CI runner 的权限/环境掩盖平台差异"：

| 事故 | 现象 | CI 为什么是绿的 |
| --- | --- | --- |
| v0.2.5 报告（e2e-web 红灯） | `%TEMP%` ⊂ `%USERPROFILE%` 导致工作目录围栏误判 | runner 的临时目录与家目录关系与普通账户不同（还叠了 8.3 短名侥幸） |
| v0.6.5 第三方评估 §4.1 / §4.3 | 标准账户下 `smoke` 崩在软链用例、`run-all` 因 `spawn('.cmd')` 同步抛 EINVAL 而崩溃（bench 的 214 条断言**从不执行**） | runner 以管理员运行，能建真符号链接；且 `npm run coverage`（run-all 的唯一入口）**只在 Linux + Node 20 那条腿上跑** |

因此把下面这条列进验收（**光靠 CI 绿不足以证明**）：

```powershell
# 在 Windows 11 的**普通账户**（未开 Developer Mode）上，仓库根目录：
npm ci
npm test            # = node test/run-all.mjs：六套套件 + 汇总表，必须全绿且有汇总表
npm run typecheck   # 0 错误
```

要点：
- `npm test` 会跑 **bench 五套（214 断言，含省钱基准回归）**——这条在 Windows 上曾经是静默空转的；
- 软链相关用例在标准账户上应**显式打印「⚠ 跳过」**而不是崩溃（能力探测见 `test/smoke.js` 的
  `makeRealSymlink`；围栏判据本身由 `test/smoke.js` §124 的**桩 fs 单测**覆盖，与平台权限解耦）；
- 若出现红色，先看是不是"平台能力差异被当成失败"，但**不要**用"加个 catch 跳过"了事：
  与安全边界相关的（围栏、路径、凭据）必须补平台无关的桩测试，见 §124 的做法。

---

### 1.1 推送后必须查 CI（硬规则，2026-09-11 教训）

**每次 `git push` 之后都要确认 CI 结果**，不能假定「本地绿了就是绿了」。本节规则来自一次真实事故：
v0.6.0 C4 起 windows 腿连续 **5 个提交**变红而无人发现——本地是 macOS，跑不到 Windows 分支；
而我没有在推送后查看结果，于是红了一个多小时才被这轮梳理发现。

#### 1.1.1 日常提交也要推三平台（2026-09-21 负责人报障）

**每一次推 main 都要推三个平台，不是只在发版时推。** 这次的现象是：GitHub 的 main 到了 `5dc7739`，
而 gitee/gitcode 还停在 `b0c872c`（上一个发布提交）——镜像上克隆到的是**过期代码**，
而「`publish-mirror-releases.sh` 会推分支」只在**发版那一刻**成立，发版之后的日常提交没人管。
这与 §3.0 ② 记的是同一类问题（那时也是"文档写了要求、脚本没落实"）。

```bash
# 用脚本推，别手敲三个 remote：推完会逐个核对远端 main 的 SHA，不一致即非 0 退出
bash scripts/push-all.sh              # 推 main 到 origin / gitee / gitcode
bash scripts/push-all.sh v0.6.5       # 额外推一个 tag（仍是三平台）
```

**验收**：输出末尾必须是 `✓ 三平台 main 已对齐 <sha>`；任一平台不一致就是**没推完**，别当成推完了。

```bash
# 查最近一次运行的五条腿（含 windows）
curl -s "https://api.github.com/repos/MingDaoTCM/MingDao-Harness/commits/<sha>/check-runs" \
  -H "Accept: application/vnd.github+json" | python3 -c "
import json,sys
for c in json.load(sys.stdin)['check_runs']:
    print(c['name'], c['status'], c['conclusion'])"
```

**日志下载不了怎么办**：`/actions/jobs/{id}/logs` 需要权限（403）。但**注解接口匿名可读**，
因此 ci.yml 的冒烟步骤已改成失败时把断言原文做成 `::error title=冒烟失败（OS / node）::<消息>`：

```bash
curl -s "https://api.github.com/repos/.../check-runs/<check_run_id>/annotations"
```

这条在 T32 的定位中当天就派上用场——没读日志就拿到了失败断言原文。

> 另一条教训（同一次事故）：跨平台断言的能力探测要对应**被测对象是否适用**，
> 而不是「能不能启动解释器」。GitHub 的 windows runner **自带 Git Bash**，
> 所以「有 bash」根本不等于「POSIX 安装器适用」。

### 1.2 发布前凭据泄露核查（每版都做，尤其涉及密钥的操作之后）

发布流程本身会经手 token（gitee/gitcode/npm），因此每版都要核查一次**它们没有进入任何产物或历史**。

```bash
cd MingDao-Harness && set -a && . ./.env && set +a

# ① 工作树（含被忽略文件）里除 .env 自身外不得出现
for n in MINGDAO_GITEE_TOKEN MINGDAO_GITCODE_TOKEN NPM_TOKEN; do
  v=$(eval echo \$$n); [ -n "$v" ] || continue
  grep -rl -F "$v" . 2>/dev/null | grep -v '^\./\.env$' | head
done

# ② git 历史里不得出现
for n in MINGDAO_GITEE_TOKEN MINGDAO_GITCODE_TOKEN NPM_TOKEN; do
  v=$(eval echo \$$n); [ -n "$v" ] || continue
  git grep -F "$v" $(git rev-list --all | head -200) 2>/dev/null | head
done

# ③ 不被跟踪、也不进 npm 包
git ls-files --error-unmatch .env >/dev/null 2>&1 && echo "✗ 被跟踪" || echo "✓ 未被跟踪"
npm pack --dry-run 2>&1 | grep -c '\.env'      # 期望 0

# ④ 诊断包脱敏（用户最可能外发的产物）：把密钥放进环境后生成报告，报告里不得出现
export DEEPSEEK_API_KEY="$NPM_TOKEN" MINGDAO_API_KEY="$MINGDAO_GITEE_TOKEN"
node src/cli.js diagnose    # 然后 grep 报告：三个 token 都不得出现
```

**v0.6.0 发布前实测结果**：① 三项均未出现；② 最近 200 个提交的历史中均未出现；
③ `.env` 未被跟踪、`npm pack` 中 `.env` 条目数 0；④ 诊断报告中三个 token 均未出现。

## 二、本机人工验收（必做，未确认不得进入 §三）

```bash
cd MingDao-Harness
MINGDAO_HOME=~/.mingdao node src/cli.js web 3820     # 或后台托管：见下
```

- 地址：**http://127.0.0.1:3820**
- 由负责人实际点一遍关键路径（对话、设置、任务面板、Pack 相关界面等），确认无误后**明确回复确认**。
- 验收期间发现问题 → 修 → 回到 §1 重新自检 → 再验收。
- 只有拿到确认，才允许执行 §三。

---

### 2.1 建议实测项（v0.6.0 新增能力，逐条可复现）

界面上点得到：
- [ ] 对话正常（模型调用、流式输出、工具卡片）
- [ ] 设置面板：模型/密钥展示正确
- [ ] 任务面板、调度面板可打开

命令行可复现（新能力，建议逐条跑一遍）：
```bash
mingdao --version
mingdao ledger list                 # 每跑完一次对话就应出现一条账本
mingdao ledger show                 # 人读明细：run.start/model.round/tool.call/…/run.end
mingdao ledger verify               # 完整性校验（改一行 → 报「前序哈希不匹配」；删尾部若干行 → 报「账本被截断」）
                                    # v0.6.2 行为变更：无封条时退 1 并报「完整性无法确认」，不再显示 ✅
mingdao ledger export --format md --out /tmp/led.md   # 导出物应搜不到密钥/私网 IP/家目录
mingdao ledger replay               # 按当前规则重判历史调用（输出四类差异）
mingdao net policy                  # 未配置时应显示「闸门未安装」——零影响
mingdao net report                  # 出网自证（含「只覆盖内核请求」的边界说明）
mingdao pack list                   # 垂域 Pack
mingdao audit                       # 原审计日志行为不变
```
日志与约束：
- [ ] 若配置了 `config.net`（`mode:block` + 空 allow），模型调用应被**明确拒绝**并给出放行指引，
      且 `mingdao net report` 里能看到这次拦截
- [ ] 若挂载了带约束的 Pack，命中红线时输出被改写，且 `mingdao ledger show` 里有 `constraint` 事件

> 验收通过 = 明确回复确认。**确认之前不创建 tag、不推 tag、不建 Release。**

### 3.0 已暴露的**流程缺口**——均已补进本清单

v0.6.0 / v0.6.1 上线后负责人与用户发现下面几个问题，都是**流程漏了一步**，不是代码缺陷：

**① 桌面版无法在线更新** —— 我把自动更新的 feed 收割到了 `/downloads/`，
但桌面版读的是官网 **`/updates/`**（`desktop/main.js` 里写明 `feed: 官网 /updates`）。
`/updates/*.yml` 还停在 0.4.5，于是应用永远认为「已是最新」。
两者格式也不同：`/downloads/` 用 GitHub 直链（CI 生成），`/updates/` 用**官网直链**（发布流程生成）。

```bash
# 已在官网仓库提供生成器，**别再手写**（手写过两次，两次都错）：
ssh mingdao-server 'bash /tmp/gen-update-feeds.sh <version> <downloads 目录> <updates 目录> https://harness.mingdao.ai/downloads'
#   源文件：MingDao-Harness-Site/scripts/gen-update-feeds.sh（scp 到服务器再跑）
#
#   /updates/latest.yml         → Windows NSIS exe
#   /updates/latest-linux.yml   → Linux AppImage（deb 不支持 electron-updater）
#   /updates/latest-mac.yml     → macOS **两个 zip**（arm64 + x64 合并成一份）
```

> ⚠ **macOS 必须是 zip，不能是 dmg**。v0.6.0 上线后用户报
> 「`ZIP file not provided`」，根因就是 mac feed 指向了 dmg——electron-updater 在 macOS 上
> 要下载 **zip** 解包替换 .app，dmg 只能手动安装。**0.4.5 的 feed 也是 dmg，所以这个错误一直存在**
> （该步由「服务器侧发布流程」生成，长期没人写对）。相应地在**收割步骤**里也要把两个
> `MingDao.Harness-<version>-{arm64-,}mac.zip` 一并放进 downloads，否则 feed 指向的文件不存在。

```bash
# 验收（三个平台各自取 feed → 下载 → 核对字节 sha512 与 size）：
for f in latest.yml latest-linux.yml latest-mac.yml; do
  curl -s https://harness.mingdao.ai/updates/$f | head -1        # 必须是新版本
done
# 注意：从 HTTP 头取 content-length 要用 `tr -d '\r'` 去掉 CR，否则 "$size" = "$act" 会假失败（我踩过）
```
**验收**：三份 `/updates/*.yml` 的 `version` 都是新版本，且 `curl https://harness.mingdao.ai/updates/latest.yml | head -1` 即为新版本。

**② 代码只推了 tag、没推分支** —— gitee/gitcode 的 `main` 仍停在旧提交（只有 tag 是新的），
用户在镜像上看到的是过期代码；同时 Gitee 的「最新版」标注也因此对不上。

```bash
# 发布时必须把分支与 tag 一起推（tag 触发 CI 构建，分支供人阅读/克隆）
git push <mirror> main:main
git push <mirror> refs/tags/v<version>:refs/tags/v<version>
```
**验收**：三平台的 `git ls-remote <url> refs/heads/main` 与本地 `main` 同 SHA；
`git ls-remote <url> 'refs/tags/v<version>^{}'` 解析到的提交也一致。

> **2026-09-12 又犯了一次，所以改成脚本硬约束。** 现象：GitHub `main` 到了 `d986d1c`，
> 两个镜像还停在 `f6b7d92` 的 `chore: release v0.6.1`。两个原因叠加：
> ① 本机**只配了 `origin`**，没有 `gitee`/`gitcode` 两个 remote，于是 `git push origin main`
> 之后镜像毫无变化；② 发布脚本当时**只推 tag**（`git push gitee "$TAG"`），从不推分支。
> 文档写了要求，但脚本没落实——**文档约束不住流程，脚本才能**。现在
> `scripts/publish-mirror-releases.sh` 会：推 tag 前先 `git push <mirror> main:main`；
> remote 缺失时**直接报错退出**（不再静默只推 tag）；并做「main 对齐检查」，
> 三处 SHA 与本地不一致就退出非 0。
>
> 一次性环境准备（SSH，不需要 token；`~/.ssh/config` 里 gitee.com / gitcode.com
> 已指向 `~/.ssh/mingdao_git`）：
> ```bash
> git remote add gitee   git@gitee.com:MingDaoTCM/MingDao-Harness.git
> git remote add gitcode git@gitcode.com:MingDaoTCM/MingDao-Harness.git
> ```
> 全量核对（**别只比 `main`**——要连全部 tag 一起比，否则漏推的 tag 看不出来）：
> ```bash
> for r in origin gitee gitcode; do git ls-remote "$r" | sort > /tmp/refs_$r.txt; done
> diff /tmp/refs_origin.txt /tmp/refs_gitee.txt && diff /tmp/refs_origin.txt /tmp/refs_gitcode.txt
> ```
> 2026-09-12 实测：三平台各 105 个 ref（分支 + 全部 tag）名称与 SHA 完全一致。

**③ 差量更新素材漏采（v0.6.2 起）** —— 此前**三个平台的自动更新每次都整包重下**
（exe 76MB / mac zip 93–101MB / AppImage 104MB）。根因不是功能没做，而是发布链路把
差量素材丢了：CI 的产物 glob 和 Release 上传的 `find` 都没有 `*.blockmap`，
自研的 feed 生成器也没写 `blockMapSize`。三平台机制**各不相同**，别按一个套路处理：

| 平台 | 差量素材 | feed 里需要的字段 |
| --- | --- | --- |
| Windows NSIS `exe` | **独立文件** `<exe URL>.blockmap` | 无 |
| macOS `zip` | **独立文件** `<zip URL>.blockmap` | 无 |
| Linux `AppImage` | **内嵌在文件尾部** | **必须** `blockMapSize` |

依据 electron-updater `providers/Provider.js#getBlockMapFiles`（按 `<安装包 URL>.blockmap`
取；旧版本块映射按「把 URL 里的新版本号替换成当前版本号」取）与
`differentialDownloader/FileWithEmbeddedBlockMapDifferentialDownloader.js`
（`偏移 = size - (blockMapSize + 4)`，**末尾 4 字节是大端 uint32 的块映射长度**）。
缺素材**不会让更新失败**——electron-updater 捕获异常后回退整包下载——所以这是一个
**静默**降级，不特意查就发现不了。

### 产物分发：首选「Actions → 对象存储」，收割只作兜底（v0.6.39 起）

**首选路径**（不占任何机器上行，实测 100 秒内跑完）：

```
Actions → MirrorSync → Run workflow → tag=v<version>
# 它做三件事：从 Release 下载资产 → 上传对象存储 → 匿名 Range 拉 1KB 断言 206
```

源站与国内镜像的 `/downloads/` 都已 **302 到对象存储**，所以**不需要再往服务器拷安装包**；
服务器本地只留最近 1–2 版做回滚（`node scripts/prune-downloads.mjs <目录> --keep 2 --apply`）。

**只有以下情况才走下面的收割兜底**：对象存储不可用、或需要把包同步回服务器本地做回滚副本。

```bash
# 采集：用脚本，别再手写 /tmp/harvest-<version>.sh（手写漏过 mac zip，见 ①）
scp MingDao-Harness-Site/scripts/harvest-release.mjs mingdao-server:/tmp/
# ⚠ token **不要**写进 ssh 的命令串（那等于放进 argv，本地与服务器的 ps 都能读到几小时，
#   与 §3.22 修掉的是同一个毛病）。经 stdin 落到 umask 077 的临时文件，用完即删：
umask 077; printf 'MINGDAO_GITHUB_TOKEN=%s\n' "$MINGDAO_GITHUB_TOKEN" > /tmp/hr.env
ssh mingdao-server 'umask 077; cat > /tmp/harvest.env' < /tmp/hr.env && rm -f /tmp/hr.env
ssh mingdao-server 'set -a; . /tmp/harvest.env; set +a; rm -f /tmp/harvest.env; \
  node /tmp/harvest-release.mjs <version> /opt/1panel/www/sites/mingdao-site/downloads'
#   · 采安装包 + *.blockmap + latest.yml/latest-linux.yml，跳过 latest-mac.yml 与 builder-debug.yml
#   · 每个文件按 GitHub 的 sha256(digest) + size 双校验，不符即删并退出非 0
#   · 末尾会打印「差量更新素材」自查（缺哪个平台的 .blockmap 会直接点名）

# 生成 feed（生成器自身也会打印同一份自查）
ssh mingdao-server 'bash /tmp/gen-update-feeds.sh <version> <downloads> <updates> https://harness.mingdao.ai/downloads'
```

**验收**：生成器输出里 Windows/mac 三项 `.blockmap` 都是 `✓`，
且 `grep blockMapSize /updates/latest-linux.yml` 有值；`/updates/latest-linux.yml` 的分区
应形如 `size: …` 后紧跟 `blockMapSize: …`。

> 收益的时间线要说清楚：差量下载需要**本机已缓存上一版的安装包**，且需要**上一版的块映射**
> 在服务器上。而 0.6.1 及以前从未发布过 `.blockmap`，所以第一个真正吃到差量的是
> **从 v0.6.2 升到 v0.6.3** 的「一路自动更新上来的」用户；手工下载安装的用户没有缓存，
> 仍然整包下载。别在发布说明里写成「更新体积立刻变小」。

**④ 发行版标题退化成裸版本号（v0.6.2 起）** —— 负责人问「为什么 Gitee 发行版只显示 `v0.6.1`」。
查下来是三件事，别混为一谈：

1. **首页「发行版」组件本来就不渲染「最新版」徽标** —— 这是 Gitee 平台行为，不是我们配错：
   对比 `y_project/RuoYi` 等仓库，首页组件用的是**完全相同的 markup**，同样没有徽标。
   发行版**列表页**与**详情页**都有「最新版」，且 API `GET /releases/latest` 返回的就是 v0.6.1。
   GitHub 首页组件会显示 `Latest` 徽标，Gitee 不会——**这个差异改不了**。
2. **真正能修的是标题**：Gitee/GitCode 的 `name` 被 `scripts/publish-mirror-releases.sh`
   直接设成了 tag（`"name": sys.argv[1]`），GitHub 侧是 `gh release create --title "$TAG"`。
   于是 v0.4.5 起三个平台的发行版标题**全是裸版本号**，而 v0.4.4 及更早（当年在 Gitee 网页上
   手工建、标题照抄 CHANGELOG）是有描述的——用户看到的「只有一个 v0.6.1」就是这么来的。
   既然是首页组件里唯一能读的信息，标题必须带描述。
3. **回填历史**：v0.4.5–v0.6.1 共 5 个版本 × 3 平台已按 `## vX.Y.Z（日期）— 描述` 回填标题
   （GitHub `PATCH /releases/{id}`；Gitee 必须带 `tag_name`+`body` 且 token 放 **query**；
   GitCode 用 `PATCH /releases/{tag}` 且载荷必须是 `{tag_name,name,body}`）。
   回填时逐项核对：正文长度与附件数**前后一致**才算成功。

```bash
# 标题取自 CHANGELOG 的 `## vX.Y.Z（日期）— 描述`，脚本已自动带上，无需手填。
# 回填历史可用既有通道（复用 CI 的 GITHUB_TOKEN，不需要本地 PAT）：
#   Actions → Desktop → Run workflow → normalize_tag 填 v0.6.0（只改正文与标题，不构建）
```

> ⚠ 提取标题**不要用 grep/sed 匹配全角「（」**：本机回填时踩到
> `grep: illegal byte sequence`（locale 相关），一旦命中就得到**空标题**，
> 而写空标题会把发行版标题真清掉（v0.6.1 当场被清空过一次，已恢复）。
> 一律用 `python3` 显式 `encoding='utf8'` 读，且**写之前必须断言标题非空**。

## 三、发布（拿到确认后）

### 3.1 打 tag 并推送（触发桌面版构建与 GitHub Release）

```bash
git tag v<version> && git push origin v<version>
```

`desktop.yml` 会在三平台构建并上传安装包到 GitHub Release；正文由工作流写入
（指向本页附件 + 官网校验值，**不再声明附件会被移除**）。

- [ ] GitHub Release 已生成，7 个安装包 + `latest*.yml` 附件齐全
- [ ] Release 正文正确（含官网链接，且无「临时暂存/自动移除」字样）

### 3.2 官网同步安装包与内容

```bash
cd MingDao-Harness-Site
# 1) 服务器 downloads/ 已收到本版本 7 个包（官网收割流程）
# 2) 机械字段交给脚本，别手改（scripts/update-downloads.mjs 已覆盖下载区 **和首页标语**）：
node scripts/update-downloads.mjs <version> --check   # 先查：标语或下载区过期会退出非 0
node scripts/update-downloads.mjs <version>           # 再改：链接/体积/sha256/平台标签/首页标语
# 3) 更新日志 / 版本号相关内容同步（展示区卡片、版本历史表属于**内容**，脚本不碰，要人写）
bash deploy.sh
```

- [ ] `site/index.html` 中版本号、每个包的 `href`、体积、`sha256` 均为**本版本**
- [ ] **首页顶部标语「零依赖 · 开放内核 vX.Y.Z」是本版本** —— 它是一句*当前版本*声明，
      最容易漏：v0.6.1 上线后它还停在 `v0.4.6`（负责人报障"版本号没更新"）。
      脚本此前只动 `#downloads` 区，现已把标语纳入机械字段，`--check` 也会查它。
- [ ] 首页无残留旧版本号——注意区分：**「vX.Y.Z 起 /（vX.Y.Z 已修复）」是历史叙述，不要改**；
      版本历史表与功能展示区的旧版本锚点也是故意的。脚本每次会列出所有旧版本号位置供扫一眼。
- [ ] `bash deploy.sh` 成功，线上页面可访问（`curl -s https://harness.mingdao.ai/ | grep 开放内核`）

### 3.2.1 发布产物摘要清单 `SHA256SUMS`（v0.14.0 起，产物齐全后、四平台验收/论坛公告前）

> 审计 M-14：安装包/源码归档/install.sh 需要一份官方摘要清单。**何时跑**：本版 7 个安装包已收割到 downloads 目录、源码归档已下载/放置、`install.sh` 取自**待发布 tag 的树**之后；在 `verify-release` 四平台验收与论坛公告之前。`SHA256SUMS` 与产物放同一目录发布（官网 `/downloads/SHA256SUMS`）。

```bash
cd MingDao-Harness
# 1) downloads 目录里应有：本版 7 个安装包（+ 存在的 .blockmap）、install.sh、源码归档（tag 归档）
#    缺源码归档时把 GitHub/Gitee/GitCode 的 tag 源码归档放进目录，或 --archive <path> 指定
# 2) 先干跑核对文件清单（stdout 是标准 sha256sum 清单，不写文件）
node scripts/gen-sha256sums.mjs <version> --dir <downloads 目录> --dry-run
# 3) 生成（默认写 <downloads 目录>/SHA256SUMS；--out 可改位置）
node scripts/gen-sha256sums.mjs <version> --dir <downloads 目录>
# 4) 同目录校验
(cd <downloads 目录> && sha256sum -c SHA256SUMS)   # macOS: shasum -a 256 -c SHA256SUMS
```

- [ ] `SHA256SUMS` 列出本版全部 7 个安装包（+ 存在的 `.blockmap`）、`install.sh`、至少一个源码归档；无旧版本/别版本文件混入
- [ ] `sha256sum -c SHA256SUMS` 全部 `OK`
- [ ] `SHA256SUMS` 已与安装包一起发布到官网 downloads（及 GitHub Release 正文/附件说明）
- [ ] **边界如实**：本轮只做到「生成并发布清单」；`install.sh` 自身的清单引导校验仍待做（见 [INSTALL-SUPPLY-CHAIN.md](INSTALL-SUPPLY-CHAIN.md)「未做边界」），不要把「有 SHA256SUMS」写成「安装器已验清单」

### 3.35 查 CI 必须带令牌（否则会把「限流」看成「还在排队」）

查 Actions 运行状态时，**匿名调用有 60 次/小时的额度**。用完之后 `GET /actions/runs` 会返回
空结果（不是报错），脚本里很容易被当成"没有该提交的运行"或"还在排队"——**得出"CI 还在跑"的
错误结论**（本仓实测：轮询了 9 分钟一直显示"排队中"，实际那次运行早已 completed success）。

```bash
set -a && . ./.env && set +a          # 用 MINGDAO_GITHUB_TOKEN（已认证 = 5000 次/小时）
curl -s -H "Authorization: Bearer $MINGDAO_GITHUB_TOKEN" \
  "https://api.github.com/repos/MingDaoTCM/MingDao-Harness/actions/runs?per_page=3"
curl -s "https://api.github.com/rate_limit"   # 自查额度：core.remaining 为 0 时上面的结果不可信
```

### 3.4 四平台一致性验收（**最后一步，缺一不可**）

```bash
cd MingDao-Harness
set -a && . ./.env && set +a          # 需要三个 token 才能读到镜像的 Release
node scripts/verify-release.mjs <version>  # 四个渠道逐项核对，任一缺失即非 0 退出
```

它逐项核对：

- GitHub / Gitee / GitCode 的 **main 与 tag 是否同一个 commit**（只比 main 会漏掉没推的 tag）；
- 三个平台的 **Release 是否存在**（Gitee 对不存在的 Release 会返回 `HTTP 200 + null 体`，
  只看状态码会把「没发布」判成「已发布」——脚本已按 body 判定）；
- **npm 是否已发布该版本**、`dist-tags.latest` 指向哪里（回填版会用 `--tag backfill`，
  latest 不指向它属正常，脚本只警告不判失败）。

- [ ] `node scripts/verify-release.mjs <version>` **退出 0**
- [ ] 若输出 `⚠ npm/dist-tags.latest` 不是本版本，确认这是有意的回填（否则 latest 需要修正）

**退出码（v0.6.26 §3.95 起区分三态，别再一律当成「发布坏了」）：**

| 退出码 | 含义 | 处理 |
| --- | --- | --- |
| `0` | `ok`：四平台同一 commit，Release 齐备，npm 已发该版本 | 通过 |
| `1` | `mismatch`：**真的不一致**（SHA 不同 / Release 或附件缺失 / npm 未发该版本） | 发布未完成，按输出逐项补齐；**不要**当成网络问题重试了事 |
| `2` | `unreachable`：**取不到**（超时 / 网络 / DNS / HTTP 5xx / 鉴权限流，以及任何 git 读失败） | **这不是发布失败，请重试**；稍等几秒重跑即可，**不是回滚信号** |

- `--retry N`（默认 2）：只对 **unreachable** 自动重试（指数退避）；`mismatch` 从不重试。
- `--timeout-ms N`（默认 20000）：单次 `git ls-remote` / HTTP 请求的超时。
- **peel 失败不算 mismatch**：拿不到 `tag^{}` 时脚本会先尝试 GitHub API 取 peeled 提交；仍取不到就按
  `unreachable`（exit 2）处理，文案写「无法确定 tag 指向的提交」——**不会**拿未 peel 的 tag 对象
  （如 `d2788e96`）去和 main 的提交比较（那必然不等，是假失败）。

> **v0.6.2 发布实测**：该脚本第一次跑报 `✗ GitHub/main 取不到`，第二次即通过——
> 是一次 `git ls-remote` 的瞬时失败。**一次网络抖动不该在发版收尾时喊狼来了**：
> 误报会训练人忽略这条告警，而它恰恰是防半发布的最后一道闸。v0.6.24 又踩到同类问题
> （关机守护把一次 `spawnSync git ETIMEDOUT` 渲染成「四平台未对齐」），因此 v0.6.26 起
> 明确分成三态：**看到 exit 2 先重试，看到 exit 1 才说明真不一致**。
> 若重试后仍是 exit 2，先确认网络与 API 额度；**不要**跳过这一步，也**不要**因此回滚发布。


### 3.3 Gitee / GitCode 同步发行（含附件）

```bash
cd MingDao-Harness
MINGDAO_GITEE_TOKEN=xxx MINGDAO_GITCODE_TOKEN=yyy \
  bash scripts/publish-mirror-releases.sh <version> RELEASE-NOTES-<version>.md
```

- [ ] 两个平台均已有对应 tag（与 GitHub 同 commit）
- [ ] 两个平台的 Release 正文与 GitHub 一致
- [ ] 附件已上传；**gitee 单文件上限 100MB**，AppImage（>100MB）会被脚本跳过并记入日志，
      该包以官网直连为准（正文已带官网链接兜底）
- [ ] 上传耗时较长（约 640MB，3–5 小时），确认脚本在服务器后台跑完且日志出现 `MIRROR_RELEASE_DONE`

### 3.4 收尾核对（防半发布）

- [ ] GitHub / Gitee / GitCode 三处 Release 均存在且正文一致
- [ ] 三处附件为**同一批 sha256**（与官网下载页一致）
- [ ] 官网下载页三平台链接均可用（抽测每个平台至少一个包）
- [ ] `git push` 后 `origin/main` 与本机一致；tag 已推送
- [ ] `SHA256SUMS` 已发布且与官网/GitHub 附件一致（§3.2.1）
- [ ] 发版后论坛公告已发（§3.5）

### 3.5 发版后必做：论坛公告（v0.14.0 起；自动 + 幂等）

> 用户要求「以后官网论坛公告自动补上最新版本说明文档」。**发版后必做**（不是可选）：每个版本发布完成后运行；脚本幂等（announce 板块已有同标题 → `已存在 → skip`），不会重复发。规则见 [RELEASE-POLICY.md](RELEASE-POLICY.md) §5。

```bash
cd MingDao-Harness
# 1) 干跑：只查重 + 打印标题/正文前 200 字，不写任何东西（已有同标题会显示 已存在 → skip）
node scripts/forum-announce.mjs <version> --dry-run
# 2) 发布：自动从 RELEASE-NOTES-<version>.md 生成公告；先备份 posts.jsonl，写后 API 回读确认
npm run forum:announce -- <version>
# 仅当确认要追加一条同标题新帖（不修改旧帖）时才加 --force：
# npm run forum:announce -- <version> --force
```

- [ ] `--dry-run` 显示标题 `MingDao Harness v<version> 发布说明`；若已有同标题则显示 `已存在 → skip`（脚本不会重复发已有公告，例如 v0.13.2）
- [ ] 正式运行输出 `✓ 已写入公告` 与 `✓ 回读确认：论坛 API 已能读到…`
- [ ] 论坛公告出现在 https://harness.mingdao.ai/forum/ 的「公告」板块且置顶
- [ ] 若确认旧版同标题需重发，先 `--dry-run` 核对再用 `--force`；脚本不编辑旧帖（论坛 API 无按标题编辑接口）

---

## 四、常见坑（都踩过）

| 坑 | 现象 | 规避 |
| --- | --- | --- |
| 用 `curl \| bash` 安装 | 下载失败时静默"成功" | 官网已改为「先下载再执行」，安装命令不要回退 |
| 附件被清理 | 第三方镜像/包管理器引用失效 | 政策已废止清理；`github-release-cleanup.mjs` 默认拒删 |
| 只发了 GitHub | 国内用户下载困难、官网是新版本而镜像还是旧版本 | §3.2 / §3.3 必须做，且用 §3.4 核对 |
| gitee AppImage 上传失败 | 单文件 >100MB 被拒，若整轮失败会连带其它包 | 脚本已逐文件判大小并跳过，看日志确认 |
| 在真实 `~/.mingdao` 上跑测试 | 污染用户配置与会话 | 自检一律 `MINGDAO_HOME=$(mktemp -d)` |
| 提交信息里的反引号/`$()` | bash 抢先展开，命令被破坏 | 提交信息用单引号 heredoc |

> **发版后（v0.6.41 起）**：把当前版本的安装包推一份到**深圳镜像**的本地目录
> （`/opt/1panel/www/mirror-downloads/downloads/`，本机→深圳实测 10MB/s，约 1 分钟）。
> 不做的话镜像会对本版 302 到对象存储，大陆用户就退回跨境链路——镜像就白建了。

> **⚠ 顺序硬约束（v0.7.1 事故）**：发布更新来源签名，**必须排在 `gen-update-feeds` 与
> `update-downloads` **之前**。签名文件来自 GitHub Release（Desktop 发布产物），只要 Release 就绪即可发；
> 而 feed/update-downloads 是把客户端**指到新版本号**的那一步。若先翻 feed 再发签名，中间有个窗口
> 让"已更新到新版的客户端"取不到 `.sig` → 弹"未验证来源签名"（v0.7.1 实测踩到：feed 已 0.7.1、
> npm 已发，`.sig` 还是 404）。
>
> 正确顺序：**Desktop 发布（Release 就绪）→ MirrorSync → publish-update-sigs → 再 gen-update-feeds + update-downloads**。
> 命令：`MINGDAO_GITHUB_TOKEN=... MDH_SITE_HOST=mingdao-server node scripts/publish-update-sigs.mjs <version>`
> 然后按验收第 ⑦ 条验一遍：取 feed 里的包名 → 下载 → 取 `/updates/<包名>.sig` → 用内置公钥验签必须通过。
> 回滚：`ssh mingdao-server 'rm -f /opt/1panel/www/sites/mingdao-site/updates/*.sig'`（立即回到"提示后照常安装"）。

## npm 发布后核对（强制，2026-11-15 事故后加）

```bash
node scripts/verify-npm-tarball.mjs <version>   # 从 registry 拉 tarball，与 tag 树**全文件**逐字节（sha256）比对
```

**为什么必须做**：v0.9.0 发布时 tag 被重打过两次（修 pack 引擎窗口 / 补打包白名单），而 `npm publish`
用的是**更早**的工作树快照 → npm 上的 0.9.0 里 `packs/example-hello/pack.json` 仍是 `>=0.4.6 <0.9`，
**恰好排除了 0.9.0 自己**（`mingdao pack install example-hello` 会拒绝加载）。
所有既有门禁都没发现，因为它们检查的是**工作树**，不是"用户实际拿到的东西"。

判据（v0.13.2 / 审计 M-15 起升级为**全文件**）：期望清单 = tag 树（`git archive`，不是工作树）上
`npm pack --dry-run --json --ignore-scripts` 的完整文件清单；实际清单 = registry tarball 解包后的全部文件。
**每个**文件都要 sha256 一致；tarball 少一个、多一个、内容差一个字节都 exit 1（旧的 5 个关键文件清单
`package.json` / `packs/example-hello/pack.json` / `packs/example-hello/pack.mjs` / `src/deepseek-app.js` /
`src/app-protocol.js` 保留为额外断言）。版本号必须等于目标版本。不一致 → **不要移动 tag**，改发一个修正版本（patch）。
（2026-12-27 实测 0.13.1：170/170 文件一致，exit 0。）

---

## 发布门禁机器化：做到哪、还差什么（v0.13.2）

> 完整版见 [RELEASE-GATES-0.13.2.md](RELEASE-GATES-0.13.2.md)。这里只列发版时必须知道的。

**已机器化（失败即红，发版必须过）**：

- **tag 树 = main**：`desktop.yml` 的 `test` job（`publish` needs 它）新增「断言 tag 树 = main」：
  `git fetch --no-tags origin main` → `merge-base --is-ancestor <tag> origin/main`（tag 必须在 main 上）→
  `git diff --exit-code origin/main..<tag> -- src test packs scripts` 为空（发布路径零差异；只比这四类路径，
  tag 之后 main 上的纯文档提交不算漂移）。该 job 的 checkout 设 `fetch-depth: 0`（浅克隆无法 merge-base）。
  旧 tag 门禁只校验 `tag == v${version}`；现在 tag 不在 main / main 改了发布路径都会在 publish 前被拒。
  回归：`test/release-gates-0.13.2.js`（YAML 源码绊线 + 把那段 shell 在临时 git 仓库跑 5 个场景）。
- **npm tarball 全文件比对**：发布后强制 `node scripts/verify-npm-tarball.mjs <version>` 必须 exit 0（见上）。
  回归：`test/verify-npm-tarball.js`。

**未做 / 仍需外部条件（不要当成已有）**：

- **npm OIDC trusted publishing / `--provenance`：未做**。需 npmjs.com 侧配置 Trusted Publisher + 一个带
  `id-token: write` 的 CI 发布作业；当前没有 npm publish workflow（人工 `npm publish`）。未配好前不盲加 `--provenance`。
- **tag 签名：未做**。现状是 annotated tag 但**未签名**；需要签名密钥与 `git tag -s` + workflow `git verify-tag` 流程。
- **禁止移动已发布 tag：仅流程约定**（无机器记录比对）；已发布 tag 不改，有问题发修正版本。
- **`prepublishOnly` 仍只跑三套测试**（smoke/e2e-local/e2e-schedule）——未改；发布前全门禁仍按 §一 + tag 门禁。
- `ci.yml` 未改（其「tag 树 = 已在 main 通过 CI 的树」前提由上面的 `desktop.yml` 断言兜住）。


---

## 发版流水线与预期耗时（v0.12.3 起）

> v0.12.1 实测 3h20m，其中约 2h 是重复的全量变异。v0.12.3 起：

| 阶段 | 位置 | 预期 | 说明 |
| --- | --- | --- | --- |
| 本地门禁 | 本机 | ~25 min | typecheck/strict/preflight/doc-lint/smoke/run-all/mutate:shard |
| CI 先行（main） | `ci.yml` 5 腿 | **~20 min** | 变异按 `shard 0..3` 分到 5 条腿，每条腿只跑一片 |
| tag | `github` | 秒级 | **不再触发全量 CI**（`ci.yml` 无 tag trigger） |
| tag 门禁 | `desktop.yml` test + mutate | **~12 min**（与 build 并行） | test：tag==version/**tag 树=main**/preflight/smoke/strict/doc-lint/run-all；mutate：4 片矩阵全量变异；publish needs 二者 |
| Desktop 构建 | `desktop.yml` build 4 台 | ~5 min | mac/win/linux 打包 |
| OSS 直传 | `mirror-sync.yml` | ~1 min | **release published 自动触发**，无需人工派发 |
| npm / 签名 / feed / 官网 / 深圳镜像 / verify | 发布清单 | ~15 min | 各步 1–3 min |

**硬不变式（打 tag 前必须成立；v0.13.2 起由 `desktop.yml` 的「断言 tag 树 = main」机器检查）**：
`git diff <main>..<tag> -- src test packs scripts` 为空（只允许版本号两处），且 tag 必须在 `origin/main` 上；
这是"tag 不再跑全量 CI"的依据。main 只前进了纯文档时仍放行；动了 src/test/packs/scripts 就拒发。

**出问题时先看哪里**：
1. CI 变异红 → 日志里 `本腿 shard i/4：N 批`，本地 `node test/mutate/shard.mjs --print-shard i/4` 复现清单；
2. tag 树红 → `desktop.yml` 的 `test` 或 `mutate` job（publish 不会执行）；
3. MirrorSync 没跑 → 检查 Release 是否 `published`（草稿不触发）；手动 dispatch 仍可补。
