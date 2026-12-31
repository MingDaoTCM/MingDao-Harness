// 「能力与平台」矩阵 + 空态轻量化的回归套件（UI v2 §4.7 / §4.8 / M3）。
//
// 运行：node test/capability-matrix.js
//
// 本套件钉住两件事：
//   ① 设置 ›「能力与平台」的 9 行矩阵来自 `src/web/capability-matrix.js` 单一真源，
//      且 **CLI 列的每个 ✓ 都能被源码证实**（`fs.readFileSync` 断言证据里的文件/参数
//      确实存在）——否则矩阵就只是宣传；WebUI ✓ 有对称证据；WebUI 列的 — 用弱断言钉住
//      "前端没有该入口"（前端没有静态类型，无法证明否定命题，注释里写明这是弱断言）；
//      v0.16.0（U-IMG）：文件输入（Files）WebUI 已接入（图片 + PDF/Word/PPT 经 Files API，
//      带 files beta 头）→ webui:true + webuiEvidence；ASR/TTS 仍 CLI-only → webui:false。
//   ② 平台限制文案由 `platformLimits(platform)` 生成、随平台变化，HTML 里不写死平台；
//   ③ 空态轻量化的 DOM 结构（一行标题 + 三张示例卡 + 一行小字 + 两个 chip），
//      以及"示例只填不发送"语义与随机池不抖动逻辑仍在。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const C = await import(pathToFileURL(path.join(root, 'src', 'web', 'capability-matrix.js')).href);
const html = fs.readFileSync(path.join(root, 'src', 'web', 'index.html'), 'utf8');
const appSrc = fs.readFileSync(path.join(root, 'src', 'web', 'app.js'), 'utf8');
/** 读 src 下的源码（证据断言用）。 @param {string} rel */
const readSrc = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

let passed = 0;
/** @param {string} name */
function ok(name) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

