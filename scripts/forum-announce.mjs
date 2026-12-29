// 官网论坛发布公告自动化（v0.14.0 · 用户要求「以后官网论坛公告自动补上最新版本说明文档」）。
//
// 背景：每次发版后要有人手动把 RELEASE-NOTES-<version>.md 压成一条论坛公告、pinned 到 announce 板块。
// 手动做过一次（v0.13.2，id p1a2c1d51a7afe0234）——「记得发」靠人记必然漏。这个脚本把发公告
// 变成发版清单里一条**幂等**命令：
//
//   node scripts/forum-announce.mjs 0.14.0 --dry-run   # 只查 + 打印标题/正文前 200 字，不写
//   node scripts/forum-announce.mjs 0.14.0             # 先查重（已存在 → skip），再写 + 回读校验
//   node scripts/forum-announce.mjs 0.14.0 --force     # 同标题已存在时仍追加一条（慎用）
//
// 幂等：先分页读 https://harness.mingdao.ai/forum/api/posts?board=announce&page=N，
// 只要 announce 板块里已有**同标题**（未删除）的帖子就 skip（除非 --force）。远程写入脚本在追加前
// 再查一次（防并发/本地查重失败时重复发）。
//
// 写入：通过 `ssh <host>` 在服务器上跑一段 python（base64 内嵌，避免 shell 引号问题），JSON 从
// stdin 传入。先备份 posts.jsonl 为 posts.jsonl.bak-YYYYMMDD-HHMMSS，再追加一行 JSON，写后回读；
// 本地随后再查一次公开 API，确认该标题真的能读到（--no-verify 可跳过）。
//
// 记录形状与论坛服务端 `POST /api/post` 一致，只多 pinned:true / views:0：
//   { id, boardId:'announce', title, content, author:'管理员', createdAt, pinned:true, replies:0,
//     deleted:false, views:0 }
//   id = 'p' + Date.now().toString(36) + 6 位随机十六进制（与 bbs-server.js 的 uid('p') 相同）。
//
// 边界：
//   · 需要能 `ssh <host>`（默认 mingdao-server，可 --host 或 MINGDAO_FORUM_SSH_HOST 覆盖）且远端有 python3；
//     脚本本身不在 CI 里跑（会写生产论坛）。
//   · 只走 announce 板块；只写 posts.jsonl，不碰 replies/likes/users。
//   · 同标题**不更新**已有帖（论坛 API 没有按标题编辑的公开接口）；--force 是追加一条新帖，不是编辑。
//   · 发布前请先发 RELEASE-NOTES-<version>.md 并确认 tag/Release 已就绪；本脚本不校验发布状态。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.join(here, '..');

/** 默认论坛 API 根（可 --api-base / MINGDAO_FORUM_API_BASE 覆盖）。 */
export const DEFAULT_API_BASE = 'https://harness.mingdao.ai/forum';
/** 默认 ssh 主机（可 --host / MINGDAO_FORUM_SSH_HOST 覆盖）。 */
export const DEFAULT_SSH_HOST = 'mingdao-server';
/** 服务器上的帖子数据文件（与 bbs-server.js 的 DATA_DIR 一致）。 */
export const DEFAULT_REMOTE_PATH = '/var/lib/mingdao-bbs/posts.jsonl';
/** 公告正文上限（字符）。超过时在行边界截断并注明完整发布说明地址。 */
export const MAX_ANNOUNCEMENT_CHARS = 6000;

// ---------------------------------------------------------------------------
// 纯函数层（test/forum-announce.js 直接 import 做断言；不联网、不 ssh、不写盘）
// ---------------------------------------------------------------------------

/**
 * 规范化版本号：允许带前导 `v`；只接受 `X.Y.Z` 或 `X.Y.Z-预发布`。
 * 不接受路径分隔符/空白/`..`（版本号会拼进文件名与 URL）。
 * @param {string} raw
 * @returns {string} 去掉前导 v 的版本号
 */
export function normalizeVersion(raw) {
  const s = String(raw ?? '').trim().replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(s) || s.includes('..')) {
    throw new Error(`版本号不合法：${JSON.stringify(String(raw ?? ''))}（期望 X.Y.Z，如 0.14.0）`);
  }
  return s;
}

