// `scripts/verify-release.mjs` 的三态分类单测（v0.6.26 §3.95）。
//
// 为什么单独一套：这条脚本是发版收尾的**最后一道闸**，而它自己刚从两次误报里出来：
// ① v0.6.24 把一次 `git ls-remote` 超时渲染成「四平台未对齐」（exit 1），负责人据差点误判发布坏了；
// ② peel 失败后回退比较未 peel 的 tag 对象（`d2788e96`），与 main 的提交比较必然不等 → 假失败。
// 本套件不连网、不起服务：只 import 脚本导出的纯函数，用桩计数钉住
// 「mismatch 不重试 / unreachable 才重试 / 超时归 unreachable / peel 失败不回退比较」。
//
// 运行：node test/verify-release.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const M = await import(pathToFileURL(path.join(root, 'scripts', 'verify-release.mjs')).href);
const {
  STATUS,
  EXIT,
  SUCCESS_LINE,
  classifyChecks,
  formatSummary,
  makeMainCheck,
  makeTagCheck,
  makeAlignmentCheck,
  makeLocalAlignmentCheck,
  makeReleaseAssetsCheck,
  makeSigReachabilityCheck,
  makeFeedManifestCheck,
  makeNpmLatestCheck,
  missingReleaseAssets,
  parseFeedVersion,
  requiredReleaseAssets,
  withRetry,
  parseArgs,
  isTimeoutError,
  isUnreachableError,
  isUnreachableHttp,
} = M;

