// 批一百零五（v0.12.1，真机事故回归网：latest_reminder 格式 + 聊天交付物卡操作）：
// 把本次修复的每一处逐个改回缺陷，对应断言必须当场红，且失败输出出现 expect 关键词
// （关键词对不上算逃逸——很可能红的不是你改坏的那条）。
//
// 覆盖（8 条）：
//   latest_reminder（5 条）：
//     ① 星期改回恒英文（真机 400 的原始形态：中文语言 + Sunday）；
//     ② 删掉「非法文本不注入」（坏格式会直接发给服务端，整轮 400）；
//     ③ 未知语言不再回落 English（输出自相矛盾/非法组合）；
//     ④ 日期真实性校验删除（2026-02-30 之类会被当合法）；
//     ⑤ platform 白名单删除（把 desktop 之类原样上报）。
//   聊天交付物卡（2 条）：
//     ⑥ done 事件不走 renderDeliverCard（回到"只有右栏有操作"）；
//     ⑦ 卡片不再接 openDeliverMenu（⋯ 菜单没了）。
//   渠道映射（1 条）：
//     ⑧ 服务端忽略 body.platform（桌面壳永远上报 Web，平台语义失真）。
//
// 用法：node test/mutate/batch105-reminder-deliver.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const CONTRACT = () => M.suite('test/deepseek-app-contract.js');
const SMOKE = () => M.suite('test/smoke.js');

// —— latest_reminder ——

// ① 星期恒英文：真机事故的原始形态
M.mutate({
  name: '① buildLatestReminder 星期改回恒英文（中文语言 + Sunday）',
  file: 'src/deepseek-app.js',
  from: "  const wd = weekday || table[now.getDay()];",
  to: "  const wd = weekday || LATEST_REMINDER_WEEKDAYS.English[now.getDay()];",
  expect: ['DS-25'],
  run: CONTRACT,
});

// ② 非法不注入被删除
M.mutate({
  name: '② withLatestReminder 删掉 fail-closed（坏格式照发）',
  file: 'src/deepseek-app.js',
  from: "  if (!isValidLatestReminder(line)) return out;",
  to: '',
  expect: ['DS-26'],
  run: CONTRACT,
});

// ③ 未知语言不回落 English
M.mutate({
  name: '③ 未知语言不再回落 English（中文表兜底输出自相矛盾）',
  file: 'src/deepseek-app.js',
  from: "  const lang = Object.prototype.hasOwnProperty.call(LATEST_REMINDER_WEEKDAYS, language) ? language : 'English';\n  const table = LATEST_REMINDER_WEEKDAYS[/** @type {keyof typeof LATEST_REMINDER_WEEKDAYS} */ (lang)];",
  to: "  const lang = language;\n  const table = LATEST_REMINDER_WEEKDAYS.English;",
  expect: ['DS-25'],
  run: CONTRACT,
});

// ④ 日期真实性校验删除
M.mutate({
  name: '④ parseLatestReminder 不再校验日期真实性（2026-02-30 通过）',
  file: 'src/deepseek-app.js',
  from: "  if (Number.isNaN(d.getTime()) || localDateText(d) !== date) return null;",
  to: '',
  expect: ['DS-25'],
  run: CONTRACT,
});

// ⑤ platform 白名单删除
M.mutate({
  name: '⑤ buildLatestReminder 删 platform 白名单（非法值原样上报）',
  file: 'src/deepseek-app.js',
  from: "  const platform = LATEST_REMINDER_PLATFORMS.includes(channel) ? channel : 'Web';",
  to: "  const platform = channel;",
  expect: ['DS-25'],
  run: CONTRACT,
});

// —— 聊天交付物卡 ——

// ⑥ done 事件不走 renderDeliverCard
M.mutate({
  name: '⑥ done 事件改回只拼路径（聊天里没有操作）',
  file: 'src/web/app.js',
  from: "        renderDeliverCard(ev.stats&&ev.stats.deliverables, msg);",
  to: "        void 0;",
  expect: ['renderDeliverCard'],
  run: SMOKE,
});

// ⑦ 卡片不接 ⋯ 菜单
M.mutate({
  name: '⑦ 聊天交付物卡不再接 openDeliverMenu',
  file: 'src/web/app.js',
  from: "    more.onclick = (e) => { e.stopPropagation(); openDeliverMenu(item, more); };",
  to: "    more.onclick = (e) => { e.stopPropagation(); };",
  expect: ['openDeliverMenu'],
  run: SMOKE,
});

// ⑧ 服务端忽略 body.platform
M.mutate({
  name: '⑧ 服务端忽略 body.platform（桌面壳也只报 Web）',
  file: 'src/web/app-mode-run.js',
  from: "    const reminderChannel = body.platform === 'App' ? 'App' : 'Web';",
  to: "    const reminderChannel = 'Web';",
  expect: ['body.platform'],
  run: SMOKE,
});

const ok = M.report();
process.exit(ok ? 0 : 1);
