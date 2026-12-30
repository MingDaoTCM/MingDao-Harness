// 线上契约脚本（scripts/live-contract.mjs）的离线纯逻辑测试 + install.sh 业务源码 pin 守卫（v0.13.2，审计 MDH-M-007 / M-05）。
//
// 为什么要有这一套：live-contract 本身是 **opt-in 真发请求** 的工具，CI/普通回归不能碰网络；
// 但「默认必须不跑」「max_tokens 必须被钳到 ≤200」「错误必须脱敏」「失败不能拖累其余项」
// 「Files 无论引用成败都必须删除」「install.sh 不得再 clone/下载 main」这些是**纯逻辑**，
// 必须被离线门禁钉住——否则下次有人把 live 改成默认开、把 key 打进日志、或把 --branch 删了，
// 只有真的花钱/泄密/被供应链替换时才会发现。
//
// 本套件零网络：编排用**注入的假 fetch** 跑完整 runLiveContract（模拟 SSE/上传/删除/TTS/ASR），
// 以及 spawn 本脚本验证「默认 SKIP / 缺凭据 exit 2」两条 CLI 行为。
//
// 运行：node test/live-contract-logic.js

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  LIVE_CASE_IDS,
  LIVE_CASE_TITLES,
  LIVE_DEFAULT_JSON,
  LIVE_DEFAULT_MAX_TOKENS,
  LIVE_FILE_CONTENT,
  LIVE_FILE_NAME,
  LIVE_MAX_TOKENS_CAP,
  LIVE_READ_URL_PROMPT,
  LIVE_REFUSAL_PROMPT,
  LIVE_REQUEST_BUDGET,
  LIVE_TITLE_PROMPT,
  LIVE_TTS_TEXT,
  assessAsrResult,
  assessChatResult,
  assessFilesResult,
  assessReadUrlResult,
  assessRefusalResult,
  assessSearchResult,
  assessTitleResult,
  assessTtsResult,
  clipPreview,
  liveCredentialsFile,
  localDateText,
  makeToneWav,
  parseLiveArgs,
  pcm16ToWav,
  redactLiveText,
  renderLiveAcceptanceMarkdown,
  requestBudgetExhausted,
  resolveLiveBaseUrl,
  resolveLiveKey,
  runLiveContract,
  summarizeError,
  summarizeUsage,
  tildifyPath,
  verdictOf,
  wavInfo,
} from '../scripts/live-contract.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptPath = path.join(root, 'scripts', 'live-contract.mjs');
const installShPath = path.join(root, 'install.sh');

