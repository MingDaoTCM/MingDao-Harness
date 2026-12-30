// 更新包**来源签名**校验（审计 K-8 完整版 / 报告 §5.2 主线 B 第 2 条）。
//
// 为什么需要它（先把话说准）：
//   electron-updater 自带的 sha512 **不是**来源信任——它校验的是「下载到的字节」与
//   「**同一份 feed 提供的** latest*.yml 里的 sha512」是否一致。清单与包同源，同源即同谋：
//   谁控制了 feed（DNS / 主机 / CDN / 证书任一），谁就能同时换掉包与清单里的 sha512，
//   校验照样通过。探针 /tmp/probe-update-feed.mjs（未入库）跑过真实 desktop/main.js：
//     ① 投毒 feed + 攻击者自己算的 sha512 → 下载 → 校验 MATCH → quitAndInstall 被调用；
//     ② 只改字节不改清单（传输损坏）→ sha512 mismatch → 不安装。
//   即：sha512 只防传输损坏，**不防换了发布源**。本模块补的是后者：**来源**。
//
// 为什么是 ed25519（与 src/ledger.js 的账本来源签名同一取舍、同一套 crypto 约定）：
//   HMAC-SHA256 同样零依赖，但它的**验证密钥就是签名密钥**——任何能验签的人都获得了伪造能力，
//   与「把验证权交出去而不交出伪造能力」正好相反。ed25519 非对称：私钥只在离线机 / CI secret，
//   公钥可以公开（内置进客户端、也可以交给第三方复核）。签名对象是**安装包的原始字节**
//   （`crypto.sign(null, bytes, key)`，与 ledger 的封条签名同一写法）。
//
// 三态决策（decideUpdatePolicy，纯函数，便于逐条钉边界）：
//   · 有签名 + 验签通过            → 'install'           （可以装）
//   · 无签名 + **打包版默认**          → 'reject'（v0.11.0 起 fail-closed，见下）
//   · 无签名 + 显式 MINGDAO_ALLOW_UNSIGNED_UPDATE=1 → 'warn-and-install'（break-glass，日志显著告警）
//   · 无签名 + MINGDAO_REQUIRE_UPDATE_SIGNATURE=1 → 'reject'
//   · 有签名 + 验签失败 / 拿不到证据 → 'reject'           （一律拒绝，没有"忽略"选项）
//
// v0.11.0（桌面壳与发布工程审计 P1）：**默认档从 warn-and-install 改为 reject（仅打包版）**。
//   旧默认是 fail-open：feed 被控时攻击者只要删掉 `.sig` 并让它 404，这次更新就"降级成无签名"，
//   而客户端会提示后照装——即"控 feed 即控更新"。deb 通道（desktop/deb-update.js + main.js）
//   一直是 fail-closed，两条通道口径相反也让"来源校验"形同虚设。
//   现在：`app.isPackaged` 为真时**默认要求签名**；无签名 → 拒绝安装（弹窗写明原因 + 官网手动下载）。
//   发布链路故障时的人为放行只有一条显式路径：`MINGDAO_ALLOW_UNSIGNED_UPDATE=1`，
//   且日志会打显著告警（UI 也仍写"未验证来源签名"）。开发/本地（未打包）默认不要求签名，
//   避免本地跑 Electron 调试时必须伪造签名。
//
// **同一处诚实**：签名缺失时本模块仍无法区分"本来没签"与"签名被剥离"——所以默认必须拒绝，
// 放行只能由本机管理员显式决定（环境变量），而不是由 feed 决定（这正是旧默认的问题）。
// 发布侧要求：每次发版都必须把 `<安装包>.sig` 发到 feed（scripts/publish-update-sigs.mjs），
// 否则打包版客户端会拒绝该更新。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const UPDATE_SIG_ALG = 'ed25519';

/** feed 目录（与 desktop/electron-builder.yml 的 publish.url 同源，只用于取 `<包名>.sig`） */
export const UPDATE_FEED_BASE = 'https://harness.mingdao.ai/updates/';

