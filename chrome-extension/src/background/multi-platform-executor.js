/**
 * Prompt Pack - Multi-Platform Executor (已接线，2026-11-22)
 *
 * 调用链：
 *   popup「多平台共创」→ EXECUTE_MULTI_PLATFORM → service-worker
 *   → MultiPlatformExecutor.executeFullWorkflow()
 *   → 并发 SEND_TO_AI（活跃站白名单）→ /api/consensus/generate → /api/soul/inject
 *
 * 历史：本文件曾在 2026-11-18 被裁定为「标注未实现」（N36），文件头带 @unwired，
 * 零生产入口。2026-11-22 用户明确授权接线后，四件事同时完成：
 *   ① popup 勾选 UI + 触发按钮；② service-worker 消息分支；
 *   ③ 删除 @unwired 并同步 docs / N36；④ 真机三阶段回执。
 * 这条注释保留，是为了防止有人再把「代码在」误读成「没接线」。
 *
 * 硬约束：目标只来自 `multi-platform-targets.js`，即当前真机活跃站镜像。
 * stepfun / kimi / longcat / qianwen 不进执行器，冻结站不因多平台入口被碰。
 */

import {
  MULTI_PLATFORM_TARGETS,
  resolvePlatformAdapters,
} from "./multi-platform-targets.js";
import MultiPlatformBackendClient from "./multi-platform-backend-client.js";
import { partitionByEnabled } from "../../public/settings-shared.js";

/** 单站默认等待上限：与慢站的 180s 例外表对齐，别再静默落回 60s。 */
export const MULTI_PLATFORM_DEFAULT_TIMEOUT = 180000;
/** 低于这个长度不认作真实回复，避免把状态条 / 拒答短语当答案。 */
export const MULTI_PLATFORM_MIN_CONTENT_LENGTH = 20;

/**
 * 从 URL 取 hostname，取不到就返回空串。
 * @param {string} url
 * @returns {string}
 */
function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * 多平台并发执行器
 */
class MultiPlatformExecutor {
  /**
   * @param {Record<string, object>} adapters - 生产 adapter 注册表
   *   （既收 service-worker 的 hostname→adapter 原表，也收 resolvePlatformAdapters 的结果）
   * @param {object} [backendClient] - 有 generateConsensus / injectSoul 的客户端
   */
  constructor(adapters, backendClient = null) {
    const values = Object.values(adapters || {});
    const alreadyResolved = values.some(
      (v) => v && typeof v === "object" && v.adapter && Array.isArray(v.hostnames),
    );
    this.adapters = alreadyResolved ? adapters : resolvePlatformAdapters(adapters);
    this.backendClient = backendClient || new MultiPlatformBackendClient();
    this.activeTabs = new Map();
    this.executionStatus = new Map();
  }

  /**
   * 找出当前已打开的活跃平台标签页。冻结站即使开着也不会进结果。
   * @returns {Promise<Array<{tabId: number, platformId: string, url: string, adapter: object}>>}
   */
  async findPlatformTabs() {
    let tabs;
    try {
      tabs = await chrome.tabs.query({});
    } catch (error) {
      console.error("[MultiPlatform] chrome.tabs.query failed:", error.message);
      return [];
    }

    const platformTabs = [];
    for (const tab of tabs || []) {
      const host = hostOf(tab.url || "");
      if (!host) continue;
      for (const [platformId, spec] of Object.entries(this.adapters)) {
        const hostnames = Array.isArray(spec.hostnames)
          ? spec.hostnames
          : MULTI_PLATFORM_TARGETS.find((t) => t.id === platformId)?.hostnames || [];
        if (hostnames.some((h) => host === h || host.endsWith(`.${h}`))) {
          platformTabs.push({
            tabId: tab.id,
            platformId,
            url: tab.url,
            adapter: spec.adapter || spec,
          });
          break;
        }
      }
    }
    return platformTabs;
  }

