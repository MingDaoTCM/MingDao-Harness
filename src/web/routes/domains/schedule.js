// 调度域（Phase C C1）：/api/schedule /api/tasks
// 定时任务增删暂停恢复/链式编排；聊天 SSE 任务 + 后台 worker + 调度任务合并面板。
//
// v0.7.0 §1.4（请求路径去同步锁）：本文件是 **Web 路由**，所有会取文件锁的调用**必须**用
// `*Async` 入口并 await —— 同步版用 `Atomics.wait` 睡眠，外部进程持锁 5s 时整个事件循环
// （所有会话 / 权限确认 / SSE 流）都会冻结。结构守卫见 test/request-path-locks.js。
import path from 'node:path';
import {
  addScheduleAsync,
  listSchedulesAsync,
  removeScheduleAsync,
  pauseScheduleAsync,
  resumeScheduleAsync,
  chainSchedulesAsync,
  reconcileSchedulesAsync,
} from '../../../schedule.js';
import { listTasksAsync } from '../../../tasks.js';
// v0.13.0（M-02 报告1）：显式 permission 的提权判定与 chat/config 共用同一份纯函数。
import { resolveExplicitPermission, permissionModeOf } from '../../permission-gate.js';

/**
 * 调度域路由。命中返回 true，未命中返回 false。
 * @param {{req:any,res:any,method:any,p:any,url:any}} ctx
 * @param {any} deps
 * @param {{json:any,readBody:any,MAX_API_BODY:any}} shared
 */
