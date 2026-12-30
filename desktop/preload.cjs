// 桌面版 preload（v0.6.8）：向 WebUI 暴露**极小**的桌面能力面。
//
// 为什么需要：登记/添加工作空间的目录选择此前只能在网页里一层层点（还要先知道绝对路径），
// 桌面版完全可以弹**系统原生目录选择器**并默认停在用户家目录。
//
// 安全纪律（与整个项目一致）：
//   · 只暴露**白名单函数**，不暴露 ipcRenderer 本体、不暴露 Node（渲染进程仍拿不到 require/fs）；
//   · 通道名写死，主进程侧对参数只当"起点目录 / 待操作文件"用，不做任何字符串拼接，
//     且所有路径参数都会在主进程用 resolveInside 独立复核（渲染层传的 root 不可信）；
//   · v0.12.6（审计 H-01 / M-04）：这里的 `root` 只是**声明**——主进程用自持的可信工作空间
//     清单（workspaces.json / session-workspaces.json / 启动 cwd）复核，并校验 IPC 发送方
//     必须来自主窗口主框架 + 精确受信 origin（见 main.js 的 createFileIpcGate）。
//     本文件只转发 `{path, root}`，绝不自己扩权；仍不暴露 ipcRenderer 本体。
//   · sandbox: true + contextIsolation: true 不变——preload 只能碰 contextBridge/ipcRenderer。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('__MDH_DESKTOP__', {
  /** 弹原生目录选择器；startDir 为空时停在当前系统用户的家目录。取消返回 null。 */
  pickDirectory: (startDir) => ipcRenderer.invoke('mdh:pick-directory', startDir || null),
  /** 供前端判断"我在桌面壳里"（浏览器里为 undefined，会自动回退到内置浏览弹窗） */
  isDesktop: true,
  /**
   * v0.14.1：桌面壳内「帮助 › 检查更新」（Web 顶栏 ? 菜单与顶栏 ⤓ 共用）触发主进程的更新检查。
   * 无参数、不返回更新内容（结果由主进程原生对话框呈现）；主进程校验发送方为受信主框架。
   */
  checkForUpdates: () => ipcRenderer.invoke('mdh:check-updates'),
  /**
   * UI v2 §13.3 交付物文件操作（三个**窄**能力，全部返回 { ok, ... } 结果对象）：
   *   · reveal：在文件管理器里定位文件（不执行内容）；
   *   · saveAs：另存为（主进程只做复制，目标由系统保存对话框选择）；
   *   · open：交给系统默认应用打开。
   * root 必须是主进程可信工作空间之一（否则拒绝），path 再由 resolveInside（realpath 目录包含）
   * 复核，越界一律拒绝；发送方不是主窗口主框架/受信 origin 时返回 `拒绝：非受信来源`。
   */
  fileActions: {
    reveal: (path, root) => ipcRenderer.invoke('mdh:reveal-file', { path, root }),
    saveAs: (path, root, defaultName) => ipcRenderer.invoke('mdh:save-file-as', { path, root, defaultName }),
    open: (path, root) => ipcRenderer.invoke('mdh:open-file', { path, root }),
  },
});
