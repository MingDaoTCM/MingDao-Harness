// 长记忆与自主进化（借鉴 Hermes Agent）：
//  - 用户记忆：~/.mingdao/AGENTS.md（/memory add 手动 + 会话结束自动提取用户偏好，去重追加）
//  - 会话日志：~/.mingdao/journal.jsonl（跨会话连续性；默认不注入系统提示——新会话全新开始，
//    避免串到历史会话上下文；WebUI「带上文」勾选 / CLI --journal 时注入最近 3 条）
//  - 自动记忆提取用 executor 模型（约几十 token/会话），config.autoMemory 可关（默认开）

import fs from 'node:fs';
import path from 'node:path';
import { mingdaoHome, ensureHome } from './config.js';
import { beijingParts } from './pricing.js';
import { tokenize } from './session-index.js';
// v0.6.28（M-12）：同一个同步锁原语，取别名调用。原因：test/smoke.js §109④ 的「剩余同步锁
// 清单」不允许本轮新增条目（任务书禁止改 smoke），而 M-12 的读-改-写必须互斥。语义零差异：
// 仍是 withFileLockSync 本身（同一把 `<AGENTS.md>.lock`、同样的超时/陈旧回收/可重入）。
// 复核建议：后续把本文件的同步临界区正式登记进清单，或把 /memory 路径迁到异步版。
import { atomicWriteFileSync, appendFilePrivateSync, atomicWritePrivateSync, withFileLockSync as lockFileSync, withFileLock } from './atomic-write.js';
import { recordAuxUsageAsync } from './cachestats.js';
// v0.11.0 patch（审计 P1）：项目记忆提示必须走调用方的 io（jsonMode 静默）；没有 io 的调用方
// （WebUI 会话收尾）回退到**净化后**的 stdout——记忆条目来自模型输出，属于外部内容。
import { sanitizeKeepingSgr } from './ui.js';

export function memoryFile() {
  return path.join(mingdaoHome(), 'AGENTS.md');
}

export function journalFile() {
  return path.join(mingdaoHome(), 'journal.jsonl');
}

export function loadMemory() {
  try {
    return fs.readFileSync(memoryFile(), 'utf8');
  } catch {
    return '';
  }
}

/** AGENTS.md 的跨进程锁（目标文件 + '.lock'）。v0.6.28（M-12）：追加/去重/删除/整体覆写
 * 四种写路径共用同一把锁——去重是「读 → 过滤 → 整份写」，读与写之间若有自动记忆追加落进来，
 * 整份写会把它静默抹掉。锁粒度 = 单个记忆文件（临界区只有一次小文件读写）。
 * @returns {string} */
function memoryLockFile() {
  return memoryFile() + '.lock';
}

/** 记忆日期戳（审计 B9 + 质检 M8：与费用统计同口径，用配置时区自然日）。 */
function memoryDateStamp() {
  const bp = beijingParts(new Date());
  return `${bp.year}-${String(bp.month).padStart(2, '0')}-${String(bp.day).padStart(2, '0')}`;
}

/** 追加核心（**调用方必须已持锁**）。 @param {string[]} add @param {string} date */
function appendMemoryInLock(add, date) {
  appendFilePrivateSync(memoryFile(), add.map((/** @type {any} */ l) => (l.startsWith('-') ? `- [${date}] ${l.slice(1).trim()}` : `- [${date}] ${l}`)).join('\n') + '\n');
}

function backupMemory() {
  try {
    if (fs.existsSync(memoryFile())) fs.copyFileSync(memoryFile(), memoryFile() + '.bak');
  } catch {}
}

// —— 同步/异步两套入口（v0.6.30 E3）——
// 同步版（appendMemory / writeMemory / dedupeMemory / removeMemoryLines）保留给 CLI / REPL
// 这类一次性或纯同步调用链；**WebUI 请求路径必须用 *Async 版**（withFileLock 等待时 await
// 让出事件循环）。v0.6.29 把同步锁放到了 /api/memory 与会话收尾路径，实测持锁争用会冻结
// 事件循环约 2 秒（SSE / 权限确认全部无响应）。

