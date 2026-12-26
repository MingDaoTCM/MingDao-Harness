// 批一百零一（v0.11.1 patch，上版遗留 P2 + 结构基线）：把本版每一处修复逐个改回缺陷，
// 对应回归套件必须当场红，且失败输出里出现该条 `expect` 关键词。
//
// 覆盖（9 条）：
//   ① 事件读放大（冷读）：末条事件 >64KB 时退回整份 readFileSync（PoC 旧形态）；
//   ② 事件读放大（轮询）：已追平的 readAfter 每次都重读尾窗（尾窗缓存失效）；
//   ③ 事件读放大（写后校验）：appendEvent 回读解析最后一行，大事件时整份重读日志；
//   ④ repair 边界：中段坏行不再拒绝，退化成「从第一行坏行裁到尾」（连带删掉后面的合法事件）；
//   ⑤ sync-server 引导码：退回「existsSync → unlink（失败只 warn）→ writeFileSync」（跟随符号链接/写穿）；
//   ⑥ sync-server 引导码：专用目录退回 0755（不再是 0700 私有目录）；
//   ⑦ sync-server 引导码读取：不再 O_NOFOLLOW（跟随预置符号链接读取假码）；
//   ⑧ sync-server 引导码读取：不再校验权限位（0644 的码也读）；
//   ⑨ schedule 命令层：不再拒绝无法解析的 --at（越界/缺值被当成有效时间落盘）。
//
// 说明：`structure-limits` 的结构基线属于「只许降不许升」的棘轮，本身不是行为断言——
// 把基线改回旧值只会**放松**守卫（测试照样绿），无法被变异验证捕获，故不设条目。
//
// 用法：node test/mutate/batch101-p2-v0111.mjs
import { makeMutator } from './lib.mjs';
import { probeSymlinkSupport } from '../_link-support.js';

const M = makeMutator();
const SYMLINK_OK = probeSymlinkSupport();
// v0.13.0（Windows 基线绿）：⑤⑦ 的对照套件 test/sync-registration-hardening.js 在 Windows 上的未变异
// 基线红已修——根因是 src/sync.js#readLocalBootstrapCode 只靠 O_NOFOLLOW（Windows 无此常量），
// 管理员可建链时 F1-13 的读取侧符号链接断言会红。补 lstat + open 后 dev/ino 复核后基线绿，因此
// 删除 v0.12.6 的 SYNCREG_BASELINE_OK（仅 Linux）限制：⑤⑦ 与其他变异一样只在「本机不支持符号链接」
// 时 skipWhen（GitHub windows-latest 管理员能建链 → 会真跑并被捕获；普通 Windows 开发机无能力则如实跳过）。
const READPATH = () => M.suite('test/session-read-path.js');
const REPAIR = () => M.suite('test/session-repair.js');
const SYNCREG = () => M.suite('test/sync-registration-hardening.js');
const CLI = () => M.suite('test/provider-cli-hardening.js');

// ① 末条事件 >64KB 时退回整份 readFileSync：⑯b 的「读取字节 < 全文件一半」当场红。
M.mutate({
  name: '① 末条事件 >64KB 退回整份 readFileSync（事件读放大旧形态）',
  file: 'src/session-events.js',
  from: [
    '  let probe = lastSeqInWindow(text, windowStart, tail.size);',
    '  while (!probe.complete && windowStart > 0) {',
  ].join('\n'),
  to: [
    '  let probe = lastSeqInWindow(text, windowStart, tail.size);',
    '  if (!probe.complete) {',
    '    // 变异：末条事件 >64KB 时回退整份 readFileSync（把读放大改回去）',
    '    const lines = fs.readFileSync(filePath, \'utf8\').split(\'\\n\');',
    '    for (let i = lines.length - 1; i >= 0; i -= 1) {',
    '      const s = seqOfLine(lines[i]);',
    '      if (s > 0) {',
    '        probe = { lastSeq: s, complete: true };',
    '        break;',
    '      }',
    '    }',
    '  }',
    '  while (false && windowStart > 0) {',
  ].join('\n'),
  expect: ['读取字节'],
  run: READPATH,
});

// ② 追平轮询不读文件（尾窗缓存）：去掉缓存命中，每次追平都重读 64KB 尾窗。
M.mutate({
  name: '② 追平轮询每次都重读尾窗（尾窗缓存失效）',
  file: 'src/session-events.js',
  from: ['    const hit = tailProbeCache.get(cacheKey);', '    if (hit && hit.key === key) {'].join('\n'),
  to: ['    const hit = tailProbeCache.get(cacheKey);', '    if (false && hit && hit.key === key) { // 变异：缓存不再命中'].join('\n'),
  expect: ['追平时不得读文件'],
  run: READPATH,
});

