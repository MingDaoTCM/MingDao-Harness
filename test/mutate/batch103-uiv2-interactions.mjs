// 批一百零三（v0.11.2，UI v2 §13：交付物预览 / 编辑重发 / 右键菜单的**纯计算层与服务端端点**）：
// 把本批新增的每一处防护逐个改回缺陷，`test/preview.js` 或 `test/artifact-api.js` 必须当场红，
// 且失败输出里出现该条 `expect` 关键词（关键词对不上算逃逸——很可能失败的断言不是你改坏的那条）。
//
// 覆盖（16 条）：
//   preview.js（8 条，行为测试 = test/preview.js）：
//     ① `.svg` 从文本表移除（按「其它类型」处理，丢失按文本预览的语义）；
//     ② 所有图片扩展名判定失效（图片被当文本读）；
//     ③ HTML 转义不再转义 `<`（Markdown 预览里的原始标签直接进 DOM = XSS）；
//     ④ 代码块内容不经转义直插（XSS 的第二条路径）；
//     ⑤ CSV 不识别双引号（含逗号/换行的字段被切碎）；
//     ⑥ CSV 预览不截 200 行（大 CSV 一次性渲染进 DOM）；
//     ⑦ 其它文本预览不截 200 行；
//     ⑧ `truncateKeepFor` 把每条消息都当用户消息（keep 算错 → 截断点偏移，可能删掉不该删的对话）；
//     ⑨ `.svg` 的 MIME 变成 image/svg+xml（当图片渲染 = 在本源执行交付物脚本）；
//     ⑩ 相对交付物路径不补工作空间根（/api/artifact 只收绝对路径 → 列表预览全 400）；
//   workspace.js（4 条，行为测试 = test/artifact-api.js）：
//     ⑪ 去掉 realpath 围栏（工作空间之外的文件可预览）；
//     ⑫ 错误文案回显服务器路径（路径本身是本机信息，属于泄漏面）；
//     ⑬ 去掉 8MB 上限（大文件整份读进内存）；
//     ⑭ 512KB 文本截断失效（600KB 文件也整份返回，truncated 永远 false）；
//     ⑮ `.svg` 的 raw 响应改回 image/svg+xml（脚本可在本源执行）；
//     ⑯ `kind:'other'` 也返回正文（不支持的二进制被当 UTF-8 读出乱码并塞进预览）。
//
// 用法：node test/mutate/batch103-uiv2-interactions.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const PREVIEW_TEST = () => M.suite('test/preview.js');
const ARTIFACT_TEST = () => M.suite('test/artifact-api.js');

// ① `.svg` 从文本表移除（按「其它」处理）
M.mutate({
  name: '① `.svg` 从文本扩展名表移除（丢失按文本预览的语义）',
  file: 'src/web/preview.js',
  from: "  'css', 'py', 'sh', 'bash', 'yml', 'yaml', 'toml', 'ini', 'svg', 'xml', 'sql', 'rs', 'go', 'java', 'c', 'h',",
  to: "  'css', 'py', 'sh', 'bash', 'yml', 'yaml', 'toml', 'ini', 'xml', 'sql', 'rs', 'go', 'java', 'c', 'h',",
  expect: ['.svg 必须归文本'],
  run: PREVIEW_TEST,
});

// ② 图片判定失效（先判文本/其它，图片永远到不了 image 分支）
M.mutate({
  name: '② 图片扩展名判定失效（png/jpg 被当「其它」）',
  file: 'src/web/preview.js',
  from: "  if (ARTIFACT_IMAGE_EXTS.has(ext)) return 'image';\n  return 'other';",
  to: "  return 'other';",
  expect: ['pic.png 必须是 image'],
  run: PREVIEW_TEST,
});

