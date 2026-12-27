// 批一百二十六（v0.13.2）：MDH-M-007 / 报告3 L-03 线上契约脚本 + M-05 install.sh 业务源码 pin。
//
// 针对 `scripts/live-contract.mjs` 的「纯逻辑」守卫（test/live-contract-logic.js）：
//   · 默认必须**不跑**（不能把 live 变成默认开 → 普通调用会真花钱/发数据）；
//   · max_tokens 硬上限 200（成本护栏）；env 凭据优先；错误里的 key 必须脱敏；
//   · 判定必须以真实证据为准（usage 有数值 / server_tool_use / 删除 ok / expires_after），
//     不能把断言改成「永远通过」；
//   · Files 的 DELETE 必须在 finally 语义里（引用失败也要删，不能泄露服务端文件）；
//   · TTS→ASR 的 WAV 封装采样率必须按 TTS 的 24kHz（写死别的频率 → 回灌音频失真）。
//
// 针对 `install.sh` 的 M-05 pin（同一套件 §8）：
//   · clone 必须 --branch <tag>（去掉就变回默认分支 main）；
//   · 已有 ~/.mingdao/repo 必须 fetch 钉定 tag + detached checkout（退回 `git pull --ff-only` = 跟 main）；
//   · 三平台源码包必须是 tag 归档（GitHub 退回 refs/heads/main.tar.gz 即供应链降级）；
//   · 自动获取的源码必须做 tag 版本 ↔ package.json 版本一致性校验（verify_source_version 接线）。
//
// 用法：node test/mutate/batch126-live-contract.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const LIVE = () => M.suite('test/live-contract-logic.js');

// ─────────────────────────────────────────────────────────────────────────────
// A · live-contract 纯逻辑（scripts/live-contract.mjs）
// ─────────────────────────────────────────────────────────────────────────────

// ① 默认不跑：把 opt-in 开关改坏 → parseLiveArgs 默认就 live=true（普通调用会真发请求）
M.mutate({
  name: '① live-contract 默认就开（env.MINGDAO_LIVE === \'1\' → true）——无 live 标志也会发真实请求',
  file: 'scripts/live-contract.mjs',
  from: "    live: env.MINGDAO_LIVE === '1',",
  to: '    live: true,',
  expect: ['默认（无 MINGDAO_LIVE、无 --live）必须不跑'],
  run: LIVE,
});

// ② 成本护栏：--max-tokens 超过 200 不再被钳制（会按用户填的 999 真实下发）
M.mutate({
  name: '② --max-tokens 超 200 不再钳制（Math.min 删掉 → 999 原样下发，破成本护栏）',
  file: 'scripts/live-contract.mjs',
  from: '      opts.maxTokens = Math.min(n, LIVE_MAX_TOKENS_CAP);',
  to: '      opts.maxTokens = n;',
  expect: ['--max-tokens 超过 200 必须被钳到 200'],
  run: LIVE,
});

// ③ 凭据：MINGDAO_API_KEY 不再优先（有 env 也去读 credentials.json；测试 env key 赢不了）
M.mutate({
  name: '③ MINGDAO_API_KEY 不再优先（env 判断改成 false → 永远读 credentials.json）',
  file: 'scripts/live-contract.mjs',
  from: "  if (envKey) return { key: envKey, source: 'env:MINGDAO_API_KEY', error: '' };",
  to: "  if (false) return { key: envKey, source: 'env:MINGDAO_API_KEY', error: '' };",
  expect: ['MINGDAO_API_KEY 必须优先于 credentials.json'],
  run: LIVE,
});

// ④ 脱敏：显式 key 替换删掉（上游错误回显 key 时只剩 redactSecrets 的前缀表兜底；自定义 key 会漏）
M.mutate({
  name: '④ 脱敏删掉显式 key 替换（k.split(k).join([REDACTED_KEY]) 失效 → 错误摘要里可能漏 key）',
  file: 'scripts/live-contract.mjs',
  from: "  if (k.length >= 4) s = s.split(k).join('[REDACTED_KEY]');",
  to: "  if (false) s = s.split(k).join('[REDACTED_KEY]');",
  expect: ['本次 key 的每一次出现都必须被抹掉'],
  run: LIVE,
});

// ⑤ 判定：usage 断言改成永远通过（usage=null 也会 PASS —— 就抓不到「usage 有值」这个线上契约）
M.mutate({
  name: '⑤ chat 判定里 usage 断言恒真（usage 缺失也算 PASS）',
  file: 'scripts/live-contract.mjs',
  from: "  checks.push({ name: 'usage 有数值字段', ok: Boolean(usage), detail: usage ? JSON.stringify(usage) : 'usage=null/无 token 数值' });",
  to: "  checks.push({ name: 'usage 有数值字段', ok: true, detail: usage ? JSON.stringify(usage) : 'usage=null/无 token 数值' });",
  expect: ['usage 缺失必须 FAIL'],
  run: LIVE,
});

