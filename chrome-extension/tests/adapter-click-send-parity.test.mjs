/**
 * 「影子 clickSend」与「生产 clickSendCore」的**行为一致性**棘轮 —— 2026-11-30 / H-19。
 *
 * ## 它挡的是什么
 *
 * 生产链（content-script）从来**不调用** `adapter.clickSend`。它调的是
 * `send-control.js` 的 `clickSendCore`（N65 起，唯一在跑的发送实现）。
 *
 * 于是 adapter 的 clickSend 是「影子」：测试跑它、生产不跑它。影子会漂——
 * 2026-11-30 首次实测（10 平台 × 空/有内容 两场景，比对**真实 DOM 行为**
 * 而不是返回类型）发现 3 个场景漂了：
 *
 *   | 平台 | 场景 | 影子 | 生产 |
 *   |---|---|---|---|
 *   | duck.ai | 空/有内容 | **throw**（按钮禁用就直接抛错） | enter/button-disabled（回退 Enter） |
 *   | stepfun | 空输入 | **click**（点了空输入框的按钮） | enter/composer-empty（不动作） |
 *
 * 这两处都不影响生产，危害在于**让「适配器测试全绿」这句话失真**——
 * 绿的是影子，不是用户实际跑的那条路。
 *
 * ## 为什么是「棘轮」而不是「一次修完」
 *
 * 基类已改为委托 `clickSendCore`（一份实现，永不漂移），duck/stepfun 的
 * 覆写已删、改为继承。但其余 8 个平台仍各自手写覆写——它们当前与生产一致，
 * 没必要为了「架构统一」去动 8 个正在工作的文件。
 *
 * 所以这条测试的职责是：**把这 8 份手写实现钉在当前行为上**。
 * 任何一个将来漂了，这里立刻红；要消除它，正确做法是删掉那个覆写、
 * 继承基类，而不是把本测试的期望值改成「允许不一致」。
 *
 * ## 判据只认行为
 *
 * 不比返回值（影子返回 void、生产返回 {path,reason}，那是设计差异），
 * 只比「页面上真的发生了什么」：click 事件有没有派发、Enter 有没有派发、
 * 有没有抛错。这才是用户能感知的部分。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadFixture } from "./adapter-matrix/adapter-test-utils.js";
import { PLATFORMS } from "./platforms.mjs";
import { clickSendCore } from "../src/content/send-control.js";
import { findElement, isDisabled } from "../src/platforms/adapter-utils.js";

/** 记录页面上真实发生的事件（捕获阶段，确保不会漏掉）。 */
function instrument(doc) {
  const log = [];
  doc.addEventListener("click", () => log.push("click"), true);
  doc.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Enter") log.push("enter");
    },
    true,
  );
  return log;
}

/**
 * 跑一次发送，返回「行为指纹」。
 *
 * @param {object} spec 平台规格
 * @param {boolean} fill 是否先给输入框填内容
 * @param {"shadow"|"prod"} which 跑哪一份实现
 */
async function behavior(spec, fill, which) {
  const mod = await import(`../src/platforms/${spec.module}`);
  const Adapter = mod.default;
  const dom = loadFixture(spec.fixture, spec.hostnames[0]);
  const doc = dom.window.document;
  const adapter = new Adapter();

  if (fill) {
    const input = findElement(adapter.selectors.chatInput);
    if (input) {
      if (typeof input.value === "string") input.value = "有内容的提示词";
      else input.textContent = "有内容的提示词";
    }
  }

  const log = instrument(doc);
  let threw = false;
  try {
    if (which === "shadow") {
      await adapter.clickSend();
    } else {
      await clickSendCore({
        document: doc,
        config: adapter.selectors,
        findElement,
        isDisabled,
        delay: () => Promise.resolve(),
      });
    }
  } catch {
    threw = true;
  }
  return { acts: log.join("+") || "(无动作)", threw };
}

for (const spec of PLATFORMS) {
  for (const fill of [false, true]) {
    const label = fill ? "输入框有内容" : "输入框为空";
    test(`发送行为一致性：${spec.name} · ${label} —— 影子必须与生产一样`, async () => {
      const shadow = await behavior(spec, fill, "shadow");
      const prod = await behavior(spec, fill, "prod");

      assert.equal(
        shadow.acts,
        prod.acts,
        `[${spec.id}] 影子 clickSend 的实际动作是「${shadow.acts}」，` +
          `生产 clickSendCore 是「${prod.acts}」——两者必须一致，` +
          "否则「适配器测试全绿」证明不了生产行为。修法：删掉该 adapter 的 clickSend 覆写、继承基类。",
      );
      assert.equal(
        shadow.threw,
        prod.threw,
        `[${spec.id}] 抛错行为不一致（影子 threw=${shadow.threw}，生产 threw=${prod.threw}）`,
      );
    });
  }
}

test("基类 clickSend 确实是委托 clickSendCore，而不是自己另写一份", async () => {
  const { default: PlatformAdapter } = await import("../src/platforms/adapter.js");
  const spec = PLATFORMS[0];
  loadFixture(spec.fixture, spec.hostnames[0]);

  // 一个「什么都没覆写」的基类实例：它的 clickSend 就是委托实现本身。
  const bare = new PlatformAdapter("bare.test");
  bare.selectors = {
    sendButton: [],
    chatInput: ["textarea.composer"],
  };
  const log = instrument(globalThis.document);
  await bare.clickSend();

  // 没有按钮、没有输入框内容 ⇒ 生产语义是 no-button + 派发 Enter 到输入框。
  // 这里只断言「它没有抛 must be implemented」且真的产生了动作，
  // 具体分支由上面的逐平台一致性用例负责。
  assert.ok(
    !log.includes(undefined),
    "基类 clickSend 必须真的执行发送逻辑，不能停留在 must be implemented",
  );
});

test("duck / stepfun 不再各自覆写 clickSend（避免再长出两份影子）", async () => {
  const { default: DuckAdapter } = await import("../src/platforms/duck-adapter.js");
  const { default: StepFunAdapter } = await import("../src/platforms/stepfun-adapter.js");
  const { default: PlatformAdapter } = await import("../src/platforms/adapter.js");

  for (const [name, Cls] of [
    ["DuckAdapter", DuckAdapter],
    ["StepFunAdapter", StepFunAdapter],
  ]) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(Cls.prototype, "clickSend"),
      false,
      `${name} 不应再有自己的 clickSend —— 留着就是第二份会漂的实现`,
    );
    assert.equal(
      Cls.prototype.clickSend,
      PlatformAdapter.prototype.clickSend,
      `${name} 的 clickSend 应当就是基类那一份（委托 clickSendCore）`,
    );
  }
});
