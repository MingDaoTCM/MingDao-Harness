// v0.12.6（MDH-L-006）应用模式激活态 CSS / 可访问性源码断言套件。
//
// 背景：`src/web/index.html` 的 `#appSearchBtn.on` 引用 `var(--tint-brand)`，但深浅主题令牌块
// 都没有定义它——浏览器整条 background 声明作废，激活态只剩基础底色（审计：激活态不够明显）。
// 另在 `util.js` 发现另一处未定义令牌 `var(--faint)`（长文本预览提示）。Node 没有 CSS 引擎，本套件
// 直接对源码断言：两套主题都定义 `--tint-brand`；全站 `var(--x)`（无 fallback）都有定义；
// 激活态 = 颜色 + 文字/图标 + aria-pressed（不只依赖背景色）；并钉住 UI 披露的四项信息。
//
// 运行：node test/app-ui-tokens.js（纯源码断言，零网络）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const webDir = path.join(root, 'src', 'web');
const html = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
const appSrc = fs.readFileSync(path.join(webDir, 'app.js'), 'utf8');
const utilSrc = fs.readFileSync(path.join(webDir, 'util.js'), 'utf8');
// 去掉 CSS 注释再解析令牌/块：注释里也出现过 `:root[data-theme="light"]` 字样（说明文字），
// 不剥掉会让 cssBlock() 把深色块误当浅色块（M-006 变异验证抓到的假绿）。
const style = html.slice(html.indexOf('<style>'), html.indexOf('</style>')).replace(/\/\*[\s\S]*?\*\//g, '');

let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ 应用模式 UI 令牌[${name}]`);
};

/** 取以 `head` 开头的 CSS 块（花括号配平），返回块内文本。 */
function cssBlock(head) {
  const i = style.indexOf(head);
  assert.ok(i >= 0, `（前置）index.html 必须存在 ${head} 块`);
  const open = style.indexOf('{', i);
  let depth = 0;
  for (let j = open; j < style.length; j += 1) {
    if (style[j] === '{') depth += 1;
    else if (style[j] === '}') {
      depth -= 1;
      if (depth === 0) return style.slice(open + 1, j);
    }
  }
  throw new Error(`${head} 花括号未配平`);
}

const darkBlock = cssBlock(':root');
const lightBlock = cssBlock(':root[data-theme="light"]');

// ===========================================================================
// ① 深浅主题都有 --tint-brand（不再是未定义令牌）
// ===========================================================================
{
  assert.match(darkBlock, /--tint-brand\s*:\s*[^;]+;/, '深色 :root 必须定义 --tint-brand');
  assert.match(lightBlock, /--tint-brand\s*:\s*[^;]+;/, '浅色 :root[data-theme="light"] 必须定义 --tint-brand');
  ok('① --tint-brand 在深色 :root 与浅色 [data-theme="light"] 各定义一次');

  const darkVal = (darkBlock.match(/--tint-brand\s*:\s*([^;]+);/) || [])[1] || '';
  const lightVal = (lightBlock.match(/--tint-brand\s*:\s*([^;]+);/) || [])[1] || '';
  assert.match(darkVal, /var\(--brand\)/, '深色 --tint-brand 必须由 --brand 派生（主题自适应）');
  assert.match(lightVal, /var\(--brand\)/, '浅色 --tint-brand 必须由 --brand 派生（主题自适应）');
  assert.match(darkVal, /color-mix\(/, '深色 --tint-brand 用 color-mix 透明底（与既有 tint-* 令牌同款）');
  ok('② --tint-brand 由主题 --brand 派生（color-mix），深浅自动换色');
}

// ===========================================================================
// ② 激活态：颜色 + 文字/图标 + aria-pressed（不只依赖背景色）
// ===========================================================================
{
  const rule = (style.match(/#appSearchBtn\.on\{[^}]*\}/) || [''])[0];
  assert.ok(rule, '必须存在 #appSearchBtn.on 激活态规则');
  assert.match(rule, /background:var\(--tint-brand\)/, '激活态背景引用已定义的 --tint-brand（声明不会被丢弃）');
  assert.match(rule, /border-color:var\(--line-brand\)/, '激活态边框用已定义 --line-brand（颜色之外还有边界变化）');
  assert.match(rule, /color:var\(--fg-1\)/, '激活态前景色提升到 --fg-1（对比度变化，不只靠背景色）');
  assert.match(rule, /font-weight:600/, '激活态字重加粗（非颜色线索）');
  ok('③ #appSearchBtn.on：background/border/color/font-weight 全部用已定义令牌（不靠背景色单打）');

  // v0.14.0（M-11）：aria-label 扩写为披露图片经 Files API 上传的生命周期（1 小时过期/对话结束自动删除）；
  // 仍以「应用模式」开头并保留 aria-pressed="false"（新契约，勿回退成只写「应用模式」）。
  assert.match(html, /<button id="appSearchBtn"[^>]*aria-pressed="false"[^>]*aria-label="应用模式：联网搜索 \/ 深度思考 \/ 阅读链接（服务端执行）；图片经 Files API 上传，默认 1 小时过期，对话结束后自动删除"[^>]*>/, '按钮初始必须有 aria-pressed="false" 与含 Files 生命周期的 aria-label');
  assert.match(html, /id="appSearchBtn"[^>]*type="button"/, '按钮必须是 type="button"（不触发表单提交）');
  ok('④ HTML：按钮初始 aria-pressed="false" + type="button" + aria-label（应用模式 + Files 生命周期）');

  assert.match(appSrc, /b\.setAttribute\('aria-pressed',on\?'true':'false'\)/, '点击必须同步 aria-pressed（true/false 双态）');
  assert.match(appSrc, /b\.textContent=on\?'🔍 应用模式':'🔍'/, '激活态必须改文字/图标（🔍 应用模式），不只换背景色');
  assert.match(appSrc, /b\.classList\.toggle\('on',on\)/, '激活态必须切换 .on 类');
  ok('⑤ 点击接线：.on 类 + aria-pressed 双态 + 文字/图标（🔍 应用模式 ↔ 🔍）');

  assert.match(style, /#appSearchBtn:disabled\{[^}]*opacity:[^}]*cursor:not-allowed/, '配置关的禁用态必须有可见样式（opacity + not-allowed）');
  assert.match(appSrc, /b\.disabled=!cfgOn/, '配置关时按钮必须 disabled（不是点了没反应）');
  assert.match(appSrc, /b\.setAttribute\('aria-disabled',cfgOn\?'false':'true'\)/, '禁用态必须同步 aria-disabled');
  ok('⑥ 配置关 → 按钮可见但 disabled（opacity/not-allowed + aria-disabled），不是静默隐藏');

  // UI 披露四项：全局配置 / 本轮开关 / 实际模型 / 数据接收方（title 由 applyAppModeUI 组装）
  assert.match(appSrc, /全局配置：/, 'UI 必须显示全局配置（开/关）');
  assert.match(appSrc, /本轮：'\+\(onNow\?'开':'关'\)/, 'UI 必须显示本轮开关的当前状态');
  assert.match(appSrc, /实际模型：/, 'UI 必须显示实际模型（resolveAppModel 的结果）');
  assert.match(appSrc, /数据接收方：/, 'UI 必须显示数据接收方');
  assert.match(appSrc, /applyAppModeUI\(j\.appMode, j\.appModeGate\)/, '状态加载必须把 appModeGate 传给 UI（实际模型/接收方来自服务端）');
  ok('⑦ UI 披露四项：全局配置 / 本轮开关 / 实际模型 / 数据接收方（来自 /api/state.appModeGate）');
}

// ===========================================================================
// ③ 全站 var(--x) 引用都必须有定义（无 fallback 的才算硬引用）
// ===========================================================================
{
  /** @type {Set<string>} */
  const defs = new Set();
  for (const m of style.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)) defs.add(m[1]);
  const files = fs.readdirSync(webDir).filter((f) => /\.(js|html|css)$/.test(f));
  /** @type {Array<{file: string, name: string}>} */
  const undef = [];
  /** @type {Array<{file: string, name: string}>} */
  const withFallback = [];
  for (const file of files) {
    const src = fs.readFileSync(path.join(webDir, file), 'utf8');
    for (const m of src.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)\s*(,)?/g)) {
      if (defs.has(m[1])) continue;
      if (m[2]) {
        withFallback.push({ file, name: m[1] });
        continue;
      }
      undef.push({ file, name: m[1] });
    }
  }
  assert.deepEqual(undef, [], `src/web 不得引用未定义且无 fallback 的 CSS 令牌：${JSON.stringify(undef)}`);
  ok(`⑧ 全站未定义 var(--x) 扫描：${files.length} 个 web 文件 0 处无 fallback 的未定义引用（含 JS 内联 style）`);

  // 已知带 fallback 的引用是设计如此（--hdr-h 由 JS 写；--ease-standard 带兜底），不要求定义。
  assert.ok(withFallback.length >= 1, '（前置）应存在带 fallback 的 var() 引用（如 var(--hdr-h,56px)）');
  assert.ok(!undef.some((x) => x.name === '--tint-brand'), '--tint-brand 不得再出现在未定义清单');
  assert.ok(!undef.some((x) => x.name === '--faint'), '--faint 不得再出现在未定义清单');
  ok('⑨ 回归：--tint-brand 与 util.js 的 --faint 均已修复（不再被扫描命中）');

  assert.ok(!/var\(--faint\)/.test(utilSrc), 'util.js 不得再引用未定义的 --faint（改用已定义 --fg-2）');
  assert.match(utilSrc, /style="color:var\(--fg-2\)"/, '长文本预览提示改用已定义令牌 --fg-2');
  ok('⑩ util.js 长文本预览提示：var(--faint) → var(--fg-2)（已定义）');

  // 幂等/防误报：定义本身也必须在 :root 或 light 块中（不能只是在组件里自造同名变量）。
  assert.ok(defs.has('--tint-brand'), '--tint-brand 必须属于令牌层定义集合');
  const brandDefCount = (style.match(/--tint-brand\s*:/g) || []).length;
  assert.equal(brandDefCount, 2, '令牌层应恰有 2 处 --tint-brand 定义（深/浅各一）');
  ok('⑪ 令牌层单一来源：--tint-brand 恰在深/浅主题块各定义一次（组件不自造）');
}

console.log(`✅ test/app-ui-tokens.js：${passed} 项通过（--tint-brand 双主题 + aria-pressed/文字图标 + 全站未定义令牌扫描）`);
process.exit(0);
