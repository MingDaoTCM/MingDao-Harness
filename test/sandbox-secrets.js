// v0.14.0（审计 H-03）：bash 沙箱屏蔽宿主凭证 + safe 档 cwd=/ 不得产生可写根。
//
// 旧行为：bwrap `--ro-bind / /` 后没有任何敏感路径 mask——`safe`/`readonly` 下仍可
// `cat ~/.mingdao/credentials.json` / `~/.ssh/id_rsa`；`safe` 且 cwd=$HOME 时
// `--bind $HOME $HOME` 还能改写 `~/.mingdao`；cwd=/ 时 `--bind / /` 让整机可写。
//
// 本套件分两层：
//   A. 纯函数（任意平台可跑）：
//      · sandboxMaskPaths：只列存在路径、含 $MINGDAO_HOME 与家目录凭证名单；
//      · buildBwrapArgs：遮蔽参数必须排在 `--ro-bind / /` 与 `--bind/--ro-bind cwd` **之后**
//        （bwrap 后挂载优先）；目录用 `--tmpfs`、文件用 `--ro-bind /dev/null`；不存在的不遮蔽；
//      · guardSandboxCwd：safe + 文件系统根 → 降级 readonly；据此构造的 args 不含 `--bind / /`；
//   B. 集成（仅 Linux + bwrap 可用时执行；否则**显式打印原因跳过**）：
//      临时 HOME/MINGDAO_HOME 放假凭证 → 沙箱内 cat 读不到；safe cwd=$HOME 不得改写宿主
//      credentials.json；safe cwd=/ 结果报告 readonly 且带可见降级提示。
//
// 运行：node test/sandbox-secrets.js

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASH = await import(pathToFileURL(path.join(root, 'src', 'tools', 'bash.js')).href);

