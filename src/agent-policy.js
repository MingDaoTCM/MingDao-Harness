// Agent 回合策略的纯判据（v0.16.0 A-2 分层倒置：从 src/web/viewmodel.js 逐字迁出）。
//
// 为什么独立成内核模块：`agent.js` 的循环要用「模型收尾时是否继续下一步」的判据，而它此前
// 从 `src/web/viewmodel.js` import——内核依赖浏览器视图模型，违反「内核不感知终端/浏览器」的
// 架构承诺（审计 A-2）。判据本身是纯函数（不读 DOM/全局），搬到内核侧后 viewmodel 反向 re-export，
// 前端与既有测试的 import 路径保持逐字不变。
//
// 行为零变化：函数体与迁移前逐字一致。

/**
 * 模型本次没有工具调用、本来要收尾时，是否应当**继续下一步**（而不是结束本轮）。
 * 有插话就继续；用户中止 / 无进展看门狗触发时不继续（"停下"优先于插话）。
 * @param {{steer?:Array<any>, aborted?:boolean, stalled?:boolean}} st
 * @returns {boolean}
 */
export function shouldContinueAfterModel(st) {
  const list = Array.isArray(st?.steer) ? st.steer : [];
  return list.length > 0 && !st?.aborted && !st?.stalled;
}
