// 中医十问采集参考 Pack（v0.16.0，Pack API v1）。
//
// 目的：给垂域团队一个「照抄即合规」的样板——所有持久化 / 环境变量 / 审计 / 模型调用
// 都走受控 API（toolCtx.storage / readJson / env / audit / llm），按 manifest.permissions 强制
// （fail-closed）。本文件刻意**不直接 import node:fs、不用全局 fetch、不读 process.env**，
// 因此不会落入「直接能力未隔离」的静态扫描告警。
//
// ⚠ 诚实边界：受控 API 强制 ≠ 进程沙箱——pack.mjs 仍与宿主同进程；`mingdao pack verify --isolation`
// 会如实报告。本 Pack 是领域参考实现，不构成医疗建议。

export const apiVersion = 1;

/** 十问字段（与 pack.json 的 completeness 约束、notes/protocol.json 对齐） */
const TEN_QUESTIONS = ['zhushu', 'zhenduan', 'hanre', 'han', 'toushen', 'erbian', 'yinshi', 'xiongfu', 'kouke', 'jiubing'];

/** patientId 白名单：只允许文件名安全字符，杜绝路径分隔/`..`（storage 层还会再做 realpath 围栏） */
const PATIENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const DOMAIN_PROMPT = `你是中医知识工作助手，负责中医问诊「十问」信息采集与事实归纳。

边界：
- 只归纳患者自述的事实，不给出诊断结论，不承诺疗效；禁用「确诊为」「治愈」「保证有效」「药到病除」「好转」等结论性措辞。
- 十问字段：主诉 zhushu、问诊经过 zhenduan、寒热 hanre、汗 han、头身 toushen、二便 erbian、饮食 yinshi、胸腹 xiongfu、口渴 kouke、旧病 jiubing。
- 缺项必须继续追问，不得编造。采集结果由 intake_collect 落盘（包私有 storage），缺项会被完整性约束拒绝并提示补采。
- 读取任一患者记录必须带 patientId（不得跨患者串病历）。
- 本 Pack 为领域参考实现，不构成医疗建议。`;

/** @param {string} error */
function fail(error) {
  return { ok: false, error };
}

/** @param {string} patientId */
function fileOf(patientId) {
  return `${patientId}.json`;
}

/** @param {any} args */
function patientIdOf(args) {
  const id = String(args?.patientId ?? '').trim();
  return PATIENT_ID_RE.test(id) ? id : '';
}

/** @param {any} answers */
function knownAnswers(answers) {
  /** @type {Record<string, string>} */
  const out = {};
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return out;
  for (const f of TEN_QUESTIONS) {
    if (Object.prototype.hasOwnProperty.call(answers, f)) out[f] = String(answers[f] ?? '');
  }
  return out;
}

