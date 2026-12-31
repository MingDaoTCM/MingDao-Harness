// Pack 受控能力面的权限编译与强制（v0.16.0，审计 A-3/E-1 第一刀）。
//
// 这里只做**受控 API** 的判定：Pack 通过 ctx / toolCtx 上的 readJson / writeJsonAtomic /
// fetch / env（以及 storage 的私有目录）访问资源时，宿主按 manifest.permissions 强制
// （fail-closed：未声明 = 拒绝）。
//
// ⚠ 它**不是进程沙箱**：pack.mjs 由宿主同进程 `import()`，直接 `import node:fs`、全局
// `fetch`、`process.env` 仍不受内核约束（进程级隔离是遗留项，见 docs/PACK-API.md §1.1/§10）。
// 不要把这里的检查当成「Pack 做不到越权」——它只保证「走受控 API 的越权会被拒绝」。
//
// 零依赖：只用 node:fs / node:os / node:path。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** realpath 向上找已存在祖先的步数上限（防异常文件系统/循环链接把比较挂死）。 */
const MAX_ANCESTOR_HOPS = 64;

/** Windows 路径不区分大小写；POSIX 按字节精确。 @param {string} p */
function cmpPath(/** @type {string} */ p) {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

/**
 * 真实路径：存在则 `realpathSync`；不存在（典型是写目标）则对**最近的已存在祖先**做
 * realpath 再把尾部拼回去。这样 `/tmp` → `/private/tmp`、目录内符号链接逃逸都能被
 * 同一口径比较出来（与 packs.js 的 realComparePath / fs-tools 的 realpath 围栏同思路）。
 * @param {string} p
 * @returns {string}
 */
export function realTargetPath(/** @type {string} */ p) {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync(abs);
  } catch {}
  let cur = abs;
  let tail = '';
  for (let i = 0; i < MAX_ANCESTOR_HOPS; i += 1) {
    const parent = path.dirname(cur);
    if (parent === cur) return abs;
    const base = path.basename(cur);
    tail = tail ? path.join(base, tail) : base;
    cur = parent;
    try {
      return path.join(fs.realpathSync(cur), tail);
    } catch {}
  }
  return abs;
}

/**
 * 展开声明/请求里的用户可写占位符：`~`、`$HOME`、`${HOME}`、`<home>`、`$PACK_DIR`、`${PACK_DIR}`。
 * **不做** `..` 归一（交给 path.resolve + realpath 判定；`..` 逃出已声明前缀会被拒绝）。
 * @param {string} raw @param {string} packDir @param {string} home
 */
function expandPathSpec(/** @type {string} */ raw, /** @type {string} */ packDir, /** @type {string} */ home) {
  let s = String(raw ?? '').trim();
  if (!s) return '';
  // PACK_DIR 必须先于 HOME 替换（两者互不包含，但顺序固定更可控）
  s = s.replace(/\$\{PACK_DIR\}|\$PACK_DIR/g, packDir);
  s = s.replace(/\$\{HOME\}|\$HOME/g, home);
  s = s.replace(/<home>/gi, home);
  if (s === '~') s = home;
  else if (/^~[\\/]/.test(s)) s = path.join(home, s.slice(2));
  return s;
}

/**
 * 目录前缀比较（按路径分隔符边界，避免 `/a/bcv` 命中 `/a/b`）。
 * 根前缀（`/`、`C:\`）按绝对路径通配。
 * @param {string} target 已 realpath 的目标 @param {string} prefix 已规范的允许前缀
 */
function withinPrefix(/** @type {string} */ target, /** @type {string} */ prefix) {
  const t = cmpPath(target);
  const p = cmpPath(prefix);
  if (t === p) return true;
  if (p.endsWith(path.sep)) return t.startsWith(p);
  return t.startsWith(p + path.sep);
}

/** @param {any} v @returns {string[]} */
function stringList(/** @type {any} */ v) {
  return Array.isArray(v) ? v.filter((/** @type {any} */ x) => typeof x === 'string') : [];
}

/**
 * 编译 `permissions.fs`：每项是目录前缀（也接受文件路径），支持绝对路径、相对 packDir、
 * `~` / `$HOME` / `<home>` / `$PACK_DIR`，以及文档常见写法末尾的 `/**`、`/*`（按前缀处理）。
 * @param {any} rawFs @param {string} packDir @param {string} home
 */
