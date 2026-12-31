/**
 * 平台登记表跨文件一致性守护
 *
 * 背景（2026-10-25）：平台清单曾经分散在**四份**拷贝里——
 *   1. `tests/adapter-matrix/adapter-test-runner.js` 的 PLATFORMS（模拟层）
 *   2. `tests/real-machine/dom-contract-probe.mjs` 的 PLATFORMS（真机层，**只 3 家**）
 *   3. `src/content/content-script.js` 的 PLATFORM_CONFIGS（生产层，16 个 hostname）
 *   4. `src/background/multi-platform-targets.js` 的 MULTI_PLATFORM_TARGETS（生产层，2026-11-22 起只列活跃站）
 *
 * 四份拷贝之间会漂移，而且**漂移是静默的**：真机探针那份只登记 3 家，
 * 于是 deepseek / kimi / longcat / qianwen / yiyan / yuanbao / chatglm
 * 这 7 家**从未进入过真机回归**——而模拟层矩阵长期 110/114 全绿，
 * 看上去一切正常。矩阵绿 ≠ 真机覆盖到了。
 *
 * 现在：
 *   - 模拟层与真机层都从 `tests/platforms.mjs` 派生（本守护的 6 号检查项）；
 *   - 生产层的两处**不改**（超出工单范围），改由本文件做**双向对账**，
 *     一旦生产层新增/删除了平台而登记表没跟上，测试立刻报红。
 *
 * 这不是形式主义：2026-10-25 的 Gemini 缺陷之所以能潜伏，
 * 正是因为「模拟层全绿」被当成了「真机也覆盖了」。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";

import { PLATFORMS, allHostnames, getPlatform } from "./platforms.mjs";
import { ACTIVE_PLATFORM_IDS } from "./real-machine/platform-freeze.mjs";
import { MULTI_PLATFORM_TARGETS } from "../src/background/multi-platform-targets.js";
import { SESSION_CAPABILITIES, HOSTNAME_ALIASES } from "../src/platforms/session-capabilities.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = resolve(HERE, "..");
const PLATFORMS_DIR = join(EXT_ROOT, "src", "platforms");
const FIXTURES_DIR = join(HERE, "adapter-matrix", "fixtures");

/**
 * 从 `src/content/content-script.js` 里解析 PLATFORM_CONFIGS 的键（hostname）。
 * 用正则而不是 import——该文件是 content script，import 会拖进浏览器 API。
 * @param {string} source
 * @returns {string[]}
 */
function parseContentScriptHostnames(source) {
  const block = source.match(/const PLATFORM_CONFIGS\s*=\s*\{([\s\S]*?)\n\};/);
  assert.ok(block, "content-script.js 里应能找到 PLATFORM_CONFIGS");
  return [...block[1].matchAll(/"([^"]+)"\s*:/g)].map((m) => m[1]);
}

/**
 * 从 manifest 的 matches / host_permissions 里抽出 hostname。
 * @param {string[]} patterns
 * @returns {string[]}
 */
function hostnamesFromPatterns(patterns) {
  return patterns
    .map((p) => p.match(/^https?:\/\/([^/]+)/))
    .filter(Boolean)
    .map((m) => m[1]);
}

// ---------------------------------------------------------------------------
// 1. 登记表 ↔ 生产 adapter 文件
// ---------------------------------------------------------------------------

test("登记表里的每个平台都有对应的生产 adapter 文件", () => {
  for (const p of PLATFORMS) {
    const file = join(PLATFORMS_DIR, p.module);
    assert.ok(existsSync(file), `平台 ${p.id} 登记的 module 不存在：${p.module}`);
  }
});

test("生产目录下的每个 adapter 都已在登记表里（没有漏登记的平台）", () => {
  const files = readdirSync(PLATFORMS_DIR).filter((f) => f.endsWith("-adapter.js"));
  const registered = new Set(PLATFORMS.map((p) => p.module));
  const orphans = files.filter((f) => !registered.has(f));
  assert.deepEqual(
    orphans,
    [],
    `这些生产 adapter 没有登记进 tests/platforms.mjs：${orphans.join(", ")}` +
      "——真机探针会漏掉它们（这正是 2026-10-25 那 7 家平台漏检的成因）",
  );
});