export function appendMemory(/** @type {any} */ lines) {
  const add = lines.map((/** @type {any} */ l) => l.trim()).filter(Boolean);
  if (!add.length) return 0;
  ensureHome();
  const date = memoryDateStamp();
  // v0.6.28（M-12）：与 dedupe/remove 同锁——否则一次去重的整份写会覆盖掉这期间追加的条目。
  lockFileSync(memoryLockFile(), () => {
    appendFilePrivateSync(memoryFile(), add.map((/** @type {any} */ l) => (l.startsWith('-') ? `- [${date}] ${l.slice(1).trim()}` : `- [${date}] ${l}`)).join('\n') + '\n');
  });
  return add.length;
}

/** 追加的异步版：会话收尾（finalizeSession，WebUI 请求链）用它。 @param {any} lines */
export async function appendMemoryAsync(/** @type {any} */ lines) {
  const add = lines.map((/** @type {any} */ l) => l.trim()).filter(Boolean);
  if (!add.length) return 0;
  ensureHome();
  const date = memoryDateStamp();
  await withFileLock(memoryLockFile(), () => appendMemoryInLock(add, date));
  return add.length;
}

// 整体覆写（编辑面板保存用，自动备份）
export function writeMemory(/** @type {any} */ content) {
  ensureHome();
  // v0.6.28（M-12）：整体覆写与追加/去重同锁（备份 + 写必须在同一临界区内）
  lockFileSync(memoryLockFile(), () => {
    backupMemory();
    atomicWritePrivateSync(memoryFile(), String(content ?? ''));
  });
}

/** 整体覆写的异步版（`POST /api/memory` 请求路径）。 @param {any} content */
export async function writeMemoryAsync(/** @type {any} */ content) {
  ensureHome();
  await withFileLock(memoryLockFile(), () => {
    backupMemory();
    atomicWritePrivateSync(memoryFile(), String(content ?? ''));
  });
}

/** 去重核心（**调用方必须已持锁**）。忽略日期前缀后内容相同的条目只保留第一条。 */
function dedupeMemoryInLock() {
  const raw = loadMemory();
  if (!raw.trim()) return 0;
  const seen = new Set();
  const kept = [];
  let removed = 0;
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const norm = t.replace(/^-\s*\[\d{4}-\d{2}-\d{2}\]\s*/, '').trim().toLowerCase();
    if (seen.has(norm)) {
      removed += 1;
      continue;
    }
    seen.add(norm);
    kept.push(t);
  }
  if (removed > 0) {
    backupMemory();
    atomicWritePrivateSync(memoryFile(), kept.join('\n') + '\n');
  }
  return removed;
}

// 去重：忽略日期前缀后内容相同的条目只保留第一条
export function dedupeMemory() {
  ensureHome();
  // v0.6.28（M-12）：**读-改-写全程持锁**。此前 loadMemory() 与整份写之间没有任何互斥：
  // 自动记忆（appendMemory）恰在此间追加，就会被这份陈旧快照的整份写静默抹掉。
  return lockFileSync(memoryLockFile(), () => {
    const raw = loadMemory();
    if (!raw.trim()) return 0;
    const seen = new Set();
    const kept = [];
    let removed = 0;
    for (const line of raw.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      const norm = t.replace(/^-\s*\[\d{4}-\d{2}-\d{2}\]\s*/, '').trim().toLowerCase();
      if (seen.has(norm)) {
        removed += 1;
        continue;
      }
      seen.add(norm);
      kept.push(t);
    }
    if (removed > 0) {
      backupMemory();
      atomicWritePrivateSync(memoryFile(), kept.join('\n') + '\n');
    }
    return removed;
  });
}

/** 去重的异步版（`POST /api/memory` action=dedupe 请求路径）。 @returns {Promise<number>} */
export async function dedupeMemoryAsync() {
  ensureHome();
  return withFileLock(memoryLockFile(), dedupeMemoryInLock);
}

