// 上下文预算的 tools schema token 记账（v0.13.2 / 报告1 M-11）。
//
// 请求同时发送 messages 与 tools：此前 promptTokens 只统计 sanitized 消息，tools schema
// （MCP / Pack 自定义工具多时会很大）完全不进预算 → 压缩触发太晚、费用预检偏低、
// prefill 预告失真。这里按 tools schema 的 JSON 哈希 + 计数器函数身份缓存计数：
// 同一步/同一 schema 反复调用只算一次 BPE，空 tools 恒为 0（无 tools 行为不变）。

import crypto from 'node:crypto';
import { approxTokens } from './context.js';

/** 每个计数器最多缓存多少份 schema（readOnly 档 / 剥描述态 / MCP 增减都不会无限膨胀）。 */
const MAX_ENTRIES_PER_COUNTER = 64;

/** @type {WeakMap<Function, Map<string, number>>} */
let cache = new WeakMap();

/**
 * tools schema 的稳定内容哈希（sha256）。数组顺序即请求顺序（buildToolSchemas 输出稳定）。
 * @param {any} tools
 * @returns {string}
 */
export function toolsSchemaHash(tools) {
  try {
    return crypto
      .createHash('sha256')
      .update(JSON.stringify(Array.isArray(tools) ? tools : []))
      .digest('hex');
  } catch {
    return '';
  }
}

/**
 * 计算请求里 tools schema 的 token 数。
 *
 * 缓存键 = schema JSON 的 sha256 + 计数器函数身份：同一模型（makeTokenCounter 按模型名复用
 * 同一函数）下，同一份 schema 只计数一次；换模型/换计数器则各自独立计数。
 * 空/缺失 tools 恒为 0 且不调用计数器。
 * @param {any} tools buildToolSchemas(...) / visibleToolsFor(...) 的产物（实际发给模型的 tools 数组）
 * @param {(text: string) => number} [count] 与 messages 同源的 token 计数器
 * @returns {number}
 */
export function toolsSchemaTokens(tools, count = approxTokens) {
  if (!Array.isArray(tools) || tools.length === 0) return 0;
  let json;
  try {
    json = JSON.stringify(tools);
  } catch {
    return 0;
  }
  if (!json || json === '[]') return 0;
  const fn = typeof count === 'function' ? count : approxTokens;
  let byHash = cache.get(fn);
  if (!byHash) {
    byHash = new Map();
    cache.set(fn, byHash);
  }
  const hash = crypto.createHash('sha256').update(json).digest('hex');
  const hit = byHash.get(hash);
  if (hit !== undefined) return hit;
  let tokens = 0;
  try {
    tokens = Math.max(0, Math.ceil(Number(fn(json)) || 0));
  } catch {
    tokens = 0;
  }
  if (byHash.size >= MAX_ENTRIES_PER_COUNTER) {
    const oldest = byHash.keys().next().value;
    if (oldest !== undefined) byHash.delete(oldest);
  }
  byHash.set(hash, tokens);
  return tokens;
}

/** 测试用：清空 tools schema token 缓存（生产代码不需要）。 */
export function clearToolsSchemaTokenCache() {
  cache = new WeakMap();
}
