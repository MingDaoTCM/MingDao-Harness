# MingDao Harness v0.12.5 发布说明

> 状态：**已发布**（tag `v0.12.5`）
> 主题：**发布链修复** —— OSS 签名串用原始 key（含空格产物名 403）
> 性质：**patch**

---

## 1. 现象（v0.12.4 真机发布）

v0.12.4 的 publish 新增「上传安装包到 OSS」，结果 **8/12 成功、4 个 403**：

```
MingDao Harness-0.12.4-arm64-mac.zip          ← 空格名
MingDao Harness-0.12.4-arm64-mac.zip.blockmap
MingDao Harness-0.12.4-mac.zip
MingDao Harness-0.12.4-mac.zip.blockmap
```

Release 资产建好了、签名也上传了，所以用户侧发布是完整的（产物由手动 MirrorSync 补齐，OSS 19 对象、12/12 匿名 206），
但**流水线是红的**——这不能留。

## 2. 根因（真机对照验证）

`scripts/oss-sync.mjs` 的签名串 `CanonicalizedResource` 逐段 `encodeURIComponent`：

```
/bucket/downloads/MingDao%20Harness-0.12.4-arm64-mac.zip   ← 与 OSS 端计算不一致 → 403
```

在 HK 服务器上用真 OSS 凭据做 A/B：

| 签名串里的写法 | 结果 |
| --- | --- |
| `%20`（编码） | **403** |
| 原始空格（不编码） | **200** ✓ |
| 中文名 + 原始字符 | **200** ✓ |

## 3. 修复

- `ossResource()` 用**原始 key**（请求 URL 仍然编码——签名串与请求路径是两件事，不能混）；
- publish 上传前把工件名里的**空格换成点号**，与 Release 资产/更新清单命名一致
  （否则 feed 里的 `path` 指向一个 OSS 上不存在的对象）；
- 新增 `test/oss-sync.js`：签名串必须是原始 key、不得出现 `%20`；
- smoke 绊线：publish 必须 **mv 改名**（只出现 `tr` 不算——v0.12.4 正是这样漏的）、必须直传 OSS。

## 4. 验证

- 真机 OSS 探针：空格名 + 中文名上传 200（探针对象已删除）；
- 变异 `batch108`（4 条，4/4 抓住），总数 **1036**；
- 门禁：typecheck 0 / strict 0 / preflight ✓ / doc-lint ✓ / smoke ✓ / `run-all` **74/74** /
  变异 **1036 条 4/4 片全中**。

## 5. 未验证

- 本次修复的**真实发布链验证**就是 v0.12.5 自己（下一次发版看 publish 的「上传 OSS」是否 12/12 成功）；
- UOS 真机安装（v0.12.4 引入）仍待用户实测。

## 6. 升级方式

- 桌面/CLI 正常更新；UOS 用户仍需先手动装一次（见 v0.12.4 说明）。

## 状态记录

- 2026-12-20T07:50:00.000Z | 状态：已发布 | commit：b4a16dc02bc38a362999a4ea7c37ad10246fbf34 | runner：local/darwin/node24 | by：agent-59 | note：tag v0.12.5 已存在；状态由 release-state 机制回填（MDH-L-004）