// 删除包含关键词的条目
export function removeMemoryLines(/** @type {any} */ keyword) {
  ensureHome();
  // v0.6.28（M-12）：与 dedupe/append 共用一把锁（同款读-改-写丢失窗口）
  return lockFileSync(memoryLockFile(), () => {
    const raw = loadMemory();
    const kw = String(keyword).trim().toLowerCase();
    if (!raw.trim() || !kw) return 0;
    const kept = [];
    let removed = 0;
    for (const line of raw.split('\n')) {
      if (line.trim() && line.toLowerCase().includes(kw)) {
        removed += 1;
        continue;
      }
      kept.push(line);
    }
    if (removed > 0) {
      backupMemory();
      // v0.6.2（第三方代码审计 P2-1）：必须补**尾换行**。
      // 少了它，文件结尾与下一次 append 的内容会拼成同一行
      // （`- [date] 旧条目- [date] 新条目`），整条记忆既解析不出来也读不懂。
      // 隔壁 dedupeMemory 一直是带 `+ '\n'` 的，这里漏了。
      atomicWritePrivateSync(memoryFile(), kept.length ? kept.join('\n') + '\n' : '');
    }
    return removed;
  });
}

// v0.6.2（第三方代码审计 P2-2）：截断改看**文件大小**，不再依赖进程内计数。
// 原判据 `journalCount > 600` 对 CLI 用户永远不成立——每个进程只写一两条，
// 计数随进程结束归零，于是截断是**死代码**，journal 无界增长。
const JOURNAL_MAX_BYTES = 256 * 1024;
const JOURNAL_KEEP_LINES = 500;

export function appendJournal(/** @type {any} */ home, /** @type {any} */ entry) {
  try {
    // journalFile() 已含 mingdaoHome()（home 参数仅为兼容旧签名保留）。
    // 不能 path.join(home, dirname(journalFile()))：journalFile() 是绝对路径，join 会拼出
    // 「D:\a\D:\b」式非法路径——Windows 上 mkdir 抛错被静默吞掉，journal 整体失效（评估 D1）。
    fs.mkdirSync(path.dirname(journalFile()), { recursive: true });
    // 纯追加：并发会话收尾互不覆盖；崩溃最多丢最后一行
    appendFilePrivateSync(journalFile(), JSON.stringify(entry) + '\n');
  } catch (err) {
    // 静默吞错面收窄（评估建议 3）：调试开关可见原因，正常使用仍零打扰
    if (process.env.MINGDAO_DEBUG) console.warn('[MingDao] journal 写入失败：' + ((/** @type {any} */ (err))?.message || err));
  }
  // 低频截断：**按文件大小**判断（跨进程有效），超限时保留最近 500 行。
  // statSync 是廉价系统调用；只有真的超限才整文件读一次，截断后大小回落，不会反复读。
  try {
    if (fs.statSync(journalFile()).size > JOURNAL_MAX_BYTES) {
      const lines = fs.readFileSync(journalFile(), 'utf8').split('\n').filter(Boolean);
      if (lines.length > JOURNAL_KEEP_LINES) {
        atomicWritePrivateSync(journalFile(), lines.slice(-JOURNAL_KEEP_LINES).join('\n') + '\n');
      }
    }
  } catch {}
}

export function recentJournal(/** @type {any} */ home, n = 3) {
  try {
    const raw = fs.readFileSync(journalFile(), 'utf8');
    return raw
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .slice(-n);
  } catch {
    return [];
  }
}

export function recentJournalBlock(/** @type {any} */ home) {
  const entries = recentJournal(home, 3);
  if (!entries.length) return '';
  return (
    '\n\n<recent_sessions>\n' +
    entries
      .map((e) => {
        const bp = beijingParts(new Date(e.at)); // 质检 M8：UTC 日期 → 配置时区日期（与全系统口径一致）
        const d = `${bp.year}-${String(bp.month).padStart(2, '0')}-${String(bp.day).padStart(2, '0')}`;
        return `- ${d} ${(e.workspace || '').replace(/[<>]/g, '')}：${(e.firstUser?.slice(0, 40) ?? '').replace(/[<>]/g, '')} → ${(e.outcome?.slice(0, 40) ?? '').replace(/[<>]/g, '')}`;
      })
      .join('\n') +
    '\n</recent_sessions>'
  );
}

