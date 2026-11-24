/**
 * 只读探针：某个站点的**一条会话里，同一句话出现了几次**
 *
 * ## 它为什么存在（2026-11-24，N137 取证）
 *
 * 冒烟包真机跑出「失败」，回执说 `tally.button = 4`，而截图里只看见 1 问 1 答。
 * 两个读数不可能同时对 ⇒ 必须找第三条证据。于是写它数气泡：
 *
 * ```
 * hits = 8 条叶子元素  ⇒ 4 问 4 答，问句一字不差、答句也一字不差
 * y: 15 / 207 / 399 / 591   ← 四组，间距 192px
 * ```
 *
 * **这张截图/这份计数**就是「重试把同一句话发了 4 遍」的确证。
 * 没有它，那次失败只能被读成「站点慢」——而真相是执行器往返发了 4 次。
 *
 * ## 为什么不并进 L2 回执
 *
 * 回执的判据是**发送端**（点了几次按钮、页面记了几条 sendTally）；
 * 这个探针的判据是**接收端**（页面上真的渲染出几条）。两件事可以背离
 * （点击成功但站点吞了消息，或反过来），所以必须是两条独立的取证路径。
 *
 * ## 它只读
 *
 * 不开新会话、不发任何消息、不改 storage。只做三件事：打开站点、点开侧栏那条会话、
 * 数 DOM 里含关键词的叶子元素。
 *
 * ## 证据路径带场景与时间戳（N140 的教训）
 *
 * 第一版把截图落在固定文件名上，第二次运行把第一次的 before 截图**覆盖**了 ——
 * 结论还在（我把 hits 原文抄了下来），原始截图没了。
 * ⇒ 现在文件名带 `<platform>-<关键词>-<时间戳>`，后一次运行无权销毁前一次的结论。
 *
 * 用法：
 *   node tests/real-machine/probe-thread-bubbles.mjs
 *   PLATFORM=deepseek KEYWORD=冒烟自检通过 node tests/real-machine/probe-thread-bubbles.mjs
 *
 * ⚠️ 会打开**真实站点**（只读）。站点冻结期间要显式给出平台名，闸门见 platform-freeze。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { attachOrLaunch } from "./browser-attach.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";

const PLATFORM = process.env.PLATFORM || "yuanbao";
const KEYWORD = process.env.KEYWORD || "冒烟自检通过";

/** 各站点入口与侧栏会话项的类名（只列**验证过**的；没验过的站点直接报错，不猜）。 */
const SPECS = {
  yuanbao: {
    url: "https://yuanbao.tencent.com/",
    item: ".yb-recent-conv-list__item",
  },
};

const spec = SPECS[PLATFORM];
if (!spec) {
  console.error(
    `没有 ${PLATFORM} 的入口配置。已知：${Object.keys(SPECS).join(" / ")}。` +
      "新增站点前请先在真机上确认「侧栏会话项」的类名 —— 猜一个选择器只会得到 0 条命中，而 0 条命中会被误读成「没重复」。",
  );
  process.exit(2);
}

// 冻结闸门：本脚本会打开真实站点，所以必须在启动浏览器**之前**声明要碰谁
assertCandidatesAllowed([PLATFORM]);

const EXT = new URL("../../dist/", import.meta.url).pathname;
const PROFILE = `${homedir()}/Library/Application Support/rm-qianwen-l2-profile`;
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const OUT_DIR = new URL(
  "../../../collaboration/results/real-machine-runs/evidence/thread-probe/",
  import.meta.url,
).pathname;
const BASE = `${OUT_DIR}thread-probe-${PLATFORM}-${stamp}`;
mkdirSync(OUT_DIR, { recursive: true });

const log = (m) => console.log(m);
const session = await attachOrLaunch({
  profile: PROFILE,
  extDir: EXT,
  log,
  platform: PLATFORM,
  purpose: "thread-bubble-probe",
});

