// MDH-M-008（v0.12.6，v0.12.5 完整审计 M-08 / 修复任务清单 MDH-M-008）：
// 非回环 + 无 TLS 的同步服务默认**拒绝启动**（fail-closed），只有显式 SYNC_ALLOW_INSECURE=1 才放行，
// 且放行后必须**持续**输出风险日志（不是启动时警告一次就完事）。
//
// 旧行为：`runSyncServer` 在非回环 + 明文 HTTP 时只 `console.log` 一条告警，然后照常监听明文——
// 密码、设备 token、全部会话内容在网络上裸奔，部署方却只当它是"一条提示"。
// 新行为：
//   · 回环（127.0.0.1 / ::1 / localhost）HTTP 默认可启动（本机用法不受影响）；
//   · 非回环 + 无证书/私钥 → 默认抛清晰启动错误（直接运行 = 非零退出）；
//   · 只有 SYNC_ALLOW_INSECURE=1（严格等于 '1'）才允许非回环明文，并周期性重复风险告警
//     （默认 60s，SYNC_INSECURE_WARN_INTERVAL_MS 可调；server close 时清掉定时器）；
//   · 证书/私钥缺一仍 fail-closed；完整 TLS（含非回环）正常启动。
//
// 运行：node test/sync-tls-fence.js（真实启动/关闭同步服务 + 本地回环请求，离线）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const syncServerPath = path.join(root, 'src', 'sync-server.js');
const { runSyncServer } = await import(pathToFileURL(syncServerPath).href);

const realConsoleLog = console.log;
let passed = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  realConsoleLog(`  ✓ ${name}`);
};
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

