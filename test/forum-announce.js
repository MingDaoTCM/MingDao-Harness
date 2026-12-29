// 官网论坛发布公告自动化（v0.14.0 · 用户要求「以后官网论坛公告自动补上最新版本说明文档」）。
//
// 直测 `scripts/forum-announce.mjs` 的纯函数层：标题、正文压缩、幂等判断、JSON 记录形状、
// 远端 python 脚本与命令构造、响应解析、发布说明查找。**不联网、不 ssh、不写盘**（临时目录仅用于
// readReleaseNotes 的路径回退）；真实 API 与 ssh 由发版时的 `--dry-run` / 正式运行验证。
//
// 用法：node test/forum-announce.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_REMOTE_PATH,
  MAX_ANNOUNCEMENT_CHARS,
  REMOTE_APPEND_SCRIPT,
  announcementTitle,
  buildAnnouncement,
  buildAppendPayload,
  buildPostRecord,
  buildRemoteAppendCommand,
  decideAnnouncement,
  dryRunLines,
  findExistingAnnouncement,
  normalizeVersion,
  parsePostsPayload,
  postsUrl,
  readReleaseNotes,
} from '../scripts/forum-announce.mjs';

let passed = 0;
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

// ---------------------------------------------------------------------------
// ① 版本号与固定标题
// ---------------------------------------------------------------------------
{
  assert.equal(normalizeVersion('0.14.0'), '0.14.0', '普通版本号应原样返回');
  assert.equal(normalizeVersion('v0.14.0'), '0.14.0', '前导 v 应被去掉');
  assert.equal(normalizeVersion('  v0.13.2  '), '0.13.2', '首尾空白应被忽略');
  assert.equal(normalizeVersion('0.14.0-rc.1'), '0.14.0-rc.1', '预发布版本应允许（RC 公告）');
  for (const bad of ['', 'main', '1.2', '1.2.3.4', '../0.14.0', '0.14.0/../x', '0.14.0 main', 'v']) {
    assert.throws(() => normalizeVersion(bad), /版本号不合法/, `非法版本号必须拒绝：${JSON.stringify(bad)}`);
  }
  assert.equal(announcementTitle('0.14.0'), 'MingDao Harness v0.14.0 发布说明', '标题必须固定为 MingDao Harness v<version> 发布说明');
  assert.equal(announcementTitle('v0.13.2'), 'MingDao Harness v0.13.2 发布说明', '标题应接受 v 前缀');
  ok('版本号校验与固定标题（MingDao Harness v<version> 发布说明）');
}

// ---------------------------------------------------------------------------
// ② 正文压缩：保留标题/要点，丢状态记录/代码块/长细节
// ---------------------------------------------------------------------------
{
  const longPara = '这是一段很长的实现细节，'.repeat(30);
  const notes = [
    '# MingDao Harness v9.9.9 发布说明',
    '',
    '> 状态：**待发布**（tag `v9.9.9`）',
    '> 主题：**精简主题**',
    '> 性质：**minor**',
    '> 依据：内部审计',
    '',
    '---',
    '',
    '## 1. 新功能',
    '',
    '- 第一条要点：新增 X',
    '',
    '```js',
    'const secret = "代码块细节不应进公告";',
    '```',
    '',
    '## 2. 修复',
    '',
    longPara,
    '',
    '## 状态记录',
    '',
    '- 2026-12-29T00:00:00.000Z | 状态：已发布 | commit：abc1234',
    '',
  ].join('\n');
  const out = buildAnnouncement(notes, { version: '9.9.9' });
  assert.ok(out.startsWith('MingDao Harness v9.9.9 已发布。本版主题：精简主题。性质：minor。'), '导语应取自「主题/性质」并带固定开头');
  assert.ok(!/状态：\*\*待发布\*\*/.test(out), '状态行不应进入公告');
  assert.ok(!/依据：内部审计/.test(out), '依据行不应进入公告');
  assert.ok(!/状态记录/.test(out), '状态记录（机器记录）不应进入公告');
  assert.ok(!/代码块细节不应进公告/.test(out), '代码块（过长细节）不应进入公告');
  assert.ok(!/^---$/m.test(out), '分隔线不应进入公告');
  assert.ok(out.includes('## 1. 新功能'), '应保留二级标题');
  assert.ok(out.includes('- 第一条要点：新增 X'), '应保留列表要点');
  assert.ok(out.includes('…'), '超长段落应截断并加省略号');
  assert.ok(out.includes('完整发布说明：https://harness.mingdao.ai/RELEASE-NOTES-9.9.9.md'), '末尾应附完整发布说明地址');
  const maxLineLen = Math.max(...out.split('\n').map((l) => l.length));
  assert.ok(maxLineLen <= 260, `压缩后单行不应超过 260 字（实际 ${maxLineLen}）`);
  assert.ok(!/secret/.test(out), '代码块内容不应泄漏进公告');
  ok('buildAnnouncement：导语/标题/要点保留，状态记录、代码块、分隔线与长细节去掉');
}