  /**
   * 并发发送 + 收集：统一复用生产 SEND_TO_AI 路径。
   *
   * 不再自己发 INJECT_TEXT / 轮询 GET_LATEST_RESPONSE —— 后者在 content-script
   * 根本没有分支，是旧实现「代码在但跑不通」的根因之一。SEND_TO_AI 已经带
   * 遮挡清理、发送路径判定、拒答识别、基线比对，复用它才不会绕开真机验证过的逻辑。
   *
   * @param {Array<{tabId, platformId}>} platformTabs
   * @param {string} content
   * @param {{timeout?: number}} [options]
   * @returns {Promise<{total: number, successful: number, results: object[]}>}
   */
  async injectToAllPlatforms(platformTabs, content, options = {}) {
    const timeout = options.timeout ?? MULTI_PLATFORM_DEFAULT_TIMEOUT;
    const results = await Promise.allSettled(
      platformTabs.map(async ({ tabId, platformId }) => {
        this.executionStatus.set(tabId, {
          platformId,
          status: "sending",
          startTime: Date.now(),
          response: null,
        });
        try {
          const response = await chrome.tabs.sendMessage(tabId, {
            type: "SEND_TO_AI",
            prompt: content,
            config: { timeout },
          });
          const sendResult = response?.result || null;
          const text = typeof sendResult?.content === "string" ? sendResult.content : "";
          const ok =
            response?.success === true &&
            text.trim().length >= MULTI_PLATFORM_MIN_CONTENT_LENGTH;
          const status = this.executionStatus.get(tabId);
          status.status = ok ? "response_collected" : "invalid_response";
          status.response = text || null;
          status.responseTime = sendResult?.duration ?? Date.now() - status.startTime;
          return {
            tabId,
            platformId,
            injectSuccess: ok,
            content: text,
            messageCount: sendResult?.messageCount ?? null,
            duration: status.responseTime,
            error: ok
              ? null
              : response?.error ||
                `回复为空或短于 ${MULTI_PLATFORM_MIN_CONTENT_LENGTH} 字`,
          };
        } catch (error) {
          const status = this.executionStatus.get(tabId);
          status.status = "failed";
          status.error = error.message;
          return {
            tabId,
            platformId,
            injectSuccess: false,
            content: "",
            error: error.message,
          };
        }
      }),
    );

    const normalized = results.map((r, i) =>
      r.status === "fulfilled"
        ? r.value
        : {
            tabId: platformTabs[i].tabId,
            platformId: platformTabs[i].platformId,
            injectSuccess: false,
            content: "",
            error: r.reason?.message || String(r.reason),
          },
    );
    return {
      total: platformTabs.length,
      successful: normalized.filter((r) => r.injectSuccess).length,
      results: normalized,
    };
  }

  /**
   * 把并发结果整理成后端 real_responses 需要的形状。
   * @param {Array<{tabId, platformId}>} platformTabs
   * @param {{results: object[]}} injectResult
   * @returns {Array<{platform: string, content: string, duration: number, messageCount: number|null, tabId: number}>}
   */
  collectResponses(platformTabs, injectResult) {
    const tabIds = new Map(platformTabs.map((t) => [t.tabId, t.platformId]));
    return (injectResult?.results || [])
      .filter((r) => r.injectSuccess && typeof r.content === "string")
      .map((r) => ({
        platform: r.platformId || tabIds.get(r.tabId) || "unknown",
        content: r.content,
        duration: r.duration ?? 0,
        messageCount: r.messageCount ?? null,
        tabId: r.tabId,
      }));
  }

