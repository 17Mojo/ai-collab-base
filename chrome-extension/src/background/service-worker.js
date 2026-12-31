/**
 * Prompt Pack - Service Worker
 * Chrome Extension Background Script (Manifest V3)
 */

// 导入模块
// ★ 这个 import 只在 **JSDoc 类型标注**里被引用（`@returns {{ adapter: PlatformAdapter }}`），
//   而 eslint 的 `no-unused-vars` **不认 JSDoc 里的引用**（2026-11-20 实测确认）。
//   ⇒ 不能删（删了 JSDoc 就指向不存在的类型），也不能改 JSDoc（那是在降级类型信息）。
//   ⇒ 显式豁免，并写清原因。
// eslint-disable-next-line no-unused-vars
import PlatformAdapter from "../platforms/adapter.js";
import GeminiAdapter from "../platforms/gemini-adapter.js";
import DuckAdapter from "../platforms/duck-adapter.js";
import QianwenAdapter from "../platforms/qianwen-adapter.js";
import ChatGLMAdapter from "../platforms/chatglm-adapter.js";
import KimiAdapter from "../platforms/kimi-adapter.js";
import YiyanAdapter from "../platforms/yiyan-adapter.js";
import YuanbaoAdapter from "../platforms/yuanbao-adapter.js";
import LongCatAdapter from "../platforms/longcat-adapter.js";
import DeepSeekAdapter from "../platforms/deepseek-adapter.js";
import StepFunAdapter from "../platforms/stepfun-adapter.js";
import PackExecutor from "./pack-executor.js";
import NotebookLMPackExecutorBridge from "./notebooklm-packexecutor-bridge.js";
import { EXECUTION_IN_PROGRESS_CODE } from "../utils/retry-policy.js";
import { DEFAULT_PACKS } from "./default-packs.js";
// ★ 2026-12-31（N284）：生产 adapter 识别口径抽到共享模块 —— 真机 L1 探针
//   （tests/real-machine/dom-contract-probe.mjs）也 import 它 ⇒ 探针与生产
//   不再可能各用一套判定（N284 的根因就是这两套漂移）。
import { resolveAdapterHostKey } from "./adapter-resolution.js";
// N180：多平台列表与「打开某平台」需要它。此前只有执行器内部用到这份清单，
// popup 想知道「4 个平台分别是什么状态」必须从后台问 —— popup 自己再抄一份
// 就是第 N 份拷贝（本仓已经为此吃过苦头，见 platform-registry.test.mjs 的注释）。
import { MULTI_PLATFORM_TARGETS } from "./multi-platform-targets.js";
// 登录辅助（2026-11-30）：给不在共创白名单里的站（duck / gemini）一个
// 「打开去登录 + 只读探测登录态」的入口。**刻意不走** MultiPlatformExecutor ——
// 那条路的 openPlatformTab 会对着白名单抛 "Unknown or frozen platform"。
import { LOGIN_ASSIST_TARGETS, findLoginTarget, pickTab, probeLoginOn } from "./login-assist.js";
// 服务源管理器（2026-12-01）：把「登录辅助」从硬编码两站升级成可增删的源清单。
// 旧 LOGIN_ASSIST_* 分支刻意保留 —— 走查 / 探针 / 已落台账都依赖它们。
import { handleSourceEvent } from "./source-manager.js";
// 执行历史（2026-11-24）：popup 的 `lastOutputs` 只有一份，第二次执行就覆盖
// 第一次 ⇒ 想留住三次执行的产出只能每次手动导出。记账点必须在后台：
// popup 一关就没了，而 EXECUTE_PACK 是「执行」的唯一入口。
import {
  MAX_RUN_HISTORY,
  clearRunHistory,
  readRunHistory,
  recordRun,
} from "./run-history.js";
// 导出形状与文件名规则放在 `public/run-export.js`（与设置页「执行历史」共用）。
// **后台自己不拼导出内容** —— 一次性导出页（`public/export-last.html`）负责，
// 因为文件名的唯一可靠来源是页面里的 `<a download="…">`（见该文件头的实测记录）。
// 范例二接线（2026-11-22，用户授权）：多平台共创的三段流水线入口。
// 目标白名单在 multi-platform-targets.js 里镜像当前活跃站，冻结站不进执行器。
import MultiPlatformExecutor from "./multi-platform-executor.js";
import MultiPlatformBackendClient from "./multi-platform-backend-client.js";
import { resolvePlatformAdapters } from "./multi-platform-targets.js";
// H-01（2026-11-29）：settings-handler 此前只在自己文件末尾挂 globalThis，
// 全仓无人 import ⇒ 设置页保存的平台开关/执行参数从未进运行时。
// side-effect import 让它在 SW 启动时挂载 globalThis.settingsHandler，
// 下面的 initialize() 与 SETTINGS_UPDATED 才有东西可调用。
import "./settings-handler.js";

// 平台适配器注册表 — 10 个平台全部注册
// key: URL 中匹配的域名片段（用于 getAdapter() 的 url.includes(platform) 匹配）
// value: 对应的适配器实例
const adapters = {
  "gemini.google.com": new GeminiAdapter(),
  "duck.ai": new DuckAdapter(),
  "qianwen.aliyun.com": new QianwenAdapter(),
  "tongyi.aliyun.com": new QianwenAdapter(),
  "qianwen.com": new QianwenAdapter(),
  "chatglm.cn": new ChatGLMAdapter(),
  "kimi.moonshot.cn": new KimiAdapter(),
  "kimi.com": new KimiAdapter(),
  "yiyan.baidu.com": new YiyanAdapter(),
  "wenxin.baidu.com": new YiyanAdapter(),
  // ★ 2026-12-28（N282）：文心一言站点已迁到 chat.baidu.com。
  //   getAdapter() 走 `host.includes(platform)` 子串匹配 ⇒ 不登记这个 key，
  //   迁到新域名后后台就认不出这个站（内容脚本压根不会被注入）。
  //   ⚠️ key 顺序：chat.baidu.com **不含** yiyan.baidu.com / wenxin.baidu.com
  //   ⇒ 插在 baidu 三兄弟之间不会互相误命中。
  "chat.baidu.com": new YiyanAdapter(),
  "yuanbao.tencent.com": new YuanbaoAdapter(),
  "longcat.ai": new LongCatAdapter(),
  "longcat.chat": new LongCatAdapter(),
  "chat.deepseek.com": new DeepSeekAdapter(),
  "studio.stepfun.com": new StepFunAdapter(),
};

// Pack 执行器实例
let packExecutor = null;
// 多平台共创执行器实例（与 PackExecutor 分开：一个发单站 Pack，一个并发注入多站）
let multiPlatformExecutor = null;

/**
 * 初始化扩展
 */
