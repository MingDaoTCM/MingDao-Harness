// 显式权限「提权到 auto」的单一判定（v0.13.0，审计 M-02 报告1）。
//
// 背景：`/api/chat` 早就有 H-10 闸门（无令牌不许靠请求体把权限提到 auto），但 `/api/schedule`
// 把 `body.permission` 原样落盘、worker 又原样使用 auto —— 同机任意进程绕过 chat 的闸门即可
// 建一个免确认执行的定时任务。修法不是再写一份 `if (auto && !token)`，而是把「什么算提权、
// 什么时候算已授权」收成这一个纯函数，chat / config / schedule 都调它。
//
// 语义（只收紧，不放松）：
//   · 显式 ask / readonly 是收紧，任何情况都允许；非法/缺失值不算提权（由各入口自己决定忽略还是 400）。
//   · 显式 auto 只有三种「已授权来源」放行：
//       1) 访问令牌已启用（authEnabled=true）——请求方必须持 token 才能走到路由；
//       2) config.json 基线本来就是 auto（baselineMode='auto'）——用户写进文件的设置，不是请求体提权；
//       3) 调用方显式使用可信来源（CLI 直连 worker；不经过本函数，见 tasks/worker.js 的复核）。
// 各入口对拒绝的表达可以不同：chat 降级并把原因写进 banner；schedule 直接 403（不做静默降级）；
// config 是改持久设置，无令牌时一律按非 auto 基线处理（比本函数默认更严，调用方传 baselineMode）。
export const PERMISSION_MODES = new Set(['ask', 'auto', 'readonly']);

/**
 * 把字符串或 `{ mode: ... }` 对象形态的权限规整成枚举值；非法/缺失返回 null。
 * @param {any} value
 * @returns {'ask'|'auto'|'readonly'|null}
 */
export function permissionModeOf(value) {
  const raw = value && typeof value === 'object' ? value.mode : value;
  const m = String(raw ?? '');
  return /** @type {any} */ (PERMISSION_MODES.has(m) ? m : null);
}

/**
 * 请求体显式 permission 的提权闸门（纯函数，chat / schedule / config 共用的唯一判定）。
 * @param {{ explicit?: any, authEnabled?: boolean, baselineMode?: any }} [input]
 * @returns {{ allowed: boolean, mode: 'ask'|'auto'|'readonly'|null, code: 'PERMISSION_AUTO_REQUIRES_TOKEN'|null, reason: string|null }}
 */
export function resolveExplicitPermission({ explicit = null, authEnabled = false, baselineMode = 'ask' } = {}) {
  const mode = permissionModeOf(explicit);
  if (mode !== 'auto') return { allowed: true, mode, code: null, reason: null };
  if (authEnabled === true) return { allowed: true, mode, code: null, reason: null };
  if ((permissionModeOf(baselineMode) ?? 'ask') === 'auto') return { allowed: true, mode, code: null, reason: null };
  return {
    allowed: false,
    mode,
    code: 'PERMISSION_AUTO_REQUIRES_TOKEN',
    reason:
      '未配置访问令牌：本机信任模式下不能通过请求体把权限提升为 auto（同机任意进程都可自行应答权限确认，等于把确认这道门整个移除）。' +
      '请先启用访问令牌（mingdao web --auth-token <令牌>，或 config.json 的 web.token / 环境变量 MINGDAO_WEB_TOKEN）；' +
      '或在 config.json 里显式写 permission=auto 后重试。',
  };
}
