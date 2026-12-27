// 批一百二十三（v0.13.2 U4 长流 / 长会话 / 恢复）：把每处修复逐个改回缺陷，
// 对应守卫 test/ui-u4.js 必须当场红（基线先绿）。
//
// 覆盖（19 条）：
//   U4-1（①–③ + ⑲）：消息窗口切片 / 加载更早滚动锚点 / loadSession 走窗口渲染；
//   U4-2（④–⑨）：指数退避封顶 / 恢复判定（tool 丢失→gap、到上限→gap、旧事件不计）/
//                /api/events?after= 游标 / 游标推进 / 运行条「已恢复」；
//   U4-3（⑯–⑱）：流式 80ms 节流 / document.hidden 暂停轮询 / 长代码预览限行 300；
//   U4-4（⑩⑪）：上滚不抢滚 / 跟随底部不显示胶囊；
//   U4-5（⑫–⑮）：失败不关弹窗 / 脏检查禁用保存 / 行内错误 / 保存按钮必须 await applyConfig。
//
// 用法：node test/mutate/batch123-ui-u4.mjs
import { makeMutator } from './lib.mjs';

const M = makeMutator();
const U4 = () => M.suite('test/ui-u4.js');

const CASES = [
  // ── U4-1 虚拟化 ──────────────────────────────────────────────────────────
  {
    name: '① msgWindowView 退化成全量渲染（count=n，1000 条建 1000 个节点）',
    file: 'src/web/viewmodel.js',
    from: '  const count = Math.min(n, cap);\n  const start = n - count;',
    to: '  const count = n;\n  const start = n - count;',
    expect: ['窗口只渲染最后 shown 条'],
    run: U4,
  },
  {
    name: '② 加载更早后不补滚动高度差（锚点丢失，视口跳走）',
    file: 'src/web/viewmodel.js',
    from: '  return Math.max(0, top + Math.max(0, nextH - prevH));',
    to: '  return Math.max(0, top);',
    expect: ['加载更早后滚动锚点'],
    run: U4,
  },
  {
    name: '③ loadSession 窗口失效（传 100000 → 1000 条全量建 DOM）',
    file: 'src/web/app.js',
    from: '  const win=renderSessionWindowMessages(sessionMessages, sessionShownCount);',
    to: '  const win=renderSessionWindowMessages(sessionMessages, 100000);',
    expect: ['loadSession 必须按窗口渲染'],
    run: U4,
  },

  // ── U4-2 断线恢复 ────────────────────────────────────────────────────────
  {
    name: '④ 指数退避不封顶（attempt 6 起 12800/25600… 无限增长）',
    file: 'src/web/viewmodel.js',
    from: '  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * Math.pow(2, n - 1));',
    to: '  return RECONNECT_BASE_MS * Math.pow(2, n - 1);',
    expect: ['退避必须封顶 8000ms'],
    run: U4,
  },
  {
    name: '⑤ 有 tool.start 丢失时仍判「已恢复」（正文回来了但中间步骤缺了）',
    file: 'src/web/viewmodel.js',
    from: "  if (textRecovered && lostSteps === 0) return { state: 'recovered', lostSteps, textRecovered: true };",
    to: "  if (textRecovered) return { state: 'recovered', lostSteps, textRecovered: true };",
    expect: ['可能缺少中间步骤'],
    run: U4,
  },
  {
    name: '⑥ 到达重试上限仍返回 retry（不终止 / 不落 gap）',
    file: 'src/web/viewmodel.js',
    from: "  if (attempt >= max) return { state: 'gap', lostSteps, textRecovered: false };",
    to: "  if (attempt >= max) return { state: 'retry', lostSteps, textRecovered: false };",
    expect: ['重试到上限仍没有本轮 assistant'],
    run: U4,
  },
  {
    name: '⑦ since 过滤失效（把前几轮的 tool.start 也算成丢步）',
    file: 'src/web/viewmodel.js',
    from: '    return !since || !t || t >= since;',
    to: '    return true;',
    expect: ['本轮开始（since）之前的 tool.start'],
    run: U4,
  },
  {
    name: '⑧ /api/events 的 after 写死 0（不按 event 游标重放）',
    file: 'src/web/app.js',
    from: "        const er=await fetchFn('/api/events?file='+encodeURIComponent(o.file)+'&after='+cursor);",
    to: "        const er=await fetchFn('/api/events?file='+encodeURIComponent(o.file)+'&after=0');",
    expect: ['events 的 after 必须从上次游标 17'],
    run: U4,
  },
  {
    name: '⑨ 不推进事件游标（lastSeq 不写回 cursor → 每次重放同一段）',
    file: 'src/web/app.js',
    from: 'events=ej.events; lastEvents=events; cursor=Math.max(cursor, Number(ej.lastSeq)||0); } }',
    to: 'events=ej.events; lastEvents=events; } }',
    expect: ['恢复后事件游标必须推进到 lastSeq'],
    run: U4,
  },
  {
    name: '⑩ 运行条「已恢复」标签丢失（收尾仍显示「空闲」）',
    file: 'src/web/viewmodel.js',
    from: "  if (String(s.recovery || '') === 'recovered') return '已恢复';",
    to: "  if (String(s.recovery || '') === 'recovered') return '空闲';",
    expect: ['补齐后运行条状态必须是「已恢复」'],
    run: U4,
  },

  // ── U4-4 回到底部 ────────────────────────────────────────────────────────
  {
    name: '⑪ 用户上滚后 scrollBottom 仍抢滚（无条件 scrollTop=scrollHeight）',
    file: 'src/web/app.js',
    from: '  if (chatFollowBottom) { sc.scrollTop = sc.scrollHeight; return; }',
    to: '  if (true) { sc.scrollTop = sc.scrollHeight; return; }',
    expect: ['用户上滚后 scrollBottom 不得抢滚'],
    run: U4,
  },
  {
    name: '⑫ 跟随底部时也显示「回底胶囊」（following 条件被删）',
    file: 'src/web/viewmodel.js',
    from: '  const show = !following && (unread || distance > farPx);',
    to: '  const show = unread || distance > farPx;',
    expect: ['跟随底部时即使有 unread 也不显示胶囊'],
    run: U4,
  },

  // ── U4-5 设置保存契约 ────────────────────────────────────────────────────
  {
    name: '⑬ 保存失败仍关弹窗（if(ok) 改成 if(true)）',
    file: 'src/web/app.js',
    from: '  if(ok){\n    cfgBaseline=JSON.stringify(payload);\n    closeSettingsPanel(); // 只有保存成功才关弹窗（失败保持打开 + 行内错误）',
    to: '  if(true){\n    cfgBaseline=JSON.stringify(payload);\n    closeSettingsPanel(); // 只有保存成功才关弹窗（失败保持打开 + 行内错误）',
    expect: ['保存失败不得关闭设置弹窗'],
    run: U4,
  },
  {
    name: '⑭ 脏检查失效（没改动也把保存按钮设为可用）',
    file: 'src/web/app.js',
    from: "  const b=$('#cfgSave'); if(b) b.disabled=!dirty;",
    to: "  const b=$('#cfgSave'); if(b) b.disabled=false;",
    expect: ['没改动时保存按钮必须 disabled'],
    run: U4,
  },
  {
    name: '⑮ 保存失败不写弹窗内行内错误（#cfgSaveMsg 为空）',
    file: 'src/web/app.js',
    from: "  if(cfgModalEl && !cfgModalEl.hidden) showCfgSaveMsg('✖ 保存失败：'+err+'（设置未保存）', 'err');",
    to: "  if(cfgModalEl && !cfgModalEl.hidden) showCfgSaveMsg('', 'err');",
    expect: ['保存失败必须显示弹窗内行内错误'],
    run: U4,
  },
  {
    name: '⑯ 保存按钮不 await applyConfig（未拿到结果就按成功处理）',
    file: 'src/web/app.js',
    from: '  try{ ok=await applyConfig(payload); }catch{ ok=false; }',
    to: '  try{ applyConfig(payload); ok=true; }catch{ ok=false; }',
    expect: ['保存失败不得关闭设置弹窗'],
    run: U4,
  },

  // ── U4-3 节流 / 隐藏暂停 / 限行 ──────────────────────────────────────────
  {
    name: '⑰ 流式节流失效（streamPaintDelay 恒 0 → 每帧都重建 Markdown）',
    file: 'src/web/viewmodel.js',
    from: '  return Math.max(0, last + min - t);',
    to: '  return 0;',
    expect: ['还要等 70ms'],
    run: U4,
  },
  {
    name: '⑱ document.hidden 不再暂停任务轮询（后台每 2s 仍打 /api/tasks）',
    file: 'src/web/app.js',
    from: "async function updateTasksPanel(){\n  if(typeof document!=='undefined'&&document.hidden) return; // v0.13.2 U4-3：标签页隐藏时暂停轮询（回前台立刻补一次）\n  const r=await fetch('/api/tasks').catch(()=>null); if(!r) return;",
    to: "async function updateTasksPanel(){\n  const r=await fetch('/api/tasks').catch(()=>null); if(!r) return;",
    expect: ['updateTasksPanel 必须在标签页隐藏时暂停轮询'],
    run: U4,
  },
  {
    name: '⑲ 长代码预览限行失效（shown=lines.length → 1000 行全量建 DOM）',
    file: 'src/web/app.js',
    from: '    let shown = Math.min(lines.length, PV_CODE_MAX_LINES);',
    to: '    let shown = lines.length;',
    expect: ['代码预览只渲染前 300 行'],
    run: U4,
  },
];

for (const c of CASES) {
  M.mutate({ name: c.name, file: c.file, from: c.from, to: c.to, expect: c.expect, run: c.run });
}

const ok = M.report();
process.exit(ok ? 0 : 1);