test("每个平台的 module 字段与 id 对得上（<id>-adapter.js 约定）", () => {
  for (const p of PLATFORMS) {
    assert.equal(p.module, `${p.id}-adapter.js`, `平台 ${p.id} 的 module 命名与 id 不一致`);
  }
});

// ---------------------------------------------------------------------------
// 2. 登记表 ↔ 生产层 hostname 清单（双向对账）
// ---------------------------------------------------------------------------

test("登记表 hostname 与 content-script 的 PLATFORM_CONFIGS 完全一致", () => {
  const source = readFileSync(join(EXT_ROOT, "src", "content", "content-script.js"), "utf-8");
  const actual = new Set(parseContentScriptHostnames(source));
  const expected = new Set(allHostnames());

  const missing = [...expected].filter((h) => !actual.has(h));
  const extra = [...actual].filter((h) => !expected.has(h));

  assert.deepEqual(missing, [], `content-script.js 缺少这些 hostname：${missing.join(", ")}`);
  assert.deepEqual(extra, [], `content-script.js 多出这些 hostname：${extra.join(", ")}`);
});

test("多平台生产目标不含登记表之外的域名", () => {
  const actual = new Set(MULTI_PLATFORM_TARGETS.flatMap((t) => t.hostnames));
  const expected = new Set(allHostnames());
  const extra = [...actual].filter((h) => !expected.has(h));
  assert.deepEqual(extra, [], `multi-platform-targets.js 出现登记表之外的域名：${extra.join(", ")}`);
});

test("多平台生产目标只覆盖活跃站（冻结站不进执行器）", () => {
  // 2026-11-22 接线后判据翻转：不再要求「未覆盖全部平台」，而是要求
  // 「恰好等于活跃白名单」。多平台入口绝不能成为冻结站重新被碰的后门。
  const actual = MULTI_PLATFORM_TARGETS.map((t) => t.id).sort();
  assert.deepEqual(actual, [...ACTIVE_PLATFORM_IDS].sort());
  for (const id of ["stepfun", "kimi", "longcat", "qianwen"]) {
    assert.ok(!actual.includes(id), `冻结站 ${id} 不得出现在多平台生产目标里`);
  }
});

// ---------------------------------------------------------------------------
// 3. 登记表 ↔ manifest
// ---------------------------------------------------------------------------

test("manifest 的 content_scripts matches 覆盖登记表全部 hostname", () => {
  const manifest = JSON.parse(readFileSync(join(EXT_ROOT, "manifest.json"), "utf-8"));
  const patterns = manifest.content_scripts.flatMap((cs) => cs.matches);
  const covered = new Set(hostnamesFromPatterns(patterns));

  const missing = allHostnames().filter((h) => !covered.has(h));
  assert.deepEqual(missing, [], `manifest 的 content_scripts 没覆盖：${missing.join(", ")}`);
});

test("manifest 的 host_permissions 覆盖登记表全部 hostname", () => {
  const manifest = JSON.parse(readFileSync(join(EXT_ROOT, "manifest.json"), "utf-8"));
  const covered = new Set(hostnamesFromPatterns(manifest.host_permissions));

  const missing = allHostnames().filter((h) => !covered.has(h));
  assert.deepEqual(missing, [], `manifest 的 host_permissions 没覆盖：${missing.join(", ")}`);
});

// ---------------------------------------------------------------------------
// 4. 登记表 ↔ 模拟层 fixture
// ---------------------------------------------------------------------------

test("每个平台都有对应的模拟层 fixture 文件", () => {
  for (const p of PLATFORMS) {
    const file = join(FIXTURES_DIR, `mock-dom-${p.fixture}.html`);
    assert.ok(existsSync(file), `平台 ${p.id} 缺少 fixture：mock-dom-${p.fixture}.html`);
  }
});

test("fixture 标识与平台 id 一致（避免同一份 fixture 被两个平台共用）", () => {
  for (const p of PLATFORMS) {
    assert.equal(p.fixture, p.id, `平台 ${p.id} 的 fixture 标识与 id 不一致`);
  }
});

// ---------------------------------------------------------------------------
// 5. 登记表自身的完整性
// ---------------------------------------------------------------------------

