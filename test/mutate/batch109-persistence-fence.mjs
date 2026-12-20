// 批一百零九（v0.12.6 patch：S-01 / M-02 / M-06 / MDH-M-008 持久化与启动围栏）。
//
// 四类修复各自把缺陷"改回去"，对应回归套件必须当场红且命中预期断言：
//   S-01  POST /api/session delete/rename 路径穿越（. / .. 递归删 home/sessions）
//         · 路由退回 basename（去掉 resolveSessionFile + 第二围栏）→ session-delete-fence R1 红；
//         · deleteSessionFamily 纵深防御退回（basename / 普通文件检查全去掉）→ F1 红；
//         · 去掉 deleteSessionFamily 的 .undo 保护 → F5b 红。
//   M-02  分享创建/撤销无写锁、锁外快照写回 → 去掉 withWriteLock 退回旧读改写：
//         · doShareCreate → 结构守卫 S2 红；· doShareRevoke → 结构守卫 S2 红。
//   M-06  Windows 锁竞争 ENOENT 瞬态 → 去掉 tryAcquire 的 ENOENT 分支 / 去掉重试前 mkdirSync：
//         · T1 同步 ENOENT 瞬态 → 红；· T2 父目录被移除后重建 → 红。
//   M-008 非回环无 TLS 默认拒绝启动 + 持续风险日志 + 仅严格 =1 例外：
//         · 去掉默认拒绝（if … && false）→ T2 红；
//         · 只启动时告警一次、不再 setInterval → T4 红；
//         · SYNC_ALLOW_INSECURE 改成任意真值 → T5 红。
//
// 用法：node test/mutate/batch109-persistence-fence.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const DEL = () => M.suite('test/session-delete-fence.js');
const SHARE = () => M.suite('test/sync-share-lock.js');
const LOCK = () => M.suite('test/lock-enoent-retry.js');
const TLS = () => M.suite('test/sync-tls-fence.js');

// ① S-01 路由退回 path.basename + 去掉第二围栏：`. / ..` 重新穿透、状态码契约失效。
M.mutate({
  name: '① S-01 delete/rename 路由退回 path.basename（去掉 resolveSessionFile 与第二围栏）',
  file: 'src/web/routes/domains/sessions.js',
  from: "    const target = resolveSessionFile(home, body.file);\n    if (!target.ok) return json(res, target.status, { ok: false, error: target.error });\n    const file = target.name;\n    const full = target.full;\n    if (body.action === 'rename') {\n      const title = sanitizeTitle(String(body.title || '会话'));\n      // v0.10.1（报告2 M-06）：renameSessionFile 现在连同事件侧车/锁/任务检查点一起原子搬迁；\n      // 返回 null 表示「一个都没搬」或「已全部回滚」——原会话保持原状。\n      const renamed = renameSessionFile(fs, path, home, { file: full }, title);\n      if (!renamed) return json(res, 500, { ok: false, error: '重命名失败（可能存在同名会话，或磁盘/权限拒绝）' });\n      messageCountCache.delete(full);\n      try {\n        await moveSessionWorkspace(file, path.basename(renamed));\n      } catch (/** @type {any} */ err) {\n        // 文件族已经搬完，映射没搬只是「下回合可能回到默认目录」，不能反过来报改名失败。\n        console.warn(`[MingDao] ⚠ 会话改名后工作目录映射迁移失败：${String(err?.message || err)}`);\n      }\n      if (deps.sessionMemoryCache) deps.sessionMemoryCache.delete(file);\n      return json(res, 200, { ok: true, file: path.basename(renamed) });\n    }\n    if (body.action === 'delete') {\n      const fence = assertSessionDeleteFence(home, target);\n      if (!fence.ok) return json(res, fence.status, { ok: false, error: fence.error });\n",
  to: "    const file = path.basename(String(body.file || ''));\n    const full = path.join(home, 'sessions', file);\n    if (!file || !fs.existsSync(full)) return json(res, 404, { error: '会话不存在' });\n    if (body.action === 'rename') {\n      const title = sanitizeTitle(String(body.title || '会话'));\n      // v0.10.1（报告2 M-06）：renameSessionFile 现在连同事件侧车/锁/任务检查点一起原子搬迁；\n      // 返回 null 表示「一个都没搬」或「已全部回滚」——原会话保持原状。\n      const renamed = renameSessionFile(fs, path, home, { file: full }, title);\n      if (!renamed) return json(res, 500, { ok: false, error: '重命名失败（可能存在同名会话，或磁盘/权限拒绝）' });\n      messageCountCache.delete(full);\n      try {\n        await moveSessionWorkspace(file, path.basename(renamed));\n      } catch (/** @type {any} */ err) {\n        // 文件族已经搬完，映射没搬只是「下回合可能回到默认目录」，不能反过来报改名失败。\n        console.warn(`[MingDao] ⚠ 会话改名后工作目录映射迁移失败：${String(err?.message || err)}`);\n      }\n      if (deps.sessionMemoryCache) deps.sessionMemoryCache.delete(file);\n      return json(res, 200, { ok: true, file: path.basename(renamed) });\n    }\n    if (body.action === 'delete') {\n",
  expect: ['R1 delete "."'],
  run: DEL,
});