let passed = 0;
let skipped = 0;
/** @param {string} name */
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ 沙箱凭证[${name}]`);
};
/** @param {string} why */
const skip = (why) => {
  skipped += 1;
  console.log(`  ⊘ 显式跳过：${why}`);
};

/** 找到 `flag value` 这类成对参数的位置（返回 flag 的索引，找不到 -1）。 */
function pairIndex(args, flag, value) {
  for (let i = 0; i + 1 < args.length; i += 1) {
    if (args[i] === flag && args[i + 1] === value) return i;
  }
  return -1;
}

/** 找到文件型遮蔽 `--ro-bind /dev/null <file>` 的位置（返回 `--ro-bind` 的索引，找不到 -1）。 */
function fileMaskIndex(args, file) {
  for (let i = 0; i + 2 < args.length; i += 1) {
    if (args[i] === '--ro-bind' && args[i + 1] === '/dev/null' && args[i + 2] === file) return i;
  }
  return -1;
}

// ---------- A. 纯函数 ----------
const fakeHome = path.resolve(os.tmpdir(), 'mdh-sbx-fake-home');
const fakeMdh = path.join(fakeHome, '.mingdao');
const sshDir = path.join(fakeHome, '.ssh');
const awsDir = path.join(fakeHome, '.aws');
const netrcFile = path.join(fakeHome, '.netrc');
const gitCredFile = path.join(fakeHome, '.git-credentials');
const presentSet = new Set([fakeMdh, sshDir, awsDir, netrcFile, gitCredFile]);
const fakeExists = (/** @type {string} */ p) => presentSet.has(path.resolve(p));
const fakeIsDir = (/** @type {string} */ p) => p === path.resolve(fakeMdh) || p === path.resolve(sshDir) || p === path.resolve(awsDir);

{
  // ① $MINGDAO_HOME 由 mingdaoHome() 给出（尊重 MINGDAO_HOME 环境变量覆盖），只列存在路径。
  const saved = process.env.MINGDAO_HOME;
  process.env.MINGDAO_HOME = fakeMdh;
  try {
    const masks = BASH.sandboxMaskPaths({ home: fakeHome, exists: fakeExists });
    assert.deepEqual(masks, [fakeMdh, sshDir, awsDir, netrcFile, gitCredFile].map((p) => path.resolve(p)), `遮蔽名单应含 MINGDAO_HOME + 存在的凭证路径（不含不存在项），实际：${JSON.stringify(masks)}`);
    assert.ok(!masks.includes(path.resolve(fakeHome, '.gnupg')), '不存在的路径不得进入遮蔽参数（避免 bwrap 挂载点错误）');
    assert.ok(BASH.SANDBOX_MASK_DIRS.includes('.ssh') && BASH.SANDBOX_MASK_DIRS.includes('.gnupg') && BASH.SANDBOX_MASK_DIRS.includes('.aws') && BASH.SANDBOX_MASK_DIRS.includes('.kube') && BASH.SANDBOX_MASK_DIRS.includes('.docker'), '家目录凭证目录名单必须覆盖 .ssh/.gnupg/.aws/.kube/.docker');
    assert.ok(BASH.SANDBOX_MASK_FILES.includes('.netrc') && BASH.SANDBOX_MASK_FILES.includes('.git-credentials'), '文件型凭证名单必须覆盖 .netrc/.git-credentials');
    ok('sandboxMaskPaths：$MINGDAO_HOME + 家目录凭证名单，仅存在路径（缺省不遮蔽）');
  } finally {
    if (saved === undefined) delete process.env.MINGDAO_HOME;
    else process.env.MINGDAO_HOME = saved;
  }
}

{
  // ② 去重：MINGDAO_HOME 恰为家目录下已列目录时不重复。
  const dupHome = path.resolve(os.tmpdir(), 'mdh-sbx-dup-home');
  const dupSsh = path.join(dupHome, '.ssh');
  const masks = BASH.sandboxMaskPaths({ home: dupHome, mdhHome: dupSsh, exists: (p) => path.resolve(p) === dupSsh });
  assert.equal(masks.length, 1, `重复路径只遮蔽一次，实际：${JSON.stringify(masks)}`);
  assert.equal(masks[0], dupSsh, '重复时保留先出现的 MINGDAO_HOME 路径');
  ok('sandboxMaskPaths：重复路径去重');
}

{
  // ③ safe + cwd=$HOME：遮蔽必须排在 `--bind cwd cwd --unshare-net` 之后（后挂载优先）。
  const args = BASH.buildBwrapArgs({ mode: 'safe', cwd: fakeHome, command: 'echo hi', home: fakeHome, mdhHome: fakeMdh, exists: fakeExists, isDirectory: fakeIsDir });
  const roRoot = args.indexOf('--ro-bind');
  assert.equal(roRoot, 2, '首个挂载必须是 --ro-bind / /');
  assert.equal(args[2] + '|' + args[3] + '|' + args[4] + '|' + args[5], '--ro-bind|/|/|--dev', '参数顺序：--ro-bind / / --dev /dev --proc /proc --tmpfs /tmp');
  const bindIdx = pairIndex(args, '--bind', fakeHome);
  assert.ok(bindIdx > 0, 'safe 档必须 --bind cwd cwd（工作目录可写）');
  assert.ok(args.includes('--unshare-net'), 'safe 档必须断网');
  const mdhIdx = pairIndex(args, '--tmpfs', fakeMdh);
  const sshIdx = pairIndex(args, '--tmpfs', sshDir);
  assert.ok(mdhIdx > bindIdx, `$MINGDAO_HOME 遮蔽（--tmpfs）必须排在 --bind cwd 之后，bind=${bindIdx} mdh=${mdhIdx}`);
  assert.ok(sshIdx > bindIdx, `.ssh 遮蔽必须排在 --bind cwd 之后，bind=${bindIdx} ssh=${sshIdx}`);
  const netrcMaskIdx = fileMaskIndex(args, netrcFile);
  assert.ok(netrcMaskIdx > bindIdx, `.netrc 文件遮蔽必须排在 --bind cwd 之后，bind=${bindIdx} netrc=${netrcMaskIdx}`);
  assert.ok(netrcMaskIdx >= 0, '文件型凭证用 --ro-bind /dev/null <file> 遮蔽');
  assert.equal(fileMaskIndex(args, gitCredFile) >= 0, true, '.git-credentials 文件同样用 --ro-bind /dev/null 遮蔽');
  assert.equal(pairIndex(args, '--tmpfs', path.join(fakeHome, '.gnupg')), -1, '不存在的敏感路径不得出现在参数里');
  // 遮蔽必须在 --chdir 之前、命令之前。
  const chdirIdx = args.indexOf('--chdir');
  assert.ok(chdirIdx > mdhIdx && chdirIdx > netrcMaskIdx, '--chdir 必须排在所有遮蔽之后');
  assert.deepEqual(args.slice(chdirIdx), ['--chdir', fakeHome, '--', '/bin/bash', '-lc', 'echo hi'], '尾部应为 --chdir cwd -- /bin/bash -lc command');
  ok('buildBwrapArgs(safe, cwd=$HOME)：敏感路径遮蔽排在 --ro-bind / / 与 --bind cwd 之后（目录 tmpfs / 文件 /dev/null）');
}

{
  // ④ readonly：cwd 只读、不断网；遮蔽同样生效且排在 --ro-bind cwd 之后。
  const cwd = path.resolve(os.tmpdir(), 'mdh-sbx-work');
  const args = BASH.buildBwrapArgs({ mode: 'readonly', cwd, command: 'ls', home: fakeHome, mdhHome: fakeMdh, exists: fakeExists, isDirectory: fakeIsDir });
  assert.ok(pairIndex(args, '--ro-bind', cwd) > 0, 'readonly 档必须 --ro-bind cwd cwd');
  assert.equal(pairIndex(args, '--bind', cwd), -1, 'readonly 档不得出现 --bind cwd（不得可写）');
  assert.ok(!args.includes('--unshare-net'), 'readonly 档语义不变（不断网）');
  const cwdRoIdx = pairIndex(args, '--ro-bind', cwd);
  assert.ok(pairIndex(args, '--tmpfs', fakeMdh) > cwdRoIdx, '遮蔽必须排在 cwd 挂载之后');
  assert.ok(fileMaskIndex(args, netrcFile) > cwdRoIdx, '文件遮蔽必须排在 cwd 挂载之后');
  ok('buildBwrapArgs(readonly)：工作目录只读、不断网，遮蔽依然排在 cwd 挂载之后');
}

{
  // ⑤ guardSandboxCwd：safe + 文件系统根 → readonly；其他组合不变。
  const fsRoot = path.parse(path.resolve(process.cwd())).root;
  const gRoot = BASH.guardSandboxCwd('safe', fsRoot);
  assert.deepEqual(gRoot, { mode: 'readonly', cwd: path.resolve(fsRoot), rootDowngraded: true }, `safe + 根目录必须降级 readonly，实际：${JSON.stringify(gRoot)}`);
  const gSub = BASH.guardSandboxCwd('safe', path.join(fsRoot, 'tmp'));
  assert.equal(gSub.mode, 'safe', 'safe + 非根目录不降级');
  assert.equal(gSub.rootDowngraded, false, 'safe + 非根目录不标记降级');
  assert.equal(BASH.guardSandboxCwd('readonly', fsRoot).mode, 'readonly', 'readonly + 根目录保持 readonly');
  assert.equal(BASH.guardSandboxCwd('readonly', fsRoot).rootDowngraded, false, 'readonly + 根目录不标记降级');
  assert.equal(BASH.guardSandboxCwd('off', fsRoot).mode, 'off', 'off + 根目录保持 off');
  assert.equal(BASH.guardSandboxCwd('safe', '/').rootDowngraded, process.platform !== 'win32' ? true : BASH.guardSandboxCwd('safe', '/').rootDowngraded, 'POSIX 下 / 必须是根');
  ok('guardSandboxCwd：safe+文件系统根降级 readonly；safe+子目录/readonly/off 不变');
}

{
  // ⑥ cwd=/ 的 safe 不得产生可写根：按守卫降级后构造的 args 不含 `--bind / /`、不含 --unshare-net，
  //    根仍是 `--ro-bind / /`，工作目录为 `--ro-bind / /`。
  const fsRoot = path.parse(path.resolve(process.cwd())).root;
  const g = BASH.guardSandboxCwd('safe', fsRoot);
  const args = BASH.buildBwrapArgs({ mode: g.mode, cwd: g.cwd, command: 'echo root-probe', home: fakeHome, mdhHome: fakeMdh, exists: () => false });
  assert.equal(pairIndex(args, '--bind', fsRoot), -1, 'cwd=/ 时 safe 降级后不得出现 --bind / /（整机可写）');
  assert.ok(pairIndex(args, '--ro-bind', fsRoot) >= 0, 'cwd=/ 时工作目录必须只读（--ro-bind / /）');
  assert.ok(!args.includes('--unshare-net'), '降级 readonly 语义：不额外断网');
  const bindFlags = args.filter((a) => a === '--bind').length;
  assert.equal(bindFlags, 0, `cwd=/ 降级后整个参数不得含任何 --bind，实际 ${bindFlags} 个`);
  ok('cwd=/ 的 safe 不产生可写根：无 --bind / /，根与工作目录均只读');
}

{
  // ⑦ v0.15.0（RR-2）：cwd 落在 $MINGDAO_HOME 内时，只遮蔽 mdh 内敏感单文件/子目录，不得整目录 --tmpfs——
  // 否则 bwrap 后挂载会把 cwd（其子目录）清空，`--chdir cwd` 落到空目录 → 命令必失败。
  const mdhRoot = path.resolve(os.tmpdir(), 'mdh-sbx-mdhroot');
  const workInMdh = path.join(mdhRoot, 'workspace');
  const credFile = path.join(mdhRoot, 'credentials.json');
  const configFile = path.join(mdhRoot, 'config.json');
  const ledgerFile = path.join(mdhRoot, 'ledger-key.json');
  const pemFile = path.join(mdhRoot, 'update-signing-key.pem');
  const ossFile = path.join(mdhRoot, 'oss.env');
  const signDir = path.join(mdhRoot, 'update-signing');
  const sset = new Set([credFile, configFile, ledgerFile, pemFile, ossFile, signDir]);
  const sExists = (/** @type {string} */ p) => sset.has(path.resolve(p));
  const sIsDir = (/** @type {string} */ p) => path.resolve(p) === path.resolve(signDir);
  const args = BASH.buildBwrapArgs({ mode: 'safe', cwd: workInMdh, command: 'echo inside-mingdao', home: fakeHome, mdhHome: mdhRoot, exists: sExists, isDirectory: sIsDir });
  assert.equal(pairIndex(args, '--tmpfs', mdhRoot), -1, `cwd 落在 MINGDAO_HOME 内时不得对整目录 --tmpfs（会把 cwd 清空），实际：${JSON.stringify(args)}`);
  for (const f of [credFile, configFile, ledgerFile, pemFile, ossFile]) {
    assert.ok(fileMaskIndex(args, f) >= 0, `cwd 落在 MINGDAO_HOME 内时仍须遮蔽 ${path.basename(f)}（--ro-bind /dev/null）`);
  }
  assert.ok(pairIndex(args, '--tmpfs', signDir) >= 0, 'update-signing 目录仍须遮蔽（内有 update-signing-key.json）');
  const chdirIdx = args.indexOf('--chdir');
  assert.deepEqual(args.slice(chdirIdx), ['--chdir', workInMdh, '--', '/bin/bash', '-lc', 'echo inside-mingdao'], '--chdir 仍应指向 cwd（不是被 tmpfs 清空的目录）');
  // 反证：cwd 不在 mdh 内时仍整目录 tmpfs（既有安全语义不变）。
  const argsOut = BASH.buildBwrapArgs({ mode: 'safe', cwd: '/somewhere-else', command: 'x', home: fakeHome, mdhHome: mdhRoot, exists: (p) => sExists(p) || p === mdhRoot, isDirectory: (p) => sIsDir(p) || p === mdhRoot });
  assert.ok(pairIndex(argsOut, '--tmpfs', mdhRoot) >= 0, 'cwd 不在 mdh 内时仍须整目录 tmpfs（防止读 credentials）');
  ok('RR-2：cwd 落在 $MINGDAO_HOME 内 → 只遮蔽 mdh 内敏感单文件/子目录，不整目录 tmpfs；--chdir 仍指向 cwd；cwd 在 mdh 外仍整目录 tmpfs');
}

// ---------- B. 集成（Linux + bwrap）----------
const sandboxAvailable = process.platform === 'linux' && BASH.detectSandbox() === 'bwrap';
if (!sandboxAvailable) {
  skip(`bash 沙箱集成用例（H-03）需要 Linux + bubblewrap（当前 platform=${process.platform}，detectSandbox=${BASH.detectSandbox()}）——纯函数断言已覆盖参数顺序与守卫生效`);
} else {
  const savedHome = process.env.HOME;
  const savedMdh = process.env.MINGDAO_HOME;
  const fakeHomeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-sbx-home-'));
  const fakeMdhDir = path.join(fakeHomeDir, '.mingdao');
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdh-sbx-work-'));
  const CRED = '{"deepseek":"' + 'sk-sandbox-secret-' + 'x'.repeat(8) + '"}';
  try {
    fs.mkdirSync(fakeMdhDir, { recursive: true });
    fs.writeFileSync(path.join(fakeMdhDir, 'credentials.json'), CRED, { mode: 0o600 });
    fs.mkdirSync(path.join(fakeHomeDir, '.ssh'), { recursive: true });
    fs.writeFileSync(path.join(fakeHomeDir, '.ssh', 'id_rsa'), 'SECRET-SSH-KEY-' + 'y'.repeat(8) + '\n', { mode: 0o600 });
    fs.writeFileSync(path.join(fakeHomeDir, '.netrc'), 'machine example.invalid password SECRET-NETRC\n', { mode: 0o600 });
    fs.writeFileSync(path.join(fakeHomeDir, '.git-credentials'), 'https://user:SECRET-GITCRED@example.invalid\n', { mode: 0o600 });
    process.env.HOME = fakeHomeDir;
    process.env.MINGDAO_HOME = fakeMdhDir;

    await (async () => {
      const r = await BASH.runBash({ command: `cat "${path.join(fakeMdhDir, 'credentials.json')}" 2>&1; echo code=$?` }, { cwd: workDir, cfg: { sandbox: 'safe' } });
      assert.equal(r.sandbox, 'safe', `集成前提：safe 沙箱应生效，实际 sandbox=${r.sandbox} note=${r.note}`);
      assert.ok(!String(r.stdout).includes('sk-sandbox-secret'), `safe 沙箱内不得读到 $MINGDAO_HOME/credentials.json，stdout=${JSON.stringify(String(r.stdout).slice(0, 200))}`);
      assert.ok(!String(r.stdout).includes('code=0'), '读取被遮蔽的 credentials 应失败（非 0 退出码）');
      ok('集成：safe 沙箱内 cat $MINGDAO_HOME/credentials.json 失败且不泄露');
    })();

    await (async () => {
      const r = await BASH.runBash({ command: `cat "$HOME/.ssh/id_rsa" 2>&1; echo sshcode=$?; cat "$HOME/.netrc" 2>&1; echo netrccode=$?` }, { cwd: workDir, cfg: { sandbox: 'safe' } });
      assert.equal(r.sandbox, 'safe', 'safe 沙箱应生效');
      assert.ok(!String(r.stdout).includes('SECRET-SSH-KEY'), `safe 沙箱内不得读到 ~/.ssh/id_rsa，stdout=${JSON.stringify(String(r.stdout).slice(0, 200))}`);
      assert.ok(!String(r.stdout).includes('SECRET-NETRC'), 'safe 沙箱内不得读到 ~/.netrc');
      assert.ok(!String(r.stdout).includes('sshcode=0'), '读取被遮蔽的 ~/.ssh/id_rsa 应失败');
      ok('集成：safe/readonly 沙箱内读不到 ~/.ssh 与 ~/.netrc');
    })();

    await (async () => {
      // safe + cwd=$HOME：工作目录可写，但 ~/.mingdao 被 tmpfs 覆盖——写入不落到宿主。
      const r = await BASH.runBash({ command: `echo hacked > "${path.join(fakeMdhDir, 'credentials.json')}" 2>&1; echo writecode=$?` }, { cwd: fakeHomeDir, cfg: { sandbox: 'safe' } });
      assert.equal(r.sandbox, 'safe', 'safe 沙箱应生效（cwd=$HOME）');
      assert.equal(fs.readFileSync(path.join(fakeMdhDir, 'credentials.json'), 'utf8'), CRED, 'safe + cwd=$HOME 时宿主 ~/.mingdao/credentials.json 不得被改写');
      assert.equal(fs.readFileSync(path.join(fakeHomeDir, '.ssh', 'id_rsa'), 'utf8').includes('SECRET-SSH-KEY'), true, '宿主 ~/.ssh 私钥保持原样（未被遮蔽挂载影响）');
      ok('集成：safe + cwd=$HOME 不得改写宿主 credentials.json（tmpfs 遮蔽优先于可写工作目录）');
    })();

    await (async () => {
      const r = await BASH.runBash({ command: 'echo root-safe-probe' }, { cwd: '/', cfg: { sandbox: 'safe' } });
      assert.equal(r.ok, true, `cwd=/ safe 降级后命令应仍可执行，结果：${JSON.stringify(r).slice(0, 200)}`);
      assert.equal(r.sandbox, 'readonly', `safe + cwd=/ 必须降级为 readonly（不得报告 safe），实际：${r.sandbox}`);
      assert.ok(String(r.stdout).includes('root-safe-probe'), '命令输出必须保留');
      assert.ok(String(r.stdout).includes('工作目录是文件系统根'), `根目录降级必须用户可见（stdout），实际：${JSON.stringify(String(r.stdout).slice(0, 160))}`);
      assert.ok(String(r.note || '').includes('工作目录是文件系统根'), '根目录降级必须写进 note（状态可查）');
      assert.ok(!String(r.note || '').includes('未隔离执行'), '降级到 readonly 是仍隔离的，不得误报“未隔离执行”');
      ok('集成：safe + cwd=/ 降级 readonly + 可见提示（不产生可写根）');
    })();
  } finally {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    if (savedMdh === undefined) delete process.env.MINGDAO_HOME;
    else process.env.MINGDAO_HOME = savedMdh;
    try {
      fs.rmSync(fakeHomeDir, { recursive: true, force: true });
    } catch {}
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {}
  }
}

console.log(`\n沙箱凭证屏蔽测试全部通过：${passed} 项 ✓${skipped ? `（${skipped} 项显式跳过：本机无 Linux+bwrap）` : ''}`);