test("平台 id 与 hostname 都不得重复", () => {
  const ids = PLATFORMS.map((p) => p.id);
  assert.deepEqual(ids, [...new Set(ids)], "平台 id 有重复");

  const hosts = allHostnames();
  assert.deepEqual(hosts, [...new Set(hosts)], "hostname 有重复");
});

test("getPlatform() 能按 id 查到平台，查不到返回 undefined", () => {
  assert.equal(getPlatform("gemini")?.id, "gemini");
  assert.equal(getPlatform("no-such-platform"), undefined);
});

test("登记表覆盖 10 个平台（2026-11-29 起 Gemini 替换 ChatGPT、删 Claude.ai）", () => {
  // 平台数量变化时这条会提醒同步文档与矩阵基线，而不是静默漂移。
  // 2026-11-29：用户要求删除 Claude.ai、以 Gemini 替换 ChatGPT；11 - 2 + 1 = 10。
  assert.equal(PLATFORMS.length, 10);
});

// ---------------------------------------------------------------------------
// 6. 禁止再出现手抄的平台清单
// ---------------------------------------------------------------------------

const NO_HARDCODED_LIST = [
  { file: "adapter-matrix/adapter-test-runner.js", label: "模拟层 runner" },
  { file: "real-machine/dom-contract-probe.mjs", label: "真机探针" },
];

test("模拟层与真机层都从唯一事实源导入平台清单（不再手抄）", () => {
  for (const { file, label } of NO_HARDCODED_LIST) {
    const source = readFileSync(join(HERE, file), "utf-8");
    assert.match(
      source,
      /from\s+["'][^"']*platforms\.mjs["']/,
      `${label} 必须从 tests/platforms.mjs 导入平台清单`,
    );
  }
});

test("模拟层与真机层里不出现手写的平台条目", () => {
  // 命中形如 `id: "gemini"` 的字面量 = 又抄了一份清单。
  for (const { file, label } of NO_HARDCODED_LIST) {
    const source = readFileSync(join(HERE, file), "utf-8");
    for (const p of PLATFORMS) {
      assert.doesNotMatch(
        source,
        new RegExp(`id\\s*:\\s*["']${p.id}["']`),
        `${label} 里出现了手写的平台条目（id: "${p.id}"）——请改从 tests/platforms.mjs 派生`,
      );
    }
  }
});

// ---------------------------------------------------------------------------
// 7. 登记表 ↔ service-worker 的 adapter 注册表 / 会话能力别名表
//
//    ★ 2026-12-28 补（N282）。这三处此前**完全没有任何检查**：
//      - service-worker 的 `adapters` 注册表（后台认站点靠它）
//      - session-capabilities 的 `HOSTNAME_ALIASES`（会话能力查域名靠它）
//      - 各 adapter 的 `detect()`（页面侧 / L1 探针认站点靠它）
//
//    N282 就是从这道缝里漏过去的：文心一言站点迁到 `chat.baidu.com`，
//    上面三处**一处都没跟**，⇒ 扩展在真站上「装了但没反应」，
//    而模拟层矩阵长期全绿（矩阵只测 `hostnames[0]`，永远测不到新域名）。
// ---------------------------------------------------------------------------

/** hostname → 平台 id（登记表派生）。 */
const HOST_TO_PLATFORM = new Map(
  PLATFORMS.flatMap((p) => p.hostnames.map((h) => [h, p.id])),
);

/**
 * 从 `src/background/service-worker.js` 里解析 adapters 注册表的 key（域名）。
 *
 * 用正则而不是 import —— 该文件在模块顶层就调 chrome.* API，
 * import 进 Node 会直接炸（content-script 同理，见本文件上方注释）。
 *
 * @param {string} source
 * @returns {string[]}
 */
function parseServiceWorkerAdapterKeys(source) {
  const block = source.match(/const\s+adapters\s*=\s*\{([\s\S]*?)\n\};/);
  assert.ok(block, "service-worker.js 里应能找到 adapters 注册表");
  // 去行注释：注释里出现的 "xxx" 字样不该被当成 key
  const body = block[1]
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");
  return [...body.matchAll(/"([^"]+)"\s*:/g)].map((m) => m[1]);
}

/**
 * 从 `src/content/content-script.js` 里解析 PLATFORM_RESPONSE_TIMEOUT 的键。
 *
 * @param {string} source
 * @returns {string[]}
 */
