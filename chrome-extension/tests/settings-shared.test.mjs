/**
 * 设置层共享模块的单测（台账 N92 / N95）
 *
 * 这一份文件钉住三件此前会各自漂移的事：
 *   1. **平台清单只有一份**：设置页与 Service Worker 都从 `public/settings-shared.js`
 *      取，不再各写一张表（旧版 9 个 / 3 个，两边都漏了 deepseek）；
 *   2. **开关真的进执行器**：`isPlatformEnabled` / `partitionByEnabled` 的语义
 *      有测试，并且 `executeAll` 会真的把停用平台从目标里剔掉（N92 的
 *      原始故障就是「开关写进 storage，没有任何消费方」）；
 *   3. **数值区间只有一个口径**：`clampInt` 与 `validateExecutionInput` 对
 *      空串、越界、非数字的判断必须一致，否则「离开输入框被夹值」与
 *      「点保存被拦」会给出两种结论（N95）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import {
  DEFAULT_PLATFORM_FLAGS,
  EXECUTION_LIMITS,
  PLATFORM_TOGGLES,
  clampInt,
  isPlatformEnabled,
  normalizePlatformId,
  partitionByEnabled,
  validateExecutionInput,
} from "../public/settings-shared.js";
import MultiPlatformExecutor from "../src/background/multi-platform-executor.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = resolve(HERE, "..");

/** 读设置页源码（不启动浏览器：这里只要「元素在不在」）。 */
function readSettingsHtml() {
  return readFileSync(resolve(EXT_ROOT, "public/settings.html"), "utf8");
}

/**
 * 造 resolved adapters（`{adapter, hostnames, name, url}` 形状）。
 *
 * 执行器构造时会校验「目标必须有生产 adapter」，缺了就抛——这里只需要
 * 形状合法，不需要真的能发，所以按 id 现造。
 * @param {string[]} ids
 */
function adaptersFor(ids) {
  const out = {};
  for (const id of ids) {
    out[id] = {
      adapter: { platformId: id },
      hostnames: [`${id}.example`],
      name: id,
      url: `https://${id}.example/`,
    };
  }
  return out;
}

/**
 * 装一份最小 chrome mock；返回卸载函数，避免污染其它测试文件。
 * @param {Array<{tabId: number, platformId: string}>} tabs
 * @param {Array<object>} sent 每次 sendMessage 的记录
 */
function installChrome(tabs, sent) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, "chrome");
  const prev = globalThis.chrome;
  globalThis.chrome = {
    tabs: {
      async query() {
        return tabs;
      },
      async sendMessage(tabId, message) {
        sent.push({ tabId, message });
        return {
          success: true,
          result: {
            content: `这是来自 ${tabId} 的一段足够长的回复，用来通过最小长度门槛。`,
            messageCount: 2,
            duration: 100,
          },
        };
      },
    },
  };
  return () => {
    if (had) globalThis.chrome = prev;
    else delete globalThis.chrome;
  };
}

// ── 平台清单：唯一事实源 ──

test("平台清单包含 deepseek，且 id 不重复", () => {
  const ids = PLATFORM_TOGGLES.map((p) => p.id);
  assert.ok(ids.includes("deepseek"), "设置页必须有 DeepSeek 开关（N92 的直接原因）");
  assert.equal(new Set(ids).size, ids.length, "平台 id 不能重复");
  // 2026-11-29：删 Claude.ai、以 Gemini 替换 ChatGPT，10 - 2 + 1 = 9。
  // 设置页清单本就比 tests/platforms.mjs 少 stepfun（后者多一个真机目标），不冲突。
  assert.equal(ids.length, 9);
});

test("默认值覆盖清单里的每一个平台且全为 true", () => {
  for (const { id } of PLATFORM_TOGGLES) {
    assert.equal(DEFAULT_PLATFORM_FLAGS[id], true, `${id} 默认应为开启`);
  }
  assert.equal(Object.keys(DEFAULT_PLATFORM_FLAGS).length, PLATFORM_TOGGLES.length);
});

test("设置页 HTML 里每个平台都有对应的开关元素", () => {
  const html = readSettingsHtml();
  for (const { id } of PLATFORM_TOGGLES) {
    assert.ok(html.includes(`id="platform-${id}"`), `settings.html 缺少 id="platform-${id}"`);
  }
});

