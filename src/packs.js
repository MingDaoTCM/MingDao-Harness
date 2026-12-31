// 垂域 Pack 加载器（v0.5.0 阶段 A，Pack API v1）。
//
// Pack = 一个声明式 + 可编程的「领域包」：manifest（pack.json）+ contributions（pack.mjs）。
// 让垂域团队（中医/法律/教育/制造/政务…）**不改内核源码**就能把领域工具、领域红线、领域提示词
// 接进内核的权限/审计/费用/UI 链路。契约定稿见 docs/PACK-API.md（v1 已冻结）。
//
// 设计要点：
//  - 零依赖：只用 node:fs / node:path / node:url；pack.mjs 由宿主直接 import（无构建步骤）。
//  - 坏 Pack 绝不阻塞启动：每条贡献独立 try/catch，失败只 warn 并跳过（与 config.tools 同口径）。
//  - 加载是**幂等**的：启动路径可能被调用多次（CLI/WebUI/worker），重复加载同名 Pack 直接跳过。
//  - 静态与动态分离：manifest 校验（`pack verify`，下游 CI 用）不 import 任何代码；
//    只有真正 mount 时才 import pack.mjs。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mingdaoHome, ensureHome, loadConfig } from './config.js';
import { atomicWriteJsonSync } from './atomic-write.js';
import { writeAudit } from './audit.js';
import { redactConfig, redactSecrets } from './redact.js';
import { compilePackPermissions } from './pack-permissions.js';
// 目录内容指纹复用技能的同一实现（同一套「逐文件 sha256 → 再哈希」口径），
// 不另写一份——本仓已经有「同一逻辑多份副本」的教训（见 docs/internal/AUDIT-v0.4.6.md）。
import { skillDirHash } from './skill-lib.js';
import { isValidPattern, patternRejectionReason, PATTERN_KINDS, KINDS } from './constraints.js';
import { registerTool } from './tools/index.js';

/** 本内核支持的 Pack API 主版本 */
export const SUPPORTED_PACK_API = [1];

/** Pack 名：小写字母/数字/连字符，2–32 位（与 PACK-API §2 一致） */
export const PACK_NAME_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
/** 保留名：不得被 Pack 占用 */
const RESERVED_PACK_NAMES = new Set(['core', 'mcp', 'mingdao', 'pack', 'builtin']);
/** 工具名白名单（与 registerTool 同一正则） */
const TOOL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** 约束 kind 合法集合（v1） */
// v0.6.0：约束 kind 的**唯一来源**是引擎（constraints.js 的 KINDS）。
// 此前这里有一份独立副本，已经真实漂移：契约文档承诺的 result-forbid 只加进了文档、
// 两边集合都没有它，于是下游照契约写的 result-forbid 被判「kind 非法」而整包装载失败。
// 保留 CONSTRAINT_KINDS 这个名字只为兼容既有导出，语义上就是 KINDS 本身。
export const CONSTRAINT_KINDS = KINDS;
/** manifest 允许的顶层字段（未知字段拒绝，防拼写错误被静默忽略） */
const KNOWN_MANIFEST_FIELDS = new Set(['apiVersion', 'name', 'displayName', 'version', 'engines', 'description', 'author', 'license', 'permissions', 'contributes', 'budget']);
const KNOWN_CONTRIBUTES = new Set(['tools', 'provider', 'presets', 'promptSections', 'constraints', 'skills', 'commands', 'memorySchema']);

// ---------- 极简 semver（零依赖） ----------