function compileFs(/** @type {any} */ rawFs, /** @type {string} */ packDir, /** @type {string} */ home) {
  const declared = stringList(rawFs).map((s) => s.trim()).filter(Boolean);
  /** @type {{ raw: string, path: string }[]} */
  const prefixes = [];
  /** @type {{ capability: string, value: any, reason: string }[]} */
  const invalid = [];
  for (const raw of declared) {
    // 声明末尾的 glob 只是「目录前缀」的另一种写法：/data/** 与 /data 等价
    const cleaned = raw.replace(/[\\/]+\*\*?$/, '');
    const expanded = expandPathSpec(cleaned, packDir, home);
    if (!expanded || cleaned === '') {
      invalid.push({ capability: 'fs', value: raw, reason: '路径为空或只有通配符' });
      continue;
    }
    const abs = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(packDir, expanded);
    prefixes.push({ raw, path: realTargetPath(abs) });
  }
  return { declared, prefixes, invalid };
}

/**
 * 编译 `permissions.net`：每项是域名（`api.example.com`）、通配域（`*.example.com`），
 * 也兼容文档示例里的 URL 写法（`https://dify.example.com`，只取 hostname）。
 * 只允许 http/https 语义；端口、路径不参与匹配（按主机名）。
 * @param {any} rawNet
 */
function compileNet(/** @type {any} */ rawNet) {
  const declared = stringList(rawNet).map((s) => s.trim()).filter(Boolean);
  /** @type {{ raw: string, host: string, wildcard: boolean, pattern: string }[]} */
  const rules = [];
  /** @type {{ capability: string, value: any, reason: string }[]} */
  const invalid = [];
  for (const raw of declared) {
    const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
    let host = '';
    try {
      const u = new URL(hasScheme ? raw : raw.startsWith('//') ? 'http:' + raw : 'http://' + raw);
      if (hasScheme && u.protocol !== 'http:' && u.protocol !== 'https:') {
        invalid.push({ capability: 'net', value: raw, reason: `只允许 http/https（实际 ${u.protocol}）` });
        continue;
      }
      host = String(u.hostname || '').toLowerCase().replace(/\.$/, '');
    } catch {
      invalid.push({ capability: 'net', value: raw, reason: '不是合法域名或 URL' });
      continue;
    }
    if (!host) {
      invalid.push({ capability: 'net', value: raw, reason: '缺少主机名' });
      continue;
    }
    if (host.startsWith('*.')) {
      const suffix = host.slice(2);
      if (!suffix || suffix.startsWith('.') || suffix.endsWith('.') || suffix.includes('*') || !suffix.includes('.')) {
        invalid.push({ capability: 'net', value: raw, reason: '通配域必须形如 *.example.com' });
        continue;
      }
      rules.push({ raw, host: suffix, wildcard: true, pattern: '*.' + suffix });
    } else if (host.includes('*')) {
      invalid.push({ capability: 'net', value: raw, reason: '只支持精确 host 或 *.example.com 通配' });
    } else {
      rules.push({ raw, host, wildcard: false, pattern: host });
    }
  }
  return { declared, rules, invalid };
}

/**
 * 编译 `permissions.env`：环境变量键名**精确**匹配（区分大小写，不做前缀/通配）。
 * @param {any} rawEnv
 */
function compileEnv(/** @type {any} */ rawEnv) {
  const declared = stringList(rawEnv).map((s) => s.trim()).filter(Boolean);
  return { declared, keys: [...new Set(declared)] };
}

/**
 * 编译一个 Pack 的 permissions（fail-closed：未声明 / 空数组 = 一律拒绝）。
 *
 * @param {any} manifest pack.json 对象（可缺 permissions）
 * @param {string} packDir Pack 目录（相对 fs 声明与请求的解析基准）
 * @param {{ home?: string }} [opts] home 默认 os.homedir()（测试可注入）
 * @returns {any} 编译后的权限对象（含 checkFs / checkNet / checkEnv 与归一化声明）
 */