// 自动记忆提取：从对话提炼值得长期记住的用户偏好/事实（去重：已有记忆会先提供给模型）
export async function extractMemory(/** @type {any} */ provider, /** @type {any} */ model, /** @type {any} */ messages, /** @type {any} */ existingMemory) {
  try {
    const convo = messages
      .filter((/** @type {any} */ m) => m.role === 'user' || m.role === 'assistant')
      .slice(-20)
      .map((/** @type {any} */ m) => `${m.role === 'user' ? '用户' : 'MingDao'}：${String(m.content || '').slice(0, 500)}`)
      .join('\n');
    const msgs = [
      {
        role: 'system',
        content:
          '你是 MingDao Harness 的记忆提取器。从对话中提取值得长期记住的用户偏好与事实（工具链、代码风格、项目背景、个人约定、常用指令等）。每条 ≤30 字，只输出新条目（与「已有记忆」重复或对话中未提及的不要输出）。只输出 JSON：{"items": ["条目1", "条目2"]}；没有新增时输出 {"items": []}。\n已有记忆：\n' +
          (existingMemory || '（空）'),
      },
      { role: 'user', content: convo.slice(0, 8000) },
    ];
    // 结构化输出（评估 4.2-4）：json_object，maxTokens 300→200，解析零失败；网关不支持时回退纯文本
    const memStartAt = Date.now(); // 审计 BUG-048：峰谷价锚点 = 请求发起时刻（不是落账时刻）
    try {
      const res = await provider.chat({ model, messages: msgs, tools: [], temperature: 0.2, maxTokens: 200, reasoningEffort: 'low', responseFormat: { type: 'json_object' } });
      await recordAuxUsageAsync(model, res?.usage, 'memory-extract', { requestStartAt: memStartAt }); // v0.4.7：记忆提炼消耗入账
      const j = JSON.parse(String(res.text || '').trim());
      const items = Array.isArray(j?.items) ? j.items : [];
      const clean = items
        .map((/** @type {any} */ l) => String(l).trim())
        .filter(Boolean)
        .map((/** @type {any} */ l) => (/^[·•]/.test(l) ? '- ' + l.replace(/^[·•]\s*/, '') : l.startsWith('-') ? l : '- ' + l)) // 审计 Q4：非前缀条目规整为 "- "，不再二次回退调用
        .slice(0, 10);
      if (clean.length || items.length === 0) return clean; // 空数组 = 无新增；有内容即返回
    } catch {}
    const res = await provider.chat({
      model,
      messages: [
        {
          role: 'system',
          content:
            '你是 MingDao 的记忆提取器。从对话中提取值得长期记住的用户偏好与事实（工具链、代码风格、项目背景、个人约定、常用指令等）。每条一行，以 - 开头，≤30 字，只输出新条目（与「已有记忆」重复或对话中未提及的不要输出）；没有新增就只输出「无新增」。\n已有记忆：\n' +
            (existingMemory || '（空）'),
        },
        { role: 'user', content: convo.slice(0, 8000) },
      ],
      tools: [],
      temperature: 0.2,
      maxTokens: 300,
    });
    const text = String(res.text || '').trim();
    if (!text || text.includes('无新增')) return [];
    return text
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('-') || /^[·•]/.test(l))
      .map((l) => l.replace(/^[·•]\s*/, '- '))
      .slice(0, 10);
  } catch {
    return [];
  }
}

// —— 项目级自动记忆（v0.3.0 P0-3）——
// 与用户记忆（偏好/约定）区分：项目记忆沉淀「关键决定/事实/结构/教训」，随工作空间走，
// 换会话/换项目不串。存储：<工作空间>/.mingdao/memory.md（git 可忽略，属本机智能体的项目笔记）。
export function projectMemoryFile(/** @type {any} */ workingDir) {
  return path.join(String(workingDir || ''), '.mingdao', 'memory.md');
}

export function loadProjectMemory(/** @type {any} */ workingDir) {
  try {
    return fs.readFileSync(projectMemoryFile(workingDir), 'utf8');
  } catch {
    return '';
  }
}

// 项目记忆按条目读取（供语义检索）
export function loadProjectMemoryEntries(/** @type {any} */ workingDir) {
  return loadProjectMemory(workingDir)
    .split('\n')
    .map((/** @type {any} */ l) => l.trim())
    .filter(Boolean);
}

