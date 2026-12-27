# DeepSeek 线上契约真实验收 · v0.13.2

> 对应审计：**MDH-M-007 / 报告3 L-03**（仓库内协议测试全是假 fetch，没有真实线上契约）。
> 性质：**一次性手动观测记录**（opt-in，不进 CI）。PASS 只代表本次请求时刻的线上行为；
> 不是持续监控，也不能替代 mock 契约回归。
>
> 复跑：`MINGDAO_LIVE=1 node scripts/live-contract.mjs --doc docs/LIVE-ACCEPTANCE-0.13.2.md`
> 凭据：`MINGDAO_API_KEY` 或 `~/.mingdao/credentials.json` 的 `deepseek` 字段（**本文不记录 key**）。

## 本次运行

| 字段 | 值 |
| --- | --- |
| 日期（Asia/Shanghai） | 2026-12-27 |
| 起止（UTC） | 2026-12-27T09:04:51.771Z → 2026-12-27T09:04:55.899Z（4128 ms） |
| 模型 | `deepseek-flash` |
| max_tokens | 64（硬上限 200） |
| 接口根 | `https://api.deepseek.com` |
| 凭据来源 | `credentials:~/.mingdao/credentials.json#deepseek`（不含 key） |
| 运行时 | node v24.20.0 · darwin/arm64 |
| 真实请求数 | 7 / 预算 10（硬上限 10） |
| 结果 | **PASS 5 / FAIL 0 / SKIP 0** |

## 汇总

| # | 项 | 结果 | 延迟 (ms) | 断言 / 备注 |
| --- | --- | --- | --- | --- |
| 1 | chat · Messages 普通对话 | ✅ PASS | 689 | 4/4 断言通过 |
| 2 | search · Messages + deepseek_web_search | ✅ PASS | 1100 | 3/3 断言通过 |
| 3 | files · Files 上传 → 引用 → 删除 | ✅ PASS | 946 | 4/4 断言通过 |
| 4 | tts · TTS 短句合成 | ✅ PASS | 876 | 4/4 断言通过 |
| 5 | asr · ASR 语音识别（TTS 音频回灌） | ✅ PASS | 516 | 5/5 断言通过 |

## 逐项记录（脱敏）

### 1. chat · Messages 普通对话 —— ✅ PASS

- 延迟：689 ms
- 断言：
  - ✅ `ok=true`：outcome=ok status=n/a
  - ✅ `text 非空`：len=2 preview="OK"
  - ✅ `usage 有数值字段`：{"input_tokens":11,"output_tokens":1,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}
  - ✅ `stop_reason 非空`：stop_reason=end_turn
- 证据（脱敏，非完整响应体）：

  ```json
  {
    "status": null,
    "stopReason": "end_turn",
    "textLen": 2,
    "textPreview": "OK",
    "usage": {
      "input_tokens": 11,
      "output_tokens": 1,
      "cache_read_input_tokens": 0,
      "cache_creation_input_tokens": 0
    }
  }
  ```
- 备注：固定输入 "请只回复两个字符：OK"；readUrl/search/safety/title 关闭，minimal 普通对话


### 2. search · Messages + deepseek_web_search —— ✅ PASS

- 延迟：1100 ms
- 断言：
  - ✅ `ok=true`：outcome=ok
  - ✅ `出现 server_tool_use / web_search_tool_result（或 searches）`：server_tool_use=1 web_search_tool_result=1 resultCount=12 searches=1
  - ✅ `text 非空`：len=28 preview="搜到的一条结果标题是《DeepSeek API 文档》。"
- 证据（脱敏，非完整响应体）：

  ```json
  {
    "status": null,
    "stopReason": "end_turn",
    "rawBlockTypes": [
      "server_tool_use",
      "web_search_tool_result",
      "text",
      "text"
    ],
    "searches": 1,
    "textLen": 28,
    "textPreview": "搜到的一条结果标题是《DeepSeek API 文档》。"
  }
  ```
- 备注：固定输入要求使用联网搜索；tools 只含 deepseek_web_search（readUrl 关闭）


### 3. files · Files 上传 → 引用 → 删除 —— ✅ PASS

- 延迟：946 ms
- 断言：
  - ✅ `上传 ok（返回 fileId）`：file_id=file-api-216a6f34-47d9-4f0b-aa0c-6b48951ead52 status=200 bytes=61
  - ✅ `expires_after 已下传（3600s）`：expiresAfterSeconds=3600
  - ✅ `以 document(file) 引用发起 Messages：ok 且 text 非空`：text len=15 accessCodeMatched=true preview="MDH-LIVE-0.13.2"
  - ✅ `DELETE 删除服务端文件 ok`：status=200（file_id=file-api-216a6f34-47d9-4f0b-aa0c-6b48951ead52 已删除）
- 证据（脱敏，非完整响应体）：

  ```json
  {
    "fileId": "file-api-216a6f34-47d9-4f0b-aa0c-6b48951ead52",
    "uploadStatus": 200,
    "uploadBytes": 61,
    "expiresAfterSeconds": 3600,
    "referenceTextLen": 15,
    "referenceTextPreview": "MDH-LIVE-0.13.2",
    "accessCodeMatched": true,
    "deleteStatus": 200,
    "deleteOk": true
  }
  ```
