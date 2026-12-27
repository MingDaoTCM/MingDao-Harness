// deb 安装形态（`/opt/MingDao Harness/`，无 `$APPIMAGE`）的自动更新**纯函数**层（v0.8.3）。
//
// 为什么需要单独一层：
//   ① electron-updater 只认 AppImage / NSIS / dmg+zip——deb 安装形态此前在 main.js 里是
//      **明示不支持**（只弹"请到官网下载"）。本模块把"判断有没有新版 / 校验下载到的字节 /
//      怎么装"做成不 import electron 的纯函数，既能在主进程里用，也能在零网络的单测里逐条钉边界。
//   ② 更新包来源签名链（desktop/update-verify.js 的 `UPDATE_PUBLIC_KEYS` /
//      `verifyArtifactSignatureWithKeyring`）是既有能力，这里**不重复实现密码学**——只负责
//      sha512 完整性 + `.sig` 文本解析 + 安装计划，验签本身由 main.js 调既有模块完成。
//
// 诚实边界：本模块的 `parseDebFeed` 是**极简 YAML 解析**（只认 version/path/sha512/size 四个
// 顶层键，不认锚点/多文档/流式写法）——feed 由我方发布链路生成，形状固定；解析失败一律返回
// null（宁可报"清单不可用"，也不拿半份数据去下载/安装）。
//
// 零运行时依赖：只用 Node 内置 `node:crypto`。不 import electron / node:https——单测无需网络、
// 无需图形环境，`node test/deb-update.js` 在任何平台都能跑（含 CI 的 Windows 腿）。
import crypto from 'node:crypto';

/** 更新清单所在的官网 feed 目录（与 desktop/update-verify.js 的 UPDATE_FEED_BASE 同源）。 */
export const UPDATE_FEED_BASE = 'https://harness.mingdao.ai/updates/';

/** deb 安装包下载目录（官网 generic feed；清单里的 `path` 拼在它后面）。 */
export const DEB_DOWNLOAD_BASE = 'https://harness.mingdao.ai/downloads/';

/** 清单文件名（deb 形态专用；与 AppImage 的 latest-linux.yml 分开，互不影响）。 */
export const DEB_FEED_FILE = 'latest-linux-deb.yml';

const FEED_KEYS = new Set(['version', 'path', 'sha512', 'size']);

/**
 * 拼出 deb 更新清单 URL。
 * @param {string} [base] feed 目录（默认官网 `/updates/`）
 * @returns {string}
 */
export function debFeedUrl(base = UPDATE_FEED_BASE) {
  const b = (typeof base === 'string' && base.trim() ? base.trim() : UPDATE_FEED_BASE);
  return (b.endsWith('/') ? b : b + '/') + DEB_FEED_FILE;
}

/**
 * 解析 deb 更新清单（极简 YAML：只认 version / path / sha512 / size 四个顶层键）。
 *
 * 形状：
 * ```yaml
 * version: 0.8.2
 * path: mingdao-0.8.2-amd64.deb
 * sha512: <base64>
 * size: 76024290
 * releaseDate: "2026-11-15T04:38:14.000Z"
 * ```
 * 规则：只认**行首无缩进**的 top-level 键（缩进行 = 嵌套块，忽略，避免 `files:` 里的
 * url/sha512 覆盖顶层值）；`#` 注释、空行、`---` 文档分隔符跳过；未知键忽略；
 * 值两侧的成对引号去掉。缺少 version/path/sha512 任一、或 version 不是合法语义化版本 → null。
 *
 * v0.9.2：`downloadsBase` 可覆盖安装包下载目录——线路选择（香港/深圳）后同一个清单里的
 * `path` 要拼到**选中线路**的 `/downloads/` 上，而不是写死的香港。
 * @param {string} text
 * @param {{downloadsBase?: string}} [opts]
 * @returns {{version: string, path: string, url: string, sha512: string, size: number} | null}
 */
