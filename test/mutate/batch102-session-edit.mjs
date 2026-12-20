// 批一百零二（v0.11.2，UI v2 §13.1：编辑用户消息后重发 —— 服务端原子截断 + 可撤销恢复）：
// 把本批新增的每一处防护逐个改回缺陷，`test/session-truncate.js` 必须当场红，且失败输出里
// 出现该条 `expect` 关键词（关键词对不上算逃逸——很可能失败的断言不是你改坏的那条）。
//
// 覆盖（9 条）：
//   ① `file` 不校验路径字符：`../evil.jsonl` 被 path.basename 静默降级成「会话不存在」(404)，
//      目录穿越从「明确 400」退化成「碰巧 404」；
//   ② `file` 的安全解析层整体失效（realpath 越界校验 + 普通文件校验一起删）：符号链接可把读写引到目录外；
//      注：这两条校验对符号链接是**冗余**的，只删一条仍会被另一条拒绝（无可观测面），故按「整层失效」变异。
//   ③ `keep` 不校验范围：负数按 slice(0,-1) 切片、超上界按全量重写，越界请求变成静默成功；
//   ④ `keep` 不校验整数性：`1.5` 被 JS slice 截断成 1，垃圾输入被静默接受；
//   ⑤ `keep === length` 不再视为无操作：无谓地产生备份并重写（changed 语义错、10s 撤销栈被污染）；
//   ⑥ 截断不落任何备份：backupId 还在但磁盘上没有可恢复的字节（撤销按钮必然失效）；
//   ⑦ 备份不复制事件侧车：恢复后事件日志与消息文件分叉（event-parity 红）；
//   ⑧ 恢复成功后不删除备份：一次性撤销语义失效，同一备份可反复重放；
//   ⑨ 空/损坏备份被放行：用空数组覆盖会话 = **清空用户历史**（本功能最不能出的错）。
//
// 用法：node test/mutate/batch102-session-edit.mjs
import { makeMutator } from './lib.mjs';
import { probeSymlinkSupport } from '../_link-support.js';

const M = makeMutator();
// v0.12.6（M-11）：② 依赖符号链接可建；建不出链接的本机（Windows 非管理员）显式记 skipped。
const SYMLINK_OK = probeSymlinkSupport();
const TRUNCATE = () => M.suite('test/session-truncate.js');

// ① `file` 不校验路径字符（目录穿越退化成「会话不存在 404」）
M.mutate({
  name: '① file 不校验路径字符（../x 被 basename 静默降级成 404）',
  file: 'src/web/routes/domains/sessions.js',
  from: [
    "  if (/[\\\\/]/.test(name) || name === '.' || name === '..' || name.includes('..')) {",
    "    return { ok: false, status: 400, error: 'file 只接受会话文件名（不得含路径分隔符、. 或 ..）' };",
    '  }',
  ].join('\n'),
  to: '  // 变异：不校验路径字符（../x 会被 path.basename 静默降级成「会话不存在」）',
  expect: ['必须是 400（纯文件名校验）'],
  run: TRUNCATE,
});

// ② `file` 的安全解析层整体失效（符号链接逃逸）
M.mutate({
  name: '② file 安全解析层整体失效（realpath + 普通文件校验一起删 → 符号链接逃逸）',
  skipWhen: () => !SYMLINK_OK,
  file: 'src/web/routes/domains/sessions.js',
  from: [
    '  if (real !== path.join(root.real, base)) {',
    "    return { ok: false, status: 400, error: 'file 解析后不在会话目录内（拒绝符号链接逃逸）' };",
    '  }',
    '  try {',
    "    if (!fs.lstatSync(full).isFile()) return { ok: false, status: 400, error: 'file 不是普通会话文件' };",
    '  } catch {',
    "    return { ok: false, status: 404, error: '会话不存在' };",
    '  }',
  ].join('\n'),
  to: '  // 变异：realpath 越界校验 + 普通文件校验一起失效（符号链接可逃逸）',
  expect: ['符号链接必须 4xx'],
  run: TRUNCATE,
});