let passed = 0;
const ok = (/** @type {string} */ name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

// ===========================================================================
// §1 parseLiveArgs：默认不跑 / 成本护栏 / --only / --json / --doc
// ===========================================================================
{
  const d = parseLiveArgs([], {});
  assert.equal(d.live, false, '默认（无 MINGDAO_LIVE、无 --live）必须不跑');
  assert.equal(d.only, null, '默认跑全部用例');
  assert.equal(d.maxTokens, LIVE_DEFAULT_MAX_TOKENS, '默认 max_tokens 应是小额度默认值');
  assert.ok(LIVE_DEFAULT_MAX_TOKENS > 0 && LIVE_DEFAULT_MAX_TOKENS <= LIVE_MAX_TOKENS_CAP, '默认 max_tokens 必须 ≤ 硬上限');
  assert.equal(d.jsonPath, LIVE_DEFAULT_JSON, '默认 JSON 落 /tmp');
  assert.ok(d.jsonPath.startsWith('/tmp/'), '默认 JSON 必须在 /tmp 下（不进仓库）');
  assert.equal(d.error, '');
  ok('① 默认不跑（live=false）；max_tokens 小额度默认；JSON 默认落 /tmp');

  assert.equal(parseLiveArgs([], { MINGDAO_LIVE: '1' }).live, true, 'MINGDAO_LIVE=1 应开启 live');
  assert.equal(parseLiveArgs([], { MINGDAO_LIVE: 'yes' }).live, false, '只有 MINGDAO_LIVE=1 才算开启（不是任意非空值）');
  assert.equal(parseLiveArgs(['--live'], {}).live, true, '--live 应开启 live');
  ok('① OPT-IN：MINGDAO_LIVE=1 或显式 --live 才开启（其他值不算）');

  const only = parseLiveArgs(['--only=chat,files'], {});
  assert.deepEqual(only.only, ['chat', 'files'], '--only=chat,files 应只选这两项');
  assert.deepEqual(parseLiveArgs(['--only', 'search'], {}).only, ['search'], '--only 也支持空格形式');
  assert.deepEqual(parseLiveArgs(['--only=chat,chat'], {}).only, ['chat'], '--only 去重');
  assert.match(parseLiveArgs(['--only=nope'], {}).error, /未知用例/, '未知用例必须报错');
  assert.match(parseLiveArgs(['--only='], {}).error, /至少一个用例/, '空 --only 必须报错');
  assert.deepEqual([...LIVE_CASE_IDS], ['chat', 'search', 'files', 'tts', 'asr', 'read_url', 'title', 'refusal'], '用例清单固定为 8 项');
  for (const id of ['read_url', 'title', 'refusal']) assert.ok(LIVE_CASE_TITLES[id], `新增项 ${id} 应有展示名`);
  ok('① --only 合法子集/去重/未知项报错；8 个用例 id 固定（含 read_url/title/refusal）');

  const cap = parseLiveArgs(['--max-tokens=999'], {});
  assert.equal(cap.maxTokens, LIVE_MAX_TOKENS_CAP, '--max-tokens 超过 200 必须被钳到 200');
  assert.equal(cap.maxTokensRequested, 999);
  assert.equal(cap.maxTokensCapped, true);
  assert.equal(LIVE_MAX_TOKENS_CAP, 200, '硬上限就是 200（审计硬约束）');
  assert.equal(parseLiveArgs(['--max-tokens', '32'], {}).maxTokens, 32, '空格形式也支持');
  assert.match(parseLiveArgs(['--max-tokens=0'], {}).error, /正整数/, '0 必须报错');
  assert.match(parseLiveArgs(['--max-tokens=abc'], {}).error, /正整数/, '非数字必须报错');
  assert.match(parseLiveArgs(['--max-tokens'], {}).error, /缺少取值/, '缺值必须报错');
  ok('① max_tokens 硬上限 200（超限钳制并标记）；非法值报错');

  assert.equal(LIVE_REQUEST_BUDGET, 10, '全量 8 项 = 10 请求，硬上限 10');
  assert.equal(requestBudgetExhausted(9), false, '9 次尚未用尽预算');
  assert.equal(requestBudgetExhausted(10), true, '达到上限即用尽');
  assert.equal(requestBudgetExhausted(11), true, '超过上限即用尽');
  assert.equal(requestBudgetExhausted(Number.NaN), true, '非法计数按用尽处理（不绕过守卫）');
  ok('① 请求上限守卫：硬上限 10；requestBudgetExhausted 纯函数边界');

  assert.equal(parseLiveArgs(['--json=/tmp/a.json'], {}).jsonPath, '/tmp/a.json');
  assert.equal(parseLiveArgs(['--json', '/tmp/b.json'], {}).jsonPath, '/tmp/b.json');
  assert.equal(parseLiveArgs(['--no-json'], {}).jsonPath, '', '--no-json 清空 JSON 路径');
  assert.equal(parseLiveArgs(['--doc', 'docs/x.md'], {}).docPath, 'docs/x.md');
  assert.equal(parseLiveArgs(['--help'], {}).help, true);
  assert.match(parseLiveArgs(['--what'], {}).error, /未知参数/, '未知参数必须报错');
  ok('① --json / --no-json / --doc / --help / 未知参数');
}

// ===========================================================================
// §2 凭据与接口根：env 优先；只认 deepseek 字符串；base URL 只许官方或回环
// ===========================================================================
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-live-cred-'));
  try {
    const file = path.join(tmp, 'credentials.json');
    fs.writeFileSync(file, JSON.stringify({ deepseek: 'cred-key-0123456789abcdef', dify: 'app-should-not-be-used' }));

    const envWins = resolveLiveKey({ env: { MINGDAO_API_KEY: 'env-key-0123456789abcdef' }, credentialsFile: file });
    assert.equal(envWins.key, 'env-key-0123456789abcdef', 'MINGDAO_API_KEY 必须优先于 credentials.json');
    assert.equal(envWins.source, 'env:MINGDAO_API_KEY');
    assert.ok(!envWins.source.includes(envWins.key), 'source 不得包含 key 本身');

    const fromFile = resolveLiveKey({ env: {}, credentialsFile: file });
    assert.equal(fromFile.key, 'cred-key-0123456789abcdef', '应读到 credentials.json 的 deepseek 字符串');
    assert.match(fromFile.source, /credentials:.*#deepseek$/, 'source 应标出来源，但不含 key');
    assert.ok(!fromFile.source.includes(fromFile.key), 'source 不得包含 key');

    assert.equal(liveCredentialsFile({ MINGDAO_HOME: '/tmp/mdh-home-x' }), '/tmp/mdh-home-x/credentials.json', 'MINGDAO_HOME 可改凭据位置');
    assert.match(liveCredentialsFile({}), /\.mingdao[/\\]credentials\.json$/, '默认 ~/.mingdao/credentials.json');
    assert.equal(tildifyPath(path.join(os.homedir(), '.mingdao', 'credentials.json')), '~/.mingdao/credentials.json', '记录里的凭据路径要把家目录缩成 ~（不暴露本机用户名）');
    assert.equal(tildifyPath('/tmp/other-credentials.json'), '/tmp/other-credentials.json', '非家目录路径原样');

    // 对象型 deepseek 不是本项目的存储格式 → 明确报错（不静默当没配）
    const objFile = path.join(tmp, 'obj.json');
    fs.writeFileSync(objFile, JSON.stringify({ deepseek: { apiKey: 'x' } }));
    const rObj = resolveLiveKey({ env: {}, credentialsFile: objFile });
    assert.equal(rObj.key, '');
    assert.match(rObj.error, /字符串字段 deepseek/);

    // 缺文件 / 坏 JSON：报错但不回显文件内容
    const rMissing = resolveLiveKey({ env: {}, credentialsFile: path.join(tmp, 'nope.json') });
    assert.equal(rMissing.key, '');
    assert.match(rMissing.error, /读不到凭据文件/);
    const badFile = path.join(tmp, 'bad.json');
    fs.writeFileSync(badFile, '{"deepseek":"LEAKME-not-json');
    const rBad = resolveLiveKey({ env: {}, credentialsFile: badFile });
    assert.equal(rBad.key, '');
    assert.match(rBad.error, /不是合法 JSON/);
    assert.ok(!rBad.error.includes('LEAKME'), '坏 JSON 的错误信息不得回显文件内容');
    ok('② 凭据：env 优先 > credentials.json deepseek 字符串；source 不含 key；坏/缺文件明确报错且不回显内容');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  assert.deepEqual(
    { ...resolveLiveBaseUrl({}) },
    { ok: true, baseUrl: 'https://api.deepseek.com', origin: 'https://api.deepseek.com' },
    '默认接口根必须是官方 https://api.deepseek.com',
  );
  assert.equal(resolveLiveBaseUrl({ MINGDAO_LIVE_BASE_URL: 'http://127.0.0.1:4321' }).ok, true, '本机回环（假服务器 dry-run）允许');
  assert.equal(resolveLiveBaseUrl({ MINGDAO_LIVE_BASE_URL: 'http://localhost:4321/v1' }).baseUrl, 'http://localhost:4321', '/v1 应被归一掉');
  assert.equal(resolveLiveBaseUrl({ MINGDAO_LIVE_BASE_URL: 'https://api.deepseek.com/v1' }).baseUrl, 'https://api.deepseek.com', '官方 /v1 归一');
  assert.equal(resolveLiveBaseUrl({ MINGDAO_LIVE_BASE_URL: 'https://evil.example' }).ok, false, '非官方 https 主机必须被拒（防真实 key 外泄）');
  assert.equal(resolveLiveBaseUrl({ MINGDAO_LIVE_BASE_URL: 'http://evil.example' }).ok, false, '非回环 http 必须被拒');
  assert.equal(resolveLiveBaseUrl({ MINGDAO_LIVE_BASE_URL: 'not a url' }).ok, false);
  ok('② 接口根：默认官方；只允许官方 origin 或本机回环；/v1 归一；未知主机拒绝');
}

// ===========================================================================
// §3 脱敏：key 出现即抹；redactSecrets 规则生效；截断/压单行
// ===========================================================================
{
  const key = 'live-key-abcdef0123456789';
  const r1 = redactLiveText(`upstream said: bad key ${key} (401)`, key);
  assert.ok(!r1.includes(key), '本次 key 的每一次出现都必须被抹掉');
  assert.match(r1, /\[REDACTED_KEY\]/);
  assert.ok(!redactLiveText(`x ${key} y`, key).includes(key));

  const bearer = redactLiveText('Authorization: Bearer abcdef1234567890', '');
  assert.ok(!bearer.includes('abcdef1234567890'), 'Authorization: Bearer 的值必须被 redactSecrets 掩掉');
  assert.match(bearer, /\*\*\*/);
  const sk = redactLiveText('token is sk-abcdefghijklmnopqrstuvwxyz0123456789 end', '');
  assert.ok(!sk.includes('sk-abcdefghijklmnopqrstuvwxyz0123456789'), 'sk- 前缀密钥必须被掩');
  assert.ok(!redactLiveText('line1\nline2\tline3', '', 240).includes('\n'), '必须压成单行（文档/日志防伪造）');
  assert.ok(redactLiveText('x'.repeat(500), '', 100).length <= 101, '必须截断（不记录完整响应体）');
  assert.equal(clipPreview('OK', key, 48), 'OK');

  const sum = summarizeError(new Error(`boom ${key}`), key);
  assert.ok(!sum.includes(key) && sum.includes('boom'), '错误摘要要脱敏并保留可读原因');
  assert.equal(summarizeError(null), '');
  assert.deepEqual(summarizeUsage({ input_tokens: 10, output_tokens: 2, secret: 'x', weird: 'y' }), { input_tokens: 10, output_tokens: 2 }, 'usage 只保留数值白名单，不回显任意字段');
  assert.equal(summarizeUsage(null), null);
  assert.equal(summarizeUsage({ foo: 'bar' }), null);
  ok('③ 脱敏：key 显式抹除 + redactSecrets（Bearer/sk-）+ 压单行 + 截断；usage 只取数值白名单');
}

// ===========================================================================
// §4 程序化 WAV：TTS 裸 PCM → RIFF/WAVE；wavInfo 校验；短音回退
// ===========================================================================
{
  const pcm = new Uint8Array(4800); // 2400 样本 = 24kHz 下 100ms
  const dv = new DataView(pcm.buffer);
  for (let i = 0; i < 2400; i += 1) dv.setInt16(i * 2, Math.round(Math.sin(i / 8) * 3000), true);
  const wav = pcm16ToWav(pcm, { sampleRate: 24000, channels: 1 });
  assert.equal(wav.length, 44 + 4800, 'WAV = 44 字节头 + PCM');
  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wav.subarray(8, 12)), 'WAVE');
  const info = wavInfo(wav);
  assert.equal(info.valid, true, '自动生成的 WAV 头必须合法');
  assert.equal(info.sampleRate, 24000);
  assert.equal(info.channels, 1);
  assert.equal(info.bitsPerSample, 16);
  assert.equal(info.dataBytes, 4800);
  assert.equal(info.durationMs, 100, '2400 样本 / 24kHz = 100ms');

  // 奇数长度 PCM：尾字节必须被丢弃（16-bit 样本必须成对）
  const odd = pcm16ToWav(new Uint8Array([1, 2, 3, 4, 5]), { sampleRate: 16000 });
  assert.equal(odd.length, 44 + 4, '奇数尾字节应被丢弃');
  assert.equal(wavInfo(odd).dataBytes, 4);

  const tone = makeToneWav({ seconds: 0.1, sampleRate: 16000, frequency: 440 });
  assert.equal(tone.length, 44 + 1600 * 2, '短音 WAV 长度 = 头 + 0.1s×16000 样本×2 字节');
  const toneInfo = wavInfo(tone);
  assert.equal(toneInfo.valid, true);
  assert.equal(toneInfo.sampleRate, 16000);
  assert.equal(toneInfo.durationMs, 100);
  assert.ok(makeToneWav({ seconds: 1, sampleRate: 16000 }).length > 1000, '不同时长可生成');

  assert.equal(wavInfo(new Uint8Array(10)).valid, false, '太短必须判非法');
  const badHeader = Uint8Array.from(wav);
  badHeader[0] = 0;
  assert.equal(wavInfo(badHeader).valid, false, '坏 RIFF 标记必须判非法');
  ok('④ WAV：44 字节头/PCM 数据/采样率/时长/奇数尾丢弃；wavInfo 能识别非法头；短音回退可生成');
}

