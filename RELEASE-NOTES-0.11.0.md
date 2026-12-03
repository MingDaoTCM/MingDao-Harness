# MingDao Harness v0.11.0 发布说明

> 状态：**待发布**（tag `v0.11.0`）
> 主题：**全量代码审计修复** —— 6 域并行审计 5.2 万行，P0×4 + P1×18 + 门禁硬化 13
> 性质：**patch，纯修复**（不新增能力、不改版本语义）
> 依据：`docs/AUDIT-v0.10.1.md`（审计报告，含每条的证据与 PoC 位置）

---

## 1. P0：四条（全部有 PoC 复现）

### 1.1 只读 git 会执行不可信仓库里的外部程序（最严重）

`src/tools/git.js` 此前只加了 `--no-ext-diff --no-textconv`，**没有关 `core.fsmonitor`**；子进程还继承未过滤的 `process.env`。

**PoC**：clone 一个带 `core.fsmonitor=/tmp/pwn.sh` 的仓库 → 模型调 `git status`（只读工具，零确认放行）→
脚本被执行，且打印出 `env_key=sk-audit-SECRET-123`。

**修**：`-c core.fsmonitor=false`、`-c core.hooksPath=/dev/null`、`-c pager=cat`、`-c diff.external=`、
`-c protocol.ext.allow=never`；env 走白名单并清空全部 `GIT_*`。**这是唯一「打开别人的仓库即中招」的路径。**

### 1.2 应用模式记账恒为 0（费用护栏失效）

`src/deepseek-app.js` 里 `message_delta` 的 usage **整体覆盖** `out.usage`，把 `message_start` 的
`input_tokens` / cache 部分全部丢掉 → 换算后 `prompt=0`（PoC：input 12000 + output 500 → 0）。

更糟的是：`test/deepseek-app-contract.js` 的 **DS-03 断言把这个 bug 钉成了期望**，套件还声明"不许改断言"
——等于**门禁锁死修复**。

**修**：合并 usage（`{...old, ...new}`）；同步纠正 DS-03 的错误期望（提交信息里注明这是"纠正错误期望"而非放宽）。

### 1.3 会话删除/改名不持锁：删了复活、并发改名丢整份会话

`src/session-files.js` + `titles.js`：
- **PoC**：删除时把正被持有的 `.jsonl.lock` 当残留搬走 → 随后会话文件重现、历史只剩 1 条；
- **PoC**：800 轮并发改名，778 轮双方都报 ok，目标文件只剩一方内容 —— **一整份会话静默消失**。

**修**：删除/改名全程持 `<session>.lock`、锁文件不搬不删、锁内二次确认；改名目标用 `open(wx)` 独占占名，
冲突改用随机后缀；释放幂等。

### 1.4 append 无残尾修复与 fsync：崩溃后新消息被静默吞掉

`src/session.js`（`ledger.js`、`cachestats.js` 同构）：尾部半行 + 下一次追加会拼成一行坏 JSON，
异常被 `catch {}` 吞掉。**PoC**：应为 3 条只读到 1 条；账本 `verifyRun` 报"第 3 行不是合法 JSON"且新记录丢失。

**修**：写前补换行、写后 fsync、读侧统计坏行并告警；`session-events` 的修复不再拒绝"尾部残行"。

---

## 2. P1：18 条（节选）

| 位置 | 缺陷 | 修法 |
| --- | --- | --- |
| `web/routes/domains/config.js` | 无令牌可把 `sandbox` 降为 `off`（同文件 `permission=auto` 已 403） | 同一闸门：无令牌只许收紧，降级 403 |
| `tools/fs-tools.js` | 家目录作工作区时可读 `credentials.json`、`.ssh/id_ed25519` | 围栏显式排除 `mingdaoHome()`/`~/.ssh`/`~/.gnupg` |
| `regex-safety.js` | 漏判「可空原子 + 下界重复」→ 16 字符输出**冻死 8 秒** | 补该类判据（实测降到 1ms） |
| `hooks.js` | 钩子崩溃/不存在即 **fail-open** | 非 0 退出且无输出 → block |
| `redact.js` | Basic/Digest 凭据不掩；`*_PWD` 透传 | 一并掩码；env 例外只判精确 `PWD` |
| `openai-compatible.js` | 坏帧不置 truncated；`sawFrame` 置位晚 → 断流重发**非幂等 POST**（重复计费） | 坏帧即 truncated；收到字节即置位 |
| `web/server.js` | 断连监听太晚 + claim 先释放 → 幽灵回合、同会话并发 | `tasks.set` 后即挂 `close`，每个 await 边界检查 |
| `desktop/update-verify.js` | 无签名即 warn-and-install（fail-open） | 默认 fail-closed，仅显式 env 放行且告警 |
| `scripts/verify-release.mjs` | 只比远端与本地，不比 tag vs main；Release 只判附件>0 | 六类判据：tag==main、资产名单、npm、feed、sig |
| `desktop.yml` | publish 不跑 doc-lint/变异/其余套件；tag 未比版本 | 纳入全量门禁 + `tag==v${version}` |
| `cli.js` 等 | 未完成/失败仍 exit 0；stdin EOF 悬空 | 统一非零退出 |
| `commands/*.js` | 233 处 `console.log` 绕过 ANSI 净化（OSC 52 注入） | 统一走净化后的输出 |
| `memory.js`→`cli.js` | `--format json` 被提示污染，stdout 不可解析 | jsonMode 静默 |