// ③ HTML 转义不再转义 `<`（XSS）
// v0.13.2 U6：`escHtml` 的实现搬进 `markdown-core.js#escapeHtml`（preview.js 仍导出同名函数，
// 但只是转调）；锚点随实现迁移到共享模块。
M.mutate({
  name: '③ escHtml 不再转义 `<`（Markdown 预览里的原始标签直接进 DOM）',
  file: 'src/web/markdown-core.js',
  from: "    .replace(/</g, '&lt;')\n    .replace(/>/g, '&gt;')",
  to: "    .replace(/>/g, '&gt;')",
  expect: ['正文里的 <img> 必须被转义', '代码块内容必须转义'],
  run: PREVIEW_TEST,
});

// ④ 代码块内容不经转义直插（XSS 第二条路径）
M.mutate({
  name: '④ 代码块内容不经转义直插（``` 里的 <script> 变成可执行节点）',
  file: 'src/web/preview.js',
  from: "    const body = code.map((l) => '<span class=\"md-line\">' + (escHtml(l) || '&nbsp;') + '</span>').join('');",
  to: "    const body = code.map((l) => '<span class=\"md-line\">' + (l || '&nbsp;') + '</span>').join('');",
  expect: ['代码块内容必须转义', '代码块里绝不允许出现可执行 <script>'],
  run: PREVIEW_TEST,
});

// ⑤ CSV 不识别双引号（引号内的逗号/换行被切碎）
M.mutate({
  name: '⑤ CSV 不识别双引号（含逗号/换行的字段被切碎）',
  file: 'src/web/preview.js',
  from: "    if (ch === '\"') {\n      quoted = true;\n    } else if (ch === ',') {",
  to: '    if (ch === \',\') {',
  expect: ['CSV 引号内的逗号/转义引号/换行必须解析正确'],
  run: PREVIEW_TEST,
});

// ⑥ CSV 预览不截 200 行
M.mutate({
  name: '⑥ CSV 预览不截 200 行（大 CSV 整份渲染进 DOM）',
  file: 'src/web/preview.js',
  from: '    rows: data.slice(0, lim),',
  to: '    rows: data.slice(0),',
  expect: ['预览行数必须截到 200'],
  run: PREVIEW_TEST,
});

// ⑦ 其它文本预览不截 200 行
M.mutate({
  name: '⑦ 其它文本预览不截 200 行（长日志整份进 DOM）',
  file: 'src/web/preview.js',
  from: '  const shown = all.slice(0, lim);',
  to: '  const shown = all.slice(0);',
  expect: ['lines 必须是 200（预览行数上限）'],
  run: PREVIEW_TEST,
});

// ⑧ keep 计算把每条消息都当用户消息
M.mutate({
  name: '⑧ truncateKeepFor 把每条消息都当用户消息（keep 算错，截断点偏移）',
  file: 'src/web/preview.js',
  from: "    if (m && typeof m === 'object' && /** @type {any} */ (m).role === 'user') {",
  to: "    if (m && typeof m === 'object') {",
  expect: ['第 1 条用户消息的下标是 1'],
  run: PREVIEW_TEST,
});

// ⑨ `.svg` 的 MIME 变成 image/svg+xml
M.mutate({
  name: '⑨ `.svg` 的 MIME 变成 image/svg+xml（当图片渲染 = 在本源执行交付物脚本）',
  file: 'src/web/preview.js',
  from: "  if (ARTIFACT_TEXT_EXTS.has(ext)) return 'text/plain; charset=utf-8';",
  to: "  if (ext === 'svg') return 'image/svg+xml';\n  if (ARTIFACT_TEXT_EXTS.has(ext)) return 'text/plain; charset=utf-8';",
  expect: ['.svg 只能按 text/plain'],
  run: PREVIEW_TEST,
});

// ⑩ 相对交付物路径不补工作空间根
M.mutate({
  name: '⑩ absoluteArtifactPath 不补工作空间根（预览全 400）',
  file: 'src/web/preview.js',
  from: "  const joined = rawAbs ? raw : base.replace(/[\\\\/]+$/, '') + '/' + raw;",
  to: '  const joined = raw;',
  expect: ['相对路径必须补工作空间根'],
  run: PREVIEW_TEST,
});