function parseTimeoutHostnames(source) {
  const i = source.indexOf("const PLATFORM_RESPONSE_TIMEOUT = {");
  assert.ok(i > 0, "content-script.js 里应能找到 PLATFORM_RESPONSE_TIMEOUT");
  const body = source.slice(i, source.indexOf("\n};", i));
  const clean = body
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");
  return [...clean.matchAll(/"([^"]+)"\s*:/g)].map((m) => m[1]);
}

const SW_SOURCE = readFileSync(
  join(EXT_ROOT, "src", "background", "service-worker.js"),
  "utf-8",
);
const CS_SOURCE = readFileSync(
  join(EXT_ROOT, "src", "content", "content-script.js"),
  "utf-8",
);

test("★ service-worker 的 adapter 注册表与平台登记表完全一致（双向）", () => {
  // 这一条此前**完全缺失**：全仓没有任何测试把后台注册表跟登记表对账。
  // ⇒ 后台加了一个域而登记表没加（或反过来），两边一直漂移也没人知道。
  const actual = new Set(parseServiceWorkerAdapterKeys(SW_SOURCE));
  const expected = new Set(allHostnames());

  const missing = [...expected].filter((h) => !actual.has(h));
  const extra = [...actual].filter((h) => !expected.has(h));

  assert.deepEqual(
    missing,
    [],
    `service-worker 的 adapters 注册表缺少这些域名：${missing.join(", ")}` +
      "——后台认不出这些站 ⇒ 内容脚本不会被注入（扩展装了像没装）",
  );
  assert.deepEqual(
    extra,
    [],
    `service-worker 的 adapters 注册表多出这些域名：${extra.join(", ")}` +
      "——请先在 tests/platforms.mjs 登记（那儿是唯一事实源）",
  );
});

test("★ 生产识别口径（host.includes）把每个域名解析到同一个平台", () => {
  // 生产 getAdapter() 的判定是 `host.includes(platform)` 的**子串匹配**，
  // 按注册表的**插入顺序**取第一个命中项 ⇒ 顺序错了会张冠李戴。
  // N282 新增 chat.baidu.com 后，三兄弟（yiyan / wenxin / chat.baidu.com）
  // 共用同一个 adapter ⇒ 这里钉住「不许互相误命中」。
  const registryKeys = parseServiceWorkerAdapterKeys(SW_SOURCE);
  assert.ok(registryKeys.length > 0, "没解析出注册表 key，解析逻辑要修");

  const resolve = (host) => {
    for (const key of registryKeys) if (host.includes(key)) return key;
    return null;
  };

  const wrong = [];
  for (const p of PLATFORMS) {
    for (const host of p.hostnames) {
      const hit = resolve(host);
      if (!hit) {
        wrong.push(`${host} → 匹配不到任何注册项`);
        continue;
      }
      if (HOST_TO_PLATFORM.get(hit) !== p.id) {
        wrong.push(`${host} → 被 ${hit} 抢走（应归属 ${p.id}）`);
      }
    }
  }
  assert.deepEqual(wrong, [], `域名被解析到了别的平台：\n${wrong.join("\n")}`);
});

test("★ PLATFORM_CONFIGS 与 PLATFORM_RESPONSE_TIMEOUT 的域名集合完全一致", () => {
  // 为什么必须是**逐域名**一致（而不是「每个平台至少有一个域名有条目」）：
  // 现有守护只要求「yiyan 的 3 个域名里**任意一个**有 timeout 条目」。
  // ⇒ 若只给 PLATFORM_CONFIGS 加了新域名而忘了加 timeout，
  //   **老域名**照样有条目 ⇒ 老守护照样绿 ⇒ 但**新域名**查表得到 undefined
  //   ⇒ `??` 给出 undefined ⇒ 正好落进 `handleSendToAI(prompt, timeout = 60000)`
  //   ⇒ **静默变成 60 秒**，不报错、不告警。
  // 这正是 N282 同款的静默形态，所以这里按域名逐个对齐。
  const configKeys = new Set(parseContentScriptHostnames(CS_SOURCE));
  const timeoutKeys = new Set(parseTimeoutHostnames(CS_SOURCE));

  const missing = [...configKeys].filter((h) => !timeoutKeys.has(h));
  const extra = [...timeoutKeys].filter((h) => !configKeys.has(h));

  assert.deepEqual(
    missing,
    [],
    `这些域名没有 timeout 条目 ⇒ **静默落进 60 秒默认**（不报错、不告警）：${missing.join(", ")}`,
  );
  assert.deepEqual(extra, [], `timeout 表里多出这些域名：${extra.join(", ")}`);
});