- 备注：上传夹具 mdh-live-acceptance.txt（固定文本，purpose=user_data，expires_after=3600s）；引用用 document(file)；删除在 finally 里执行（引用失败也删）


### 4. tts · TTS 短句合成 —— ✅ PASS

- 延迟：876 ms
- 断言：
  - ✅ `ok=true`：status=200
  - ✅ `返回 PCM 字节 > 0`：pcmBytes=130560
  - ✅ `PCM 为 16-bit 样本（偶数长度）`：len%2=0
  - ✅ `billedChars 有值`：billedChars=18
- 证据（脱敏，非完整响应体）：

  ```json
  {
    "status": 200,
    "pcmBytes": 130560,
    "approxDurationMs": 2720,
    "billedChars": 18,
    "wavBytes": 130604
  }
  ```
- 备注：固定短句 "明道测试，语音正常。"（10 个字符，只合成一次）；返回裸 PCM（24kHz mono 16-bit LE）


### 5. asr · ASR 语音识别（TTS 音频回灌） —— ✅ PASS

- 延迟：516 ms
- 断言：
  - ✅ `ok=true`：status=200
  - ✅ `text 为字符串`：len=9
  - ✅ `WAV 合法（16-bit PCM / 单声道）`：sampleRate=24000 channels=1 bits=16 durationMs=2720
  - ✅ `TTS 音频回灌后识别出非空文本`：len=9 preview="明道测试语音正常。"
  - ✅ `duration_ms 有值`：duration_ms=2720
- 证据（脱敏，非完整响应体）：

  ```json
  {
    "audioSource": "tts",
    "wavBytes": 130604,
    "wavSampleRate": 24000,
    "wavDurationMs": 2720,
    "status": 200,
    "textLen": 9,
    "textPreview": "明道测试语音正常。",
    "durationMs": 2720
  }
  ```
- 备注：音频来自本脚本 TTS 的 PCM → 程序化封装 24kHz 单声道 16-bit WAV（不落盘）；要求识别出非空文本

## 复现方式

```bash
# 默认（无 live 标志）：只打印 SKIP，不联网、exit 0
node scripts/live-contract.mjs

# 真跑全量（5 项 / 7 请求；max_tokens ≤ 200）；凭据来自 MINGDAO_API_KEY 或 ~/.mingdao/credentials.json
MINGDAO_LIVE=1 node scripts/live-contract.mjs --doc docs/LIVE-ACCEPTANCE-0.13.2.md \
  --json /tmp/mingdao-live-acceptance.json

# 子集 / 更小上限（例：只跑对话与搜索）
node scripts/live-contract.mjs --live --only=chat,search --max-tokens 64
```

- 退出码：`0` = 默认跳过 / 全部 PASS 或 SKIP；`1` = 有 FAIL；`2` = 参数/凭据/接口根错误。
- 每项独立：一项 FAIL 不影响其余项；**不重试**（失败原样记 FAIL）。
- 离线测试：`node test/live-contract-logic.js`（纯逻辑 + 注入假 fetch 的完整编排 dry-run，零网络）。

## 覆盖与未覆盖边界（如实）

- **本次覆盖**：Messages 普通对话、Messages + `deepseek_web_search`、Files 上传→引用→删除、TTS 短句、ASR（TTS 音频回灌）；共 5 项。
- **未在真机验证（仍只有 mock 契约）**：`thinking` 深度思考、`deepseek_read_url` 读链接、拒答 `refusal`、流内 `error` 帧、`usage` 缺失、多轮对话、会话标题 `title`、PDF/Office/图片等富解析文件、文件过期后行为、断流/超时/限流/并发。
- 单次观测、单账号、单地域；不是持续监控，也不进 CI（无 secret 时绝不假装通过）。
- 成本护栏：全量 7 次请求（硬上限 10）、max_tokens ≤ 200、TTS 一句固定短文本、最多 1 次上传且结束时删除、无重试。
- 脱敏：不打印/不落盘 key（只记来源）；错误摘要 ≤ 240 字符并显式抹掉本次 key + `redactSecrets`；不记录完整响应体；上传内容为固定夹具；`file_id` 记入本文（非密钥，用于排查，已 DELETE）。
- 边界：安装链（install.sh 的 tag pin / 未做摘要校验）见 [INSTALL-SUPPLY-CHAIN.md](INSTALL-SUPPLY-CHAIN.md)；真机桌面验收另见 [MANUAL-ACCEPTANCE.md](MANUAL-ACCEPTANCE.md)。

## 结论

- 本次真实线上跑：**PASS 5 / FAIL 0 / SKIP 0**。上面每项断言与延迟为本次实测值；
  单次通过不构成持续保证，每次 minor 发布前应重跑并把结果留在本文件（或新版本文件）。
- 未覆盖项仍以 mock 契约回归为准，不能由本表替代（见「覆盖与未覆盖边界」）。

## 相关真机验收

- [MANUAL-ACCEPTANCE.md](MANUAL-ACCEPTANCE.md)：桌面三平台 / UOS / 更新链人工验收台账。
- [MANUAL-ACCEPTANCE-linux-deb.md](MANUAL-ACCEPTANCE-linux-deb.md)：Linux deb 安装形态人工验收清单。