export function compilePackPermissions(/** @type {any} */ manifest, /** @type {string} */ packDir, /** @type {{ home?: string }} */ opts = {}) {
  const m = manifest && typeof manifest === 'object' && !Array.isArray(manifest) ? manifest : {};
  const p = m.permissions && typeof m.permissions === 'object' && !Array.isArray(m.permissions) ? m.permissions : {};
  const home = typeof opts?.home === 'string' && opts.home ? opts.home : os.homedir();
  const dir = path.resolve(typeof packDir === 'string' && packDir ? packDir : '.');
  const packName = typeof m.name === 'string' && m.name ? m.name : 'unknown';

  const fsPart = compileFs(p.fs, dir, home);
  const netPart = compileNet(p.net);
  const envPart = compileEnv(p.env);
  const invalid = [
    ...fsPart.invalid,
    ...netPart.invalid,
    // 非字符串的声明项（validateManifest 已拒绝，这里对绕过校验的调用同样 fail-closed：忽略）
    ...(['fs', 'net', 'env']).flatMap((cap) =>
      Array.isArray(p[cap])
        ? p[cap].filter((/** @type {any} */ x) => typeof x !== 'string').map((/** @type {any} */ x) => ({ capability: cap, value: String(x), reason: '声明项必须是字符串' }))
        : []
    ),
  ];

  /** @param {string} capability @param {any} requested @param {string[]} declared @param {string} detail */
  function deny(/** @type {string} */ capability, /** @type {any} */ requested, /** @type {string[]} */ declared, /** @type {string} */ detail) {
    const declText = declared.length ? declared.join(', ') : '（未声明）';
    const error = `Pack「${packName}」无权访问 ${capability}：${JSON.stringify(String(requested ?? ''))} ${detail}（permissions 已声明：${declText}）`;
    return { ok: false, code: 'PACK_PERMISSION_DENIED', pack: packName, capability, requested: String(requested ?? ''), declared, error };
  }

  /**
   * 检查文件访问：相对路径按 packDir 解析；经 realpath（不存在的写目标用最近存在父目录）后
   * 必须落在某个 permissions.fs 前缀内（按分隔符边界）。越界/未声明返回可读原因。
   * @param {string} target
   * @param {'read'|'write'} [mode]
   */
  function checkFs(/** @type {string} */ target, /** @type {'read'|'write'} */ mode = 'read') {
    const m2 = mode === 'write' ? 'write' : 'read';
    const capability = `fs.${m2}`;
    if (typeof target !== 'string' || !target.trim()) return deny(capability, target, fsPart.declared, '路径为空或不是字符串');
    if (target.includes('\0')) return deny(capability, target, fsPart.declared, '路径含 NUL 字符');
    const expanded = expandPathSpec(target, dir, home);
    if (!expanded) return deny(capability, target, fsPart.declared, '路径为空');
    const abs = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(dir, expanded);
    const real = realTargetPath(abs);
    const hit = fsPart.prefixes.find((/** @type {{ raw: string, path: string }} */ entry) => withinPrefix(real, entry.path));
    if (!hit) {
      return deny(capability, target, fsPart.declared, `经 realpath 解析为 ${JSON.stringify(real)}，不在 permissions.fs 声明的目录前缀内`);
    }
    return { ok: true, path: real, mode: m2, matched: hit.raw };
  }

  /**
   * 检查出网 URL：必须是 http/https，hostname 精确命中或命中 `*.example.com` 通配
   * （通配只匹配子域，不匹配裸域 example.com 本身）。
   * @param {string} rawUrl
   */
  function checkNet(/** @type {string} */ rawUrl) {
    let u;
    try {
      u = new URL(String(rawUrl ?? ''));
    } catch {
      return deny('net.fetch', rawUrl, netPart.declared, '不是合法 URL');
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return deny('net.fetch', rawUrl, netPart.declared, `只允许 http/https（实际 ${u.protocol}）`);
    }
    const host = String(u.hostname || '').toLowerCase().replace(/\.$/, '');
    const hit = netPart.rules.find((/** @type {{ raw: string, host: string, wildcard: boolean }} */ r) =>
      r.wildcard ? host.endsWith('.' + r.host) : host === r.host
    );
    if (!hit) {
      return deny('net.fetch', rawUrl, netPart.declared, `主机 ${JSON.stringify(host)} 不在 permissions.net 声明的域名内`);
    }
    return { ok: true, url: u.href, host, matched: hit.raw };
  }

  /**
   * 检查环境变量读取：只允许 permissions.env 里**精确声明**的键。
   * 成功时返回当前值（未设置 → null）；未声明一律拒绝。
   * @param {string} key
   */
  function checkEnv(/** @type {string} */ key) {
    if (typeof key !== 'string' || !key.trim()) return deny('env', key, envPart.declared, '环境变量键名为空或不是字符串');
    const k = key.trim();
    if (!envPart.keys.includes(k)) return deny('env', key, envPart.declared, `环境变量 ${JSON.stringify(k)} 未在 permissions.env 声明`);
    const v = process.env[k];
    return { ok: true, key: k, value: typeof v === 'string' ? v : null };
  }

  return {
    packName,
    packDir: dir,
    home,
    fs: { declared: fsPart.declared, prefixes: fsPart.prefixes },
    net: { declared: netPart.declared, rules: netPart.rules },
    env: { declared: envPart.declared, keys: envPart.keys },
    invalid,
    checkFs,
    checkNet,
    checkEnv,
  };
}