// ② S-01 纵深防御退回：deleteSessionFamily 不再检查 basename / 普通文件（只保留旧逻辑）。
M.mutate({
  name: '② S-01 deleteSessionFamily 纵深防御退回（basename/.jsonl/普通文件/.undo 检查全去掉）',
  file: 'src/session-files.js',
  from: [
    "  const raw = String(sessionFile ?? '');",
    "  const base = path.basename(raw);",
    "  if (!raw || base === '.' || base === '..' || !base.endsWith('.jsonl')) {",
    "    return { ok: false, error: '拒绝删除：sessionFile 必须是以 .jsonl 结尾的会话文件（不得是目录、. 或 ..）', removed: [] };",
    '  }',
    '  // `.undo` 是撤销备份目录（恢复用），不属于会话文件族——任何层级出现都拒绝。',
    "  if (raw.split(/[\\\\/]/).includes('.undo')) {",
    "    return { ok: false, error: '拒绝删除：不得删除 .undo 撤销备份', removed: [] };",
    '  }',
    '  // 主文件存在时必须是**普通文件**：目录（哪怕名字以 .jsonl 结尾）或符号链接一律拒绝。',
    '  // 不存在（lstat 抛错）保持既有「无可删」语义，由下面的快路径/锁内二次确认返回。',
    '  /** @type {any} */',
    '  let st = null;',
    '  try {',
    '    st = io.lstatSync(raw);',
    '  } catch {',
    '    st = null;',
    '  }',
    '  if (st && (st.isSymbolicLink() || !st.isFile())) {',
    "    return { ok: false, error: '拒绝删除：会话主文件不是普通文件（目录/符号链接一律拒绝）', removed: [] };",
    '  }',
    '  const fam = sessionFileFamily(raw);',
  ].join('\n'),
  to: '  const fam = sessionFileFamily(sessionFile); // 变异：退回旧实现（无纵深防御）',
  expect: ['F1：deleteSessionFamily(home 即 sessions/..) 必须拒绝'],
  run: DEL,
});

// ③ S-01 去掉 deleteSessionFamily 的 .undo 保护（路由层仍会挡 .undo，但函数级纵深防御失效）。
M.mutate({
  name: '③ S-01 deleteSessionFamily 丢掉 .undo 保护（.undo 里的 .jsonl 备份可被当会话删）',
  file: 'src/session-files.js',
  from: [
    '  // `.undo` 是撤销备份目录（恢复用），不属于会话文件族——任何层级出现都拒绝。',
    "  if (raw.split(/[\\\\/]/).includes('.undo')) {",
    "    return { ok: false, error: '拒绝删除：不得删除 .undo 撤销备份', removed: [] };",
    '  }',
  ].join('\n'),
  to: '  // 变异：去掉 .undo 保护',
  expect: ['F5b：.undo 里以 .jsonl 结尾的备份也不能按会话删'],
  run: DEL,
});

