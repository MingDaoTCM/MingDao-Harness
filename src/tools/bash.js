// bash 工具：在子进程中执行 shell 命令，超时强杀，输出截断。
// 沙箱模式（Linux + bubblewrap）：
//   off      直接执行（默认，兼容原有行为）
//   readonly 全盘只读 + /tmp 可写（tmpfs），网络可用
//   safe     只读文件系统 + 断网（unshare-net），工作目录可写 + /tmp 可写
// 非 Linux 或未安装 bwrap 时自动降级为 off，并在结果中注明（不静默假装沙箱）。

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isSensitiveEnvName } from '../redact.js';
import { spawnOpts } from '../proc.js';
import { mingdaoHome } from '../config.js';

const MAX_OUTPUT = 20000;
const MAX_TIMEOUT_SECONDS = 600;

// 敏感环境变量过滤（P1-5 + 评估 P2-3）：默认常开——模型驱动的命令不应直接读到 API Key/凭证
// （一条 env 即可泄露），与沙箱档位解耦；config.bashEnvKeep 按名放行，config.bashEnvFilter=false
// 整体关闭（回到完全透传）。
//
// v0.6.29（核验报告 §5.1）：**名单与判定都收口到 redact.js 这一处**。
// 此前这里是手写的 SENSITIVE_ENV_NAMES + 段词表，v0.6.29 的 M-13 修复只把 PGPASSWORD
// 加进了这一份、忘了脱敏词表 → 「env 侧剔除、日志侧明文」。现在本文件不再持有任何名单，
// `isSensitiveEnv` 就是脱敏器那套判定的再导出（同一个函数对象，结构断言可验）。
export const isSensitiveEnv = isSensitiveEnvName;

// 审计修复（v0.4.6）：导出供 config.tools 子进程复用——此前它是唯一不筛敏感变量的子进程入口
// （bash / hooks / MCP 都筛），与全项目「默认剥离 *_API_KEY/*_TOKEN/*_SECRET」口径不一致。
// v0.11.0 patch：补 @returns ProcessEnv（原来推断成 `{}`，git 工具 spread 后取不到 Record 索引类型）。
/**
 * @param {any} ctx
 * @param {any} filterSensitive
 * @returns {NodeJS.ProcessEnv}
 */
export function buildChildEnv(/** @type {any} */ ctx, /** @type {any} */ filterSensitive) {
  if (!filterSensitive) return process.env;
  const keep = new Set((ctx?.cfg?.bashEnvKeep || []).map(String));
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!isSensitiveEnv(k) || keep.has(k)) (/** @type {any} */ (env))[k] = v;
  }
  return env;
}

let /** @type {any} */ sandboxSupport = null;

// ── v0.10.1（遗留安全批：v0.8.1 审计 H-1）沙箱降级必须**用户可见** ──────────────────────
//
// 旧行为：沙箱不可用时只往结果里塞一句 `note` 就继续直接执行。问题是 note 只在 JSON 结果里，
// CLI 的 bash 展示只读 stdout/stderr、WebUI 的工具卡也只呈现命令输出——**用户界面上一个字都看不到**：
// 用户以为自己选了 safe/readonly，实际命令是全权限直跑的。这是"控制存在、状态被隐藏"的典型
// （审计原话：用户以为在 safe 沙箱里，实际全权限执行）。
//
// 现在同一句披露**同时**出现在两处，来源只有这一个常量（避免两处文案漂移）：
//   ① 结果 stdout 首行（用户可见；也进模型上下文，模型能据此判断命令没被隔离）；
//   ② 结果 note（状态/日志/账本取证可查）。
// 判定是纯函数 + 导出，便于单测覆盖"降级时出现 / 正常时不出现"两侧。
export const SANDBOX_DEGRADED_NOTICE = '⚠ 沙箱不可用：本次命令未隔离执行';

/**
 * 沙箱降级披露文案：请求了 sandbox（非 off）但最终落到 off 时返回披露行，否则返回空串。
 * **正常路径必须返回空串**——沙箱可用时多一行噪音同样会让用户怀疑披露的可信度。
 * @param {any} mode 配置/显式请求的沙箱模式
 * @param {any} sandbox 实际生效的模式（'off' = 未隔离）
 * @returns {string}
 */