function initialize() {
  console.log(
    `[Prompt Pack] Service Worker initialized — ${Object.keys(adapters).length} platform adapters registered`,
  );
  packExecutor = new PackExecutor();
  // H-01：settings-handler 的 applyExecutionSettings() 读写的是
  // globalThis.packExecutor，而不是本模块的局部 packExecutor。此前从未挂载，
  // 所以「设置里改超时/重试」写进去就被 `if (!globalThis.packExecutor) return`
  // 静默丢弃。这里把同一个实例挂上去，两根线才接得上。
  globalThis.packExecutor = packExecutor;
  multiPlatformExecutor = new MultiPlatformExecutor(
    resolvePlatformAdapters(adapters),
    new MultiPlatformBackendClient(),
  );
  // H-01：从 storage.sync 读回用户保存的设置并应用到执行器。
  // fire-and-forget + catch：storage 读失败不该拖垮整个后台初始化。
  globalThis.settingsHandler
    ?.initialize?.()
    .catch((error) =>
      console.warn("[Prompt Pack] 加载已保存设置失败：", error.message),
    );
  // Pack 的事实源是 storage，执行器得自己同步过去。
  // 失败不致命：storage 读不到时执行器就是空的，报 "Pack not found"，
  // 比静默用一个错的 Pack 强。
  syncPacksToExecutor().catch((error) =>
    console.warn("[Prompt Pack] 同步 Pack 失败：", error.message),
  );
  // 图标右键菜单（2026-12-22）：SW 会被浏览器随时回收重启，而菜单项不会
  // 自动回来 ⇒ 每次启动重建一次（removeAll + create 是幂等的）。
  ensureExportContextMenu();
}

/**
 * 「这个 Pack 能不能跑」的最小判据（导入与保存共用，只此一份）。
 *
 * ## 为什么只有 id 和 type
 *
 * 执行器 `_executeStep()` 靠 `step.type` 分发到 local / ai 分支、靠 `step.id`
 * 记账与回填产出。这两项缺任何一个，点运行就立刻炸，而且报出来的错用户看不懂。
 *
 * **`step.name` 刻意不在里面**：执行器对它的唯一用途是
 * `stepResult.name = step.name`（第 748 行，纯展示）。缺了它步骤照样跑完，
 * 只是回执里的步骤名是 undefined。
 *
 * 这条判据第一版就写错了——我把 name 也算进去，理由是「与 Python 的
 * `REQUIRED_STEP_FIELDS` 对齐」。结果仓库自己的测试夹具 `LOCAL_PACK`
 * （step 只有 id/type/input_fields/output_field）当场被判成「跑不起来」，
 * 而它**真机执行是成功的**。这就是用**质量**判据去拦**可用性**的典型代价：
 * 能跑的东西被挡在门外，用户还得猜为什么。
 *
 * ## 与 Python 侧的关系是「子集」，不是「相等」
 *
 * `ai_collab/pack/schema_validator.py` 的 `REQUIRED_STEP_FIELDS = ["id","name","type"]`
 * 判的是「Pack 写得规不规范」；这里判的是「能不能跑」。所以这里必须是它的
 * 子集 —— 守卫测试（`tests/pack-import-chain.test.mjs`）断言的正是子集关系，
 * 不是逐字相等。
 */
const REQUIRED_STEP_FIELDS = ["id", "type"];

/**
 * 检查一个 Pack 能不能跑。
 *
 * @param {object} pack
 * @returns {string} 空串 = 能跑；否则是用户能看懂的原因
 */
function packRunnabilityError(pack) {
  const steps = pack?.workflow?.steps;
  if (!Array.isArray(steps) || steps.length === 0) {
    return "缺少 workflow.steps（导入后点运行会直接失败）";
  }
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i] || {};
    const missing = REQUIRED_STEP_FIELDS.filter(
      (f) => step[f] === undefined || step[f] === null || step[f] === "",
    );
    if (missing.length) {
      return `workflow.steps[${i}] 缺少 ${missing.join(" / ")}`;
    }
  }
  return "";
}

/**
 * 按 `metadata.pack_id` 去重，保留**第一次出现**的那份。
 *
 * 为什么要保留第一份而不是最后一份：执行器的 `getPack()` 用 `find` 找第一个
 * 命中，popup 的 `selectPack()` 也是。保留第一份 = 去重前后「点运行跑的是
 * 哪一个」不发生任何变化。反过来若保留最后一份，用户升级后会发现同一个 Pack
 * 的行为**悄悄变了**——这类静默行为变更比留着重复更难查。
 *
 * 缺 `metadata.pack_id` 的条目（旧版残留，打了 `unrecognized`）不参与去重：
 * 它们本来就不可执行，合并它们会把「有问题的数据」藏起来。
 *
 * @param {object[]} packs
 * @returns {{packs: object[], duplicates: string[]}} duplicates 是被折叠掉的 id
 */
function dedupePacks(packs) {
  const seen = new Set();
  const kept = [];
  const duplicates = [];
  for (const pack of packs || []) {
    const id = pack?.metadata?.pack_id;
    if (!id) {
      kept.push(pack);
      continue;
    }
    if (seen.has(id)) {
      duplicates.push(id);
      continue;
    }
    seen.add(id);
    kept.push(pack);
  }
  return { packs: kept, duplicates };
}

/**
 * 读 storage 里的 Pack，顺带按 id 去重。
 *
 * 所有「读来用」的地方都走这里：storage 里若还留着历史重复条目（2026-11-24
 * 之前 `merge` 策略会把同 id 重复 push），读的时候折叠掉，写的时候一并清理。
 *
 * @returns {Promise<{packs: object[], duplicates: string[]}>}
 */
async function readPacks() {
  const result = await chrome.storage.local.get("packs");
  return dedupePacks(result.packs || []);
}

/**
 * 把 storage 里的 Pack 同步进执行器
 *
 * 此前执行器从来没有拿到过 Pack：loadPack() 定义了却没人调用，
 * 而 getPack() 读的是执行器自己那张表 ⇒ 恒为 null ⇒
 * 每次点「执行」都是 "Pack not found: <id>"。
 *
 * 事实源是 chrome.storage.local["packs"]（CREATE/UPDATE/DELETE/IMPORT
 * 都写它），所以同步的方向只能是 storage → 执行器。
 *
 * @returns {Promise<string[]>} 装进去的 pack_id
 */
async function syncPacksToExecutor() {
  if (!packExecutor) return [];
  const { packs } = await readPacks();
  return packExecutor.replacePacks(packs);
}

/**
 * 把一次执行写进执行历史。
 *
 * 三条判断，缺一条历史就会失真：
 *
 * 1. **谁的名字**：`pack_name` 从执行器里的 Pack 定义取，取不到就留空
 *    （设置页回退显示 `pack_id`）。不能从 popup 传来了事 —— popup 可能压根没选中 Pack
 *    （直接调 EXECUTE_PACK 的场景），而历史里「跑的是哪个」不能是空。
 * 2. **什么算失败**：status 或「执行器抛异常」都算。后者 result 是 null，
 *    没有 errors 可取，所以要把异常文本当 fallback 传进来。
 * 3. **记账失败不许影响结论**：storage 写不进去是另一件事，不能让
 *    一次成功的执行因为「记不下来」变成失败。
 *
 * @param {string} packId
 * @param {string} startedAt - execute 之前的 ISO 时间
 * @param {object|null} result - 执行器回执（抛异常时为 null）
 * @param {'success'|'failed'} status
 * @param {string} [fallbackError] - result 为空时用的错误文本
 * @returns {Promise<object>} recordRun 的结果
 */