let passed = 0;
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ 校验[${name}]`);
};

const A = 'b25169968d618811f83d531327ad5ca62c262f33';
const B = 'd2788e96aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const C = '1696b02fbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

/** 全绿基线：三平台 main/tag 同 SHA + Release 齐备 + npm 已发。 */
const greenChecks = () => [
  { platform: 'GitHub', item: 'main', expected: A, actual: A, status: STATUS.OK, ok: true },
  { platform: 'GitHub', item: 'tag v0.6.26', expected: A, actual: A, status: STATUS.OK, ok: true },
  { platform: 'Gitee', item: 'main', expected: A, actual: A, status: STATUS.OK, ok: true },
  { platform: 'Gitee', item: 'tag v0.6.26', expected: A, actual: A, status: STATUS.OK, ok: true },
  { platform: 'GitCode', item: 'main', expected: A, actual: A, status: STATUS.OK, ok: true },
  { platform: 'GitCode', item: 'tag v0.6.26', expected: A, actual: A, status: STATUS.OK, ok: true },
  { platform: 'GitHub', item: 'Release', expected: '存在且带安装包附件', actual: '存在（附件 14 个）', status: STATUS.OK, ok: true },
  { platform: 'Gitee', item: 'Release', expected: '存在', actual: '存在（v0.6.26）', status: STATUS.OK, ok: true },
  { platform: 'GitCode', item: 'Release', expected: '存在', actual: '存在（v0.6.26）', status: STATUS.OK, ok: true },
  { platform: 'npm', item: '已发布 0.6.26', expected: '是', actual: '是', status: STATUS.OK, ok: true },
  { platform: 'npm', item: 'dist-tags.latest', expected: '0.6.26（回填版可为其他）', actual: '0.6.26', status: STATUS.OK, ok: true, warn: false },
];

// —— ① 全绿 → 0，成功文案必须与旧版逐字一致 ——
{
  const c = classifyChecks(greenChecks());
  assert.equal(c.exitCode, EXIT.OK, '全绿必须 exit 0');
  assert.equal(c.mismatches.length, 0, '全绿不应有 mismatch');
  assert.equal(c.unreachable.length, 0, '全绿不应有 unreachable');
  const s = formatSummary(c, { version: '0.6.26', retry: 2, timeoutMs: 20000 });
  assert.ok(s.out.includes(SUCCESS_LINE), `成功输出必须保持「${SUCCESS_LINE}」（发版脚本靠 grep 它）`);
  assert.equal(s.err.length, 0, '全绿不应写 stderr');
  ok('① 全绿 → exit 0，成功文案保持 ✓ 四平台一致…');
}

// —— ② 一个 mismatch → 1（是真的不一致，不是网络） ——
{
  const bad = greenChecks();
  bad[1] = { ...bad[1], actual: C, status: STATUS.MISMATCH, ok: false };
  const c = classifyChecks(bad);
  assert.equal(c.exitCode, EXIT.MISMATCH, '一个 mismatch 必须 exit 1');
  assert.equal(c.mismatches.length, 1, 'mismatch 必须计数 1');
  assert.equal(c.unreachable.length, 0, 'mismatch 不得混入 unreachable');
  const text = formatSummary(c, { version: '0.6.26' }).err.join('\n');
  assert.ok(text.includes('四平台未对齐'), 'mismatch 文案必须说「不一致/未对齐」');
  assert.ok(text.includes('这不算发布完成'), 'mismatch 必须明确「这不算发布完成」');
  assert.ok(!text.includes('不是发布失败'), 'mismatch 不得被说成「不是发布失败」');
  ok('② 一个 mismatch → exit 1（文案「不一致、不算发布完成」）');
}

// —— ③ 一个 unreachable → 2，文案必须说「不是发布失败」并给重试建议 ——
{
  const net = greenChecks();
  net[0] = {
    platform: 'GitHub',
    item: 'main',
    expected: A,
    actual: '取不到（网络/服务不可达）：spawnSync git ETIMEDOUT',
    status: STATUS.UNREACHABLE,
    ok: false,
  };
  const c = classifyChecks(net);
  assert.equal(c.exitCode, EXIT.UNREACHABLE, '一个 unreachable 必须 exit 2（不是 1）');
  assert.equal(c.unreachable.length, 1, 'unreachable 必须计数 1');
  assert.equal(c.mismatches.length, 0, 'unreachable 不得混入 mismatch');
  const text = formatSummary(c, { version: '0.6.26', retry: 2, timeoutMs: 20000 }).err.join('\n');
  assert.ok(text.includes('不是发布失败'), 'unreachable 文案必须写明「不是发布失败」');
  assert.ok(text.includes('重试'), 'unreachable 文案必须给出重试建议');
  assert.ok(!text.includes('四平台未对齐'), 'unreachable 不得被渲染成「未对齐」');
  ok('③ 一个 unreachable → exit 2，文案含「不是发布失败」与重试建议');
}

// —— ④ peel 失败 → 2，绝不回退比较 tag 对象 ——
{
  // 正常 peeled：按提交比，同 → ok
  const peeledOk = makeTagCheck({ platform: 'GitHub', tag: 'v0.6.26', localTag: A, peeled: { sha: A, error: null } });
  assert.equal(peeledOk.status, STATUS.OK, 'peeled SHA 相同应 ok');

  // peel 拿不到、未 peel 得到 tag 对象 B：不得判 mismatch，必须 unreachable
  const peelFail = makeTagCheck({
    platform: 'Gitee',
    tag: 'v0.6.26',
    localTag: A,
    peeled: { sha: null, error: null },
    unpeeled: { sha: B, error: null },
  });
  assert.equal(peelFail.status, STATUS.UNREACHABLE, 'peel 失败必须按 unreachable（exit 2），不得回退比较 tag 对象');
  assert.notEqual(peelFail.status, STATUS.MISMATCH, 'peel 失败不得产生「不一致」（tag 对象 ≠ 提交是必然的，不是发布问题）');
  assert.ok(String(peelFail.actual).includes('无法确定 tag 指向的提交'), 'peel 失败文案必须说明「无法确定 tag 指向的提交」');
  assert.notEqual(String(peelFail.actual), B, '不得把未 peel 的 tag 对象当作实得 SHA 去比较');
  const cPeel = classifyChecks([peelFail]);
  assert.equal(cPeel.exitCode, EXIT.UNREACHABLE, 'peel 失败必须 exit 2');
  assert.equal(cPeel.mismatches.length, 0, 'peel 失败不得产生 mismatch');

  // API 拿到 peeled 提交：按提交判断（同 → ok，不同 → 真 mismatch）
  const viaApi = makeTagCheck({ platform: 'GitHub', tag: 'v0.6.26', localTag: A, peeled: { sha: null }, unpeeled: { sha: B }, apiPeel: { sha: A } });
  assert.equal(viaApi.status, STATUS.OK, 'API 取到 peeled SHA 后应按提交比较（同 → ok）');
  const apiDiff = makeTagCheck({ platform: 'GitHub', tag: 'v0.6.26', localTag: A, peeled: { sha: null }, unpeeled: { sha: B }, apiPeel: { sha: C } });
  assert.equal(apiDiff.status, STATUS.MISMATCH, 'API 解析出的提交真的不同时，必须 exit 1');
  const apiFail = makeTagCheck({ platform: 'GitHub', tag: 'v0.6.26', localTag: A, peeled: { sha: null }, unpeeled: { sha: B }, apiPeel: { sha: null, error: 'HTTP 503' } });
  assert.equal(apiFail.status, STATUS.UNREACHABLE, 'API 也取不到时仍按 unreachable');

  // 轻量 tag：未 peel 的 SHA 恰好是提交 → ok（不算 peel 失败）
  const lightweight = makeTagCheck({ platform: 'Gitee', tag: 'v0.6.26', localTag: A, peeled: { sha: null }, unpeeled: { sha: A } });
  assert.equal(lightweight.status, STATUS.OK, '轻量 tag 的未 peel SHA 就是提交，应 ok');

  // 真·不同提交（peeled 读到且不同）仍然要能报 mismatch
  const realDiff = makeTagCheck({ platform: 'GitHub', tag: 'v0.6.26', localTag: A, peeled: { sha: C } });
  assert.equal(realDiff.status, STATUS.MISMATCH, 'peeled 提交真的不同必须 mismatch');
  ok('④ peel 失败 → exit 2（不回退比较 tag 对象；API 可取则按提交判断）');
}

// —— ⑤ --retry 只对 unreachable 生效（桩计数） ——
{
  const count = { ok: 0, mismatch: 0, unreachable: 0, flaky: 0 };
  const sleep = async () => {};
  const rOk = await withRetry(async () => {
    count.ok += 1;
    return { status: STATUS.OK };
  }, { retries: 3, baseDelayMs: 10, sleep });
  assert.equal(rOk.attempts, 1, 'ok 不允许重试');
  assert.equal(count.ok, 1, 'ok 只应调用一次');

  const rMismatch = await withRetry(async () => {
    count.mismatch += 1;
    return { status: STATUS.MISMATCH };
  }, { retries: 3, baseDelayMs: 10, sleep });
  assert.equal(rMismatch.attempts, 1, 'mismatch 不允许重试（重试只服务于网络抖动）');
  assert.equal(count.mismatch, 1, 'mismatch 只应调用一次');

  const rUnreachable = await withRetry(async () => {
    count.unreachable += 1;
    return { status: STATUS.UNREACHABLE };
  }, { retries: 2, baseDelayMs: 10, sleep });
  assert.equal(rUnreachable.attempts, 3, 'unreachable 必须按 --retry 重试（1 次初始 + 2 次重试）');
  assert.equal(count.unreachable, 3, 'unreachable 应实际调用 3 次');

  const delays = [];
  const rFlaky = await withRetry(async () => {
    count.flaky += 1;
    return count.flaky < 3 ? { status: STATUS.UNREACHABLE } : { status: STATUS.OK };
  }, { retries: 2, baseDelayMs: 100, sleep: async (ms) => delays.push(ms) });
  assert.equal(rFlaky.attempts, 3, '抖动两次后成功应共 3 次');
  assert.deepEqual(delays, [100, 200], '重试必须指数退避（100ms → 200ms）');

  assert.equal(parseArgs([], '0.6.26').retry, 2, '--retry 默认 2');
  assert.equal(parseArgs(['--retry', '5'], '0.6.26').retry, 5, '--retry N 应生效');
  assert.equal(parseArgs(['--retry=4'], '0.6.26').retry, 4, '--retry=N 也应生效');
  assert.equal(parseArgs(['--timeout-ms=1234'], '0.6.26').timeoutMs, 1234, '--timeout-ms N 应生效');
  assert.equal(parseArgs([], '0.6.26').timeoutMs, 20000, '--timeout-ms 应有默认值');
  ok('⑤ --retry 只对 unreachable 生效（mismatch/ok 不重试；指数退避）');
}

// —— ⑥ 超时归类为 unreachable（不是 mismatch） ——
{
  assert.ok(isTimeoutError({ code: 'ETIMEDOUT', message: 'spawnSync git ETIMEDOUT' }), 'ETIMEDOUT 必须识别为超时');
  assert.ok(isTimeoutError('spawnSync git ETIMEDOUT'), '字符串形式的超时也必须识别');
  assert.ok(isUnreachableError({ code: 'ETIMEDOUT' }), '超时必须归入 unreachable');
  assert.ok(isUnreachableError({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND github.com' }), 'DNS 失败必须归入 unreachable');

  const timeoutMain = makeMainCheck({ platform: 'GitHub', localMain: A, read: { sha: null, error: 'spawnSync git ETIMEDOUT' } });
  assert.equal(timeoutMain.status, STATUS.UNREACHABLE, '超时必须归类为 unreachable（不是 mismatch）');
  assert.ok(String(timeoutMain.actual).includes('取不到（网络/服务不可达）'), '超时文案必须标「取不到（网络/服务不可达）」');
  assert.equal(classifyChecks([timeoutMain]).exitCode, EXIT.UNREACHABLE, '超时 → exit 2');

  assert.equal(isUnreachableHttp(0), true, 'fetch 抛错（status 0）是 unreachable');
  assert.equal(isUnreachableHttp(503), true, 'HTTP 503 是 unreachable');
  assert.equal(isUnreachableHttp(429), true, 'HTTP 429（限流）是 unreachable');
  assert.equal(isUnreachableHttp(404), false, 'HTTP 404 是「Release 缺失」，必须 mismatch');
  // 任何 git 读失败都是「取不到」：TLS/代理/凭据问题不是「远端 SHA 与本地不同」，
  // 归成 mismatch 会重复 v0.6.24 那类误报（读失败 ≠ 读到不同 SHA）。
  assert.equal(makeMainCheck({ platform: 'Gitee', localMain: A, read: { sha: null, error: 'fatal: could not read Username' } }).status, STATUS.UNREACHABLE, '任何 git 读失败（含 TLS/代理/凭据）都归 unreachable，不是 mismatch');
  ok('⑥ 超时/读失败 → unreachable/exit 2（HTTP 5xx 同；404 仍是 mismatch）');
}

// —— ⑦ v0.11.0（审计 P1）：Release 必需资产逐一存在（不再只判"附件>0"） ——
{
  const req = requiredReleaseAssets('0.10.1');
  assert.equal(req.installers.length, 7, '必须列出 7 个平台安装包（win 1 / linux 2 / mac 4）');
  assert.equal(req.signatures.length, 7, '必须列出 7 个 .sig（每个安装包一个）');
  assert.equal(req.manifests.length, 2, 'GitHub 渠道清单 latest.yml / latest-linux.yml 必须存在');
  assert.ok(req.installers.includes('mingdao-setup-0.10.1-x64.exe'), 'Windows NSIS 名字必须与 electron-builder artifactName 一致');
  assert.ok(req.installers.includes('mingdao-0.10.1-x86_64.AppImage'));
  assert.ok(req.installers.includes('mingdao-0.10.1-amd64.deb'));
  assert.ok(req.installers.includes('MingDao.Harness-0.10.1-arm64-mac.zip'));

  const all = [...req.installers, ...req.signatures, ...req.manifests].map((name) => ({ name }));
  const complete = makeReleaseAssetsCheck({ platform: 'GitHub', assets: all, version: '0.10.1' });
  assert.equal(complete.status, STATUS.OK, '必需资产齐备必须 ok');
  assert.ok(String(complete.actual).includes('7 .sig'));

  // PoC 场景：附件数 > 0（旧脚本据此判绿），但 7 个 .sig 全缺 → 必须 mismatch
  const noSig = all.filter((a) => !a.name.endsWith('.sig'));
  const miss = missingReleaseAssets(noSig, '0.10.1');
  assert.equal(miss.groups.signatures.length, 7, '7 个 .sig 缺失必须逐一列出');
  const bad = makeReleaseAssetsCheck({ platform: 'GitHub', assets: noSig, version: '0.10.1' });
  assert.equal(bad.status, STATUS.MISMATCH, '"附件>0 但 .sig 全缺"必须 mismatch（旧版正是这里假绿）');
  assert.ok(String(bad.actual).includes('.sig'), '文案必须点明缺的是 .sig');
  assert.equal(classifyChecks([bad]).exitCode, EXIT.MISMATCH, '缺必需资产必须 exit 1');

  // 别的版本的资产不能顶数
  const wrong = [...requiredReleaseAssets('0.10.10').installers].map((name) => ({ name }));
  assert.equal(missingReleaseAssets(wrong, '0.10.1').groups.installers.length, 7, '0.10.10 的资产不得被当成 0.10.1');
  ok('⑦ Release 必需资产：7 安装包 + 7 .sig + 2 清单逐一比对；"附件>0"不再能假绿');
}

// —— ⑧ v0.11.0（审计 P1）：main == tag == 本地 HEAD ——
{
  // 旧 PoC：tag 与 main 各自"等于本地对应值"，但彼此不同 → 旧版仍然打印"main 与 tag 同 SHA"。
  const cross = makeAlignmentCheck({ platform: 'GitHub', tag: 'v0.10.1', mainSha: A, tagSha: B, localHead: A });
  assert.equal(cross.status, STATUS.MISMATCH, 'tag≠main 必须 mismatch（旧版从不比对二者）');
  assert.ok(String(cross.actual).includes('≠ tag'), '文案必须点明 main 与 tag 不同');
  assert.equal(classifyChecks([cross]).exitCode, EXIT.MISMATCH, 'tag≠main → exit 1');

  const headAhead = makeAlignmentCheck({ platform: 'Gitee', tag: 'v0.10.1', mainSha: A, tagSha: A, localHead: B });
  assert.equal(headAhead.status, STATUS.MISMATCH, '远端 tag/main 不等于本地 HEAD（发布提交）也必须 mismatch');
  assert.ok(String(headAhead.actual).includes('本地 HEAD'));

  const aligned = makeAlignmentCheck({ platform: 'GitCode', tag: 'v0.10.1', mainSha: A, tagSha: A, localHead: A });
  assert.equal(aligned.status, STATUS.OK, 'main == tag == 本地 HEAD → ok');

  const net = makeAlignmentCheck({ platform: 'GitHub', tag: 'v0.10.1', mainSha: null, tagSha: null, localHead: A, mainUnreachable: 'ETIMEDOUT' });
  assert.equal(net.status, STATUS.UNREACHABLE, '取不到时仍是 unreachable（不得混成 mismatch）');

  // 本地 HEAD / main / tag 一致性
  const localBad = makeLocalAlignmentCheck({ head: A, main: A, tag: B, tagName: 'v0.10.1' });
  assert.equal(localBad.status, STATUS.MISMATCH, '本地 tag 不在 HEAD 上必须 mismatch');
  assert.equal(makeLocalAlignmentCheck({ head: A, main: A, tag: A, tagName: 'v0.10.1' }).status, STATUS.OK);
  assert.equal(makeLocalAlignmentCheck({ head: A, main: B, tag: A, tagName: 'v0.10.1' }).status, STATUS.MISMATCH, '本地 main 不等于 tag 也必须 mismatch');
  ok('⑧ 对齐：三平台 main==tag==本地 HEAD；tag≠main / HEAD 不匹配 → exit 1；取不到仍 exit 2');
}

// —— ⑨ v0.11.0（审计 P1）：/updates/latest*.yml 版本 + .sig 可达；npm latest 落后=mismatch ——
{
  assert.equal(parseFeedVersion('version: 0.10.1\nfiles:\n'), '0.10.1');
  assert.equal(parseFeedVersion('version: "0.10.1"\n'), '0.10.1');
  assert.equal(parseFeedVersion('files:\n  - url: x\n'), '', '没有 version 行必须返回空串（不能默认通过）');

  const manOk = makeFeedManifestCheck({ hostId: 'hk', file: 'latest.yml', version: '0.10.1', result: { ok: true, status: 200, text: 'version: 0.10.1\n' } });
  assert.equal(manOk.status, STATUS.OK, 'feed 清单版本一致必须 ok');
  const manOld = makeFeedManifestCheck({ hostId: 'sz', file: 'latest-linux.yml', version: '0.10.1', result: { ok: true, status: 200, text: 'version: 0.10.0\n' } });
  assert.equal(manOld.status, STATUS.MISMATCH, 'feed 清单版本落后必须 mismatch（不是警告）');
  assert.ok(String(manOld.item).includes('latest-linux.yml'));
  const man404 = makeFeedManifestCheck({ hostId: 'hk', file: 'latest-mac.yml', version: '0.10.1', result: { ok: false, status: 404 } });
  assert.equal(man404.status, STATUS.MISMATCH, '404 = 清单没发布 → mismatch');
  const man503 = makeFeedManifestCheck({ hostId: 'hk', file: 'latest.yml', version: '0.10.1', result: { ok: false, status: 503 } });
  assert.equal(man503.status, STATUS.UNREACHABLE, '503 = 取不到 → unreachable（保留三态区分）');

  const sigs = (statuses) =>
    statuses.map((st, i) => ({ name: `mingdao-0.10.1-${i}.sig`, ok: st === 200, status: st }));
  const sigOk = makeSigReachabilityCheck({ hostId: 'hk', version: '0.10.1', results: sigs([200, 200, 200, 200, 200, 200, 200]) });
  assert.equal(sigOk.status, STATUS.OK, '7 个 .sig 全部可达必须 ok');
  const sigMissing = makeSigReachabilityCheck({ hostId: 'hk', version: '0.10.1', results: sigs([200, 404, 404, 200, 200, 200, 200]) });
  assert.equal(sigMissing.status, STATUS.MISMATCH, '.sig 404 = 没发布 → mismatch');
  assert.ok(String(sigMissing.actual).includes('缺 2/7'));
  const sigNet = makeSigReachabilityCheck({
    hostId: 'sz',
    version: '0.10.1',
    results: [{ name: 'a.sig', ok: false, status: 0, error: 'fetch failed' }, { name: 'b.sig', ok: true, status: 200 }],
  });
  assert.equal(sigNet.status, STATUS.UNREACHABLE, '.sig 网络取不到 → unreachable（不得判成没发布）');

  const latestOld = makeNpmLatestCheck({ version: '0.10.1', latest: '0.10.0' });
  assert.equal(latestOld.status, STATUS.MISMATCH, 'npm latest 落后必须是 mismatch（旧版只 warn）');
  assert.equal(classifyChecks([latestOld]).exitCode, EXIT.MISMATCH, 'npm latest 落后必须 exit 1');
  assert.equal(makeNpmLatestCheck({ version: '0.10.1', latest: '0.10.1' }).status, STATUS.OK);
  assert.equal(makeNpmLatestCheck({ version: '0.10.1', latest: '' }).status, STATUS.MISMATCH, '没有 latest 也是 mismatch');
  ok('⑨ feed 版本/.sig 可达 + npm latest 严格相等；404→mismatch、超时/5xx→unreachable 仍区分');
}


// —— ⑩ v0.13.2（审计 L-01）：Gitee token 走 Authorization 头，绝不进 URL query ——
{
  const top = M.makeGiteeReleaseRequest('v0.13.2', 'gitee-secret-token-xyz');
  assert.ok(!top.url.includes('gitee-secret-token-xyz'), 'Gitee token 绝不能拼进 URL（访问日志/代理日志会记录）');
  assert.ok(!/[?&]access_token=/.test(top.url), 'Gitee Release URL 不得带 access_token query');
  assert.equal(top.headers.Authorization, 'token gitee-secret-token-xyz', 'Gitee token 必须放 Authorization: token 头（publish 脚本已实测）');
  assert.ok(top.url.endsWith('/releases/tags/v0.13.2'), 'Gitee Release URL 形态保持');
  assert.deepEqual(M.makeGiteeReleaseRequest('v0.13.2', '').headers, {}, '无 token 时不带 Authorization 头（匿名 401 仍可判 unreachable/mismatch）');
  // 源码级绊线：verify-release 里不能再出现 access_token query 的拼接（helper 泄漏也算）
  const vsrc = fs.readFileSync(path.join(root, 'scripts', 'verify-release.mjs'), 'utf8');
  assert.ok(!/[?&]access_token=/.test(vsrc), 'verify-release.mjs 不得再把 access_token 拼进 URL query');
  ok('⑩ Gitee token 走 Authorization 头（不进 URL query）；无 token 匿名；源码绊线');
}

console.log(`\n发布校验三态测试全部通过：${passed} 项 ✓`);