let exitCode = 0;
try {
  const page = await session.context.newPage();
  await page.goto(spec.url, { waitUntil: "domcontentloaded" });
  // 侧栏是异步渲染的：3.5 秒时 DOM 里还没有会话标题（实测命中 0 条）。
  await page.waitForTimeout(9000);

  // 真点击，不是 dispatchEvent：React 的合成事件要完整指针序列，
  // 派发一个 click 能命中 DOM 监听器却唤不起 onClick ⇒ URL 不变、对话不开。
  const item = page.locator(spec.item, { hasText: KEYWORD }).first();
  const itemCount = await page.locator(spec.item).count();
  let opened;
  try {
    await item.click({ timeout: 8000 });
    opened = { hit: true, itemCount, text: (await item.innerText()).trim() };
  } catch (e) {
    opened = { hit: false, itemCount, error: String(e.message).slice(0, 160) };
    exitCode = 1;
  }
  await page.waitForTimeout(5000);

  const facts = await page.evaluate((kw) => {
    const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
    // ★ 必须把「页面外壳」排除掉，否则这把尺子会把侧栏的会话标题也数进来。
    //
    // 2026-11-24 实测：第一次写这个探针时，关键词恰好在侧栏标题里**不**匹配
    // （标题是 `Prompt Pack冒烟自检通过`，中间没有空格），于是 8 条 = 4 问 4 答
    // 正好是对的 —— **靠的是巧合，不是判据**。换成能匹配的关键词后立刻多出 2 条
    // （侧栏项 + tooltip），4 条会被读成「2 问 2 答」，而实际只有 1 问 1 答。
    // ⚠️ 选择器必须**窄**。第二版用了 `[class*="nav"]`，结果对话列表自己的类名
    //    是 `agent-chat__list--qa-nav`（qa-nav = 问答锚点导航）⇒ **整段对话被
    //    判成页面外壳** ⇒ hits = 0。而 0 条命中会被读成「没有重复」，即
    //    「同一句话只发了一次」——**假阴性**，正是这个探针最不该犯的错。
    //    ⇒ 只认这个站点**验证过**的外壳根：`.yb-nav`（侧栏）与 `.yb-recent-conv-list`。
    const CHROME_SELECTORS = [".yb-nav", ".yb-recent-conv-list"];
    const inChrome = (el) => {
      for (let p = el; p && p !== document.body; p = p.parentElement) {
        if (CHROME_SELECTORS.some((sel) => p.matches?.(sel))) return true;
      }
      return false;
    };

    // 数**叶子元素**：外层容器会把整段对话拼成一个长字符串，
    // 按「包含关键词」计数会把 1 条对话数成 N 条（假增生）。
    const all = [...document.querySelectorAll("div, p, span")]
      .filter((el) => el.children.length === 0 && text(el).includes(kw))
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          text: text(el),
          y: Math.round(r.y + window.scrollY),
          inChrome: inChrome(el),
          // ★ class 留着（2026-11-24，N147）：搬家时把它丢了，而它正是「事后复核这把尺子」
          //   唯一能用的东西 —— 2026-11-24 就是靠回看留存的 class（全是对话区类名
          //   `hyc-content-text` / `ybc-p`）才证明了旧结论成立。尺子要能自证，就得留原件特征。
          cls: el.className?.toString?.().slice(0, 60) || "",
        };
      });

    // ★ 输入框里还剩不剩那句话（2026-11-24，N147 补回）。
    //   这是「没发出去」与「发了但没渲染」的唯一分辨点：
    //   消息数停在 0 + 输入框仍留着原文 ⇒ 真的没发；输入框已清空 ⇒ 发了，是渲染慢
    //   （N78 就是这么被误判成「选择器坏了」的）。
    //   ⚠️ 只在**打开会话后**读：落地页是「新对话」，输入框天然是空的，那时读没有意义。
    const composer = document.querySelector('textarea, div[contenteditable="true"]');
    const composerText = text(composer).slice(0, 120);

    return {
      url: location.href,
      title: document.title,
      hits: all.filter((h) => !h.inChrome),
      chromeHits: all.filter((h) => h.inChrome),
      composer: {
        found: Boolean(composer),
        text: composerText,
      },
    };
  }, KEYWORD);

  await page.screenshot({ path: `${BASE}.png`, fullPage: true });

  const out = {
    ranAt: new Date().toISOString(),
    platform: PLATFORM,
    keyword: KEYWORD,
    mode: "read-only（不发消息、不开会话、不改 storage）",
    opened,
    ...facts,
    reading: {
      // 1 组问答 = 2 条（问 1 + 答 1）。N137 那次是 8 条 = 4 问 4 答。
      hitCount: facts.hits.length,
      pairs: facts.hits.length / 2,
      chromeHitsExcluded: facts.chromeHits.length,
      // 「没发出去」与「发了但没渲染」的分辨点：输入框里还留着那句话 ⇒ 偏向没发出去。
      // 只有 composer.found 为真时这个判断才成立（读不到输入框 ≠ 输入框是空的）。
      composerStillHasKeyword: facts.composer?.found
        ? facts.composer.text.includes(KEYWORD)
        : null,
      note:
        "hits 只算**对话区**里含关键词的叶子元素；侧栏/导航里的同名文本已单独记在 chromeHits，" +
        "不参与计数（否则会把 1 问 1 答读成 2 问 2 答）。1 组问答 = 2 条。",
    },
    screenshot: `${BASE}.png`,
  };
  writeFileSync(`${BASE}.json`, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
} finally {
  await session.release();
}

process.exitCode = exitCode;
