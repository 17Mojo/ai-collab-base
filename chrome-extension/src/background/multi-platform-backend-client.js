/**
 * 多平台共创后端客户端
 *
 * 只做两件事：把 Chrome 侧真实响应送进 /api/consensus/generate，
 * 再把共识送进 /api/soul/inject。字段以 local-backend 的 Pydantic 模型为准，
 * 不是照抄旧文档里的草案字段名（文档已按 11-22 实测修正）。
 */

// 与 public 页面共用同一份地址定义（import 只为执行 installBackendConfig）。
import "../../public/backend-config.js";

const DEFAULT_BASE_URL = globalThis.AI_COLLAB_BACKEND_BASE;

/**
 * 读取错误体里的 detail，失败时不让调用方只看到 "HTTP 500"。
 * @param {Response} response
 * @returns {Promise<string>}
 */
async function errorDetail(response) {
  try {
    const body = await response.json();
    return body?.detail || body?.error || body?.message || JSON.stringify(body);
  } catch {
    return await response.text().catch(() => "");
  }
}

/**
 * POST JSON，非 2xx 一律抛带状态码的 Error。
 * @param {string} url
 * @param {object} body
 * @returns {Promise<object>}
 */
async function postJson(url, body) {
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw new Error(`后端不可达 ${url}: ${error.message}`);
  }
  if (!response.ok) {
    throw new Error(`后端 ${response.status} ${url}: ${await errorDetail(response)}`);
  }
  return response.json();
}

/** 多平台共创后端客户端。 */
export default class MultiPlatformBackendClient {
  /**
   * @param {string} [baseUrl]
   */
  constructor(baseUrl = DEFAULT_BASE_URL) {
    this.baseUrl = String(baseUrl).replace(/\/+$/, "");
  }

  /**
   * 生成共识。有真实响应时必须走 real_responses，禁止静默 mock。
   * @param {string} topic
   * @param {{real_responses?: Array<{platform: string, content: string}>}} [options]
   * @returns {Promise<object>}
   */
  async generateConsensus(topic, options = {}) {
    const body = { topic };
    const real = Array.isArray(options.real_responses) ? options.real_responses : [];
    if (real.length > 0) body.real_responses = real;
    return postJson(`${this.baseUrl}/api/consensus/generate`, body);
  }

  /**
   * 风格注入。API 字段是 profile_name，不是 executor 内部参数名 soulProfile。
   * @param {string} consensus
   * @param {string} profileName
   * @returns {Promise<object>}
   */
  async injectSoul(consensus, profileName) {
    return postJson(`${this.baseUrl}/api/soul/inject`, {
      consensus,
      profile_name: profileName,
    });
  }
}
