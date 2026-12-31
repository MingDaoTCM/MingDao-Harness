// WebUI HTTP API 编排器（Phase C C1：按域拆分）。
// 职责：访问控制（token/Host/CSRF）→ 静态壳资源 → 按域分发路由。
// 域实现见 ./domains/（config/sessions/skills/schedule/sync/workspace/misc），
// 每个域导出 handle(ctx, deps, shared)：命中返回 true，未命中返回 false。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SECURITY_HEADERS } from '../constants.js';

import * as configDomain from './domains/config.js';
import * as sessionsDomain from './domains/sessions.js';
import * as skillsDomain from './domains/skills.js';
import * as scheduleDomain from './domains/schedule.js';
import * as syncDomain from './domains/sync.js';
import * as workspaceDomain from './domains/workspace.js';
import * as miscDomain from './domains/misc.js';

// 域分发顺序：路径互不重叠，顺序只影响可读性（杂项域兜底最后）
const DOMAINS = [configDomain, sessionsDomain, skillsDomain, scheduleDomain, syncDomain, workspaceDomain, miscDomain];

/** @param {any} deps */
export function createApiDispatch(deps) {
  const { json, readBody, validateRemoteUrl, isPrivateHost, authEnabled, tokenMatches, requestToken, trustedHost, INDEX_HTML } = deps;
  const MAX_API_BODY = 1024 * 1024; // 质检 A4：普通 JSON 接口 1MB；chat 保持 readBody 默认 40MB
  const shared = { json, readBody, MAX_API_BODY, validateRemoteUrl, isPrivateHost };

  const dispatch = async (/** @type {any} */ req, /** @type {any} */ res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    const method = req.method;

    // 访问控制（P1-3/P1-4）：token 校验覆盖数据与操作接口；壳页面与 PWA 静态资源公开
    // （壳不含任何数据，SPA 需要先加载才能读取 ?token=）；Host 白名单覆盖一切请求
    const isStaticAsset =
      p === '/' || p === '/index.html' || p === '/app.js' || p === '/util.js' || p === '/markdown-core.js' || p === '/app-projection.js' || p === '/content-projection.js' || p === '/agent-policy.js' || p === '/constants.js' || p === '/viewmodel.js' || p === '/preview.js' || p === '/capability-matrix.js' || p === '/favicon.ico' || p === '/icon.svg' || p === '/icon-192.png' || p === '/icon-512.png' || p === '/manifest.webmanifest' || p === '/sw.js';
    if (authEnabled && !isStaticAsset && !tokenMatches(requestToken(req, url))) {
      return json(res, 401, { error: '未授权：缺少或无效的访问令牌（地址需带 ?token=…，或请求头携带 X-MingDao-Token）' });
    }
    if (!trustedHost(req.headers.host)) {
      return json(res, 403, { error: 'Host 校验失败：请通过绑定地址访问（DNS rebinding 防护）' });
    }

    // v0.6.3（H-5 / H-6）：**跨站浏览器请求一律拒绝**。
    //
    // 威胁模型：默认 `mingdao web`（回环且未配置令牌）不校验令牌，靠"本机信任"。但浏览器的
    // 同源策略**不保护本机端口**：任意网页都能用 `<img>` / `fetch(...,{mode:'no-cors'})` 发起
    // 盲打请求（读不到响应，但副作用已经发生），而这类请求不带 Origin、也无法靠 Content-Type
    // 拦截——这正是 H-6 里"读取即删除的 GET /api/draft""带外呼的 GET /api/sync?refresh"的真实入口。
    //
    // `Sec-Fetch-Site` 是浏览器强制附加的**元数据头**，页面脚本无法伪造（属于 forbidden header）：
    //   · same-origin —— SPA 自己的请求（正常路径）
    //   · none        —— 地址栏直接访问 / 书签（正常路径）
    //   · cross-site  —— 其它站点发起的请求，**含 img/no-cors 盲打**
    //   · same-site   —— 同站但跨源（如子域）：同样按跨站处理
    // 因此拒绝 cross-site/same-site 就等于一次性关掉整条浏览器攻击面，且不改任何既有 UX。
    // 老浏览器不发这个头 → 缺失时按既有策略处理（不引入新的硬依赖）。
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    const isStaticShell = p === '/' || p === '/index.html' || p === '/app.js' || p === '/favicon.ico' || p === '/icon.svg' || p === '/manifest.webmanifest' || p === '/sw.js';
    const isNavigation = (method === 'GET' || method === 'HEAD') && isStaticShell;
    if ((site === 'cross-site' || site === 'same-site') && !isNavigation) {
      return json(res, 403, { error: '跨站请求被拒绝（Sec-Fetch-Site）。请从本机打开 WebUI 地址，不要从其它网页发起请求。' });
    }

    // CSRF 防护：Origin 校验覆盖**所有方法**（原先只覆盖非 GET）。同源 GET 不带 Origin，
    // 所以这条扩展不会误伤正常页面；它拦的是"带 Origin 的跨源 GET"（另一种盲打形态）。
    // POST 另需 JSON Content-Type（拦截表单/纯文本跨站盲提交）。
    // v0.4.7（T21）：HEAD 是安全方法（无请求体），此前落入「必须带 JSON Content-Type」分支 →
    // 对 /api/state 等做 HEAD 探活会拿到 415，破坏监控/反代脚本。与 GET 同等对待。
    {
      const origin = req.headers.origin;
      if (origin) {
        try {
          if (new URL(origin).host !== req.headers.host) return json(res, 403, { error: '跨源请求被拒绝' });
        } catch {
          return json(res, 403, { error: '非法 Origin' });
        }
      }
    }
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      const ct = String(req.headers['content-type'] || '');
      if (!ct.includes('application/json') && !ct.includes('text/plain')) {
        return json(res, 415, { error: '仅接受 JSON 请求体' });
      }
      if (ct.includes('text/plain')) {
        // text/plain 是经典 CSRF 向量（无需预检）：直接拒绝，要求 application/json
        return json(res, 415, { error: '请使用 application/json' });
      }
    }

    // —— 静态壳资源（公开；不经过域分发） ——
    // 质检 Q2/S5：SPA 外部 JS——从磁盘读取（与 index.html 同目录）。
    // v0.2.8 C2：app.js 拆分为 ES Modules（app.js / util.js / constants.js），统一从此处伺服。
    // v0.7.0 §1.2：viewmodel.js（纯视图模型）与 app.js 同目录、同源伺服（不新增接口，只加白名单）。
    // UI v2 §13.3：preview.js（交付物预览的纯计算层）与 app.js 同目录、同源伺服（只加白名单，不新增接口）。
    // UI v2 §4.8 / M3：capability-matrix.js（设置 › 能力与平台矩阵的单一真源）同源伺服（同样只加白名单）。
    // v0.13.2 U6：markdown-core.js（util/preview 共享的 Markdown 规则）同源伺服——漏加白名单会让
    // app.js 的 import 404，整个前端不初始化（视觉门禁在 #cfgBtn 点击处红）。
    // v0.16.0 A-2：共享投影实现迁至 src/content-projection.js（内核模块，src/web 之外）；浏览器侧
    // app-projection.js 的 re-export 会 import 同源 `/content-projection.js`，这里把它加入白名单并
    // 从 src/ 伺服（漏了 → 前端模块链 404，整个前端不初始化）；app-projection.js 自身仍是原路径。
    // v0.16.0：viewmodel.js re-export `../agent-policy.js`（内核模块）——浏览器解析为同源 `/agent-policy.js`，
    // 同样必须加入白名单并从 src/ 伺服，否则 viewmodel 模块链 401/404 → app.js 整体不初始化（视觉门禁
    // 在「点击 #cfgBtn 设置面板不打开」处红；已在 test/layering-guard.js 钉住）。
    const WEB_JS_FILES = new Set(['app.js', 'util.js', 'markdown-core.js', 'app-projection.js', 'content-projection.js', 'agent-policy.js', 'constants.js', 'viewmodel.js', 'preview.js', 'capability-matrix.js']);
    const WEB_ROOT_JS = new Set(['content-projection.js', 'agent-policy.js']);
    if (method === 'GET' && WEB_JS_FILES.has(p.slice(1))) {
      try {
        const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
        const js = fs.readFileSync(WEB_ROOT_JS.has(p.slice(1)) ? path.join(webDir, '..', p.slice(1)) : path.join(webDir, p.slice(1)), 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(js);
      } catch {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(p.slice(1) + ' 加载失败');
      }
      return;
    }
    if (method === 'GET' && (p === '/' || p === '/index.html')) {
      try {
        const html = fs.readFileSync(INDEX_HTML);
        // v0.4.6：HTML 壳同样下发安全头（frame-ancestors 不支持 meta，必须走 HTTP 头）
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS });
        res.end(html);
      } catch {
        json(res, 500, { error: '前端文件缺失' });
      }
      return;
    }
    // 统一品牌图标：浏览器标签页 /favicon.ico 直接返回 192 PNG
    if (method === 'GET' && (p === '/favicon.ico' || p === '/icon-192.png' || p === '/icon-512.png')) {
      try {
        // 图标真身在 src/web/icons/（routes 目录内无 icons/；Phase 2 拆分时路径未随迁——契约测试捕获）
        const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'icons', p === '/icon-512.png' ? 'icon-512.png' : 'icon-192.png');
        const buf = fs.readFileSync(file);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
        res.end(buf);
      } catch {
        json(res, 404, { error: 'icon missing' });
      }
      return;
    }
    // PWA 资源
    if (method === 'GET' && p === '/manifest.webmanifest') {
      res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8' });
      res.end(
        JSON.stringify({
          name: 'MingDao Harness',
          short_name: 'MingDao',
          description: 'MingDao-Harness 智能体框架 WebUI',
          start_url: '/',
          display: 'standalone',
          background_color: '#0f1115',
          theme_color: '#0f1115',
          icons: [
            { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
          ],
        })
      );
      return;
    }
    if (method === 'GET' && p === '/icon.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
      res.end(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0f1115"/><path d="M18 20h6v24h-6zM29 20h6v24h-6zM40 20h6v24h-6z" fill="#3ddc97"/><circle cx="43" cy="18" r="5" fill="#22b8cf"/></svg>`
      );
      return;
    }
    if (method === 'GET' && p === '/sw.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      // 缓存键去掉 query（?token= 不落缓存）；mingdao-v5：随 token 认证版本升版本号，强制替换旧 SW 缓存
      res.end(`self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!=='mingdao-v5').map(k=>caches.delete(k)))).then(()=>clients.claim())));self.addEventListener('fetch',e=>{if(e.request.method==='GET'&&new URL(e.request.url).origin===location.origin&&!e.request.url.includes('/api/')){const u=new URL(e.request.url);u.search='';e.respondWith(fetch(e.request).then(r=>{const c=r.clone();caches.open('mingdao-v5').then(cache=>cache.put(u.toString(),c));return r;}).catch(()=>caches.match(u.toString()).then(m=>m||caches.match('/'))));}});`);
      return;
    }

    // —— 域分发 ——
    const ctx = { req, res, method, p, url };
    for (const domain of DOMAINS) {
      if (await domain.handle(ctx, deps, shared)) return;
    }

    json(res, 404, { error: 'Not found' });
  };

  return dispatch;
}
