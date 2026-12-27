# 人工 / 真机验收台账（v0.13.x）

> 用途：把「CI / 单测能证明的」与「必须真机、真账号才能证明的」分开记。
> **只有真实用户/维护者在真机上做过的才算 ✅**；未经确认的一律 ⏳ / ⬜，不能由单测、mock 或发布说明的推断代替。
>
> 相关：
> - [MANUAL-ACCEPTANCE-linux-deb.md](MANUAL-ACCEPTANCE-linux-deb.md)：Linux deb 安装形态的逐条人工验收清单（取消授权、网络异常、线路选择等）。
> - [LIVE-ACCEPTANCE-0.13.2.md](LIVE-ACCEPTANCE-0.13.2.md)：DeepSeek 线上契约的**真实**运行结果（2026-12-27，5 项 PASS）。
> - [INSTALL-SUPPLY-CHAIN.md](INSTALL-SUPPLY-CHAIN.md)：`install.sh` 安装源码 pin（审计 M-05）的改动与未做边界。

- 台账更新：2026-12-27（Asia/Shanghai），v0.13.2 发布前
- 图例：✅ 真机通过 · ❌ 真机失败（已记根因）· ⏳ 待真机确认 · ⬜ 未验证（本轮没做）
- 证据来源：用户真机反馈（经 lead 在 v0.13.2 任务中汇总，2026-12-27）+ 仓内发布说明的同一记录。
  用户反馈没有逐条附日志；**没有日志/截图的项只记为「用户反馈」**，不升级成 CI 证据。

## 1. 桌面自动更新 / 安装（真机）

| # | 项 | 环境 | 结果 | 证据（日期 / 来源） | 待验证 |
| --- | --- | --- | --- | --- | --- |
| D-01 | macOS 应用内更新 **0.12.6 → 0.13.1** | macOS 真机（用户机器，官方安装包） | ✅ 正常 | 2026-12-27 用户真机反馈；`RELEASE-NOTES-0.13.2.md` 背景亦记「macOS / Windows 更新正常」 | 0.13.1 → 0.13.2 应用内更新（本轮） |
| D-02 | Windows 应用内更新 **0.13.0 → 0.13.1** | Windows 真机（用户机器） | ✅ 正常 | 2026-12-27 用户真机反馈；`RELEASE-NOTES-0.13.2.md` 背景 | 0.13.1 → 0.13.2；Electron 45 的 Windows 真机链路（本轮） |
| D-03 | UOS 20：官网 **.deb 手动安装** | UOS Desktop 20 Professional 真机 | ✅ 正常 | 2026-12-27 用户真机反馈；`RELEASE-NOTES-0.13.1.md` §1 记「用户真机确认：官网下载 .deb 手动安装可正常更新」 | 此路径已验；可作为应用内失败时的手动兜底 |
| D-04 | UOS 20：应用内更新 → **0.13.1** | UOS 20 真机 | ❌ 失败：下载 / sha512 / 来源签名 / 复验全过，随后 `stage=install` 安装器退出码 1（`系统 deb 安装器返回退出码 1`） | 2026-12-27 用户真机反馈；`RELEASE-NOTES-0.13.1.md` §1、`RELEASE-NOTES-0.13.2.md` 根因 | 根因：v0.13.1 的安装器 `args` 仍是 pkexec 形态 `[installer, p]` → Node `spawn` 得 argv `[installer, installer, deb]`；修复 commit `19e5e84`（v0.13.2） |
| D-05 | UOS 20：应用内更新 → **0.13.2**（argv 修复后） | UOS 20 真机 | ⏳ 待用户确认 | 修复 `19e5e84`；`test/deb-update.js` / `batch107` / `batch122` 单测断言 argv 恰为 `[installer, deb]`（不等于真机） | **待你**跑一次「检查更新 → 下载 → 安装」；若仍失败请发 `~/.mingdao/logs/desktop.log` 的 `stage=install` 行 |
| D-06 | macOS / Windows：应用内更新 **0.13.1 → 0.13.2** | macOS、Windows 真机 | ⏳ 待确认（本轮 0.13.2 尚无真机反馈） | 0.13.1 更新正常（D-01/D-02）只覆盖到 0.13.1 | 各跑一次 0.13.2 检查更新→安装（可顺带验证重启后版本） |

## 2. 其他真机 / 发布链（未验证）