// ---------------------------------------------------------------------------
// ③ 正文字数上限（默认 6000；自定义更小时也必须在行边界截断）
// ---------------------------------------------------------------------------
{
  const huge = ['# v9.9.8 发布说明', '', '> 主题：**大版本**', '', ...Array.from({ length: 400 }, (_, i) => `- 第 ${i + 1} 条要点：${'内容'.repeat(20)}`), '', '## 状态记录', '- x'].join('\n');
  const defaultOut = buildAnnouncement(huge, { version: '9.9.8' });
  assert.ok(defaultOut.length <= MAX_ANNOUNCEMENT_CHARS, `默认公告不得超过 ${MAX_ANNOUNCEMENT_CHARS} 字（实际 ${defaultOut.length}）`);
  assert.ok(defaultOut.includes('…（完整内容见发布说明）') || defaultOut.endsWith('…'), '超限时应注明完整内容在发布说明');
  assert.ok(defaultOut.includes(`RELEASE-NOTES-9.9.8.md`), '超限时仍应保留完整发布说明地址（或明确截断标记）');

  const tiny = buildAnnouncement(huge, { version: '9.9.8', maxChars: 300 });
  assert.ok(tiny.length <= 300, `maxChars=300 时不得超限（实际 ${tiny.length}）`);
  assert.ok(tiny.includes('…'), '截断时必须带省略标记');
  assert.ok(tiny.includes('RELEASE-NOTES-9.9.8.md'), '即使上限很小也应保留完整发布说明地址');
  assert.equal(buildAnnouncement(huge, { version: '9.9.8', maxChars: 300 }).length, tiny.length, '同一输入必须确定性输出');
  ok('buildAnnouncement：默认 ≤6000 字、自定义上限 ≤N 字且确定性截断');
}

// ---------------------------------------------------------------------------
// ④ 空/无正文的发布说明必须拒绝（不能发空公告）
// ---------------------------------------------------------------------------
{
  assert.throws(() => buildAnnouncement('', { version: '9.9.7' }), /发布说明为空/, '空发布说明应拒绝');
  assert.throws(() => buildAnnouncement('   \n\n  ', { version: '9.9.7' }), /发布说明为空/, '纯空白发布说明应拒绝');
  assert.throws(
    () => buildAnnouncement('# v9.9.7\n\n> 状态：**待发布**\n> 主题：**x**\n\n## 状态记录\n- x', { version: '9.9.7' }),
    /没有可公告的正文/,
    '只有元数据/状态记录时也应拒绝（不能生成空公告）'
  );
  ok('buildAnnouncement：空/仅元数据的发布说明 fail-closed');
}

// ---------------------------------------------------------------------------
// ⑤ 幂等判断：只认 announce 板块、未删除、标题完全一致
// ---------------------------------------------------------------------------
{
  const title = 'MingDao Harness v9.9.6 发布说明';
  const posts = [
    { id: 'p1', boardId: 'feedback', title, deleted: false },
    { id: 'p2', boardId: 'announce', title: `${title}（旧）`, deleted: false },
    { id: 'p3', boardId: 'announce', title, deleted: true },
    { id: 'p4', boardId: 'announce', title: `  ${title}  `, deleted: false },
  ];
  const hit = findExistingAnnouncement(posts, title);
  assert.equal(hit && hit.id, 'p4', '应命中 announce 板块未删除、trim 后同标题的帖');
  assert.equal(findExistingAnnouncement(posts, 'MingDao Harness v9.9.6 发布说明（不存在）'), null, '标题必须完全一致（不做模糊匹配）');
  assert.equal(findExistingAnnouncement([{ id: 'p5', boardId: 'announce', title, deleted: true }], title), null, '已删除帖不算已存在');
  assert.equal(findExistingAnnouncement([{ id: 'p6', boardId: 'feedback', title, deleted: false }], title), null, '其它板块的同标题不算已存在');
  assert.equal(findExistingAnnouncement([], title), null, '空列表返回 null');
  assert.equal(findExistingAnnouncement(null, title), null, '非数组安全返回 null');

  assert.equal(decideAnnouncement({ existing: hit }), 'skip', '已存在且未 --force → skip');
  assert.equal(decideAnnouncement({ existing: hit, force: true }), 'publish', '--force 时允许追加');
  assert.equal(decideAnnouncement({ existing: null }), 'publish', '不存在 → publish');
  assert.equal(decideAnnouncement({ existing: null, force: true }), 'publish', '不存在 + --force → publish');
  ok('幂等判断：同标题（announce/未删除/精确匹配）→ skip，--force 才 publish');
}

