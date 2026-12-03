// 批九十六（v0.11.0 patch，会话与持久化域）：把本版删除/改名/追加写/修补器/计费的
// 每一处修复逐个改回缺陷，对应回归套件必须当场红，且失败输出里出现该条 `expect` 关键词。
//
// 覆盖（11 条）：
//   ① 删除不持会话主文件锁（并发 append 在删除后重建主文件）；
//   ② 删除把锁文件一起搬走/删掉（正被持有的锁被搬进临时目录 → 互斥失效）；
//   ③ 改名退回「先查后 rename」（rename 覆盖语义 → 并发改名静默吃掉一整份会话）；
//   ④ 改名冲突不换随机后缀重试（目标被占 → 直接失败）；
//   ⑤ 追加写不补残尾换行（半截行与下一次追加拼成一行 → 新消息被静默丢弃）；
//   ⑥ 追加写后不 fsync（掉电后尾部只剩半行/整行丢失）；
//   ⑦ loadSession 坏行又静默丢弃（catch{} 吞掉，用户只看到历史少一条）；
//   ⑧ 修补器对尾部残行（崩溃形态）仍一律拒绝（悬空 tool/turn 永不合闭）；
//   ⑨ 修补器对中段坏行也继续追加（把损坏固化进事实源）；
//   ⑩ cachestats 坏行不计数（ok:true 无 skipped → 今日费用/护栏静默少计）；
//   ⑪ 费用护栏不告警坏行（少计完全不可见）。
//
// 用法：node test/mutate/batch96-session-persist-v0110.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const SIDECARS = () => M.suite('test/session-sidecars.js');
const FSINT = () => M.suite('test/fs-integrity-hardening.js');
const REPAIR = () => M.suite('test/session-repair.js');

// ① 删除不持会话主文件锁：并发写者持锁时删除立刻返回，随后主文件被重建（poc_delete_race 的原始形态）。
M.mutate({
  name: '① 删除不持会话主文件锁（并发写者重建主文件）',
  file: 'src/session-files.js',
  from: ['  try {', '    return withFileLockSync(sessionLockFile(fam.main), () => deleteSessionFamilyLocked(fam, io));', '  } catch (err) {'].join('\n'),
  to: ['  try {', '    return deleteSessionFamilyLocked(fam, io); // 变异：删除不持会话主文件锁', '  } catch (err) {'].join('\n'),
  expect: ['删除必须等持锁方释放', '会话主文件锁必须已被释放'],
  run: SIDECARS,
});

// ② 删除把锁文件也搬进临时目录：removed/trash 里出现正被持有的 `.lock`（互斥当场失效）。
M.mutate({
  name: '② 删除把锁文件一起搬走（正被持有的锁被搬离）',
  file: 'src/session-files.js',
  from: [
    '  for (const f of fam.files) {',
    '    if (isLockPath(f)) continue;',
    '    if (familyPresent(io, f)) existing.push(f);',
    '  }',
  ].join('\n'),
  to: ['  for (const f of fam.files) {', '    if (familyPresent(io, f)) existing.push(f); // 变异：锁文件也一起搬走', '  }'].join('\n'),
  expect: ['removed 不得包含锁文件'],
  run: SIDECARS,
});

// ③ 改名退回「先查后 rename」：并发改名双方都通过预检，rename 覆盖语义让后到者吃掉先到者。
M.mutate({
  name: '③ 改名退回先查后 rename（并发改名静默覆盖）',
  file: 'src/session-files.js',
  from: [
    '  const claim = createExclusiveFileSync(to.main, { mode: 0o600 });',
    '  if (!claim.ok) {',
    '    return { ok: false, conflict: true, error: `目标位置已存在同名文件：${to.main}`, moved: [] };',
    '  }',
  ].join('\n'),
  to: [
    '  if (familyPresent(io, to.main)) {',
    '    return { ok: false, conflict: true, error: `目标位置已存在同名文件：${to.main}`, moved: [] }; // 变异：先查后 rename',
    '  }',
  ].join('\n'),
  expect: ['并发改名同一目标时不得双方都 ok:true', '目标已被占用时绝不能改名到同名'],
  run: SIDECARS,
});

// ④ 改名冲突不重试：目标名被孤儿侧车占用时直接失败（500），而不是换随机后缀。
M.mutate({
  name: '④ 改名冲突不换随机后缀重试（目标被占直接失败）',
  file: 'src/titles.js',
  from: '    if (moved.conflict === true) continue;',
  to: '    if (false) continue; // 变异：冲突直接放弃',
  expect: ['目标被并发抢占时必须换随机后缀重试'],
  run: SIDECARS,
});

