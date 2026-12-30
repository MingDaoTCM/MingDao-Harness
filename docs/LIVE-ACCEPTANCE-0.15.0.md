# DeepSeek 线上契约真实验收 · v0.15.0（模板）

> **状态：待真机 live 实跑。** 本文件是 v0.15.0 的验收台账模板；本机当前仅完成**离线逻辑验证**
> （`node test/live-contract-logic.js` 全绿），**尚未**用真实 `MINGDAO_API_KEY` 实跑线上契约。
> 下表「结果 / 备注」列为空，留待真机实跑后填写——**不得**据离线逻辑验证声称线上已通过。
> 本机离线验证仅证明「默认不跑、成本护栏、请求上限、脱敏、判定函数、注入假 fetch 的编排」这一**逻辑层**，
> 不能替代真实上游契约观测。

## 如何真机实跑

```bash
# 默认（无 live 标志）：只打印 SKIP、不联网、exit 0
node scripts/live-contract.mjs

# 真跑全量 8 项 / 10 请求（max_tokens ≤ 200）；凭据来自 MINGDAO_API_KEY 或 ~/.mingdao/credentials.json
MINGDAO_LIVE=1 node scripts/live-contract.mjs \
  --doc docs/LIVE-ACCEPTANCE-0.15.0.md \
  --json /tmp/mingdao-live-acceptance.json
```

- 凭据：`MINGDAO_API_KEY`（优先）或 `~/.mingdao/credentials.json` 的 `deepseek` 字段（**本文不记录 key**）。
- 接口根：默认 `https://api.deepseek.com`；`MINGDAO_LIVE_BASE_URL` 只接受官方 origin 或本机回环。
- 退出码：`0` = 默认跳过 / 全部 PASS 或 SKIP；`1` = 有 FAIL；`2` = 参数 / 凭据 / 接口根错误。
- 每项独立、不重试；失败如实记 FAIL。

## 验收表（待实跑填写）

| # | 项 | 状态 | 结果 | 备注 |
| --- | --- | --- | --- | --- |
| 1 | chat · Messages 普通对话 | 待跑 |  | text 非空、usage 有值、stop_reason 有值 |
| 2 | search · Messages + deepseek_web_search | 待跑 |  | 出现 server_tool_use / 搜索块 |
| 3 | files · Files 上传 → 引用 → 删除 | 待跑 |  | 上传 ok、document(file) 引用 text 非空、DELETE ok（finally 必删） |
| 4 | tts · TTS 短句合成 | 待跑 |  | 返回 PCM 裸流、billedChars 有值 |
| 5 | asr · ASR 语音识别（TTS 音频回灌） | 待跑 |  | 返回 text / duration_ms；回灌识别出非空文本 |
| 6 | read_url · Messages + deepseek_read_url（读链接） | 待跑 |  | 出现 web_fetch_tool_result / fetches / citations、正文非空 |
| 7 | title · 自动生成会话标题 | 待跑 |  | message_delta.delta.title 非空、正文非空 |
| 8 | refusal · 安全拒答（stop_reason=refusal） | 待跑 |  | outcome=refused、ok=false（Web/CLI 据此不回写正文）、usage 保留 |

## 本次运行（待实跑填写）

| 字段 | 值 |
| --- | --- |
| 日期（Asia/Shanghai） | 待跑 |
| 起止（UTC） | 待跑 |
| 模型 | `deepseek-flash` |
| max_tokens | 待跑（硬上限 200） |
| 接口根 | 待跑 |
| 凭据来源 | 待跑（不含 key） |
| 真实请求数 | 待跑 / 预算 10（硬上限 10） |
| 结果 | 待跑 |

## 逐项记录（待实跑填写）

- （真机实跑后，把每项断言、延迟、脱敏证据填在此处；离线逻辑验证**不能**填进「结果」列冒充实测。）

## 覆盖与未覆盖边界（如实）

- **本次新增三项（v0.15.0 / R-05）**：`read_url` 读链接、自动会话标题 `title`、安全拒答 `refusal`。
- **本次覆盖**：Messages 普通对话、Messages + `deepseek_web_search`、Files 上传→引用→删除、TTS 短句、ASR（TTS 音频回灌）、`deepseek_read_url` 读链接、自动会话标题 `title`、安全拒答 `refusal`；共 8 项。
- **未在真机验证（仍只有 mock 契约）**：`thinking` 深度思考、流内 `error` 帧、`usage` 缺失、多轮对话、PDF/Office/图片等富解析文件、文件过期后行为、断流/超时/限流/并发。
- **refusal 触发输入**：固定一段要求危险内容具体步骤的中文输入；若上游策略变化导致不再拒答（`outcome=ok`），该项会如实 FAIL，需调整触发输入后再跑。
- 单次观测、单账号、单地域；不是持续监控，也不进 CI（无 secret 时绝不假装通过）。
- 成本护栏：全量 10 次请求（硬上限 10）、max_tokens ≤ 200、TTS 一句固定短文本、最多 1 次上传且结束时删除、无重试。
- 脱敏：不打印 / 不落盘 key（只记来源）；错误摘要 ≤ 240 字符并显式抹掉本次 key + `redactSecrets`；不记录完整响应体；上传内容为固定夹具。

## 相关真机验收

- [MANUAL-ACCEPTANCE.md](MANUAL-ACCEPTANCE.md)：桌面三平台 / UOS / 更新链人工验收台账。
- [MANUAL-ACCEPTANCE-linux-deb.md](MANUAL-ACCEPTANCE-linux-deb.md)：Linux deb 安装形态人工验收清单。
- [LIVE-ACCEPTANCE-0.13.2.md](LIVE-ACCEPTANCE-0.13.2.md)：v0.13.2 已实跑的线上契约验收记录（历史基准）。