// ④ M-02 doShareCreate 退回「锁外读 → 锁外写」的旧实现（withWriteLock 整个拿掉）。
M.mutate({
  name: '④ M-02 doShareCreate 退回无锁读改写（拿掉 withWriteLock 与锁内重读）',
  file: 'src/sync-server.js',
  from: [
    'function doShareCreate(username, name) {',
    '  if (!isValidSessionName(name)) return { error: `会话名非法：${name}` };',
    '  // M-02（v0.12.6）：创建/撤销分享与其它写操作共用同一把 withWriteLock，并在**锁内重读**',
    '  // shares.json 后再改——锁外快照写回会把并发的 create/revoke/accept 结果覆盖掉（分享丢失、',
    '  // 或撤销后的分享被旧快照写回而"复活"）。存在性检查也放进锁内，避免与并发删除竞态。',
    '  return withWriteLock(() => {',
    "    if (!fs.existsSync(path.join(sessionsDir(username), name))) return { notFound: '你还没有这个会话' };",
    '    const shares = readShares();',
    "    const shareId = crypto.randomBytes(8).toString('hex'); // 16 位分享码（64bit，抗在线爆破；审计 P2-11 修正注释）",
    '    shares[shareId] = { owner: username, name, createdAt: Date.now(), pulls: 0 };',
    '    writeShares(shares);',
    "    log('share-create', username, name, shareId);",
    '    return { ok: true, shareId, name };',
    '  });',
    '}',
  ].join('\n'),
  to: [
    'function doShareCreate(username, name) {',
    '  if (!isValidSessionName(name)) return { error: `会话名非法：${name}` };',
    "  if (!fs.existsSync(path.join(sessionsDir(username), name))) return { notFound: '你还没有这个会话' };",
    '  const shares = readShares();',
    "  const shareId = crypto.randomBytes(8).toString('hex');",
    '  shares[shareId] = { owner: username, name, createdAt: Date.now(), pulls: 0 };',
    '  writeShares(shares);',
    "  log('share-create', username, name, shareId);",
    '  return { ok: true, shareId, name };',
    '}',
  ].join('\n'),
  expect: ['S2：doShareCreate 必须在 withWriteLock 内执行（M-02 写锁）'],
  run: SHARE,
});

// ⑤ M-02 doShareRevoke 退回「锁外读 → 锁外写」的旧实现（withWriteLock 整个拿掉）。
M.mutate({
  name: '⑤ M-02 doShareRevoke 退回无锁读改写（拿掉 withWriteLock 与锁内重读）',
  file: 'src/sync-server.js',
  from: [
    'function doShareRevoke(username, shareId) {',
    '  // M-02（v0.12.6）：与 doShareCreate / doShareAccept 同一把写锁 + 锁内重读 shares.json。',
    '  return withWriteLock(() => {',
    '    const shares = readShares();',
    '    const s = shares[shareId];',
    "    if (!s) return { notFound: '分享不存在' };",
    "    if (s.owner !== username) return { forbidden: '只能撤销自己的分享' };",
    '    delete shares[shareId];',
    '    writeShares(shares);',
    '    return { ok: true, shareId };',
    '  });',
    '}',
  ].join('\n'),
  to: [
    'function doShareRevoke(username, shareId) {',
    '  const shares = readShares();',
    '  const s = shares[shareId];',
    "  if (!s) return { notFound: '分享不存在' };",
    "  if (s.owner !== username) return { forbidden: '只能撤销自己的分享' };",
    '  delete shares[shareId];',
    '  writeShares(shares);',
    '  return { ok: true, shareId };',
    '}',
  ].join('\n'),
  expect: ['S2：doShareRevoke 必须在 withWriteLock 内执行（M-02 写锁）'],
  run: SHARE,
});