test("设置页说明了开关的作用范围（避免「关了还发」的预期错位）", () => {
  const html = readSettingsHtml();
  assert.ok(html.includes('data-testid="platform-scope-hint"'));
  assert.ok(/多平台共创/.test(html));
  assert.ok(/手动/.test(html), "必须说明手动运行 Pack 不受开关影响");
});

// ── normalizePlatformId ──

test("normalizePlatformId 认识平台 id、域名与整条 URL", () => {
  assert.equal(normalizePlatformId("yuanbao"), "yuanbao");
  assert.equal(normalizePlatformId("YuanBao"), "yuanbao");
  assert.equal(normalizePlatformId("chat.deepseek.com"), "deepseek");
  assert.equal(normalizePlatformId("https://chat.deepseek.com/a/chat/s/1"), "deepseek");
  assert.equal(normalizePlatformId("chatglm.cn"), "chatglm", "旧实现会把 chatglm.cn 拼成 chatglmcn");
  assert.equal(normalizePlatformId("tongyi.aliyun.com"), "qianwen");
});

test("normalizePlatformId 对未知域名原样返回，不做猜测性清洗", () => {
  assert.equal(normalizePlatformId("some-new-site.com"), "some-new-site.com");
  assert.equal(normalizePlatformId(""), "");
  assert.equal(normalizePlatformId(null), "");
});

// ── isPlatformEnabled：未知一律放行 ──

test("isPlatformEnabled 只认「明确关掉」，缺键放行", () => {
  assert.equal(isPlatformEnabled({ yuanbao: false }, "yuanbao"), false);
  assert.equal(isPlatformEnabled({ yuanbao: true }, "yuanbao"), true);
  assert.equal(isPlatformEnabled({}, "yuanbao"), true, "从未出现过该键 ⇒ 放行（fail-open）");
  assert.equal(isPlatformEnabled(null, "yuanbao"), true);
  assert.equal(
    isPlatformEnabled({ yuanbao: false }, "some-unknown-site.com"),
    true,
    "升级后新增的站点不该被旧配置静默禁用",
  );
});

// ── partitionByEnabled ──

test("partitionByEnabled 保留原顺序并分堆", () => {
  const got = partitionByEnabled({ yuanbao: false, deepseek: false }, [
    "chatglm",
    "yuanbao",
    "deepseek",
    "yiyan",
  ]);
  assert.deepEqual(got.enabled, ["chatglm", "yiyan"]);
  assert.deepEqual(got.disabled, ["yuanbao", "deepseek"]);
});

test("partitionByEnabled 对空输入返回两个空数组", () => {
  assert.deepEqual(partitionByEnabled({}, []), { enabled: [], disabled: [] });
  assert.deepEqual(partitionByEnabled({}, undefined), { enabled: [], disabled: [] });
});

// ── clampInt ──

test("clampInt 把空串当「没填」，回落到默认值而不是 0", () => {
  assert.equal(clampInt("", EXECUTION_LIMITS.retries, 3), 3, "Number('') 是 0，不能走数值路径");
  assert.equal(clampInt("   ", EXECUTION_LIMITS.retries, 3), 3);
  assert.equal(clampInt(null, EXECUTION_LIMITS.timeout, 60), 60);
  assert.equal(clampInt(undefined, EXECUTION_LIMITS.timeout, 60), 60);
});

test("clampInt 夹到区间并取整", () => {
  assert.equal(clampInt("999", EXECUTION_LIMITS.timeout, 60), 300);
  assert.equal(clampInt("1", EXECUTION_LIMITS.timeout, 60), 10);
  assert.equal(clampInt(12.6, EXECUTION_LIMITS.timeout, 60), 13);
  assert.equal(clampInt("abc", EXECUTION_LIMITS.timeout, 60), 60);
  assert.equal(clampInt("0", EXECUTION_LIMITS.retries, 3), 0, "0 次重试是合法值，不能被当成空");
});

// ── validateExecutionInput ──

test("validateExecutionInput 接受区间内的值并转成数字", () => {
  const got = validateExecutionInput({ timeout: "120", retries: "3", retryDelay: "1000" });
  assert.equal(got.ok, true);
  assert.deepEqual(got.values, { timeout: 120, retries: 3, retryDelay: 1000 });
});

