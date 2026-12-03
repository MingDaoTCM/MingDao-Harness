// 命令族：mingdao workspace / mcp preset（自 cli.js 拆出，评估 P0-1 拆包）
import { addWorkspace, listWorkspaces, removeWorkspace, workspacePath, touchWorkspace } from '../workspace.js';
import { presetList, buildPreset } from '../mcp-presets.js';
import { ensureHome, loadConfig, saveConfig } from '../config.js';
import { sanitizeKeepingSgr } from '../ui.js';

// 输出净化（审计 P1，v0.11.0 patch）：命令层要打印的外部内容（模型输出/文件名/远端索引/账本/
// 同步日志/任务正文）不得原样直通终端——OSC 52 可写剪贴板、OSC 0 可改窗口标题、CSI 可清屏伪造界面。
// 统一走 ui.js 的 sanitizeKeepingSgr（只放行 SGR 颜色），非字符串参数原样交给 console.log。
const safeLog = (/** @type {any} */ ...args) => console.log(...args.map((/** @type {any} */ a) => (typeof a === 'string' ? sanitizeKeepingSgr(a) : a)));

export async function handleWorkspace(/** @type {any} */ cmd, /** @type {any} */ args) {
  const sub = args[0] || 'list';
  const name = args[1];
  if (sub === 'add') {
    if (!name) {
      safeLog('用法：mingdao workspace add <名称> [目录]');
      process.exitCode = 1;
      return true;
    }
    const r = await addWorkspace(name, args[2]);
    if (r.error) {
      safeLog('[错误] ' + r.error);
      process.exitCode = 1;
      return true;
    }
    safeLog(`✓ 已登记工作空间 ${r.name} → ${r.dir}`);
    return true;
  }
  if (sub === 'remove') {
    if (!name) {
      safeLog('用法：mingdao workspace remove <名称>');
      process.exitCode = 1;
      return true;
    }
    // v0.6.2：removeWorkspace 现在可能返回 {error}（注册表写失败）。
    // 只判真值会把对象当成成功，把「写失败」说成「✓ 已移除」——那正是本批要消灭的假成功。
    const rm = await removeWorkspace(name);
    if (rm === true) safeLog(`✓ 已移除 ${name}`);
    else if (rm && /** @type {any} */ (rm).error) {
      safeLog('[错误] ' + /** @type {any} */ (rm).error);
      process.exitCode = 1;
    } else safeLog('未找到该工作空间');
    return true;
  }
  if (sub === 'path') {
    if (!name) {
      safeLog('用法：mingdao workspace path <名称>');
      process.exitCode = 1;
      return true;
    }
    const p = workspacePath(name);
    if (p) safeLog(p);
    else {
      console.error('未找到该工作空间（mingdao workspace list 查看）');
      process.exitCode = 1;
    }
    return true;
  }
  if (sub === 'use') {
    if (!name) {
      safeLog('用法：mingdao workspace use <名称>');
      process.exitCode = 1;
      return true;
    }
    const p = workspacePath(name);
    if (!p) {
      safeLog('未找到该工作空间（mingdao workspace list 查看）');
      process.exitCode = 1;
      return true;
    }
    await touchWorkspace(name);
    safeLog(`✓ 工作空间 ${name}：${p}`);
    safeLog(`  快速进入：cd "$(mingdao workspace path ${name})"（建议做成 shell 函数/别名，如 mdw() { cd "$(mingdao workspace path "$1")"; }）`);
    return true;
  }
  const ws = listWorkspaces();
  if (!ws.length) {
    safeLog('暂无工作空间。添加：mingdao workspace add <名称> [目录]');
  } else {
    safeLog('工作空间（最近使用优先）');
    for (const w of ws) safeLog(`  ${w.name.padEnd(16)} ${w.dir}`);
    safeLog('\n  进入：cd "$(mingdao workspace path <名称>)"');
  }
  return true;
}

// MCP 预设：mingdao mcp preset list|add <名称> [参数]
export async function handleMcp(/** @type {any} */ cmd, /** @type {any} */ args) {
  if (args[0] !== 'preset') return false;
  const home0 = ensureHome();
  if (args[1] === 'add') {
    const name = args[2];
    if (!name) {
      safeLog('用法：mingdao mcp preset add <名称> [参数]（列表见 mingdao mcp preset list）');
      process.exitCode = 1;
      return true;
    }
    const r = buildPreset(name, args[3], process.cwd());
    if (r.error) {
      safeLog('[错误] ' + r.error);
      process.exitCode = 1;
      return true;
    }
    const cfg0 = loadConfig();
    if (!cfg0) {
      safeLog('未初始化配置，请先运行 mingdao init');
      process.exitCode = 1;
      return true;
    }
    cfg0.mcpServers = cfg0.mcpServers || {};
    cfg0.mcpServers[name] = r.config;
    saveConfig(cfg0);
    safeLog(`✓ 已添加 MCP 服务器 ${name}（重启 mingdao web 后生效；会话内 /mcp 查看状态）`);
    return true;
  }
  safeLog('MCP 生态预设（mingdao mcp preset add <名称> 一键接入）：');
  for (const p of presetList()) {
    safeLog(`  ${p.name.padEnd(20)} ${p.label}${p.argLabel ? `（参数：${p.argLabel}）` : ''}`);
  }
  return true;
}