// ⑥ 判定：搜索证据断言恒真（没有 server_tool_use / web_search_tool_result 也 PASS）
M.mutate({
  name: '⑥ web_search 证据断言恒真（无 server_tool_use / 结果也算 PASS）',
  file: 'scripts/live-contract.mjs',
  from: '    ok: evidence,',
  to: '    ok: true,',
  expect: ['没有 server_tool_use / 结果证据必须 FAIL'],
  run: LIVE,
});

// ⑦ 判定：Files 的 DELETE 结果断言恒真（删除失败也算 PASS → 服务端文件悄悄留着）
M.mutate({
  name: '⑦ Files 删除断言恒真（DELETE 失败也算 PASS）',
  file: 'scripts/live-contract.mjs',
  from: '      ok: delOk,',
  to: '      ok: true,',
  expect: ['删除失败必须 FAIL（即使其他都过）'],
  run: LIVE,
});

// ⑧ 判定：expires_after 未下传也放过（隐私底线：不传 expires_after 官方会永久保存）
M.mutate({
  name: '⑧ expires_after 检查恒真（未下传 expires_after 也算 PASS）',
  file: 'scripts/live-contract.mjs',
  from: '    ok: uploadOk && upload.expiresAfterSeconds === APP_FILE_DEFAULT_EXPIRES_SECONDS,',
  to: '    ok: uploadOk,',
  expect: ['expires_after 未下传必须 FAIL'],
  run: LIVE,
});

// ⑨ Files 删除不再无条件：引用失败就跳过 DELETE（finally 语义被破坏 → 服务端残留文件）
M.mutate({
  name: '⑨ DELETE 只在引用成功时执行（引用失败就跳过 → 文件留在服务端）',
  file: 'scripts/live-contract.mjs',
  from: "      // 删除**一定**执行（即使引用抛错/失败）；没有 fileId 则记未执行\n      if (fileId) {",
  to: "      // 删除**一定**执行（即使引用抛错/失败）；没有 fileId 则记未执行\n      if (fileId && stages.reference && stages.reference.ok) {",
  expect: ['即使引用失败，也必须调用 DELETE'],
  run: LIVE,
});

// ⑩ WAV 封装采样率写死 16000（TTS 返回的是 24kHz PCM → 回灌 ASR 的音频被当成 16k 会失真）
M.mutate({
  name: '⑩ pcm16ToWav 头里的 sampleRate 写死 16000（TTS PCM 实为 24kHz → 回灌 WAV 采样率错）',
  file: 'scripts/live-contract.mjs',
  from: '  dv.setUint32(24, sampleRate, true);',
  to: '  dv.setUint32(24, 16000, true);',
  expect: ['2400 样本 / 24kHz = 100ms'],
  run: LIVE,
});

// ─────────────────────────────────────────────────────────────────────────────
// B · install.sh 业务源码 pin（审计 M-05）
// ─────────────────────────────────────────────────────────────────────────────

// ⑪ 新克隆去掉 --branch "$tag" → 又 clone 默认分支 main
M.mutate({
  name: '⑪ install.sh 新克隆去掉 --branch "$tag"（git clone 默认分支 = 可变的 main）',
  file: 'install.sh',
  from: 'git clone --depth 1 --branch "$tag" --quiet "$git_url" "$dir"',
  to: 'git clone --depth 1 --quiet "$git_url" "$dir"',
  expect: ['新克隆必须 --branch <tag>'],
  run: LIVE,
});

// ⑫ 已有 ~/.mingdao/repo 退回 `git pull --ff-only`（跟 main 走）
M.mutate({
  name: '⑫ install.sh 已有仓库退回 `git pull --ff-only`（不再 fetch 钉定 tag → 跟 main）',
  file: 'install.sh',
  from: '    if git -C "$dir" fetch --depth 1 --quiet origin "$tag" >/dev/null 2>&1 \\',
  to: '    if git -C "$dir" pull --ff-only --quiet >/dev/null 2>&1 \\',
  expect: ['已有仓库不得再 `git pull --ff-only`'],
  run: LIVE,
});

// ⑬ GitHub tag 归档 URL 退回 main 分支归档
M.mutate({
  name: '⑬ install.sh GitHub 源码包 URL 退回 refs/heads/main.tar.gz（供应链降级）',
  file: 'install.sh',
  from: 'https://github.com/MingDaoTCM/MingDao-Harness/archive/refs/tags/%TAG%.tar.gz',
  to: 'https://github.com/MingDaoTCM/MingDao-Harness/archive/refs/heads/main.tar.gz',
  expect: ['REPO_URLS 不得再指向可变的 main'],
  run: LIVE,
});

// ⑭ 自动获取的源码不再核对 tag ↔ package.json 版本（verify_source_version 不接线）
M.mutate({
  name: '⑭ install.sh 不再调用 verify_source_version（拿错版本/归档串台也不中止）',
  file: 'install.sh',
  from: 'if [ "$REPO_MODE" != "local" ]; then verify_source_version; fi',
  to: 'if [ "$REPO_MODE" != "local" ]; then :; fi',
  expect: ['只对「获取来的源码」做版本一致性校验'],
  run: LIVE,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