export function parseDebFeed(text, { downloadsBase } = {}) {
  const src = typeof text === 'string' ? text : '';
  /** @type {Record<string, string>} */
  const values = {};
  for (const rawLine of src.split(/\r?\n/)) {
    const line = rawLine.replace(/\t/g, ' ').trimEnd();
    if (!line) continue;
    const trimmed = line.trim();
    if (trimmed.startsWith('#') || trimmed === '---' || trimmed === '...') continue;
    // 缩进行 = 嵌套结构（如 electron-builder 清单里的 files: 列表），不当顶层键
    if (/^\s/.test(rawLine)) continue;
    const m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(trimmed);
    if (!m) continue;
    if (!FEED_KEYS.has(m[1])) continue;
    let value = m[2].trim();
    if (value.length >= 2) {
      const first = value[0];
      const last = value[value.length - 1];
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) value = value.slice(1, -1).trim();
    }
    if (value) values[m[1]] = value;
  }
  const version = String(values.version || '').trim();
  const pathName = String(values.path || '').trim().replace(/^\/+/, '');
  const sha512 = String(values.sha512 || '').trim();
  if (!version || !pathName || !sha512) return null;
  if (!parseVersion(version)) return null;
  const sizeNum = Number(values.size);
  const size = Number.isFinite(sizeNum) && sizeNum >= 0 ? Math.floor(sizeNum) : 0;
  const base = typeof downloadsBase === 'string' && downloadsBase.trim() ? downloadsBase.trim() : DEB_DOWNLOAD_BASE;
  const withSlash = base.endsWith('/') ? base : base + '/';
  return { version, path: pathName, url: withSlash + pathName, sha512, size };
}

/**
 * 语义化版本比较的单一解析器：`X.Y.Z[-prerelease][+build]`（允许 `v` 前缀）。
 * 格式非法返回 null——调用方据此**不做**"更新"决定（格式不认识不等于有新版）。
 * @param {string} value
 * @returns {{nums: number[], pre: string[]} | null}
 */
function parseVersion(value) {
  const text = String(value ?? '').trim();
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text);
  if (!m) return null;
  const nums = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (!nums.every((n) => Number.isSafeInteger(n))) return null;
  return { nums, pre: m[4] ? m[4].split('.') : [] };
}

/**
 * 比较两个语义化版本：a>b → 1，a<b → -1，相等 → 0，任一格式非法 → null。
 * 预发布规则按 semver：`0.8.2-beta.1 < 0.8.2`；两个预发布之间逐段比
 * （纯数字段按数值比、数字段 < 非数字段、其余按 ASCII）。
 * @param {string} a
 * @param {string} b
 * @returns {number | null}
 */
function compareVersions(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return null;
  for (let i = 0; i < 3; i += 1) {
    if (va.nums[i] !== vb.nums[i]) return va.nums[i] > vb.nums[i] ? 1 : -1;
  }
  if (!va.pre.length && !vb.pre.length) return 0;
  if (!va.pre.length) return 1; // 正式版 > 同号预发布
  if (!vb.pre.length) return -1;
  const len = Math.max(va.pre.length, vb.pre.length);
  for (let i = 0; i < len; i += 1) {
    const pa = va.pre[i];
    const pb = vb.pre[i];
    if (pa === undefined) return -1;
    if (pb === undefined) return 1;
    if (pa === pb) continue;
    const na = /^\d+$/.test(pa);
    const nb = /^\d+$/.test(pb);
    if (na && nb) return Number(pa) > Number(pb) ? 1 : -1;
    if (na) return -1; // 纯数字标识 < 非数字标识（semver 10.4）
    if (nb) return 1;
    return pa > pb ? 1 : -1;
  }
  return 0;
}

/**
 * feed 里的版本是否**比当前版本新**（语义化比较）。
 * 任一格式非法 → false（"认不出版本"绝不等于"有新版"，否则可能把未知串当成新版本去装）。
 * @param {string} candidate feed/清单里的版本
 * @param {string} current 本机当前版本（`app.getVersion()`）
 * @returns {boolean}
 */
export function isNewer(candidate, current) {
  const c = compareVersions(candidate, current);
  return c !== null && c > 0;
}

/**
 * 校验安装包字节的 sha512（清单里 `sha512:` 的 base64）。
 *
 * 注意：sha512 只防**传输损坏**；清单与包同源时，控制 feed 的一方可以同时改两者
 * （见 test/update-signing.js 的探针记录）。来源信任由调用方再叠 ed25519 验签——两者是
 * **与**关系：任一失败都不许安装。
 * @param {Buffer | Uint8Array | string | null | undefined} bytes 安装包原始字节
 * @param {string} expectedBase64 清单声明的 sha512（base64）
 * @returns {boolean}
 */
