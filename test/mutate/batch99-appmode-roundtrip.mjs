// 批九十九（v0.11.1）：应用模式**往返 + latest_reminder 接线 + 模型回落可见**的变异验证。
//
// 目标（审计 C-1 / H-4 / M-9）：把本轮修好的跨轮协议持久化、日期元信息接线、回落披露逐个改回
// 缺陷，`test/app-mode-roundtrip.js` 必须**当场红**，且失败输出里出现对应 `expect` 关键词
// （关键词 = 断言原文，防止"红是红了，但不是你改坏的那条"）。
//
// 为什么需要这一批：C-1 的根因正是「写端零覆盖」——旧套件只对读取端用合成历史断言，
// 修好写端后若没有变异守卫，下一版仍可悄悄把 `rawBlocks` 换回 `r.text` 而不被发现。
//
// 覆盖（10 条）：
//   · 聚合层：原始协议块被改写成 UI 名 / text_delta 不回填原始块；
//   · 落盘：成功回合只写纯文本（C-1 原缺陷）；
//   · latest_reminder：Web 不注入 / CLI 不注入 / 幂等失效（重复叠加）；
//   · 模型回落（M-9）：Web banner 消失 / done 帧丢 model / CLI 提示消失。
//
// 用法：node test/mutate/batch99-appmode-roundtrip.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const ROUNDTRIP = () => M.suite('test/app-mode-roundtrip.js');
const APP = 'src/deepseek-app.js';
const RUN = 'src/web/app-mode-run.js';
const CMD = 'src/commands/app.js';

// ① 聚合层把原始块改写成 UI 名：落盘/回放里出现 tool_use/fetch_result（协议要求 server_tool_use 等）。
M.mutate({
  name: '① rawBlocks 被改写成 UI 块名',
  file: APP,
  from: '    const raw = cloneRawBlock(block);',
  to: "    const raw = { ...block, type: block.type === 'server_tool_use' ? 'tool_use' : block.type }; // 变异：原始块改名",
  expect: ['协议原名'],
  run: ROUNDTRIP,
});

// ② text_delta 不回填对应原始块：落盘 text 块只有空字符串，回放等于清空上一轮正文。
M.mutate({
  name: '② text_delta 不回填原始块',
  file: APP,
  from: "      appendRaw('text', delta.text);",
  to: '      // 变异：text_delta 只进 out.text，不回填原始块',
  expect: ['按 index 累积'],
  run: ROUNDTRIP,
});

// ③ 成功回合只落纯文本：C-1 原缺陷——rawBlocks 全丢，回放端数组分支永不命中。
M.mutate({
  name: '③ 成功回合只落纯文本（C-1 原缺陷）',
  file: RUN,
  from: "        content: Array.isArray(r.rawBlocks) && r.rawBlocks.length ? r.rawBlocks : (r.text || ''),",
  to: "        content: r.text || '', // 变异：协议块与 signature 全丢",
  expect: ['assistant.content 必须是数组'],
  run: ROUNDTRIP,
});

// ④ Web 不注入 latest_reminder：联网搜索拿不到当前日期/地点（H-4 原缺陷）。
M.mutate({
  name: '④ Web 不注入 latest_reminder',
  file: RUN,
  // v0.13.2（M-08）/ v0.14.0（M-11）：首轮 user 正文改为 currentUserContent（appUser.text 或
  // [text, document] 数组），锚点跟随新源码——语义不变：去掉 withLatestReminder 注入。
  from: `    const appMessages = withLatestReminder(
      buildAppMessages(session.messages, currentUserContent, { maxTurns }),
      reminder,
    );`,
  to: '    const appMessages = buildAppMessages(session.messages, currentUserContent, { maxTurns }); // 变异：不注入 latest_reminder',
  expect: ['latest_reminder + user'],
  run: ROUNDTRIP,
});

// ⑤ withLatestReminder 不识别已有 reminder：重复调用叠加第二条（违反官方"紧跟 user"且会 400）。
M.mutate({
  name: '⑤ latest_reminder 幂等失效（重复叠加）',
  file: APP,
  from: "  if (prev && typeof prev === 'object' && prev.role === 'latest_reminder') {",
  to: '  if (false) { // 变异：不识别已存在的 latest_reminder',
  expect: ['幂等'],
  run: ROUNDTRIP,
});

// ⑥ CLI 不注入 latest_reminder。
M.mutate({
  name: '⑥ CLI 不注入 latest_reminder',
  file: CMD,
  from: `  const messages = withLatestReminder(buildAppMessages(parsed.question, attachments), appLatestReminder({ channel: 'App' }));`,
  to: '  const messages = buildAppMessages(parsed.question, attachments); // 变异：不注入 latest_reminder',
  expect: ['CLI 必须注入 reminder'],
  run: ROUNDTRIP,
});

// ⑦ Web 模型回落不提示：用户配 pro、实际发 flash 却零提示（M-9 原缺陷）。
M.mutate({
  name: '⑦ Web 模型回落不提示',
  file: RUN,
  from: `      send({
        type: 'banner',
        text: \`应用模式仅支持 \${APP_DEFAULT_MODEL}（服务端工具要求），本轮已从 \${modelInfo.configured} 切换；如需该模型请关闭应用模式。\`,
      });`,
  to: '      /* 变异：回落静默，不提示用户 */',
  expect: ['回落必须发一条可见 banner'],
  run: ROUNDTRIP,
});

// ⑧ done 帧丢 model：前端无法知道实际使用的模型（只能看服务端日志）。
M.mutate({
  name: '⑧ done 帧不带 model',
  file: RUN,
  from: `        text: r.text || '',
        // 审计 M-9：把**实际使用的**模型回给前端（回落时用户可对照 banner 提示）。
        model: appModel,`,
  to: `        text: r.text || '', // 变异：done 帧不带实际模型`,
  expect: ['done 帧必须带实际使用的 model'],
  run: ROUNDTRIP,
});

// ⑨ CLI 回落不打印提示行。
M.mutate({
  name: '⑨ CLI 模型回落不提示',
  file: CMD,
  from: '  if (modelInfo.fellBack && !parsed.json) {',
  to: '  if (false) { // 变异：回落静默，不打印提示',
  expect: ['CLI 必须打印一行回落提示'],
  run: ROUNDTRIP,
});

// ⑩ CLI --json 回落不带 model/fellBackFrom（机器可读侧也看不到被替换）。
M.mutate({
  name: '⑩ --json 回落字段缺失',
  file: CMD,
  from: "  const fallbackJson = modelInfo.fellBack ? { model, fellBackFrom: modelInfo.configured } : {};",
  to: '  const fallbackJson = {}; // 变异：--json 不披露回落',
  expect: ['--json 回落时必须带 model 字段'],
  run: ROUNDTRIP,
});

// 说明：本批只跑 `test/app-mode-roundtrip.js`（8 项）。`src/web/app-mode.js` 的
// `appModelInfoOf` 由同一套件的纯函数断言覆盖（三条回落口径一致），其变异锚点是
// `if (typeof single === 'function') return single(cfg);`——该行在 app-mode.js 里出现两次
// （appModelOf / appModelInfoOf），单一 from 锚点无法唯一定位，故不为它单列条目，避免
// 改到错误函数造成"变异全红但变异点不是它"的假保证。

process.exit(M.report() ? 0 : 1);
