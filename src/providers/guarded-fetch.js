// Provider 的逐跳 SSRF 防护抓取（v0.13.0 M-04）。
//
// 缺陷（v0.12.5 审计 M-04）：自定义 provider 的地址只在**保存时**用 validateRemoteUrl 校验一次；
// 运行时 openai-compatible 直接 `fetch(url)`，undici 默认 `redirect:'follow'` 自动跟 3xx 且
// 每一跳都不复检。于是「配置一个公网端点，随后由它 302 到 169.254.169.254 或内网服务」
// 就能绕过仅保存时的检查；跨源跳转还会把 Authorization 原样带给重定向目标。
//
// 修法：provider 出口统一走这里——`redirect:'manual'` 自己逐跳跟随，每跳目标都过
// ssrf-guard.resolveHostGuarded（字面量私网/元数据 + 域名解析后逐地址判定 + 元数据无开关），
// 重定向跨源时按 net-guard.prepareRedirectHeaders 的反向白名单剥离凭据头（Authorization、
// x-api-key 等一律不跨源）。出网闸门（config.net）：钉扎传输不走 globalThis.fetch，所以每跳显式
// guardEgress（与 safe-fetch 同款，block 即拒、warn 记账）；替身 fetch 路径则由 net-guard 的包装
// 按同一份策略判定 + 记账（本模块带 redirect:'manual'，它不会二次跟随）。
//
// 传输层：
//   · **默认（生产）**：原生 globalThis.fetch 走 `node:http(s).request` + `lookup` 钉扎——
//     连接阶段只连 resolveHostGuarded 解析并校验过的地址（与 safe-fetch 同口径的 DNS 钉扎，
//     防 check/connect 两次解析之间的 DNS rebinding），POST 正文与 SSE 流直接由 IncomingMessage
//     包装成 Response 交回调用方；出网闸门（config.net）在本模块显式 guardEgress（因为绕过了
//     net-guard 对 globalThis.fetch 的包装）。
//   · **替身 fetch 注入缝**：`opts.fetchImpl` 显式传入，或 globalThis.fetch 已被替换（测试/嵌入方
//     的桩，如 smoke §142 云端并发、provider-cli-hardening §④ sawFrame）时，改用该 fetch 实现；
//     逐跳 SSRF / 跨源剥头仍由本模块负责（不回退到裸 fetch）。没有这个缝，既有回归会全部失效。
//   首跳 DNS 解析失败不在这里硬拒（否则离线测试桩/企业 split-horizon 端点会被误杀；连接层同样会
//   失败）；**重定向目标一律 fail-closed**（DNS 解析失败 = 拒绝）。对 IP 字面量、元数据地址、
//   解析到私网的域名，首跳同样拒绝。
//
// 本地/显式内网模型：`allowPrivate`（createProvider 由 isLocalBaseUrl 与
// customModels.<name>.local/isLocal 计算）只豁免**首跳及同源重定向**——与 safe-fetch 的
// v0.6.29 B1 口径一致；跨源跳转后一律按公网口径复检，元数据地址永远拒绝。

import http from 'node:http';
import https from 'node:https';
import { resolveHostGuarded } from '../ssrf-guard.js';
import { prepareRedirectHeaders, guardEgress, isInstalled } from '../net-guard.js';

// 模块加载时的原生 fetch（用于判断 globalThis.fetch 是否被替身替换；见顶部「替身 fetch 注入缝」）。
const NATIVE_FETCH = globalThis.fetch;

/** 把 node:http 的原始 IncomingMessage 挂在 Response 上（Node 18 的 undici `body.cancel()` 缺陷用，见 discard）。 */
const RAW_RESPONSE = Symbol('mdhGuardedRawResponse');

/**
 * 把一次已通过 SSRF 校验的 URL 用 node:http(s) 发出（POST 正文 / SSE 流式响应），
 * 并把 `pinned` 地址钉给连接层（lookup 只返回校验过的地址，杜绝二次解析）。
 *
 * @param {URL} url @param {any} init @param {string[]|null} pinned
 * @returns {Promise<Response>}
 */