export function sandboxDegradedDisclosure(/** @type {any} */ mode, /** @type {any} */ sandbox) {
  const m = String(mode ?? '').trim();
  const s = String(sandbox ?? 'off').trim() || 'off';
  return m && m !== 'off' && s === 'off' ? SANDBOX_DEGRADED_NOTICE : '';
}

// ── v0.14.0（审计 H-03）：bwrap 沙箱屏蔽宿主凭证 + safe 档拒绝把 `/` 挂成可写 ──────────────
//
// 旧实现只做 `--ro-bind / /` +（safe）`--bind cwd cwd --unshare-net`：`fs-tools` 明确拒绝的
// `$MINGDAO_HOME/credentials.json`、`~/.ssh/id_rsa` 等，bash 里一条 `cat` 就能读到；工作空间设为
// `$HOME` 时 `--bind $HOME $HOME` 还让整个家目录（含 `~/.mingdao`）可写；工作空间设为 `/` 时
// `--bind / /` 覆盖 `--ro-bind / /`，整机可写。
//
// 修法（顺序即语义：bwrap 后挂载优先）：
//   ① 先 `--ro-bind / /`，再按模式 bind/ro-bind cwd；
//   ② **最后**对存在的敏感路径覆盖：目录 → `--tmpfs <path>`（清空、不泄露宿主内容），
//      文件 → `--ro-bind /dev/null <path>`（读到空、不可写）。必须排在 `--bind cwd` 之后，
//      否则 `--bind $HOME $HOME` 会把遮蔽盖回去；
//   ③ safe 且 cwd 是文件系统根（`/`、`C:\`）→ 降级为 readonly（不产生可写根），并给用户可见 note。
//
// 边界：只遮蔽下列路径；其它宿主可读文件在 auto/bash 下仍对模型可见（见 SECURITY.md 边界表）。

/** 沙箱内要遮蔽的家目录子目录（相对 `$HOME`）。 */
export const SANDBOX_MASK_DIRS = ['.ssh', '.gnupg', '.aws', '.kube', '.docker', '.azure', '.config/gcloud'];
/** 沙箱内要遮蔽的家目录单文件（相对 `$HOME`）。 */
export const SANDBOX_MASK_FILES = ['.netrc', '.git-credentials', '.npmrc', '.pypirc'];

// v0.15.0（RR-2）：`$MINGDAO_HOME` 内的敏感单文件/子目录（cwd 落在 mdh 内时用它，避免整目录 tmpfs 清空 cwd）。
// 否则「工作空间设进 ~/.mingdao」这种少见但合法的组合，safe/readonly 下 --chdir 会落到被 tmpfs 清空的目录 → 命令必失败。
/** `$MINGDAO_HOME` 内要遮蔽的单文件（相对 mdh）。 */
export const SANDBOX_MASK_MDH_FILES = ['credentials.json', 'config.json', 'ledger-key.json', 'update-signing-key.pem', 'oss.env'];
/** `$MINGDAO_HOME` 内要遮蔽的目录（相对 mdh；含 update-signing/，里面有 update-signing-key.json）。 */
export const SANDBOX_MASK_MDH_DIRS = ['update-signing'];

/**
 * 计算沙箱要遮蔽的宿主敏感路径（只返回**存在**的绝对路径）。
 * `$MINGDAO_HOME`（`mingdaoHome()`，含环境变量覆盖）整个遮蔽；家目录凭证目录/文件按名单遮蔽。
 * 纯函数（存在性可注入）；不读内容、不改文件。
 * @param {{ home?: string, mdhHome?: string, exists?: (p: string) => boolean, mdhFilesOnly?: boolean }} [opts]
 * @returns {string[]}
 */
export function sandboxMaskPaths(opts = {}) {
  const home = String(opts.home || process.env.HOME || os.homedir() || '');
  const mdh = opts.mdhHome || mingdaoHome();
  const exists = opts.exists || ((/** @type {string} */ p) => fs.existsSync(p));
  /** @type {string[]} */
  const candidates = [];
  if (mdh) {
    // v0.15.0（RR-2）：cwd 落在 $MINGDAO_HOME 内时，改为只遮蔽 mdh 内敏感单文件/子目录——
    // 整目录 `--tmpfs <mdh>` 会把 cwd（其子目录）一起清空，命令 `--chdir cwd` 落空必失败。
    if (opts.mdhFilesOnly) {
      for (const f of SANDBOX_MASK_MDH_FILES) candidates.push(path.join(mdh, f));
      for (const d of SANDBOX_MASK_MDH_DIRS) candidates.push(path.join(mdh, d));
    } else {
      candidates.push(mdh);
    }
  }
  if (home) {
    for (const d of SANDBOX_MASK_DIRS) candidates.push(path.join(home, d));
    for (const f of SANDBOX_MASK_FILES) candidates.push(path.join(home, f));
  }
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  for (const p of candidates) {
    const abs = path.resolve(p);
    if (seen.has(abs)) continue;
    seen.add(abs);
    if (exists(abs)) out.push(abs);
  }
  return out;
}