/**
 * **内置**更新签名公钥（pin 在源码里，运行期绝不从网络取——从网络取公钥等于没 pin）。
 *
 * 替换方式（发行方启用签名时）：`node scripts/update-sign.mjs --keygen --out <离线目录>`，
 * 把打印出来的公钥 PEM 原样贴到这里；私钥按 docs/CODE-SIGNING.md §五 离线保管。
 *
 * 诚实标注：这把公钥对应的私钥在本轮**未保留**（生成后即弃，从未写盘、从未打印）——
 * 也就是说"有签名且验签通过"这条路径在**当前发布链路**下永远不会被走到；本轮先到位的是
 * **机制 + fail-closed 判据**。它同时保证：任何**别人**签的包（含攻击者）一律验不过 → reject。
 */
export const UPDATE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAH3hTAqAm8Lju/y49sIDxs8/QFZAxbMgo+0Q1en5GEyc=
-----END PUBLIC KEY-----`;

// v0.6.36（§CODE-SIGNING 五之补）：**密钥环**。
//
// 为什么需要它：签名一旦启用，`decideUpdatePolicy` 对"有签名但验不过"是 **reject**。
// 如果直接用新密钥签发、而存量客户端内置的还是旧公钥，那么**所有旧客户端会永久拒绝更新**——
// 比"没签名"严重得多。所以分两版走：
//   · 本版（0.6.36）：把**新旧两把公钥**都内置（旧 = UPDATE_PUBLIC_KEY_PEM，新 = 下面这把），
//     仍然**不发布** .sig；
//   · 下一版起（旧版已被覆盖）：用新私钥签发 .sig，旧客户端此时基本都已在本版上，能认。
// 私钥**不在仓内**：`~/.mingdao/update-signing-key.pem`（0600），发布时经 CI secret 注入。
export const UPDATE_PUBLIC_KEYS = Object.freeze([
  { id: 'legacy-2025', pem: UPDATE_PUBLIC_KEY_PEM, role: 'legacy' },
  {
    id: '2026-11',
    role: 'current',
    pem: `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEACsYjcXqbeXRT1DPkK/urizbKy8HstGTn7Of1Hsmfy2Y=