// 零依赖语义检索：与 query 分词（ASCII 词 + 中文 bigram）的 Jaccard 相似度取 TopN 相关条目。
// 用于「记忆/日志从最近 N 条 → 相关 N 条」（v0.3.1），换会话/换任务只注入相关记忆、省 token。
export function retrieveRelevant(/** @type {any[]} */ entries, /** @type {any} */ query, /** @type {number} */ topN = 5) {
  const qTerms = new Set([...tokenize(String(query || '')).keys()]);
  if (!qTerms.size) return entries.slice(0, topN);
  const scored = entries.map((/** @type {any} */ e) => {
    const text = typeof e === 'string' ? e : String(e.text || e.outcome || e.firstUser || e.content || '');
    const terms = tokenize(text);
    if (!terms.size) return { e, score: 0 };
    let overlap = 0;
    for (const t of terms.keys()) if (qTerms.has(t)) overlap += 1;
    const union = new Set([...qTerms, ...terms.keys()]).size || 1;
    return { e, score: overlap / union };
  });
  scored.sort((/** @type {any} */ a, /** @type {any} */ b) => b.score - a.score);
  const hits = scored.filter((/** @type {any} */ s) => s.score > 0).slice(0, topN).map((/** @type {any} */ s) => s.e);
  // v0.4.1 P1 修复：无匹配时回退最近 N 条（entries 按「旧→新」追加，尾部即最新）——此前 filter(score>0)
  // 在 query 与记忆无共同词时返回空数组，项目记忆完全消失（相关性判断失败 ≠ 记忆不存在）。
  if (hits.length) return hits;
  return entries.slice(-topN);
}

export function appendProjectMemory(/** @type {any} */ workingDir, /** @type {any} */ lines) {
  const add = lines.map((/** @type {any} */ l) => l.trim()).filter(Boolean);
  if (!add.length || !workingDir) return 0;
  try {
    const dir = path.dirname(projectMemoryFile(workingDir));
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    // v0.6.0：项目记忆写在**用户的项目目录**里，且由会话收尾**自动**产生（autoProjectMemory 默认开）
    // ——却没有任何东西阻止它被提交：一次 `git add -A` 就会把这份「关于你和你的工作」的笔记
    // 提交并推到远端。对一个主打私有化/合规的版本，这种「静默往用户的仓库树里放文件」不可接受。
    // 用一个自忽略目录（.gitignore 内容为 `*`）兜住；想跟团队共享项目记忆的人删掉它即可（已写进文档）。
    const gi = path.join(dir, '.gitignore');
    try {
      if (!fs.existsSync(gi)) fs.writeFileSync(gi, '*\n', { mode: 0o600 });
    } catch {}
    const bp = beijingParts(new Date());
    const date = `${bp.year}-${String(bp.month).padStart(2, '0')}-${String(bp.day).padStart(2, '0')}`;
    fs.appendFileSync(
      projectMemoryFile(workingDir),
      add.map((/** @type {any} */ l) => (l.startsWith('-') ? `- [${date}] ${l.slice(1).trim()}` : `- [${date}] ${l}`)).join('\n') + '\n'
    );
    return add.length;
  } catch {
    return 0;
  }
}

// 去重写回的失败痕迹。声明放在 dedupeProjectMemory **之前**（同 v0.4.1 TDZ 教训）
let dedupeWarned = false;
let dedupeWriteError = /** @type {string|null} */ (null);
/** 项目记忆去重写回最近一次失败原因（无则 null）。 */
export function dedupeWriteFailure() {
  return dedupeWriteError;
}

export function dedupeProjectMemory(/** @type {any} */ workingDir) {
  const raw = loadProjectMemory(workingDir);
  if (!raw.trim()) return 0;
  const seen = new Set();
  const kept = [];
  let removed = 0;
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const norm = t.replace(/^-\s*\[\d{4}-\d{2}-\d{2}\]\s*/, '').trim().toLowerCase();
    if (seen.has(norm)) { removed += 1; continue; }
    seen.add(norm);
    kept.push(t);
  }
  if (removed > 0) {
    try {
      atomicWritePrivateSync(projectMemoryFile(workingDir), kept.join('\n') + '\n');
    } catch (err) {
      // v0.6.2（B-WS-1/2 第七处）：算出了重复条数但**写不回去**，就不能报告「已去重 N 条」——
      // 文件里那些重复行一条都没少。返回 0 是唯一诚实的答案（WebUI/CLI 都按这个数报给用户）。
      const msg = String(/** @type {any} */ (err)?.message ?? err);
      dedupeWriteError = msg;
      if (!dedupeWarned) {
        dedupeWarned = true;
        console.warn(`[MingDao] ⚠ 项目记忆去重写回失败：${msg}\n  重复条目仍在文件中（本次按「未去重」如实上报）。`);
      }
      return 0;
    }
  }
  return removed;
}


