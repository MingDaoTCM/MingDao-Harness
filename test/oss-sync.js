// OSS 上传签名串的回归套件（v0.12.5）：真机发布链缺陷——含空格的产物名一律 403。
//
// 背景：v0.12.4 的 publish job 用新步骤直传 OSS，mac 的 4 个 zip/blockmap 是空格名
// （`MingDao Harness-0.12.4-arm64-mac.zip`），8/12 成功、4 个 403。
// 真机验证（HK 服务器 + 真 OSS 凭据）：
//   canonical 用 `%20` → 403；canonical 用原始 key → 200。
// 所以签名串必须用原始对象名，而**请求 URL 仍需编码**——两者不能混。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ossResource } from '../scripts/oss-sync.mjs';

test('ossResource：签名串必须用原始 key（不 URL 编码）', () => {
  assert.equal(ossResource('b', 'downloads/a.zip'), '/b/downloads/a.zip', '普通键');
  assert.equal(
    ossResource('b', 'downloads/MingDao Harness-0.12.4-arm64-mac.zip'),
    '/b/downloads/MingDao Harness-0.12.4-arm64-mac.zip',
    '含空格必须以原始空格进签名串（编码成 %20 → OSS 403，v0.12.4 真机事故）',
  );
  assert.equal(ossResource('b', 'downloads/中文 包.deb'), '/b/downloads/中文 包.deb', '非 ASCII 同理，原始字符');
  assert.equal(ossResource('b', 'downloads/x.zip'), '/b/downloads/x.zip', '幂等');
  assert.ok(!ossResource('b', 'a b').includes('%20'), '签名串里不得出现 %20');
});