// ③ `keep` 不校验范围（负数/超上界静默成功）
M.mutate({
  name: '③ keep 不校验范围（负数/超上界被静默接受）',
  file: 'src/web/routes/domains/sessions.js',
  from: '      if (!Number.isInteger(keep) || keep < 0 || keep > messages.length) {',
  to: '      if (false) { // 变异：不校验 keep 的范围/整数性',
  expect: ['keep 负数 必须 400'],
  run: TRUNCATE,
});

// ④ `keep` 不校验整数性（1.5 被 slice 截断成 1）
M.mutate({
  name: '④ keep 不校验整数性（小数被 slice 静默截断）',
  file: 'src/web/routes/domains/sessions.js',
  from: '      if (!Number.isInteger(keep) || keep < 0 || keep > messages.length) {',
  to: '      if (keep < 0 || keep > messages.length) { // 变异：不校验 keep 是否为整数',
  expect: ['keep 小数 必须 400'],
  run: TRUNCATE,
});

// ⑤ `keep === length` 不再视为无操作（多出一次备份 + 重写，changed 语义错）
M.mutate({
  name: '⑤ keep === length 不再视为无操作（changed:false 语义失效）',
  file: 'src/web/routes/domains/sessions.js',
  from: [
    '      if (keep === messages.length) {',
    '        return { status: 200, body: { ok: true, changed: false, kept: keep, removed: 0, backupId: null } };',
    '      }',
  ].join('\n'),
  to: '      // 变异：keep === length 也照旧备份 + 重写（不再是 no-op）',
  expect: ['keep=length 必须 changed:false'],
  run: TRUNCATE,
});

// ⑥ 截断不落备份（backupId 有值但磁盘上没有可恢复的字节）
M.mutate({
  name: '⑥ 截断不落任何备份（撤销按钮必然失效）',
  file: 'src/web/routes/domains/sessions.js',
  from: [
    '      const backup = createUndoBackup(target.root, target.name, target.full);',
    '      if (!backup.ok) return { status: backup.status, body: { ok: false, error: backup.error } };',
  ].join('\n'),
  to: [
    "      const backup = { ok: true, backupId: String(Date.now()), mainPath: '', eventPath: null }; // 变异：不落任何备份",
    "      if (!backup.ok) return { status: 500, body: { ok: false, error: '变异：无备份' } };",
  ].join('\n'),
  expect: ['撤销备份主文件必须存在'],
  run: TRUNCATE,
});

// ⑦ 备份不复制事件侧车（恢复后事件日志与消息文件分叉）
M.mutate({
  name: '⑦ 备份不复制事件侧车（event-parity 分叉）',
  file: 'src/web/routes/domains/sessions.js',
  from: ['  const eventFile = eventFileFor(full);', '  const hasEvents = fs.existsSync(eventFile);'].join('\n'),
  to: ['  const eventFile = eventFileFor(full);', '  const hasEvents = false; // 变异：不备份事件侧车'].join('\n'),
  expect: ['事件侧车也必须一并备份'],
  run: TRUNCATE,
});

// ⑧ 恢复成功后不删除备份（一次性撤销语义失效）
M.mutate({
  name: '⑧ 恢复成功后不删除备份（同一备份可反复重放）',
  file: 'src/web/routes/domains/sessions.js',
  from: '    removeUndoBackup(backup); // 恢复成功后才删：一次性撤销',
  to: '    // 变异：恢复成功后不删除备份（二次恢复仍可用）',
  expect: ['恢复成功后备份主文件必须被删除'],
  run: TRUNCATE,
});

// ⑨ 空/损坏备份被放行（空数组覆盖会话 = 清空用户历史）
M.mutate({
  name: '⑨ 空备份被放行（空数组覆盖会话 = 清空历史）',
  file: 'src/web/routes/domains/sessions.js',
  from: "  if (!messages.length) return { ok: false, status: 400, error: '撤销备份为空或已损坏，拒绝用它覆盖会话' };",
  to: '  // 变异：空备份也放行（会用空数组覆盖会话）',
  expect: ['空备份 必须 4xx'],
  run: TRUNCATE,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