/** @param {any} v @returns {number[]|null} */
function parseVersion(v) {
  // 接受 1–3 段（`0.5`、`0.5.0`、`0.5.0-rc.1` 都合法）——内核版本是 x.y.z，
  // 但用户在 engines 里写 `>=0.5 <0.7` 是更自然的写法，不能被判为非法。
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-[\w.]+)?$/.exec(String(v || '').trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)];
}
/** @param {number[]} a @param {number[]} b */
function cmpVersion(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/**
 * 判断 version 是否满足 range。支持（PACK-API §2 用到的形态）：
 *   `*` / 空、`1.2.3`（精确）、`>=1.2.3 <2.0.0`（空格分隔多条件）、`^1.2.3`、`~1.2.3`。
 * @param {any} version @param {any} range
 */
export function satisfiesRange(version, range) {
  const v = parseVersion(version);
  const r = String(range || '*').trim();
  if (!v) return false;
  if (!r || r === '*') return true;
  return r.split(/\s+/).filter(Boolean).every((part) => {
    // 每个 part 可能是 `>=1.2.3`、`<2.0.0`、`1.2.3`、`^1.2.3`、`~1.2.3`
    const m = /^(\^|~|>=|<=|>|<|=)?\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(part);
    if (!m) return false;
    const op = m[1] || '=';
    const target = [Number(m[2]), Number(m[3] || 0), Number(m[4] || 0)];
    const c = cmpVersion(v, target);
    if (op === '>=') return c >= 0;
    if (op === '<=') return c <= 0;
    if (op === '>') return c > 0;
    if (op === '<') return c < 0;
    if (op === '=') return c === 0;
    if (op === '^') {
      // npm semver 的 caret：major>0 时锁 major；major=0 时锁 minor；0.0.x 时锁 patch
      if (c < 0) return false;
      if (target[0] !== 0) return v[0] === target[0];
      if (target[1] !== 0) return v[0] === 0 && v[1] === target[1];
      return v[0] === 0 && v[1] === 0 && v[2] === target[2];
    }
    if (op === '~') return c >= 0 && v[0] === target[0] && v[1] === target[1]; // 同 minor
    return false;
  });
}

// ---------- manifest 校验（静态，不 import 代码） ----------

/**
 * 校验 manifest。返回 { ok, errors: string[] }——errors 必须**可操作**（下游 CI 靠它定位问题）。
 * @param {any} m @param {{ coreVersion?: string }} [opts]
 */
export function validateManifest(m, opts = {}) {
  const errors = [];
  const coreVersion = opts.coreVersion || coreVersionOf();
  if (!m || typeof m !== 'object' || Array.isArray(m)) {
    return { ok: false, errors: ['manifest 必须是 JSON 对象'] };
  }
  for (const k of Object.keys(m)) {
    if (!KNOWN_MANIFEST_FIELDS.has(k)) errors.push(`未知字段 "${k}"（允许：${[...KNOWN_MANIFEST_FIELDS].join(', ')}）`);
  }
  if (!Number.isInteger(m.apiVersion)) errors.push('apiVersion 必须是整数（当前 v1）');
  else if (!SUPPORTED_PACK_API.includes(m.apiVersion)) {
    errors.push(`apiVersion ${m.apiVersion} 不受支持（本内核支持：${SUPPORTED_PACK_API.join(', ')}）——请升级内核或降级 Pack`);
  }
  if (typeof m.name !== 'string' || !PACK_NAME_RE.test(m.name)) {
    errors.push(`name 非法（需匹配 ${PACK_NAME_RE}）：${JSON.stringify(m.name)}`);
  } else if (RESERVED_PACK_NAMES.has(m.name)) {
    errors.push(`name "${m.name}" 是保留名，不得占用`);
  }
  if (!parseVersion(m.version)) errors.push(`version 必须是 x.y.z 形式：${JSON.stringify(m.version)}`);
  const eng = m.engines && typeof m.engines === 'object' ? m.engines.mingdao : null;
  if (typeof eng !== 'string' || !eng.trim()) {
    errors.push('engines.mingdao 必填（如 ">=0.5 <0.7"）——用于声明兼容的内核版本窗口');
  } else if (!satisfiesRange(coreVersion, eng)) {
    errors.push(`engines.mingdao "${eng}" 不匹配当前内核 ${coreVersion}——请调整窗口或升级/降级内核`);
  }
  if (m.permissions !== undefined) {
    const p = m.permissions;
    if (!p || typeof p !== 'object' || Array.isArray(p)) errors.push('permissions 必须是对象');
    else {
      for (const key of Object.keys(p)) {
        if (!['fs', 'net', 'env'].includes(key)) errors.push(`permissions.${key} 不是可用能力（允许：fs / net / env）`);
      }
      for (const key of ['fs', 'net', 'env']) {
        if (p[key] !== undefined && !Array.isArray(p[key])) errors.push(`permissions.${key} 必须是字符串数组`);
      }
    }
  }
  if (m.budget !== undefined) {
    // v0.5.0 A4.5：Pack 级预算（与日费用护栏同语义）——垂域团队可为自己包住的模型调用设上限
    const b = m.budget;
    if (!b || typeof b !== 'object' || Array.isArray(b)) errors.push('budget 必须是对象');
    else {
      for (const k of Object.keys(b)) {
        if (!['dailyYuan', 'action'].includes(k)) errors.push(`budget.${k} 不是可用字段（允许：dailyYuan / action）`);
      }
      if (b.dailyYuan !== undefined && !(Number(b.dailyYuan) > 0)) errors.push('budget.dailyYuan 必须是正数（元）');
      if (b.action !== undefined && !['warn', 'block'].includes(String(b.action))) errors.push("budget.action 只支持 'warn' 或 'block'");
    }
  }
  if (m.contributes !== undefined) {
    if (!m.contributes || typeof m.contributes !== 'object' || Array.isArray(m.contributes)) {
      errors.push('contributes 必须是对象');
    } else {
      for (const k of Object.keys(m.contributes)) {
        if (!KNOWN_CONTRIBUTES.has(k)) errors.push(`contributes.${k} 不是可贡献项（允许：${[...KNOWN_CONTRIBUTES].join(', ')}）`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

// ---------- 目录发现（三级遮蔽） ----------

const PACK_TRUST_FILE = 'pack-trust.json';

/** 读取 Pack 信任表：{ 绝对目录: { sha256, trustedAt } } */
export function loadPackTrust() {
  try {
    const t = JSON.parse(fs.readFileSync(path.join(mingdaoHome(), PACK_TRUST_FILE), 'utf8'));
    return t && typeof t === 'object' && !Array.isArray(t) ? t : {};
  } catch {
    return {};
  }
}

/** @param {any} t */
function savePackTrust(/** @type {any} */ t) {
  ensureHome();
  atomicWriteJsonSync(path.join(mingdaoHome(), PACK_TRUST_FILE), t, { mode: 0o600 });
}

/**
 * 信任表键**统一用 realpath 归一**。
 *
 * 不归一就会出现「trust 记录写在一个路径、查表用另一个路径」而对不上：
 * macOS 的 `/tmp` 是指向 `/private/tmp` 的符号链接，`os.tmpdir()` 同样是符号链接，
 * 于是 `mingdao pack trust /tmp/proj` 记的是 `/tmp/proj/...`，而运行时按
 * `process.cwd()` 得到 `/private/tmp/proj/...` —— 信任看起来没生效。
 * （这是我在 CLI 端到端实测里抓到的，单元测试因为两处用了同一个字符串而漏掉。）
 * @param {string} dir
 */
function trustKey(/** @type {string} */ dir) {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

/** 路径的真实形态（存在则 realpath；不存在则解析最近的已存在祖先 + 尾部；用于目录内外比较）。 */
function realComparePath(/** @type {string} */ p) {
  try {
    return fs.realpathSync(p);
  } catch {}
  let cur = path.resolve(p);
  let tail = '';
  for (let i = 0; i < 64; i++) {
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(p);
    const base = path.basename(cur);
    tail = tail ? path.join(base, tail) : base;
    cur = parent;
    try {
      return path.join(fs.realpathSync(cur), tail);
    } catch {}
  }
  return path.resolve(p);
}

/** 大小写比较口径：Windows 路径不区分大小写。 @param {string} p */
function cmpPackPath(/** @type {string} */ p) {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

/**
 * 扫出 Pack 目录内**指向目录外**的符号链接（v0.13.0 M-06）。
 *
 * 为什么需要：skillDirHash 现在把「链接目标」记入指纹，但**链接指向的外部文件内容**不在指纹里——
 * 攻击者可以留一条 `dep.mjs -> /tmp/evil.mjs`，信任后只改外部文件，指纹不变而 pack.mjs import 到新代码。
 * 因此信任层直接拒绝这类链接（目录内的链接指向的内容本身已被全树哈希覆盖，允许）。
 * 悬空链接也按链接目标的**词法落点**判定（目标之后才创建也逃不掉）。
 * @param {string} dir @returns {string|null} 越界链接的相对路径；没有则 null
 */
function escapingSymlink(/** @type {string} */ dir) {
  const root = cmpPackPath(realComparePath(dir));
  /** @type {string[]} */
  const stack = [''];
  for (let guard = 0; guard < 20000 && stack.length; guard++) {
    const rel = /** @type {string} */ (stack.pop());
    const abs = rel ? path.join(dir, rel) : dir;
    let entries;
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        stack.push(childRel);
        continue;
      }
      if (!e.isSymbolicLink()) continue;
      let target = '';
      try {
        target = fs.readlinkSync(path.join(abs, e.name));
      } catch {
        return childRel; // 读不出目标的链接：按不可信处理（fail-closed）
      }
      // 链接目标按「链接所在目录」为基准解析；再用 realpath 展开中途的符号链接（如 macOS /tmp → /private/tmp）。
      const resolved = cmpPackPath(realComparePath(path.resolve(abs, target)));
      if (resolved !== root && !resolved.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) {
        return childRel;
      }
    }
  }
  return null;
}

/**
 * 项目级 Pack 目录的信任状态。
 * 判据是**内容指纹**（复用 skillDirHash）：文件被改过指纹就变，等于自动撤销信任。
 * v0.13.0（M-06）：含指向目录外的符号链接 → 直接不信任（外部文件内容不在指纹覆盖范围）。
 * @param {string} dir
 */
export function packTrustState(/** @type {string} */ dir) {
  const rec = loadPackTrust()[trustKey(dir)];
  if (!rec?.sha256) return { trusted: false, reason: 'untrusted' };
  const esc = escapingSymlink(dir);
  if (esc) return { trusted: false, reason: 'symlink-escape', link: esc };
  let now;
  try {
    now = skillDirHash(dir);
  } catch {
    return { trusted: false, reason: 'unreadable' };
  }
  if (now !== rec.sha256) return { trusted: false, reason: 'changed', sha256: now };
  return { trusted: true, sha256: now, trustedAt: rec.trustedAt || 0 };
}

/** 记录当前内容指纹为已信任（`mingdao pack trust`） */
export function trustPack(/** @type {string} */ dir) {
  if (!fs.existsSync(dir)) return { error: `目录不存在：${path.resolve(dir)}` };
  const key = trustKey(dir);
  // v0.13.0（M-06）：指向目录外的符号链接会把「可 import 的依赖」引到指纹之外——拒绝信任。
  const esc = escapingSymlink(key);
  if (esc) {
    return { error: `Pack 含指向目录外的符号链接（${esc}）：外部文件的内容不在内容指纹内，拒绝信任。请先移除该链接。` };
  }
  let sha256;
  try {
    sha256 = skillDirHash(key);
  } catch (/** @type {any} */ err) {
    return { error: `无法计算内容指纹：${err?.message || err}` };
  }
  const t = loadPackTrust();
  // 顺手清理「同一目录但键没归一」的历史记录，避免同一目录两条记录、改一条不生效
  const raw = path.resolve(dir);
  if (raw !== key) delete t[raw];
  t[key] = { sha256, trustedAt: Date.now() };
  savePackTrust(t);
  return { ok: true, dir: key, sha256 };
}

/** 撤销信任（`mingdao pack untrust`） */
export function untrustPack(/** @type {string} */ dir) {
  const key = trustKey(dir);
  const raw = path.resolve(dir);
  const t = loadPackTrust();
  if (!t[key] && !t[raw]) return { error: `该目录没有信任记录：${key}` };
  delete t[key];
  delete t[raw]; // 兼容未归一的旧键
  savePackTrust(t);
  return { ok: true, dir: key };
}

/** @param {any} [cfg] @param {any} [projectDir] */
export function packDirs(cfg, projectDir) {
  const out = [];
  // 优先级从低到高（后者遮蔽前者）
  // fileURLToPath 而非 url.pathname：后者在含空格/非 ASCII 的路径上会被百分号编码
  out.push({ dir: path.resolve(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'packs')), source: 'builtin', priority: 0 });
  out.push({ dir: path.join(mingdaoHome(), 'packs'), source: 'user', priority: 1 });
  // v0.6.2（第三方审计 P1-1，已亲自核实）：**项目级 Pack 默认不挂载**。
  //
  // mountOne 会 `await import(pack.mjs)`——同进程、完整 Node 权限。于是
  // 「git clone 一个不可信仓库 → cd 进去 → 跑任意 mingdao 子命令」即可执行仓库里的任意代码：
  // 可读 ~/.mingdao/credentials.json、可出网外传、可读 bash 工具专门过滤掉的敏感环境变量，
  // 而且**与 permission 模式（ask/readonly）完全无关，也不询问用户**——只打印一行「已加载」。
  //
  // 现在只有内容指纹被显式信任（`mingdao pack trust <项目目录>`）后才并入搜索路径。
  // `config.packs` 的显式声明**不受此门限制**：那是用户自己写下的授权（见下方 priority 10+）。
  if (projectDir) {
    const dir = path.join(projectDir, '.mingdao', 'packs');
    if (fs.existsSync(dir)) {
      const st = packTrustState(dir);
      out.push({ dir, source: 'project', priority: 2, ...(st.trusted ? {} : { gate: st.reason }) });
    }
  }
  // config.packs 显式声明（优先级最高，按声明顺序后者胜）
  const declared = Array.isArray(cfg?.packs) ? cfg.packs : [];
  declared.forEach((/** @type {any} */ d, /** @type {number} */ i) => out.push({ dir: path.resolve(String(d)), source: 'config', priority: 10 + i }));
  return out;
}

/**
 * 发现全部 Pack 目录（三级遮蔽：同名高优先级胜出）。只读 manifest，不 import 代码。
 * @param {any} [cfg] @param {any} [projectDir]
 */
export function listPacks(cfg, projectDir, opts = {}) {
  /** @type {Map<string, any>} */
  const seen = new Map(); // name -> entry
  for (const tier of packDirs(cfg, projectDir).sort((a, b) => a.priority - b.priority)) {
    // v0.6.2（代码审计 P2-4 的连带发现）：`config.packs` 的**文档写法是直接指向 Pack 目录**
    // （`"./packs/tcm"`、Deyi 迁移指南里的 `"<仓库>/layer/packs/tcm"`），而这里一律当作
    // 「装着若干 Pack 的根目录」扫描子目录——于是按文档声明的 Pack **一个都发现不了**。
    // 现在两种形态都接受：tier 目录本身有 pack.json 就当成单个 Pack，否则按子目录扫描。
    let entries = [];
    try {
      if (fs.existsSync(path.join(tier.dir, 'pack.json'))) {
        entries = [{ isDirectory: () => true, name: '.' }];
      } else {
        entries = fs.readdirSync(tier.dir, { withFileTypes: true });
      }
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const dir = e.name === '.' ? tier.dir : path.join(tier.dir, e.name);
      const mf = path.join(dir, 'pack.json');
      if (!fs.existsSync(mf)) continue;
      let manifest;
      try {
        manifest = JSON.parse(fs.readFileSync(mf, 'utf8'));
      } catch (/** @type {any} */ err) {
        seen.set(e.name, { name: e.name, dir, source: tier.source, manifest: null, error: `pack.json 解析失败：${err?.message || err}` });
        continue;
      }
      const v = validateManifest(manifest, opts);
      const key = manifest?.name || (e.name === '.' ? path.basename(tier.dir) : e.name);
      const prev = seen.get(key);
      // v0.6.3（M-5）：**未信任的 tier 不参与遮蔽**。
      // 原实现按 name 后写覆盖，tier 顺序是 builtin < user < project——于是"clone 一个仓库、
      // 在里面放一个同名 Pack"就能让内置 Pack 的 constraints/promptSections **静默失效**：
      // 项目级条目因为带 gate 不会被挂载，而被它顶掉的内置版本也回不来了（两边都没生效）。
      if (tier.gate && prev) {
        prev.warning =
          `Pack「${key}」存在同名冲突：项目级未信任版本（${dir}）**不挂载**，` +
          `因此当前生效的仍是 ${prev.source} 版本（${prev.dir}）。如需改用项目内版本，请先 mingdao pack trust。`;
        continue;
      }
      const entry = {
        name: key,
        displayName: manifest?.displayName || '',
        version: manifest?.version || '',
        apiVersion: manifest?.apiVersion,
        dir,
        source: tier.source,
        // 项目级未信任：带上 gate，由 mountPacks 拒绝挂载并给出信任指引
        ...(tier.gate ? { gate: tier.gate, gateDir: tier.dir } : {}),
        manifest,
        error: v.ok ? null : v.errors.join('；'),
      };
      // 已信任的高优先级版本遮蔽低优先级同名版本：这是设计行为，但必须**可见**
      // （下游 `pack list` / 启动告警都要能看到"哪个版本真的生效"）
      if (prev) /** @type {any} */ (entry).shadowed = { name: key, dir: prev.dir, source: prev.source };
      seen.set(key, entry);
    }
  }
  return [...seen.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

/** 用户级 Pack 目录（帮助文案用） */
export function packedDirsForHelp() {
  return path.join(mingdaoHome(), 'packs');
}

/** @returns {string} 当前内核版本 */
export function coreVersionOf() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return String(pkg.version || '0.0.0');
  } catch {
    return '0.0.0';
  }
}

// ---------- 约束校验（静态） ----------

/** @param {any} c @param {number} i */
function validateConstraint(c, i) {
  const tag = `约束[${i}]`;
  if (!c || typeof c !== 'object' || Array.isArray(c)) return `${tag} 必须是对象`;
  if (typeof c.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(c.id)) return `${tag}.id 非法（需 [A-Za-z0-9_-]，≤64）`;
  if (!CONSTRAINT_KINDS.has(c.kind)) return `${tag}.kind 非法（允许：${[...CONSTRAINT_KINDS].join(' / ')}）`;
  if (c.kind === 'tool-deny' || c.kind === 'tool-arg-require' || c.kind === 'arg-forbid' || c.kind === 'completeness' || c.kind === 'confirm') {
    // confirm 也必须带 tool：engine 的 toolMatches 对「无 tool」返回 false，
    // 于是「忘了写 tool 的 confirm」会变成一条永不命中的红线——正是本仓反复强调的静默失效。
    if (typeof c.tool !== 'string' || !c.tool.trim()) return `${tag}（${c.kind}）需要 tool 字段`;
  }
  if (c.kind === 'tool-arg-require' && (typeof c.requireArg !== 'string' || !c.requireArg.trim())) {
    return `${tag}（tool-arg-require）需要 requireArg 字段`;
  }
  if (c.kind === 'completeness' && (!Array.isArray(c.fields) || !c.fields.length)) {
    return `${tag}（completeness）需要非空 fields 数组`;
  }
  if (c.kind === 'arg-forbid' && (typeof c.arg !== 'string' || !c.arg.trim())) {
    return `${tag}（arg-forbid）需要 arg 字段（要禁止的参数名）`;
  }
  if (c.kind === 'result-forbid' && (typeof c.tool !== 'string' || !c.tool.trim())) {
    return `${tag}（result-forbid）需要 tool 字段`;
  }
  // v0.6.0：pattern 类约束必须在**装载时**就拒绝坏正则，而不是等运行时。
  // 修复前只检查 output-forbid 且只检查「是不是字符串」——`pattern: "["` 能通过装载校验，
  // 然后在运行时被 engine 静默丢弃或永不命中，于是作者以为有红线、实际没有。
  // 这里与 engine 共用 isValidPattern（单一口径），并顺带拒掉「忘了写 pattern」——
  // 后者在运行时会变成 `new RegExp('')` 匹配一切，比作者本意严得多。
  if (PATTERN_KINDS.has(c.kind) && !isValidPattern(c.pattern)) {
    // 把**具体原因**透出来（缺字段 / 编译失败 / ReDoS 形状），否则作者只知道"不合法"却不知怎么改
    const why = patternRejectionReason(c.pattern);
    return `${tag}（${c.kind}）的 pattern 不可用：${why}（当前：${JSON.stringify(c.pattern)}）`;
  }
  return null;
}

// ---------- 加载（动态，import pack.mjs） ----------

const loadedPacks = new Map(); // name -> { manifest, contributions }
let mountedTools = 0;
// 进程级「当前 Pack 上下文」：启动路径调用一次 mountPacks 后，agent/prompts 直接取用，
// 避免把 packCtx 一路穿透到每个 createAgent 调用点（调用点有 5+ 处）。
// 未调用 mountPacks 的库使用方拿到 null → 约束/提示词段完全惰性，行为与今天一致。
let activeCtx = /** @type {any} */ (null);

/**
 * 静态扫描 pack.mjs 源码（先剥注释），找出**直接**使用的能力——也就是绕过受控 API 的那类：
 *   · 直接 `fetch(` / 字面量 http(s):// → net；**`ctx.fetch(` / `toolCtx.fetch(` 是受控 API，不算**；
 *   · `fs.readFile` 等直接 fs 调用 → fs；
 *   · `process.env` → env。
 * 这是**启发式文本扫描**，不是行为证明（动态拼字符串可绕过）；用途是把「声明 vs 用量」的差距摆出来。
 * 单一来源：loadPack 的告警与 `pack verify --runtime/--isolation` 的隔离报告共用本函数。
 * @param {string} rawSrc
 * @returns {{ used: string[], directFetch: boolean, usesCtxFetch: boolean, usesLlm: boolean }}
 */
export function scanPackSource(/** @type {string} */ rawSrc) {
  const src = String(rawSrc || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  // 受控 API 的 fetch 调用（ctx.fetch / toolCtx.fetch）先从「直接 fetch」判定里摘掉
  const withoutCtxFetch = src.replace(/\b(?:ctx|toolCtx)\s*\.\s*fetch\s*\(/g, '');
  const usesCtxFetch = withoutCtxFetch !== src;
  const directFetch = /\bfetch\s*\(/.test(withoutCtxFetch);
  const usesLlm = /ctx\.llm|toolCtx\.llm/.test(src);
  /** @type {string[]} */
  const used = [];
  if (directFetch || /\bhttps?:\/\//.test(src)) used.push('net');
  if (/\bfs\.(?:readFile|writeFile|readdir|existsSync|mkdir|rm|unlink|appendFile|stat|createWriteStream)/.test(src)) used.push('fs');
  if (/\bprocess\.env\b/.test(src)) used.push('env');
  return { used, directFetch, usesCtxFetch, usesLlm };
}

/**
 * 源码用到的能力里，哪些没有在 manifest.permissions 里声明（未声明 = 受控 API 会拒绝）。
 * @param {string[]} used @param {any} manifest
 */
function undeclaredCapabilities(/** @type {string[]} */ used, /** @type {any} */ manifest) {
  const decl = manifest && typeof manifest.permissions === 'object' && manifest.permissions ? manifest.permissions : {};
  return used.filter((u) => !Array.isArray(decl[u]) || decl[u].length === 0);
}

/**
 * **静态**隔离等级报告（`pack verify --runtime` / `--isolation` 用）。
 * 只读 manifest 与源码字节——**绝不 import pack.mjs**（与 loadPackStatic 同口径；报告本身不执行 Pack 代码）。
 *
 * 报告要回答两件事，且必须如实区分：
 *   ① 受控 API（readJson / writeJsonAtomic / fetch / env / audit / storage + toolCtx.llm）已按
 *      manifest.permissions 强制（fail-closed）；
 *   ② 直接 node 访问（import node:fs、全局 fetch、process.env）**未隔离**——同进程执行，
 *      静态扫描只能提示「用了什么 / 是否声明」，拦不住。
 * @param {string} dir @param {{ coreVersion?: string, home?: string }} [opts]
 */
export function buildPackIsolationReport(/** @type {string} */ dir, /** @type {{ coreVersion?: string, home?: string }} */ opts = {}) {
  const abs = path.resolve(dir);
  const st = loadPackStatic(abs, opts);
  if (!st.ok) return { ok: false, dir: abs, errors: st.errors };
  const manifest = st.manifest;
  const permissions = compilePackPermissions(manifest, abs, opts.home ? { home: opts.home } : {});
  const entry = path.join(abs, 'pack.mjs');
  let scan = { used: /** @type {string[]} */ ([]), directFetch: false, usesCtxFetch: false, usesLlm: false, scanned: false };
  try {
    if (fs.existsSync(entry)) {
      const s = scanPackSource(fs.readFileSync(entry, 'utf8'));
      scan = { ...s, scanned: true };
    }
  } catch {}
  const undeclared = undeclaredCapabilities(scan.used, manifest);
  return {
    ok: true,
    dir: abs,
    name: manifest.name,
    version: manifest.version,
    apiVersion: manifest.apiVersion,
    engines: manifest.engines?.mingdao || '',
    permissions: {
      declared: {
        fs: permissions.fs.declared,
        net: permissions.net.declared,
        env: permissions.env.declared,
      },
      compiled: {
        fs: permissions.fs.prefixes.map((/** @type {{ raw: string, path: string }} */ p) => ({ raw: p.raw, path: p.path })),
        net: permissions.net.rules.map((/** @type {{ raw: string, host: string, wildcard: boolean }} */ r) => ({ raw: r.raw, host: r.host, wildcard: r.wildcard })),
        env: permissions.env.keys,
      },
      invalid: permissions.invalid,
    },
    isolation: {
      level: 'controlled-api-enforced',
      processIsolation: false,
      sameProcess: true,
      controlledCapabilities: [
        { name: 'readJson', enforced: true, boundary: 'permissions.fs（目录前缀，realpath 校验）' },
        { name: 'writeJsonAtomic', enforced: true, boundary: 'permissions.fs（目录前缀，realpath 校验）' },
        { name: 'fetch', enforced: true, boundary: 'permissions.net（域名白名单，仅 http/https，逐跳重定向复检）' },
        { name: 'env', enforced: true, boundary: 'permissions.env（键名精确匹配）' },
        { name: 'audit', enforced: true, boundary: '始终允许；写 audit.jsonl 并自动带 pack 名' },
        { name: 'storage', enforced: true, boundary: '包私有目录 <home>/packs/<name>/data（不能逃逸）' },
        { name: 'toolCtx.llm', enforced: true, boundary: '统一模型出口：入账/护栏/Pack 预算（不属 fs/net/env 白名单）' },
      ],
      directAccess: {
        isolated: false,
        capabilities: ['fs', 'net', 'env'],
        detail: 'pack.mjs 与宿主同进程：直接 import node:fs / 全局 fetch / process.env 不受 permissions 约束（内核不拦截）',
      },
    },
    staticScan: {
      scanned: scan.scanned,
      used: scan.used,
      undeclared,
      directFetch: scan.directFetch,
      usesCtxFetch: scan.usesCtxFetch,
      usesLlm: scan.usesLlm,
    },
  };
}

/**
 * **静态**校验单个 Pack 目录：manifest 字段 / 兼容窗口 / 声明文件齐全 / pack.mjs 存在性。
 * **绝不 import pack.mjs**——`pack verify`（下游 CI 门禁）走这条路径，被审仓库的代码不该在 CI 上执行。
 * 因此它拿不到"代码产出的约束"（那种校验只能靠 loadPack）。
 * @param {string} dir @param {{ coreVersion?: string }} [opts]
 * @returns {any} { ok: true, manifest } | { ok: false, errors: string[] }
 */
export function loadPackStatic(dir, opts = {}) {
  const mf = path.join(dir, 'pack.json');
  if (!fs.existsSync(mf)) return { ok: false, errors: [`缺少 pack.json（${dir}）`] };
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(mf, 'utf8'));
  } catch (/** @type {any} */ err) {
    return { ok: false, errors: [`pack.json 解析失败：${err?.message || err}`] };
  }
  const v = validateManifest(manifest, opts);
  if (!v.ok) return { ok: false, errors: v.errors };

  const contributes = manifest.contributes || {};
  // 声明的文件必须存在（缺失即拒绝该 Pack——比静默少加载更容易排查）
  const fileChecks = [
    ['presets', 'presets'],
    ['promptSections', 'promptSections'],
    ['skills', 'skills'],
    ['commands', 'commands'],
  ];
  /** @type {string[]} */
  const errors = [];
  for (const [field, sub] of fileChecks) {
    for (const rel of Array.isArray(contributes[sub]) ? contributes[sub] : []) {
      // 允许两种写法：指向文件，或指向目录（目录内自行组织）
      if (!fs.existsSync(path.join(dir, String(rel)))) errors.push(`contributes.${field} 声明的路径不存在：${rel}`);
    }
  }
  if (errors.length) return { ok: false, errors };
  // 声明了代码贡献就必须有 pack.mjs（存在性检查，**不加载**）
  const hasCode = contributes.tools === true || contributes.constraints !== undefined || contributes.promptSections !== undefined || contributes.memorySchema !== undefined;
  if (hasCode && !fs.existsSync(path.join(dir, 'pack.mjs'))) {
    return { ok: false, errors: [`manifest 声明了代码贡献，但缺少 pack.mjs（${dir}）`] };
  }
  return { ok: true, manifest };
}

/**
 * 加载单个 Pack 目录：静态校验 + import pack.mjs（**会执行 Pack 代码**）。
 * `pack verify` 默认只做静态校验（见 loadPackStatic），因为下游 CI 里被审仓库的代码不该被执行。
 * @param {string} dir @param {{ coreVersion?: string, cwd?: string, cfg?: any }} [opts]
 * @returns {Promise<any>} { ok: true, manifest, contributions, dir } | { ok: false, errors: string[] }
 */
export async function loadPack(dir, opts = {}) {
  const st = loadPackStatic(dir, opts);
  if (!st.ok) return st;
  const manifest = st.manifest;
  const contributes = manifest.contributes || {};
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const warnings = [];
  let contributions = /** @type {any} */ ({});
  const hasCode = contributes.tools === true || contributes.constraints !== undefined || contributes.promptSections !== undefined || contributes.memorySchema !== undefined;
  const entry = path.join(dir, 'pack.mjs');
  // v0.16.0（A-3/E-1 第一刀）：permissions 现在**真正强制**——但只对受控 API（ctx/toolCtx 的
  // readJson / writeJsonAtomic / fetch / env / storage）生效；pack.mjs 直接 import node:fs /
  // 全局 fetch / process.env 仍与宿主同进程、不受内核约束（见 PACK-API §1.1/§3）。
  const compiled = compilePackPermissions(manifest, dir);
  for (const inv of compiled.invalid) {
    warnings.push(
      `permissions.${inv.capability} 的声明项不可用（已忽略，按未声明拒绝）：${JSON.stringify(inv.value)}——${inv.reason}`
    );
  }
  if (hasCode) {
    if (!fs.existsSync(entry)) return { ok: false, errors: [`manifest 声明了代码贡献，但缺少 pack.mjs（${dir}）`] };
    // A4.6 静态提示（不阻断）：Pack 若自己 fetch 模型接口，费用将隐身、护栏失效、无法归因。
    // 判定刻意保守：出现 fetch( 且全文未提到 ctx.llm 时才提示（避免对「直连业务系统」误报）。
    try {
      const rawSrc = fs.readFileSync(entry, 'utf8');
      // 单一来源的静态扫描（剥注释；ctx.fetch/toolCtx.fetch 算受控 API，不算直接全局 fetch）。
      const scan = scanPackSource(rawSrc);
      if (scan.directFetch && !scan.usesLlm) {
        warnings.push(
          '检测到直接 fetch( 调用且未使用 ctx.llm——若这是**模型调用**，其费用不会进入账本与日费用护栏（见 PACK-API §5）。' +
            '若这是直连业务系统（HIS/ERP 等），请在 permissions.net 里声明（受控 API toolCtx.fetch 会按声明放行；直接 fetch 不受内核约束）。'
        );
      }
      // v0.6.2（自评报告 P2-1）的静态对照保留并更新口径（v0.16.0）：差距必须摆在用户面前——
      // 「受控 API 已强制」不等于「Pack 被沙箱隔离」，后者仍是同进程（进程级隔离留待后续）。
      const undeclared = undeclaredCapabilities(scan.used, manifest);
      if (scan.used.length && undeclared.length) {
        warnings.push(
          `Pack 源码用到了**未声明**的能力：${undeclared.join(' / ')}。` +
            '注意：受控 API（ctx.readJson / writeJsonAtomic / fetch / env / storage）已按 manifest.permissions 强制（fail-closed，拒绝会告警并审计）；' +
            '但 pack.mjs 与宿主**同进程**，直接 import node:fs / 全局 fetch / process.env 仍不受内核约束（不强制）——' +
            '安装第三方 Pack 前请人工审阅 pack.mjs。'
        );
      }
    } catch {}
    let mod;
    try {
      mod = await import(pathToFileURL(entry).href);
    } catch (/** @type {any} */ err) {
      return { ok: false, errors: [`pack.mjs 加载失败：${err?.message || err}`] };
    }
    if (typeof mod.createPack !== 'function') return { ok: false, errors: ['pack.mjs 必须导出 createPack(ctx) 函数'] };
    if (mod.apiVersion !== undefined && mod.apiVersion !== manifest.apiVersion) {
      return { ok: false, errors: [`pack.mjs 的 apiVersion(${mod.apiVersion}) 与 pack.json(${manifest.apiVersion}) 不一致`] };
    }
    try {
      const rawCfg = opts.cfg !== undefined ? opts.cfg : loadConfig() || {};
      contributions = (await mod.createPack(makePackCtx(manifest, dir, {
        permissions: compiled,
        workingDir: opts.cwd || process.cwd(),
        cfg: rawCfg,
      }))) || {};
    } catch (/** @type {any} */ err) {
      return { ok: false, errors: [`createPack() 抛错：${err?.message || err}`] };
    }
  }

  // 约束校验（来自 pack.mjs 或 manifest.contributes.constraints 指向的文件）
  const constraints = Array.isArray(contributions.constraints) ? contributions.constraints : [];
  constraints.forEach((/** @type {any} */ c, /** @type {number} */ i) => {
    const e = validateConstraint(c, i);
    if (e) errors.push(e);
  });
  if (errors.length) return { ok: false, errors };

  return { ok: true, manifest, contributions: { ...contributions, constraints }, dir, warnings, permissions: compiled };
}

// ---------- 受控能力面（v0.16.0，A-3/E-1 第一刀） ----------
//
// 下面这些能力是 PACK-API §3 承诺的「宿主代理」：每次访问都按该 Pack 的 permissions 判定
// （fail-closed：未声明 = 拒绝）。它们**不是**进程沙箱——pack.mjs 直接 import node:fs /
// 全局 fetch / process.env 仍与宿主同进程、不受内核约束（见文件头与 docs/PACK-API.md §1.1/§3）。
//
// 拒绝口径统一：不抛异常，返回
//   { ok:false, code:'PACK_PERMISSION_DENIED', error, capability, requested, declared }
// 同时 console.warn 一行 + 尽力写一条 audit.jsonl（kind:'pack-permission-denied'）——
// 工具代码直接检查 `.ok` 即可，每次越权都留下可见痕迹（含 pack 名/能力/请求值/声明值）。

/** 第三方档 toolCtx 上绝不该转发给 Pack 的字段（正常路径下 dispatch 已裁掉；这里是纵深防御）。 */
const PACK_TOOL_CTX_FORBIDDEN = new Set(['permission', 'spawnTask', 'provider', 'io', 'modelName', 'budget']);

/** 递归冻结（cfg 只读快照用；配置是 JSON 派生，无环）。 @param {any} o */
function deepFreeze(/** @type {any} */ o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

/** Pack 私有 storage 目录与它自己的「只允许该目录」权限对象（不依赖 manifest.permissions.fs）。 */
function packStorageInfo(/** @type {string} */ name) {
  const dir = path.join(mingdaoHome(), 'packs', name, 'data');
  const perms = compilePackPermissions({ name, permissions: { fs: [dir] } }, dir);
  return { dir, perms };
}

/**
 * 构造一个 Pack 的受控能力集（装载期 ctx 与工具期 toolCtx 共用）。
 * @param {{ name: string, dir: string, workingDir?: string, compiled: any, storageDir: string, storagePerms: any, toolCtx?: any }} o
 */
function makePackCapabilities(o) {
  const name = o.name;
  const dir = path.resolve(o.dir);
  const compiled = o.compiled;
  const storageDir = o.storageDir;
  const storagePerms = o.storagePerms;
  const toolCtx = o.toolCtx || null;

  /**
   * 统一拒绝出口：可读错误（含 pack 名/能力/请求值/声明值）+ 可见告警 + 审计。
   * @param {string} capability @param {any} requested @param {any[]} declared @param {string} error
   */
  function denyResult(/** @type {string} */ capability, /** @type {any} */ requested, /** @type {any[]} */ declared, /** @type {string} */ error) {
    try {
      console.warn(`[pack:${name}] ⚠ ${error}`);
    } catch {}
    try {
      writeAudit({
        at: Date.now(),
        pack: name,
        kind: 'pack-permission-denied',
        capability,
        requested: String(requested ?? '').slice(0, 500),
        declared: Array.isArray(declared) ? declared.map(String) : [],
        error,
      });
    } catch {}
    return {
      ok: false,
      code: 'PACK_PERMISSION_DENIED',
      error,
      capability,
      requested: String(requested ?? ''),
      declared: Array.isArray(declared) ? declared.map(String) : [],
    };
  }
  /** @param {any} v */
  function denyFrom(/** @type {any} */ v) {
    return denyResult(String(v?.capability || 'unknown'), v?.requested, Array.isArray(v?.declared) ? v.declared : [], String(v?.error || '权限拒绝'));
  }
  /**
   * @param {string} capability @param {any} requested @param {string} detail
   */
  function denyStorage(/** @type {string} */ capability, /** @type {any} */ requested, /** @type {string} */ detail) {
    const error = `Pack「${name}」无权访问 ${capability}：${JSON.stringify(String(requested ?? ''))} ${detail}（storage 仅允许包私有目录：${storageDir}）`;
    return denyResult(capability, requested, [storageDir], error);
  }

  /**
   * 读取 JSON（受 permissions.fs 约束）。解析/读取失败或越权都返回 `{ ok:false, error }`，不抛异常。
   * @param {string} p
   */
  async function readJson(/** @type {string} */ p) {
    const v = compiled.checkFs(p, 'read');
    if (!v.ok) return denyFrom(v);
    try {
      return { ok: true, data: JSON.parse(fs.readFileSync(v.path, 'utf8')), path: v.path };
    } catch (err) {
      return { ok: false, error: `Pack「${name}」readJson 失败：${String(/** @type {any} */ (err)?.message || err)}` };
    }
  }

  /**
   * 原子写 JSON（临时文件 + rename；0600）。父目录不存在时，仅在允许前缀内创建。
   * @param {string} p @param {any} value
   */
  async function writeJsonAtomic(/** @type {string} */ p, /** @type {any} */ value) {
    const v = compiled.checkFs(p, 'write');
    if (!v.ok) return denyFrom(v);
    try {
      const parent = path.dirname(v.path);
      if (!fs.existsSync(parent)) {
        const pv = compiled.checkFs(parent, 'write');
        if (!pv.ok) return denyFrom(pv);
        fs.mkdirSync(parent, { recursive: true });
      }
      atomicWriteJsonSync(v.path, value);
      return { ok: true, path: v.path };
    } catch (err) {
      return { ok: false, error: `Pack「${name}」writeJsonAtomic 失败：${String(/** @type {any} */ (err)?.message || err)}` };
    }
  }

  /** 读取白名单内的环境变量。成功返回 `{ ok:true, key, value(string|null) }`。 @param {string} key */
  function env(/** @type {string} */ key) {
    const v = compiled.checkEnv(key);
    if (!v.ok) return denyFrom(v);
    return { ok: true, key: v.key, value: v.value };
  }

  /**
   * 写一条带 pack 名的审计事件（自动脱敏；`pack` / `at` 不可被调用方覆盖）。
   * @param {any} entry
   */
  function audit(/** @type {any} */ entry) {
    try {
      const base = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : { message: String(entry ?? '') };
      let safe;
      try {
        safe = JSON.parse(redactSecrets(JSON.stringify(base)));
      } catch {
        safe = { message: '[unserializable audit entry]' };
      }
      if (!safe || typeof safe !== 'object' || Array.isArray(safe)) safe = { message: String(safe) };
      writeAudit({ ...safe, at: Date.now(), pack: name, kind: safe.kind || 'pack-audit' });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: `Pack「${name}」audit 失败：${String(/** @type {any} */ (err)?.message || err)}` };
    }
  }

  /**
   * 受控出网：先过 permissions.net（未声明 = 直接拒绝，**不会调用 fetch**），再走 globalThis.fetch。
   * 手动处理重定向并**逐跳复检**白名单；输出截断 20K；默认超时 15s；继承 toolCtx 的实时 signal。
   * @param {string} rawUrl @param {any} [options]
   */
  async function packFetch(/** @type {string} */ rawUrl, /** @type {any} */ options = {}) {
    const first = compiled.checkNet(typeof rawUrl === 'string' ? rawUrl : String(rawUrl ?? ''));
    if (!first.ok) return denyFrom(first);
    const opts = options && typeof options === 'object' ? options : {};
    const method = String(opts.method || 'GET').toUpperCase();
    if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      return { ok: false, error: `Pack「${name}」fetch 不支持的方法：${method}` };
    }
    if (typeof globalThis.fetch !== 'function') {
      return { ok: false, error: `Pack「${name}」fetch 不可用：当前运行时没有全局 fetch` };
    }
    const timeoutMs = Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 0 ? Math.min(Number(opts.timeoutMs), 120000) : 15000;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    // 继承内核工具 ctx 的实时 signal（abort-tools T-0）：每次调用重新读 getter，不缓存旧值。
    try {
      const outer = toolCtx && typeof toolCtx === 'object' ? /** @type {any} */ (toolCtx).signal : undefined;
      if (outer && typeof outer.addEventListener === 'function') {
        if (outer.aborted) ctrl.abort();
        else outer.addEventListener('abort', () => ctrl.abort(), { once: true });
      }
    } catch {}
    try {
      let cur = new URL(first.url);
      const maxHops = 5;
      for (let hop = 0; hop <= maxHops; hop += 1) {
        const chk = hop === 0 ? first : compiled.checkNet(cur.href);
        if (!chk.ok) return denyFrom(chk);
        /** @type {any} */
        const init = { method, redirect: 'manual', signal: ctrl.signal };
        if (opts.headers && typeof opts.headers === 'object') init.headers = opts.headers;
        if (opts.body !== undefined && method !== 'GET' && method !== 'HEAD') {
          init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
        }
        const res = await globalThis.fetch(cur.href, init);
        if (res && res.status >= 300 && res.status < 400) {
          try {
            if (res.body && typeof res.body.cancel === 'function') await res.body.cancel();
          } catch {}
          const loc = res.headers && typeof res.headers.get === 'function' ? res.headers.get('location') : /** @type {any} */ (res.headers)?.location;
          if (!loc) return { ok: false, error: `Pack「${name}」fetch 收到 ${res.status} 但缺少 Location` };
          if (hop >= maxHops) return { ok: false, error: `Pack「${name}」fetch 重定向次数超过上限（${maxHops} 跳）` };
          let next;
          try {
            next = new URL(String(loc), cur);
          } catch {
            return { ok: false, error: `Pack「${name}」fetch 重定向地址非法：${String(loc)}` };
          }
          cur = next;
          continue;
        }
        const contentType = res && res.headers && typeof res.headers.get === 'function' ? String(res.headers.get('content-type') || '') : '';
        let text = '';
        if (res && typeof res.text === 'function') text = await res.text();
        const LIMIT = 20000;
        const truncated = text.length > LIMIT;
        const output = truncated ? text.slice(0, LIMIT) + `\n…[正文过长已截断，共 ${text.length} 字符]` : text;
        return { ok: true, status: (res && res.status) ?? 0, contentType, output: output || '（空响应）' };
      }
      return { ok: false, error: `Pack「${name}」fetch 重定向次数超过上限（${maxHops} 跳）` };
    } catch (err) {
      const aborted = /** @type {any} */ (err)?.name === 'AbortError' || ctrl.signal.aborted;
      const why = aborted ? '已中止/超时' : String(/** @type {any} */ (err)?.message || err);
      return { ok: false, error: `Pack「${name}」fetch 失败：${why}` };
    } finally {
      clearTimeout(timer);
    }
  }

  /** storage 读（仅限包私有目录，不依赖 permissions.fs）。 @param {string} p */
  async function storageReadJson(/** @type {string} */ p) {
    const v = storagePerms.checkFs(p, 'read');
    if (!v.ok) return denyStorage('storage.read', p, '不在包私有 storage 目录内');
    try {
      return { ok: true, data: JSON.parse(fs.readFileSync(v.path, 'utf8')), path: v.path };
    } catch (err) {
      return { ok: false, error: `Pack「${name}」storage.readJson 失败：${String(/** @type {any} */ (err)?.message || err)}` };
    }
  }

  /** storage 原子写（仅限包私有目录）。 @param {string} p @param {any} value */
  async function storageWriteJsonAtomic(/** @type {string} */ p, /** @type {any} */ value) {
    const v = storagePerms.checkFs(p, 'write');
    if (!v.ok) return denyStorage('storage.write', p, '不在包私有 storage 目录内');
    try {
      const parent = path.dirname(v.path);
      if (!fs.existsSync(parent)) {
        const pv = storagePerms.checkFs(parent, 'write');
        if (!pv.ok) return denyStorage('storage.write', p, '父目录不在包私有 storage 目录内');
        fs.mkdirSync(parent, { recursive: true });
      }
      atomicWriteJsonSync(v.path, value);
      return { ok: true, path: v.path };
    } catch (err) {
      return { ok: false, error: `Pack「${name}」storage.writeJsonAtomic 失败：${String(/** @type {any} */ (err)?.message || err)}` };
    }
  }

  const storage = Object.freeze({
    dir: storageDir,
    readJson: storageReadJson,
    writeJsonAtomic: storageWriteJsonAtomic,
  });

  /** @type {any} */
  const caps = {
    home: mingdaoHome(),
    packDir: dir,
    packName: name,
    log: (/** @type {any} */ msg) => console.log(`[pack:${name}] ${redactSecrets(String(msg))}`),
    readJson,
    writeJsonAtomic,
    fetch: packFetch,
    env,
    audit,
    storage,
  };
  if (typeof o.workingDir === 'string' && o.workingDir) caps.workingDir = o.workingDir;
  return Object.freeze(caps);
}

/**
 * Pack 装载期上下文（createPack(ctx) 收到的对象）——冻结、只读，含受控能力。
 * `ctx.llm` 在装载期不可用（没有 agent/Provider 上下文）：调用会**抛错**并指向 toolCtx.llm
 * （见 docs/PACK-API.md §3/§5）；工具执行期请用 `toolCtx.llm(...)`。
 * @param {any} manifest @param {string} dir @param {{ permissions?: any, workingDir?: string, cfg?: any }} [opts]
 */
function makePackCtx(manifest, dir, opts = {}) {
  const name = manifest.name;
  const compiled = opts.permissions || compilePackPermissions(manifest, dir);
  const storage = packStorageInfo(name);
  const caps = makePackCapabilities({
    name,
    dir,
    workingDir: opts.workingDir,
    compiled,
    storageDir: storage.dir,
    storagePerms: storage.perms,
  });
  const cfgSnapshot = deepFreeze(redactConfig(opts.cfg && typeof opts.cfg === 'object' && !Array.isArray(opts.cfg) ? opts.cfg : {}));
  return Object.freeze({
    ...caps,
    cfg: cfgSnapshot,
    llm: () => {
      const err = new Error(
        `Pack「${name}」的 ctx.llm 在装载期（createPack）不可用：此时还没有 agent/Provider 上下文。` +
          '请在工具执行期使用 toolCtx.llm(...)（见 docs/PACK-API.md §3/§5）。'
      );
      /** @type {any} */ (err).code = 'PACK_CTX_LLM_UNAVAILABLE';
      throw err;
    },
  });
}

/**
 * 包装 Pack 工具：在 dispatch 传入的第三方档冻结 toolCtx **之上**追加该 Pack 的受控能力。
 *
 * ⚠ 不 `{...toolCtx}` 一次性展开：其它工作流（abort-tools T-0）会给 toolCtx 加实时 `signal` getter，
 * 展开会把那一刻的值固化成静态值。这里按属性描述符转发——访问器绑定到原对象、每次读取取最新值，
 * 数据属性按值转发（引用不变）。结果冻结、不可改写；不转发 permission / spawnTask / provider / io。
 * @param {string} packName @param {string} packDir @param {any} compiled @param {any} rawRun
 */
function makePackToolRun(/** @type {string} */ packName, /** @type {string} */ packDir, /** @type {any} */ compiled, /** @type {any} */ rawRun) {
  const storage = packStorageInfo(packName);
  return async function run(/** @type {any} */ args, /** @type {any} */ toolCtx) {
    const base = toolCtx && typeof toolCtx === 'object' ? toolCtx : {};
    const caps = makePackCapabilities({
      name: packName,
      dir: packDir,
      compiled,
      storageDir: storage.dir,
      storagePerms: storage.perms,
      toolCtx: base,
    });
    /** @type {any} */
    const layered = {};
    /** @type {Map<string, { desc: PropertyDescriptor, owner: any }>} */
    const seen = new Map();
    let cur = base;
    for (let depth = 0; cur && cur !== Object.prototype && depth < 8; depth += 1) {
      for (const k of Object.getOwnPropertyNames(cur)) {
        if (k === 'constructor' || k === '__proto__' || seen.has(k)) continue;
        const desc = Object.getOwnPropertyDescriptor(cur, k);
        if (desc) seen.set(k, { desc, owner: cur });
      }
      cur = Object.getPrototypeOf(cur);
    }
    for (const [k, { desc, owner }] of seen) {
      if (PACK_TOOL_CTX_FORBIDDEN.has(k)) continue;
      if (Object.prototype.hasOwnProperty.call(caps, k)) continue;
      if (desc.get || desc.set) {
        Object.defineProperty(layered, k, {
          get: desc.get ? desc.get.bind(owner) : undefined,
          enumerable: desc.enumerable !== false,
          configurable: false,
        });
      } else {
        Object.defineProperty(layered, k, { value: desc.value, enumerable: desc.enumerable !== false, writable: false, configurable: false });
      }
    }
    for (const [k, v] of Object.entries(caps)) {
      Object.defineProperty(layered, k, { value: v, enumerable: true, writable: false, configurable: false });
    }
    Object.freeze(layered);
    return rawRun(args, layered);
  };
}

/**
 * 加载并挂载全部 Pack（幂等）。贡献进内核注册表：
 *  - tools → registerTool（命名 `pack__<pack>__<tool>`，走权限/审计/schema 瘦身链路）
 *  - constraints → 返回给 agent 的约束引擎
 *  - promptSections → 返回给 prompts 注入
 * 坏 Pack 只 warn 并跳过，**绝不阻塞启动**。
 * @param {any} [cfg] @param {{ cwd?: string, coreVersion?: string }} [opts]
 */
export async function mountPacks(cfg, opts = {}) {
  const warnings = [];
  const mounted = [];
  const promptSections = [];
  const constraints = [];
  const projectDir = opts.cwd || process.cwd();
  for (const info of listPacks(cfg, projectDir, opts)) {
    // v0.6.3（M-5）：同名遮蔽/冲突必须**可见**——否则"哪个版本真的生效"只能靠猜
    if (info.warning) warnings.push(info.warning);
    if (info.shadowed) {
      warnings.push(
        `Pack「${info.name}」被同名高优先级版本遮蔽：生效的是 ${info.source} 版本（${info.dir}），` +
          `${info.shadowed.source} 版本（${info.shadowed.dir}）不再生效。`
      );
    }
    // 项目级 Pack 未信任 → 不挂载。这里**必须把「为什么 + 怎么办」讲清楚**：
    // 原缺陷的另一半正是「静默执行 / 静默跳过」都让人不知道发生了什么。
    if (info.gate) {
      const root = info.gateDir || info.dir;
      const gateWhy =
        info.gate === 'changed'
          ? '该目录内容在信任后发生过变化，需重新确认。'
          : info.gate === 'symlink-escape'
            ? '该目录含指向目录外的符号链接：外部文件的内容不在内容指纹内，不能作为可信 Pack 挂载。请移除符号链接后重新 trust。'
            : '确认这个目录是你信任的代码后，执行：';
      warnings.push(
        `项目级 Pack 未挂载（未信任）：${root}\n` +
          `    原因：项目内的 pack.mjs 会以**完整 Node 权限在本进程内执行**，不受 permission 模式约束，` +
          `可读取凭据文件与敏感环境变量。\n` +
          `    ${gateWhy}\n` +
          `    mingdao pack trust ${root}`
      );
      continue;
    }
    if (info.error) {
      warnings.push(`Pack "${info.name}" 校验失败（已跳过）：${info.error}`);
      continue;
    }
    if (loadedPacks.has(info.name)) {
      // 已挂载：贡献面直接复用（幂等）。
      // 注意：`mounted` 必须同样列出「此前已挂载」的 Pack——否则第二次调用会返回空列表，
      // 调用方（CLI 横幅 / 测试 / 下游集成）会误判「没有 Pack」。
      const cached = loadedPacks.get(info.name);
      mounted.push({ name: info.name, source: info.source, version: cached.manifest.version, apiVersion: cached.manifest.apiVersion, budget: cached.manifest.budget || null });
      promptSections.push(...packSectionEntries(cached));
      constraints.push(...(cached.contributions.constraints || []).map((/** @type {any} */ c) => ({ ...c, pack: info.name })));
      continue;
    }
    // 把 active cfg 一并传入：createPack(ctx) 的 ctx.cfg 要的是**生效配置的脱敏只读快照**
    // （不给的话 loadPack 会自己读盘，既多一次 IO，也可能与调用方手上的 cfg 不一致）。
    const res = await loadPack(info.dir, { ...opts, cfg });
    if (!res.ok) {
      warnings.push(`Pack "${info.name}" 加载失败（已跳过）：${res.errors.join('；')}`);
      continue;
    }
    for (const w of Array.isArray(res.warnings) ? res.warnings : []) warnings.push(`Pack "${info.name}"：${w}`);
    // 注册工具（v0.16.0：每个工具都套上 per-pack 受控能力 wrapper——在 dispatch 传入的冻结
    // toolCtx 之上追加 readJson/writeJsonAtomic/fetch/env/audit/storage + pack 元信息，
    // 按该 Pack 的 permissions 强制；见 makePackToolRun / docs/PACK-API.md §3）。
    const packPerms = res.permissions || compilePackPermissions(res.manifest, res.dir);
    for (const t of Array.isArray(res.contributions.tools) ? res.contributions.tools : []) {
      const bare = String(t?.name || '').trim();
      if (!TOOL_NAME_RE.test(bare)) {
        warnings.push(`Pack "${info.name}" 工具名非法（已跳过）：${JSON.stringify(bare)}`);
        continue;
      }
      const full = `pack__${info.name}__${bare}`;
      if (full.length > 64) {
        warnings.push(`Pack "${info.name}" 工具 ${bare} 注册名过长（>64，已跳过）`);
        continue;
      }
      try {
        const run = typeof t.run === 'function' ? makePackToolRun(info.name, res.dir, packPerms, t.run) : t.run;
        registerTool({
          name: full,
          description: String(t.description || ''),
          parameters: t.parameters,
          readOnly: t.readOnly === true,
          run,
        });
        mountedTools += 1;
      } catch (/** @type {any} */ err) {
        warnings.push(`Pack "${info.name}" 工具 ${bare} 注册失败（已跳过）：${err?.message || err}`);
      }
    }
    loadedPacks.set(info.name, res);
    mounted.push({ name: info.name, source: info.source, version: res.manifest.version, apiVersion: res.manifest.apiVersion, budget: res.manifest.budget || null });
    promptSections.push(...packSectionEntries(res));
    constraints.push(...(res.contributions.constraints || []).map((/** @type {any} */ c) => ({ ...c, pack: info.name })));
  }
  const result = { mounted, warnings, promptSections, constraints, toolCount: mountedTools };
  activeCtx = result;
  return result;
}

/** @param {any} res */
function packSectionEntries(res) {
  const list = Array.isArray(res.contributions.promptSections) ? res.contributions.promptSections : [];
  return list
    .filter((/** @type {any} */ s) => s && typeof s.content === 'string' && s.content.trim())
    .map((/** @type {any} */ s) => ({
      pack: res.manifest.name,
      id: String(s.id || 'section'),
      order: Number.isFinite(Number(s.order)) ? Number(s.order) : 100,
      content: String(s.content),
    }));
}

/** 当前进程已挂载的 Pack 上下文（未挂载时为 null——所有 Pack 能力随之惰性） */
export function getActivePackContext() {
  return activeCtx;
}

/** 已加载 Pack 列表（供 CLI/WebUI 展示） */
export function loadedPackNames() {
  return [...loadedPacks.keys()];
}

/** 测试/重启用：清空已挂载记录（幂等状态） */
export function resetPacksForTest() {
  loadedPacks.clear();
  mountedTools = 0;
  activeCtx = null;
}