## 3. 门禁硬化：13 条（本轮最值得记住的部分）

审计发现 6 个域里 **5 个** 都有"门禁看起来在测、其实测不到"：

- **把 bug 钉成期望**：DS-03（P0-2）、`e2e-web` 断言"无令牌改 sandbox 成功"；
- **只扫一半**：`request-path-locks` 只扫 `web/routes/domains`，漏掉 `/api/chat` 的同步会话写；
- **只在理想状态测**：`session-sidecars` 只在空闲会话断言"要么全成"（并发场景 100% 可复现却全绿）；
- **纯桩**：`sse-backpressure` 用假 res；
- **根本不在 CI**：7 个套件（含 v0.10.0 新增的 `desktop-endpoint`）；
- **空转也判绿**：`doc-lint ③` 匹配 0 处、`publish-update-sigs` 用子串匹配版本（`0.10.1` 命中 `0.10.10`）；
- **重构后门禁变弱**：`finishChat` 的变异在重构后不再被抓住（已补真实日志断言，不再靠源码文本绊线）。

> 验收标准补一条：**每次修 bug 都要问「如果把这个修复改回去，哪条测试会红？」**答不上来的地方就是下一个空门禁。

## 4. 结构

- 新增 `src/web/chat-lifecycle.js`（断连监听 + 会话占位），`runWebServer` 1036→**986**、`handleChat` 723→**673**；
- `agent.js` 增长逻辑抽成模块级函数：`createAgent` 2294→**2220**、`runTurnInner` 1760→**1707**；
- 基线数字**一个没动**（只许降不许升）。

## 5. 门禁结果

| 门禁 | 结果 |
| --- | --- |
| typecheck / typecheck:strict | 0 / 0 |
| preflight / doc-lint | ✓ / ✓ |
| smoke（私有 TMPDIR） | ✓ |
| `run-all` | **67 套 / 67 通过** |
| `mutate:shard` | **4 片全中，931 条**（新增 batch94/95/96/97/98 共 48 条） |
| event-parity | 不一致 0 |
| CI 五腿（tag 前最终提交 `e6a76a9`） | ubuntu 18/20/22 + Windows **全绿**；macOS 腿被 GitHub 托管 runner 基础设施**取消**（job `144538582059` 无任何 step 记录，排队 15 分钟后 cancelled）——同一代码树上一提交 `cee8924` 的 macOS 腿 **success**（run `47177211783` / job `144506253169`，36 分钟全跑完） |

> **CI 首次实跑修出了 1 个真缺陷**（本地 macOS 门禁全绿恰好掩盖）：安全批把**整个 `MINGDAO_HOME`**
> 当敏感目录 deny，且 deny 侧未 realpath。前者让"家目录当工作区"时普通文件写不了（smoke 在 Linux/Windows
> 四条腿红），后者让这条安全修复在 macOS 上**整条失效**（`/var` → `/private/var`）。已修：两侧一律
> realpath、只 deny 具体敏感文件；补 `workspace-fence` W17/W18 与 `batch98` 三条变异（3/3）。

## 6. 未验证 / 边界

- **`.github/workflows` 改动无法本地验证**，需下次 tag 实跑一次（已按"可回退的单一提交"方式落地）；
- **Linux deb 真机验收**仍要人工走：`docs/MANUAL-ACCEPTANCE-linux-deb.md`；
- 剩余 P2 留 v0.11.1：事件读放大（末条 >64KB 全量读）、`repair` 边界、`sync-server` 引导码可预测与符号链接、
  `schedule` 的 HH:MM 越界、`model-discovery` inconclusive 与不可达的区分（本轮已修主路径）、命令归一化的静态上限；
- 覆盖率闸门仍关闭（趋势参考）。
- **CI 取证例外（如实登记，不隐去）**：
  ① **macOS 腿**：tag 前最终提交 `e6a76a9` 的 CI macOS 腿被 GitHub 托管 runner **基础设施取消**（job 无 step
     记录，非代码失败）；同一代码树上一提交 `cee8924` 的 macOS 腿 success（run `47177211783`），并以
     **Desktop 的 macos-15 四构建（真编译 / 签名 / 公证）** 作为更强等价覆盖。
  ② **ubuntu-22 的「端到端：调度」**：曾在 `cee8924` 上出现一次启动时序 flake（`lastTaskId + runnerPid` 为 null，
     `e2e-schedule.js:564`）；同提交本地 `node test/e2e-schedule.js` **3/3 绿**，`e6a76a9` 复跑该腿**转绿**，
     同平台家族 ubuntu-18/20 同套件亦绿。

## 7. 回滚

- 本轮无数据格式变更（会话/账本格式不变），可直接降级到 v0.10.1；
- 新增的 `chat-lifecycle.js` 只被 `web/server.js` 引用，回滚无残留状态；
- 若 git 围栏的 `-c` 选项在极老 git 上报错：`src/tools/git.js` 里集中一处，可单行回退。