// ---- 仅测试用的自签证书（CN=127.0.0.1，SAN IP:127.0.0.1/DNS:localhost；不是任何真实服务的凭据）----
// 客户端用 rejectUnauthorized:false 连接；服务端只关心 cert/key 可读且能建 TLS server。
const CERT_PEM = `-----BEGIN CERTIFICATE-----
MIICyTCCAbGgAwIBAgIJANxmfhQ28US8MA0GCSqGSIb3DQEBCwUAMBQxEjAQBgNV
BAMMCTEyNy4wLjAuMTAeFw0yNjEyMjAwNzM5MDNaFw0zNjEyMTcwNzM5MDNaMBQx
EjAQBgNVBAMMCTEyNy4wLjAuMTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoC
ggEBAMcK5kqeDfCvNQazjOmbTzJlIewGhCjyKEBzDC7nMaPtlTl6Ponu2Ryoil3C
JWq5szmHiiHjtbMWs/kUxnrbF9D8QyB0Z5JA30EoMeX94kLkMSKVIdeOV6r/49L7
wcJCn9ec4HxuOyqaev9lslH/Lr6NtM79pr8mfZ4UVWlep5jRuLhcSGB4B0l/a1wR
wFWqC9bB5iFTshEI+uaWZppf3BQ81Jv6eEt1+rzn4Z3qHpz/eYbiv5lHPpilUh6h
IEIBIHMBio2u9DhxCtL5yihZ1q46OYtiKlRb+gi74bwAs3E5ZPic4XWuja426guG
HtgIS1ipbEXhGJMtk/POXpsmTJkCAwEAAaMeMBwwGgYDVR0RBBMwEYcEfwAAAYIJ
bG9jYWxob3N0MA0GCSqGSIb3DQEBCwUAA4IBAQB05bZKBCvbGNyls+BWRpbmLmbx
pLPQQPf5rIJEFnrd9gOkM6Khbys5Mqzepo0dFQf0zLaCbzihaLBIVDt2n5Gvtz06
oqLv+y72IEAAkTB2XWrsjjB/GZ9ZuLzcdG2L4WJsb9g7XavOQSI+xiWAWqVALBhd
OB71rP1FbDIvKbm99mKo5d9Okdn9OTd3GqPgRB9DRnnfez/MOCpyzOygSDbANwyN
xFCd4+kQeC2hH9DbdHAUdHJimb1W40FLtbvgF/9TE3MkEHxKZhZqvRb1fwL+uoAL
/OpjmKrF1i0PzfyITUnf6upDAdJif157CmsTeDyLgdryNb5He67a0MTSEtw1
-----END CERTIFICATE-----
`;
const KEY_PEM = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDHCuZKng3wrzUG
s4zpm08yZSHsBoQo8ihAcwwu5zGj7ZU5ej6J7tkcqIpdwiVqubM5h4oh47WzFrP5
FMZ62xfQ/EMgdGeSQN9BKDHl/eJC5DEilSHXjleq/+PS+8HCQp/XnOB8bjsqmnr/
ZbJR/y6+jbTO/aa/Jn2eFFVpXqeY0bi4XEhgeAdJf2tcEcBVqgvWweYhU7IRCPrm
lmaaX9wUPNSb+nhLdfq85+Gd6h6c/3mG4r+ZRz6YpVIeoSBCASBzAYqNrvQ4cQrS
+cooWdauOjmLYipUW/oIu+G8ALNxOWT4nOF1ro2uNuoLhh7YCEtYqWxF4RiTLZPz
zl6bJkyZAgMBAAECggEAXbdDEPT0KVPFSr91ZHRsyJSXcTLsPP8vdpD0tozCcaWm
ciadlYIxFW5Bn72Osn525Wps3mIBpi3VVTyz6xqHTy3HSVulfFYxB9OuEtUEGGyq
udav1Xc+zdOn6CoDY7zM188UX2HjV77elKvEVxkoYC4GaMNDJJMx6CE4yeD4Vlnr
lum19yZTcTGZomwTwgkBiQ3RKVCbnTl4ddNNvyxxmCIGElqKZlzQNIeOGMqqThnM
LAHKrzDiTSxhoqO1gowT4woXEAiPh8HUjxhoJwQ18333rtGM7LpM3RDXS/P3Y68I
a4d0XEH8cRQHVRxZOne2vL3rnWDmmdQiZL5sUVndVQKBgQDuUpDGMBvxTQzmBZ9P
wDurQusPFHbeT2Ki4NqtnnitpXMmgOybaNFGR2g2NKnThKdwC3asoHYgHFMgDICe
JhJ7LPNEtQS63ru2y+v3QurTANAZjQI/j1gkFIhk3wnHthbUl58dpPDucyE+h+lF
b39YQB332Gv9E3n4tL+No/lmzwKBgQDVznWCfz0k2U3Av1+H652NxGLuHwqyvQlL
/YFaZt25uTNoKhk/WNbo3TRzJpvRVOxB0Nut0JutpY52NVvRR2ZuymhJh2WsztD+
b1S2xKS939+f4Ah1kKFLl8hLzOJRdIvaFk8HRnibdrb9Id4wOQOXtT2Ou5aKtISs
FsF8UeTwFwKBgQCT1xZGS6vZ2dFplA1K/NZHHIES3sAKkrZ+kfw1/fugxOUU+p9M
nQ5NiZiFH9BGDaGM6R+aYQRGUSvj0r2q3bVTQgQ7GAwyHF/YOtJLlfB0KqntX8MI
SNUFtNMTuCSqBjRNdy1Wx25KjZMO5mL4Fv2pckTk7hW3bfCZLw8xP4pEkwKBgAjP
yn4HWnDDV/YCrSA/8K1gE6e2tc0qB1EPcJ5WMPsvi9PWMFYxBiJww3GffLqC4n3P
6s3eFBxy/00V4+PbKniUdPnaz7DwkSJ7WiVyM0v0BxZiuFaIEG26IrIlDorG3+Cs
HLOzDtNxcBc8pxibsO82tAPG7WxoBjPFeFH0WhgfAoGAPVHlbBiEJUSbCOEZXBKH
WpXk4WKpQ2Ko/lSNrQ4M/DIHDtl+Ghstk0m9QR8NSV4j59NovA8yY+KoCc7wDZZ+
SbHWKQfMdaFEs7tri0ev+qVd1Bl4oix2u17Rz0mL8l+fXo6svgc0tn8qFgr+cNz/
pT+4xiwIQZVLmq9XNci/Njc=
-----END PRIVATE KEY-----
`;

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-sync-tls-'));
const certPath = path.join(tmpRoot, 'cert.pem');
const keyPath = path.join(tmpRoot, 'key.pem');
fs.writeFileSync(certPath, CERT_PEM, { mode: 0o600 });
fs.writeFileSync(keyPath, KEY_PEM, { mode: 0o600 });

/** 起服务并等 listening，返回端口。 @param {any} srv */
async function awaitListening(srv) {
  if (!srv.listening) {
    await new Promise((resolve, reject) => {
      srv.once('listening', resolve);
      srv.once('error', reject);
    });
  }
  const addr = srv.address();
  return addr && typeof addr === 'object' ? addr.port : 0;
}

/** @param {any} srv */
async function stop(srv) {
  srv.closeAllConnections?.();
  await new Promise((resolve) => srv.close(() => resolve(undefined)));
}

/** 本地 HTTP/HTTPS GET（TLS 用自签证书，rejectUnauthorized:false）。 @param {number} port @param {string} pathname @param {{tls?: boolean}} [opts] */
function getJson(port, pathname, opts = {}) {
  const mod = opts.tls ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(
      { host: '127.0.0.1', port, path: pathname, method: 'GET', agent: false, rejectUnauthorized: false, headers: { Connection: 'close' } },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d) => (text += d));
        res.on('end', () => {
          /** @type {any} */
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {}
          resolve({ status: Number(res.statusCode), text, json });
        });
      }
    );
    req.setTimeout(4000, () => req.destroy(new Error(`请求超时：${pathname}`)));
    req.on('error', reject);
    req.end();
  });
}

/** 捕获 console.log（风险告警走 console.log）。 */
function startCapture() {
  /** @type {string[]} */
  const lines = [];
  console.log = (/** @type {any[]} */ ...args) => {
    lines.push(args.map((a) => String(a)).join(' '));
  };
  return {
    lines,
    stop() {
      console.log = realConsoleLog;
    },
  };
}

/** 以「非回环且无 TLS」调用 runSyncServer：必须 throw；若没 throw 则关掉泄漏的 server 再判失败。 @param {any} opts */
async function expectRefused(opts) {
  let srv = null;
  /** @type {any} */
  let err = null;
  try {
    srv = runSyncServer(opts);
  } catch (e) {
    err = e;
  }
  if (srv) await stop(srv);
  assert.ok(err, `应拒绝启动（${JSON.stringify({ host: opts.host })}）——实际没有抛错`);
  return String(err?.message || err);
}

/** 新建一个隔离的临时数据目录。 */
const mkDataDir = () => fs.mkdtempSync(path.join(tmpRoot, 'data-'));

const savedEnv = {
  allow: process.env.SYNC_ALLOW_INSECURE,
  interval: process.env.SYNC_INSECURE_WARN_INTERVAL_MS,
};
const restoreEnv = () => {
  if (savedEnv.allow === undefined) delete process.env.SYNC_ALLOW_INSECURE;
  else process.env.SYNC_ALLOW_INSECURE = savedEnv.allow;
  if (savedEnv.interval === undefined) delete process.env.SYNC_INSECURE_WARN_INTERVAL_MS;
  else process.env.SYNC_INSECURE_WARN_INTERVAL_MS = savedEnv.interval;
};

try {
  // =========================================================================
  // ① 回环 + 无 TLS：默认可启动（本机用法不受影响），/healthz 可用
  // =========================================================================
  {
    delete process.env.SYNC_ALLOW_INSECURE;
    const dir = mkDataDir();
    const srv = runSyncServer({ port: 0, host: '127.0.0.1', dataDir: dir });
    try {
      const port = await awaitListening(srv);
      const r = await getJson(port, '/healthz');
      assert.equal(r.status, 200, 'T1：回环 HTTP 应可启动并响应 /healthz');
      assert.equal(r.json?.ok, true, 'T1：/healthz 应返回 ok:true');
    } finally {
      await stop(srv);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  ok('① 回环（127.0.0.1）HTTP 默认仍可启动，/healthz 200');

  // =========================================================================
  // ② 非回环 + 无 TLS：默认拒绝启动，错误信息清晰（含原因/配置项/显式例外）
  // =========================================================================
  {
    delete process.env.SYNC_ALLOW_INSECURE;
    const dir = mkDataDir();
    const msg = await expectRefused({ port: 0, host: '0.0.0.0', dataDir: dir });
    assert.match(msg, /拒绝启动/, 'T2：错误应明确说"拒绝启动"');
    assert.match(msg, /非回环|不是回环/, 'T2：错误应点明非回环地址');
    assert.match(msg, /SYNC_CERT/, 'T2：错误应提示配置 SYNC_CERT');
    assert.match(msg, /SYNC_ALLOW_INSECURE=1/, 'T2：错误应说明唯一显式例外（SYNC_ALLOW_INSECURE=1）');
    fs.rmSync(dir, { recursive: true, force: true });
  }
  ok('② 非回环 + 无 TLS：默认抛出清晰启动错误（拒绝启动/非回环/SYNC_CERT/SYNC_ALLOW_INSECURE=1）');

  // =========================================================================
  // ③ 子进程直接运行：非回环无 TLS → 进程非零退出，stderr/stdout 有清晰错误
  // =========================================================================
  {
    const dir = mkDataDir();
    const env = { ...process.env, SYNC_HOST: '0.0.0.0', SYNC_PORT: '0', SYNC_DATA_DIR: dir };
    delete env.SYNC_CERT;
    delete env.SYNC_KEY;
    delete env.SYNC_ALLOW_INSECURE;
    const r = spawnSync(process.execPath, [syncServerPath], { encoding: 'utf8', env, timeout: 20000 });
    const out = `${r.stdout || ''}\n${r.stderr || ''}`;
    assert.ok(r.status !== 0, `T3：非回环无 TLS 直接运行必须非零退出（实际 status=${r.status} signal=${r.signal}）`);
    assert.match(out, /拒绝启动/, 'T3：退出前应输出清晰的拒绝启动错误');
    assert.match(out, /SYNC_ALLOW_INSECURE=1/, 'T3：错误应说明显式例外如何开启');
    fs.rmSync(dir, { recursive: true, force: true });
  }
  ok('③ 进程级：SYNC_HOST=0.0.0.0 无 TLS 直接运行 → 非零退出 + 清晰错误文案');

  // =========================================================================
  // ④ 显式例外 SYNC_ALLOW_INSECURE=1：可启动，且风险日志**持续**输出（≥2 次），close 后停止
  // =========================================================================
  {
    process.env.SYNC_ALLOW_INSECURE = '1';
    process.env.SYNC_INSECURE_WARN_INTERVAL_MS = '25';
    const dir = mkDataDir();
    const cap = startCapture();
    let srv = null;
    try {
      srv = runSyncServer({ port: 0, host: '0.0.0.0', dataDir: dir });
      const port = await awaitListening(srv);
      const r = await getJson(port, '/healthz');
      assert.equal(r.status, 200, 'T4：显式例外下非回环 HTTP 应可启动');
      const countWarn = () => cap.lines.filter((l) => l.includes('安全警告') && l.includes('非回环')).length;
      const t0 = Date.now();
      while (countWarn() < 2 && Date.now() - t0 < 2000) await sleep(20);
      assert.ok(countWarn() >= 2, `T4：风险告警必须持续输出（≥2 次，实际 ${countWarn()} 次）`);
      assert.ok(cap.lines.some((l) => l.includes('SYNC_ALLOW_INSECURE=1')), 'T4：告警应点明这是 SYNC_ALLOW_INSECURE=1 显式允许');
      assert.ok(cap.lines.some((l) => l.includes('明文')), 'T4：告警应点明明文风险');
      await stop(srv);
      srv = null;
      const atClose = cap.lines.length;
      await sleep(150);
      assert.equal(cap.lines.length, atClose, 'T4：server.close() 后告警定时器必须清掉（不得继续输出）');
    } finally {
      if (srv) await stop(srv);
      cap.stop();
      delete process.env.SYNC_ALLOW_INSECURE;
      delete process.env.SYNC_INSECURE_WARN_INTERVAL_MS;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  ok('④ 显式 SYNC_ALLOW_INSECURE=1：非回环 HTTP 可启动，风险日志持续输出 ≥2 次，close 后定时器停止');

  // =========================================================================
  // ⑤ 显式例外只认严格 '1'：'true' / '0' 等仍拒绝（不能悄悄放宽）
  // =========================================================================
  {
    for (const val of ['true', '0', 'yes']) {
      process.env.SYNC_ALLOW_INSECURE = val;
      const dir = mkDataDir();
      try {
        await expectRefused({ port: 0, host: '0.0.0.0', dataDir: dir });
      } finally {
        delete process.env.SYNC_ALLOW_INSECURE;
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }
  ok("⑤ SYNC_ALLOW_INSECURE 只认严格 '1'：'true'/'0'/'yes' 仍拒绝启动");

  // =========================================================================
  // ⑥ 完整 TLS：即使非回环也正常启动（HTTPS 请求成功、无明文安全告警）
  // =========================================================================
  {
    delete process.env.SYNC_ALLOW_INSECURE;
    const dir = mkDataDir();
    const cap = startCapture();
    let srv = null;
    try {
      srv = runSyncServer({ port: 0, host: '0.0.0.0', dataDir: dir, cert: certPath, key: keyPath });
      const port = await awaitListening(srv);
      const r = await getJson(port, '/healthz', { tls: true });
      assert.equal(r.status, 200, 'T6：完整 TLS 下 HTTPS /healthz 应 200');
      assert.equal(r.json?.ok, true, 'T6：HTTPS /healthz 应返回 ok:true');
      assert.ok(!cap.lines.some((l) => l.includes('安全警告')), 'T6：TLS 模式不应出现明文安全告警');
      assert.ok(cap.lines.some((l) => l.includes('HTTPS 模式')), 'T6：启动日志应标明 HTTPS 模式');
    } finally {
      if (srv) await stop(srv);
      cap.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  ok('⑥ 完整 TLS（非回环 0.0.0.0）：HTTPS 正常启动并响应 /healthz，无明文告警');

  // =========================================================================
  // ⑦ 证书/私钥缺一：仍 fail-closed（回环与非回环都一样）
  // =========================================================================
  {
    delete process.env.SYNC_ALLOW_INSECURE;
    for (const host of ['127.0.0.1', '0.0.0.0']) {
      for (const [label, extra] of [['只给 cert', { cert: certPath }], ['只给 key', { key: keyPath }]]) {
        const dir = mkDataDir();
        try {
          let srv = null;
          /** @type {any} */
          let err = null;
          try {
            srv = runSyncServer({ port: 0, host, dataDir: dir, ...extra });
          } catch (e) {
            err = e;
          }
          if (srv) await stop(srv);
          assert.ok(err, `T7：host=${host} ${label} 必须拒绝启动`);
          assert.match(String(err?.message || err), /TLS 配置不完整/, `T7：host=${host} ${label} 应报 TLS 配置不完整`);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }
    }
  }
  ok('⑦ 证书/私钥缺一仍 fail-closed（回环与非回环 × 只给 cert / 只给 key 共 4 例）');

  realConsoleLog(`\nsync-tls-fence：全部通过（${passed} 组） ✓`);
} finally {
  console.log = realConsoleLog;
  restoreEnv();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