| # | 项 | 环境 | 结果 | 证据（日期 / 来源） | 待验证 |
| --- | --- | --- | --- | --- | --- |
| U-01 | Electron 45.x 三平台打包产物可启动并完成关键链路（导航 / IPC / 更新） | Windows、Linux 真机（macOS 见 D-01/D-06） | ⬜ 未验证 | v0.13.0 把 Electron 31 升到 45；`RELEASE-NOTES-0.13.0.md` §未验证列「Windows / Linux 真机」 | 真机启动、`will-navigate` 外链走系统浏览器、文件 IPC、检查更新 |
| U-02 | 代码签名 / 公证（macOS notarization、Windows 签名） | macOS / Windows 正式包 | ⬜ 未验证 | `RELEASE-NOTES-0.13.1.md` §5 / `0.13.2` §未验证均列 | 签名/公证后的包在全新机器首次打开、`spctl`/`signtool` 结果 |
| U-03 | 真实更新「下载 → 安装 → **重启** → 生效」全链路 | 三平台 | ⬜ 未验证 | 同上（0.13.1 之前各版均列未验证） | 重启后 `mingdao --version` 与「关于」为新版本；`stage=install` 日志 |
| U-04 | 读屏（VoiceOver / NVDA）与真机手机浏览器 | macOS / Windows / 手机 | ⬜ 未验证 | `RELEASE-NOTES-0.13.0.md` 明示「真实手机浏览器 / 读屏未真机验收」；只有 Electron 视口与 DOM 断言 | 读屏朗读「开始/阶段变化/完成」不逐秒播报；390px 真机主流程 |
| U-05 | 其他 Linux 发行版（deb 安装形态）应用内更新 | Linux 真机（非 UOS） | ⬜ 未验证 | [MANUAL-ACCEPTANCE-linux-deb.md](MANUAL-ACCEPTANCE-linux-deb.md) 逐条清单（polkit 取消授权、无 pkexec、网络异常、线路选择…） | 按该清单逐条走 |
| U-06 | Windows NSIS 安装包 / Linux AppImage | Windows、Linux 真机 | ⬜ 未验证 | `RELEASE-NOTES-0.13.0.md` §未验证「Windows NSIS / Linux AppImage+deb 构建」 | 安装、启动、卸载 |
| U-07 | `--dir` 守卫的正式安装包路径 | macOS 正式包 | ⬜ 未验证（单测/CI 通过） | `RELEASE-NOTES-0.13.1.md` §5 | 正式包走一次「缺 `app-update.yml`」守卫，确认提示而非 raw ENOENT |
| U-08 | UOS 20 安装器「handedOff → 用户完成安装 → 重启生效」 | UOS 20 真机 | ⏳ 随 D-05 一并确认 | `RELEASE-NOTES-0.13.2.md` | D-05 成功后确认安装器确实弹窗并完成安装、重启后版本正确 |
| U-09 | 实机窗口/托盘/自启动等桌面能力 | 三平台 | ⬜ 未验证 | 本台账此前没有记录 | 按需补记（不在本轮范围） |

## 3. DeepSeek 线上契约（真账号，非真机桌面）

| # | 项 | 环境 | 结果 | 证据（日期 / 来源） | 待验证 |
| --- | --- | --- | --- | --- | --- |
| L-01 | 真实线上契约：Messages 普通对话、Messages + `deepseek_web_search`、Files 上传→引用→删除、TTS 短句、ASR（TTS 音频回灌） | 本机 macOS（darwin/arm64，node v24.20.0）+ `~/.mingdao/credentials.json` 的真实 deepseek key；接口根 `https://api.deepseek.com` | ✅ 5 项全 PASS（**7 次真实请求**，max_tokens 64） | 2026-12-27 实跑，见 [LIVE-ACCEPTANCE-0.13.2.md](LIVE-ACCEPTANCE-0.13.2.md)（含每项 latency / 断言 / 脱敏证据）；脚本 `scripts/live-contract.mjs` | 每次 minor 发布前重跑（opt-in，不在 CI）；未覆盖项见 L-02 |
| L-02 | 未覆盖的线上协议分支 | — | ⬜ 未验证（仍只有 mock 契约） | 同 L-01 文档「覆盖与未覆盖边界」 | `thinking`、`deepseek_read_url`、拒答 `refusal`、流内 `error`、usage 缺失、多轮、`title`、PDF/Office/图片富解析、过期/限流/断流 |
| L-03 | 安装链源码 pin（M-05） | 本机静态 + bash 行为 + 三平台 tag URL 实测 | ✅ 已改并验证（**不是真机安装**） | [INSTALL-SUPPLY-CHAIN.md](INSTALL-SUPPLY-CHAIN.md)；`test/live-contract-logic.js` §8、`test/install-sh-supply-chain.js` | 未做摘要/签名清单；README 引导脚本仍取 `main` 的 boundary 见该文档 §4；未做完整联网安装端到端 |

## 4. 怎么更新这份台账

1. 真机验证后才把 ⏳/⬜ 改成 ✅（或 ❌ + 根因/日志行号）；在「证据」列写 **日期 + 谁做的 + 可复查的来源**（日志片段 / 截图 / 发布说明行）。
2. 只有单测/CI/本地 mock 通过 → **留在 ⬜**，可在备注写「单测已过（非真机）」；不要写成「已验证」。
3. 未验证项保持可见；发布说明里「未验证」一栏应与本台账一致。
4. 新版本只改对应行（或加新行），保留旧结论与日期，便于看回归历史。