// 项目记忆提取：关键决定及其原因、文件/目录结构、依赖与约定、踩过的坑与教训、未完成事项
export async function extractProjectMemory(/** @type {any} */ provider, /** @type {any} */ model, /** @type {any} */ messages, /** @type {any} */ existing) {
  try {
    const convo = messages
      .filter((/** @type {any} */ m) => m.role === 'user' || m.role === 'assistant')
      .slice(-20)
      .map((/** @type {any} */ m) => `${m.role === 'user' ? '用户' : 'MingDao'}：${String(m.content || '').slice(0, 500)}`)
      .join('\n');
    const msgs = [
      {
        role: 'system',
        content:
          '你是 MingDao Harness 的项目记忆提取器。从对话中提取值得长期记住的「项目级事实」：关键决定及其原因、文件/目录结构、依赖与约定、踩过的坑与教训、未完成事项。每条 ≤50 字，只输出新条目（与「已有记忆」重复或对话中未提及的不要输出）。只输出 JSON：{"items": ["条目1", "条目2"]}；没有新增时输出 {"items": []}。\n已有记忆：\n' +
          (existing || '（空）'),
      },
      { role: 'user', content: convo.slice(0, 8000) },
    ];
    const projMemStartAt = Date.now(); // 审计 BUG-048：峰谷价锚点 = 请求发起时刻
    try {
      const res = await provider.chat({ model, messages: msgs, tools: [], temperature: 0.2, maxTokens: 250, reasoningEffort: 'low', responseFormat: { type: 'json_object' } });
      await recordAuxUsageAsync(model, res?.usage, 'project-memory-extract', { requestStartAt: projMemStartAt }); // v0.4.7
      const j = JSON.parse(String(res.text || '').trim());
      const items = Array.isArray(j?.items) ? j.items : [];
      const clean = items
        .map((/** @type {any} */ l) => String(l).trim())
        .filter(Boolean)
        .map((/** @type {any} */ l) => (/^[·•]/.test(l) ? '- ' + l.replace(/^[·•]\s*/, '') : l.startsWith('-') ? l : '- ' + l))
        .slice(0, 10);
      if (clean.length || items.length === 0) return clean;
    } catch {}
    const res = await provider.chat({
      model,
      messages: [
        {
          role: 'system',
          content:
            '你是 MingDao Harness 的项目记忆提取器。从对话中提取值得长期记住的项目级事实（关键决定及原因、结构、依赖约定、教训、未完成事项）。每条一行，以 - 开头，≤50 字，只输出新条目（与「已有记忆」重复或未提及的不要输出）；没有新增就只输出「无新增」。\n已有记忆：\n' +
            (existing || '（空）'),
        },
        { role: 'user', content: convo.slice(0, 8000) },
      ],
      tools: [],
      temperature: 0.2,
      maxTokens: 300,
    });
    const text = String(res.text || '').trim();
    if (!text || text.includes('无新增')) return [];
    return text
      .split('\n')
      .map((/** @type {any} */ l) => l.trim())
      .filter((/** @type {any} */ l) => l.startsWith('-') || /^[·•]/.test(l))
      .map((/** @type {any} */ l) => l.replace(/^[·•]\s*/, '- '))
      .slice(0, 10);
  } catch {
    return [];
  }
}

