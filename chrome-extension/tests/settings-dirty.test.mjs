/**
 * I-04：设置页「有未保存改动」提示 —— 真实 DOM 行为测试（jsdom，秒级）。
 *
 * ## 为什么必须有这一层
 *
 * 修之前，切换平台开关 / 改执行参数都不立即生效，真正落盘只在点「保存设置」时。
 * 真人关页后以为改好了，属于状态可见性问题。这个问题是**纯交互逻辑**，
 * 若只靠 15 分钟的 interaction gate 去发现，反馈太慢；而静态扫描看不见
 * 「点了之后提示该出现」。这里用生产 HTML + 生产 settings.js 在 jsdom 里跑，
 * 几秒内钉住 dirty 提示的出现/消失时机。
 *
 * | 用例 | 守的是 |
 * |---|---|
 * | 首屏隐藏 | 干净态不误报 |
 * | ★ 开关改动 → 出现 / 保存成功 → 消失 | 核心闭环 |
 * | 参数 input → 出现 | 不等 blur，边打字边提示 |
 * | 加载已存值是干净态 | 回填不算改动 |
 * | ★ 校验失败 / 写盘失败 → 保留 | 没存成不能假装已保存 |
 * | blur 纠偏 → 出现 | 被夹过的值也是改动 |
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadSettingsPage } from "./helpers/settings-harness.mjs";

const SEED = {
  platforms: {
    gemini: true, duck: true, kimi: true, qianwen: true, chatglm: true,
    longcat: true, yuanbao: true, yiyan: true, deepseek: true,
  },
  execution: { timeout: 60, retries: 3, retryDelay: 1000 },
};

/** 提示是否可见（theme.css 的 [hidden] 规则由 hidden 属性驱动）。 */
const shown = (p) => {
  const h = p.hint();
  return !!h && h.hidden === false;
};

test("首屏：#dirty-hint 存在但隐藏（刚加载完是干净态）", async () => {
  const p = await loadSettingsPage();
  assert.ok(p.hint(), "settings.html 必须有 #dirty-hint");
  assert.equal(shown(p), false, "没改过东西就提示「未保存」是误报");
  assert.match(p.hint().textContent, /未保存/, "提示要说清是未保存，而不是含糊的星号");
});

test("★ SOURCE_LIST 已删除的源在设置页隐藏，其他源仍可见", async () => {
  const visibleIds = ["duck", "kimi", "qianwen", "chatglm", "longcat", "yuanbao", "yiyan", "deepseek"];
  const p = await loadSettingsPage({
    onMessage: (msg) => {
      if (msg.type === "SOURCE_LIST") {
        return { success: true, result: { views: { settings: visibleIds.map((id) => ({ id })) } } };
      }
      if (msg.type === "REFRESH_PACKS") return { duplicates: [] };
      if (msg.type === "GET_RUN_HISTORY") return { success: true, history: [] };
      return {};
    },
  });

  assert.ok(
    p.sent.some((m) => m.type === "SOURCE_LIST"),
    "设置页必须问后台要统一清单，而不是继续读静态九站",
  );
  const row = (id) => p.document.getElementById(`platform-${id}`)?.closest(".setting-item");
  assert.equal(row("gemini")?.hidden, true, "Gemini 已从清单删除 ⇒ 设置页不能再显示它");
  assert.equal(row("duck")?.hidden, false, "清单里还在的源不能误隐藏");
});

test("★ 切换平台开关 → 提示出现；点保存成功 → 提示消失", async () => {
  const p = await loadSettingsPage();
  assert.equal(p.document.getElementById("platform-duck").checked, true, "前置：Duck.ai 默认开");

  await p.toggle("#platform-duck");
  assert.equal(shown(p), true, "取消勾选后必须提示「有未保存改动」");
  assert.equal(p.document.getElementById("platform-duck").checked, false, "前置：确实取消了");

  await p.click("#save-btn");
  assert.equal(shown(p), false, "保存成功后提示必须消失");
  assert.equal(p.getStore()?.platforms?.duck, false, "落盘值要跟着改动走");
  assert.ok(
    p.sent.some((m) => m.type === "SETTINGS_UPDATED"),
    "保存要通知后台立即生效",
  );
});

test("★ 重新勾选回来再保存：提示同样出现再消失（可逆操作也要标脏）", async () => {
  const p = await loadSettingsPage({ storedSettings: { ...SEED, platforms: { ...SEED.platforms, duck: false } } });
  assert.equal(p.document.getElementById("platform-duck").checked, false, "前置：已停用");

  await p.toggle("#platform-duck");
  assert.equal(shown(p), true, "从停用到启用同样是改动");
  await p.click("#save-btn");
  assert.equal(shown(p), false);
  assert.equal(p.getStore()?.platforms?.duck, true);
});

test("改执行参数（input）→ 提示出现，不等 blur", async () => {
  const p = await loadSettingsPage();
  p.type("#timeout", "120");
  assert.equal(shown(p), true, "边打字就该提示，不能等到焦点离开");
});

test("加载已存设置后是干净态，且值被正确回填", async () => {
  const p = await loadSettingsPage({ storedSettings: SEED });
  assert.equal(shown(p), false, "从 storage 读回来的值不算用户改动");
  assert.equal(p.value("#timeout"), "60");
  assert.equal(p.value("#retries"), "3");
  assert.equal(p.document.getElementById("platform-gemini").checked, true);
});

test("★ 校验失败保存 → 提示保留（非法值没存成，改动还在表单里）", async () => {
  const p = await loadSettingsPage();
  p.type("#timeout", "999"); // 超出 exec 上限 300
  await p.click("#save-btn");
  assert.equal(shown(p), true, "没存成却清掉提示，等于告诉用户「没事了」");
  assert.match(p.status(), /未保存/, "status 要说明为什么没存");
  assert.equal(p.getStore(), null, "非法值不该落盘");
});

test("★ 写盘失败 → 提示保留，不能假装已保存", async () => {
  const p = await loadSettingsPage({ setFails: true });
  await p.toggle("#platform-duck");
  await p.click("#save-btn");
  assert.equal(shown(p), true, "storage.set 抛错时改动仍在，提示不能消失");
  assert.match(p.status(), /保存失败/, "status 要说清是保存失败");
});

test("blur 纠偏把超范围值夹回 → 提示出现", async () => {
  const p = await loadSettingsPage();
  p.type("#timeout", "999");
  await p.blur("#timeout");
  assert.equal(p.value("#timeout"), "300", "前置：应夹到上限");
  assert.equal(shown(p), true, "值被夹过也是改动，且还没保存");
  assert.match(p.status(), /已调整/, "纠偏要留一条说明");
});