try {
  // ---------- ① 矩阵完整性：恰好 9 行、列序固定、每行四字段 ----------
  {
    assert.deepEqual([...C.CAPABILITY_COLUMNS], ['能力', 'CLI', 'WebUI', '说明'], '列必须是 能力 / CLI / WebUI / 说明');
    assert.equal(C.CAPABILITY_ROWS.length, 9, '矩阵必须恰好 9 行');
    const names = C.CAPABILITY_ROWS.map((r) => r.name);
    assert.deepEqual(names, [
      '联网搜索', '深度思考搜索', '阅读链接', '文件输入（Files）', '安全校验',
      '会话标题', 'latest_reminder', '语音识别 ASR', '语音合成 TTS',
    ], '9 行能力名必须与设计稿一致（顺序固定，防止悄悄删行）');
    const matrix = C.CAPABILITY_ROWS.map((r) => [r.name, r.cli, r.webui]);
    assert.deepEqual(matrix, [
      ['联网搜索', true, true],
      ['深度思考搜索', true, true],
      ['阅读链接', true, true],
      ['文件输入（Files）', true, true],
      ['安全校验', true, true],
      ['会话标题', false, true],
      ['latest_reminder', true, true],
      ['语音识别 ASR', true, false],
      ['语音合成 TTS', true, false],
    ], 'CLI / WebUI 可用性必须与设计稿一致（每格都是承诺）');
    for (const r of C.CAPABILITY_ROWS) {
      assert.ok(typeof r.note === 'string' && r.note.trim().length > 0, `${r.name} 必须有说明文案`);
      assert.equal(typeof r.cli, 'boolean', `${r.name} 的 cli 必须是布尔值（不能用字符串冒充）`);
      assert.equal(typeof r.webui, 'boolean', `${r.name} 的 webui 必须是布尔值`);
    }
    assert.equal(C.cellMark(true), '✓', '可用必须渲染为 ✓');
    assert.equal(C.cellMark(false), '—', '不可用必须渲染为 —（不是空白）');
    // v0.16.0（U-IMG）诚实性文案：文件输入写明 Web 应用模式 + Web 传输上限；ASR/TTS 如实写 CLI-only。
    const fileRow = C.CAPABILITY_ROWS.find((r) => r.name === '文件输入（Files）');
    assert.ok(fileRow && /Web/.test(fileRow.note) && /Files API/.test(fileRow.note), '文件输入行必须写明 Web 应用模式已接入 Files API');
    assert.ok(/20MB/.test(fileRow.note) && /100 MiB/.test(fileRow.note), '文件输入行必须如实写明 Web 与 CLI 的体积口径差异');
    for (const name of ['语音识别 ASR', '语音合成 TTS']) {
      const row = C.CAPABILITY_ROWS.find((r) => r.name === name);
      assert.ok(row && row.webui === false && /CLI-only/.test(row.note) && /v0\.16\.0/.test(row.note), `${name} 必须如实标 CLI-only（WebUI 未接，v0.16.0 保留）`);
    }
    ok('① 矩阵完整性：9 行 / 列序 / 每格 CLI·WebUI / 说明非空 / ✓—符号 / 文件输入与 ASR·TTS 诚实文案');
  }

  // ---------- ② CLI ✓ 的源码证据（矩阵诚实性的核心） ----------
  // 规则：CLI 列每打一个 ✓，就必须在 src 里找到一个真实参数/接线；证据对不上 = 矩阵在宣传。
  {
    const cliYes = C.CAPABILITY_ROWS.filter((r) => r.cli);
    assert.equal(cliYes.length, 8, 'CLI 列应有 8 个 ✓（会话标题为 —）');
    for (const r of cliYes) {
      const ev = r.evidence;
      assert.ok(ev && typeof ev === 'object', `${r.name} 的 CLI ✓ 必须带 evidence（源码证据）`);
      assert.ok(ev.file && /^src\//.test(ev.file), `${r.name} 的 evidence.file 必须是仓库内 src 路径`);
      assert.ok(Array.isArray(ev.tokens) && ev.tokens.length > 0, `${r.name} 的 evidence.tokens 不能为空`);
      const src = readSrc(ev.file);
      for (const token of ev.tokens) {
        assert.ok(src.includes(token), `${r.name} 的 CLI 证据「${token}」必须在 ${ev.file} 里真实存在（防矩阵变成宣传）`);
      }
      assert.ok(ev.label.includes(ev.file), `${r.name} 的 evidence.label 必须写明文件路径（用户可自行核对）`);
    }
    // 具体到每一条（防止把某行证据复制到另一行）：
    assert.ok(readSrc('src/commands/app.js').includes('--search'), '联网搜索的 CLI 证据必须是 --search');
    assert.ok(readSrc('src/commands/app.js').includes('--think'), '深度思考的 CLI 证据必须是 --think');
    assert.ok(readSrc('src/commands/app.js').includes('--no-url'), '阅读链接的 CLI 证据必须是 --no-url（默认开）');
    assert.ok(readSrc('src/commands/app.js').includes('--file'), '文件输入的 CLI 证据必须是 --file');
    assert.ok(readSrc('src/commands/app.js').includes('--asr'), 'ASR 的 CLI 证据必须是 --asr');
    assert.ok(readSrc('src/commands/app.js').includes('--tts'), 'TTS 的 CLI 证据必须是 --tts');
    assert.ok(readSrc('src/commands/app.js').includes('withLatestReminder'), 'latest_reminder 的 CLI 证据必须在命令里注入');
    assert.ok(readSrc('src/commands/app.js').includes('safetyLevel'), '安全校验的 CLI 证据必须透传 safetyLevel');
    ok('② CLI ✓ 证据：8 条逐行 readFileSync 断言（参数/接线真实存在）+ label 写明文件');
  }

  // ---------- ③ WebUI ✓ 证据（对称检查，防止 WebUI ✓ 也是空话） ----------
  {
    const webYes = C.CAPABILITY_ROWS.filter((r) => r.webui);
    assert.equal(webYes.length, 7, 'WebUI 列应有 7 个 ✓（v0.16.0 文件输入已接入）');
    for (const r of webYes) {
      const ev = r.webuiEvidence;
      assert.ok(ev && ev.file && Array.isArray(ev.tokens) && ev.tokens.length > 0, `${r.name} 的 WebUI ✓ 必须带 webuiEvidence`);
      const src = readSrc(ev.file);
      for (const token of ev.tokens) {
        assert.ok(src.includes(token), `${r.name} 的 WebUI 证据「${token}」必须在 ${ev.file} 里真实存在`);
      }
    }
    // 文件输入（v0.16.0 U-IMG）：WebUI ✓ 的源码证据必须钉住「真的有 Files 上传 + document 块 + hasFiles」。
    const fileWebEv = C.CAPABILITY_ROWS.find((r) => r.name === '文件输入（Files）').webuiEvidence;
    assert.ok(fileWebEv && fileWebEv.file === 'src/web/app-mode-run.js', '文件输入的 WebUI 证据必须指向 app-mode-run.js');
    for (const token of ['hasFiles: uploadedFileIds.length > 0 || documentBlocks.length > 0', 'appModeDocumentPlan', 'appDocumentBlock']) {
      assert.ok(readSrc('src/web/app-mode-run.js').includes(token), `文件输入 WebUI 证据「${token}」必须真实存在`);
    }
    ok('③ WebUI ✓ 证据：7 条对称断言（标题/应用模式/安全校验/latest_reminder/文件输入 Files 都有接线）');
  }

  // ---------- ④ WebUI — 的弱断言 ----------
  // ⚠ 弱断言：前端没有静态类型，无法证明"永远没有别的路径"；这里只钉住
  //   「src/web/app.js 里没有该能力的参数/端点字面量」，即"没有入口"。
  //   动态拼 URL 理论上可绕过 —— 所以标注 weak，并且不把它当成强安全证据。
  {
    const webNo = C.CAPABILITY_ROWS.filter((r) => r.webui === false);
    assert.deepEqual(webNo.map((r) => r.name), ['语音识别 ASR', '语音合成 TTS'], 'v0.16.0 起 WebUI 未接的只剩 ASR/TTS 这 2 项（文件输入已接入）');
    for (const r of webNo) {
      const gap = r.webuiGap;
      assert.ok(gap && gap.weak === true, `${r.name} 的 WebUI — 必须带 webuiGap 并标注 weak:true（弱断言）`);
      assert.ok(gap.file === 'src/web/app.js' && Array.isArray(gap.absent) && gap.absent.length > 0, `${r.name} 的 webuiGap 必须指向 app.js 并给 absent tokens`);
      const src = readSrc(gap.file);
      for (const token of gap.absent) {
        assert.ok(!src.includes(token), `${r.name}：WebUI 前端不得引用「${token}」（弱断言：只保证没有入口/请求字面量）`);
      }
    }
    ok('④ WebUI — 弱断言：ASR/TTS 2 项前端无 --asr/--tts 入口（注释写明弱断言边界）');
  }

  // ---------- ⑤ 平台限制：由平台名生成、随平台变化、HTML 不写死 ----------
  {
    const darwin = C.platformLimits('darwin');
    assert.deepEqual(darwin, ['沙箱隔离仅 Linux 可用（当前 darwin 无沙箱）', '应用模式需 DeepSeek 官方 API Key'],
      'darwin 的沙箱限制必须写「当前 darwin 无沙箱」+ 应用模式需官方 Key');
    const win = C.platformLimits('win32');
    assert.ok(win[0].includes('当前 win32 无沙箱'), 'win32 的限制文案必须随平台变化');
    assert.notEqual(darwin[0], win[0], '不同平台的沙箱限制文案必须不同（不能写死）');
    assert.equal(C.platformLimits('linux')[0], '沙箱隔离可用（Linux / bubblewrap；实际能力以「权限与沙箱」页的检测结果为准）',
      'linux 上不得再声称「无沙箱」（bubblewrap 是否可用由权限页检测）');
    assert.ok(!C.platformLimits('linux')[0].includes('无沙箱'), 'linux 的限制文案不得自相矛盾');
    // 用真实 process.platform 生成：测试所在平台的文案必须包含该平台名（linux 除外）。
    const cur = C.currentPlatform();
    assert.equal(cur, process.platform, 'currentPlatform() 在 node 下必须等于 process.platform');
    // v0.12.6（审计 M-11 / batch104 ⑦）：夹具 UA 必须与**宿主相反**。
    // 旧夹具在 Windows 宿主上 UA=Win32，与 process.platform 同值——把「process.platform 优先」分支删掉后
    // 回落到 UA 判定恰好还是 win32，断言全绿、变异逃逸（macOS/Linux 腿才有区分力）。现在任何宿主上
    // 把优先分支改坏都会得到 oppositePlatform ≠ process.platform，当场红。
    const OPPOSITE_UA =
      process.platform === 'win32'
        ? { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15', platform: 'MacIntel' }
        : { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', platform: 'Win32' };
    const oppositePlatform = process.platform === 'win32' ? 'darwin' : 'win32';
    assert.equal(C.currentPlatform(OPPOSITE_UA), process.platform,
      '有 process 时必须优先 process.platform（相反 UA 夹具不得覆盖服务端平台）');
    // 同时钉住无 process 时的 UA 回落本身仍可用（浏览器场景）；临时把 process.platform 置空后必须回落到相反平台。
    const platformDesc = Object.getOwnPropertyDescriptor(process, 'platform');
    try {
      Object.defineProperty(process, 'platform', { value: undefined, configurable: true });
      assert.equal(C.currentPlatform(OPPOSITE_UA), oppositePlatform,
        '无 process.platform 时必须按 UA 回落到与宿主相反的平台（相反夹具）');
    } finally {
      Object.defineProperty(process, 'platform', platformDesc);
    }
    assert.equal(process.platform, cur, '临时置空 process.platform 后必须原样恢复');
    if (process.platform !== 'linux') {
      assert.ok(C.platformLimits(process.platform)[0].includes(process.platform), '平台限制文案必须由 process.platform 生成');
    }
    assert.equal(C.normalizePlatform('WIN32'), 'win32', '平台名归一化为小写（与 process.platform 同一口径）');
    assert.equal(C.normalizePlatform(null), 'unknown', '未知平台不得编造平台名');
    // HTML 不得写死平台名 / 沙箱结论：面板内容必须由 JS 从模块生成。
    const panelStart = html.indexOf('<section class="cfg-panel" data-panel="capability">');
    assert.ok(panelStart > 0, '（前置）应有 data-panel="capability" 面板');
    const panel = html.slice(panelStart, html.indexOf('</section>', panelStart));
    for (const token of ['darwin', 'win32', '无沙箱']) {
      assert.ok(!panel.includes(token), `能力与平台面板不得写死「${token}」——平台限制必须由 platformLimits(process.platform 同源) 生成`);
    }
    assert.ok(C.platformLimitSearchText('darwin').includes('沙箱') && C.platformLimitSearchText('darwin').includes('API Key'), '平台限制行也要能被设置搜索命中（沙箱/API Key）');
    ok('⑤ 平台限制：platformLimits 随平台变化 / currentPlatform=process.platform / HTML 不写死 / 可被搜索');
  }

  // ---------- ⑥ 设置页接线：导航按钮 / 面板 / 单一真源渲染 / 搜索可过滤 ----------
  {
    // v0.13.2 U6：设置导航 11 组 → 6 组；能力与平台并入「外观与能力」组（data-sections 含 capability）。
    assert.ok(/<button class="cfg-nav-btn"[^>]*data-sections="appearance,capability"[^>]*>🎨 外观与能力<\/button>/.test(html),
      '设置左侧导航必须有「🎨 外观与能力」按钮（data-sections 含 capability）');
    assert.ok(/<section class="cfg-panel" data-panel="capability">/.test(html), '设置必须有 data-panel="capability" 面板');
    assert.ok(/id="capHeadRow"/.test(html) && /id="capBody"/.test(html) && /id="capLimits"/.test(html), '面板必须有矩阵表头/表体/限制行三个挂载点');
    // 单一真源：9 行数据不得硬编码在面板 HTML 里（否则模块与页面会各说各话）。
    // 注意只看 data-panel="capability" 面板切片——「联网搜索」等词在别处（应用模式按钮 title）有正常用法。
    const capPanelStart = html.indexOf('<section class="cfg-panel" data-panel="capability">');
    const capPanel = html.slice(capPanelStart, html.indexOf('</section>', capPanelStart));
    for (const r of C.CAPABILITY_ROWS) {
      assert.ok(!capPanel.includes(r.name), `能力行「${r.name}」不得写死在能力与平台面板里（必须来自 capability-matrix.js）`);
    }
    assert.ok(appSrc.includes("from './capability-matrix.js'"), 'app.js 必须 import 能力矩阵模块（单一真源）');
    assert.ok(/function renderCapabilityMatrix\(\)/.test(appSrc), 'app.js 必须有 renderCapabilityMatrix()');
    assert.ok(/renderCapabilityMatrix\(\);/.test(appSrc), 'init 必须调用 renderCapabilityMatrix()（页面打开即有表格）');
    // v0.13.2 U6：新增的四态验证矩阵行同样带 `cfg-searchable cap-row`，整文件 includes 会被它
    // 误满足（批104 ⑩ 因此逃逸）。这里切出 9 行可用性矩阵的渲染函数本体，单独钉住行类。
    const capRenderSrc = appSrc.slice(
      appSrc.indexOf('function renderCapabilityMatrix()'),
      appSrc.indexOf('function renderCapabilityVerification()'),
    );
    assert.ok(capRenderSrc.includes("tr.className = 'cfg-searchable cap-row';") && capRenderSrc.includes('rowSearchText(row)'),
      '矩阵行必须带 .cfg-searchable + data-kw（复用既有设置搜索过滤）');
    assert.ok(appSrc.includes('platformLimits(currentPlatform())') && appSrc.includes('platformLimitSearchText(currentPlatform())'),
      '平台限制行必须由 platformLimits(currentPlatform()) 渲染（不是写死文案）');
    ok('⑥ 设置页接线：导航/面板/表头表体/单一真源 import/行搜索 data-kw/平台限制渲染');
  }

  // ---------- ⑦ 空态轻量化：DOM 结构（一行标题 + 三张卡 + 一行小字 + 两个 chip） ----------
  {
    const esStart = html.indexOf('<div id="emptyState"');
    assert.ok(esStart > 0, '（前置）应有 #emptyState');
    // v0.13.0 U1-4：#chat 加了 role="log"/tabindex 等属性，锚点改为不带 '>' 的前缀。
    const esEnd = html.indexOf('<div id="chat"', esStart);
    assert.ok(esEnd > esStart, '（前置）应能定位 #chat（空态切片边界）');
    const es = html.slice(esStart, esEnd);
    assert.ok(/<h2>开始一轮对话<\/h2>/.test(es), '空态标题必须是「开始一轮对话」（不再放大标题）');
    assert.ok(!/data-step=/.test(es), '空态不得再有编号步骤列表（data-step）——§4.7 要求轻量化');
    assert.ok(!/empty-steps|empty-step/.test(es), '空态的 .empty-steps / .empty-step 结构必须删除');
    assert.equal((es.match(/class="es-chip"/g) || []).length, 2, '标题右侧必须恰好两个配置 chip（模型 / 工作空间）');
    assert.ok(/id="esModelChip"/.test(es), '必须有模型 chip（#esModelChip）');
    assert.ok(/id="esWsChip"/.test(es), '必须有工作空间 chip（#esWsChip）');
    const examples = [...es.matchAll(/class="es-ex"[^>]*data-example="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(examples.length, 3, '必须有三张可点击示例卡（办公/生活/编程）');
    assert.equal((es.match(/data-cat="/g) || []).length, 3, '三张示例卡必须带 data-cat（渲染时写入 办公/生活/编程）');
    assert.equal((es.match(/class="es-lead"/g) || []).length, 1, '空态只能有一行小字');
    assert.ok(/<p class="es-lead">Enter 发送 · 📎 附件 · ⌘K 命令<\/p>/.test(es), '小字必须是「Enter 发送 · 📎 附件 · ⌘K 命令」');
    ok('⑦ 空态 DOM：一行标题 / 无编号步骤 / 两个 chip / 三张示例卡 / 一行小字');
  }

  // ---------- ⑧ 空态行为：示例只填不发送、随机池不抖动、缺 Key 红色 chip ----------
  {
    const fillSrc = appSrc.slice(appSrc.indexOf('function fillExampleTask('), appSrc.indexOf('function exampleCategoryLabel('));
    assert.ok(fillSrc.length > 0, '（前置）应能切出 fillExampleTask');
    assert.ok(!/\bsend\s*\(/.test(fillSrc), '点击示例只能填入输入框，不得自动发送（避免误触发付费调用）');
    assert.ok(/let emptyExamplesDrawn = false;/.test(appSrc), 'emptyExamplesDrawn 一次性标记必须保留（输入/重绘不抖动随机池）');
    const rsSrc = appSrc.slice(appSrc.indexOf('function renderEmptyState('), appSrc.indexOf("$('#emptyState').addEventListener"));
    assert.ok(/pickExamples\(\{ count: 3 \}\)/.test(rsSrc), '示例必须仍由 viewmodel.pickExamples({count:3}) 抽取（v0.8.1 随机池）');
    assert.ok(/emptyExamplesDrawn = false;/.test(rsSrc), '离开空态必须重置随机池标记（下次新建对话重新抽）');
    assert.ok(/keyMissing \? '模型：未配置 Key' :/.test(rsSrc), '缺 Key 时模型 chip 必须显示「未配置 Key」（渲染分支，不是注释）');
    assert.ok(/es-chip-warn/.test(appSrc), '缺 Key 的 chip 必须走红色警示类 .es-chip-warn');
    assert.ok(/modelKeyReady === false\) openSettingsPanel\('models'\)/.test(appSrc), '缺 Key 时点 chip 必须打开设置 › 模型与端点');
    assert.ok(/emptyExamplesDrawn = true;/.test(rsSrc), '进入空态必须只抽一次（不抖动）');
    // CSS：轻量化后的类必须存在，旧的三步卡样式必须退场。
    assert.ok(/\.empty-examples\{display:grid/.test(html), '示例卡必须是三列网格（不再是胶囊按钮）');
    assert.ok(/\.es-chip\{/.test(html) && /\.es-chip\.es-chip-warn\{/.test(html), 'chip 与红色警示态必须有样式');
    assert.ok(!/\.empty-step\{/.test(html), '旧 .empty-step 样式必须删除（避免死样式）');
    ok('⑧ 空态行为：示例只填不发 / 随机池一次抽取不抖动 / 缺 Key 红色 chip 打开设置');
  }
  // ---------- ⑨ 搜索元数据：每行关键字都覆盖能力名 + 可用性，且与渲染共用同一函数 ----------
  {
    for (const r of C.CAPABILITY_ROWS) {
      const kw = C.rowSearchText(r);
      assert.ok(kw.includes(r.name), `${r.name} 的搜索关键字必须包含能力名`);
      assert.ok(kw.includes(r.cli ? 'CLI 可用' : 'CLI 不支持'), `${r.name} 的搜索关键字必须包含 CLI 可用性`);
      assert.ok(kw.includes(r.webui ? 'WebUI 可用' : 'WebUI 未接'), `${r.name} 的搜索关键字必须包含 WebUI 可用性`);
    }
    // 用户实际会搜的词必须命中（搜「asr」/「文件」/「CLI」都能找到对应行）。
    const find = (q) => C.CAPABILITY_ROWS.filter((r) => C.rowSearchText(r).toLowerCase().includes(q.toLowerCase()));
    assert.deepEqual(find('asr').map((r) => r.name), ['语音识别 ASR'], '搜 asr 必须命中语音识别这一行');
    assert.deepEqual(find('文件').map((r) => r.name), ['文件输入（Files）'], '搜「文件」必须命中文件输入这一行');
    assert.ok(find('CLI 可用').length === 8, '搜「CLI 可用」必须命中 8 个 CLI 可用行（可用性也是关键字）');
    ok('⑨ 搜索元数据：能力名/CLI/WebUI 可用性都进 data-kw（asr/文件/CLI 可命中）');
  }

  // ---------- ⑩ 平台限制的两条文案 + 渲染方式（一行 · 连接、可被设置搜索） ----------
  {
    const lines = C.platformLimits(C.currentPlatform());
    assert.equal(lines.length, 2, '平台限制必须恰好两条（沙箱 + 应用模式 Key）');
    assert.ok(lines[1].includes('DeepSeek 官方 API Key'), '第二条必须说明应用模式需 DeepSeek 官方 API Key');
    assert.ok(appSrc.includes("limits.join(' · ')"), '两条限制在前端必须连成一行（· 分隔），不是写死文案');
    assert.ok(/id="capLimits"[^>]*class="cfg-hint cfg-searchable"/.test(html), '平台限制行必须带 cfg-searchable（纳入设置搜索）');
    assert.ok(/data-kw="平台 限制 沙箱 Linux 应用模式 API Key"/.test(html), '平台限制行必须有静态 data-kw 兜底（JS 渲染前也能被搜索）');
    ok('⑩ 平台限制渲染：两条文案 / · 连成一行 / cfg-searchable + 静态 data-kw 兜底');
  }
} finally {
  // 本套件只读文件，无临时目录需要清理。
}

console.log(`\n✅ test/capability-matrix.js：${passed} 项通过`);