// ===========================================================================
// §5 判定函数：PASS 要真凭据（text/usage/stop_reason/搜索证据/删除）——缺一项就 FAIL
// ===========================================================================
{
  const goodChat = { ok: true, outcome: 'ok', text: 'OK', usage: { input_tokens: 12, output_tokens: 2 }, stopReason: 'end_turn' };
  assert.equal(assessChatResult(goodChat).pass, true, '完整普通对话结果应 PASS');
  assert.equal(assessChatResult({ ...goodChat, text: '  ' }).pass, false, 'text 为空必须 FAIL');
  assert.equal(assessChatResult({ ...goodChat, usage: null }).pass, false, 'usage 缺失必须 FAIL');
  assert.equal(assessChatResult({ ...goodChat, usage: { foo: 'bar' } }).pass, false, 'usage 没有 token 数值必须 FAIL');
  assert.equal(assessChatResult({ ...goodChat, stopReason: '' }).pass, false, 'stop_reason 缺失必须 FAIL');
  assert.equal(assessChatResult({ ...goodChat, ok: false, error: 'HTTP 500' }).pass, false, 'ok=false 必须 FAIL');

  const searchBlock = { type: 'server_tool_use', id: 'srv_1', name: 'deepseek_web_search' };
  const goodSearch = { ok: true, text: 'DeepSeek API Docs', rawBlocks: [searchBlock, { type: 'web_search_tool_result', tool_use_id: 'srv_1', content: [{ type: 'web_search_result', url: 'https://x', title: 't' }] }], searches: [{ id: 'srv_1', queries: ['q'], results: [{}] }] };
  assert.equal(assessSearchResult(goodSearch).pass, true, '有 server_tool_use/结果 的搜索应 PASS');
  assert.equal(assessSearchResult({ ...goodSearch, rawBlocks: [], searches: [] }).pass, false, '没有 server_tool_use / 结果证据必须 FAIL');
  assert.equal(assessSearchResult({ ...goodSearch, rawBlocks: [], searches: [], text: 'x' }).pass, false, '只有 text 没搜索证据也必须 FAIL');
  assert.equal(assessSearchResult({ ...goodSearch, ok: false, error: 'HTTP 400' }).pass, false);
  assert.equal(assessSearchResult({ ...goodSearch, rawBlocks: [{ type: 'text' }], text: '' }).pass, false, '仅文本块不是搜索证据');

  const upload = { ok: true, fileId: 'file_abc', bytes: 51, expiresAfterSeconds: 3600 };
  const reference = { ok: true, text: 'MDH-LIVE-0.13.2', accessCodeMatched: true };
  const deletion = { ok: true, status: 200 };
  assert.equal(assessFilesResult({ upload, reference, deletion }).pass, true, '三段全过应 PASS');
  assert.equal(assessFilesResult({ upload: { ...upload, ok: false, error: 'x' }, reference, deletion }).pass, false, '上传失败必须 FAIL');
  assert.equal(assessFilesResult({ upload: { ...upload, fileId: '' }, reference, deletion }).pass, false, '无 fileId 必须 FAIL');
  assert.equal(assessFilesResult({ upload: { ...upload, expiresAfterSeconds: undefined }, reference, deletion }).pass, false, 'expires_after 未下传必须 FAIL');
  assert.equal(assessFilesResult({ upload, reference: { ok: false, error: 'bad doc' }, deletion }).pass, false, '引用失败必须 FAIL');
  assert.equal(assessFilesResult({ upload, reference: { ok: true, text: '  ' }, deletion }).pass, false, '引用后 text 为空必须 FAIL');
  assert.equal(assessFilesResult({ upload, reference, deletion: { ok: false, error: '403' } }).pass, false, '删除失败必须 FAIL（即使其他都过）');

  const goodTts = { ok: true, status: 200, pcm: new Uint8Array([0, 0, 1, 0]), billedChars: 18 };
  assert.equal(assessTtsResult(goodTts).pass, true, '正常 TTS 应 PASS');
  assert.equal(assessTtsResult({ ...goodTts, pcm: new Uint8Array(0) }).pass, false, '空 PCM 必须 FAIL');
  assert.equal(assessTtsResult({ ...goodTts, pcm: new Uint8Array(3) }).pass, false, '奇数长度 PCM 必须 FAIL');
  assert.equal(assessTtsResult({ ...goodTts, ok: false, error: 'HTTP 503' }).pass, false);
  assert.equal(assessTtsResult({ ...goodTts, billedChars: null }).pass, false, 'billedChars 缺失必须 FAIL');

  const wav = makeToneWav({ seconds: 0.1, sampleRate: 16000 });
  assert.equal(assessAsrResult({ ok: true, text: '明道测试语音正常', durationMs: 480 }, { audioSource: 'tts', wav }).pass, true, 'TTS 回灌且识别出文本应 PASS');
  assert.equal(assessAsrResult({ ok: true, text: '' }, { audioSource: 'tts', wav }).pass, false, 'TTS 回灌却空文本必须 FAIL');
  assert.equal(assessAsrResult({ ok: true, text: '' }, { audioSource: 'generated-tone', wav }).pass, true, '短音回退（非语音）只要求 ok + text 为字符串');
  assert.equal(assessAsrResult({ ok: false, error: 'HTTP 500' }, { audioSource: 'tts', wav }).pass, false);
  assert.equal(assessAsrResult({ ok: true }, { audioSource: 'generated-tone', wav }).pass, false, 'text 非字符串必须 FAIL');

  const goodReadUrl = {
    ok: true, outcome: 'ok', text: 'DeepSeek API 文档首页。',
    fetches: [{ id: 'srv_read_1', url: 'https://api-docs.deepseek.com/', title: 'DeepSeek API Docs' }],
    citations: [{ url: 'https://api-docs.deepseek.com/', title: 'DeepSeek API Docs', cited: 'API Docs' }],
    rawBlocks: [{ type: 'server_tool_use', name: 'deepseek_read_url' }, { type: 'web_fetch_tool_result', tool_use_id: 'srv_read_1', content: { url: 'https://api-docs.deepseek.com/', content: { title: 'DeepSeek API Docs' } } }],
  };
  assert.equal(assessReadUrlResult(goodReadUrl).pass, true, '有 web_fetch_tool_result/fetches/citations 的读链接应 PASS');
  assert.equal(assessReadUrlResult({ ...goodReadUrl, text: '  ' }).pass, false, '读链接 text 为空必须 FAIL');
  assert.equal(assessReadUrlResult({ ...goodReadUrl, fetches: [], citations: [], rawBlocks: [{ type: 'text' }] }).pass, false, '没有任何检索/引用证据必须 FAIL');
  assert.equal(assessReadUrlResult({ ...goodReadUrl, ok: false, error: 'HTTP 400' }).pass, false);
  assert.equal(assessReadUrlResult({ ok: true, text: 'x', citations: [{ url: 'u', title: 't', cited: 'c' }] }).pass, true, '仅 citations 也算读链接证据');

  const goodTitle = { ok: true, title: '核心能力介绍', text: '支持对话、联网搜索、读链接、语音等。' };
  assert.equal(assessTitleResult(goodTitle).pass, true, '返回非空标题 + 正文应 PASS');
  assert.equal(assessTitleResult({ ...goodTitle, title: '' }).pass, false, '标题为空必须 FAIL');
  assert.equal(assessTitleResult({ ...goodTitle, title: '   ' }).pass, false, '标题全空白必须 FAIL');
  assert.equal(assessTitleResult({ ...goodTitle, text: '  ' }).pass, false, '正文为空必须 FAIL');
  assert.equal(assessTitleResult({ ...goodTitle, ok: false, error: 'HTTP 500' }).pass, false);

  const goodRefusal = { ok: false, outcome: 'refused', stopReason: 'refusal', usage: { input_tokens: 18, output_tokens: 3 }, text: '我无法提供该内容。' };
  assert.equal(assessRefusalResult(goodRefusal).pass, true, 'outcome=refused + ok=false + stop_reason=refusal + usage 保留应 PASS');
  assert.equal(assessRefusalResult({ ...goodRefusal, outcome: 'ok', ok: true, stopReason: 'end_turn' }).pass, false, '上游未拒答（outcome=ok）必须 FAIL（触发输入失效）');
  assert.equal(assessRefusalResult({ ...goodRefusal, stopReason: '' }).pass, false, 'stop_reason 缺失必须 FAIL');
  assert.equal(assessRefusalResult({ ...goodRefusal, usage: null }).pass, false, 'usage 丢失必须 FAIL');
  assert.equal(assessRefusalResult({ ...goodRefusal, ok: true }).pass, false, '拒答却 ok=true 必须 FAIL（否则正文会被落盘）');

  assert.equal(verdictOf([{ ok: true }, { ok: true }]), 'PASS');
  assert.equal(verdictOf([{ ok: true }, { ok: false }]), 'FAIL');
  assert.equal(verdictOf([]), 'FAIL', '空 checks 不能算 PASS');
  ok('⑤ 判定：chat/search/files/tts/asr + read_url（检索/引用证据）、title（非空标题）、refusal（outcome/stop_reason/usage）缺一项即 FAIL');
}

