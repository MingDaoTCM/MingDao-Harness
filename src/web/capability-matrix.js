// 能力与平台矩阵的**单一真源**（UI v2 §4.8 / M3「设置 › 能力与平台」页）。
//
// 为什么单独成模块：这张 9 行表格是产品对用户的能力承诺，必须能被测试逐条复核，
// 而不是散落在 HTML 文案里（散落 = 没人能证明 CLI 列的 ✓ 是真的）。
//   · `CAPABILITY_ROWS` 同时驱动设置页渲染、搜索关键字与 `test/capability-matrix.js`；
//   · CLI 列每个 ✓ 都带 `evidence`（源码文件 + 必须在文件里出现的 token），测试用
//     `fs.readFileSync` 断言它们**确实存在**——证据对不上就是矩阵在宣传；
//   · WebUI 列的 — 带 `webuiGap`（弱断言：前端不引用该能力的参数/端点。前端没有编译期
//     类型系统，无法证明"未接线"的否定命题，只能钉住"没有入口文案/请求"这条弱条件）；
//   · 平台限制由 `platformLimits(platform)` 生成，模块本身不写死任何平台名。
//
// 本模块零 DOM、零全局依赖（不 import util.js），所以既能被浏览器 import，也能被 node 直测。

/**
 * CLI 证据：`file` 必须在仓库里存在，`tokens` 必须逐字出现在该文件里。
 * 这是矩阵「诚实性」的机器可复核部分——改文案不改代码，测试就红。
 * @typedef {{ file: string, tokens: string[], label: string }} CapabilityEvidence
 */

/**
 * WebUI 缺口（弱断言）：`absent` 里的 token 不得出现在 `file` 中。
 * 注意这是**弱断言**——它只能证明前端没有该能力的入口/请求字面量，不能证明运行时
 * 一定没有别的路径（前端没有静态类型；动态拼 URL 理论上可绕过）。写在这里是为了让
 * 「WebUI 未接」这句话至少有一个可回归的锚点，而不是纯文案。
 * @typedef {{ file: string, absent: string[], label: string, weak: true }} WebuiGap
 */

/**
 * @typedef {{
 *   name: string,
 *   cli: boolean,
 *   webui: boolean,
 *   note: string,
 *   evidence?: CapabilityEvidence,
 *   webuiEvidence?: CapabilityEvidence,
 *   webuiGap?: WebuiGap,
 * }} CapabilityRow
 */