test("★ 域名别名表（HOSTNAME_ALIASES）覆盖全部「非主域名」", () => {
  // SESSION_CAPABILITIES 的 key 是 platformId（主域名），
  // 次要域名靠 HOSTNAME_ALIASES 折回来。漏一条 ⇒
  // getSessionCapability() 返回 UNKNOWN_SESSION_CAPABILITY
  // ⇒ 用户被告知「该站点无法新建会话」（假话），且**不报错**。
  const capabilityKeys = new Set(Object.keys(SESSION_CAPABILITIES));
  const secondary = allHostnames().filter((h) => !capabilityKeys.has(h));

  const missing = secondary.filter((h) => !HOSTNAME_ALIASES[h]);
  assert.deepEqual(
    missing,
    [],
    `这些域名没有别名 ⇒ 会话能力查不到 ⇒ 误报「未知站点」：${missing.join(", ")}`,
  );
});

test("★ 别名的两端都必须是登记表里的域名、且属于同一个平台", () => {
  const aliasKeys = Object.keys(HOSTNAME_ALIASES);
  assert.ok(aliasKeys.length > 0, "别名表是空的，解析逻辑要修");

  const unknownSource = aliasKeys.filter((h) => !HOST_TO_PLATFORM.has(h));
  assert.deepEqual(
    unknownSource,
    [],
    `别名指向了登记表里没有的域名：${unknownSource.join(", ")}`,
  );

  const badTarget = aliasKeys.filter(
    (h) => !Object.keys(SESSION_CAPABILITIES).includes(HOSTNAME_ALIASES[h]),
  );
  assert.deepEqual(
    badTarget,
    [],
    `这些别名的目标不是会话能力矩阵里的条目：${badTarget.join(", ")}`,
  );

  const crossPlatform = aliasKeys.filter(
    (h) => HOST_TO_PLATFORM.get(h) !== HOST_TO_PLATFORM.get(HOSTNAME_ALIASES[h]),
  );
  assert.deepEqual(
    crossPlatform,
    [],
    `这些别名把域名折到了**别的**平台（能力会张冠李戴）：${crossPlatform.join(", ")}`,
  );
});

/**
 * `detect()` 必须与登记表**完全一致**（无条件）。
 *
 * 历史（2026-12-28 → 2026-12-31）：
 *   - 2026-12-28 修 N282 时实测出三处缺口：`kimi.moonshot.cn` /
 *     `longcat.ai` / `qianwen.aliyun.com` 的 `detect()` 认不出
 *     （生产走注册表 `host.includes`，认得出 ⇒ 两套口径不一致 = N284）。
 *   - 2026-12-28 那轮按范围**只记不修**，把它们列成 `KNOWN_DETECT_GAPS`
 *     显式清单（让「哪里还有洞」机器可核对），并加了一条反向测试盯着
 *     「例外必须仍然真的 detect 不了」。
 *   - 2026-12-31 修 N284 时三处**全部补齐** ⇒ 例外表清空，
 *     本条判据升级为**无条件**：登记表里的每个域名，detect() 都必须认。
 *
 * ⚠️ 为什么值得留成无条件判据：模拟层矩阵只测 `hostnames[0]`
 *   ⇒ 新加进登记表的域名，矩阵**永远测不到**。N282（chat.baidu.com）
 *   与这三处缺口都是这么漏过去的。登记表是「这个站有哪些域名」的承诺，
 *   detect() 必须兑现它。
 */
