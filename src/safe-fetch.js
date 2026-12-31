// 带**逐跳 SSRF 复检**的文本下载——单一来源。
//
// 为什么要有这个模块（v0.6.2，第三方代码审计 P2-7）：
// 同一件事此前有**两份口径**——`skill-lib.js` 做了完整的逐跳复检
// （`redirect:'manual'` + 每跳 `isPrivateHost` + DNS 复检 + 跳数上限），
// 而 `skill-registry.js` 只写了 `fetch(url, { redirect: 'follow' })` 一把梭。
// 后者会自动跟随重定向且**每一跳都不复检**，于是「线上技能库索引 / 技能文件」这条路径
// 可以被重定向到内网（云元数据 169.254.169.254、内网服务、本机端口）。
// 同一个安全判定有两套口径，等于**最弱的那一套说了算**。
//
// 现在两处都走这里。新增下载路径也必须走这里——不要再写第二份。
import http from 'node:http';
import https from 'node:https';
// v0.6.7（三份 v0.6.6 审计报告）：判定与钉扎统一到 ssrf-guard.js 单一来源——
// 此前本模块从 tools/fetch.js 取判定，而 fetch 工具自己又写了一份更弱的（fail-open + 不钉 IP）。
import { resolveHostGuarded } from './ssrf-guard.js';
// v0.6.7（报告 3 的 M1）：本模块走 node:http(s)，**不经过 globalThis.fetch**，
// 因此出网闸门（config.net 白名单/记账）此前完全看不到这条出口——
// 「skill 下载 / registry 拉取 / 模型发现」三条自动路径成了闸门的盲区。
// 现在每一跳都显式过闸（与 src/sync.js 对 node:https 的做法同款：不经全局 fetch 就显式 decideEgress）。
import { guardEgress, prepareRedirectHeaders } from './net-guard.js';

/**
 * 重定向链的**可见日志**（v0.6.29 安全批 B1）。
 *
 * 为什么必须写 stderr 而不是只在返回值里：下载路径（技能库/模型发现）在自动流程里，
 * 用户看不到返回值。协议降级（https→http）尤其必须可见——它本身就是一次安全性下降，
 * 静默接受等于让用户以为"一直是 HTTPS"。跳数也一起打，重定向链变长时可被察觉。
 * @param {string} msg
 */
function logRedirect(/** @type {string} */ msg) {
  try {
    process.stderr.write(`[MingDao] ↪ ${msg}\n`);
  } catch {}
}

/**
 * 发一次 GET 并返回一个最小响应对象（status / headers / _res）。
 *
 * 为什么不用 `fetch`（审计 BUG-057）：`fetch` 不接受自定义 `lookup`，而本模块的安全模型要求
 * 「**校验过的那个 IP** 与**实际连接的 IP** 是同一个」。用 fetch 时 check 阶段 `lookup()` 解析一次、
 * 连接阶段 undici 再解析一次——两次独立解析之间，恶意权威 DNS 可以改答案（DNS rebinding），
 * 于是「校验通过」的域名连到了内网/云元数据端点。`node:http(s).request` 的 `lookup` 选项
 * 正好能把这个洞钉死，且不引入任何依赖（本项目零运行时依赖）。
 * @param {any} url @param {{ signal: any, headers: any, pinnedAddrs: string[]|null }} o
 */
