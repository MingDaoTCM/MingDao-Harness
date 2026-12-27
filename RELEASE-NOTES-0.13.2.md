# MingDao Harness v0.13.2 发布说明

> 状态：**待发布**（tag `v0.13.2`）
> 主题：**UOS 20 安装器 argv 修复** —— 同一个 .deb 双击能装、应用内更新退出码 1 的根因
> 性质：**patch**（只改 `desktop/deb-update.js` + 测试/变异 + 文档）
> 背景：v0.13.1 真机反馈——UOS 20 仍「系统 deb 安装器返回退出码 1」；**手动双击同一个 .deb 正常**；macOS / Windows 更新正常

---

## 根因：cmd 换了，args 还是 pkexec 的形态

v0.13.1 把安装方式从 `pkexec deepin-deb-installer <deb>` 改成了「以当前用户直接运行安装器」，`cmd` 改对了，但 `args` 留成了：

```js
cmd:  installer,            // /usr/bin/deepin-deb-installer
args: [installer, p],       // ← pkexec 时代的形态
```

**Node 的 `spawn(cmd, args)` 会组成 `argv = [cmd, ...args]`** → 安装器收到的 argv 是
`[deepin-deb-installer, deepin-deb-installer, mingdao-update-0.13.1.deb]`：
它把 **argv[1]（安装器可执行文件自己）当成待安装文件** → 校验失败 → **退出码 1**，不弹窗、不写日志。
而手动双击时文件管理器传的是 `[deepin-deb-installer, mingdao-update-0.13.1.deb]` → 正常。

> 规则：**cmd 是安装器时 args 只能是 `[deb]`**；cmd 是 pkexec 时 args 才是 `[installer, deb]`。
> （`fallbackHint` 是给人复制的命令行，仍是 `<installer> <deb>`，不受 argv 形态影响。）

## 修复

- `desktop/deb-update.js` installer 分支：`args: [p]`；注释写明 Node spawn 的 argv 语义与这次真机教训。
- `test/deb-update.js` ⑪f：`args` 期望 `['/tmp/x.deb']`；**新增 argv 形态断言**（`argv=[cmd,...args]` 恰好 2 项、`argv[1]` 必须是 .deb、args 不得含安装器自身）。
- `test/mutate/batch107-uos-install.mjs` ③ 重新锚定（cmd 改回 pkexec + pkexec 形态 args）；
- `test/mutate/batch122-desktop-hotfix.mjs` ② **反向**：`[p]` → `[installer, p]` 的回归变异（19/19 抓到）；
- 文档：CHANGELOG / 本说明。

## 门禁（本机）

- `test/deb-update.js` 24 项；`batch107` 9/9；`batch122` 19/19；
- 变异总数不变 **1288**（只改语义/锚点）；run-all 100 套；
- typecheck / strict / preflight / doc-lint / smoke 全绿；CI 与发布实测见状态记录。

## 未验证

- **UOS 20 真机**：按「双击可行」→ argv 必须是 `[installer, deb]` 推断并修复，**待你下一次应用内更新确认**；
- 其余同 v0.13.1（`--dir` 守卫正式包路径未重测、Electron 45 真机、签名/公证、真实更新重启、手机/读屏、真实 DeepSeek 上游）。

## 升级

- UOS 20（当前 0.13.0 或 0.13.1）：应用内「检查更新」→ 0.13.2 → 这次安装器收到的 argv 是 `[安装器, .deb]`，应与双击一致；
  仍失败请发 `~/.mingdao/logs/desktop.log` 的 `stage=install` 行。
- macOS / Windows：正常（0.13.1 已确认更新正常）。