// ---------------------------------------------------------------------------
// ⑥ 记录形状：与现有 v0.13.2 公告 / 论坛服务端 POST /api/post 一致
// ---------------------------------------------------------------------------
{
  const now = 1798548298362;
  const rec = buildPostRecord({ version: '0.14.0', content: '正文', now, randomHex: 'a1b2c3' });
  assert.deepEqual(
    Object.keys(rec).sort(),
    ['author', 'boardId', 'content', 'createdAt', 'deleted', 'id', 'pinned', 'replies', 'title', 'views'].sort(),
    '记录字段集合必须与现有公告一致'
  );
  assert.equal(rec.id, `p${now.toString(36)}a1b2c3`, 'id = p + 36 进制时间戳 + 6 位随机 hex');
  assert.ok(/^p[0-9a-z]+[0-9a-f]{6}$/.test(rec.id), 'id 形状必须匹配现有 uid("p")');
  assert.equal(rec.boardId, 'announce', '只允许 announce 板块');
  assert.equal(rec.title, 'MingDao Harness v0.14.0 发布说明', '标题必须固定');
  assert.equal(rec.content, '正文', '正文原样写入');
  assert.equal(rec.author, '管理员', '作者固定「管理员」');
  assert.equal(rec.createdAt, now, 'createdAt 使用传入的 now（毫秒时间戳）');
  assert.equal(rec.pinned, true, '公告必须置顶');
  assert.equal(rec.replies, 0, 'replies 初始 0');
  assert.equal(rec.deleted, false, 'deleted 初始 false');
  assert.equal(rec.views, 0, 'views 初始 0');
  // 随机 id 默认走 crypto：只断言形状（不固定具体值）
  const auto = buildPostRecord({ version: '0.14.0', content: '正文' });
  assert.ok(/^p[0-9a-z]+[0-9a-f]{6}$/.test(auto.id), '默认随机 id 也必须满足形状');
  assert.notEqual(buildPostRecord({ version: '0.14.0', content: 'x' }).id, buildPostRecord({ version: '0.14.0', content: 'x' }).id, '默认随机 id 不应两次相同');
  assert.throws(() => buildPostRecord({ version: '0.14.0', content: '' }), /正文不能为空/, '空正文应拒绝');
  assert.throws(() => buildPostRecord({ version: '0.14.0', content: 'x', randomHex: 'XYZ' }), /6 位小写十六进制/, '非法随机 hex 应拒绝');
  ok('buildPostRecord：id/boardId/title/author/pinned/replies/deleted/views 字段与现有公告一致');
}