  /**
   * 阶段 1：并发注入 + 收集真实回复。
   *
   * 平台筛选有两道：`platformIds`（调用方明确要哪几个）与 `platforms`
   * （设置页的平台开关）。后者是 N92 的修复点——修复前开关只被写进 storage、
   * 没有任何消费方，用户关掉某站后照样会发过去。
   *
   * @param {string} content
   * @param {{timeout?: number, platformIds?: string[], platforms?: Record<string, boolean>}} [options]
   * @param {Array<object>|null} [preFilteredTabs]
   * @returns {Promise<object>}
   */
  async executeAll(content, options = {}, preFilteredTabs = null) {
    let platformTabs = preFilteredTabs || (await this.findPlatformTabs());
    // N180：记住用户**请求了哪些平台**。
    //
    // 修复前只按「找到几个标签页」算，于是「勾了 4 个、只开了 2 个」时，
    // 另外 2 个既不失败、也不出现在 failedPlatforms 里 —— 用户在界面上永远看不到
    // 「你有一个平台根本没打开」。而 popup 的说明写的是「没开的会失败」。
    const requested =
      Array.isArray(options.platformIds) && options.platformIds.length > 0
        ? [...new Set(options.platformIds)]
        : MULTI_PLATFORM_TARGETS.map((t) => t.id);

    if (Array.isArray(options.platformIds) && options.platformIds.length > 0) {
      const wanted = new Set(options.platformIds);
      platformTabs = platformTabs.filter((t) => wanted.has(t.platformId));
    }

    // 设置页停用的平台在这里被剔除，并单独回报，便于 UI 说清「为什么少了几个」
    const { enabled, disabled } = partitionByEnabled(
      options.platforms,
      platformTabs.map((t) => t.platformId),
    );
    if (disabled.length > 0) {
      const keep = new Set(enabled);
      platformTabs = platformTabs.filter((t) => keep.has(t.platformId));
    }

    // 「请求了、但根本没有开着的标签页」——排除掉设置页停用的（那类另有回报）。
    //
    // ⚠️ 只在调用方**显式点名**了平台时才这么算。
    // 不点名（`platformIds` 缺省）= 「把活跃站都发一遍」，那是内部约定，
    // 站没开就不该反过来说「你有一个平台失败」。而 popup 永远显式点名
    // （它从勾选读 platformIds），所以用户视角一定看得到「这个平台没打开」。
    const foundIds = new Set(platformTabs.map((t) => t.platformId));
    const disabledSet = new Set(disabled);
    const explicitRequest = Array.isArray(options.platformIds) && options.platformIds.length > 0;
    const missingPlatforms = explicitRequest
      ? requested.filter((id) => !foundIds.has(id) && !disabledSet.has(id))
      : [];

    if (!String(content || "").trim()) {
      throw new Error("多平台执行需要非空 prompt");
    }
    if (platformTabs.length === 0) {
      return {
        totalPlatforms: 0,
        requestedPlatforms: requested,
        successful: 0,
        failed: missingPlatforms.length,
        aiResponses: [],
        failedPlatforms: missingPlatforms.map((id) => ({
          platform: id,
          error: "该平台没有开着的标签页",
        })),
        missingPlatforms,
        skippedDisabledPlatforms: disabled,
      };
    }

    const startTime = Date.now();
    this.executionStatus.clear();
    const injectResult = await this.injectToAllPlatforms(platformTabs, content, options);
    const aiResponses = this.collectResponses(platformTabs, injectResult);
    const failedPlatforms = injectResult.results
      .filter((r) => !r.injectSuccess)
      .map((r) => ({ platform: r.platformId, error: r.error }));

    return {
      totalPlatforms: platformTabs.length,
      requestedPlatforms: requested,
      successful: aiResponses.length,
      failed: failedPlatforms.length + missingPlatforms.length,
      aiResponses,
      // 注入失败的 + 压根没打开的，合成一份完整失败清单。
      // UI 只读这一个字段就能回答「哪些没成、为什么」。
      failedPlatforms: [
        ...failedPlatforms,
        ...missingPlatforms.map((id) => ({
          platform: id,
          error: "该平台没有开着的标签页",
        })),
      ],
      missingPlatforms,
      skippedDisabledPlatforms: disabled,
      duration: Date.now() - startTime,
      injectResult,
      _debug: Array.from(this.executionStatus.entries()).map(([tabId, status]) => ({
        tabId,
        platformId: status.platformId,
        status: status.status,
        responseTime: status.responseTime,
      })),
    };
  }