export async function handle({ req, res, method, p, url }, deps, shared) {
  const { json, readBody, MAX_API_BODY } = shared;
  const { home, state, tasks, MAX_CONCURRENT, cfg, authEnabled } = deps;

  if (method === 'GET' && p === '/api/tasks') {
    const running = [...tasks.values()].filter((t) => t.status === 'running').length;
    const list = [...tasks.entries()].map(([id, t]) => ({
      id,
      status: t.status,
      message: t.message,
      startedAt: t.startedAt,
      durationMs: t.status === 'running' ? Date.now() - t.startedAt : t.durationMs,
      session: t.session ? path.basename(t.session.file) : null,
    }));
    // 质检（等待状态静默）：后台 worker 任务与运行中的调度任务并入面板与状态条计数——
    // 此前 /api/tasks 只含聊天 SSE 任务，后台下载/长任务期间界面完全无感知
    let bgRunning = 0;
    const background = [];
    try {
      for (const t of await listTasksAsync(home)) {
        if (t.status === 'running') bgRunning += 1;
        background.push({
          id: t.id,
          kind: 'worker',
          status: t.status,
          message: t.message || t.question || '',
          startedAt: t.startedAt,
          durationMs: t.status === 'running' ? Date.now() - t.startedAt : t.durationMs,
          error: t.error || '',
        });
      }
      for (const sch of await listSchedulesAsync(home)) {
        if (sch.status === 'running') bgRunning += 1;
        background.push({
          id: sch.id,
          kind: 'schedule',
          status: sch.status,
          message: sch.question || sch.id || '',
          startedAt: sch.createdAt || null,
          durationMs: sch.status === 'running' ? Date.now() - (sch.lastRunAt || Date.now()) : null,
        });
      }
    } catch {}
    json(res, 200, { ok: true, running, bgRunning, maxConcurrent: MAX_CONCURRENT, tasks: list, background });
    return true;
  }

  if (method === 'GET' && p === '/api/schedule') {
    await reconcileSchedulesAsync(home);
    const jobs = (await listSchedulesAsync(home)).map((j) => ({
      id: j.id,
      status: j.status,
      kind: j.kind,
      question: j.question,
      nextRunAt: j.nextRunAt,
      lastRunAt: j.lastRunAt,
      lastTaskId: j.lastTaskId,
      runs: j.runs,
      interval: j.interval,
      anchor: j.anchor,
      after: j.after,
      history: j.history || [],
      note: j.note,
    }));
    json(res, 200, { ok: true, jobs });
    return true;
  }

  if (method === 'POST' && p === '/api/schedule') {
    const body = await readBody(req, MAX_API_BODY);
    const action = String(body.action || '');
    try {
      // v0.13.0（M-02 报告1）：**先过权限闸门，再做任何落盘/拉起 daemon**。
      // 旧契约把 `body.permission` 原样交给 addScheduleAsync / chainSchedulesAsync：无令牌的
      // 本机进程 POST `{action:'add', permission:'auto'}` 就得到一个免确认执行的后台任务——
      // 与 /api/chat 的 H-10 闸门（无令牌 + 基线非 auto 时请求体 auto 不生效）直接矛盾。
      // 新契约（与 chat/config 共用 resolveExplicitPermission 的判定）：
      //   · permission 只允许 ask / auto / readonly，其他值 400（此前任何字符串/对象都照收）；
      //   · 无令牌且 config 基线非 auto 时，请求体 auto **拒绝 403**（不静默降级）；
      //   · 有令牌、或 config.json 基线本就是 auto 时放行；
      //   · 只有显式给了 permission 才记来源（'webui'）与授权依据（token / config-baseline），
      //     供 worker 端复核（见 src/tasks/worker.js 的 recheckWorkerPermission）。
      /** @type {{permission?: string, permissionOrigin?: string, permissionGrant?: string|null}} */
      let schedulePermOpts = {};
      if (action === 'add' || action === 'chain') {
        const permRaw = body.permission;
        const hasExplicitPerm = permRaw !== undefined && permRaw !== null && permRaw !== '';
        // 枚举校验与 /api/config 同口径：只接受字符串 ask/auto/readonly（对象/数字/其它字符串 400）。
        const explicitPermission = hasExplicitPerm && ['ask', 'auto', 'readonly'].includes(String(permRaw)) ? String(permRaw) : null;
        if (hasExplicitPerm && explicitPermission === null) {
          return json(res, 400, { error: '权限模式必须是 ask / auto / readonly', code: 'INVALID_PERMISSION' });
        }
        if (explicitPermission === 'auto') {
          const baselineMode = permissionModeOf(cfg?.permission) ?? 'ask';
          const gate = resolveExplicitPermission({ explicit: explicitPermission, authEnabled: authEnabled === true, baselineMode });
          if (!gate.allowed) {
            return json(res, 403, {
              error:
                '未配置访问令牌：本机信任模式下不能通过 /api/schedule 请求体把权限提升为 auto' +
                '（同机任意进程都可 POST /api/schedule 并自行创建免确认执行的定时任务）。' +
                '请先启用访问令牌（mingdao web --auth-token <令牌>，或 config.json 的 web.token / 环境变量 MINGDAO_WEB_TOKEN）；' +
                '或在 config.json 里显式写 permission=auto 后重试。',
              code: gate.code || 'PERMISSION_AUTO_REQUIRES_TOKEN',
              permissionAutoAllowed: false,
            });
          }
        }
        const permissionGrant = explicitPermission === 'auto' ? (authEnabled === true ? 'token' : 'config-baseline') : null;
        schedulePermOpts = explicitPermission
          ? { permission: explicitPermission, permissionOrigin: 'webui', permissionGrant }
          : {};
      }
      if (action === 'add') {
        if (!body.question || !String(body.question).trim()) return json(res, 400, { error: '任务内容不能为空' });
        const r = await addScheduleAsync(home, String(body.question).trim(), {
          at: body.at || null,
          every: body.every || null,
          anchor: body.anchor || null,
          after: Array.isArray(body.after) ? body.after.map(String) : body.after ? String(body.after).split(',').map((x) => x.trim()).filter(Boolean) : undefined,
          ...schedulePermOpts,
          model: body.model || null,
          cwd: state.workingDir,
          offpeak: body.offpeak === true,
        });
        if (r.error) return json(res, 400, { error: r.error });
        return json(res, 200, { ok: true, id: r.id });
      }
      if (action === 'chain') {
        const qs = Array.isArray(body.questions) ? body.questions.map(String).filter((/** @type {any} */ q) => q.trim()) : [];
        if (qs.length < 2) return json(res, 400, { error: '链式需要至少两个任务' });
        const r = /** @type {any} */ (await chainSchedulesAsync(home, qs, { ...schedulePermOpts, model: body.model || null }));
        if (r.error) return json(res, 400, { error: r.error });
        return json(res, 200, { ok: true, ids: r.ids });
      }
      const id = String(body.id || '');
      if (!id) return json(res, 400, { error: '缺少 id' });
      if (action === 'remove') return json(res, 200, { ok: await removeScheduleAsync(home, id) });
      if (action === 'pause') return json(res, 200, { ok: await pauseScheduleAsync(home, id) });
      if (action === 'resume') return json(res, 200, { ok: await resumeScheduleAsync(home, id) });
      return json(res, 400, { error: '未知操作：add|chain|remove|pause|resume' });
    } catch (/** @type {any} */ err) {
      return json(res, 500, { error: String(err?.message || err) });
    }
  }

  return false;
}