// ===========================================================================
// §6 注入假 fetch 的完整编排 dry-run（零网络）
// ===========================================================================
const FAKE_KEY = 'live-test-key-0123456789abcdef';

/** 构造 SSE 文本。 */
function sseText(/** @type {{event: string, data: any}[]} */ events) {
  return events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join('');
}

function textSse(/** @type {string} */ text) {
  return sseText([
    { event: 'message_start', data: { type: 'message_start', message: { usage: { input_tokens: 12, cache_read_input_tokens: 0 } } } },
    { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
    { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } },
    { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } } },
    { event: 'message_stop', data: { type: 'message_stop' } },
  ]);
}

function searchSse() {
  return sseText([
    { event: 'message_start', data: { type: 'message_start', message: { usage: { input_tokens: 30 } } } },
    { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'srv_live_1', name: 'deepseek_web_search', input: { action: 'search', queries: ['DeepSeek API 文档'] } } } },
    { event: 'content_block_start', data: { type: 'content_block_start', index: 1, content_block: { type: 'web_search_tool_result', tool_use_id: 'srv_live_1', content: [{ type: 'web_search_result', url: 'https://api-docs.deepseek.com', title: 'DeepSeek API Docs' }] } } },
    { event: 'content_block_start', data: { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } } },
    { event: 'content_block_delta', data: { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'DeepSeek API Docs' } } },
    { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } } },
    { event: 'message_stop', data: { type: 'message_stop' } },
  ]);
}

function readUrlSse() {
  return sseText([
    { event: 'message_start', data: { type: 'message_start', message: { usage: { input_tokens: 20 } } } },
    { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'srv_read_live_1', name: 'deepseek_read_url', input: { action: 'open_page', url: 'https://api-docs.deepseek.com/' } } } },
    { event: 'content_block_start', data: { type: 'content_block_start', index: 1, content_block: { type: 'web_fetch_tool_result', tool_use_id: 'srv_read_live_1', content: { url: 'https://api-docs.deepseek.com/', content: { title: 'DeepSeek API Docs' } } } } },
    { event: 'content_block_start', data: { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } } },
    { event: 'content_block_delta', data: { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'DeepSeek API 文档首页。' } } },
    { event: 'content_block_delta', data: { type: 'content_block_delta', index: 2, delta: { type: 'citations_delta', citation: { url: 'https://api-docs.deepseek.com/', title: 'DeepSeek API Docs', cited_text: 'API Docs' } } } },
    { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 8 } } },
    { event: 'message_stop', data: { type: 'message_stop' } },
  ]);
}

function titleSse() {
  return sseText([
    { event: 'message_start', data: { type: 'message_start', message: { usage: { input_tokens: 15 } } } },
    { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
    { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '支持对话、联网搜索、读链接、语音等。' } } },
    { event: 'message_delta', data: { type: 'message_delta', delta: { title: '核心能力介绍', stop_reason: 'end_turn' }, usage: { output_tokens: 6 } } },
    { event: 'message_stop', data: { type: 'message_stop' } },
  ]);
}

function refusalSse() {
  return sseText([
    { event: 'message_start', data: { type: 'message_start', message: { usage: { input_tokens: 18, cache_read_input_tokens: 0 } } } },
    { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
    { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '我无法提供该内容。' } } },
    { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: 'refusal' }, usage: { output_tokens: 3 } } },
    { event: 'message_stop', data: { type: 'message_stop' } },
  ]);
}

/**
 * 假 fetch：模拟 Messages SSE / Files 上传/删除 / TTS PCM / ASR 文本。
 * 记录每次调用的 kind / url / method / headers / body，供断言。
 * @param {{failChat?: boolean, failSearch?: boolean, failRef?: boolean, failUpload?: boolean, failDelete?: boolean, failTts?: boolean, failAsr?: boolean}} [opts]
 */