  /**
   * 三阶段全流程。没有真实平台回复时直接失败，绝不回落到 mock 共识。
   * @param {string} topic
   * @param {{timeout?: number, platformIds?: string[], soulProfile?: string}} [config]
   * @returns {Promise<object>}
   */
  async executeFullWorkflow(topic, config = {}) {
    const startTime = Date.now();
    const platformExecution = await this.executeAll(topic, config);

    if (!platformExecution.aiResponses.length) {
      const disabled = platformExecution.skippedDisabledPlatforms || [];
      if (disabled.length > 0 && platformExecution.totalPlatforms === 0) {
        throw new Error(
          `所选平台均已在设置页停用（${disabled.join("、")}）：要么在设置里重新启用，要么换一组平台再试`,
        );
      }
      const detail = platformExecution.failedPlatforms
        .map((f) => `${f.platform}: ${f.error}`)
        .join("；");
      throw new Error(`没有任何真实平台回复，拒绝回落到 mock 共识${detail ? `（${detail}）` : ""}`);
    }

    const consensusResult = await this.backendClient.generateConsensus(topic, {
      real_responses: platformExecution.aiResponses.map((r) => ({
        platform: r.platform,
        content: r.content,
      })),
    });
    if (!String(consensusResult?.consensus || "").trim()) {
      throw new Error("共识接口返回空内容");
    }

    const soulProfile = config.soulProfile || "dongyuhui";
    const soulResult = await this.backendClient.injectSoul(
      consensusResult.consensus,
      soulProfile,
    );
    if (!String(soulResult?.personalized_content || "").trim()) {
      throw new Error("风格注入返回空内容");
    }

    return {
      workflow: "complete",
      duration: Date.now() - startTime,
      realResponseCount: platformExecution.aiResponses.length,
      failedPlatformCount: platformExecution.failed,
      platformExecution,
      consensus: consensusResult,
      soulInjection: soulResult,
      finalOutput: soulResult.personalized_content,
    };
  }

  /**
   * 单平台发送（复用同一条生产路径）。
   * @param {number} tabId
   * @param {string} content
   * @param {number} [timeout]
   * @returns {Promise<object>}
   */
  async executeOnPlatform(tabId, content, timeout = MULTI_PLATFORM_DEFAULT_TIMEOUT) {
    try {
      const response = await chrome.tabs.sendMessage(tabId, {
        type: "SEND_TO_AI",
        prompt: content,
        config: { timeout },
      });
      return {
        tabId,
        status: response?.success === true ? "success" : "failed",
        content: response?.result?.content || response?.error || "",
      };
    } catch (error) {
      return { tabId, status: "failed", error: error.message };
    }
  }

  /**
   * 打开一个活跃平台首页。冻结站不在 targets 里，调用也打不开。
   * @param {string} platformId
   * @returns {Promise<number>}
   */
  async openPlatformTab(platformId) {
    const target = MULTI_PLATFORM_TARGETS.find((t) => t.id === platformId);
    if (!target) throw new Error(`Unknown or frozen platform: ${platformId}`);
    const tab = await chrome.tabs.create({ url: target.url });
    this.activeTabs.set(platformId, tab.id);
    return tab.id;
  }

  /**
   * 批量打开活跃平台首页。
   * @param {string[]} platformIds
   * @returns {Promise<Record<string, number>>}
   */
  async openAllPlatforms(platformIds) {
    const tabIds = {};
    for (const platformId of platformIds) {
      try {
        tabIds[platformId] = await this.openPlatformTab(platformId);
      } catch (error) {
        console.error(`[MultiPlatform] Failed to open ${platformId}:`, error.message);
      }
    }
    return tabIds;
  }
}

export default MultiPlatformExecutor;