// ⑪ 去掉 realpath 围栏（工作空间之外可预览）
M.mutate({
  name: '⑪ /api/artifact 去掉 realpath 围栏（工作空间之外的文件可预览）',
  file: 'src/web/routes/domains/workspace.js',
  from: [
    '    const nr = normPath(real);',
    '    const nroot = normPath(rootReal);',
    '    if (nr !== nroot && !nr.startsWith(nroot + path.sep)) {',
    "      return json(res, 400, { ok: false, error: '路径不在工作空间内（不支持预览工作空间之外的文件）' });",
    '    }',
  ].join('\n'),
  to: '    // 变异：围栏判定整段删除（越界路径直接放行）',
  expect: ['工作空间外的绝对路径必须 400'],
  run: ARTIFACT_TEST,
});

// ⑫ 错误文案回显服务器路径
M.mutate({
  name: '⑫ /api/artifact 错误文案回显请求路径（路径属于本机信息，是泄漏面）',
  file: 'src/web/routes/domains/workspace.js',
  from: "    } catch {\n      return json(res, 404, { ok: false, error: '文件不存在' });\n    }\n    const rootReal = (() => {",
  to: "    } catch {\n      return json(res, 404, { ok: false, error: '文件不存在：' + requested });\n    }\n    const rootReal = (() => {",
  // 断言文案在 v0.12.0 windows 腿修复后从「错误响应不得回显 cwd」改为
  // 「错误响应不得回显服务器路径」（同时查 JSON 原文与还原反斜杠后的文本，见 test/artifact-api.js）；
  // 两条都列，文案再调整时也不至于把"抓到"误判成"逃逸"。
  expect: ['错误响应不得回显 cwd', '错误响应不得回显服务器路径'],
  run: ARTIFACT_TEST,
});

// ⑬ 去掉 8MB 上限
M.mutate({
  name: '⑬ /api/artifact 去掉 8MB 上限（大文件整份读进内存）',
  file: 'src/web/routes/domains/workspace.js',
  from: "    if (st.size > ARTIFACT_MAX_BYTES) return json(res, 400, { ok: false, error: '文件过大（上限 8MB）' });",
  to: '    // 变异：不校验体积上限',
  expect: ['超过 8MB 必须 400'],
  run: ARTIFACT_TEST,
});

// ⑭ 512KB 文本截断失效
M.mutate({
  name: '⑭ /api/artifact 的 512KB 文本截断失效（truncated 永远 false）',
  file: 'src/web/routes/domains/workspace.js',
  from: '      if (buf.length > ARTIFACT_TEXT_LIMIT) {',
  to: '      if (buf.length > ARTIFACT_MAX_BYTES) {',
  expect: ['超过 512KB 必须标 truncated:true'],
  run: ARTIFACT_TEST,
});

// ⑮ `.svg` 的 raw 响应改回 image/svg+xml
M.mutate({
  name: '⑮ /api/artifact 的 .svg raw 响应改回 image/svg+xml（脚本可在本源执行）',
  file: 'src/web/routes/domains/workspace.js',
  from: '      const mime = artifactMime(name);',
  to: "      const mime = name.toLowerCase().endsWith('.svg') ? 'image/svg+xml' : artifactMime(name);",
  expect: ['.svg 的 raw 响应只能是 text/plain'],
  run: ARTIFACT_TEST,
});

// ⑯ `kind:'other'` 也返回正文
M.mutate({
  name: '⑯ /api/artifact 对 kind=other 也返回正文（二进制被当 UTF-8 读出乱码）',
  file: 'src/web/routes/domains/workspace.js',
  from: "    return json(res, 200, { ok: true, name, size: st.size, kind: 'other', mtimeMs });",
  to: "    return json(res, 200, { ok: true, name, size: st.size, kind: 'other', mtimeMs, text: fs.readFileSync(real, 'utf8') });",
  expect: ['其它类型不返回正文'],
  run: ARTIFACT_TEST,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