// ---------------------------------------------------------------------------
// ⑦ 远端 python 小脚本与命令构造（stdin 传 JSON，避免 shell 引号问题）
// ---------------------------------------------------------------------------
{
  assert.ok(REMOTE_APPEND_SCRIPT.includes('shutil.copy2'), '远端脚本必须先备份 posts.jsonl');
  assert.ok(/\.bak-%s|bak-/.test(REMOTE_APPEND_SCRIPT), '备份文件名必须是 posts.jsonl.bak-YYYYMMDD-HHMMSS 形态');
  assert.ok(REMOTE_APPEND_SCRIPT.includes('json.loads(raw)'), '远端脚本必须从 stdin 读 JSON');
  assert.ok(REMOTE_APPEND_SCRIPT.includes('"announce"'), '远端脚本必须限制只写 announce 板块');
  assert.ok(/skipped/.test(REMOTE_APPEND_SCRIPT) && /exists/.test(REMOTE_APPEND_SCRIPT), '远端脚本应再次查重并返回 skipped');
  assert.ok(REMOTE_APPEND_SCRIPT.includes('json.dumps(post'), '远端脚本应以 JSONL 追加一行');

  const cmd = buildRemoteAppendCommand();
  assert.ok(cmd.startsWith("python3 -c '"), '远端命令应以 python3 -c 单引号脚本调用');
  assert.ok(cmd.endsWith("'"), '远端命令应以单引号闭合');
  const b64 = /base64\.b64decode\("([^"]+)"\)/.exec(cmd);
  assert.ok(b64, '远端命令中应内嵌 base64 的 python 源码');
  assert.ok(/^[A-Za-z0-9+/=]+$/.test(b64[1]), '内嵌 base64 只能含安全字符（无引号/空白/变量展开）');
  assert.equal(Buffer.from(b64[1], 'base64').toString('utf8'), REMOTE_APPEND_SCRIPT, 'base64 解码应还原远端 python 源码');
  assert.ok(!cmd.includes('$') && !cmd.includes('`') && !cmd.includes('\\'), '远端命令不得含 shell 展开字符');

  const post = buildPostRecord({ version: '0.14.0', content: '正文', now: 1700000000000, randomHex: 'abcdef' });
  const payload = buildAppendPayload({ post });
  assert.equal(payload.path, DEFAULT_REMOTE_PATH, '默认远端路径应为 /var/lib/mingdao-bbs/posts.jsonl');
  assert.equal(payload.path, '/var/lib/mingdao-bbs/posts.jsonl');
  assert.equal(payload.post, post, 'payload 应携带记录对象');
  assert.equal(payload.force, false, '默认 force=false');
  assert.deepEqual(Object.keys(payload).sort(), ['force', 'path', 'post'], 'stdin payload 形状固定');
  assert.equal(buildAppendPayload({ post, force: true }).force, true, 'force 透传到远端');
  ok('远端脚本：备份 + 二次查重 + 追加 + 回读；命令 base64 内嵌无引号风险；payload 形状');
}

// ---------------------------------------------------------------------------
// ⑧ API 响应解析与 URL 构造（fail-closed）
// ---------------------------------------------------------------------------
{
  const data = parsePostsPayload('{"ok":true,"posts":[{"id":"p1"}],"pages":1}');
  assert.equal(data.posts.length, 1, '合法 JSON 字符串应解析出 posts');
  assert.equal(parsePostsPayload({ ok: true, posts: [] }).posts.length, 0, '对象输入也应接受');
  assert.throws(() => parsePostsPayload('not json'), /不是 JSON/, '非 JSON 响应应拒绝');
  assert.throws(() => parsePostsPayload({ ok: false, posts: [] }), /不是预期的/, 'ok=false 应拒绝');
  assert.throws(() => parsePostsPayload({ ok: true }), /不是预期的/, '缺 posts 数组应拒绝');
  assert.throws(() => parsePostsPayload(null), /不是预期的/, 'null 响应应拒绝');
  assert.equal(postsUrl('https://harness.mingdao.ai/forum', 2), 'https://harness.mingdao.ai/forum/api/posts?board=announce&page=2', '公告列表 URL 必须固定 announce 板块');
  assert.equal(postsUrl('https://x.test/forum/', 0), 'https://x.test/forum/api/posts?board=announce&page=1', 'page 下限为 1、尾部斜杠应归一');
  ok('parsePostsPayload / postsUrl：fail-closed 解析与固定 announce 分页 URL');
}

// ---------------------------------------------------------------------------
// ⑨ 干跑摘要：只展示标题 + 正文前 200 字
// ---------------------------------------------------------------------------
{
  const content = '甲'.repeat(250);
  const lines = dryRunLines({ title: 'MingDao Harness v1.2.3 发布说明', content });
  const joined = lines.join('\n');
  assert.ok(joined.includes('标题：MingDao Harness v1.2.3 发布说明'), '干跑应打印标题');
  assert.ok(joined.includes(`正文（前 200 字）：${'甲'.repeat(200)}…`), '干跑正文应只取前 200 字并加省略');
  assert.ok(!joined.includes('甲'.repeat(201)), '干跑不得泄漏第 200 字之后的内容');
  const short = dryRunLines({ title: 'T', content: '短正文' }).join('\n');
  assert.ok(short.includes('正文（前 200 字）：短正文\n'), '短正文不应加省略号');
  assert.ok(short.includes('未写入任何内容'), '干跑必须声明未写入');
  ok('dryRunLines：标题 + 正文前 200 字 + 未写入声明');
}