-----END PUBLIC KEY-----`,
  },
]);

/**
 * 用**密钥环**验签：任一内置公钥验过即通过（返回命中的 keyId）。
 * 与单密钥版本的区别只在"多试几把"，判定语义（字节、64 字节签名、ed25519）完全一致。
 * @param {{filePath?: string, bytes?: Buffer|Uint8Array|string, signatureB64?: string, keys?: Array<{id:string,pem:string}>}} [input]
 * @returns {{ok: boolean, reason?: string, keyId?: string|null, bytes?: number}}
 */
export function verifyArtifactSignatureWithKeyring({ filePath, bytes, signatureB64, keys } = {}) {
  const ring = Array.isArray(keys) && keys.length ? keys : UPDATE_PUBLIC_KEYS;
  /** @type {string[]} */
  const reasons = [];
  for (const k of ring) {
    const r = verifyArtifactSignature({ filePath, bytes, signatureB64, publicKeyPem: k.pem });
    if (r.ok) return { ...r, keyId: r.keyId || k.id };
    reasons.push(`${k.id}: ${r.reason || '验签失败'}`);
  }
  return { ok: false, reason: `密钥环里没有可验签的公钥（${reasons.join('；')}）`, keyId: null };
}

/**
 * 取本次校验用的公钥：默认**只**用内置常量。
 * `MINGDAO_UPDATE_PUBKEY_PEM` + `MINGDAO_UPDATE_ALLOW_PUBKEY_OVERRIDE=1` 是**显式**的开发/测试
 * 开关（两个都要给才生效；发布构建不得设置，见 CODE-SIGNING.md §五）。
 * @param {Record<string, string | undefined>} [env]
 * @returns {{pem: string, source: 'pinned'|'env-override'}}
 */
export function resolveUpdatePublicKeyPem(env = process.env) {
  const override = typeof env.MINGDAO_UPDATE_PUBKEY_PEM === 'string' ? env.MINGDAO_UPDATE_PUBKEY_PEM.trim() : '';
  if (override && env.MINGDAO_UPDATE_ALLOW_PUBKEY_OVERRIDE === '1') return { pem: override, source: 'env-override' };
  return { pem: UPDATE_PUBLIC_KEY_PEM, source: 'pinned' };
}

/** 是否要求"必须验签"（**只看环境变量**；打包版默认在 resolveUpdateSignaturePolicy 里给） */
export function requireSignatureFromEnv(env = process.env) {
  return String(env.MINGDAO_REQUIRE_UPDATE_SIGNATURE || '') === '1';
}

/**
 * v0.11.0（审计 P1）：**签名要求的唯一决策点**（纯函数，main.js 只把 app.isPackaged 传进来）。
 *
 * 规则（优先级从高到低）：
 *   ① `MINGDAO_ALLOW_UNSIGNED_UPDATE=1` → 不要求签名（break-glass），带显著告警；
 *   ② `MINGDAO_REQUIRE_UPDATE_SIGNATURE=1` → 要求签名（显式收紧，任何构建形态都生效）；
 *   ③ 否则按构建形态：**打包版要求签名**（fail-closed），开发/本地不要求。
 *
 * 为什么 ① 排在最前面：发布侧签名链路故障时，用户/运维必须有一条**本机可控**的恢复路径，
 * 而不是"等新版本"；但它是显式的、有日志告警的，**不是**旧默认那种"feed 说了算"的静默放行。
 * @param {{env?: Record<string, string | undefined>, packaged?: boolean}} [input]
 * @returns {{requireSignature: boolean, allowUnsigned: boolean, packaged: boolean, source: 'allow-unsigned'|'require-env'|'packaged-default'|'dev-default', warning: string}}
 */
export function resolveUpdateSignaturePolicy({ env = process.env, packaged = true } = {}) {
  const allowUnsigned = String(env.MINGDAO_ALLOW_UNSIGNED_UPDATE || '') === '1';
  const requireEnv = requireSignatureFromEnv(env);
  const isPackaged = packaged === true;
  /** @type {{requireSignature: boolean, allowUnsigned: boolean, packaged: boolean, source: 'allow-unsigned'|'require-env'|'packaged-default'|'dev-default', warning: string}} */
  let out;
  if (allowUnsigned) {
    out = {
      requireSignature: false,
      allowUnsigned: true,
      packaged: isPackaged,
      source: 'allow-unsigned',
      warning:
        '⚠ 安全告警：MINGDAO_ALLOW_UNSIGNED_UPDATE=1 已设置——本次运行**显式放行无来源签名的更新**。' +
        '这会把"更新源被投毒"的防线降级为仅 sha512（同源清单可被一起替换）；仅在发布侧签名故障、' +
        '且你确认当前网络可信时临时使用，用完请删除该环境变量。',
    };
  } else if (requireEnv) {
    out = { requireSignature: true, allowUnsigned: false, packaged: isPackaged, source: 'require-env', warning: '' };
  } else if (isPackaged) {
    out = {
      requireSignature: true,
      allowUnsigned: false,
      packaged: true,
      source: 'packaged-default',
      warning: '',
    };
  } else {
    out = {
      requireSignature: false,
      allowUnsigned: false,
      packaged: false,
      source: 'dev-default',
      warning: '开发/本地构建（未打包）：更新来源签名默认不强制（打包版默认强制）。',
    };
  }
  return out;
}

/**
 * 公钥指纹：SPKI DER 的 sha256 前 16 位（与 src/ledger.js 的 keyIdOf 同一约定）。
 * 它只用于**认人**（日志、比对"是不是换了一把密钥"），不是秘密。
 * @param {string | import('node:crypto').KeyObject} keyOrPem
 * @returns {string | null}
 */
export function keyIdOf(keyOrPem) {
  try {
    const key = keyOrPem && typeof keyOrPem === 'object' && typeof (/** @type {any} */ (keyOrPem).export) === 'function'
      ? /** @type {import('node:crypto').KeyObject} */ (keyOrPem)
      : crypto.createPublicKey(String(keyOrPem || ''));
    return crypto.createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16);
  } catch {
    return null;
  }
}

/**
 * 解析签名文本（`.sig` 文件内容 / yml 的签名字段）：取第一行非注释内容，允许 `ed25519:` 前缀。
 * ed25519 签名恒为 **64 字节**——长度不对就不是签名，早失败早拒绝。
 * @param {string} text
 * @returns {{ok: true, signatureB64: string} | {ok: false, reason: string}}
 */
export function parseSignatureText(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { ok: false, reason: '签名字段为空' };
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  if (!lines.length) return { ok: false, reason: '签名字段为空（只有注释行）' };
  const value = lines[0].replace(/^ed25519:/i, '').trim().replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]+=*$/.test(value)) return { ok: false, reason: '签名字段不是合法的 base64' };
  const buf = Buffer.from(value, 'base64');
  if (buf.length !== 64) return { ok: false, reason: `签名长度不是 64 字节（ed25519 恒为 64，实际 ${buf.length}）` };
  return { ok: true, signatureB64: buf.toString('base64') };
}

/** 签名的旁车文件路径：与安装包同目录同名 + `.sig`（发布侧 `scripts/update-sign.mjs --sign` 产出） */
export function signatureSidecarPath(filePath) {
  return String(filePath || '') + '.sig';
}

/**
 * 读本机旁车签名（离线包 / 自签发布包 / 测试用）。
 * @param {string} filePath
 * @returns {{ok: true, signatureB64: string, source: string} | {ok: false, reason: string}}
 */
export function readSignatureFile(filePath) {
  if (!filePath) return { ok: false, reason: '没有更新包路径，读不到 .sig' };
  const p = signatureSidecarPath(filePath);
  let text;
  try {
    text = fs.readFileSync(p, 'utf8');
  } catch {
    return { ok: false, reason: `本机没有签名文件 ${path.basename(p)}` };
  }
  const parsed = parseSignatureText(text);
  if (!parsed.ok) return { ok: false, reason: `签名文件 ${path.basename(p)} 不可用：${parsed.reason}` };
  return { ok: true, signatureB64: parsed.signatureB64, source: path.basename(p) };
}

/**
 * 校验安装包字节的 ed25519 来源签名。
 * @param {{filePath?: string, bytes?: Buffer | Uint8Array | string, signatureB64?: string, publicKeyPem?: string | import('node:crypto').KeyObject}} [input]
 * @returns {{ok: true, keyId: string | null, bytes: number} | {ok: false, reason: string}}
 */
export function verifyArtifactSignature({ filePath, bytes, signatureB64, publicKeyPem } = {}) {
  /** @type {Buffer} */
  let data;
  if (bytes !== undefined && bytes !== null) {
    data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  } else if (filePath) {
    try {
      data = fs.readFileSync(filePath);
    } catch (err) {
      return { ok: false, reason: `读不到更新包文件（${filePath}）：${errMessage(err)}` };
    }
  } else {
    return { ok: false, reason: '没有给出更新包：filePath 与 bytes 至少要有一个' };
  }
  const parsed = parseSignatureText(signatureB64 ?? '');
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  /** @type {import('node:crypto').KeyObject} */
  let key;
  try {
    key =
      publicKeyPem && typeof publicKeyPem === 'object' && typeof (/** @type {any} */ (publicKeyPem).export) === 'function'
        ? /** @type {import('node:crypto').KeyObject} */ (publicKeyPem)
        : crypto.createPublicKey(String(publicKeyPem || ''));
  } catch (err) {
    return { ok: false, reason: `公钥无法解析（${errMessage(err)}）——有签名但没有可用的可信公钥` };
  }
  if (key.asymmetricKeyType !== 'ed25519') {
    return { ok: false, reason: `公钥类型是 ${key.asymmetricKeyType ?? '未知'}，本版只认 ${UPDATE_SIG_ALG}` };
  }
  let ok = false;
  try {
    ok = crypto.verify(null, data, key, Buffer.from(parsed.signatureB64, 'base64'));
  } catch (err) {
    return { ok: false, reason: `验签过程出错：${errMessage(err)}` };
  }
  if (!ok) return { ok: false, reason: '签名与更新包字节不匹配（包被改过，或由另一把密钥签发）' };
  return { ok: true, keyId: keyIdOf(key), bytes: data.length };
}

/**
 * 三态决策（**纯函数**：只有这三个入参，便于逐条钉边界，见 test/smoke.js §135）。
 * 注意"有签名但拿不到 verifyResult"也归 reject——"无法确认来源"不等于通过。
 * @param {{hasSignature?: boolean, verifyResult?: {ok: boolean, reason?: string} | null, requireSignature?: boolean}} [input]
 * @returns {'install' | 'warn-and-install' | 'reject'}
 */
export function decideUpdatePolicy({ hasSignature, verifyResult, requireSignature } = {}) {
  const signed = hasSignature === true;
  const required = requireSignature === true;
  if (!signed) return required ? 'reject' : 'warn-and-install';
  if (verifyResult && verifyResult.ok === true) return 'install';
  return 'reject';
}

/**
 * 取签名载体，三个来源按优先级：① 清单内嵌（feed 把 signature 写进 latest*.yml）；
 * ② 本机旁车 `<包>.sig`；③ feed 目录同名 `<包>.sig`（发布侧正式载体，HTTPS 取公开数据）。
 *
 * **不要**把这里当成信任来源：攻击者控制的 feed 可以返回他自己的 .sig，也可以直接 404 把这次
 * 更新降级成"无签名"——降级后能不能装，由签名要求策略（打包版默认拒绝）决定（文件头已说明）。
 *
 * v0.11.0：`feedBases` 支持**按线路顺序**逐个取（选中线路优先、香港兜底）——旧实现写死香港，
 * 用户选了深圳线路后签名仍从香港取，镜像/跨境抖动会表现为"签名取不到"（打包版默认拒绝时即更新失败）。
 * @param {{filePath?: string, inlineSignature?: string, declaredSignature?: boolean, feedBase?: string, feedBases?: string[], timeoutMs?: number, fetchImpl?: typeof fetch}} [input]
 * @returns {Promise<{hasSignature: boolean, declared: boolean, signatureB64: string, source: string, reason: string}>}
 */
export async function collectUpdateSignature({
  filePath,
  inlineSignature,
  declaredSignature,
  feedBase = UPDATE_FEED_BASE,
  feedBases,
  timeoutMs = 8000,
  fetchImpl = globalThis.fetch,
} = {}) {
  const declared = declaredSignature === true;
  if (typeof inlineSignature === 'string' && inlineSignature.trim() !== '') {
    return { hasSignature: true, declared: true, signatureB64: inlineSignature.trim(), source: '更新清单内嵌', reason: '' };
  }
  const side = readSignatureFile(String(filePath || ''));
  if (side.ok) return { hasSignature: true, declared, signatureB64: side.signatureB64, source: side.source, reason: '' };
  if (filePath && typeof fetchImpl === 'function') {
    const bases = (Array.isArray(feedBases) && feedBases.length ? feedBases : [feedBase])
      .map((b) => String(b || '').trim())
      .filter(Boolean);
    const sigName = encodeURIComponent(path.basename(String(filePath))) + '.sig';
    let lastReason = '没有可用的 feed 基址';
    for (const base of bases) {
      /** @type {string} */
      let url;
      try {
        url = new URL(sigName, base).href;
      } catch {
        lastReason = `feed 基址非法：${base}`;
        continue;
      }
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        let text = '';
        try {
          const res = await fetchImpl(url, { signal: ctrl.signal, redirect: 'follow' });
          if (res && res.ok) text = await res.text();
        } finally {
          clearTimeout(timer);
        }
        const parsed = parseSignatureText(text);
        if (parsed.ok) {
          return { hasSignature: true, declared, signatureB64: parsed.signatureB64, source: 'feed 目录 ' + path.basename(url), reason: '' };
        }
        lastReason = `feed 未提供可用的 ${path.basename(url)}`;
      } catch (err) {
        lastReason = `取 ${path.basename(url)} 失败：${errMessage(err)}`;
      }
    }
    return { hasSignature: declared, declared, signatureB64: '', source: '无', reason: lastReason };
  }
  return { hasSignature: declared, declared, signatureB64: '', source: '无', reason: side.reason };
}

/**
 * 决策 + 文案的**单源**（main.js 只负责把它交给 dialog，避免"同一结论两处措辞"）。
 * @param {{decision: 'install'|'warn-and-install'|'reject', version?: string, keyId?: string | null, reason?: string, allowUnsigned?: boolean}} input
 * @returns {{allowInstall: boolean, type: 'info'|'warning', title: string, message: string, detail: string, buttons: string[], defaultId: number, cancelId: number, noLink: boolean}}
 */
export function buildUpdateNotice({ decision, version, keyId, reason, allowUnsigned }) {
  const v = String(version || '');
  const manual = '请从官网手动下载最新版本：https://harness.mingdao.ai/#downloads';
  if (decision === 'reject') {
    return {
      allowInstall: false,
      type: 'warning',
      title: '已拒绝安装此更新',
      message: '更新包来源不可信，已拒绝安装',
      detail: `${reason || '来源签名校验未通过'}\n\n${manual}\n（若你确认当前网络/代理被劫持，可换网络后重试。）`,
      buttons: ['知道了'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
  }
  if (decision === 'install') {
    return {
      allowInstall: true,
      type: 'info',
      title: '更新已就绪',
      message: `MingDao Harness v${v} 下载完成，重启应用即可完成更新`,
      detail: `更新包来源签名校验通过（${UPDATE_SIG_ALG} · keyId=${keyId ?? '?'}）。更新不会改动你的配置与会话。更新内容见官网：https://harness.mingdao.ai`,
      buttons: ['立即重启安装', '稍后'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    };
  }
  // v0.6.21（§3.72）：弹窗正文只留**两行**（结论 + 可操作入口），完整解释留在 evaluateUpdate 的 logLine。
  // v0.6.36（负责人实测）：用户把这条读成"没签名/没公证"，与 Apple 公证混为一谈。
  //   ——**这是两层不同的信任**：Apple 公证（Developer ID + notarize + staple）管"这个 .app 能不能运行"；
  //     而"更新来源签名"管"这个更新包是不是由我们的私钥签发"（防 feed 被投毒换源）。
  //   所以第一行明确写"Apple 公证不受影响"，避免再被误读成"没公证"。
  const platformHint =
    process.platform === 'darwin'
      ? 'macOS 的 Apple 公证不受影响（Apple 已校验并公证，可正常安装）'
      : '系统级代码签名不受影响（与更新来源签名是两件事）';
  return {
    allowInstall: true,
    type: 'warning',
    title: '更新已就绪（未验证来源签名）',
    message: `MingDao Harness v${v} 下载完成，重启应用即可完成更新`,
    detail:
      '本次更新未验证来源签名（没能取得本版更新的发布签名）——' +
      (allowUnsigned === true ? '已按**显式放行**策略安装（MINGDAO_ALLOW_UNSIGNED_UPDATE=1，日志有安全告警）' : '已按默认策略安装') +
      '；' + platformHint + '。\n' +
      '签名用于防范"更新源被投毒"；若你的环境要求必须验签，可设 MINGDAO_REQUIRE_UPDATE_SIGNATURE=1 拒绝；详情见日志与官网。',
    buttons: ['立即重启安装', '稍后'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  };
}