// ⑤ 追加写不补残尾换行：半截行与下一次追加拼成一行（读侧 JSON.parse 失败 → 新消息静默丢失）。
M.mutate({
  name: '⑤ 追加写不补残尾换行（新消息被拼进半截行）',
  file: 'src/atomic-write.js',
  from: [
    '  const needsNewline = body.length > 0 && body[0] !== 0x0a && !endsWithNewline(file);',
    "  const payload = needsNewline ? Buffer.concat([Buffer.from('\\n'), body]) : body;",
  ].join('\n'),
  to: '  const payload = body; // 变异：不补残尾换行',
  expect: ['残尾后追加必须独占新行'],
  run: FSINT,
});

// ⑥ 追加写后不 fsync：接口返回成功，但掉电/崩溃后尾部可能只剩半行。
M.mutate({
  name: '⑥ 追加写后不 fsync（掉电丢尾部）',
  file: 'src/atomic-write.js',
  from: '  fsyncAppendedFile(file);',
  to: '  // 变异：不 fsync',
  expect: ['追加写入后必须 fsync'],
  run: FSINT,
});

// ⑦ loadSession 坏行又静默丢弃：用户只看到"历史少了一条"，没有任何信号。
M.mutate({
  name: '⑦ loadSession 坏行静默丢弃（catch{} 吞掉）',
  file: 'src/session.js',
  from: ['    } catch {', '      corrupt += 1;', '      if (!corruptSample) corruptSample = line.slice(0, 80);', '    }'].join('\n'),
  to: '    } catch {} // 变异：坏行静默丢弃',
  expect: ['读侧遇到坏行必须打可见告警'],
  run: FSINT,
});

// ⑧ 修补器对尾部残行仍一律拒绝（v0.11.0 前的旧语义）：崩溃后的悬空 tool/turn 永不合闭。
M.mutate({
  name: '⑧ 修补器对尾部残行仍一律拒绝（旧语义）',
  file: 'src/session-events.js',
  from: ['    let trimmed = 0;', '    if (read.skipped > 0) {'].join('\n'),
  to: [
    '    let trimmed = 0;',
    '    if (read.skipped > 0) { return { ok: false, error: `事件日志损坏（跳过 ${read.skipped} 行），拒绝修补`, repaired: 0, dangling: empty }; } // 变异：残尾也拒绝修补',
    '    if (read.skipped > 0) {',
  ].join('\n'),
  expect: ['尾部残行必须裁掉后继续修补'],
  run: REPAIR,
});

// ⑨ 裁剪按「字符数」而不是 UTF-8 字节数截断：中文会话内容会被切成半截，
//    裁剪后的“合法行”反而变成新的坏行（修补器自己制造损坏）。
M.mutate({
  name: '⑨ 裁剪按字符数截断（中文行被切坏）',
  file: 'src/session-events.js',
  from: '    fs.truncateSync(file, Buffer.byteLength(prefix, utf8));'.replace('utf8', "'utf8'"),
  to: '    fs.truncateSync(file, prefix.length); // 变异：按字符数截断（UTF-8 多字节被切坏）',
  expect: ['尾部残行必须裁掉后继续修补'],
  run: REPAIR,
});

// ⑩ cachestats 坏行不计数：ok:true 却没有 skipped → 今日费用/护栏静默少计。
M.mutate({
  name: '⑩ cachestats 坏行不计数（ok:true 无 skipped）',
  file: 'src/cachestats.js',
  from: ['        } catch {', '          // 坏行必须计数并上抛给调用方（可见），不能静默丢——它是"今日费用少计"的直接来源。', '          skipped += 1;', '        }'].join('\n'),
  to: '        } catch {} // 变异：坏行静默丢弃',
  expect: ['坏行必须返回 skipped 计数'],
  run: FSINT,
});

// ⑪ 费用护栏不告警坏行：少计完全不可见（不阻断本身没错，沉默才是缺陷）。
M.mutate({
  name: '⑪ 费用护栏不告警坏行（少计不可见）',
  file: 'src/cost-guard.js',
  from: '  if (Number(r.skipped) > 0) warnStatsCorruptLines(Number(r.skipped));',
  to: '  // 变异：坏行不告警',
  expect: ['费用护栏必须告警坏行'],
  run: FSINT,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