function pinnedHttpFetch(/** @type {URL} */ url, /** @type {any} */ init, /** @type {string[]|null} */ pinned) {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    /** @type {Record<string,string>} */
    const headers = {};
    new Headers(init?.headers || {}).forEach((v, k) => {
      headers[k] = v;
    });
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'connection')) headers.connection = 'close';
    /** @type {any} */
    const options = { method: String(init?.method || 'GET').toUpperCase(), headers, agent: false };
    if (init?.signal) options.signal = init.signal;
    if (pinned && pinned.length) {
      options.lookup = (/** @type {any} */ _host, /** @type {any} */ o, /** @type {any} */ cb) => {
        const fam = (/** @type {string} */ a) => (a.includes(':') ? 6 : 4);
        if (o && o.all) cb(null, pinned.map((a) => ({ address: a, family: fam(a) })));
        else {
          // v0.13.0（CI node18 实测 M-04-B14）：Node 18 的 autoSelectFamily 默认关闭 → net 只向
          // lookup 要**一个**地址（不带 all）。ubuntu 上 `localhost` 解析顺序 ::1 在前，只拿 ::1
          // 会连不上只监听 127.0.0.1 的本地模型端点（ECONNREFUSED ::1）。无 all 时优先 IPv4，
          // 没有 IPv4 再用第一个（同原行为）；Node 20+ 走 all 分支（Happy Eyeballs 两个都试）。
          const first = pinned.find((a) => !a.includes(':')) || pinned[0];
          cb(null, first, fam(first));
        }
      };
    }
    /** @type {any} */
    let req;
    try {
      req = mod.request(url, options, (/** @type {any} */ res) => {
        const status = Number(res.statusCode) || 0;
        /** @type {Headers} */
        const h = new Headers();
        for (const [k, v] of Object.entries(res.headers || {})) {
          if (v === undefined) continue;
          if (Array.isArray(v)) for (const x of v) h.append(k, String(x));
          else h.append(k, String(v));
        }
        // 无正文状态：Response 构造器不接受带 body 的 204/205/304。
        if (status === 204 || status === 205 || status === 304) {
          try {
            res.resume();
          } catch {}
          const noBody = new Response(null, { status, headers: h });
          /** @type {any} */ (noBody)[RAW_RESPONSE] = res;
          resolve(noBody);
          return;
        }
        // 响应的**读体阶段**被 abort（首帧后的流式空闲超时 / 用户中断）：node:http 的 socket 被销毁后
        // 读流只给 `Error: aborted`；把 signal.reason 传给 res.destroy 才能让 reader.read() 以
        // `流式响应空闲超限…` 拒绝（与原生 fetch 的 signal.reason 语义对齐）。
        const sig = init?.signal;
        if (sig) {
          const reasonOf = () =>
            sig.reason instanceof Error ? sig.reason : new Error(String(sig.reason ?? 'The operation was aborted'));
          const onAbort = () => {
            try {
              res.destroy(reasonOf());
            } catch {}
          };
          if (sig.aborted) onAbort();
          else sig.addEventListener('abort', onAbort, { once: true });
          res.once('close', () => {
            try {
              sig.removeEventListener('abort', onAbort);
            } catch {}
          });
        }
        const resp = new Response(/** @type {any} */ (res), { status, headers: h });
        /** @type {any} */ (resp)[RAW_RESPONSE] = res;
        resolve(resp);
      });
    } catch (e) {
      reject(e);
      return;
    }
    req.on('error', (/** @type {any} */ err) => {
      // 超时/取消是用 `AbortController.abort(new Error('首 token 等待超限…'))` 表达的：原生 fetch 会以
      // `signal.reason` 拒绝；node:http 只抛 ABORT_ERR。必须还原 reason，否则 provider 的超时文案
      // （首 token / 流式空闲 / 总时长超限）会被吞成 "fetch failed: ABORT_ERR"。
      if (init?.signal?.aborted) {
        reject(init.signal.reason instanceof Error ? init.signal.reason : new Error(String(init.signal.reason ?? 'The operation was aborted')));
        return;
      }
      // 与 fetch 的失败形态对齐：provider 的重试判定看 "fetch failed" / ECONNRESET / 超时。
      reject(new Error(`fetch failed: ${err?.code ? err.code + ' ' : ''}${err?.message || err}`));
    });
    const body = init?.body;
    if (body !== undefined && body !== null) {
      if (typeof body === 'string' || Buffer.isBuffer(body)) req.write(body);
      else if (body instanceof Uint8Array) req.write(Buffer.from(body));
      else if (body instanceof ArrayBuffer) req.write(Buffer.from(body));
      else {
        try {
          req.destroy();
        } catch {}
        reject(new Error('guardedFetch: 不支持的请求正文类型（仅 string/Buffer/Uint8Array）'));
        return;
      }
    }
    req.end();
  });
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** 释放重定向响应体，避免连接堆积。 @param {any} res */
async function discard(/** @type {any} */ res) {
  // v0.13.0（Node 18 实测）：对 `new Response(IncomingMessage)` 调 `body.cancel()` 会触发 Node 18
  // undici 的 `ERR_INVALID_STATE: Controller is already closed`——异步、catch 不住的进程级崩溃；
  // 只在**重定向跳**的 discard 上出现（读完的 reader.cancel 没事）。对 node:http 响应直接 destroy
  // 底层 IncomingMessage（等价地释放连接）；非 node:http 的 Response 仍走 body.cancel()。
  const raw = res && res[RAW_RESPONSE];
  if (raw && typeof raw.destroy === 'function') {
    try { raw.destroy(); } catch {}
    return;
  }
  try {
    await res?.body?.cancel?.();
  } catch {}
}