/** @type {ReadonlyArray<Readonly<CapabilityRow>>} */
export const CAPABILITY_ROWS = Object.freeze([
  {
    name: '联网搜索',
    cli: true,
    webui: true,
    note: '需密钥（应用模式）',
    evidence: { file: 'src/commands/app.js', tokens: ['--search'], label: 'src/commands/app.js 的 --search 参数' },
    webuiEvidence: { file: 'src/web/app-mode-run.js', tokens: ['search: body.search'], label: 'src/web/app-mode-run.js 把 search 透传给应用接口' },
  },
  {
    name: '深度思考搜索',
    cli: true,
    webui: true,
    note: '应用模式已接入',
    evidence: { file: 'src/commands/app.js', tokens: ['--think'], label: 'src/commands/app.js 的 --think 参数' },
    webuiEvidence: { file: 'src/web/app-mode-run.js', tokens: ['thinking: body.think'], label: 'src/web/app-mode-run.js 把 thinking 透传给应用接口' },
  },
  {
    name: '阅读链接',
    cli: true,
    webui: true,
    note: '应用模式已接入',
    evidence: { file: 'src/commands/app.js', tokens: ['--no-url', 'readUrl'], label: 'src/commands/app.js 的 --no-url / readUrl（默认开）' },
    webuiEvidence: { file: 'src/web/app-mode-run.js', tokens: ['readUrl: appCfg.readUrl'], label: 'src/web/app-mode-run.js 的 readUrl 默认开' },
  },
  {
    name: '文件输入（Files）',
    cli: true,
    webui: true,
    note: 'CLI --file（富解析单文件 ≤100 MiB）；Web 应用模式：图片 + PDF/Word/PPT 经 Files API 上传（自动清理；Web 输入单文档 ≤20MB、总 base64 ≤36MB）',
    evidence: { file: 'src/commands/app.js', tokens: ['--file'], label: 'src/commands/app.js 的 --file 参数' },
    webuiEvidence: {
      file: 'src/web/app-mode-run.js',
      tokens: ['hasFiles: uploadedFileIds.length > 0 || documentBlocks.length > 0', 'appModeDocumentPlan', 'appDocumentBlock'],
      label: 'src/web/app-mode-run.js 上传图片/文档到 Files API 并以 document 块引用（带 files beta 头）',
    },
  },
  {
    name: '安全校验',
    cli: true,
    webui: true,
    note: '默认开启',
    evidence: { file: 'src/commands/app.js', tokens: ['safetyLevel: appCfg.safetyLevel'], label: 'src/commands/app.js 透传 safetyLevel（默认 high）' },
    webuiEvidence: { file: 'src/web/app-mode-run.js', tokens: ['safetyLevel: appCfg.safetyLevel'], label: 'src/web/app-mode-run.js 透传 safetyLevel（默认 high）' },
  },
  {
    name: '会话标题',
    cli: false,
    webui: true,
    note: 'WebUI 自动生成',
    // 口径：本矩阵的「会话标题」指 WebUI 会话列表里那条自动标题（server.js autoTitle）。
    // CLI 的自动标题属于 CLI 会话落盘口径（cli.js），不在这张表的定义范围内，故记 —。
    webuiEvidence: { file: 'src/web/server.js', tokens: ['autoTitle', 'generateTitle'], label: 'src/web/server.js 的 autoTitle / generateTitle' },
  },
  {
    name: 'latest_reminder',
    cli: true,
    webui: true,
    note: 'v0.11.1 已接线',
    evidence: { file: 'src/commands/app.js', tokens: ['withLatestReminder', 'appLatestReminder'], label: 'src/commands/app.js 注入 latest_reminder' },
    webuiEvidence: { file: 'src/web/app-mode-run.js', tokens: ['withLatestReminder', 'appLatestReminder'], label: 'src/web/app-mode-run.js 注入 latest_reminder' },
  },
  {
    name: '语音识别 ASR',
    cli: true,
    webui: false,
    note: 'CLI-only（WebUI 未接，v0.16.0 如实保留）',
    evidence: { file: 'src/commands/app.js', tokens: ['--asr'], label: 'src/commands/app.js 的 --asr 参数' },
    webuiGap: { file: 'src/web/app.js', absent: ['--asr', '/v1/tools/asr'], label: 'WebUI 前端没有 ASR 入口/请求（弱断言）', weak: true },
  },
  {
    name: '语音合成 TTS',
    cli: true,
    webui: false,
    note: 'CLI-only（WebUI 未接，v0.16.0 如实保留）',
    evidence: { file: 'src/commands/app.js', tokens: ['--tts'], label: 'src/commands/app.js 的 --tts 参数' },
    webuiGap: { file: 'src/web/app.js', absent: ['--tts', '/v1/tools/tts'], label: 'WebUI 前端没有 TTS 入口/请求（弱断言）', weak: true },
  },
]);

/** 表格列头（渲染与测试共用，防止列数/顺序两处漂移）。 */
export const CAPABILITY_COLUMNS = Object.freeze(['能力', 'CLI', 'WebUI', '说明']);

/** ✓ / — 单元格显示（不写死符号，渲染与测试共用）。 */
export function cellMark(/** @type {boolean} */ available) {
  return available ? '✓' : '—';
}

/**
 * 行搜索关键字：设置搜索框按它过滤（`data-kw`）。
 * 同时覆盖中文能力名、英文/参数名与可用性，用户搜「asr」「文件」「CLI」都能命中。
 * @param {CapabilityRow} row
 */
export function rowSearchText(row) {
  const r = /** @type {CapabilityRow} */ (row || {});
  const parts = [r.name || '', r.note || '', 'CLI', 'WebUI'];
  parts.push(r.cli ? 'CLI 可用' : 'CLI 不支持');
  parts.push(r.webui ? 'WebUI 可用' : 'WebUI 未接');
  return parts.join(' ');
}

/**
 * 平台名归一化：只接受 `process.platform` 的同名集合（darwin/linux/win32/...）；
 * 无法识别时原样返回小写字符串，绝不编造一个平台名。
 * @param {unknown} raw
 */
