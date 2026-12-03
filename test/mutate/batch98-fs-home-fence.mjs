// 批九十八（v0.11.0 × CI 实跑修正）：`fs-tools.js` 敏感路径围栏的两处回归守卫。
//
// 背景（这条教训值得单独成批）：v0.11.0 的 P1 修复把 **整个 MINGDAO_HOME** 加入敏感 deny，
// 且 deny 侧未做 realpath。本地 macOS 门禁全绿——因为 `os.tmpdir()` 的 `/var → /private/var`
// 让未 realpath 的 deny 与 realpath 的目标不匹配（安全修复在 macOS 上**整条失效**）；
// Linux/Windows CI 没有这个链接，于是"家目录当工作区时普通文件写不了"当场红在四条腿。
//
// 三条守卫，每条都必须让 `test/workspace-fence.js` 当场红且命中对应断言：
//   ① deny 侧退回未 realpath（macOS `/var` 式漏判复发）；
//   ② 重新把整个 MINGDAO_HOME 当敏感目录（家目录当工作区写不了普通文件）；
//   ③ 从敏感清单里拿掉 credentials.json（工作目录==MINGDAO_HOME 时凭证可被零确认读取）。
//
// 用法：node test/mutate/batch98-fs-home-fence.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const FENCE = () => M.suite('test/workspace-fence.js');

// ① deny 侧退回未 realpath：MINGDAO_HOME 经符号链接给出时，deny 的链接路径与 realpath 目标不匹配。
//    （两条要一起改：只改 mhome 不够——清单项自己还会 realpath；必须还原"两侧不同口径"的原缺陷。）
M.mutate({
  name: '① deny 侧不做 realpath（符号链接路径下凭证围栏失效，macOS /var 式漏判复发）',
  file: 'src/tools/fs-tools.js',
  from: [
    '    const mhome = realTargetPath(mingdaoHome());',
    '    for (const rel of MINGDAO_SENSITIVE_FILES) denyFiles.push(realTargetPath(path.join(mhome, rel)));',
  ].join('\n'),
  to: [
    '    const mhome = normCmp(mingdaoHome()); // 变异：deny 侧不做 realpath',
    '    for (const rel of MINGDAO_SENSITIVE_FILES) denyFiles.push(normCmp(path.join(mhome, rel))); // 变异：不 realpath',
  ].join('\n'),
  expect: [
    'W18：MINGDAO_HOME 是符号链接时（realpath 访问）凭证必须拒绝',
    // macOS 上 `/var` 本身是链接：本变异也会让 W17 先红，两处都算抓到了「两侧不同口径」。
    'W17：cwd==MINGDAO_HOME 时 read(credentials.json) 必须拒绝',
  ],
  run: FENCE,
});

// ② 重新把整个 MINGDAO_HOME 当敏感目录：cwd==MINGDAO_HOME 时普通文件也写不了（CI 四条腿的原始缺陷）。
M.mutate({
  name: '② 整个 MINGDAO_HOME 当敏感目录（家目录当工作区写不了普通文件）',
  file: 'src/tools/fs-tools.js',
  from: '    const mhome = realTargetPath(mingdaoHome());',
  to: ['    const mhome = realTargetPath(mingdaoHome());', '    denyDirs.push(mhome); // 变异：整目录 deny'].join('\n'),
  expect: ['W17：cwd==MINGDAO_HOME 时普通文件必须可写'],
  run: FENCE,
});

// ③ credentials.json 从敏感清单移除：cwd==MINGDAO_HOME 时 read('credentials.json') 直接放行。
M.mutate({
  name: '③ 敏感清单漏掉 credentials.json（工作目录==MINGDAO_HOME 时凭证可读）',
  file: 'src/tools/fs-tools.js',
  from: "const MINGDAO_SENSITIVE_FILES = ['credentials.json', 'config.json', 'ledger-key.json', 'update-signing-key.pem', 'oss.env'];",
  to: "const MINGDAO_SENSITIVE_FILES = ['config.json', 'ledger-key.json', 'update-signing-key.pem', 'oss.env']; // 变异：漏掉 credentials.json",
  expect: ['W17：cwd==MINGDAO_HOME 时 read(credentials.json) 必须拒绝'],
  run: FENCE,
});

if (!M.report()) process.exit(1);