// ⑥ M-06 tryAcquire 把 ENOENT 重新当成永久错误直接抛（不再进有界重试预算）。
M.mutate({
  name: '⑥ M-06 tryAcquire 不再把 ENOENT 当瞬态（直接抛，不重试）',
  file: 'src/atomic-write.js',
  from: "    if (code === 'EEXIST' || code === 'ENOENT' || isTransientDenyCode(code)) return { ok: false, code, error: err };",
  to: "    if (code === 'EEXIST' || isTransientDenyCode(code)) return { ok: false, code, error: err }; // 变异：ENOENT 退回直接抛",
  expect: ['T1：ENOENT 瞬态应被重试成功，而不是直接抛出'],
  run: LOCK,
});

// ⑦ M-06 同步锁去掉「ENOENT 重试前 mkdirSync(dirname,{recursive:true})」→ 父目录被移除后无法自愈。
M.mutate({
  name: '⑦ M-06 同步锁 ENOENT 重试前不再重建父目录（临时移除目录后永久失败）',
  file: 'src/atomic-write.js',
  from: [
    "        if (got.code === 'ENOENT') {",
    '          // M-06（v0.12.6）：每次重试前重建父目录（锁竞争窗口里父目录可能刚被并发清理）。',
    '          // 建不回来 = 永久路径错误（非法盘符/路径被普通文件占用）：立刻抛原始 errno，不空转 2s。',
    '          try {',
    '            fs.mkdirSync(path.dirname(lockPath), { recursive: true });',
    '          } catch (mkdirErr) {',
    '            if (!isTransientDenyCode(/** @type {any} */ (mkdirErr)?.code)) throw got.error;',
    '          }',
    '        }',
    '        if (!transientSince) transientSince = Date.now();',
  ].join('\n'),
  to: ['        // 变异：ENOENT 重试前不再重建父目录', '        if (!transientSince) transientSince = Date.now();'].join('\n'),
  expect: ['T2：父目录被移除后应 mkdirSync 重建并重试成功'],
  run: LOCK,
});

// ⑧ M-008 去掉「非回环 + 无 TLS 默认拒绝启动」的闸门（退回旧行为：只告警、照常明文监听）。
M.mutate({
  name: '⑧ M-008 非回环无 TLS 不再默认拒绝启动（退回明文监听）',
  file: 'src/sync-server.js',
  from: '  if (!certFile && !keyFile && !loopback && !insecureAllowed) {',
  to: '  if (!certFile && !keyFile && !loopback && !insecureAllowed && false) { // 变异：不拒绝启动',
  expect: ['应拒绝启动（{"host":"0.0.0.0"}）——实际没有抛错'],
  run: TLS,
});

// ⑨ M-008 风险日志只打一次、不再持续（去掉 setInterval + unref）→ 显式例外缺"持续告警"。
M.mutate({
  name: '⑨ M-008 非回环明文风险只告警一次（去掉周期 setInterval → 不再持续输出）',
  file: 'src/sync-server.js',
  from: [
    '      insecureWarnTimer = setInterval(warnInsecure, warnEveryMs);',
    '      // 告警定时器绝不能阻止进程退出：server.close() 后事件循环要能正常收尾。',
    '      insecureWarnTimer.unref?.();',
  ].join('\n'),
  to: '      // 变异：只在启动时告警一次，不再持续输出',
  expect: ['T4：风险告警必须持续输出'],
  run: TLS,
});

// ⑩ M-008 SYNC_ALLOW_INSECURE 放宽成任意真值（'true'/'yes' 也放行）→ 只有严格 =1 例外被破坏。
M.mutate({
  name: "⑩ M-008 SYNC_ALLOW_INSECURE 放宽为任意真值（不再只认严格 '1'）",
  file: 'src/sync-server.js',
  from: "  const insecureAllowed = String(process.env.SYNC_ALLOW_INSECURE || '') === '1';",
  to: '  const insecureAllowed = Boolean(process.env.SYNC_ALLOW_INSECURE); // 变异：任意真值都放行',
  expect: ['应拒绝启动（{"host":"0.0.0.0"}）——实际没有抛错'],
  run: TLS,
});

if (!M.report()) process.exit(1);