export function normalizePlatform(raw) {
  const s = String(raw == null ? '' : raw).trim();
  return s ? s.toLowerCase() : 'unknown';
}

/**
 * 当前平台。
 *
 * 优先 `process.platform`（node / 任何提供 process 的运行时；单元测试也走这条路）。
 * 浏览器（含 Electron 渲染进程）没有 `process`，而把服务端 platform 注入 `/api/state`
 * 属于后端改动（本次任务约束禁止），所以浏览器侧按 UA **归一化到 process.platform 的
 * 同名集合**（macOS→darwin / Windows→win32 / Linux→linux），保证同一台机器两种路径
 * 得到同一个平台名。
 * @param {{ userAgent?: string, platform?: string } | null} [nav] 测试可注入；浏览器默认取 navigator
 * @returns {string}
 */
export function currentPlatform(nav) {
  const proc = /** @type {{ platform?: unknown } | undefined} */ (typeof globalThis === 'object' ? /** @type {any} */ (globalThis).process : undefined);
  if (proc && typeof proc.platform === 'string' && proc.platform) return normalizePlatform(proc.platform);
  const g = /** @type {any} */ (typeof globalThis === 'object' ? globalThis : {});
  const n = nav || g.navigator || null;
  const src = n ? String(n.userAgent || '') + ' ' + String(n.platform || '') : '';
  if (/windows|win32|win64/i.test(src)) return 'win32';
  if (/android/i.test(src)) return 'linux';
  if (/macintosh|mac os|macintel|iphone|ipad/i.test(src)) return 'darwin';
  if (/linux/i.test(src)) return 'linux';
  return 'unknown';
}

/**
 * 平台限制文案（表格下方那一行）。平台名由入参决定，**模块内不写死任何平台**。
 *
 * 非 Linux：沙箱（bubblewrap）只能在 Linux 上工作，直接说清楚"当前 <平台> 无沙箱"。
 * Linux：bubblewrap 是否装好由「权限与沙箱」页的检测结果负责，这里不替它下结论，
 *        所以不给"无沙箱"这种可能失实的话。
 * @param {unknown} platform
 * @returns {string[]} 两条限制（渲染时用 ' · ' 连成一行）
 */
export function platformLimits(platform) {
  const p = normalizePlatform(platform);
  const sandbox = p === 'linux'
    ? '沙箱隔离可用（Linux / bubblewrap；实际能力以「权限与沙箱」页的检测结果为准）'
    : '沙箱隔离仅 Linux 可用（当前 ' + p + ' 无沙箱）';
  return [sandbox, '应用模式需 DeepSeek 官方 API Key'];
}

/**
 * 平台限制的**搜索关键字**（限制那一行也要能被设置搜索命中）。
 * @param {unknown} platform
 */
export function platformLimitSearchText(platform) {
  return platformLimits(platform).join(' ') + ' 平台 限制 沙箱 Linux bubblewrap 应用模式 API Key';
}

// ===========================================================================
// v0.13.2 U6：能力「四态」验证矩阵（报告1 §8.3：沿用现有 9 项能力矩阵，增加
// 「代码支持／本地测试／线上已验证／真机已验证」四态，避免一个"支持"涵盖所有含义）。
//
// 诚实性口径（必须与 docs/MANUAL-ACCEPTANCE.md 一致——未验证就写未验证）：
//   · 代码支持：由能力行的 cli||webui 派生（源码证据见 CAPABILITY_ROWS 的 evidence）；
//   · 本地测试：有自动化断言（localTests 列出可复查的测试文件）；
//   · 线上已验证：只有 docs/LIVE-ACCEPTANCE-0.13.2.md 里**真实跑过 PASS** 的 4 项打 ✓
//     （联网搜索 / 文件输入 Files / ASR / TTS）；其它一律「未验证」，不拿 mock 冒充；
//   · 真机已验证：docs/MANUAL-ACCEPTANCE.md 记录真机/读屏验收**未完成** → 9 行全部「未验证」。
// 任何单测通过都不升级这两列；台账有真机结论后才改这里。
// ===========================================================================

export const CAPABILITY_VERIFY_COLUMNS = Object.freeze(['能力', '代码支持', '本地测试', '线上已验证', '真机已验证']);

