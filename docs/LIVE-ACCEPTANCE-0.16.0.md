# DeepSeek 线上契约真实验收 · v0.16.0（图片 Files 识别）

> **状态：已对图片 Files 链路做真机实测（2026-12-31，Asia/Shanghai）。**
> 本轮只实跑了「图片上传 → document(file) 引用 → 模型识别 → DELETE」这一条（v0.15.0 用户点名的
> 「图片识别仍失败」修复验证）；`scripts/live-contract.mjs` 的全量 8 项未在本轮重跑（v0.15.0 模板见
> [LIVE-ACCEPTANCE-0.15.0.md](LIVE-ACCEPTANCE-0.15.0.md)）。本文件不记录 API Key；真实 key 来自
> 本机 `~/.mingdao/credentials.json` 的 `deepseek` 字段（未打印、未落盘）。

## 本次运行

| 字段 | 值 |
| --- | --- |
| 日期 | 2026-12-31（Asia/Shanghai） |
| 接口根 | `https://api.deepseek.com` |
| 模型 | `deepseek-flash` |
| 夹具 | `/tmp/mdh-img-test.png`（520×260 PNG：白底、红色圆形、蓝色矩形、叠加文字 `MDH-0.16`；由 Pillow 生成，不随仓库发布） |
| 上传 | `uploadAppFile` · `purpose=rich_layout_recognition` · `filename=mdh-img-test.png` · `expires_after=3600s` → `ok=true` |
| 真实请求数 | 4（1 上传 + 2 次 messages + 1 DELETE） |
| 凭据来源 | 本机 `~/.mingdao/credentials.json#deepseek`（仅记来源，不记值） |

## 结果（逐条，原文摘录）

1. **修复后路径（`hasFiles: true` → 请求带 `anthropic-beta: files-api-2025-04-14`）**：
   `ok=true`，`stop_reason=end_turn`，模型回答（截断展示）：
   > 图形/颜色：白色背景上的一个红色实心圆。
   > 文字：MDH-0.16
   —— 图中文字 `MDH-0.16` 被正确识别，证明 **Web/桌面应用模式补传 `hasFiles` 后图片可被模型看到**。
2. **修复前对照（同一上传文件、同一 prompt，但 `hasFiles: false` → 请求不带 beta 头）**：
   `ok=false`，上游错误原文：
   > `Missing or invalid anthropic-beta header (request_id: e03c0e19-6b30-4d1c-a82b-5a96c3381fc4)`
   —— 直接复现并确认了 v0.15.0「图片上传成功但模型无法识别」的根因（`src/web/app-mode-run.js` 调
   `streamAppChat` 未传 `hasFiles`；CLI 路径 `src/commands/app.js` 一直有传）。
3. **清理**：`deleteAppFile` → `ok=true`（finally 必删；file_id 不落盘记录，仅本次运行日志可见前缀）。

## 覆盖与未验证边界（如实）

- **本轮真机覆盖**：`/anthropic/v1/files` 图片上传（`rich_layout_recognition`）、`/anthropic/v1/messages`
  带 `anthropic-beta` 头的 `document(file)` 引用与识别、DELETE 清理；以及**不带该头时的上游报错对照**。
- **未真机验证（本轮）**：PDF / Word / PPT 的 `rich_layout_recognition` 上传与版面解析效果（Web 文档输入
  只有假 fetch 的本地契约测试）；WebUI/桌面端点击上传的端到端 UI 流程（本轮直接调 `deepseek-app.js`
  客户端 + 修复后的参数口径，未启动桌面安装包）；`scripts/live-contract.mjs` 全量 8 项（chat/search/files/
  tts/asr/read_url/title/refusal）与 `docs/LIVE-ACCEPTANCE-0.15.0.md` 中仍为「待跑」的项；ASR/TTS 仅 CLI
  （Web 入口仍未接，见能力矩阵）。
- 本地假 fetch 回归：`test/web-app-files.js` 36 组（含 beta 头有/无两条断言）、`test/deepseek-app-contract.js`、
  `test/app-mode-*` 等，与本次真机结果一致。