// ---------------------------------------------------------------------------
// ⑩ 发布说明查找：仓库根优先，兼容 docs/release-notes 迁移
// ---------------------------------------------------------------------------
{
  const repo = readReleaseNotes('0.13.2');
  assert.ok(repo.markdown.includes('# MingDao Harness v0.13.2 发布说明'), '应能读到仓库根 RELEASE-NOTES-0.13.2.md');
  assert.ok(repo.markdown.includes('状态：'), '0.13.2 发布说明应含状态行（作为真实样本）');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-forum-notes-'));
  try {
    fs.mkdirSync(path.join(tmp, 'docs', 'release-notes'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'docs', 'release-notes', 'RELEASE-NOTES-8.8.8.md'), '# v8.8.8\n\n> 主题：**迁移后**\n\n## 变化\n- ok\n');
    const migrated = readReleaseNotes('8.8.8', tmp);
    assert.ok(migrated.file.endsWith(path.join('docs', 'release-notes', 'RELEASE-NOTES-8.8.8.md')), '应支持 docs/release-notes/RELEASE-NOTES-<v>.md（迁移计划）');
    fs.writeFileSync(path.join(tmp, 'RELEASE-NOTES-8.8.9.md'), '# v8.8.9\n\n> 主题：**根目录**\n\n## 变化\n- root\n');
    const rootWins = readReleaseNotes('8.8.9', tmp);
    assert.equal(rootWins.file, path.join(tmp, 'RELEASE-NOTES-8.8.9.md'), '仓库根应优先于 docs/release-notes（迁移过渡期）');
    assert.throws(() => readReleaseNotes('7.7.7', tmp), /找不到 v7\.7\.7 的发布说明/, '缺失发布说明应明确报错');
    assert.throws(() => readReleaseNotes('../0.13.2', tmp), /版本号不合法/, '路径注入的版本号应拒绝');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  ok('readReleaseNotes：根目录优先、兼容 docs/release-notes 迁移、缺失/非法版本报错');
}

// ---------------------------------------------------------------------------
// ⑪ 真实 0.13.2 发布说明 → 公告：长度、结构与「已存在 → skip」判据
// ---------------------------------------------------------------------------
{
  const { markdown } = readReleaseNotes('0.13.2');
  const content = buildAnnouncement(markdown, { version: '0.13.2' });
  assert.ok(content.length > 500 && content.length <= MAX_ANNOUNCEMENT_CHARS, `0.13.2 公告长度应在合理范围（实际 ${content.length}）`);
  assert.ok(content.includes('MingDao Harness v0.13.2 已发布。本版主题：'), '0.13.2 导语应提取主题');
  assert.ok(content.includes('## 1. UOS 20'), '0.13.2 公告应保留主要标题');
  assert.ok(!content.includes('## 状态记录'), '0.13.2 公告不得包含状态记录');
  assert.ok(content.includes('完整发布说明：https://harness.mingdao.ai/RELEASE-NOTES-0.13.2.md'), '0.13.2 公告应附完整发布说明地址');

  // 用真实线上公告的标题/id 构造列表（不发网络请求）：幂等判据必须命中 → --dry-run 应 skip。
  const existing = [{ id: 'p1a2c1d51a7afe0234', boardId: 'announce', title: 'MingDao Harness v0.13.2 发布说明', pinned: true, createdAt: 1798548298362 }];
  assert.equal(decideAnnouncement({ existing: findExistingAnnouncement(existing, announcementTitle('0.13.2')) }), 'skip', '真实已存在的 0.13.2 公告必须判定为 skip（脚本不会重复发）');
  // 下个版本（0.14.0）尚不存在 → publish
  assert.equal(findExistingAnnouncement(existing, announcementTitle('0.14.0')), null, '0.14.0 标题不应被 0.13.2 误判为已存在');
  ok('真实 v0.13.2：公告 ≤6000 字、结构正确；线上已存在同标题 → skip，0.14.0 → publish');
}

console.log(`\nforum-announce：${passed} 项全部通过`);