/** 公告标题（固定格式；幂等判据就是它）。 */
export function announcementTitle(version) {
  return `MingDao Harness v${normalizeVersion(version)} 发布说明`;
}

/** 把一行压到 max 字符内：优先在句末标点处断开，否则截断加省略号。 */
function trimTo(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  if (max <= 1) return s.slice(0, Math.max(0, max));
  const window = s.slice(0, max);
  // 在窗口后半段找句末/分号/逗号边界，尽量不把一句话截半。
  let cut = -1;
  for (const ch of ['。', '！', '？', '；', ';', '!', '?', '.']) {
    const i = window.lastIndexOf(ch);
    if (i >= Math.floor(max * 0.5)) cut = Math.max(cut, i + 1);
  }
  if (cut > 0) return s.slice(0, cut).replace(/[，,、]\s*$/, '') + '…';
  return window.slice(0, max - 1).replace(/[，,、]\s*$/, '') + '…';
}

/** 从引用块里取 `> 主题：…` / `> 性质：…` 的值（没有则空串）。 */
function readMeta(markdown, key) {
  const m = new RegExp(`^>\\s*${key}[：:]\\s*(.+)$`, 'm').exec(markdown);
  return m ? m[1].replace(/\*\*/g, '').trim() : '';
}

/**
 * 从 RELEASE-NOTES 生成紧凑的公告正文（≤ maxChars，默认 6000）。
 *
 * 做法（不调用模型、不猜内容，纯文本规则，可回归）：
 *   · 丢掉 H1（公告标题由 announcementTitle 负责）与 `## 状态记录` 之后的内容（机器记录，不是用户内容）；
 *   · `> 主题/性质` 压成一句导语；`> 状态/依据` 丢弃；`---` 与代码块丢弃（过长细节）；
 *   · 保留 `##`/`###` 标题；列表项整行保留但限长；普通段落限长（优先句末）；
 *   · 末尾固定附完整发布说明地址（官网 + 仓库文件名），超过上限时按行边界截断并在末尾注明。
 *
 * @param {string} markdown RELEASE-NOTES-<version>.md 的全文
 * @param {{ version: string, maxChars?: number, notesUrl?: string }} opts
 * @returns {string}
 */