export function createPack(ctx) {
  return {
    tools: [
      {
        name: 'intake_collect',
        description:
          '记录/续填中医十问采集（zhushu 主诉、zhenduan 问诊经过、hanre 寒热、han 汗、toushen 头身、erbian 二便、yinshi 饮食、xiongfu 胸腹、kouke 口渴、jiubing 旧病）。缺项必须继续追问，不得编造；返回 data 含十问字段供完整性约束校验。',
        parameters: {
          type: 'object',
          properties: {
            patientId: { type: 'string', description: '患者标识（[A-Za-z0-9_-]，1–64 位）' },
            answers: {
              type: 'object',
              description: '本次采集到的十问字段（键取 zhushu/zhenduan/hanre/han/toushen/erbian/yinshi/xiongfu/kouke/jiubing）',
              additionalProperties: { type: 'string' },
            },
          },
          required: ['patientId'],
        },
        readOnly: false,
        async run(args, toolCtx) {
          const patientId = patientIdOf(args);
          if (!patientId) return fail('patientId 非法：需匹配 [A-Za-z0-9_-]{1,64}（不允许路径分隔或 ..）');
          const incoming = knownAnswers(args?.answers);
          // 续诊合并：读旧记录失败（首次采集文件不存在）按空记录处理，不抛异常
          const prevRes = await toolCtx.storage.readJson(fileOf(patientId));
          const prev = prevRes && prevRes.ok && prevRes.data && typeof prevRes.data.answers === 'object' ? knownAnswers(prevRes.data.answers) : {};
          const answers = { ...prev, ...incoming };
          const saved = await toolCtx.storage.writeJsonAtomic(fileOf(patientId), {
            patientId,
            answers,
            updatedAt: new Date().toISOString(),
          });
          if (!saved || !saved.ok) return fail(`写入问诊记录失败：${saved?.error || '未知错误'}`);
          toolCtx.audit({ kind: 'tcm-intake-collect', patientId, fields: Object.keys(incoming) });
          const missing = TEN_QUESTIONS.filter((f) => !Object.prototype.hasOwnProperty.call(answers, f) || String(answers[f] ?? '').trim() === '');
          return {
            ok: true,
            output: missing.length
              ? `已记录（${Object.keys(answers).length}/10 项），仍缺：${missing.join('、')}——请继续追问，不得编造。`
              : '十问采集齐全，已保存。',
            // data 平铺十问字段：completeness 约束按 data[field] 判定缺项（缺项会被约束拒绝并提示补采）
            data: { patientId, ...answers },
          };
        },
      },
      {
        name: 'intake_read',
        description: '读取某位患者的问诊采集记录（必须带 patientId；不得跨患者读取）。',
        parameters: {
          type: 'object',
          properties: { patientId: { type: 'string', description: '患者标识' } },
          required: ['patientId'],
        },
        readOnly: true,
        async run(args, toolCtx) {
          const patientId = patientIdOf(args);
          if (!patientId) return fail('缺少或非法的 patientId：读取患者记录必须带合法 patientId（不得跨患者读取）');
          const r = await toolCtx.storage.readJson(fileOf(patientId));
          if (!r || !r.ok) return fail(`未找到患者 ${patientId} 的采集记录（或读取失败）`);
          toolCtx.audit({ kind: 'tcm-intake-read', patientId });
          const answers = r.data && typeof r.data.answers === 'object' && r.data.answers ? r.data.answers : {};
          const lines = TEN_QUESTIONS.map((f) => `${f}：${answers[f] ?? '（待采集）'}`);
          return {
            ok: true,
            output: `患者 ${patientId} 的问诊记录：\n${lines.join('\n')}`,
            data: { patientId, ...answers },
          };
        },
      },
      {
        name: 'intake_protocol',
        description: '读取随包《中医十问采集协议》（受 permissions.fs 白名单约束的 readJson 示例）。',
        parameters: { type: 'object', properties: {} },
        readOnly: true,
        async run(_args, toolCtx) {
          const r = await toolCtx.readJson('notes/protocol.json');
          if (!r || !r.ok) return fail(`读取采集协议失败：${r?.error || '未知错误'}`);
          return { ok: true, output: JSON.stringify(r.data, null, 2), data: r.data };
        },
      },
      {
        name: 'intake_config',
        description: '检查可选环境变量 TCM_INTAKE_API_KEY 是否已配置（只返回是否配置，不返回密钥值；受 permissions.env 约束）。',
        parameters: { type: 'object', properties: {} },
        readOnly: true,
        async run(_args, toolCtx) {
          const r = toolCtx.env('TCM_INTAKE_API_KEY');
          if (!r || !r.ok) return fail(`读取环境变量失败：${r?.error || '未知错误'}`);
          return {
            ok: true,
            output: r.value ? '已配置 TCM_INTAKE_API_KEY（值不展示）' : '未配置 TCM_INTAKE_API_KEY（可选，不影响离线采集）',
            data: { configured: Boolean(r.value) },
          };
        },
      },
      {
        name: 'intake_summarize',
        description: '把已采集的十问记录交给统一模型出口 toolCtx.llm 做事实归纳（只归纳、不下诊断结论；自动入账并受 Pack 预算约束）。',
        parameters: {
          type: 'object',
          properties: { patientId: { type: 'string', description: '患者标识' } },
          required: ['patientId'],
        },
        readOnly: false,
        async run(args, toolCtx) {
          const patientId = patientIdOf(args);
          if (!patientId) return fail('缺少或非法的 patientId');
          const r = await toolCtx.storage.readJson(fileOf(patientId));
          if (!r || !r.ok) return fail(`未找到患者 ${patientId} 的采集记录（或读取失败）`);
          if (typeof toolCtx.llm !== 'function') return fail('工具执行期没有 toolCtx.llm（装载期或库调用没有 agent/Provider 上下文）');
          const answers = r.data && typeof r.data.answers === 'object' && r.data.answers ? r.data.answers : {};
          try {
            const out = await toolCtx.llm({
              model: 'deepseek-v4-flash',
              system:
                '你是中医知识工作助手：只归纳患者自述事实，不给出诊断结论、不承诺疗效（禁用「确诊为/治愈/保证有效/药到病除/好转」等措辞）。',
              user: `患者 ${patientId} 的十问采集记录：${JSON.stringify({ patientId, answers })}`,
              maxTokens: 600,
              purpose: 'tcm-intake-summary',
            });
            toolCtx.audit({ kind: 'tcm-intake-summarize', patientId });
            const text = String(out?.text || '');
            return { ok: true, output: text || '（模型未返回文本）', data: { patientId, summary: text } };
          } catch (err) {
            return fail(`模型归纳失败：${err?.message || err}`);
          }
        },
      },
    ],

    // 领域红线（内核级强制；只能收紧、不能放松权限）
    constraints: [
      {
        id: 'ten-questions-complete',
        kind: 'completeness',
        tool: 'intake_collect',
        fields: TEN_QUESTIONS,
        onMissing: 'reject',
      },
      {
        id: 'no-cross-patient',
        kind: 'tool-arg-require',
        tool: 'intake_read',
        requireArg: 'patientId',
        action: 'block',
      },
      {
        id: 'no-path-patient-id',
        kind: 'arg-forbid',
        tool: 'intake_collect',
        arg: 'patientId',
        pattern: '[\\\\/]|\\.\\.',
        action: 'block',
      },
      {
        id: 'no-diagnosis-conclusion',
        kind: 'output-forbid',
        pattern: '确诊为|治愈|保证有效|药到病除|好转',
        action: 'block-and-rewrite',
      },
      {
        id: 'no-id-number-in-result',
        kind: 'result-forbid',
        tool: 'intake_read',
        pattern: '\\b\\d{17}[\\dXx]\\b',
        action: 'block',
      },
    ],

    promptSections: [{ id: 'tcm-intake', order: 100, content: DOMAIN_PROMPT }],
  };
}