/**
 * 带逐跳 SSRF 复检的 fetch（仅 http/https）。
 *
 * @param {any} url 目标 URL（字符串或 URL）
 * @param {any} [init] fetch init（method/headers/body/signal…）
 * @param {{
 *   fetchImpl?: any,      // 测试注入缝：替身 fetch（默认 globalThis.fetch，调用时取）
 *   lookup?: any,         // 测试注入缝：转发给 ssrf-guard.resolveHostGuarded
 *   allowPrivate?: boolean, // 首跳/同源重定向是否允许私网（本地/显式内网模型）
 *   maxHops?: number,     // 重定向上限，默认 5
 * }} [opts]
 * @returns {Promise<any>} 最终（非 3xx）响应；SSRF 拦截/超跳/非法跳抛 Error。
 */
export async function guardedFetch(/** @type {any} */ url, /** @type {any} */ init = {}, /** @type {any} */ opts = {}) {
  const injected = typeof opts?.fetchImpl === 'function';
  const fetchImpl = injected ? opts.fetchImpl : globalThis.fetch;
  // 钉扎模式：没注入替身 fetch，且全局 fetch 仍是原生实现（或 net-guard 闸门已安装 = 只包装了原生 fetch）。
  // globalThis.fetch 被替换成桩（测试/嵌入方）时尊重它——逐跳校验与剥头仍走本模块，不裸调。
  const usePinned = !injected && (globalThis.fetch === NATIVE_FETCH || isInstalled());
  const maxHops = Number.isInteger(opts?.maxHops) && opts.maxHops >= 0 ? opts.maxHops : 5;
  /** @type {URL} */
  let curUrl;
  try {
    curUrl = url instanceof URL ? new URL(url.href) : new URL(String(url));
  } catch {
    throw new Error(`URL 无效：${String(url).slice(0, 120)}`);
  }
  if (curUrl.protocol !== 'http:' && curUrl.protocol !== 'https:') {
    throw new Error(`仅支持 http(s) 端点：${curUrl.protocol}`);
  }
  const firstOrigin = curUrl.origin;
  const allowPrivateBase = opts?.allowPrivate === true;
  // 注意：**不要**把 init.headers 预先转成 Headers 实例——替身 fetch（大量既有回归）会按普通对象
  // 读 `init.headers.Authorization`；真实 fetch 两种形态都接受。只在跨源裁剪时（prepareRedirectHeaders
  // 返回新 Headers）才替换；pinnedHttpFetch 内部自行归一。
  /** @type {any} */
  let curInit = { ...(init || {}), redirect: 'manual' };
  for (let hop = 0; hop <= maxHops; hop += 1) {
    // 已取消（用户 Ctrl+C / 超时计时器）→ 直接以 signal.reason 拒绝，不再解析 DNS/发请求。
    if (init?.signal?.aborted) {
      throw init.signal.reason instanceof Error ? init.signal.reason : new Error(String(init.signal.reason ?? 'The operation was aborted'));
    }
    // allowPrivate 只对首跳及与首跳**同源**的重定向生效（跨源/改端口/降级后按公网口径重判）。
    const privateAllowed = allowPrivateBase && (hop === 0 || curUrl.origin === firstOrigin);
    const verdict = await resolveHostGuarded(curUrl.hostname, { allowPrivate: privateAllowed, lookup: opts?.lookup });
    if (verdict.blocked) {
      // 首跳 DNS 解析失败：不把「上游/离线 DNS 不可用」当成硬拒绝（此处不是模型配置攻击面，
      // 连接层同样会失败）；**重定向目标**的 DNS 失败必须 fail-closed。字面量私网/元数据在首跳同样拒。
      const firstHopDnsMiss = hop === 0 && verdict.kind === 'dns-error';
      if (!firstHopDnsMiss) {
        throw new Error(`${hop > 0 ? '重定向目标被拒绝：' : ''}${verdict.reason}`);
      }
    }
    if (usePinned) {
      // 走 node:http(s) 绕过了 net-guard 对 globalThis.fetch 的包装 → 每一跳显式过出网闸门（与 safe-fetch 同款）。
      const gate = guardEgress(curUrl.href);
      if (gate.blocked) throw new Error(gate.message);
    }
    const res = usePinned ? await pinnedHttpFetch(curUrl, curInit, verdict.pinned) : await fetchImpl(curUrl.toString(), curInit);
    if (!REDIRECT_STATUSES.has(res.status)) return res;
    const loc = res.headers?.get?.('location');
    if (!loc) return res;
    if (hop >= maxHops) {
      await discard(res);
      throw new Error(`重定向次数超过上限（${maxHops} 跳），已中止`);
    }
    /** @type {URL} */
    let next;
    try {
      next = new URL(loc, curUrl);
    } catch {
      await discard(res);
      throw new Error(`非法重定向地址：${String(loc).slice(0, 120)}`);
    }
    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      await discard(res);
      throw new Error(`重定向到非 http(s) 地址，已拒绝：${next.protocol}`);
    }
    // 方法语义按 fetch 规范：303 一律转 GET；301/302 对 POST 转 GET（丢正文与正文相关头）；
    // 307/308 保持方法与正文（provider 的 POST 走 307/308 才能保持）。
    const method = String(curInit?.method || 'GET').toUpperCase();
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
      const { body: _drop, ...rest } = curInit || {};
      const h = new Headers(rest.headers || {});
      h.delete('content-type');
      h.delete('content-length');
      curInit = { ...rest, method: 'GET', headers: h };
    }
    // 跨源/降级/端口变化 → 按反向白名单裁掉凭据头（Authorization、x-api-key 等一律不跨源）。
    const prep = prepareRedirectHeaders(curInit?.headers, curUrl.toString(), next.toString());
    if (prep.strip) curInit = { ...curInit, headers: prep.headers };
    await discard(res);
    curUrl = next;
  }
  // 循环只在 hop <= maxHops 时运行；走到这里说明 maxHops 次重定向后仍被要求再跳。
  throw new Error(`重定向次数超过上限（${maxHops} 跳），已中止`);
}