function httpRequestOnce(url, { signal, headers, pinnedAddrs }) {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    /** @type {any} */
    const options = { method: 'GET', signal };
    if (headers) options.headers = headers;
    if (pinnedAddrs && pinnedAddrs.length) {
      // 连接阶段只允许连到这几个**已校验过**的地址（可按 opts.all 返回全部，交给内核挑）
      options.lookup = (/** @type {any} */ host, /** @type {any} */ o, /** @type {any} */ cb) => {
        const fam = (/** @type {string} */ a) => (a.includes(':') ? 6 : 4);
        if (o && o.all) cb(null, pinnedAddrs.map((a) => ({ address: a, family: fam(a) })));
        else cb(null, pinnedAddrs[0], fam(pinnedAddrs[0]));
      };
    }
    const req = mod.request(url, options, (/** @type {any} */ r) => {
      resolve({ status: r.statusCode || 0, headers: r.headers || {}, _res: r });
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * 带上限地读响应体（与 batch 的同名助手同源）：先看声明长度，再边读边累计。
 * @param {any} res @param {number} maxBytes @returns {Promise<string|null>}
 */
function readBodyCapped(res, maxBytes) {
  return new Promise((resolve, reject) => {
    let n = 0;
    /** @type {any[]} */
    const chunks = [];
    res.on('data', (/** @type {any} */ d) => {
      n += d.length;
      if (n > maxBytes) {
        try {
          res.destroy();
        } catch {}
        resolve(null);
        return;
      }
      chunks.push(d);
    });
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    res.on('error', reject);
  });
}

/**
 * 下载文本，逐跳做私网/回环判定（含 DNS 复检，防域名重绑定）。
 *
 * @param {any} url 目标 URL（字符串或 URL）
 * @param {{ timeoutMs?: number, maxBytes?: number, allowPrivate?: boolean, headers?: any, maxHops?: number, lookup?: any, signal?: any }} [opts]
 *   allowPrivate：**仅**用于「本地用户显式输入 URL」的场景（如 CLI `mingdao skill install <url>`），
 *   表示用户自担意图、允许内网地址；WebUI / registry 等自动路径必须保持 false。
 *   **只对首跳（以及与首跳同源的重定向）生效**——跨源重定向后按公网口径重新判定，
 *   否则「允许本机 Ollama」会变成「允许内网任意主机」（v0.6.29 安全批 B1）。
 *   maxHops：重定向链上限，默认 10。
 *   lookup：测试注入缝（转发给 ssrf-guard，用于离线证明"判定用解析后地址、连接用钉住地址"）。
 *   signal（v0.16.0 T-0）：外部 AbortSignal（工具 ctx 的实时 signal）。停止/看门狗 abort 时与内部
 *     超时共用同一条 abort 链路立即中断在途请求；但错误口径必须可区分——外部中止返回
 *     `{ error:'请求已中止', aborted:true }`，**不得**被说成「下载超时」。
 * @returns {Promise<{text?: string, status?: number, contentType?: string, headers?: any, error?: string, aborted?: boolean}>} 成功给 text/status/contentType；失败给 error（不抛异常，便于调用方统一处理）；v0.16.0 T-0：外部 signal 中止时额外带 aborted:true
 */
export async function safeFetchText(/** @type {any} */ url, opts = {}) {
  const { timeoutMs = 20000, maxBytes = 2 * 1024 * 1024, allowPrivate = false, headers = null, maxHops = 10, lookup: lookupImpl = null, signal: externalSignal = null } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  // v0.16.0 T-0：外部 signal → 同一个 ctrl.abort()（一条请求链只认这一个 controller）。
  const onExternalAbort = () => {
    try {
      ctrl.abort();
    } catch {}
  };
  if (externalSignal) {
    if (externalSignal.aborted) onExternalAbort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  try {
    let cur;
    try {
      cur = url instanceof URL ? url : new URL(String(url));
    } catch {
      return { error: 'URL 无效' };
    }
    // 首跳 origin：allowPrivate 的豁免**只对首跳本身**（以及首跳同源的重定向）成立。
    // 原因（v0.6.29 安全批 B1）：model-discovery 对用户自配的本地端点传 allowPrivate:true，
    // 若该端点返回 302 指向 169.254.169.254/内网，旧实现会把 allowPrivate 一路带过去，
    // 等于用户"允许本机模型"变成了"允许访问任意内网"。
    const firstOrigin = cur.origin;
    /** @type {any} */
    let outboundHeaders = headers;
    let redirects = 0;
    let res = /** @type {any} */ (null);
    for (let hop = 0; hop <= maxHops; hop += 1) {
      if (externalSignal?.aborted) return { error: '请求已中止', aborted: true };
      // 每一跳都要判定：初始地址与**每一个**重定向目标（判定 + fail-closed + IP 钉扎都在 ssrf-guard 里）。
      // allowPrivate 只在第 0 跳、或重定向后仍与首跳**同源**时生效——跨源后的目标一律按公网口径复检。
      const privateAllowed = allowPrivate && (hop === 0 || cur.origin === firstOrigin);
      const ch = String(cur.hostname || '').toLowerCase();
      const verdict = await resolveHostGuarded(ch, { allowPrivate: privateAllowed, lookup: lookupImpl });
      if (verdict.blocked) {
        if (hop > 0) return { error: `重定向目标被拒绝：${verdict.reason}` };
        return { error: verdict.reason };
      }
      // 出网闸门：本模块不经 globalThis.fetch，必须在这里显式过闸并记账（见顶部注释）
      const gate = guardEgress(cur.href);
      if (gate.blocked) return { error: gate.message };
      res = await httpRequestOnce(cur, { signal: ctrl.signal, headers: outboundHeaders, pinnedAddrs: verdict.pinned });
      if (res.status >= 300 && res.status < 400) {
        if (hop >= maxHops) return { error: `重定向次数超过上限（${maxHops} 跳）。` };
        const loc = res.headers['location'];
        if (!loc) break;
        let next;
        try {
          next = new URL(loc, cur);
        } catch {
          return { error: `非法重定向地址：${loc}` };
        }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          return { error: '重定向到非 http(s) 地址，已拒绝。' };
        }
        redirects += 1;
        if (cur.protocol === 'https:' && next.protocol === 'http:') {
          // 降级本身就要可见：即使源头/目标同主机，这也是从加密到明文的切换。
          logRedirect(`⚠ 协议降级 https→http（第 ${redirects} 跳）：${cur.href} → ${next.href}`);
        }
        // 跨源/降级/端口变化一律剥凭据头——判定与裁剪只此一份（net-guard.prepareRedirectHeaders），
        // safe-fetch 不再自己写第二套。同源保留（登录跳转、补斜杠不该丢 Authorization）。
        const prep = prepareRedirectHeaders(outboundHeaders, cur.href, next.href);
        if (prep.strip) {
          /** @type {Record<string,string>} */
          const kept = {};
          new Headers(prep.headers || {}).forEach((/** @type {string} */ v, /** @type {string} */ k) => {
            kept[k] = v;
          });
          outboundHeaders = kept;
          logRedirect(`跨源重定向（${prep.reason}，第 ${redirects} 跳）：已剥离凭据头 ${cur.origin} → ${next.origin}`);
        }
        logRedirect(`重定向 ${redirects}/${maxHops}：${cur.href} → ${next.href}`);
        cur = next;
        continue;
      }
      break;
    }
    if (redirects > 0) logRedirect(`重定向链结束：共 ${redirects} 跳`);
    if (!res) return { error: '下载失败：无响应' };
    if (res.status < 200 || res.status >= 300) return { error: `下载失败：HTTP ${res.status}` };
    // Content-Length 预检：超限直接拒绝，不再全量下载进内存
    const len = Number(res.headers['content-length']);
    if (Number.isFinite(len) && len > maxBytes) {
      try {
        res._res?.destroy();
      } catch {}
      return { error: '响应超过大小上限' };
    }
    const text = await readBodyCapped(res._res, maxBytes); // 边读边累计（不再先整份进内存）
    if (text == null) return { error: '响应超过大小上限' };
    // v0.6.7：把 status / contentType / headers 一并带回——fetch 工具（runFetch）迁入本模块后
    // 仍需向模型报告「HTTP 状态码 / 内容类型」，缺了这三个字段就只能编造。
    return { text, status: res.status, contentType: String(res.headers['content-type'] || ''), headers: res.headers };
  } catch (/** @type {any} */ e) {
    // v0.16.0 T-0：外部中止优先于超时文案（两者都表现为 AbortError；口径必须可区分）。
    if (externalSignal?.aborted) return { error: '请求已中止', aborted: true };
    return { error: e?.name === 'AbortError' ? `下载超时（${Math.round(timeoutMs / 1000)} 秒）` : String(e?.message || e) };
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      try {
        externalSignal.removeEventListener('abort', onExternalAbort);
      } catch {}
    }
  }
}
