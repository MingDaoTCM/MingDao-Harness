# MingDao Harness v0.12.3 发布说明

> 状态：**待发布**（tag `v0.12.3`）
> 主题：**发版提速**（不改产品行为、不改测试强度）
> 性质：**patch，工程效率**

---

## 1. 为什么要做

v0.12.1 实测：从「CI 先行全绿」到「released」共 **3 小时 20 分**。拆开看：

| 环节 | 实测 |
| --- | --- |
| CI 五腿（parallel） | **60.3 min**，其中「变异验证」在 5 条腿各 36–51 min（≈85%） |
| tag 推送后的第二次全量 CI | **60 min**（tag 树与 main 只差版本号两行） |
| Desktop（4 构建 + test + publish） | 24 min（构建本身 1–4.5 min，test job 21 min） |
| npm / 签名 / feed / 官网 / 深圳镜像 / verify | 各 1–3 min |

结论：**两次全量变异吃掉了约 2 小时**，其余环节都已经是分钟级。

## 2. 四处改动

### ① CI 变异分片（60 → ~20 min）

`test/mutate/shard.mjs` 新增 `--print-shard i/N`：只打印第 i 片的批次清单，不跑。
分桶算法与本地 `npm run mutate:shard` **同一套**（按批次体积 LPT）。
`ci.yml` 矩阵给每条腿分配 `shard 0..3`，每条腿只跑一片（~10–13 min）；
4 片并集覆盖全部 **95 批 / 1024 条变异**（smoke §167 每次都会算并集，漏一片即红）。

### ② tag 不再触发全量 CI（−60 min）

`ci.yml` 去掉 `tags: ['v*']` 触发。**tag 树不是没人守**：

- `desktop.yml` 的 `test` job 在 tag 树上跑：tag==version 校验、preflight、smoke、strict 棘轮、doc-lint、run-all；
- 新增 `mutate` job：4 片矩阵并行跑全量变异（~3–4 min/片）；
- `publish` 的 `needs: [build, test, mutate]` —— 任一红则不发布。

依据：打 tag 前的硬不变式是 `git diff <main>..<tag> -- src test packs` 为空（只差版本号两行）。

### ③ Desktop 变异拆片（21 → ~12 min）

原来 test job 串行 `mutate:shard`（12.5 min），现在拆成 4 片并行 job，与 `test`、`build` 并行。

### ④ MirrorSync 自动触发

`on: release: types: [published]` → Desktop publish 建好 Release 后**自动**把资产推到 OSS，
不再需要发版时人工 dispatch 一次；手动入口保留（补发历史 tag 时仍可用）。

## 3. 验证

- `--print-shard 0..3` 并集 = 95/95 批（smoke §167 断言）；
- CI 形态命令 `node test/mutate/run.mjs --only "$files"` 本地实跑通过；
- 三份 workflow 通过 YAML 解析；
- 门禁：typecheck 0 / strict 0 / preflight ✓ / doc-lint ✓ / smoke ✓ / `run-all` **73/73** /
  本地 `mutate:shard` **1024 条 4/4 片全中**。

## 4. 预期效果与取舍

**预期**：发版墙钟 3h20m → **~1h**（CI 60→~20 min；tag CI 60→0；Desktop 门禁 21→~12 min；MirrorSync 省一次人工派发）。

**取舍（如实记录）**：变异验证从"5 个平台各跑一遍全量"变成"全量跑一次、分散到平台"。
跨平台语义差异的批次（如 batch94 ⑨ 的 win32 跳过路径）只在它被分到的那条腿验证。
对纯 JS 断言影响很小，但这是真实变化，不是"等价替换"。

## 5. 未验证

- 本次改动全部是 **workflow/脚本**，真实验证只能靠**下一次发版**（v0.12.3 自己就是第一次）。
- 若首次 CI 因分片命令出错而红，按日志里的 `本腿 shard i/4：N 批` 定位；`--print-shard` 是纯函数，可本地复现。

## 6. 升级方式

- CLI：`npm i -g mingdao-harness@0.12.3`
- 桌面：应用内「检查更新」
- Linux deb：`sudo apt install ./mingdao-0.12.3-amd64.deb`（或应用内更新；v0.12.2 已修 127）