async function rememberRun(packId, startedAt, result, status, fallbackError = "") {
  let packName = "";
  let stepsPlanned = null;
  try {
    const pack = packExecutor?.getPack?.(packId);
    packName = pack?.metadata?.pack_name || "";
    // 总步数：失败时 `result.steps` 只包含「跑到出错那一步为止」，
    // 光看它分不出「Pack 就这么长」和「第 3 步就挂了」（见 run-history 的注释）。
    const steps = pack?.workflow?.steps;
    if (Array.isArray(steps)) stepsPlanned = steps.length;
  } catch {
    // 取不到名字/步数不是错误：pack_id 本身就够定位了
  }

  const info = await recordRun({
    packId,
    packName,
    status,
    startedAt,
    stepCount: Array.isArray(result?.steps) ? result.steps.length : null,
    stepsPlanned,
    // ★ 失败时**也要**交出已完成的产出（2026-11-24 实测确认行为正确）：
    //   执行器在抛错前已经把每一步的 output 写进 `execution.output`，
    //   所以这里拿到的是「前 2 步的成果」。若只在成功时传，
    //   一次 4 步 Pack 死在最后一步，用户就白丢了前 3 步的全部内容 ——
    //   而那恰恰是他最想留住的东西。
    outputs: result?.output || null,
    error:
      status === "failed"
        ? result?.errors?.[0]?.message || fallbackError || "Pack 执行失败"
        : "",
  });
  if (info.error) {
    console.warn("[Prompt Pack] 执行历史写入失败：", info.error);
  }
  return info;
}

/**
 * 首装播种（N10）：storage 为空时写入 DEFAULT_PACKS。
 *
 * 只允许 onInstalled(reason === "install") 调用——update 不播种
 * （用户可能有意删光），已有 Pack 时绝不覆盖（备份还原/侧载场景）。
 *
 * @returns {Promise<string[]>} 播种的 pack_id（未播种则空数组）
 */
async function seedDefaultPacksIfEmpty() {
  const result = await chrome.storage.local.get("packs");
  const packs = result.packs || [];
  if (packs.length > 0) return [];
  await chrome.storage.local.set({ packs: [...DEFAULT_PACKS] });
  return DEFAULT_PACKS.map((p) => p.metadata.pack_id);
}

/**
 * 从 URL 里取主机名（取不到就返回空串）。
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
 * 获取当前平台的适配器（遍历所有注册的平台，返回第一个匹配的）
 *
 * ## 为什么**不能**在这里调 `adapter.detect()`
 *
 * `detect()` 是**页面侧**函数——它读 `window.location.hostname`。
 * 而这个函数跑在 **service worker** 里：MV3 的 SW 没有 `window`
 * （2026-10-26 实测：`typeof window === "undefined"`），
 * 于是 `adapter.detect()` 抛 `ReferenceError: window is not defined`。
 *
 * 那个异常发生在 `chrome.runtime.onMessage` 的处理器里 ⇒
 * **整个处理器挂掉 ⇒ 永远不调用 sendResponse** ⇒
 * 内容脚本初始化时问的那句 GET_ADAPTER 收不到回答 ⇒
 * 它只能打印「No adapter available for this page」⇒
 * `currentConfig` 恒为 null ⇒ 之后每一次 SEND_TO_AI 都抛
 * 「No adapter available for this page」。
 *
 * 也就是说：**改之前，扩展在任何一个站点上都拿不到适配器**——
 * 整条 Pack 链路是死的，而且不报任何错（只是"没适配器"）。
 *
 * 所以这里改成**只按 URL 判定**：注册表的 key 本来就是
 * 「URL 中匹配的域名片段」，主机的子串判定与各 adapter 自己
 * `detect()` 里的写法一致（例如 `www.qianwen.com` 命中 `qianwen.com`）。
 * `detect()` 仍然保留——它是**页面侧**该用的函数（见 content-script）。
 *
 * @param {string} url - 当前页面 URL
 * @returns {{ adapter: PlatformAdapter, platformId: string }|null}
 */
function getAdapter(url) {
  const host = hostOf(url);
  if (!host) return null;
  // ★ 2026-12-31（N284）：判定规则改为调用**共享实现**
  //   （src/background/adapter-resolution.js），与真机 L1 探针同一份。
  //   ⚠️ 判定语义一字未改：仍是「host.includes(key) 逐个匹配、取第一个命中」
  //   —— 改的是「规则只有一份」，不是「规则是什么」。
  const key = resolveAdapterHostKey(host, Object.keys(adapters));
  if (!key) return null;
  const adapter = adapters[key];
  return { adapter, platformId: adapter.platformId };
}

// ─────────────────────────────────────────────────────────────────────
// 首次使用体验修复（2026-12-22，外部试用者的两条反馈）
//
// 1. 「当前标签页是不是受支持的 AI 站点」由后台判定
//    —— 弹窗要把「请先打开一个受支持的 AI 站点」这句从**常驻**变成**状态**，
//    但判定依据（哪个域名算受支持站点）只有适配器注册表这一份事实源。
//    弹窗是经典脚本、import 不了 ⇒ 由后台按注册表回答。
// 2. 「关掉弹窗后仍能导出」
//    —— 扩展图标右键菜单（contextMenus）+ Service Worker 下载（downloads）。
// ─────────────────────────────────────────────────────────────────────

/** 图标右键菜单里「导出上次结果」的菜单项 id。 */
const EXPORT_LAST_RESULT_MENU_ID = "prompt-pack-export-last-result";

/**
 * 判定一个 URL 是不是受支持的 AI 站点。
 *
 * ## 为什么不在弹窗里判
 *
 * 受支持站点的清单就是上面的 `adapters` 注册表（16 个域名条目）。
 * 弹窗自己再抄一份域名表 = 第 N 份拷贝；本仓已经因为「清单各写一份」
 * 吃过两次亏（`manifest.dist.json` 与 `manifest.json` 漂移、设置页漏掉
 * DeepSeek）。⇒ 由后台用注册表回答。
 *
 * ## 判定口径
 *
 * 与 `getAdapter()` 完全一致（按 hostname 子串匹配），所以「弹窗说这个站点
 * 受支持」与「真的会把提示词发到这个站点」是同一个判据 —— 两处不一致的话，
 * 用户会看到「已就绪」然后收到「无法把提示词发到标签页」。
 *
 * @param {string} url - 标签页地址
 * @returns {{supported: boolean, platformId: string, platformName: string, hostname: string, reason: string}}
 */