export function verifySha512Base64(bytes, expectedBase64) {
  const expected = String(expectedBase64 ?? '').trim();
  if (!expected) return false;
  /** @type {Buffer} */
  let data;
  if (Buffer.isBuffer(bytes)) data = bytes;
  else if (bytes instanceof Uint8Array) data = Buffer.from(bytes);
  else if (typeof bytes === 'string') data = Buffer.from(bytes, 'utf8');
  else return false;
  return crypto.createHash('sha512').update(data).digest('base64') === expected;
}

/**
 * v0.13.2（审计 M-05(b)）：把 feed 里的 sha512（base64）转成 `sha512sum` 的十六进制输出格式。
 *
 * 为什么在 JS 里转而不是在 root 侧 shell 里转：`base64 -d | xxd -p` 之类依赖不是每个发行版都齐；
 * 转换是**纯格式**操作（可信的是 feed 里的原值；root 侧 `sha512sum` 输出 hex，两边同一表示才能比较）。
 * 解码后必须恰为 64 字节（sha512 恒 512 bit），且必须是标准 base64（与 `verifySha512Base64`
 * 的字符串比较同一口径）——否则返回 ''，调用方必须 fail-closed（绝不生成不验 hash 的安装命令）。
 * @param {string} expectedBase64 feed 清单的 sha512（base64）
 * @returns {string} 128 位小写 hex；不可用返回 ''
 */