export function buildAnnouncement(markdown, { version, maxChars = MAX_ANNOUNCEMENT_CHARS, notesUrl = '' } = {}) {
  const v = normalizeVersion(version);
  const src = String(markdown ?? '').replace(/\r\n?/g, '\n');
  if (!src.trim()) throw new Error(`v${v} 的发布说明为空，拒绝生成空公告`);

  const theme = readMeta(src, '主题');
  const nature = readMeta(src, '性质');
  const intro = `MingDao Harness v${v} 已发布。${theme ? `本版主题：${theme}。` : ''}${nature ? `性质：${nature}。` : ''}`;
  const footer = `完整发布说明：${notesUrl || `https://harness.mingdao.ai/RELEASE-NOTES-${v}.md`}（仓库 RELEASE-NOTES-${v}.md / CHANGELOG.md）`;

  /** @type {string[]} */
  const out = [];
  let h1Skipped = false;
  let inFence = false;
  for (const rawLine of src.split('\n')) {
    const line = rawLine.trim();
    if (/^```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (!line) {
      if (out.length && out[out.length - 1] !== '') out.push('');
      continue;
    }
    if (/^#\s+/.test(line)) {
      // 只丢第一个 H1（发布说明标题）；其它 H1 若存在也当作标题保留。
      if (!h1Skipped) {
        h1Skipped = true;
        continue;
      }
    }
    if (/^##\s+状态记录/.test(line)) break; // 到文件尾的机器记录，不进公告
    if (/^#{2,4}\s+/.test(line)) {
      out.push(line.replace(/^(#{2,4})\s+/, '$1 ').slice(0, 120));
      continue;
    }
    if (/^(---|\*\*\*|___)\s*$/.test(line)) continue;
    if (/^>/.test(line)) continue; // 元数据已压进导语 / 状态与依据不进公告
    if (/^https?:\/\/\S+$/.test(line)) continue; // 裸链接行多为细节引用
    if (/^(?:[-*]|\d+[.)])\s+/.test(line)) {
      out.push(trimTo(line, 260));
      continue;
    }
    if (/^\|/.test(line)) {
      out.push(trimTo(line, 260));
      continue;
    }
    out.push(trimTo(line, 220));
  }
  // 折叠连续空行、去首尾空行。
  const sections = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!sections) throw new Error(`v${v} 的发布说明里没有可公告的正文（全部被过滤）`);

  // 预算：给导语、末尾「完整发布说明」地址与截断标记留足空间，确保正文与地址都完整可读。
  const suffix = '\n…（完整内容见发布说明）';
  const available = maxChars - intro.length - footer.length - 2 * 2; // 两处 '\n\n'
  let body = sections;
  if (body.length > available) {
    const room = Math.max(0, available - suffix.length);
    const lines = body.split('\n');
    /** @type {string[]} */
    const kept = [];
    let used = 0;
    for (const line of lines) {
      const add = (kept.length ? 1 : 0) + line.length;
      if (used + add > room) break;
      kept.push(line);
      used += add;
    }
    const head = kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
    body = head ? head + suffix : suffix.trimStart();
  }
  let text = [intro, body, footer].filter(Boolean).join('\n\n');
  if (text.length > maxChars) {
    // 只有 maxChars 小到连导语+地址都放不下时才会走到这里（例如测试里故意给极小上限）。
    text = text.slice(0, Math.max(0, maxChars - 1)).replace(/\s+$/, '') + '…';
  }
  return text;
}

/**
 * 在公告列表中找同标题的未删除帖（幂等判据）。标题按 trim 后精确比较，不做模糊匹配。
 * @param {Array<{title?:string, deleted?:boolean, boardId?:string}>} posts
 * @param {string} title
 * @returns {any|null}
 */
export function findExistingAnnouncement(posts, title) {
  const want = String(title ?? '').trim();
  if (!want || !Array.isArray(posts)) return null;
  for (const p of posts) {
    if (!p || typeof p !== 'object') continue;
    if (p.deleted === true) continue;
    if (p.boardId && p.boardId !== 'announce') continue;
    if (String(p.title ?? '').trim() === want) return p;
  }
  return null;
}

/**
 * 幂等决策：同标题已存在且未 --force → skip；否则 publish。
 * @param {{ existing?: any, force?: boolean }} opts
 * @returns {'skip'|'publish'}
 */
export function decideAnnouncement({ existing = null, force = false } = {}) {
  return existing && !force ? 'skip' : 'publish';
}

/**
 * 构造要追加到 posts.jsonl 的记录（字段与现有公告完全一致）。
 * @param {{ version: string, content: string, now?: number, randomHex?: string }} opts
 */
export function buildPostRecord({ version, content, now = Date.now(), randomHex } = {}) {
  const v = normalizeVersion(version);
  const text = String(content ?? '');
  if (!text.trim()) throw new Error('公告正文不能为空');
  const hex = randomHex !== undefined ? String(randomHex) : crypto.randomBytes(3).toString('hex');
  if (!/^[0-9a-f]{6}$/.test(hex)) throw new Error(`randomHex 必须是 6 位小写十六进制：${JSON.stringify(hex)}`);
  return {
    id: `p${now.toString(36)}${hex}`,
    boardId: 'announce',
    title: announcementTitle(v),
    content: text,
    author: '管理员',
    createdAt: now,
    pinned: true,
    replies: 0,
    deleted: false,
    views: 0,
  };
}

/** SSH 远端执行的 python 源码（stdin 传 JSON：{ path, post, force }）。 */
export const REMOTE_APPEND_SCRIPT = [
  'import json, os, shutil, sys, time',
  '',
  'def fail(msg):',
  '    print(json.dumps({"ok": False, "error": msg}, ensure_ascii=False))',
  '    sys.exit(1)',
  '',
  'def main():',
  '    raw = sys.stdin.read()',
  '    try:',
  '        req = json.loads(raw)',
  '    except Exception as e:',
  '        fail("stdin 不是合法 JSON: %s" % e)',
  '    path = req.get("path") or ""',
  '    post = req.get("post") or {}',
  '    if not path or not isinstance(post, dict):',
  '        fail("payload 缺 path/post")',
  '    title = post.get("title") or ""',
  '    if post.get("boardId") != "announce" or not title or not post.get("id"):',
  '        fail("只允许写入带 id/title 的 announce 记录")',
  '    folder = os.path.dirname(path) or "."',
  '    if not os.path.isdir(folder):',
  '        fail("数据目录不存在: %s" % folder)',
  '    exists = False',
  '    existing_id = None',
  '    if os.path.exists(path):',
  '        with open(path, "r", encoding="utf-8") as f:',
  '            for line in f:',
  '                line = line.strip()',
  '                if not line:',
  '                    continue',
  '                try:',
  '                    p = json.loads(line)',
  '                except Exception:',
  '                    continue',
  '                if not p.get("deleted") and p.get("title") == title:',
  '                    exists = True',
  '                    existing_id = p.get("id")',
  '                    break',
  '    if exists and not req.get("force"):',
  '        print(json.dumps({"ok": True, "skipped": True, "reason": "exists", "id": existing_id}, ensure_ascii=False))',
  '        return',
  '    backup = ""',
  '    if os.path.exists(path):',
  '        backup = "%s.bak-%s" % (path, time.strftime("%Y%m%d-%H%M%S"))',
  '        shutil.copy2(path, backup)',
  '    with open(path, "a", encoding="utf-8") as f:',
  '        f.write(json.dumps(post, ensure_ascii=False) + "\\n")',
  '    found = False',
  '    with open(path, "r", encoding="utf-8") as f:',
  '        for line in f:',
  '            line = line.strip()',
  '            if not line:',
  '                continue',
  '            try:',
  '                p = json.loads(line)',
  '            except Exception:',
  '                continue',
  '            if p.get("id") == post.get("id"):',
  '                found = True',
  '    if not found:',
  '        fail("写入后回读未找到该记录")',
  '    print(json.dumps({"ok": True, "skipped": False, "id": post.get("id"), "backup": backup, "path": path}, ensure_ascii=False))',
  '',
  'main()',
  '',
].join('\n');

/**
 * 构造远端命令：把 python 源码 base64 内嵌进 `python3 -c '…'`，JSON 走 stdin。
 * 这样命令串里只有 base64 字母表（A-Za-z0-9+/=），没有任何 shell 引号/变量展开风险。
 * @param {string} [script]
 * @param {string} [python]
 * @returns {string}
 */
export function buildRemoteAppendCommand(script = REMOTE_APPEND_SCRIPT, python = 'python3') {
  const b64 = Buffer.from(String(script), 'utf8').toString('base64');
  if (!/^[A-Za-z0-9+/=]+$/.test(b64)) throw new Error('base64 编码异常（不应含引号/空白）');
  return `${python} -c 'import base64,sys;exec(base64.b64decode("${b64}").decode("utf-8"))'`;
}

/** 构造 stdin payload。 */
export function buildAppendPayload({ path: remotePath = DEFAULT_REMOTE_PATH, post, force = false } = {}) {
  if (!post || typeof post !== 'object') throw new Error('buildAppendPayload 需要 post');
  return { path: remotePath, post, force: Boolean(force) };
}

/** 干跑摘要（标题 + 正文前 200 字）。返回行数组，便于测试与 CLI 复用。 */
export function dryRunLines({ title, content, maxPreview = 200 } = {}) {
  const body = String(content ?? '');
  const preview = body.slice(0, maxPreview) + (body.length > maxPreview ? '…' : '');
  return [`标题：${title}`, `正文（前 ${maxPreview} 字）：${preview}`, `（dry-run：未写入任何内容；正文 ${body.length} 字）`];
}

/** 解析论坛列表/搜索 API 响应（fail-closed：`ok !== true` 或 posts 不是数组都算异常）。 */
export function parsePostsPayload(payload) {
  let data = payload;
  if (typeof payload === 'string') {
    try {
      data = JSON.parse(payload);
    } catch {
      throw new Error('论坛 API 响应不是 JSON');
    }
  }
  if (!data || data.ok !== true || !Array.isArray(data.posts)) {
    throw new Error('论坛 API 响应不是预期的 { ok:true, posts:[…] }');
  }
  return data;
}

/** 拼接公告列表 URL（固定 announce 板块）。 */
export function postsUrl(apiBase = DEFAULT_API_BASE, page = 1) {
  return `${String(apiBase).replace(/\/+$/, '')}/api/posts?board=announce&page=${Math.max(1, Number(page) || 1)}`;
}

// ---------------------------------------------------------------------------
// IO 层（CLI 用；测试不触达）
// ---------------------------------------------------------------------------

/** 分页取 announce 板块全部帖子（默认最多 50 页；同标题判重要覆盖整个板块，不能只看第 1 页）。 */
export async function fetchAnnouncementPosts({ apiBase = DEFAULT_API_BASE, fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  /** @type {any[]} */
  const all = [];
  let page = 1;
  let pages = 1;
  do {
    const url = postsUrl(apiBase, page);
    const res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res || !res.ok) throw new Error(`取公告列表失败：HTTP ${res ? res.status : '?'}（${url}）`);
    const data = parsePostsPayload(await res.json());
    all.push(...data.posts);
    pages = Math.min(Math.max(1, Number(data.pages) || 1), 50);
    page += 1;
  } while (page <= pages);
  return all;
}

/** 在服务器上执行追加（SSH + stdin JSON），返回远端 python 的 JSON 结果。 */
function runRemoteAppend({ host, payload, ssh = 'ssh' }) {
  const command = buildRemoteAppendCommand();
  const r = spawnSync(ssh, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host, command], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 45000,
    maxBuffer: 1024 * 1024,
  });
  if (r.error) throw new Error(`ssh ${host} 执行失败：${r.error.message}`);
  if (r.status !== 0) {
    throw new Error(`ssh ${host} 退出码 ${r.status}：${String(r.stderr || r.stdout || '').trim().slice(0, 500)}`);
  }
  const lines = String(r.stdout || '').split('\n').map((x) => x.trim()).filter(Boolean);
  const jsonLine = [...lines].reverse().find((l) => l.startsWith('{') && l.endsWith('}'));
  if (!jsonLine) throw new Error(`远端 python 没有返回 JSON：${String(r.stdout || '').slice(0, 500)}`);
  let out;
  try {
    out = JSON.parse(jsonLine);
  } catch {
    throw new Error(`远端返回的 JSON 无法解析：${jsonLine.slice(0, 200)}`);
  }
  if (!out || out.ok !== true) throw new Error(`远端写入失败：${out && out.error ? out.error : jsonLine.slice(0, 300)}`);
  return out;
}

function argValue(argv, name, fallback = '') {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
}

/**
 * 读发布说明：优先仓库根 `RELEASE-NOTES-<v>.md`，兼容未来的 `docs/release-notes/`（迁移计划见 RELEASE-POLICY）。
 * @param {string} version
 * @param {string} [root]
 * @returns {{ file: string, markdown: string }}
 */
export function readReleaseNotes(version, root = repoRoot) {
  const v = normalizeVersion(version);
  const candidates = [
    path.join(root, `RELEASE-NOTES-${v}.md`),
    path.join(root, 'docs', 'release-notes', `RELEASE-NOTES-${v}.md`),
    path.join(root, 'docs', 'release-notes', `${v}.md`),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) return { file, markdown: fs.readFileSync(file, 'utf8') };
  }
  throw new Error(`找不到 v${v} 的发布说明（找过：${candidates.map((f) => path.relative(root, f)).join('、')}）。先写好 RELEASE-NOTES-${v}.md 再发公告。`);
}

async function main(argv = process.argv.slice(2)) {
  const args = argv.filter((a) => a.startsWith('--'));
  const positional = argv.filter((a) => !a.startsWith('--'));
  const versionArg = positional.find((a) => !/^\d+$/.test(a)) || positional[0] || '';
  if (!versionArg) {
    console.error('用法：node scripts/forum-announce.mjs <version> [--dry-run] [--force] [--no-verify] [--host <ssh-host>] [--api-base <url>] [--remote-path <path>]');
    process.exit(2);
  }
  const version = normalizeVersion(versionArg);
  const dryRun = args.includes('--dry-run');
  const force = args.includes('--force');
  const noVerify = args.includes('--no-verify');
  const host = argValue(argv, '--host', process.env.MINGDAO_FORUM_SSH_HOST || DEFAULT_SSH_HOST);
  const apiBase = argValue(argv, '--api-base', process.env.MINGDAO_FORUM_API_BASE || DEFAULT_API_BASE);
  const remotePath = argValue(argv, '--remote-path', process.env.MINGDAO_FORUM_REMOTE_PATH || DEFAULT_REMOTE_PATH);

  const { file, markdown } = readReleaseNotes(version);
  const title = announcementTitle(version);
  const content = buildAnnouncement(markdown, { version });
  console.log(`发布说明：${path.relative(repoRoot, file)}（${markdown.length} 字）→ 公告 ${content.length} 字`);

  // 幂等：先读公告板块全部页。读不到就不写（除非 --force），避免重复发帖。
  let posts = null;
  try {
    posts = await fetchAnnouncementPosts({ apiBase });
  } catch (e) {
    if (!force) {
      console.error(`✗ 查重失败，未写入任何内容：${String(e?.message || e)}`);
      console.error('  若确认论坛当前不可达但必须发布，可加 --force 跳过查重（自行确认没有同标题公告）。');
      process.exit(1);
    }
    console.log(`⚠ 查重失败（${String(e?.message || e)}），--force 继续发布`);
  }
  const existing = posts ? findExistingAnnouncement(posts, title) : null;
  const decision = decideAnnouncement({ existing, force });
  if (decision === 'skip') {
    console.log(`✓ 已存在 → skip：${title}（id ${existing.id}，${existing.createdAt ? new Date(existing.createdAt).toISOString() : '时间未知'}）`);
    console.log('  幂等生效：未写入任何内容（需要追加一条同标题新帖时才加 --force）。');
    return;
  }
  if (existing && force) console.log(`ℹ 同标题已存在（id ${existing.id}），--force 指定继续追加新帖（不会修改旧帖）。`);

  if (dryRun) {
    for (const line of dryRunLines({ title, content })) console.log(line);
    return;
  }

  const record = buildPostRecord({ version, content });
  const payload = buildAppendPayload({ path: remotePath, post: record, force });
  const out = runRemoteAppend({ host, payload });
  if (out.skipped) {
    console.log(`✓ 已存在 → skip（远端复核）：${title}（id ${out.id}）`);
    return;
  }
  console.log(`✓ 已写入公告：${title}`);
  console.log(`  id=${out.id}  path=${out.path || remotePath}  backup=${out.backup || '（原文件不存在，无备份）'}`);
  console.log(`  论坛链接：${String(apiBase).replace(/\/+$/, '')}/#/post/${out.id}`);

  if (noVerify) {
    console.log('  --no-verify：跳过 API 回读确认。');
    return;
  }
  let verified = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      const list = await fetchAnnouncementPosts({ apiBase });
      verified = findExistingAnnouncement(list, title);
      if (verified) break;
    } catch (e) {
      if (attempt === 4) console.error(`  ⚠ 校验 API 暂不可达：${String(e?.message || e)}`);
    }
    await new Promise((r) => setTimeout(r, 500 * attempt));
  }
  if (!verified) {
    console.error(`✗ 已写入（id=${out.id}，备份 ${out.backup || '无'}），但公开 API 回读不到标题「${title}」。`);
    console.error('  可能原因：论坛服务未重新读取 posts.jsonl / 缓存 / API 不可达。请人工打开论坛确认；回滚可恢复备份文件。');
    process.exit(1);
  }
  console.log(`✓ 回读确认：论坛 API 已能读到「${title}」（id ${verified.id}）`);
}

const invokedDirectly = (() => {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  main().catch((e) => {
    console.error(`✗ forum-announce 失败：${String(e?.stack || e)}`);
    process.exit(1);
  });
}