function resolveTabSite(url) {
  const hostname = hostOf(url) || "";
  const hit = getAdapter(url);
  if (!hit) {
    return {
      supported: false,
      platformId: "",
      platformName: "",
      hostname,
      reason: hostname ? "当前页面不是受支持的 AI 站点" : "拿不到当前标签页地址",
    };
  }
  return {
    supported: true,
    platformId: hit.platformId,
    // Gemini 等适配器没有设 platformName ⇒ 退回 platformId，不留 undefined。
    platformName: hit.adapter.platformName || hit.platformId,
    hostname,
    reason: "",
  };
}

/**
 * 打开一次性导出页（后台标签页），由它下载文件。
 *
 * ## 为什么不是 Service Worker 自己下载
 *
 * 实测（Chrome for Testing 156）：`chrome.downloads.download` 的
 * **`filename` 参数被忽略**（落盘名变成 MIME 推出来的 `download.json`），
 * 且同名下载会**互相覆盖**。而从页面里用
 * `URL.createObjectURL(blob)` + `<a download="…">` 文件名才说了算。
 *
 * Service Worker 里没有 DOM、`URL.createObjectURL` 也不存在 ⇒
 * 下载这件事必须有一个「有 DOM 的地方」。
 *
 * ## 为什么是**后台**标签页
 *
 * `active: false` ⇒ 用户看不到它、焦点也不动。它下载完自己关掉。
 *
 * @param {string} [requestId] - 发起方的请求 id（页面回报时带回）
 * @returns {Promise<{ok: boolean, tabId?: number, error?: string}>}
 */
async function openExportPage(requestId = "") {
  try {
    const url = chrome.runtime.getURL("export-last.html");
    const target = requestId ? `${url}?requestId=${encodeURIComponent(requestId)}` : url;
    const tab = await chrome.tabs.create({ url: target, active: false });
    return { ok: true, tabId: tab?.id };
  } catch (error) {
    return { ok: false, error: `打不开导出页：${error?.message || error}` };
  }
}

/** 在等导出结果的请求（requestId → resolve）。 */
const pendingExports = new Map();

/**
 * 等一次导出完成（由导出页回报）。
 *
 * @param {string} requestId
 * @param {number} [timeoutMs]
 * @returns {Promise<{success: boolean, filename?: string, error?: string}>}
 */
function awaitExportResult(requestId, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingExports.delete(requestId);
      resolve({ success: false, error: "导出超时（导出页没有回报）" });
    }, timeoutMs);
    pendingExports.set(requestId, (result) => {
      clearTimeout(timer);
      pendingExports.delete(requestId);
      resolve(result);
    });
  });
}

/**
 * 在扩展图标上挂「导出上次结果 JSON」右键菜单。
 *
 * ## 为什么是右键菜单
 *
 * 外部试用者的原话：「导出入口要赶在关弹窗前点，弹窗一关就得去设置页的
 * 执行历史里找」。也就是说**弹窗一关，导出入口就没了**。
 * 右键菜单是唯一一个「弹窗关掉之后依然在、而且不用重跑 Pack」的入口：
 * 它挂在扩展图标上，用户右键图标就能拿到上一次执行的结果。
 *
 * ## 为什么每次 SW 启动都重建
 *
 * SW 会被浏览器随时回收重启；`chrome.contextMenus.create` 在扩展重载后
 * 不会自动回来。`removeAll` + `create` 是幂等的（先清后建，不会重复）。
 *
 * @returns {void}
 */
function ensureExportContextMenu() {
  // 没有 contextMenus 权限的环境（测试台）直接跳过 —— 不是错误。
  if (!chrome.contextMenus?.removeAll) return;
  try {
    chrome.contextMenus.removeAll(() => {
      try {
        chrome.contextMenus.create({
          id: EXPORT_LAST_RESULT_MENU_ID,
          title: "导出上次结果 JSON",
          contexts: ["action"],
        });
      } catch (error) {
        console.warn("[Prompt Pack] 右键菜单创建失败：", error?.message || error);
      }
    });
  } catch (error) {
    console.warn("[Prompt Pack] 右键菜单清理失败：", error?.message || error);
  }
}

/** 角标自动清除的定时器（模块级，避免多个角标互相取消）。 */
let badgeTimer = null;

/**
 * 用图标角标给一次后台动作一个短反馈（几秒后自动消失）。
 *
 * 右键菜单导出时**没有页面**可以写状态栏 —— 用户点了菜单、文件下下来了，
 * 但界面上什么也没变，他会以为没生效。角标是此时唯一能被看见的信号。
 *
 * @param {string} text - 角标文字（空串 = 清除）
 * @param {string} color - 角标底色（CSS 颜色）
 * @returns {void}
 */
function flashBadge(text, color) {  try {
    chrome.action?.setBadgeText?.({ text: text || "" });
    if (text) {
      chrome.action?.setBadgeBackgroundColor?.({ color });
      chrome.action?.setBadgeTextColor?.({ color: "#ffffff" });
    }
    if (badgeTimer) clearTimeout(badgeTimer);
    badgeTimer = null;
    if (text) {
      badgeTimer = setTimeout(() => {
        try {
          chrome.action?.setBadgeText?.({ text: "" });
        } catch {
          /* 扩展已被卸载时忽略 */
        }
      }, 4000);
    }
  } catch (error) {
    console.warn("[Prompt Pack] 角标设置失败：", error?.message || error);
  }
}


