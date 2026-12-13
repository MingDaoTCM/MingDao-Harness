# MingDao Harness v0.12.1 发布说明

> 状态：**待发布**（tag `v0.12.1`）
> 主题：**真机反馈修复** —— 应用模式 `latest_reminder` 400、聊天交付物卡缺操作
> 性质：**patch，纯修复**

---

## 1. 应用模式首问必失败（严重，v0.12.0 引入）

**现象**（桌面版实测）：

```
Invalid 'messages.0.content': weekday 'Sunday' does not match date 2026-12-13
in language '中文', expected '星期日'.
Expected '<date>,<weekday>,<location>,<platform>,<language>'
```

**根因**：v0.11.1 接线 `latest_reminder` 时，`buildLatestReminder` 的星期恒为英文、语言默认 `中文`，
于是发 `2026-12-13,Sunday,,Web,中文`。官方要求 **weekday 必须与 language 同语言** → 整条请求 400，
用户拿不到任何回答（比"少个功能"严重）。

**修复**：
- 星期按语言查表（中文 / English / 日本語 / 한국어 / Español / Français；未知语言回落 English）；
- 新增 `parseLatestReminder` / `isValidLatestReminder`：校验五段、日期真实存在、星期与日期+语言一致、platform 合法；
- `withLatestReminder` 对非法文本 **fail-closed 不注入**（宁可不带日期，也不发 400）；
- `platform` 随渠道：**桌面壳/CLI = App，浏览器 = Web**；含逗号的地点在拼接前整体丢弃。

**验证（真实 API）**：

| 文本 | 结果 |
| --- | --- |
| `2026-12-13,星期日,,App,中文` | **200** |
| `2026-12-13,Sunday,,Web,English` | **200** |
| `2026-12-13,Sunday,,Web,中文`（旧） | **400**（原文与用户报错一致） |

另：366 天 × 6 语言逐日自校验 0 失败。

## 2. 聊天里的交付物卡补齐操作

**现象**：右栏「轨迹 › 交付物」有「打开所在文件夹 / 复制路径 / 另存为 / 用默认应用打开」，
但**主聊天窗口**的 `📦 交付物（n 个文件）` 卡只是路径列表——用户合理认为功能没实现。

**修复**：卡片改用 `renderDeliverCard()`，与右栏**共用**同一套 `openPreview` / `openDeliverMenu`；
每行 hover 或键盘聚焦时出现 `[预览] [⋯]`，双击行也可预览。

**真机验证**（Electron + mock provider）：3 行 × 每行 2 个按钮、hover `opacity=1`、点「预览」打开抽屉且标题正确、零 console 错误。

## 3. 为什么之前的测试没抓到（如实记录）

- v0.11.1 的 roundtrip 夹具用的是 `2026-11-14,Saturday,…,中文` —— **夹具本身就是坏格式**；
- 断言只校验"五段 + `Web,中文`"的形状正则，**不校验星期与日期/语言一致**；
- 现在改为合法夹具 + fail-closed 断言，并新增 DS-25（逐日 × 6 语言）把一致性钉死；
- 变异守卫 batch105（8 条）覆盖本次每一处修复，全中。

## 4. 门禁

| 门禁 | 结果 |
| --- | --- |
| typecheck / strict | 0 / 0 |
| preflight / doc-lint | ✓ / ✓ |
| smoke | 194 ✓ |
| `run-all` | **73 套 / 73 通过** |
| `mutate:shard` | **1016 条 / 4 片全中** |

## 5. 升级方式

- CLI：`npm i -g mingdao-harness@0.12.1`（或 `mingdao update`）
- 桌面：应用内「检查更新」
- Linux deb：`sudo apt install ./mingdao-0.12.1-amd64.deb` 或应用内更新

## 6. 回滚

无数据格式变更；回退不影响会话/交付物/账本。