// ③ appendEvent 写后校验整份重读：大事件之后追加时读取字节 ≥ 全文件一半。
M.mutate({
  name: '③ appendEvent 写后校验整份重读日志（第二条读放大）',
  file: 'src/session-events.js',
  from: [
    '        let ok = false;',
    '        try {',
    '          const verifyText = readFileTailBytes(file, payloadBytes);',
    '          ok = verifyText === payloadText;',
    '        } catch {}',
  ].join('\n'),
  to: [
    '        let ok = false;',
    '        try {',
    '          const verifyText = fs.readFileSync(file, \'utf8\'); // 变异：写后校验整份重读',
    '          ok = verifyText.endsWith(payloadText);',
    '        } catch {}',
  ].join('\n'),
  expect: ['读取字节', '写后校验不得整份重读'],
  run: READPATH,
});

// ④ 中段坏行退化成「从第一行坏行裁到尾」：后面的合法事件被连带删掉，⑪b 拒修断言当场红。
M.mutate({
  name: '④ repair 中段坏行也裁尾（连带删掉后面的合法事件）',
  file: 'src/session-events.js',
  from: [
    '  if (firstBad < lastGood) {',
    "    return { ok: false, error: '事件日志中段存在不可解析行（不是崩溃尾巴），拒绝裁剪/修补', trimmed: 0, interleaved: true };",
    '  }',
    '  // 尾部坏行之后不可能还有合法行（lastGood 是**最后一条**可解析行）：只保留 0..lastGood。',
    '  const prefix = `${lines.slice(0, lastGood + 1).join(\'\\n\')}\\n`;',
  ].join('\n'),
  to: [
    '  // 变异：不区分中段/尾部，一律从第一行坏行裁到尾（破坏性）。',
    '  const prefix = `${lines.slice(0, firstBad).join(\'\\n\')}\\n`;',
  ].join('\n'),
  expect: ['中段不可解析行必须拒绝修补'],
  run: REPAIR,
});

// ⑤ sync-server 引导码写盘退回旧形态：existsSync → unlink（失败只 warn）→ writeFileSync。
M.mutate({
  name: '⑤ 引导码写盘退回 writeFileSync（跟随符号链接 / unlink EPERM 后继续写穿）',
  skipWhen: () => !SYMLINK_OK,
  file: 'src/sync-server.js',
  from: [
    '  const claimed = claimBootstrapPath(file);',
    '  if (!claimed.ok) {',
    "    console.warn(new Date().toISOString(), '本机首启引导码不生成：' + String(claimed.error));",
    '    return { ok: false, error: claimed.error };',
    '  }',
    '  let fd = -1;',
    '  try {',
    '    // wx = O_CREAT|O_EXCL：目标已存在（含符号链接）一律 EEXIST；新建时 mode 0600 生效，',
    '    // 因此不存在「沿用他人旧文件的宽松权限」问题，也不会跟随预置符号链接。',
    "    fd = fs.openSync(file, 'wx', 0o600);",
    '    fs.writeSync(fd, `${code}\\n`);',
    '    fs.fsyncSync(fd);',
    '  } catch (e) {',
  ].join('\n'),
  to: [
    '  // 变异：退回旧的「existsSync → unlink（失败只 warn）→ writeFileSync」形态',
    '  if (fs.existsSync(file)) {',
    '    try {',
    '      fs.unlinkSync(file);',
    '    } catch (e) {',
    "      console.warn(new Date().toISOString(), '清理陈旧本机首启引导码失败：' + String(/** @type {any} */ (e)?.message || e));",
    '    }',
    '  }',
    '  let fd = -1;',
    '  try {',
    '    fs.writeFileSync(file, `${code}\\n`, { mode: 0o600 });',
    '  } catch (e) {',
  ].join('\n'),
  expect: ['必须 fail-closed', 'unlink EPERM 后绝不能写穿旧文件'],
  run: SYNCREG,
});

// ⑥ 已存在但过宽的专用目录不收权：F1-13 的「必须收紧到 0700」当场红。
//
// v0.11.1（CI windows 腿首次实跑）：Windows 没有 POSIX 权限位语义——套件里 0700/0644 的
// 断言统一包在 `typeof process.getuid === 'function'` 里（同一用例按平台跳过），只留文件/
// 目录形态与符号链接断言。⑥⑧ 两条变异只改权限位判定，在 Windows 上**没有观测面**，如实跳过
// 并打印原因（不静默通过、也不让整条腿假红）；POSIX（三 Linux 腿 + macOS）仍必须抓到。
// v0.12.6（M-11）：跳过改由 lib 的 skipWhen 显式记入 results.skipped（单列，不计抓到/逃逸）。
// 旧写法直接 return 不计数，报告里连"跳过"都看不到。
const mutateUnlessPosixPerm = (m) => M.mutate({ ...m, skipWhen: typeof process.getuid !== 'function' });
mutateUnlessPosixPerm({
  name: '⑥ 引导码目录权限过宽时不收权（0755 照用，码可被同机他人读到）',
  file: 'src/sync-server.js',
  from: [
    "    if (typeof process.getuid === 'function' && (st.mode & 0o077) !== 0) {",
    '      fs.chmodSync(dir, 0o700); // 自己拥有但权限过宽（umask 等）：收权后再验，收不紧就放弃。',
    '      const st2 = fs.lstatSync(dir);',
    "      if ((st2.mode & 0o077) !== 0) throw new Error('引导码目录权限无法收紧到 0700');",
    '    }',
  ].join('\n'),
  to: '    // 变异：不收紧/不校验目录权限（已存在的 0755 目录照用）',
  expect: ['必须被收紧到 0700'],
  run: SYNCREG,
});