chrome.contextMenus?.onClicked?.addListener?.((info) => {
  if (info?.menuItemId !== EXPORT_LAST_RESULT_MENU_ID) return;
  const requestId = `menu-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  // 等导出页回报（它下载完会发 EXPORT_LAST_RESULT_DONE）。
  const done = awaitExportResult(requestId);
  openExportPage(requestId)
    .then((opened) => {
      if (!opened.ok) throw new Error(opened.error);
      return done;
    })
    .then((result) => {
      if (result?.success) {
        flashBadge("✓", "#1f7a3d");
        console.log(`[Prompt Pack] 已导出上次结果：${result.filename}`);
      } else {
        flashBadge("!", "#b3261e");
        console.warn("[Prompt Pack] 导出上次结果失败：", result?.error);
      }
    })
    .catch((error) => {
      flashBadge("!", "#b3261e");
      console.warn("[Prompt Pack] 导出上次结果异常：", error?.message || error);
    });
});


// 监听扩展安装
chrome.runtime.onInstalled.addListener((details) => {
  console.log("[Prompt Pack] Installed:", details.reason);
  // 首装播种必须先于 initialize（initialize 会把 storage 同步进执行器）；
  // 播种后重跑 initialize 保证执行器拿到默认 Pack。
  (async () => {
    try {
      if (details.reason === "install") {
        await seedDefaultPacksIfEmpty();
      }
    } catch (error) {
      console.warn("[Prompt Pack] 首装播种失败：", error.message);
    }
    initialize();
  })();
});

// 监听来自 Content Script 的消息
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log("[Prompt Pack] Message received:", message.type);

  switch (message.type) {
    case "GET_ADAPTER":
      const adapter = getAdapter(sender.tab?.url || "");
      sendResponse({ adapterId: adapter?.platformId || null });
      break;

    // ★ 用户取消正在执行的 Pack（2026-12-18）。
    //   popup 在执行期间显示「取消执行」按钮，点击后发这条消息：
    //   1. 执行器置 cancelled 标志（后续步骤/重试不再继续）；
    //   2. 通知目标标签页内容脚本中止正在等待的 SEND_TO_AI/WAIT_FOR_RESPONSE；
    //   3. 最终 EXECUTE_PACK 以失败回执收口（原因「已取消」）。
    case "CANCEL_PACK": {
      if (!packExecutor) {
        sendResponse({ success: false, error: "Pack 执行器未初始化" });
        break;
      }
      const info = packExecutor.cancel(message.runId ?? message.executionId ?? null);
      if (!info?.cancelled) {
        sendResponse({
          success: false,
          error:
            info?.reason === "run-mismatch"
              ? "要取消的执行与当前正在执行的 Pack 不匹配"
              : "当前没有正在执行的 Pack",
          result: info,
        });
        break;
      }
      (async () => {
        let notified = 0;
        try {
          if (info.targetTabId !== null && info.targetTabId !== undefined) {
            try {
              await chrome.tabs.sendMessage(info.targetTabId, {
                type: "CANCEL_ACTIVE_WAIT",
                runId: info.executionId,
                executionId: info.executionId,
              });
              notified = 1;
            } catch (error) {
              // 页面可能已经卸载/未注入内容脚本：取消标志已经置上，
              // 不需要因此把取消本身判失败。
              console.warn(`[Prompt Pack] 取消通知未送达标签页 ${info.targetTabId}: ${error.message}`);
            }
          } else if (typeof chrome.tabs?.query === "function") {
            // 广播投递：不知道具体是哪个标签页，逐个通知（失败忽略）。
            const tabs = await chrome.tabs.query({});
            await Promise.all(
              (tabs || [])
                .filter((tab) => tab && tab.id !== null && tab.id !== undefined)
                .map(async (tab) => {
                  try {
                    await chrome.tabs.sendMessage(tab.id, {
                      type: "CANCEL_ACTIVE_WAIT",
                      runId: info.executionId,
                      executionId: info.executionId,
                    });
                    notified += 1;
                  } catch {
                    /* 不是受支持站点或没有内容脚本，忽略 */
                  }
                }),
            );
          }
        } finally {
          sendResponse({ success: true, cancelled: true, notified, result: info });
        }
      })();
      return true;
    }

    case "EXECUTE_PACK":
      if (packExecutor) {
        (async () => {
          // 先同步一次：Pack 可能在执行器初始化之后才被创建/导入，
          // 不同步就是 "Pack not found"。
          await syncPacksToExecutor();
          // 记账用的开始时间：必须在 execute 之前取，否则 duration 恒为 0
          const startedAt = new Date().toISOString();
          try {
            const result = await packExecutor.execute(
              message.packId,
              message.input,
              // 目标标签页：popup 告诉后台「用户当前在哪个页面」，
              // AI 步骤据此精确投递，而不是给每个打开的 AI 页面都发一遍。
              // runId：popup 生成，取消消息按它对应到这一次执行（2026-12-18）。
              { tabId: message.tabId ?? null, runId: message.runId ?? null },
            );
            // 执行器把失败**收进结果里**（status: "failed" + errors[]），
            // 不抛异常 ⇒ 这里必须看 status，不能一律回 success: true。
            //
            // 2026-10-26 排演实测：此前一律回 success:true，
            // 于是 popup 显示「执行成功」——而那次执行**压根没成功**
            // （匿名会话被登录墙挡住，提示词还留在输入框里）。
            // 「成功」两个字是假的，外部用户会以为链路通了。
            //
            // 守护：tests/external-user-path.test.mjs 的
            // 「内容脚本报告失败时，整个 Pack 必须失败」。
            if (result?.status === "failed") {
              // 失败也记账：只记成功的话历史面板会显示「从没失败过」，
              // 而排查问题时最需要的恰恰是失败那条（哪一步、什么错）。
              await rememberRun(message.packId, startedAt, result, "failed");
              sendResponse({
                success: false,
                error:
                  result.errors?.[0]?.message || "Pack 执行失败",
                result,
              });
            } else {
              await rememberRun(message.packId, startedAt, result, "success");
              sendResponse({ success: true, result });
            }
          } catch (error) {
            // ★ 并发锁拒绝（2026-12-19）：已有执行在进行时执行器直接抛
            //   EXECUTION_IN_PROGRESS。这次请求根本没开始执行，不能记进
            //   执行历史，也不能影响正在跑的那一次；把明确原因回给调用方。
            if (error?.code === EXECUTION_IN_PROGRESS_CODE) {
              sendResponse({
                success: false,
                error: error.message,
                code: error.code,
                activePackId: error.activePackId ?? null,
                activeExecutionId: error.activeExecutionId ?? null,
              });
              return;
            }
            // 执行器抛异常（例如 Pack not found）时 result 根本不存在，
            // 这种「没跑起来」的经历同样要留痕 —— 否则用户只会在
            // 「历史里查不到」和「执行失败」之间反复怀疑自己记错了。
            await rememberRun(message.packId, startedAt, null, "failed", error.message);
            sendResponse({ success: false, error: error.message });
          }
        })();
        return true; // 保持消息通道开放
      }
      break;

    // 2026-11-24 删除了 `case "GET_PACK_STATUS"`：**没有任何发送方**
    // （popup / 编辑器 / 内容脚本 / 测试都搜不到一次 sendMessage 用它）。
    // 一条只有接收端的消息通道比没有更糟 —— 它看上去像「状态是查得到的」，
    // 实际永远没人查。执行进度需要暴露时再重开，并同时把发送方写进同一次改动里。
    //
    // `packExecutor.getStatus()` 本身保留（它有断言与排障价值），
    // 只是暂时没有生产消费者。

    case "GENERATE_STUDIO_ARTIFACTS":
      (async () => {
        try {
          const bridge = new NotebookLMPackExecutorBridge();
          const artifacts = [];

          for (const contentType of message.contentTypes) {
            const result = await bridge.generateArtifact(
              message.notebookId,
              contentType,
              { focus: message.focus, language: "zh-CN" },
            );
            artifacts.push({ ...result, content_type: contentType });
          }

          sendResponse({ success: true, artifacts });
        } catch (error) {
          sendResponse({ success: false, error: error.message, artifacts: [] });
        }
      })();
      return true; // 保持消息通道开放

    case "GET_ALL_PACKS":
      (async () => {
        try {
          const { packs: deduped, duplicates } = await readPacks();
          // N11：旧版 IMPORT_PACKS 放进来的顶层 pack_id 残留（缺 metadata.pack_id）
          // 不可执行、DELETE_PACK 也匹配不到——打 unrecognized:true 让消费方
          // 显式标注（popup 出可见警告），而不是伪装成正常 Pack 或被静默删掉。
          const packs = deduped.map((p) =>
            p.metadata?.pack_id ? p : { ...p, unrecognized: true },
          );
          // duplicates：storage 里曾有几条同 id 被折叠。调用方应当把它说出来
          // （静默折叠 = 用户以为只有一份，实际数据脏过）。
          sendResponse({ packs, duplicates });
        } catch (error) {
          sendResponse({ packs: [], duplicates: [], error: error.message });
        }
      })();
      return true;

    case "CREATE_PACK":
      (async () => {
        try {
          // readPacks() 已按 id 去重：新建时若 storage 里有历史重复条目，
          // 写回即顺手清理（否则「已存在」判定会命中第一条、重复的仍留着）。
          const { packs } = await readPacks();
          const packId = message.packData?.metadata?.pack_id || message.packId;
          if (packs.some((p) => p.metadata?.pack_id === packId)) {
            sendResponse({ success: false, error: `Pack 已存在: ${packId}` });
            return;
          }
          // H-04（2026-11-29）：CREATE/UPDATE 此前只查 id 存在性，任何形状
          // 的 packData 都能写进去，界面显示「保存成功」但点运行直接炸
          // （IMPORT 早在 :599 用 packRunnabilityError 挡住了同类）。复用
          // 同一判据写入前先挡一次，把「假成功」挡在落盘之前。
          const broken = packRunnabilityError(message.packData);
          if (broken) {
            sendResponse({ success: false, error: `Pack 无法运行，未保存：${broken}` });
            return;
          }
          packs.push(message.packData);
          await chrome.storage.local.set({ packs });
          sendResponse({ success: true, packId });
        } catch (error) {
          sendResponse({ success: false, error: error.message });
        }
      })();
      return true;

    case "UPDATE_PACK":
      (async () => {
        try {
          const { packs } = await readPacks();
          const packId = message.packId;
          const index = packs.findIndex(
            (p) => p.metadata?.pack_id === packId,
          );
          if (index === -1) {
            sendResponse({ success: false, error: `Pack 不存在: ${packId}` });
            return;
          }
          // H-04（2026-11-29）：同 CREATE —— 更新也要挡住跑不起来的 Pack。
          const broken = packRunnabilityError(message.packData);
          if (broken) {
            sendResponse({ success: false, error: `Pack 无法运行，未保存：${broken}` });
            return;
          }
          packs[index] = message.packData;
          await chrome.storage.local.set({ packs });
          sendResponse({ success: true, packId });
        } catch (error) {
          sendResponse({ success: false, error: error.message });
        }
      })();
      return true;

    case "DELETE_PACK":
      (async () => {
        try {
          // 去重后再 filter：历史重复条目会一起被删掉（同一 id 删除就该删干净，
          // 留一条「删了但还在列表里」比不删更让人困惑）。
          const { packs } = await readPacks();
          const filtered = packs.filter(
            (p) => p.metadata?.pack_id !== message.packId,
          );
          await chrome.storage.local.set({ packs: filtered });
          sendResponse({ success: true, packId: message.packId });
        } catch (error) {
          sendResponse({ success: false, error: error.message });
        }
      })();
      return true;

    case "EXPORT_PACKS":
      (async () => {
        try {
          // 导出去重后的 packs：导出的文件再导回来若带重复，就会亲手制造
          // 一份「导入即重复」的备份——数据自愈不能只在一半路径上做。
          const { packs: deduped } = await readPacks();
          let packs = deduped;
          if (message.packIds && Array.isArray(message.packIds)) {
            packs = packs.filter((p) =>
              message.packIds.includes(p.metadata?.pack_id),
            );
          }
          const data = JSON.stringify({ packs }, null, 2);
          sendResponse({ success: true, data });
        } catch (error) {
          sendResponse({ success: false, error: error.message });
        }
      })();
      return true;

    case "IMPORT_PACKS":
      (async () => {
        try {
          const parsed = JSON.parse(message.jsonData);
          // 两种形状都收：
          //   - { "packs": [ ... ] }  批量导出格式
          //   - { "metadata": {...} }  单个 Pack 文件（packs/examples/ 下的
          //     每个文件都是这个形状）——此前只认前者，于是目录里那 16 个
          //     文件**一个都导不进来**（得到「没有找到任何 Pack」）。
          const incoming = Array.isArray(parsed?.packs)
            ? parsed.packs
            : parsed?.metadata || parsed?.pack_id
              ? [parsed]
              : [];
          if (incoming.length === 0) {
            sendResponse({
              imported: [],
              errors: [{ error: "没有找到任何 Pack（既没有 packs 数组，也不是单个 Pack）" }],
            });
            return;
          }
          const result = await readPacks();
          const existing = result.packs;
          const imported = [];
          const skipped = [];
          const errors = [];

          for (const pack of incoming) {
            // 只认 metadata.pack_id 一条轨道。
            // 此前这里是 `pack.metadata?.pack_id || pack.pack_id`，把后端形状的
            // 顶层 pack_id 也放行，而 pack-executor 的 loadPack() 严格只认
            // metadata.pack_id ⇒ 导入报成功、UI 列得出、点运行必 "Pack not found"，
            // 中间只有一条 console.warn。判据收口后，下面这句「缺少 metadata.pack_id」
            // 才是真的。
            const packId = pack?.metadata?.pack_id;
            if (!packId) {
              errors.push({ packId: "(无 id)", error: "缺少 metadata.pack_id" });
              continue;
            }

            // 「导入成功」必须等于「能跑」。此前这里只验 id，于是缺 workflow.steps
            // 的文件也会被收下、列出来、点运行才炸（2026-11-24 走查 T4 实测）。
            // 判据是「能不能跑」的最小集，不是 Python 侧那份完整 schema —— 后者
            // 是质量判据，用它拦导入会挡掉一堆能跑的 Pack。
            const broken = packRunnabilityError(pack);
            if (broken) {
              errors.push({ packId, error: broken });
              continue;
            }

            const idx = existing.findIndex(
              (p) => p.metadata?.pack_id === packId,
            );

            if (idx !== -1) {
              // 已存在：只有显式 overwrite 才替换。
              //
              // 此前这里是 `exists && mergeStrategy === "skip"` 才跳过，其余一律
              // push —— 于是 UI 默认的「合并 (保留现有 Pack)」实际是「再塞一份」，
              // 同一个文件导两次就得到两条同 id 条目（走查 T2：storage 2 条、
              // popup 列表 3 行同 id）。点第二条时后台按 id find 到第一条 ⇒
              // 「我点的是这一条，跑的是那一条」。
              //
              // 现在：merge / skip / 缺省策略统一「保留现有」。这与按钮文案
              // 「合并 (保留现有 Pack)」一致，也让「导入」这个动作幂等。
              if (message.mergeStrategy === "overwrite") {
                existing[idx] = pack;
                imported.push(packId);
              } else {
                skipped.push({ packId, reason: "已存在，保留现有" });
              }
              continue;
            }

            existing.push(pack);
            imported.push(packId);
          }

          // existing 已按 id 去过重，写回时顺带清掉历史重复条目
          await chrome.storage.local.set({ packs: existing });
          sendResponse({
            imported,
            skipped,
            errors,
            // 被折叠掉的历史重复：调用方可据此提示用户「曾有多少条同 id 残留」
            foldedDuplicates: result.duplicates,
            total: existing.length,
          });
        } catch (error) {
          sendResponse({ imported: [], skipped: [], errors: [{ error: error.message }] });
        }
      })();
      return true;

    case "CLEANUP_DUPLICATE_PACKS":
      (async () => {
        try {
          // 显式清理：由用户在设置页「数据维护」里点两次确认才走到这里。
          //
          // 为什么不自动清理：删数据这件事，**即使删的是重复项也不该静默发生**。
          // 写路径（导入/保存/删除）本来就会顺手折叠（见 readPacks），但那只覆盖
          // 「用户恰好又写过一次」的情况；只读不写的用户，storage 里的重复会一直留着。
          // 所以给一个看得见、点得到、且要确认两次的入口。
          //
          // 保留第一份 —— 与 dedupePacks 的全部调用方一致：执行器 getPack() 与
          // popup selectPack() 都 find 第一个命中，所以清理前后「跑的是哪一个」不变。
          const raw = await chrome.storage.local.get("packs");
          const before = raw.packs || [];
          const { packs, duplicates } = dedupePacks(before);

          if (duplicates.length === 0) {
            sendResponse({ success: true, removed: [], removedCount: 0, total: before.length });
            return;
          }

          const counts = new Map();
          for (const id of duplicates) counts.set(id, (counts.get(id) || 0) + 1);

          await chrome.storage.local.set({ packs });
          // 执行器靠 chrome.storage.onChanged 自动跟随，不必在这里手动同步。
          sendResponse({
            success: true,
            removed: [...counts.entries()].map(([pack_id, count]) => ({ pack_id, count })),
            removedCount: duplicates.length,
            total: packs.length,
          });
        } catch (error) {
          sendResponse({ success: false, error: error.message, removed: [], removedCount: 0, total: 0 });
        }
      })();
      return true;

    case "GET_RUN_HISTORY":
      (async () => {
        try {
          const history = await readRunHistory();
          sendResponse({ success: true, history, limit: MAX_RUN_HISTORY });
        } catch (error) {
          sendResponse({ success: false, history: [], error: error.message });
        }
      })();
      return true;

    case "CLEAR_RUN_HISTORY":
      (async () => {
        try {
          // 清空是不可撤销的，所以设置页那边要求两次点击（同 N131 的清理入口）。
          // 后台这一侧只负责「确实清掉并回报清了几条」——
          // 回 0 条也不能报成功，否则「清过了」和「本来就没有」分不出来。
          const { cleared } = await clearRunHistory();
          sendResponse({ success: true, cleared });
        } catch (error) {
          sendResponse({ success: false, cleared: 0, error: error.message });
        }
      })();
      return true;

    case "REFRESH_PACKS":
      (async () => {
        try {
          const { packs, duplicates } = await readPacks();
          sendResponse({ success: true, packs, duplicates });
        } catch (error) {
          sendResponse({ success: false, packs: [], duplicates: [], error: error.message });
        }
      })();
      return true;

    // H-01：此前只 console.log 就回「成功」，但运行时的平台开关/执行参数
    // 从未更新——典型的「界面全绿、背后没生效」。现在转给 settings-handler
    // 真正归一化并应用到执行器，失败如实回 success:false。
    case "SETTINGS_UPDATED":
      (async () => {
        try {
          await globalThis.settingsHandler?.update?.(message.settings);
          sendResponse({ success: true });
        } catch (error) {
          sendResponse({ success: false, error: error.message });
        }
      })();
      return true;

    // 范例二阶段 1 + 2 + 3 的生产入口（2026-11-22 接线）。
    // 回执里的 platformExecution 带每站真实回复，consensus 的 mode 必须是 real_chrome；
    // 任何一步失败都 success:false，不许只回「已触发」。
    case "EXECUTE_MULTI_PLATFORM":
      if (!multiPlatformExecutor) {
        sendResponse({ success: false, error: "多平台执行器未初始化" });
        break;
      }
      (async () => {
        try {
          const result = await multiPlatformExecutor.executeFullWorkflow(
            message.topic || message.prompt,
            {
              platformIds: message.platformIds,
              timeout: message.timeout,
              soulProfile: message.soulProfile || "dongyuhui",
              // N92：设置页的平台开关必须真的能拦住发送。这里显式传下去，
              // 而不是让执行器去摸 globalThis —— 单一入口，可测。
              platforms: (globalThis.settingsHandler?.get?.() || {}).platforms || {},
            },
          );
          sendResponse({
            success: result.failedPlatformCount === 0,
            result,
          });
        } catch (error) {
          sendResponse({ success: false, error: error.message });
        }
      })();
      return true;

    // N180：popup 打开时问「4 个平台各自什么状态」。
    //
    // 返回每个平台的「有没有开着的标签页」+「页面上登没登录」。
    // 登录判定由 content script 的 PROBE_LOGIN 做（只读 DOM，不碰 cookie）。
    case "PROBE_MULTI_PLATFORM_STATE": {
      if (!multiPlatformExecutor) {
        sendResponse({ success: false, error: "多平台执行器未初始化" });
        break;
      }
      (async () => {
        try {
          const tabs = await multiPlatformExecutor.findPlatformTabs();
          const wanted =
            Array.isArray(message.platformIds) && message.platformIds.length
              ? message.platformIds
              : MULTI_PLATFORM_TARGETS.map((t) => t.id);
          const tabByPlatform = new Map();
          for (const tab of tabs) {
            // 同一个平台开了多个标签页时取第一个 —— 与执行器的选择保持一致
            if (!tabByPlatform.has(tab.platformId)) tabByPlatform.set(tab.platformId, tab);
          }

          const states = [];
          for (const platformId of wanted) {
            const hit = tabByPlatform.get(platformId);
            if (!hit) {
              states.push({
                platformId,
                opened: false,
                loggedIn: null,
                signal: "tab-closed",
                evidence: "没有该平台的标签页",
              });
              continue;
            }
            // 探测判据只有一处：`probeLoginOn`（login-assist.js）。
            // 以前这里和 LOGIN_ASSIST_STATE 各抄了一份，两份都会在
            // 「页面刚打开、脚本还没注入」时把 loggedIn 判成 null —— 
            // 但那是两份**各自**保证的，改一处就会漂。
            const probe = await probeLoginOn(hit.tabId);            states.push({ platformId, opened: true, tabId: hit.tabId, ...probe });
          }
          sendResponse({ success: true, result: { states } });
        } catch (error) {
          sendResponse({ success: false, error: error.message });
        }
      })();
      return true;
    }

    // N180：打开 / 切到某平台页面，让用户去登录。
    //
    // 接上 `MultiPlatformExecutor.openPlatformTab` —— 这个方法 2026-11-22 就写好了，
    // 但**零调用方**（grep 只命中定义），所以「帮你打开平台首页」的能力一直没入口。
    case "OPEN_PLATFORM_TAB": {
      if (!multiPlatformExecutor) {
        sendResponse({ success: false, error: "多平台执行器未初始化" });
        break;
      }
      (async () => {
        try {
          const platformId = message.platformId;
          // 已经有标签页就切过去，别再开一个（用户点「去登录」时最常遇到的就是这种）
          const tabs = await multiPlatformExecutor.findPlatformTabs();
          const existing = tabs.find((t) => t.platformId === platformId);
          if (existing) {
            await chrome.tabs.update(existing.tabId, { active: true });
            sendResponse({ success: true, tabId: existing.tabId, reused: true });
            return;
          }
          const tabId = await multiPlatformExecutor.openPlatformTab(platformId);
          sendResponse({ success: true, tabId, reused: false });
        } catch (error) {
          sendResponse({ success: false, error: error.message });
        }
      })();
      return true;
    }

    // ── 登录辅助（2026-11-30）───────────────────────────────────────
    //
    // 只做两件事：问「这两个站开着吗、登没登录」，以及「打开它」。
    // 不发送、不改共创白名单、不选平台。
    case "LOGIN_ASSIST_STATE": {
      (async () => {
        let tabs = [];
        try {
          tabs = await chrome.tabs.query({});
        } catch (error) {
          sendResponse({ success: false, error: error.message });
          return;
        }
        const states = [];
        for (const target of LOGIN_ASSIST_TARGETS) {
          const hit = pickTab(tabs, target);
          if (!hit) {
            states.push({
              platformId: target.id,
              opened: false,
              loggedIn: null,
              signal: "tab-closed",
              evidence: "没有该站点的标签页",
            });
            continue;
          }
          // 与 PROBE_MULTI_PLATFORM_STATE 共用同一个判据（`probeLoginOn`）：
          // content script 的 PROBE_LOGIN，只读 DOM。探测不了 ⇒ loggedIn 必须留 null，
          // 「探测不了」不等于「未登录」，判成未登录会把刚打开、脚本还没注入的
          // 页面永久标成需要登录。
          const probe = await probeLoginOn(hit.id);
          states.push({ platformId: target.id, opened: true, tabId: hit.id, ...probe });
        }
        sendResponse({ success: true, result: { states } });
      })();
      return true;
    }

    case "OPEN_LOGIN_TAB": {
      (async () => {
        try {
          const target = findLoginTarget(message.platformId);
          if (!target) {
            sendResponse({ success: false, error: `不是登录辅助目标：${message.platformId}` });
            return;
          }
          let tabs = [];
          try {
            tabs = await chrome.tabs.query({});
          } catch {
            // 查询失败不该挡住「打开」这个动作，往下走直接新建
          }
          const existing = pickTab(tabs, target);
          if (existing) {
            // 已经开着就切过去 —— 用户点「去登录」时最常见的就是这种
            await chrome.tabs.update(existing.id, { active: true });
            sendResponse({ success: true, tabId: existing.id, reused: true });
            return;
          }
          const tab = await chrome.tabs.create({ url: target.url });
          sendResponse({ success: true, tabId: tab.id, reused: false });
        } catch (error) {
          sendResponse({ success: false, error: error.message });
        }
      })();
      return true;
    }

    // ── 服务源管理器（2026-12-01）──────────────────────────────────
    // 每个按钮对应一个显式事件：UI 不再从登录态猜用户是想删除还是加入。
    // 与上面的 LOGIN_ASSIST_* 并存：那两条是旧入口的证据链，不能随手拆掉。
    case "SOURCE_LIST":
    case "SOURCE_MARK_LOGIN_DONE":
    case "SOURCE_DELETE":
    case "SOURCE_RELOGIN":
    case "SOURCE_TEST":
    case "SOURCE_SAVE":
    case "SOURCE_STATE": {
      (async () => {
        try {
          const res = await handleSourceEvent(message);
          if (res) sendResponse(res);
          else sendResponse({ success: false, error: `Unknown message type: ${message.type}` });
        } catch (error) {
          console.warn("[source-manager] 事件失败：", message?.type, error?.stack || error);
          sendResponse({ success: false, error: error?.message || String(error) });
        }
      })();
      return true;
    }

    // ── 首次使用体验（2026-12-22）──────────────────────────────────
    //
    // RESOLVE_TAB_SITE：弹窗问「当前标签页是不是受支持的 AI 站点」。
    // 判据在后台的适配器注册表里（唯一事实源），弹窗不自己抄域名表。
    case "RESOLVE_TAB_SITE": {
      (async () => {
        try {
          let url = message.url;
          if (!url) {
            // 没传 URL 就问当前标签页；问不到就说问不到，不猜。
            const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
            url = tabs?.[0]?.url || "";
          }
          sendResponse({ success: true, site: resolveTabSite(url) });
        } catch (error) {
          sendResponse({ success: false, error: error?.message || String(error) });
        }
      })();
      return true;
    }

    // EXPORT_LAST_RESULT：导出**最近一次**执行（不重跑 Pack）。
    // 图标右键菜单与弹窗头部按钮都走这一条 —— 一条路径、一种文件格式。
    case "EXPORT_LAST_RESULT": {
      (async () => {
        const requestId = `msg-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
        const done = awaitExportResult(requestId);
        const opened = await openExportPage(requestId);
        if (!opened.ok) {
          sendResponse({ success: false, error: opened.error });
          return;
        }
        sendResponse(await done);
      })();
      return true;
    }

    // EXPORT_LAST_RESULT_DONE：一次性导出页回报结果。
    // 同步回话（页面只关心「收到了」），并唤醒在等它的发起方。
    case "EXPORT_LAST_RESULT_DONE": {
      const result = {
        success: message?.ok === true,
        filename: message?.filename || "",
        error: message?.error || "",
      };
      const resolver = pendingExports.get(message?.requestId);
      if (resolver) resolver(result);
      // 菜单触发的导出没有发起方在等 ⇒ 用角标给用户一个看得见的反馈。
      if (!resolver) {
        if (result.success) flashBadge("✓", "#1f7a3d");
        else flashBadge("!", "#b3261e");
      }
      sendResponse({ success: true });
      return undefined;
    }

    default:
      sendResponse({ error: "Unknown message type" });
  }
});

// 监听标签页更新
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && tab.url) {
    const adapter = getAdapter(tab.url);
    if (adapter) {
      console.log(`[Prompt Pack] Platform detected: ${adapter.platformId}`);
    }
  }
});

// 监听 Pack 存储变化：Pack 编辑器、导入、删除都会写 storage.local["packs"]
// ⇒ 执行器要跟着更新，否则执行时拿到的是旧表。
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.packs) return;
  syncPacksToExecutor().catch((error) =>
    console.warn("[Prompt Pack] 同步 Pack 失败：", error.message),
  );
});

// 初始化
initialize();