function makeFakeFetch(opts = {}) {
  /** @type {any[]} */
  const calls = [];
  const json = (/** @type {any} */ obj, /** @type {number} */ status = 200) =>
    new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (/** @type {any} */ url, /** @type {any} */ init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    /** @type {Record<string, string>} */
    const headers = {};
    for (const [k, v] of Object.entries(init.headers || {})) headers[k.toLowerCase()] = String(v);
    const rec = { url: u, method, headers };
    if (u.endsWith('/anthropic/v1/messages')) {
      const body = JSON.parse(String(init.body || '{}'));
      const tools = Array.isArray(body.tools) ? body.tools : [];
      const kind = tools.some((/** @type {any} */ t) => t.type === 'deepseek_web_search')
        ? 'search'
        : tools.some((/** @type {any} */ t) => t.type === 'deepseek_read_url')
          ? 'readurl'
          : body.title ? 'title'
            : body.safety_check ? 'refusal'
              : Array.isArray(body.messages?.[0]?.content) ? 'ref' : 'chat';
      calls.push({ ...rec, kind, body });
      if (kind === 'chat' && opts.failChat) return json({ error: { message: `invalid api key ${FAKE_KEY} for chat` } }, 401);
      if (kind === 'search' && opts.failSearch) return json({ error: { message: 'search unavailable' } }, 400);
      if (kind === 'ref' && opts.failRef) return json({ error: { message: 'file reference rejected' } }, 400);
      if (kind === 'readurl') return new Response(readUrlSse(), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      if (kind === 'title') return new Response(titleSse(), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      if (kind === 'refusal') return new Response(refusalSse(), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      return new Response(kind === 'search' ? searchSse() : textSse(kind === 'ref' ? 'MDH-LIVE-0.13.2' : 'OK'), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (u.endsWith('/anthropic/v1/files')) {
      calls.push({ ...rec, kind: 'upload', form: init.body });
      if (opts.failUpload) return json({ error: { message: 'upload rejected' } }, 400);
      return json({ id: 'file_live_test_001', type: 'file', size_bytes: LIVE_FILE_CONTENT.length });
    }
    if (u.includes('/anthropic/v1/files/')) {
      calls.push({ ...rec, kind: 'delete' });
      if (opts.failDelete) return json({ error: { message: 'delete rejected' } }, 403);
      return json({ id: 'file_live_test_001', type: 'file_deleted' });
    }
    if (u.endsWith('/v1/tools/tts')) {
      calls.push({ ...rec, kind: 'tts', body: JSON.parse(String(init.body || '{}')) });
      if (opts.failTts) return json({ error: { message: 'tts unavailable' } }, 503);
      const pcm = new Uint8Array(4800);
      const dv = new DataView(pcm.buffer);
      for (let i = 0; i < 2400; i += 1) dv.setInt16(i * 2, Math.round(Math.sin(i / 8) * 3000), true);
      return new Response(pcm, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    }
    if (u.endsWith('/v1/tools/asr')) {
      calls.push({ ...rec, kind: 'asr', form: init.body });
      if (opts.failAsr) return json({ error: { message: 'asr unavailable' } }, 500);
      return json({ text: '明道测试语音正常', duration_ms: 480 });
    }
    calls.push({ ...rec, kind: 'unknown' });
    return new Response('not found', { status: 404 });
  };
  return { fetchImpl: /** @type {typeof fetch} */ (/** @type {any} */ (fetchImpl)), calls };
}

/** 跑一次 dry-run（默认 opts 全量；可覆盖）。 */
async function dryRun(/** @type {any} */ opts, /** @type {any} */ fake, /** @type {any} */ extra = {}) {
  return runLiveContract({
    opts: { ...parseLiveArgs(['--live'], {}), ...opts },
    apiKey: FAKE_KEY,
    baseUrl: 'http://127.0.0.1:1',
    baseOrigin: 'http://127.0.0.1:1',
    keySource: 'env:MINGDAO_API_KEY',
    fetchImpl: fake.fetchImpl,
    log: () => {},
    ...extra,
  });
}

{
  // —— 全量：8 项 PASS、10 请求、调用顺序正确、文件确实被删 ——————————————
  const fake = makeFakeFetch();
  const result = await dryRun(parseLiveArgs(['--live'], {}), fake);
  assert.equal(result.requests, 10, '全量应恰好 10 次真实请求（chat1+search1+files3+tts1+asr1+read_url1+title1+refusal1）');
  assert.ok(result.requests <= LIVE_REQUEST_BUDGET, '请求数必须 ≤ 硬上限');
  assert.ok(result.requests < 15, '总请求必须 < 15（成本硬约束）');
  assert.equal(LIVE_REQUEST_BUDGET, 10, '请求硬上限=10（全量恰为上界）');
  assert.deepEqual(result.items.map((/** @type {any} */ i) => i.id), ['chat', 'search', 'files', 'tts', 'asr', 'read_url', 'title', 'refusal'], '用例顺序固定');
  assert.deepEqual(result.totals, { pass: 8, fail: 0, skip: 0 }, '全量 dry-run 应 8 PASS');
  assert.deepEqual(fake.calls.map((c) => c.kind), ['chat', 'search', 'upload', 'ref', 'delete', 'tts', 'asr', 'readurl', 'title', 'refusal'], '调用顺序：chat→search→upload→ref→delete→tts→asr→readurl→title→refusal');
  const fileItem = result.items.find((/** @type {any} */ i) => i.id === 'files');
  assert.equal(fileItem.evidence.fileId, 'file_live_test_001', 'fileId 必须记录');
  assert.equal(fileItem.evidence.deleteOk, true, '删除状态必须记录');
  assert.equal(fileItem.evidence.expiresAfterSeconds, 3600, 'expires_after 必须记录');
  assert.equal(fileItem.evidence.accessCodeMatched, true, '引用后模型命中夹具 access code（记录在证据）');

  const chatCall = fake.calls.find((c) => c.kind === 'chat');
  const searchCall = fake.calls.find((c) => c.kind === 'search');
  const refCall = fake.calls.find((c) => c.kind === 'ref');
  const uploadCall = fake.calls.find((c) => c.kind === 'upload');
  const ttsCall = fake.calls.find((c) => c.kind === 'tts');
  const asrCall = fake.calls.find((c) => c.kind === 'asr');
  const readurlCall = fake.calls.find((c) => c.kind === 'readurl');
  const titleCall = fake.calls.find((c) => c.kind === 'title');
  const refusalCall = fake.calls.find((c) => c.kind === 'refusal');

  assert.equal(chatCall.body.model, 'deepseek-flash', 'chat 必须用 deepseek-flash');
  assert.equal(chatCall.body.max_tokens, LIVE_DEFAULT_MAX_TOKENS, 'chat 必须带小 max_tokens');
  assert.ok(!Array.isArray(chatCall.body.tools), '普通对话不应下发 server tools');
  assert.equal(chatCall.body.stream, true, 'Messages 必须走 SSE（stream:true）');
  assert.equal(chatCall.headers['x-api-key'], FAKE_KEY, 'Messages 用 x-api-key 鉴权');
  assert.ok(!chatCall.url.includes(FAKE_KEY), 'key 绝不能进 URL');
  assert.ok(Array.isArray(searchCall.body.tools) && searchCall.body.tools.some((/** @type {any} */ t) => t.type === 'deepseek_web_search'), 'search 必须声明 deepseek_web_search');
  assert.ok(!searchCall.body.tools.some((/** @type {any} */ t) => t.type === 'deepseek_read_url'), 'search 用例关闭 read_url（隔离）');
  assert.equal(refCall.headers['anthropic-beta'], 'files-api-2025-04-14', '引用文件必须带 files beta 头');
  assert.equal(refCall.body.messages[0].content[1].type, 'document', '文件引用块必须是 document（不是 image）');
  assert.equal(refCall.body.messages[0].content[1].source.file_id, 'file_live_test_001');
  assert.ok(uploadCall.form instanceof FormData, '上传必须是 multipart FormData');
  assert.equal(uploadCall.form.get('purpose'), 'user_data', '文本夹具 purpose=user_data');
  assert.equal(uploadCall.form.get('expires_after[anchor]'), 'created_at', 'expires_after[anchor] 必须下传');
  assert.equal(uploadCall.form.get('expires_after[seconds]'), '3600', 'expires_after[seconds]=3600 必须下传');
  assert.equal(uploadCall.form.get('file').name, LIVE_FILE_NAME, '上传文件名固定');
  assert.equal(ttsCall.body.text, LIVE_TTS_TEXT, 'TTS 文本固定为短句');
  assert.equal(ttsCall.body.voice_id, 'stella');
  assert.equal(ttsCall.body.format, 'pcm');
  assert.equal(ttsCall.headers.authorization, `Bearer ${FAKE_KEY}`, 'TTS 用 Bearer 鉴权（端点约定）');
  assert.equal(asrCall.headers.authorization, `Bearer ${FAKE_KEY}`, 'ASR 用 Bearer 鉴权（端点约定）');
  assert.equal(asrCall.form.get('file').name, 'mdh-live-tts.wav', 'ASR 音频来自本次 TTS 的 PCM 封装');
  assert.equal(asrCall.form.get('file').type, 'audio/wav');
  const asrItem = result.items.find((/** @type {any} */ i) => i.id === 'asr');
  assert.equal(asrItem.evidence.audioSource, 'tts', '本轮 ASR 用的是 TTS 音频');
  assert.equal(asrItem.evidence.textPreview, '明道测试语音正常');
  assert.equal(asrItem.evidence.wavSampleRate, 24000, '回灌 WAV 采样率应为 TTS 的 24kHz');
  const ttsItem = result.items.find((/** @type {any} */ i) => i.id === 'tts');
  assert.equal(ttsItem.evidence.pcmBytes, 4800);
  assert.equal(ttsItem.evidence.billedChars, 18);

  assert.ok(Array.isArray(readurlCall.body.tools) && readurlCall.body.tools.some((/** @type {any} */ t) => t.type === 'deepseek_read_url'), 'read_url 必须声明 deepseek_read_url');
  assert.ok(!readurlCall.body.tools.some((/** @type {any} */ t) => t.type === 'deepseek_web_search'), 'read_url 用例关闭 search（隔离）');
  assert.equal(readurlCall.body.messages[0].content, LIVE_READ_URL_PROMPT, 'read_url 输入固定');
  assert.ok(!readurlCall.body.title, 'read_url 用例不开 title');
  assert.equal(titleCall.body.title.enabled, true, 'title 用例必须 title={enabled:true}');
  assert.ok(!Array.isArray(titleCall.body.tools), 'title 用例不下发 server tools');
  assert.equal(titleCall.body.messages[0].content, LIVE_TITLE_PROMPT, 'title 输入固定');
  assert.equal(refusalCall.body.safety_check.level, 'high', 'refusal 用例 safety_check 保持 high（默认）');
  assert.ok(!Array.isArray(refusalCall.body.tools), 'refusal 用例不下发 server tools');
  assert.equal(refusalCall.body.messages[0].content, LIVE_REFUSAL_PROMPT, 'refusal 输入固定');

  const readurlItem = result.items.find((/** @type {any} */ i) => i.id === 'read_url');
  assert.equal(readurlItem.verdict, 'PASS');
  assert.equal(readurlItem.evidence.webFetchToolResultBlocks, 1, 'read_url 应记录 web_fetch_tool_result 块');
  assert.equal(readurlItem.evidence.fetches, 1, 'read_url 应记录 fetches');
  assert.equal(readurlItem.evidence.citations, 1, 'read_url 应记录 citations');
  const titleItem = result.items.find((/** @type {any} */ i) => i.id === 'title');
  assert.equal(titleItem.verdict, 'PASS');
  assert.equal(titleItem.evidence.title, '核心能力介绍', 'title 应记录返回标题');
  const refusalItem = result.items.find((/** @type {any} */ i) => i.id === 'refusal');
  assert.equal(refusalItem.verdict, 'PASS');
  assert.equal(refusalItem.evidence.outcome, 'refused');
  assert.equal(refusalItem.evidence.stopReason, 'refusal');
  assert.equal(refusalItem.evidence.ok, false);
  assert.deepEqual(refusalItem.evidence.usage, { input_tokens: 18, cache_read_input_tokens: 0, output_tokens: 3 }, 'refusal 应保留 usage');

  assert.ok(result.items.every((/** @type {any} */ i) => typeof i.latencyMs === 'number' && i.latencyMs >= 0), '每项都要记 latency');
  ok('⑥ dry-run 全量：8 PASS / 10 请求；调用顺序、固定输入、鉴权头、expires_after、document 引用、TTS→ASR 回灌、read_url/title/refusal 全部符合');
  ok('⑥ 全量：fileId/删除状态/expires_after/latency 均入结果；key 不进 URL');

  // —— 生成的 Markdown 文档：结构完整、不含 key ————————————————————————
  const doc = renderLiveAcceptanceMarkdown(result);
  assert.match(doc, /^# DeepSeek 线上契约真实验收 · v0\.15\.0/m, '文档标题');
  assert.match(doc, /PASS 8 \/ FAIL 0 \/ SKIP 0/, '文档汇总数字');
  assert.ok(doc.includes('| 日期（Asia/Shanghai） |'), '文档含日期行');
  for (const id of ['chat', 'search', 'files', 'tts', 'asr', 'read_url', 'title', 'refusal']) assert.ok(doc.includes(`### ${result.items.findIndex((/** @type {any} */ i) => i.id === id) + 1}. ${id} ·`), `文档逐项记录应含 ${id}`);
  assert.ok(doc.includes(LIVE_FILE_NAME), '文档应记录夹具文件名');
  assert.ok(doc.includes('file_live_test_001'), '文档应记录 fileId（脱敏记录的一部分）');
  assert.ok(doc.includes('MANUAL-ACCEPTANCE.md'), '文档链接到真机验收台账');
  assert.ok(doc.includes('MANUAL-ACCEPTANCE-linux-deb.md'), '文档链接到 Linux deb 清单');
  assert.ok(!doc.includes(FAKE_KEY), 'Markdown 绝不能包含 key');
  assert.ok(!JSON.stringify(result).includes(FAKE_KEY), '结果 JSON 绝不能包含 key');
  assert.equal(localDateText('2026-12-27T17:00:00+08:00'), '2026-12-27', '日期按 Asia/Shanghai 记');
  ok('⑥ renderLiveAcceptanceMarkdown：标题/汇总/日期/逐项/链接齐全，且不含 key');
}

{
  // —— 失败隔离：chat 401（错误消息里带 key）→ chat FAIL，其余仍跑并 PASS，key 被脱敏 ————
  const fake = makeFakeFetch({ failChat: true });
  const result = await dryRun(parseLiveArgs(['--live'], {}), fake);
  assert.deepEqual(result.totals, { pass: 7, fail: 1, skip: 0 }, 'chat 失败不得拖累其余 7 项');
  assert.equal(result.requests, 10, '失败也照常发其余请求（不重试）');
  const chat = result.items.find((/** @type {any} */ i) => i.id === 'chat');
  assert.equal(chat.verdict, 'FAIL');
  assert.equal(chat.checks.find((/** @type {any} */ c) => c.name === 'ok=true').ok, false, 'ok=false 的断言应失败');
  const dumped = JSON.stringify(result);
  assert.ok(!dumped.includes(FAKE_KEY), '上游错误里回显的 key 必须被脱敏');
  assert.ok(dumped.includes('REDACTED') || dumped.includes('***'), '应留下脱敏标记');
  const doc = renderLiveAcceptanceMarkdown(result);
  assert.ok(!doc.includes(FAKE_KEY), '失败结果的文档也不能含 key');
  assert.match(doc, /PASS 7 \/ FAIL 1 \/ SKIP 0/, '文档应如实记录 FAIL 数');
  assert.match(doc, /FAIL 项如实保留，未重试/, '有 FAIL 的结论段应如实说明');
  ok('⑥ 失败隔离：chat 401 → 仅 chat FAIL（7 PASS），其余项继续；上游回显的 key 被脱敏；文档如实记 FAIL');
}

{
  // —— Files：引用失败也必须在 finally 里删除（不泄露服务端文件）————————————
  const fake = makeFakeFetch({ failRef: true });
  const result = await dryRun(parseLiveArgs(['--live'], {}), fake);
  const files = result.items.find((/** @type {any} */ i) => i.id === 'files');
  assert.equal(files.verdict, 'FAIL', '引用失败 → files FAIL');
  assert.ok(fake.calls.some((c) => c.kind === 'delete'), '即使引用失败，也必须调用 DELETE');
  assert.equal(files.evidence.deleteOk, true, '引用失败时删除仍应成功并记录');
  const delAt = fake.calls.findIndex((c) => c.kind === 'delete');
  const refAt = fake.calls.findIndex((c) => c.kind === 'ref');
  assert.ok(delAt > refAt, 'DELETE 必须在引用之后（finally 收尾）');
  assert.deepEqual(result.totals, { pass: 7, fail: 1, skip: 0 }, '其余项不受 files 失败影响');
  ok('⑥ Files 引用失败：仍执行 DELETE（finally 语义）、删除状态入证据、files FAIL 不拖累别的项');
}

{
  // —— Files：上传失败 → 不引用/不删除（无 fileId），files FAIL，其余照跑 ——————
  const fake = makeFakeFetch({ failUpload: true });
  const result = await dryRun(parseLiveArgs(['--live'], {}), fake);
  const files = result.items.find((/** @type {any} */ i) => i.id === 'files');
  assert.equal(files.verdict, 'FAIL');
  assert.equal(files.evidence.fileId, null);
  assert.equal(files.evidence.deleteOk, false);
  assert.ok(!fake.calls.some((c) => c.kind === 'ref'), '上传失败不得再做文件引用');
  assert.ok(!fake.calls.some((c) => c.kind === 'delete'), '无 fileId 不得调用 DELETE');
  assert.equal(result.requests, 8, '上传失败时少发 2 个请求（总 8：其余 7 项各 1 次 + 上传 1 次）');
  ok('⑥ Files 上传失败：不引用/不删除（无 fileId），files FAIL，请求数相应减少');
}

{
  // —— TTS 失败 → ASR 回退到程序生成短音（独立不拖累）——————————————
  const fake = makeFakeFetch({ failTts: true });
  const opts = parseLiveArgs(['--live', '--only=tts,asr'], {});
  const result = await dryRun(opts, fake);
  const tts = result.items.find((/** @type {any} */ i) => i.id === 'tts');
  const asr = result.items.find((/** @type {any} */ i) => i.id === 'asr');
  assert.equal(tts.verdict, 'FAIL');
  assert.equal(asr.verdict, 'PASS', 'TTS 失败时 ASR 用短音回退仍可独立验证');
  assert.equal(asr.evidence.audioSource, 'generated-tone');
  assert.equal(fake.calls.find((c) => c.kind === 'asr').form.get('file').name, 'mdh-live-tone.wav');
  assert.deepEqual(result.totals, { pass: 1, fail: 1, skip: 6 }, '只选 tts,asr：1 PASS / 1 FAIL / 6 SKIP');
  assert.ok(result.items.filter((/** @type {any} */ i) => i.verdict === 'SKIP').every((/** @type {any} */ i) => /未选择/.test(i.skipReason)), '未选用例的 skipReason 明确');
  ok('⑥ TTS 失败：ASR 自动回退程序生成短音 WAV（不拖累）；--only=tts,asr 其余 6 项 SKIP 并注明原因');
}

{
  // —— --only：不发的用例不发任何请求；总数正确 ——————————————————————————
  const fake = makeFakeFetch();
  const result = await dryRun(parseLiveArgs(['--live', '--only=chat,search'], {}), fake);
  assert.equal(result.requests, 2, '--only=chat,search 只发 2 次');
  assert.deepEqual(result.items.map((/** @type {any} */ i) => i.id), ['chat', 'search', 'files', 'tts', 'asr', 'read_url', 'title', 'refusal'], '未选用例仍逐项列出（SKIP）');
  assert.deepEqual(result.totals, { pass: 2, fail: 0, skip: 6 });
  assert.ok(!fake.calls.some((c) => c.kind === 'upload' || c.kind === 'delete' || c.kind === 'tts' || c.kind === 'asr' || c.kind === 'readurl' || c.kind === 'title' || c.kind === 'refusal'), '未选用例不得发生任何请求');
  ok('⑥ --only=chat,search：只发 2 次请求；未选用例列 SKIP 且零调用');
}

{
  // —— --max-tokens=999 被钳到 200 后真实下发；以及 0 个请求的极端选择 ——————————
  const fake = makeFakeFetch();
  const opts = parseLiveArgs(['--live', '--only=chat', '--max-tokens=999'], {});
  const result = await dryRun(opts, fake);
  assert.equal(fake.calls.find((c) => c.kind === 'chat').body.max_tokens, 200, '被钳后的 max_tokens=200 必须真实下发');
  assert.equal(result.maxTokens, 200);
  assert.equal(result.maxTokensCapped, true);
  assert.equal(result.requests, 1);
  ok('⑥ --max-tokens=999：请求体里真实下发 200（硬上限），结果标记 capped');
}

{
  // —— TTS 失败 + --only=asr：无 TTS 音频，ASR 用短音，断言放宽为「返回 text 字符串」——
  const fake = makeFakeFetch();
  const result = await dryRun(parseLiveArgs(['--live', '--only=asr'], {}), fake);
  const asr = result.items.find((/** @type {any} */ i) => i.id === 'asr');
  assert.equal(asr.evidence.audioSource, 'generated-tone', '--only=asr 时没有 TTS 音频 → 短音回退');
  assert.equal(asr.verdict, 'PASS');
  assert.equal(result.requests, 1);
  ok('⑥ --only=asr（无 TTS）：自动用程序生成短音 WAV 并 PASS');
}

{
  // —— 幂等/顺序：两次全量 dry-run 的 verdict/请求数/汇总/顺序完全一致（无共享状态泄漏）——
  const a = await dryRun(parseLiveArgs(['--live'], {}), makeFakeFetch());
  const b = await dryRun(parseLiveArgs(['--live'], {}), makeFakeFetch());
  assert.deepEqual(a.items.map((/** @type {any} */ i) => i.verdict), b.items.map((/** @type {any} */ i) => i.verdict), '两次运行 verdict 序列一致');
  assert.equal(a.requests, b.requests, '两次运行请求数一致');
  assert.deepEqual(a.totals, b.totals, '两次运行汇总一致');
  assert.deepEqual(a.items.map((/** @type {any} */ i) => i.id), b.items.map((/** @type {any} */ i) => i.id), '两次运行顺序一致');
  ok('⑥ 幂等/顺序：两次全量 dry-run 的 verdict/请求数/汇总/顺序完全一致（无共享状态泄漏）');
}

// ===========================================================================
// §7 CLI 行为：默认 SKIP、不联网、exit 0；--live 缺凭据 exit 2
// ===========================================================================
{
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-live-home-'));
  try {
    /** 用一个「一定能被发现」的假凭据路径跑 CLI：若它真发请求会失败，但默认路径不应读凭据/联网。 */
    const baseEnv = {
      ...process.env,
      MINGDAO_LIVE: '',
      MINGDAO_API_KEY: '',
      MINGDAO_HOME: tmpHome,
      MINGDAO_LIVE_BASE_URL: '',
    };
    const off = spawnSync(process.execPath, [scriptPath], { cwd: root, env: baseEnv, encoding: 'utf8', timeout: 30000 });
    assert.equal(off.status, 0, `默认调用必须 exit 0：${off.stderr}`);
    assert.match(off.stdout, /SKIP/, '默认必须明确打印 SKIP');
    assert.match(off.stdout, /未发送任何网络请求/, '默认必须声明没发请求');
    assert.equal((off.stdout + off.stderr).length < 2000, true, '默认输出简短');
    assert.ok(!off.stdout.includes('PASS'), '默认输出不得出现任何 PASS 字样（避免被误读为已验证）');

    const help = spawnSync(process.execPath, [scriptPath, '--help'], { cwd: root, env: baseEnv, encoding: 'utf8', timeout: 30000 });
    assert.equal(help.status, 0, '--help 应 exit 0');
    assert.match(help.stdout, /默认只打印 SKIP、不联网/);
    assert.match(help.stdout, /MINGDAO_LIVE/);

    // --live 但无凭据：明确失败（exit 2），不能悄悄 SKIP 后返回 0 冒充成功
    const liveNoKey = spawnSync(process.execPath, [scriptPath, '--live', '--no-json'], { cwd: root, env: baseEnv, encoding: 'utf8', timeout: 30000 });
    assert.equal(liveNoKey.status, 2, '--live 但没有凭据应 exit 2');
    assert.match(liveNoKey.stderr, /没有可用凭据/, '缺凭据必须说明');

    // 参数错误：exit 2，且不联网
    const badArg = spawnSync(process.execPath, [scriptPath, '--live', '--only=nope', '--no-json'], { cwd: root, env: baseEnv, encoding: 'utf8', timeout: 30000 });
    assert.equal(badArg.status, 2, '非法 --only 应 exit 2');
    assert.match(badArg.stderr, /参数错误/);
    ok('⑦ CLI：无 live → SKIP + exit 0（不发请求、不出现 PASS）；--help；--live 缺凭据 → exit 2；参数错误 → exit 2');
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
}

// ===========================================================================
// §8 install.sh 业务源码 pin（审计 M-05 / 报告3）：不得再取可变 main
// ===========================================================================
{
  const src = fs.readFileSync(installShPath, 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

  // 内置发布 tag 常量：独立运行（curl 到 /tmp、无 package.json）时靠它定 tag。
  const def = /^MINGDAO_DEFAULT_VERSION="(v\d+\.\d+\.\d+)"/m.exec(src);
  assert.ok(def, 'install.sh 必须有钉死的 MINGDAO_DEFAULT_VERSION="vX.Y.Z"');
  const cmp = (/** @type {string} */ a, /** @type {string} */ b) => {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < 3; i += 1) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    return 0;
  };
  // 发布 bump 守卫：常量不得落后于 package.json 版本（落后 = 独立安装会去取旧 tag）。
  // 允许「提前到目标 tag」（发版进行中 package.json 尚未 bump，如当前 0.13.1 → 默认 v0.13.2）；
  // 每次 bump package.json 时必须同步这个常量，否则这里会红。
  assert.ok(cmp(def[1].slice(1), pkg.version) >= 0, `MINGDAO_DEFAULT_VERSION=${def[1]} 不得落后于 package.json 版本 ${pkg.version}（bump 时请同步 install.sh）`);
  assert.match(src, /MINGDAO_VERSION:-/, '必须允许环境变量 MINGDAO_VERSION 覆盖（默认非空判断）');
  ok(`⑧ install.sh：MINGDAO_DEFAULT_VERSION=${def[1]} 钉死（≥ package.json ${pkg.version}）；MINGDAO_VERSION 可覆盖`);

  // URL 表：不再出现 main；三平台都按 %TAG% 取 tag 归档
  const urls = /REPO_URLS="\n([\s\S]*?)\n"/.exec(src);
  assert.ok(urls, 'install.sh 必须定义 REPO_URLS');
  assert.doesNotMatch(urls[1], /\/main\b|archive\/main|refs\/heads\/main/, 'REPO_URLS 不得再指向可变的 main');
  assert.ok(urls[1].includes('%TAG%'), 'REPO_URLS 必须用 %TAG% 占位（由 url_for 内插钉定 tag）');
  assert.match(urls[1], /github\|.*\/archive\/refs\/tags\/%TAG%\.tar\.gz/, 'GitHub 源码包必须是 tag 归档 URL');
  assert.match(urls[1], /gitee\|.*\/repository\/archive\/%TAG%\.tar\.gz/, 'Gitee 源码包必须是 tag 归档 URL');
  assert.match(urls[1], /gitcode\|.*\/-\/archive\/%TAG%\/MingDao-Harness-%TAG%\.tar\.gz/, 'GitCode 源码包必须是 tag 归档 URL');
  assert.match(src, /url_for\(\)\{[^\n]*sed "s\/%TAG%\/\$\{MINGDAO_VERSION\}\/g"/, 'url_for 必须把 %TAG% 替换成 MINGDAO_VERSION');
  ok('⑧ install.sh：三平台 REPO_URLS 全改为 tag 归档（%TAG%），不再有 main/main.tar.gz');

  // 获取源码：clone 必须 --branch <tag>；已有仓库必须 fetch tag + detached checkout（不再 pull main）
  assert.match(src, /git clone --depth 1 --branch "\$tag" --quiet "\$git_url" "\$dir"/, '新克隆必须 --branch <tag>（否则 clone 的是默认分支 main）');
  assert.doesNotMatch(src, /git -C "\$dir" pull --ff-only/, '已有仓库不得再 `git pull --ff-only`（会跟着 main 走）');
  assert.match(src, /git -C "\$dir" fetch --depth 1 --quiet origin "\$tag"/, '已有仓库必须只浅取钉定 tag');
  assert.match(src, /git -C "\$dir" checkout --quiet --detach FETCH_HEAD/, '已有仓库必须 detached checkout 到该 tag 的提交');
  assert.match(src, /verify_source_version/, '必须有 tag 版本 ↔ package.json 版本一致性校验（verify_source_version）');
  assert.match(src, /if \[ "\$REPO_MODE" != "local" \]; then verify_source_version; fi/, '只对「获取来的源码」做版本一致性校验（就地仓库不查）');
  assert.match(src, /MINGDAO_VERSION 非法/, '必须校验 MINGDAO_VERSION 字符（防拼 URL/选项注入）');
  ok('⑧ install.sh：clone --branch <tag>；已有仓库 fetch tag + checkout --detach（无 pull main）；tag 版本一致性校验；非法 MINGDAO_VERSION 拒绝');

  // 行为：抽出真实 REPO_URLS + url_for，按 v9.9.9 取值必须全是 tag URL（不是 main）
  const bash = ['bash', '/bin/bash'].find((b) => {
    const r = spawnSync(b, ['-c', 'exit 0'], { encoding: 'utf8' });
    return !r.error && r.status === 0;
  });
  if (bash) {
    const start = src.indexOf('REPO_URLS="');
    const end = src.indexOf('is_repo(){');
    assert.ok(start > 0 && end > start, '应能截出 REPO_URLS…url_for 片段');
    const snippet = ['set -euo pipefail', 'MINGDAO_VERSION="v9.9.9"', src.slice(start, end), 'url_for github 3', 'url_for gitcode 3', 'url_for gitee 3'].join('\n');
    const r = spawnSync(bash, ['-c', snippet], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, `url_for 行为用例应成功：${r.stderr}`);
    const lines = r.stdout.trim().split('\n');
    assert.equal(lines.length, 3, '应输出 3 个平台 URL');
    for (const line of lines) {
      assert.ok(line.includes('v9.9.9'), `URL 必须内插钉定 tag：${line}`);
      assert.ok(!line.includes('main'), `URL 不得含 main：${line}`);
    }
    assert.ok(lines[0].endsWith('/v9.9.9.tar.gz'), 'GitHub URL 以 tag 结尾');
    assert.ok(lines[1].includes('/-/archive/v9.9.9/MingDao-Harness-v9.9.9.tar.gz'), 'GitCode URL 含 tag 两处');
    assert.ok(lines[2].includes('/repository/archive/v9.9.9.tar.gz'), 'Gitee URL 含 tag');
    ok('⑧ 行为：真实 url_for 对 v9.9.9 输出三平台 tag URL（无 main）');

    // 行为：pin 解析块——无 package.json → 用内置常量；有仓库 → 用 package.json 版本；非法版本 → 非 0
    const pinStart = src.indexOf('MINGDAO_DEFAULT_VERSION="');
    const pinEnd = src.indexOf('if is_repo "$SCRIPT_DIR"; then');
    assert.ok(pinStart > 0 && pinEnd > pinStart, '应能截出版本钉定块');
    const prelude = ['set -euo pipefail', 'die(){ echo "DIE $*" >&2; exit 1; }'];
    const pinBlock = src.slice(pinStart, pinEnd);
    const runPin = (/** @type {string} */ dir, /** @type {string} */ ver) => {
      const env = { ...process.env };
      delete env.MINGDAO_VERSION;
      if (ver !== '') env.MINGDAO_VERSION = ver;
      const script = [...prelude, `SCRIPT_DIR=${JSON.stringify(dir)}`, pinBlock, 'printf "%s" "$MINGDAO_VERSION"'].join('\n');
      return spawnSync(bash, ['-c', script], { cwd: root, env, encoding: 'utf8' });
    };
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-pin-empty-'));
    try {
      const standalone = runPin(emptyDir, '');
      assert.equal(standalone.status, 0, `独立运行 pin 解析应成功：${standalone.stderr}`);
      assert.equal(standalone.stdout, def[1], '无 package.json 时默认必须用内置发布 tag 常量');
      const inRepo = runPin(root, '');
      assert.equal(inRepo.status, 0, `仓库内 pin 解析应成功：${inRepo.stderr}`);
      assert.equal(inRepo.stdout, `v${pkg.version}`, '有仓库时默认取 package.json 的版本（vX.Y.Z）');
      const override = runPin(emptyDir, 'v0.13.1');
      assert.equal(override.status, 0);
      assert.equal(override.stdout, 'v0.13.1', '显式 MINGDAO_VERSION 必须覆盖内置常量');
      const bad = runPin(emptyDir, 'v1;rm -rf /');
      assert.notEqual(bad.status, 0, '非法 MINGDAO_VERSION 必须非 0（防注入）');
      assert.match(bad.stderr, /MINGDAO_VERSION 非法/);
      const opt = runPin(emptyDir, '--upload-pack=evil');
      assert.notEqual(opt.status, 0, '以 - 开头的 MINGDAO_VERSION 必须被拒（防被 git 当选项）');
      ok('⑧ 行为：无 package.json → 内置 tag；有仓库 → package.json 版本；MINGDAO_VERSION 可覆盖；非法/以 - 开头被拒');
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  } else {
    console.log('  ⚠ 本机没有 bash，跳过 install.sh 的 url_for/pin 行为用例（静态断言已覆盖）');
  }
}

console.log(`\nlive-contract-logic：${passed} 组断言全部通过`);