export function sha512Base64ToHex(expectedBase64) {
  const s = typeof expectedBase64 === 'string' ? expectedBase64.trim() : '';
  if (!s || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return '';
  /** @type {Buffer} */
  let buf;
  try {
    buf = Buffer.from(s, 'base64');
  } catch {
    return '';
  }
  if (buf.length !== 64) return '';
  if (buf.toString('base64') !== s) return '';
  return buf.toString('hex');
}

/** v0.13.2（M-05(b)）：特权侧（root）复验脚本的专属退出码——与 dpkg 自己的退出码区分开。 */
export const PRIVILEGED_VERIFY_EXIT = Object.freeze({
  /** root 侧对**副本**算出的 sha512 与 feed 期望值不一致 → 未执行 dpkg */
  MISMATCH: 90,
  /** 缺少 sha512sum / 无法创建 root 专属临时副本 / 复制或算 hash 失败 → 未执行 dpkg */
  UNAVAILABLE: 91,
  /** 传进来的期望 sha512 不是 128 位 hex → 未执行 dpkg */
  BAD_EXPECTED: 92,
});

/**
 * v0.13.2（审计 M-05(b)）：**特权侧复验 + 安装**脚本。
 *
 * 漏洞窗口：v0.11.0 只在 spawn 前由父进程 readFile 复验；复验通过 → `pkexec` 弹密码框的几十秒里，
 * 同用户进程可以把 /tmp 下的 .deb 换掉 → root 的 `dpkg -i` 装的是替换包。
 *
 * 修法（方案 1：特权侧复验，hash 来自 **feed** 而不是本地可变文件）：
 *   `pkexec /bin/sh -c <本脚本> sh <deb路径> <feed 的 sha512 hex> <dpkg 绝对路径>`
 *   · 三个参数走 **argv**（spawn 数组），脚本正文里没有任何路径插值 → 路径含空格/`$`/`'` 也不会被 shell 解释；
 *   · root 侧先 `cp` **到 root 专属临时目录**（`mktemp -d /tmp/...` 0700、root 所有；不用 $TMPDIR——
 *     那是调用方环境可影响的路径），对**副本**算 `sha512sum`，与 argv 里 feed 的期望值比较；
 *   · 通过后才对**同一份 root 副本** `dpkg -i`：同用户进程改不了副本，也不存在"校验 A、安装 B"的二次读取。
 *     （复制途中被换 → 副本 hash 不符 → exit 90，不执行 dpkg。）
 *   · 失败全部非零退出并在 stderr 说明（main.js 捕获后进日志与失败弹窗，见 explainInstallExit 的 90/91/92）。
 *
 * 边界：系统 deb 安装器路径（UOS 20：`cmd=installer`，以当前用户运行、由安装器自己提权）**不经过**
 * 本脚本——安装器读的仍是 /tmp 下那个用户可写的 .deb；它的授权/读取/校验由**系统安装器**负责。
 * 那是 v0.13.1 真机验证过的唯一可行路径（pkexec 清 GUI 环境），本版不改变它。
 */
export const PRIVILEGED_VERIFY_INSTALL_SCRIPT = [
  'set -eu',
  'deb=${1:-}',
  'want=${2:-}',
  'dpkgbin=${3:-}',
  'if [ -z "$want" ] || [ ${#want} -ne 128 ]; then',
  '  echo "mingdao-update: 期望的 sha512 缺失或格式不对，拒绝安装" >&2',
  '  exit 92',
  'fi',
  'case "$dpkgbin" in',
  '  /*) ;;',
  '  *) echo "mingdao-update: dpkg 路径不是绝对路径（${dpkgbin}），拒绝安装" >&2; exit 127 ;;',
  'esac',
  'if [ ! -x "$dpkgbin" ]; then',
  '  echo "mingdao-update: dpkg 不可执行：$dpkgbin" >&2',
  '  exit 127',
  'fi',
  'if ! command -v sha512sum >/dev/null 2>&1; then',
  '  echo "mingdao-update: 系统缺少 sha512sum，无法在特权侧复验，拒绝安装" >&2',
  '  exit 91',
  'fi',
  // 固定用 /tmp（root 创建 0700 目录，sticky 位下同用户无法替换/改名）；不信任 TMPDIR。
  'd=$(mktemp -d /tmp/mingdao-deb-verify.XXXXXX) || { echo "mingdao-update: 无法创建 root 临时目录，拒绝安装" >&2; exit 91; }',
  'trap \'rm -rf -- "$d"\' EXIT HUP INT TERM',
  'copy="$d/update.deb"',
  'if ! cp -- "$deb" "$copy"; then',
  '  echo "mingdao-update: 无法把安装包复制到 root 专属目录，拒绝安装" >&2',
  '  exit 91',
  'fi',
  'got=$(sha512sum -- "$copy") || { echo "mingdao-update: sha512sum 计算失败，拒绝安装" >&2; exit 91; }',
  'got=${got%% *}',
  'if [ "$got" != "$want" ]; then',
  '  echo "mingdao-update: 特权侧复验失败：安装包 sha512 与更新清单不一致（授权等待期间可能已被替换），已停止安装" >&2',
  '  exit 90',
  'fi',
  'echo "mingdao-update: 特权侧复验通过，开始安装" >&2',
  '"$dpkgbin" -i "$copy"',
].join('\n');

/**
 * 安装计划（纯数据，便于单测与日志；main.js 只负责 spawn）。
 *
 * 为什么是 `pkexec dpkg -i` 而不是 `apt`：
 *   · `pkexec` 是 polkit 的图形化提权入口，桌面会话里会弹系统密码框（用户预期内）；
 *   · `dpkg -i` 只装**本地** .deb，不联网；`apt install ./x.deb` 会解析依赖并拉网络，
 *     在刚校验完字节之后引入新的下载源，等于把"可信安装"变成"再信一次网络"。
 *   · Debian/Ubuntu/deepin 都自带 dpkg；pkexec 由 polkit 提供（未装 polkit 时退出码 127，
 *     调用方回落到 `sudo dpkg -i` 的可复制命令）。
 *
 * v0.9.2（用户实测：精简发行版没有 pkexec 时"卡在 spawn 错误里"）：`pkexecAvailable` 允许
 * 调用方**先探测**（`which pkexec`）再决定——没有 pkexec 时返回 `manual: true`，main.js
 * 直接弹"手动安装"对话框（路径 + `sudo dpkg -i` + 官网链接），不再 spawn 一个必然 ENOENT 的命令。
 * v0.13.2（审计 M-05(b)）：pkexec 分支不再直接 `pkexec <dpkg> -i <deb>`，而是 `pkexec /bin/sh -c <特权侧复验脚本>
 * sh <deb> <feed 的 sha512 hex> <dpkg>`——root 侧先按 feed 的 sha512 复验 root 专属副本再安装。
 * `expectedSha512`（feed 里的 base64）是 pkexec **自动安装**的必填项：缺/不可解析 → 抛 TypeError
 * （fail-closed，不生成一条不验 hash 的 root 安装命令）；manual 分支不 spawn，不强制。
 * @param {{filePath?: string, pkexecAvailable?: boolean, pkexecPath?: string, dpkgAvailable?: boolean, dpkgPath?: string, dpkgRealPath?: string, immutable?: boolean, systemInstaller?: string, expectedSha512?: string}} input
 * @returns {{cmd: string, args: string[], fallbackHint: string, manual: boolean, reason: string, kind: string}}
 */
export function installPlan({
  filePath,
  pkexecAvailable = true,
  pkexecPath = '',
  dpkgAvailable = true,
  dpkgPath = '',
  dpkgRealPath = '',
  immutable = false,
  systemInstaller = '',
  expectedSha512 = '',
} = {}) {
  const p = typeof filePath === 'string' ? filePath.trim() : '';
  if (!p) throw new TypeError('installPlan 需要 filePath（已下载并通过校验的 .deb 路径）');
  const pk = String(pkexecPath || '').trim();
  const dp = String(dpkgPath || '').trim();
  const hasPkexec = pkexecAvailable !== false;
  const hasDpkg = dpkgAvailable !== false;
  // v0.12.2（用户真机：下载/校验全过后 `pkexec dpkg -i` 退出码 **127**）：
  //   127 = pkexec 找不到要执行的程序。旧实现传裸名 `dpkg`，pkexec 用自己的 PATH 查找，
  //   非标准路径或非 Debian 系（没有 dpkg）都会 127。现在：
  //   · 调用方先探测并传入**绝对路径**（pkexecPath / dpkgPath），有就优先用绝对路径；
  //   · 明确探到 dpkg 不存在时直接 manual（reason='no-dpkg'），不再 spawn 一个必然 127 的命令；
  //   · 缺 pkexec 仍是 manual（reason='no-pkexec'，v0.9.2 起的既有语义）。
  // v0.12.4（UOS 真机：统信 UOS 25 是**不可变系统**）：
  //   `/usr/bin/dpkg` 其实是符号链接 → `/usr/libexec/deepin-immutable-ctl/immutable-adapter.sh`，
  //   未开「开发者模式」时 adapter 直接失败（表现为 pkexec 退出 127）；且普通账号没有 root。
  //   这种系统**正确入口是发行版自带的 deb 安装器**（deepin-deb-installer / uos-deb-installer）。
  // v0.13.0（UOS Desktop 20 真机：**非不可变**系统被 v0.12.4 的"探到系统安装器 → 优先"改走
  //   `pkexec deepin-deb-installer <deb>` → 安装进程退出码 1）：
  //   `pkexec` 会清掉 DISPLAY / XAUTHORITY / WAYLAND_DISPLAY / DBUS_SESSION_BUS_ADDRESS 等 GUI 环境
  //   （polkit 默认不保留；GUI 程序会 "cannot open display"），安装器 GUI 起不来 → 退出码 1。
  //   用户随后补充真机证据：同一台 UOS 20 上「官网下载 .deb → 手动安装（普通用户运行
  //   `deepin-deb-installer <file>`）」成功。UOS 官方用法也是普通用户直接跑安装器（安装器自己走
  //   polkit 授权），不是套 pkexec。
  // 因此 v0.13.1 的规则（**只要探到系统安装器 → 就用它，但绝不套 pkexec**；无论是否 immutable）：
  //     ① 探到系统安装器 → `cmd=installer`、`args=[installer, deb]`（以当前用户身份直接运行）。
  //     ② 没有安装器 → 才回退 `pkexec <dpkg 绝对路径> -i <deb>`（绝对路径优先）；
  //        不可变且没有安装器 → manual(reason='immutable')；
  //        缺 pkexec/缺 dpkg → manual(no-pkexec/no-dpkg) 原语义。
  //   fallbackHint：system-installer → `<installer> <deb>`（不带 pkexec）；pkexec → `sudo <dpkg> -i <deb>`。
  const installer = String(systemInstaller || '').trim();
  const realDpkg = String(dpkgRealPath || '').trim();
  const adapter = immutable || /immutable-adapter|deepin-immutable-ctl/i.test(realDpkg);
  const dpkgArg = hasDpkg ? (dp || 'dpkg') : 'dpkg';

  // ① 探到系统安装器 → 一律以当前用户身份直接运行，**绝不套 pkexec**（v0.13.0 UOS 20 真机：
  //    pkexec 清 GUI 环境 → deepin-deb-installer 退出码 1；用户手动以普通用户运行同一安装器则成功）。
  //    无论系统是否 immutable 都优先它（v0.13.1 用户补充真机证据后定稿）。
  //
  // ⚠ v0.13.2（UOS 20 真机：v0.13.1 仍「系统 deb 安装器返回退出码 1」，而手动双击同一个 .deb 正常）：
  //    v0.13.1 把 cmd 从 `pkexec` 改成 installer 后，**args 忘了从 `[installer, p]`（pkexec 的参数形态）
  //    改成 `[p]`**。Node 的 spawn(cmd, args) 会组成 argv = [cmd, ...args] —— 于是安装器收到的 argv 是
  //    `[installer, installer, deb]`：第一个「待安装文件」是安装器可执行文件自己（不是 .deb）→ 它校验失败、
  //    退出码 1（还没写任何日志/没弹窗）。手动双击时文件管理器只传 `[installer, deb]` → 正常。
  //    规则：**cmd 是安装器时 args 只能是 [deb]**；cmd 是 pkexec 时 args 才是 [installer, deb]。
  //    （`fallbackHint` 是给人复制的命令行，仍是 `<installer> <deb>`，不受 argv 形态影响。）
  if (installer) {
    return {
      cmd: installer,
      args: [p],
      fallbackHint: installer + ' ' + p,
      manual: false,
      reason: '',
      kind: 'system-installer',
    };
  }
  // ② 不可变且没有安装器 → manual(immutable)，绝不 spawn 一个必然失败的 adapter。
  if (adapter) {
    return {
      cmd: pk || 'pkexec',
      args: [realDpkg || dp || 'dpkg', '-i', p],
      fallbackHint: 'sudo ' + (realDpkg || dp || 'dpkg') + ' -i ' + p,
      manual: true,
      reason: 'immutable',
      kind: 'immutable',
    };
  }
  // ③ 没有安装器：回退 pkexec（**root 侧按 feed 的 sha512 复验 root 专属副本，再 dpkg -i 该副本**）。
  //    v0.13.2（审计 M-05(b)）：hash 来自**更新清单 feed**（经 pkexec argv 传入，父进程在授权等待期间
  //    改不了它），不是本地可变的 .deb；详见 PRIVILEGED_VERIFY_INSTALL_SCRIPT 的注释。
  const reason = !hasPkexec ? 'no-pkexec' : (!hasDpkg ? 'no-dpkg' : '');
  const manual = reason !== '';
  const shaHex = sha512Base64ToHex(expectedSha512);
  if (!manual && !shaHex) {
    throw new TypeError(
      'installPlan 需要 expectedSha512（更新清单 feed 里的 sha512 base64）——没有期望哈希就无法在特权侧复验，拒绝生成安装命令',
    );
  }
  return {
    cmd: pk || 'pkexec',
    args: ['/bin/sh', '-c', PRIVILEGED_VERIFY_INSTALL_SCRIPT, 'sh', p, shaHex || '', dpkgArg],
    fallbackHint: 'sudo ' + dpkgArg + ' -i ' + p,
    manual,
    reason,
    kind: 'pkexec',
  };
}

/**
 * 判断 `/usr/bin/dpkg` 是否被不可变系统替换成 adapter（UOS/Deepin 等）。
 * 依据真机：UOS 25 的 `/usr/bin/dpkg` 是软链 → `/usr/libexec/deepin-immutable-ctl/immutable-adapter.sh`。
 * @param {string} realPath `fs.realpathSync(dpkgPath)` 的结果（探测失败时传原路径）
 * @returns {boolean}
 */
export function isImmutableDpkg(realPath) {
  return /immutable-adapter|deepin-immutable-ctl/i.test(String(realPath || ''));
}

/**
 * 解释提权安装进程的退出码（v0.12.2）—— 真机只看到"退出码 127"，没有可行动的说明。
 *
 * pkexec 的语义：**126 = 授权失败/被取消**，**127 = 找不到要执行的程序**（常见于系统里没有 dpkg，
 * 或 pkexec 的 PATH 看不到 dpkg）。这两类用户的下一步完全不同，不能合并成一句"安装未完成"。
 * v0.13.2（审计 M-05(b)）：90/91/92 = **root 侧复验脚本**自己的退出码（90 sha512 不一致 /
 * 91 复验无法完成 / 92 期望 sha512 不可用）——都发生在 `dpkg -i` 之前，所以必须明确写"未执行 dpkg"。
 * @param {number | null | undefined} code
 * @returns {{ok: boolean, title: string, message: string, hint: string}}
 */
export function explainInstallExit(code, kind = 'pkexec') {
  const n = typeof code === 'number' ? code : -1;
  if (n === 0) {
    // 系统安装器是一个 GUI：它接受文件后可能立刻退出 0，**不代表装完了**。
    if (kind === 'system-installer') {
      return { ok: true, handedOff: true, title: '已交给系统安装器', message: '已用系统 deb 安装器打开更新包，请在系统安装器里按提示完成安装', hint: '' };
    }
    return { ok: true, title: '安装完成', message: '安装完成，重启后生效', hint: '' };
  }
  // v0.13.2（审计 M-05(b)）：特权侧（root）复验专属退出码。只属于 pkexec 分支。
  if (kind === 'pkexec' && n === PRIVILEGED_VERIFY_EXIT.MISMATCH) {
    return {
      ok: false,
      title: '安装前复验失败',
      message: '特权侧复验发现安装包与更新清单的 sha512 不一致，已停止安装（未执行 dpkg）',
      hint: '安装包可能在管理员授权等待期间被替换（或下载已损坏）。请重新检查更新后重试；若反复出现，请到官网手动下载安装包。',
    };
  }
  if (kind === 'pkexec' && n === PRIVILEGED_VERIFY_EXIT.UNAVAILABLE) {
    return {
      ok: false,
      title: '无法完成特权侧复验',
      message: '提权后的复验步骤未能完成（缺少 sha512sum、无法创建 root 临时副本，或复制/计算校验和失败），已停止安装（未执行 dpkg）',
      hint: '请确认系统已装 coreutils（提供 sha512sum）且 /tmp 有空间与写权限后重试；也可到官网手动下载安装包。',
    };
  }
  if (kind === 'pkexec' && n === PRIVILEGED_VERIFY_EXIT.BAD_EXPECTED) {
    return {
      ok: false,
      title: '更新清单校验值不可用',
      message: '更新清单里的 sha512 无法用于特权侧复验，已停止安装（未执行 dpkg）',
      hint: '请稍后重试；若持续出现，请到官网手动下载安装包。',
    };
  }
  if (kind === 'system-installer') {
    return {
      ok: false,
      title: '系统安装器未能完成安装',
      message: `系统 deb 安装器返回退出码 ${n}`,
      hint:
        '系统安装器已按当前用户身份直接运行（不套 pkexec，授权由安装器自己弹出）。' +
        '请在安装器里按提示完成安装；若没有弹出，可复制下面的命令在终端直接运行安装器，' +
        '或双击该 .deb 选择「软件包安装器」完成安装。',
    };
  }
  if (kind === 'immutable') {
    return {
      ok: false,
      title: '系统处于不可变模式',
      message: '当前系统是不可变系统（UOS/Deepin），未开启开发者模式时不允许安装 .deb',
      hint: '请到「控制中心 → 通用 → 开发者模式」开启后重启，再用系统 deb 安装器或终端安装；也可以直接用系统安装器打开该文件。',
    };
  }
  if (n === 126) {
    return {
      ok: false,
      title: '需要管理员授权',
      message: '管理员授权被取消或失败（pkexec 退出码 126）',
      hint: '重新点「更新」并在系统弹窗里输入密码；若没有弹窗，请确认桌面环境的 polkit 认证代理在运行。',
    };
  }
  if (n === 127) {
    return {
      ok: false,
      title: '系统里找不到 dpkg',
      message: '提权后无法执行 dpkg（pkexec 退出码 127）——当前系统可能不是 Debian 系（Ubuntu/Debian/deepin 才有 dpkg）',
      hint: '请改用 AppImage 版本，或按发行版方式安装；也可以复制下面的命令在终端手动安装（若系统确有 dpkg）。',
    };
  }
  if (n === -1) {
    return {
      ok: false,
      title: '安装程序未能启动',
      message: '安装进程没有正常启动（未能获得退出码）',
      hint: '请复制下面的命令在终端手动安装；若仍有问题，请打开日志反馈。',
    };
  }
  return {
    ok: false,
    title: '安装未完成',
    message: `安装过程返回退出码 ${n}`,
    hint: '可能缺少依赖或安装被中断。可复制下面的命令在终端手动安装——终端会显示 dpkg 的具体报错。',
  };
}

/**
 * 解析 `/etc/os-release`（v0.12.2：真机诊断缺这一条，只能靠猜）。
 * 只取诊断需要的三个字段；解析失败返回空对象（绝不抛——更新流程不该被诊断代码打断）。
 * @param {string} text
 * @returns {{id?: string, idLike?: string, name?: string}}
 */
export function parseOsRelease(text) {
  /** @type {{id?: string, idLike?: string, name?: string}} */
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (!m) continue;
    const key = m[1];
    const value = m[2].replace(/^["']|["']$/g, '');
    if (key === 'ID') out.id = value;
    else if (key === 'ID_LIKE') out.idLike = value;
    else if (key === 'PRETTY_NAME') out.name = value;
  }
  return out;
}

/**
 * 是否 Debian 系（能直接 `dpkg -i`）。用于在失败对话框里给出**可执行**的建议：
 * Debian 系 → 终端 `sudo dpkg -i`；非 Debian 系 → 改用 AppImage / 发行版安装方式。
 * @param {{id?: string, idLike?: string}} os
 * @returns {boolean}
 */
export function isDebianFamily(os) {
  const fam = String((os && (os.idLike || os.id)) || '').toLowerCase();
  return /debian|ubuntu/.test(fam);
}

/**
 * `.sig` 旁车文件的候选 URL（按顺序尝试）：feed 目录优先，安装包同目录兜底。
 * 线路选择后 base 跟着变（深圳镜像缺文件时由 main.js 再回退香港重试）。
 * @param {{sigName?: string, feedUrl?: string, updatesBase?: string}} input
 * @returns {string[]}
 */
export function sigUrlCandidates({ sigName = '', feedUrl = '', updatesBase = UPDATE_FEED_BASE } = {}) {
  const name = String(sigName ?? '').trim();
  /** @type {string[]} */
  const out = [];
  if (name) {
    const base = typeof updatesBase === 'string' && updatesBase.trim() ? updatesBase.trim() : UPDATE_FEED_BASE;
    out.push((base.endsWith('/') ? base : base + '/') + encodeURIComponent(name) + '.sig');
  }
  const url = String(feedUrl ?? '').trim();
  if (url) out.push(url + '.sig');
  return [...new Set(out)];
}

/**
 * 解析签名旁车文件（`.sig`）文本：取第一行非注释内容，去掉 `ed25519:` 前缀与所有空白。
 *
 * 我方 `.sig` 的两种既有写法都认（见 scripts/publish-update-sigs.mjs 与 update-verify.js）：
 *   `ed25519:<base64>` 或纯 `<base64>`。
 * 结果必须是解码后 **64 字节**（ed25519 签名恒为 64 字节）——长度不对视为不可用，返回 null。
 * @param {string} text
 * @returns {string | null} 规范化后的 base64；不可用返回 null
 */
export function parseSigFile(text) {
  if (typeof text !== 'string') return null;
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'));
  if (!line) return null;
  const value = line.replace(/^ed25519:/i, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const buf = Buffer.from(value, 'base64');
  if (buf.length !== 64) return null;
  return buf.toString('base64');
}