/**
 * 「下载完成 → 安装」之间那一道关：校验 + 决策 + 文案（main.js 调用它，smoke §135 直接测它）。
 * @param {{filePath?: string, bytes?: Buffer | Uint8Array | string, signatureB64?: string, declaredSignature?: boolean, publicKeyPem?: string | import('node:crypto').KeyObject, keys?: Array<{id:string, pem:string, role?:string}>, requireSignature?: boolean, allowUnsigned?: boolean, source?: string, version?: string}} [input]
 * @returns {{decision: 'install'|'warn-and-install'|'reject', hasSignature: boolean, verifyResult: {ok: boolean, reason?: string, keyId?: string | null} | null, keyId: string | null, reason: string | null, allowInstall: boolean, logLine: string, notice: ReturnType<typeof buildUpdateNotice>}}
 */
export function evaluateUpdate({
  filePath,
  bytes,
  signatureB64,
  declaredSignature,
  publicKeyPem,
  keys,
  requireSignature,
  allowUnsigned,
  source,
  version,
} = {}) {
  const declared = declaredSignature === true;
  const value = typeof signatureB64 === 'string' ? signatureB64.trim() : '';
  const hasSignature = declared || value !== '';
  /** @type {{ok: boolean, reason?: string, keyId?: string | null} | null} */
  let verifyResult = null;
  if (hasSignature) {
    verifyResult = value
      // v0.7.1（审计报告2 H-02）：主路径此前只传 legacy 单钥，导致 current 私钥签发的更新被误判「验签失败→拒绝」。
      // 这里改为：给了 keys（密钥环）就走环——任一内置公钥验过即通过并返回命中 keyId；否则回退单钥。
      ? (Array.isArray(keys) && keys.length
          ? verifyArtifactSignatureWithKeyring({ filePath, bytes, signatureB64: value, keys })
          : verifyArtifactSignature({ filePath, bytes, signatureB64: value, publicKeyPem }))
      : { ok: false, reason: '更新清单声明了签名，但签名字段为空——"拿不到证据"不等于"没问题"' };
  }
  const decision = decideUpdatePolicy({ hasSignature, verifyResult, requireSignature: requireSignature === true });
  const keyId = verifyResult && verifyResult.ok === true ? verifyResult.keyId ?? null : keyIdOf(publicKeyPem);
  const explicitlyAllowed = allowUnsigned === true;
  let reason = null;
  if (decision === 'reject') {
    reason = verifyResult && verifyResult.reason
      ? verifyResult.reason
      : '本次更新没有来源签名，而当前构建要求必须验签（打包版默认拒绝；如确需临时放行，设 MINGDAO_ALLOW_UNSIGNED_UPDATE=1，日志会显著告警）';
  } else if (decision === 'warn-and-install') {
    reason = explicitlyAllowed
      ? 'feed 未提供来源签名，且本机已用 MINGDAO_ALLOW_UNSIGNED_UPDATE=1 显式放行'
      : 'feed 未提供来源签名（或签名不可得）';
  }
  const where = source ? `，签名来源=${source}` : '';
  const logLine =
    decision === 'install'
      ? `更新来源校验：签名有效（${UPDATE_SIG_ALG}，keyId=${keyId ?? '?'}${where}）→ 允许安装`
      : decision === 'warn-and-install'
        ? (explicitlyAllowed
            ? '⚠ 安全告警：**未验证来源签名的更新被显式放行**（MINGDAO_ALLOW_UNSIGNED_UPDATE=1' + where + '）——' +
              '发布侧签名缺失/被剥离，本机管理员已选择放行。sha512 与清单同源，控 feed 者可同时替换包与清单；' +
              '请尽快确认发布侧签名链路恢复并删除该环境变量。本更新不会改动你的配置与会话。'
            : '') +
          // v0.6.21（§3.72）：弹窗精简成两行后，**完整解释必须落在这里**——否则"短了"就变成"少说了"。
          // 这一行就是弹窗里"详情见日志"指向的地方：未验证的事实、为什么无法证明来源、默认档为何放行、
          // 怎么变严、以及"不改配置与会话"的保证，一条不丢。
          `更新来源校验：**本次更新未验证来源签名**（${reason}${where}）→ 按默认档放行（可设 MINGDAO_REQUIRE_UPDATE_SIGNATURE=1 改为拒绝）。` +
          '完整说明：没能取得本版更新的发布签名，因此无法用密码学证明这个安装包确实来自官网；' +
          '更新源被投毒时，它与官方包无法区分。默认档放行是为了不掐死存量用户的自动更新（"feed 被投毒"低概率高影响，"更新永远装不上"必然发生）；' +
          '本更新不会改动你的配置与会话。更新内容见官网 https://harness.mingdao.ai/，判据与处置见 docs/CODE-SIGNING.md §五。'
        : `更新来源校验：拒绝安装（${reason}${where}）`;
  return {
    decision,
    hasSignature,
    verifyResult,
    keyId,
    reason,
    allowInstall: decision !== 'reject',
    logLine,
    notice: buildUpdateNotice({ decision, version, keyId, reason, allowUnsigned: explicitlyAllowed }),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// v0.13.2（审计 M-05(a)）：`autoInstallOnAppQuit` 的状态机（纯函数，main.js 只做赋值）。
//
// 漏洞窗口：electron-updater 的 `autoInstallOnAppQuit` **默认 true**。旧实现在 `update-downloaded`
// 里先 `await verifyDownloadedUpdate(info)`（取 `.sig` 要联网，可能几秒），只在**验签失败**分支
// 才把它置 false —— 验签等待期间用户退出，electron-updater 会按默认行为把**尚未验签**的包装上。
//
// 修法：在 `update-downloaded` 入口、**任何 await 之前**立刻置 false（state=entered），
// 之后只有用户点了「立即重启安装」（state=confirmed）才允许 true。其它任何状态都 false（fail-closed）。
// 状态机与"是否允许退出时安装"的唯一映射就是 `autoInstallOnAppQuitForState`——main.js 不自己写
// 第二个判据，测试直接走完整状态转移表（见 test/desktop-update-guard.js ⑩）。
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 「下载完成 → 安装」门禁状态（v0.13.2 / M-05(a)）。
 *   idle      还没收到 update-downloaded
 *   entered   刚进 update-downloaded、任何 await 之前（验签尚未完成）
 *   verified  来源验签通过、等待用户在就绪弹窗里确认
 *   rejected  来源验签拒绝（或安装前任何失败）
 *   cancelled 用户在就绪弹窗点了「稍后」/ 关掉弹窗
 *   confirmed 用户点了「立即重启安装」——**唯一**允许 `autoInstallOnAppQuit = true` 的状态
 */
export const UPDATE_INSTALL_GATE_STATES = Object.freeze(['idle', 'entered', 'verified', 'rejected', 'cancelled', 'confirmed']);

/**
 * 状态 → 是否允许 `autoInstallOnAppQuit`。**只有 confirmed 为 true**；未知/空状态一律 false。
 * @param {string} state
 * @returns {boolean}
 */
export function autoInstallOnAppQuitForState(state) {
  return state === 'confirmed';
}

/**
 * v0.14.1（macOS「立即重启安装」不重启不安装修复）：**用户确认安装时** `autoInstallOnAppQuit`
 * 的最终取值（平台感知，纯函数，main.js 只做赋值）。
 *
 * 背景（electron-updater 6.8.x `MacUpdater` 的真实语义，见 `out/MacUpdater.js`）：
 * - `doDownloadUpdate()` 下载完成时：`if (this.autoInstallOnAppQuit) nativeUpdater.checkForUpdates()`
 *   —— 让 Squirrel.Mac 从本地代理拉包；为 false 时**不拉**（`squirrelDownloadedUpdate` 停在 false）。
 * - `quitAndInstall()`：若还没拉包，先注册 native `update-downloaded` 监听，然后
 *   `if (!this.autoInstallOnAppQuit) nativeUpdater.checkForUpdates()` —— **只有 false 时才触发拉取**，
 *   拉完 `handleUpdateDownloaded()` → `nativeUpdater.quitAndInstall()`（真正退出并安装）。
 *
 * v0.13.2 M-05(a) 在 `update-downloaded` 入口置 false（安全初衷：验签 await 期间退出不得安装未验签包），
 * 于是下载完成时 Squirrel 没拉包；用户确认时又按 `confirmed` 把值改回 true，`quitAndInstall()` 里
 * 两个分支都不成立 → 什么都不发生（不退出、不安装；约 26s 后再次检查更新，死循环）。
 *
 * 修法：macOS 在确认时**保持 false**，让 `quitAndInstall()` 走 `!autoInstallOnAppQuit → checkForUpdates()`
 * 分支去拉**已经验签通过**的包；Windows/Linux（BaseUpdater）`quitAndInstall()` 直接 `install()` 不依赖该值，
 * 仍沿用状态机（confirmed → true）。非 macOS 只认状态机；未知状态/缺平台一律 fail-closed。
 *
 * @param {string} state
 * @param {string} [platform] `process.platform`
 * @returns {boolean}
 */
export function autoInstallOnAppQuitForConfirm(state, platform = 'win32') {
  if (platform === 'darwin') return false;
  return autoInstallOnAppQuitForState(state);
}

/**
 * 状态转移（纯函数，未定义的事件不改变状态——绝不"默认放行"）。
 * 关键不变量：从任何非 confirmed 状态，只有 `verified --confirm--> confirmed` 这一条路能到 true；
 * `entered --confirm-->` 仍是 entered（验签没回来之前不能确认）；`rejected/cancelled/confirmed` 是终态。
 * @param {string} state
 * @param {string} event download-complete | verify-pass | verify-reject | confirm | cancel
 * @returns {string}
 */
export function nextUpdateInstallState(state, event) {
  const s = String(state ?? '');
  const e = String(event ?? '');
  if (s === 'idle' && e === 'download-complete') return 'entered';
  if (s === 'entered') {
    if (e === 'verify-pass') return 'verified';
    if (e === 'verify-reject') return 'rejected';
    if (e === 'cancel') return 'cancelled';
  }
  if (s === 'verified') {
    if (e === 'confirm') return 'confirmed';
    if (e === 'cancel') return 'cancelled';
    if (e === 'verify-reject') return 'rejected';
  }
  return s;
}

/**
 * @param {unknown} err
 * @returns {string}
 */
function errMessage(err) {
  return String((/** @type {any} */ (err)?.message ?? err));
}