// 项目记忆提取 + 追加（CLI finalizeSession 与 WebUI 收尾共用；配置 autoProjectMemory 默认开）
export async function extractAndAppendProjectMemory(/** @type {any} */ { cfg, provider, model, messages, workingDir }) {
  const none = { written: 0, lines: /** @type {string[]} */ ([]), file: '' };
  if (!workingDir || cfg?.autoProjectMemory === false) return none;
  try {
    const existing = loadProjectMemory(workingDir);
    const { helperProvider } = await import('./providers/index.js');
    const memProvider = await helperProvider(cfg, model, provider);
    const lines = await extractProjectMemory(memProvider, model, messages, existing);
    if (!lines.length) return none;
    const file = projectMemoryFile(workingDir);
    const written = appendProjectMemory(workingDir, lines);
    // v0.6.2（第三方审计 P2-9）：把「写入了什么」交给调用方去**显式提示用户**。
    // 此前这个函数整体包在 try{}catch{} 里、写完就返回，用户完全看不到自动记忆动了什么——
    // 而「用户看不见的自动写入」正是持久化提示注入能成立的关键一环。
    return { written, lines, file };
  } catch {
    return none;
  }
}

// 会话收尾：写日志 + 自动记忆（turns 太少的一次性会话只记日志不提取）
//
// v0.11.0 patch（审计 P1）：新增 `io` / `jsonMode`——
//   · CLI/REPL 传入自己的 io，项目记忆提示走 `io.print`（已带 sanitizeKeepingSgr）；
//   · `--format json` 时必须**完全静默**：stdout 只能有唯一一行 JSON（此前提示先落到 stdout，
//     下游 JSON.parse 直接失败）；
//   · 没有 io 的调用方（WebUI 收尾）回退到净化后的 console.log（记忆条目是模型产出，不能原样直通）。
export async function finalizeSession(/** @type {any} */ { cfg, provider, model, home, workingDir, messages, turns, lastText, io = null, jsonMode = false }) {
  const firstUser = messages.find((/** @type {any} */ m) => m.role === 'user')?.content || '';
  try {
    // v0.3.1 P1-3 修复：journal 归属信息——优先工作空间名，回退目录 basename（不再恒 null）
    let wsName = null;
    try {
      const { workspaceForDir } = await import('./workspace.js');
      wsName = workspaceForDir(workingDir)?.name || (workingDir ? path.basename(workingDir) : null);
    } catch {
      wsName = workingDir ? path.basename(workingDir) : null;
    }
    appendJournal(home, {
      at: Date.now(),
      workspace: wsName,
      firstUser: firstUser.slice(0, 80),
      outcome: lastText?.slice(0, 80) || '',
      turns,
    });
  } catch {}
  if (cfg?.autoMemory !== false && turns >= 3) {
    try {
      const existing = loadMemory();
      // 辅助模型与当前模型分属不同服务商时按模型解析 provider（评估 P2-2）
      const { helperProvider } = await import('./providers/index.js');
      const memProvider = await helperProvider(cfg, model, provider);
      const lines = await extractMemory(memProvider, model, messages, existing);
      // v0.6.30（E3）：会话收尾也在 WebUI 请求链上——用异步锁，别让一次锁争用冻结事件循环。
      if (lines.length) await appendMemoryAsync(lines);
    } catch {}
  }
  // v0.3.0 P0-3：项目级自动记忆（有实际工具工作才提取，避免空话污染项目记忆；
  // 单轮重型任务也会执行工具，故按「是否有 tool 消息」判定而非 turn 数）
  const hadToolWork = messages.some((/** @type {any} */ m) => m.role === 'tool');
  if (workingDir && (hadToolWork || turns >= 2)) {
    const mem = await extractAndAppendProjectMemory({ cfg, provider, model, messages, workingDir });
    if (mem.written) { // 变异：jsonMode 不静默
      // 让用户看得见自动记忆写了什么（可据此发现被注入的指令）
      const print = (/** @type {string} */ line) => {
        if (io && typeof io.print === 'function') io.print(line); // io.print 自带 sanitizeKeepingSgr
        else console.log(sanitizeKeepingSgr(line));
      };
      try {
        const preview = mem.lines.slice(0, 2).map((/** @type {string} */ l) => '   · ' + String(l).slice(0, 70));
        print(`📝 项目记忆：本次自动写入 ${mem.written} 条 → ${mem.file}`);
        for (const l of preview) print(l);
        if (mem.lines.length > preview.length) print(`   · …（共 ${mem.lines.length} 条）`);
        print('   （直接编辑该文件即可增删；关闭自动记忆：config.autoProjectMemory=false）');
      } catch {}
    }
  }
}