/**
 * 构造 bubblewrap 参数（纯函数；`exists`/`isDirectory` 可注入，便于单测）。
 * 顺序不变量：`--ro-bind / /` → 按模式的 cwd bind → 敏感路径遮蔽 → `--chdir`。
 * 遮蔽排在 cwd bind 之后（后挂载优先），否则 `--bind $HOME $HOME` 会把遮蔽覆盖掉。
 * @param {{ mode: string, cwd: string, command: string, home?: string, mdhHome?: string, exists?: (p: string) => boolean, isDirectory?: (p: string) => boolean }} opts
 * @returns {string[]}
 */
export function buildBwrapArgs(opts) {
  const mode = String(opts?.mode) === 'safe' ? 'safe' : 'readonly';
  const cwd = String(opts?.cwd ?? '.');
  const command = String(opts?.command ?? '');
  const isDirectory =
    opts?.isDirectory ||
    ((/** @type {string} */ p) => {
      try {
        return fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    });
  /** @type {string[]} */
  const args = ['--die-with-parent', '--new-session', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp'];
  if (mode === 'safe') {
    // 工作目录可写 + /tmp 可写 + 断网
    args.push('--bind', cwd, cwd, '--unshare-net');
  } else {
    // readonly：工作目录也只读
    args.push('--ro-bind', cwd, cwd);
  }
  // ★ 遮蔽必须排在 cwd bind 之后：bwrap 后挂载优先，借此压住 `--bind $HOME $HOME` 等更早的挂载。
  // v0.15.0（RR-2）：cwd 落在 $MINGDAO_HOME 内时改用单文件/子目录遮蔽（避免整目录 tmpfs 清空 cwd）。
  const mdh = opts?.mdhHome || mingdaoHome();
  const cwdAbs = path.resolve(cwd);
  // v0.16.0 S-7：判定必须比较 **realpath**——cwd 经符号链接进入 ~/.mingdao 时字符串前缀看不到
  // （旧实现判 false → 退回整目录 `--tmpfs mdh` → 把工作目录一起清空）。对**存在**路径先 realpath
  // 再比较；任一侧 realpath 失败（路径不存在/权限不足）保守回退旧的字符串前缀判定，不扩大误判面。
  const realOrNull = (/** @type {string} */ p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return null;
    }
  };
  const cwdReal = realOrNull(cwdAbs);
  const mdhReal = realOrNull(mdh);
  const insideOrSame = (/** @type {string} */ a, /** @type {string} */ b) => a === b || a.startsWith(b + path.sep);
  const cwdInsideMdh = mdh
    ? cwdReal && mdhReal
      ? insideOrSame(cwdReal, mdhReal)
      : insideOrSame(cwdAbs, mdh)
    : false;
  for (const p of sandboxMaskPaths({ home: opts?.home, mdhHome: opts?.mdhHome, exists: opts?.exists, mdhFilesOnly: cwdInsideMdh })) {
    if (isDirectory(p)) args.push('--tmpfs', p);
    else args.push('--ro-bind', '/dev/null', p);
  }
  args.push('--chdir', cwd, '--', '/bin/bash', '-lc', command);
  return args;
}

/**
 * safe 档的 cwd 根目录守卫（纯函数）：工作目录是文件系统根（POSIX `/`、Windows `C:\`）时
 * `--bind / /` 会把整机挂成可写——拒绝提升，降级为 `readonly`。返回实际生效模式与可见文案。
 * @param {string} mode 请求的沙箱模式
 * @param {string} cwd 工作目录
 * @returns {{ mode: string, cwd: string, rootDowngraded: boolean }}
 */
export function guardSandboxCwd(mode, cwd) {
  const m = String(mode ?? 'off') || 'off';
  const abs = path.resolve(String(cwd || '.'));
  const isRoot = abs === path.parse(abs).root;
  return m === 'safe' && isRoot ? { mode: 'readonly', cwd: abs, rootDowngraded: true } : { mode: m, cwd: abs, rootDowngraded: false };
}

export function detectSandbox() {
  // v0.10.1（可测试性注入缝，CI 逃逸根因的修复）：`MINGDAO_SANDBOX=none` 强制判定为"沙箱不可用"。
  //
  // 为什么必须有：沙箱降级披露只在"请求了 safe/readonly 但实际落到 off"时出现，而 CI 的
  // ubuntu runner **自带 bwrap**——按宿主能力分支，这条降级路径在 CI 上永不执行，
  // 变异闸门 batch93-security ⑧（删掉 stdout 披露）因此静默逃逸；本机 macOS 无 bwrap 所以
  // 本地全中，两边结论相反。给测试一个**与环境无关**的确定性开关，才能让"降级必须披露"
  // 在开发机与 CI 上都被真正验证。
  //
  // 边界：只认 `none`（其它值一律忽略，不做"强制 bwrap"之类的越权模拟）；只影响能力判定，
  // 不改命令执行路径；不读用户配置，必须显式设环境变量，默认行为逐字不变。排障时也可用它
  // 复现"无沙箱环境"的用户路径。
  if (String(process.env.MINGDAO_SANDBOX || '').trim() === 'none') return 'none';
  if (/** @type {any} */ sandboxSupport !== null) return /** @type {any} */ sandboxSupport;
  sandboxSupport = 'none';
  if (process.platform === 'linux') {
    try {
      // v0.4.1 P1 修复：实际能力探测而非仅 --version——bwrap 存在但 /proc 挂载受限（Docker/devcontainer/
      // CI 流水线等容器环境）时 --version 能跑、真正建沙箱却失败。用最小真实沙箱命令验证：
      // --ro-bind / / --tmpfs /tmp true 能成功退出 0 才算可用，否则降级 none（runBash 会注明降级）。
      const v = spawnSync('bwrap', ['--version'], { stdio: 'ignore', timeout: 3000 });
      if (v.error) {
        sandboxSupport = 'none';
      } else {
        const probe = spawnSync('bwrap', ['--die-with-parent', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', 'true'], { stdio: 'ignore', timeout: 5000 });
        sandboxSupport = probe.error || probe.status !== 0 ? 'none' : 'bwrap';
      }
    } catch {
      sandboxSupport = 'none';
    }
  }
  return sandboxSupport;
}

// 输出折叠（审计 MiniMax §3.3-E / v0.1.48 P1-G）：模型回填的 bash 输出先折叠再截断——
// 1) 剥离 ANSI 转义序列（CSI/OSC）；2) 连续重复行（>3 行相同）折叠为「首行 + 重复标记」。
// npm install 类输出通常 30-50KB → 折叠后 5-10KB，单次工具回填省 60-70% prompt token。
function stripAnsi(/** @type {any} */ s) {
  return s
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
}
function foldRepeats(/** @type {any} */ s) {
  const lines = s.split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    let j = i;
    while (j + 1 < lines.length && lines[j + 1] === lines[i]) j += 1;
    const run = j - i + 1;
    if (run > 3) {
      out.push(lines[i], `…（以上重复 ${run} 行，已折叠）`);
      i = j + 1;
    } else {
      out.push(lines[i]);
      i += 1;
    }
  }
  return out.join('\n');
}
/**
 * 子进程输出解码：**一次**解整段字节，而不是逐块 `toString()`。
 *
 * 两处乱码根因（v0.6.3，桌面版实测）：
 *   ① 逐块解码：中文 3 字节被管道切成两半 → 两半各自解出 U+FFFD；
 *   ② Windows 上本工具走 `cmd.exe /d /s /c`，输出是 OEM 代码页（中文 = GBK/CP936），
 *      按 UTF-8 解就是花屏。故严格 UTF-8 失败时用 GBK 再解一次。
 * 导出的目的是让这两类乱码能被**确定性**测到——②只在 Windows 出现，CI 上跑不出真环境。
 * @param {Buffer} buf
 */
export function decodeProcessOutput(buf) {
  if (!buf || !buf.length) return '';
  // v0.6.8（报告一 K-3/K-4，**高**）：**局部解码失败不得升级为全局结论**。
  //
  // 原实现：严格 UTF-8 一旦抛错，就把**整个缓冲区**按 GBK 解一遍。于是一个坏字节
  // （网络/日志里极常见的 0xFF、被截断的多字节序列）会把 360KB 合法 UTF-8 中文全部变成乱码
  // ——报告实测 `输出.includes('测') === false`。这正是项目自己在报告里点名的反模式：
  // 「检测到局部事实 → 升级成全局结论」。
  //
  // 现在的判据分层：
  //   ① 严格 UTF-8 成功 → 直接用（绝大多数情况）；
  //   ② 失败时看**首个非法字节之前**的合法多字节序列个数：≥2 个说明这段数据本来就是 UTF-8
  //      （只是混了个坏字节）→ 用**非致命 UTF-8** 解，坏字节只影响它自己（输出里 1 个 U+FFFD）；
  //   ③ 否则（前缀全是 ASCII/单字节，典型是 Windows cmd 的 GBK/CP936 中文）→ 按 GBK 解。
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    if (validMultibytePrefix(buf) >= 2) return new TextDecoder('utf-8', { fatal: false }).decode(buf);
    try {
      return new TextDecoder('gbk').decode(buf);
    } catch {
      return new TextDecoder('utf-8', { fatal: false }).decode(buf);
    }
  }
}

/**
 * 统计「首个非法字节之前」出现的**合法多字节 UTF-8 序列**个数（导出以便确定性测试）。
 * 只做判定、不产生输出；遇到非法序列立刻停下（我们只关心"这段数据像不像 UTF-8"）。
 * @param {Buffer} buf
 */
export function validMultibytePrefix(buf) {
  let i = 0;
  let count = 0;
  while (i < buf.length) {
    const b = buf[i];
    if (b < 0x80) { i += 1; continue; }
    let len = 0;
    if (b >= 0xc2 && b <= 0xdf) len = 2;
    else if (b >= 0xe0 && b <= 0xef) len = 3;
    else if (b >= 0xf0 && b <= 0xf4) len = 4;
    else return count; // 非法起始字节（0x80-0xC1、0xF5-0xFF）
    if (i + len > buf.length) return count; // 尾部被截断的多字节序列
    for (let k = 1; k < len; k += 1) {
      const c = buf[i + k];
      if (c < 0x80 || c > 0xbf) return count; // 续字节非法
    }
    count += 1;
    i += len;
  }
  return count;
}

/**
 * 子进程输出采集器（**导出以便确定性测试**）。
 *
 * 为什么单独成一个原语：乱码的两个根因都藏在这里，而"端到端跑一个大输出"根本测不准——
 * 输出上限（约 60KB）比一个管道块（64KB）还小，保留的尾部常常落在**单块之内**，
 * 跨块解码的缺陷于是照样通过（第一版回归就是这么假绿的，靠变异验证才发现）。
 * 把 push/text 暴露出来，测试就能**人工把汉字切成两半**喂进去。
 *
 * @param {number} maxBytes 只保留尾部这么多字节（超出丢弃头部）
 */
export function createOutputCapture(maxBytes) {
  /** @type {{chunks: Buffer[], bytes: number}} */
  const st = { chunks: [], bytes: 0 };
  const snapBoundary = () => {
    // **对齐到字符边界**：按字节裁会把 UTF-8 从字符中间切断，于是"整段严格解码"必然失败
    // → 误触发 GBK 回退 → 反而解成花屏（本修复第一版的真实缺陷，被单测抓出来的）。
    // UTF-8 的续字节形如 10xxxxxx，丢掉它们即可让缓冲区从**前导字节**开始。
    while (st.chunks.length && st.chunks[0].length && (st.chunks[0][0] & 0xc0) === 0x80) {
      st.chunks[0] = st.chunks[0].subarray(1);
      st.bytes -= 1;
      if (!st.chunks[0].length) st.chunks.shift();
    }
  };
  return {
    /** @param {Buffer} d */
    push(d) {
      st.chunks.push(d);
      st.bytes += d.length;
      while (st.bytes > maxBytes && st.chunks.length) {
        const first = st.chunks[0];
        const drop = Math.min(first.length, st.bytes - maxBytes);
        if (drop >= first.length) {
          st.chunks.shift();
          st.bytes -= first.length;
        } else {
          st.chunks[0] = first.subarray(drop);
          st.bytes -= drop;
        }
      }
      snapBoundary();
    },
    /** 结束时**一次**解码整段字节（绝不能逐块 toString：会把汉字劈成 U+FFFD） */
    text() {
      return st.chunks.length ? decodeProcessOutput(Buffer.concat(st.chunks)) : '';
    },
    get bytes() {
      return st.bytes;
    },
  };
}

function tail(/** @type {any} */ s, /** @type {any} */ n) {
  const folded = foldRepeats(stripAnsi(s));
  if (folded.length <= n) return folded;
  let t = folded.slice(-n);
  // 不要把**代理对**劈成两半：BMP 以外的字符（emoji 等）被切一半会渲染成 U+FFFD。
  // 与 context.js 的同类问题同源（登记簿 BUG-079）。
  const c0 = t.charCodeAt(0);
  if (c0 >= 0xdc00 && c0 <= 0xdfff) t = t.slice(1);
  return `…[输出过长，已截断头部]\n${t}`;
}

export function runBash(/** @type {any} */ args, /** @type {any} */ ctx) {
  const command = String(args.command ?? '');
  if (!command.trim()) return { ok: false, error: 'command 参数为空。' };
  // v0.16.0 T-0：停止 / 看门狗已触发时不再启动命令（返回可辨识的 aborted 结果；不改变正常路径 schema）。
  const signal = ctx?.signal;
  if (signal?.aborted) return { ok: false, aborted: true, error: '已中止：本回合已停止（用户停止或看门狗触发），命令未执行。' };
  const timeoutSec = Math.min(Number(args.timeout) || 120, MAX_TIMEOUT_SECONDS);
  // 配置优先：模型不能通过传 sandbox:'off' 自行降级（配置里选了 safe/readonly 就必须沙箱）
  // 审计 P3-9（v0.4.2）：cfg.sandbox=''（空串）时 ?? 不触发，mode 为空串落入 readonly 沙箱分支——
  // || 'off' 归一化空串回默认 off。
  const mode = String(ctx?.cfg?.sandbox ?? args.sandbox ?? 'off') || 'off';
  const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/bash';
  const shellArgs = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-lc', command];

  let spawnCmd = shell;
  let spawnArgs = shellArgs;
  let sandbox = 'off';
  let note = '';
  let rootGuardNote = '';

  if (mode !== 'off' && process.platform === 'linux' && detectSandbox() === 'bwrap') {
    // v0.14.0（H-03）：safe 且 cwd 为文件系统根 → 拒绝把整机挂成可写，降级 readonly + 可见 note。
    const guard = guardSandboxCwd(mode, ctx.cwd);
    if (guard.rootDowngraded) {
      rootGuardNote = `⚠ 工作目录是文件系统根（${guard.cwd}）：safe 沙箱拒绝把整机挂成可写，已降级为 readonly（工作目录只读、不额外断网）。`;
    }
    spawnArgs = buildBwrapArgs({ mode: guard.mode, cwd: guard.cwd, command });
    spawnCmd = 'bwrap';
    sandbox = guard.mode;
  } else if (mode !== 'off') {
    // 降级：note 与 stdout 披露在下面统一生成（单一来源 SANDBOX_DEGRADED_NOTICE）
    sandbox = 'off';
  }
  // v0.10.1（审计 H-1）：降级时把披露写进 stdout 首行（用户可见）+ note（状态可查）；
  // 正常（沙箱生效或本来就没请求沙箱）时 disclosure 为空串，结果与旧版逐字一致。
  const disclosure = sandboxDegradedDisclosure(mode, sandbox);
  if (disclosure) note = `${disclosure}（请求的 "${mode}" 沙箱不可用：需要 Linux + bubblewrap，已降级为直接执行）。`;
  if (rootGuardNote) note = note ? `${note}\n${rootGuardNote}` : rootGuardNote;
  /** @param {string} text */
  const withDisclosure = (text) => (disclosure ? `${disclosure}\n${text}` : text);
  // safe→readonly 的根目录降级提示同样先于命令输出（用户可见）；正常路径为空串，逐字不变。
  /** @param {string} text */
  const withGuard = (text) => (rootGuardNote ? `${rootGuardNote}\n${withDisclosure(text)}` : withDisclosure(text));

  return new Promise((resolve) => {
    // v0.11.1（审计 C-2，P0）：Windows 上**不能**用参数数组调用 `cmd.exe`。
    //
    // 根因：Node 在 win32 上会对「可执行 + 参数数组」形态的每个参数做 Windows 参数转义，
    // 命令里的 `"` 被改成 `\"`，而 cmd.exe 不认 `\"`（`\"` 是两个普通字符）：
    //   · `echo "hello world"` → stdout 被污染成 `\"hello world\"`（与 node 安装路径无关，必现）；
    //   · `node -e "..."` → `'D:\Program' 不是内部或外部命令`；
    //   · 含空格的 exe 路径（`D:\Program Files\nodejs\node.exe`）→ 整条失败。
    // PoC：`0.11.0审计/verify-runbash-quotes.mjs`。
    //
    // 采用**方案 A**（审计报告的首选）：win32 把**整条命令字符串**交给 `shell: true`，不传参数
    // 数组——Node 会以 `cmd.exe /d /s /c "<command>"` 启动，`/s` 让 cmd 只剥**最外层**引号，
    // 命令内部的 `"` 原样保留，绕过「数组元素被转义」这一层。
    // 不选方案 B（`windowsVerbatimArguments: true` + 数组）：那只是把转义责任推给调用方，
    // 我们仍要自己保证 `/d /s /c` 三段与命令串的拼接形态，等于在 Node 之上再实现一遍 cmd 引号规则，
    // 出错面更大；且该选项名本身表示"参数逐字传递"，`/s /c` 的引号裁剪语义仍要自己兜。
    //
    // **POSIX 路径一行未改**：仍是 `/bin/bash -lc <command>`（Linux 沙箱分支仍是 bwrap 参数数组）。
    /** @type {import('node:child_process').SpawnOptions} */
    const childBaseOpts = {
      cwd: ctx.cwd,
      env: buildChildEnv(ctx, ctx?.cfg?.bashEnvFilter !== false), // 默认过滤敏感变量（评估 P2-3，与沙箱档位解耦）
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true, // POSIX：自成进程组，超时/结束可整组清理，孙进程不成孤儿
    };
    // 类型注记：两参数形态（整条命令 + 选项）的重载把 stdout/stderr 标成可空，三参数形态不是；
    // 两条分支合流后 TS 取并集，直接 `.on()` 会报「possibly null」。这里按基类型 `ChildProcess`
    // 收口（运行时我们显式传了 `stdio: ['ignore','pipe','pipe']`，两个流一定存在），下面用
    // 可选链访问——类型诚实、运行时不会静默跳过监听。
    // 选项必须**在这一行内**走 spawnOpts（smoke 有结构守卫：全仓 spawn 都要带它，
    // Windows 上靠它 windowsHide 不弹控制台、管道场景不 detach）。
    /** @type {import('node:child_process').ChildProcess} */
    const child = process.platform === 'win32'
      ? spawn(command, { ...childBaseOpts, ...spawnOpts({ piped: true }), shell: true })
      : spawn(spawnCmd, spawnArgs, { ...childBaseOpts, ...spawnOpts({ piped: true }) });
    // v0.6.3（桌面版 bash 输出乱码，两处根因）：
    //   ① **不能逐块 `toString()`**：中文 3 字节，被管道切成两半时两半各自解出 U+FFFD（乱码）。
    //      改为按 **Buffer** 累积、结束时**一次**解码。
    //   ② **Windows 上这里走的是 `cmd.exe /d /s /c`**，其输出是 OEM 代码页（中文 = GBK/CP936），
    //      按 UTF-8 解就是花屏（"回访"→"»Ø·Ã"）。故严格 UTF-8 解失败时用 GBK 再解一次。
    //      Node 官方构建带 full-icu，`new TextDecoder('gbk')` 可用；不支持时退回非严格 UTF-8。
    const MAX_BYTES = MAX_OUTPUT * 2; // 按字节预留（中文 1 字 ≈ 3 字节）
    const outCap = createOutputCapture(MAX_BYTES);
    const errCap = createOutputCapture(MAX_BYTES);
    let done = false;
    let timedOut = false;
    let aborted = false;
    let abortKillTimer = /** @type {any} */ (null);
    let abortForceTimer = /** @type {any} */ (null);
    const killGroup = (/** @type {any} */ sig) => {
      try {
        process.kill(-(/** @type {any} */ (child)).pid, sig);
      } catch {
        try {
          child.kill(sig);
        } catch {}
      }
    };
    // v0.16.0 T-0：中止收尾——先 SIGTERM 进程组，150ms 后未退出再 SIGKILL（忽略 TERM 的进程也杀得掉）；
    // 若孙进程持有管道导致 close 迟到，600ms 后兜底返回（停止后 1s 内工具必须返回，与 forceTimer 同形）。
    // 可辨识口径：aborted:true + ok:false + note 写明已中止；正常/超时路径的字段集合与文案逐字不变。
    /** @param {any} code */
    const abortedResult = (code) => ({
      ok: false,
      aborted: true,
      exitCode: code ?? null,
      timedOut: false,
      sandbox,
      note: '命令已中止（停止/看门狗触发），已终止进程组',
      stdout: withGuard(tail(outCap.text(), MAX_OUTPUT)),
      stderr: tail(errCap.text(), MAX_OUTPUT),
    });
    const cleanupAbort = () => {
      if (abortKillTimer) clearTimeout(abortKillTimer);
      if (abortForceTimer) clearTimeout(abortForceTimer);
      try {
        signal?.removeEventListener?.('abort', onAbort);
      } catch {}
    };
    const onAbort = () => {
      if (done || aborted || timedOut) return;
      aborted = true;
      killGroup('SIGTERM');
      abortKillTimer = setTimeout(() => {
        if (!done) killGroup('SIGKILL');
      }, 150);
      abortForceTimer = setTimeout(() => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearTimeout(forceTimer);
        cleanupAbort();
        killGroup('SIGKILL');
        resolve(abortedResult(null));
      }, 600);
      try {
        abortForceTimer.unref?.();
      } catch {}
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGKILL');
    }, timeoutSec * 1000);
    // 兜底：close 可能因孙进程持有管道而延迟——先杀整组再收尾；
    // 只有真正超时（timer 已触发）才标 timedOut，正常完成绝不误标（审计 P1-2）
    const forceTimer = setTimeout(() => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cleanupAbort();
      killGroup('SIGKILL');
      resolve({
        // v0.11.0 patch（审计 Agent/工具域 P2，PoC 已复现）：超时强杀仍是 **失败**。
        // 旧值恒为 ok:true（与 tools/index.js / schema 声明的 `ok: timedOut ? false : true` 相反），
        // 模型会把被强杀的命令当成执行成功。
        //
        // v0.11.1（审计 H-7）：本出口**没有** `code`——close 还没到，进程组是被我们强杀的，
        // 退出码**不可知**。按「`code` 为 null 即失败」的口径，这里恒为失败：
        // 被兜底强杀的命令（超时或输出管道未释放）不能报成功，否则模型会把"没跑完"当"跑完了"。
        ok: false,
        exitCode: timedOut ? 124 : 0,
        timedOut,
        sandbox,
        note: timedOut ? '命令超时，已强杀进程组' : '输出管道未释放，已清理子进程组',
        stdout: withGuard(tail(outCap.text(), MAX_OUTPUT)),
        stderr: tail(errCap.text(), MAX_OUTPUT),
      });
    }, timeoutSec * 1000 + 3000);
    // 只挂一次 abort 监听；所有终止路径都会 cleanupAbort()（正常完成不得泄漏 listener）。
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout?.on('data', (d) => outCap.push(d));
    child.stderr?.on('data', (d) => errCap.push(d));
    child.on('error', (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(forceTimer);
      cleanupAbort();
      resolve({ ok: false, error: `无法启动进程：${e.message}`, sandbox });
    });
    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(forceTimer);
      cleanupAbort();
      if (aborted) {
        resolve(abortedResult(code));
        return;
      }
      resolve({
        // v0.11.1（审计 H-7）：与 tools/index.js:396 同口径——**非零退出码即失败**，
        // 旧值只看超时（`ok: !timedOut`），于是 `exitCode: 1` 仍报成功，模型把失败命令当成功。
        // `code === null`（被信号杀死 / 退出码不可知）也按失败处理——`(code ?? 0) === 0` 会把
        // 未知洗成成功，这里用 `code !== null` 先把它挡掉。
        ok: !timedOut && code !== null && (code ?? 0) === 0,
        exitCode: code,
        timedOut,
        sandbox,
        note: note || undefined,
        stdout: withGuard(tail(outCap.text(), MAX_OUTPUT)),
        stderr: tail(errCap.text(), MAX_OUTPUT),
      });
    });
  });
}