// ⑦ 读取侧不拒绝符号链接：预置符号链接（目标为形状合法的假码）会被跟随读取。
// v0.13.0（Windows 基线）：读取侧现在有**两道**保护——O_NOFOLLOW（POSIX）与 lstat+dev/ino（全平台）。
// 变异必须把两道一起关掉（只关 O_NOFOLLOW 时 Linux 仍被 lstat 挡住 → 变异会逃逸；只关 lstat 时
// WordPress 的 O_NOFOLLOW 仍在 → 也逃逸）。这与原来的「只关 O_NOFOLLOW」在 Windows 上没有观测面不同：
// 现在 Windows 管理员能建链时，lstat 守卫被关后就会跟随读取 → 断言红 → 抓到。
M.mutate({
  name: '⑦ 引导码读取侧不拒绝符号链接（O_NOFOLLOW 与 lstat/dev-ino 复核同时失效）',
  skipWhen: () => !SYMLINK_OK,
  file: 'src/sync.js',
  from: [
    "    const noFollow = Number(fs.constants && fs.constants.O_NOFOLLOW) || 0;",
    '    let fd = -1;',
    '    try {',
    '      // v0.13.0（Windows 基线绿）：Windows 没有 O_NOFOLLOW（fs.constants.O_NOFOLLOW 为 undefined → 0），',
    '      // 只靠 `O_NOFOLLOW` 打开会在 Windows 跟随符号链接（GitHub Actions windows-latest 的管理员能建链 →',
    '      // F1-13 的「读取侧必须拒绝符号链接」在未变异基线上就红）。先 lstat 拒绝符号链接/非普通文件，',
    '      // open 后再用 dev/ino 复核打开的确实是同一个文件（防 lstat→open 之间被换成符号链接的 TOCTOU）。',
    '      const before = fs.lstatSync(file);',
    "      if (before.isSymbolicLink() || !before.isFile()) return '';",
    '      fd = fs.openSync(file, fs.constants.O_RDONLY | noFollow);',
    '      const st = fs.fstatSync(fd);',
    "      if (!st.isFile()) return '';",
    '      // ino 在 NTFS/POSIX 都可比；某些文件系统报 0 时跳过这层（仍受上面的 lstat 与 O_NOFOLLOW 保护）。',
    "      if (before.ino && st.ino && (st.dev !== before.dev || st.ino !== before.ino)) return '';",
  ].join('\n'),
  to: [
    '    const noFollow = 0; // 变异：不拒绝符号链接（跟随读取）',
    '    let fd = -1;',
    '    try {',
    '      fd = fs.openSync(file, fs.constants.O_RDONLY | noFollow);',
    '      const st = fs.fstatSync(fd);',
    "      if (!st.isFile()) return '';",
  ].join('\n'),
  expect: ['读取侧必须拒绝符号链接'],
  run: SYNCREG,
});

// ⑧ 读取侧不校验权限位：0644 的引导码文件也照读（目标 0600）。
// 同 ⑥：Windows 无 POSIX 权限位语义，套件该用例按平台跳过 → 本平台无可观测面，如实跳过。
mutateUnlessPosixPerm({
  name: '⑧ 引导码读取侧不校验权限位（0644 也读）',
  file: 'src/sync.js',
  from: "        if ((st.mode & 0o077) !== 0) return ''; // 同组/其他用户可读：拒绝（目标 0600）",
  to: "        // 变异：不校验 group/other 权限位",
  expect: ['0644', '权限过宽'],
  run: SYNCREG,
});

// ⑨ schedule 命令层不再拒绝无法解析的 --at：越界值以 nextRunAt=null 落盘、退出码 0。
M.mutate({
  name: '⑨ schedule 命令层不拒绝越界 --at（null 当成有效时间落盘）',
  file: 'src/schedule.js',
  from: '  if (at != null && parseAt(at) == null) return { error: `无法解析时间 "${at}"（格式：YYYY-MM-DD HH:MM 或 HH:MM）` };',
  to: '  if (false) return { error: `无法解析时间 "${at}"（格式：YYYY-MM-DD HH:MM 或 HH:MM）` }; // 变异：命令层不拒绝越界 --at',
  expect: ['24:00 必须被拒绝'],
  run: CLI,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