test("★ 每个平台的 detect() 必须接受该平台的**全部**域名（无条件）", async () => {
  const failed = [];
  for (const p of PLATFORMS) {
    const mod = await import(`../src/platforms/${p.module}`);
    const adapter = new mod.default();
    for (const host of p.hostnames) {
      const saved = globalThis.window;
      globalThis.window = { location: { hostname: host } };
      try {
        if (!adapter.detect()) failed.push(host);
      } finally {
        globalThis.window = saved;
      }
    }
  }

  assert.deepEqual(
    failed,
    [],
    `这些域名 detect() 不认（页面侧认不出站点 ⇒ 与生产口径漂移）：${failed.join(", ")}` +
      "—— 修法：在该平台 adapter 的 detect() 里加上这个域名",
  );
});

test("★ detect() 认出的平台必须与登记表归属一致（不许张冠李戴）", async () => {
  // detect() 现在是**无条件**覆盖本平台全部域名 ⇒ 必须同时保证：
  // 「别的平台的域名」不会被本平台误认（否则探针会把一个站探成另一个站）。
  const cross = [];
  for (const p of PLATFORMS) {
    const mod = await import(`../src/platforms/${p.module}`);
    const adapter = new mod.default();
    for (const q of PLATFORMS) {
      if (q.id === p.id) continue;
      for (const host of q.hostnames) {
        const saved = globalThis.window;
        globalThis.window = { location: { hostname: host } };
        try {
          if (adapter.detect()) cross.push(`${p.id} 误认 ${host}（属于 ${q.id}）`);
        } finally {
          globalThis.window = saved;
        }
      }
    }
  }
  assert.deepEqual(cross, [], cross.join("；"));
});

// ---------------------------------------------------------------------------
// 8. 生产识别口径只有一份实现（2026-12-31，修 N284）
// ---------------------------------------------------------------------------

test("★ 生产识别口径只有一份实现：service-worker 与真机探针共用同一模块", () => {
  // N284 的根因是「两套口径」：生产走注册表子串匹配，探针走 adapter.detect()。
  // ⇒ 修法不是「加一条测试盯两处一致」（那还是两份实现），
  //   而是**抽出唯一实现**让两边 import 它。
  const sw = readFileSync(
    join(EXT_ROOT, "src", "background", "service-worker.js"),
    "utf-8",
  );
  const probe = readFileSync(
    join(HERE, "real-machine", "dom-contract-probe.mjs"),
    "utf-8",
  );
  assert.match(
    sw,
    /import\s+\{[^}]*resolveAdapterHostKey[^}]*\}\s+from\s+["']\.\/adapter-resolution\.js["']/,
    "service-worker 必须 import 共享的 adapter-resolution.js",
  );
  assert.match(
    probe,
    /import\s+\{[^}]*resolveAdapterHostKey[^}]*\}\s+from\s+["'][^"']*src\/background\/adapter-resolution\.js["']/,
    "真机 L1 探针必须 import 同一个共享模块（不许再抄一份判定规则）",
  );
});

test("★ 共享识别口径的判定语义：子串匹配、取第一个命中、空值认不出", async () => {
  const { resolveAdapterHostKey, hostnameOf } = await import(
    "../src/background/adapter-resolution.js"
  );
  const keys = allHostnames();

  // 子串匹配（带 www / 子域前缀也算命中）
  assert.equal(resolveAdapterHostKey("www.kimi.com", keys), "kimi.com");
  assert.equal(resolveAdapterHostKey("chat.baidu.com", keys), "chat.baidu.com");
  // 大小写不敏感
  assert.equal(resolveAdapterHostKey("WWW.KIMI.COM", keys), "kimi.com");
  // 空 / 非法输入 ⇒ 认不出
  assert.equal(resolveAdapterHostKey("", keys), null);
  assert.equal(resolveAdapterHostKey(null, keys), null);
  // 不在注册表里的域名 ⇒ 认不出（这才是「生产也认不出」的真阻断）
  assert.equal(resolveAdapterHostKey("unknown-site.example", keys), null);
  // 每个登记域名都能命中自己（与 detect() 的无条件判据对齐）
  for (const host of keys) {
    const hit = resolveAdapterHostKey(host, keys);
    assert.equal(hit, host, `${host} 应命中自己，实际命中 ${hit}`);
  }
  // hostnameOf：不剥 www（生产口径靠子串匹配，不靠剥前缀）
  assert.equal(hostnameOf("https://www.kimi.com/x"), "www.kimi.com");
  assert.equal(hostnameOf("not a url"), "");
});