/** 四态图例（渲染在表格上方 / 搜索关键字也带上）。 */
export const VERIFY_LEGEND =
  '四态：代码支持（源码证据）/ 本地测试（自动化断言）/ 线上已验证（真实账号实跑 PASS）/ 真机已验证（真机人工验收）。' +
  '「未验证」不等于不支持，也不等于已失败——只是本轮没有证据。';

/**
 * 每行的验证状态（单一真源；不写进 HTML）。live 只列 2026-12-27 实跑的 4 项：
 * 见 docs/LIVE-ACCEPTANCE-0.13.2.md 的第 2/3/4/5 项（search / files / tts / asr）。
 * @type {Record<string, {localTests: string[], live: boolean}>}
 */
const VERIFY_META = {
  联网搜索: { localTests: ['test/app-mode.js', 'test/deepseek-app-contract.js'], live: true },
  深度思考搜索: { localTests: ['test/app-mode.js', 'test/deepseek-app-contract.js'], live: false },
  阅读链接: { localTests: ['test/app-mode-roundtrip.js', 'test/deepseek-app-contract.js'], live: false },
  '文件输入（Files）': { localTests: ['test/app-command.js', 'test/deepseek-app-contract.js'], live: true },
  安全校验: { localTests: ['test/app-mode.js', 'test/deepseek-app-contract.js'], live: false },
  会话标题: { localTests: ['test/app-mode-roundtrip.js', 'test/smoke.js'], live: false },
  latest_reminder: { localTests: ['test/app-mode-roundtrip.js', 'test/deepseek-app-contract.js'], live: false },
  语音识别ASR: { localTests: ['test/app-command.js', 'test/deepseek-app-contract.js'], live: true },
  语音合成TTS: { localTests: ['test/app-command.js', 'test/deepseek-app-contract.js'], live: true },
};

/**
 * 四态验证行（与 CAPABILITY_ROWS 一一对应、同序）。
 * @type {ReadonlyArray<Readonly<{name: string, code: boolean, local: boolean, live: 'verified'|'unverified', device: 'verified'|'unverified', localTests: readonly string[], liveEvidence: string}>>}
 */
export const CAPABILITY_VERIFY_ROWS = Object.freeze(
  CAPABILITY_ROWS.map((r) => {
    // 「语音识别 ASR」在数据里的 name 带空格；VERIFY_META 用无空格键更稳，这里两种都认。
    const m = VERIFY_META[r.name] || VERIFY_META[String(r.name).replace(/\s+/g, '')] || { localTests: [], live: false };
    return Object.freeze({
      name: r.name,
      // 代码支持：CLI 或 WebUI 至少一侧有源码证据（两侧都没有才 false）。
      code: r.cli === true || r.webui === true,
      local: m.localTests.length > 0,
      live: m.live ? 'verified' : 'unverified',
      // 真机：MANUAL-ACCEPTANCE.md（2026-12-27）无真机/读屏验收记录 → 全部未验证。
      device: 'unverified',
      localTests: Object.freeze([...m.localTests]),
      liveEvidence: m.live ? 'docs/LIVE-ACCEPTANCE-0.13.2.md' : '',
    });
  })
);

/**
 * 四态单元格显示：
 *   true / 'verified' → ✓；false / 'unsupported' → —；'unverified'（或缺省）→ 未验证。
 * @param {unknown} state
 * @returns {string}
 */
export function verifyCell(state) {
  if (state === true || state === 'verified') return '✓';
  if (state === false || state === 'unsupported') return '—';
  return '未验证';
}

/**
 * 四态行的搜索关键字（设置搜索按它过滤；用户搜「已验证 / 未验证 / 真机 / 本地测试」都能命中）。
 * @param {any} row
 * @returns {string}
 */
export function verifyRowSearchText(row) {
  const r = row || {};
  const parts = [
    r.name || '',
    '代码支持', r.code === true ? '代码支持 支持' : '代码支持 不支持',
    '本地测试', r.local === true ? '本地测试 已测' : '本地测试 未测',
    '线上已验证', r.live === 'verified' ? '线上已验证 已验证' : '线上已验证 未验证',
    '真机已验证', r.device === 'verified' ? '真机已验证 已验证' : '真机已验证 未验证',
    ...(Array.isArray(r.localTests) ? r.localTests : []),
    r.liveEvidence || '',
  ];
  return parts.join(' ');
}
