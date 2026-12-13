// 批一百零八（v0.12.5，真机发布链缺陷：含空格的产物名上传 OSS 一律 403）：
// v0.12.4 的 publish 新步骤直传 OSS，mac 的 4 个 zip/blockmap 是空格名 → 8/12 成功、4 个 403。
// 真机验证（HK + 真 OSS）：canonical 用 `%20` → 403；用原始 key → 200。
//
// 覆盖（4 条）：签名串重新编码 / 恢复 %20 / 上传前不改名 / OSS 上传步骤消失。
//
// 用法：node test/mutate/batch108-oss-canonical.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const OSS = () => M.suite('test/oss-sync.js');
const SMOKE = () => M.suite('test/smoke.js');

// ① 签名串恢复成逐段编码（真机 403 的原始形态）
M.mutate({
  name: '① ossResource 签名串恢复逐段编码（空格变 %20 → 403）',
  file: 'scripts/oss-sync.mjs',
  from: "  return `/${bucket}/${key}`;",
  to: "  return `/${bucket}/${String(key).split('/').map(encodeURIComponent).join('/')}`;",
  expect: ['含空格必须以原始空格进签名串'],
  run: OSS,
});

// ② 签名串对非 ASCII 做编码（中文名同样 403）
M.mutate({
  name: '② ossResource 只对 key 做 encodeURI（非 ASCII 变 %E4…）',
  file: 'scripts/oss-sync.mjs',
  from: "  return `/${bucket}/${key}`;",
  to: "  return `/${bucket}/${encodeURI(key)}`;",
  expect: ['含空格必须以原始空格进签名串'],
  run: OSS,
});

// ③ publish 上传前不再把空格改成点号
M.mutate({
  name: '③ desktop.yml 删掉空格→点号改名循环',
  file: '.github/workflows/desktop.yml',
  from: "            [ \"$f\" != \"$new\" ] && mv -f \"$f\" \"$new\" && echo \"改名：$(basename \"$f\") → $(basename \"$new\")\"",
  to: "            true # 变异：不改名",
  expect: ['必须真的 mv 改名'],
  run: SMOKE,
});

// ④ publish 不再直传 OSS（回到依赖手动 MirrorSync）
M.mutate({
  name: '④ desktop.yml 删掉 OSS 直传步骤',
  file: '.github/workflows/desktop.yml',
  from: "          node scripts/oss-sync.mjs put dist downloads",
  to: "          true # 变异：不直传 OSS",
  expect: ['oss-sync\\.mjs put dist downloads'],
  run: SMOKE,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