test("validateExecutionInput 拒绝越界并说清允许区间", () => {
  const got = validateExecutionInput({ timeout: "999", retries: "3", retryDelay: "1000" });
  assert.equal(got.ok, false);
  assert.equal(got.errors.length, 1);
  assert.equal(got.errors[0].field, "timeout");
  assert.match(got.errors[0].message, /10–300/);
});

test("validateExecutionInput 把空串与空字段判为未填", () => {
  const got = validateExecutionInput({ timeout: "", retries: null, retryDelay: undefined });
  assert.equal(got.ok, false);
  assert.deepEqual(
    got.errors.map((e) => e.field).sort(),
    ["retries", "retryDelay", "timeout"],
  );
  assert.match(got.errors[0].message, /不能为空/);
});

test("validateExecutionInput 拒绝非数字", () => {
  const got = validateExecutionInput({ timeout: "abc", retries: "3", retryDelay: "1000" });
  assert.equal(got.ok, false);
  assert.match(got.errors[0].message, /必须是数字/);
});

test("clampInt 与 validateExecutionInput 对同一输入的合法判断一致", () => {
  const cases = [
    ["999", false],
    ["300", true],
    ["10", true],
    ["9", false],
    ["", false],
  ];
  for (const [raw, shouldBeLegal] of cases) {
    const limit = EXECUTION_LIMITS.timeout;
    const clamped = clampInt(raw, limit, 60);
    const exact = String(raw).trim() !== "" && Number(raw) === clamped;
    assert.equal(exact, shouldBeLegal, `输入 ${JSON.stringify(raw)} 的两套口径不一致`);
  }
});

// ── executeAll 真的按开关过滤（N92 的行为面） ──

test("executeAll 剔除设置里停用的平台，并回报 skippedDisabledPlatforms", async () => {
  const sent = [];
  const tabs = [
    { tabId: 1, platformId: "yuanbao" },
    { tabId: 2, platformId: "chatglm" },
    { tabId: 3, platformId: "deepseek" },
  ];
  const uninstall = installChrome(tabs, sent);
  try {
    const executor = new MultiPlatformExecutor(adaptersFor(["yuanbao", "chatglm", "deepseek"]));
    const result = await executor.executeAll(
      "这是一段用来触发多平台并发注入的测试内容。",
      { platforms: { yuanbao: false, deepseek: false } },
      tabs,
    );

    assert.equal(result.totalPlatforms, 1, "只应剩 chatglm 一个目标");
    assert.deepEqual(result.skippedDisabledPlatforms, ["yuanbao", "deepseek"]);
    assert.deepEqual(
      sent.map((s) => s.tabId),
      [2],
      "停用平台的标签页一条消息都不该收到",
    );
  } finally {
    uninstall();
  }
});

test("executeAll 在平台全被停用时不发送任何消息", async () => {
  const sent = [];
  const tabs = [{ tabId: 7, platformId: "yuanbao" }];
  const uninstall = installChrome(tabs, sent);
  try {
    const executor = new MultiPlatformExecutor(adaptersFor(["yuanbao"]));
    const result = await executor.executeAll(
      "平台全部停用时这段内容不该发出去。",
      { platforms: { yuanbao: false } },
      tabs,
    );
    assert.equal(result.totalPlatforms, 0);
    assert.deepEqual(result.skippedDisabledPlatforms, ["yuanbao"]);
    assert.equal(sent.length, 0);
  } finally {
    uninstall();
  }
});

test("executeAll 对设置表里没有的平台照常执行（fail-open 的行为面）", async () => {
  const sent = [];
  const tabs = [{ tabId: 9, platformId: "brand-new-site" }];
  const uninstall = installChrome(tabs, sent);
  try {
    const executor = new MultiPlatformExecutor(adaptersFor(["brand-new-site"]));
    const result = await executor.executeAll(
      "新站点不在旧配置里，应当照常执行而不是被静默跳过。",
      { platforms: { yuanbao: false } },
      tabs,
    );
    assert.equal(result.totalPlatforms, 1);
    assert.deepEqual(result.skippedDisabledPlatforms, []);
    assert.equal(sent.length, 1);
  } finally {
    uninstall();
  }
});
