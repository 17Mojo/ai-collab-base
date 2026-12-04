/**
 * style-editor 的**后端桩** —— 四个运行时脚本共用一份。
 *
 * ## 为什么需要它
 *
 * `public/style-editor.html` 是四页里**唯一**依赖外部后端的页面：
 * `public/style-editor.js` 用 `fetch('${API_BASE}/api/soul/styles')`
 * 拉风格列表，拉不到就渲染成「无法连接后端服务」⇒ **一张 `.style-card` 都没有**。
 *
 * 2026-11-25 全量 UI 走查实测，这个依赖造成了三种**互不相同**的坏结果：
 *
 * | 脚本 | 后端不在时的表现 | 危害 |
 * |---|---|---|
 * | `ui-geometry.mjs` | 抛「style-editor 没有 .style-card ——体检会漏掉表单」 | 把**环境问题**说成**页面结构问题**，`test:all` 永远红 |
 * | `walkthrough-ui-acceptance.mjs` | `locator.click` 等 30s 超时崩溃 | 走查跑不完，29 项结论无法复现 |
 * | `ax-tree-audit.mjs` / `axe-audit.mjs` | **绿** | 最坏的一种：报告说「style-editor 无障碍通过」，实际只审计了**空态** |
 *
 * ## 为什么用桩而不是「起真后端」或「跳过」
 *
 * - 起真后端：门禁就依赖一个要人维护的进程，换台机器/进 CI 就哑 —— 正是 N155 那个坑。
 * - 跳过：`skip` 的门禁等于没有门禁，而且它会安静地一直是绿的。
 * - 桩：脚本要量的是「有内容之后页面长什么样」，不是「后端在不在线」。桩把
 *   「被测对象」与「运行环境」切开，两边都能独立判断。
 *
 * ## 为什么四个脚本共用一份
 *
 * 一份实现、多处调用（N151 的规矩）。各自抄一份的话，改了一处漏三处 —— 这个仓
 * 在凭据采集上已经踩过一次（`live-credential-facts.mjs`）。
 *
 * ⚠️ 桩的边界：它**只证明前端渲染**。后端接口真的返回什么形状、字段名有没有变，
 * 它一个字都证明不了。真要验后端，用 `local-backend/` 起真服务跑
 * `tests/e2e/`，别拿这个桩冒充。
 */

import { readFileSync } from "node:fs";

/** style-editor 唯一的外部依赖地址（与 `public/style-editor.js` 的 `API_BASE` 一致）。 */
// 地址只从 public/backend-config.js 读，桩不再自带一份字面量。
// 页面改端口而桩没跟上时，桩会装上却拦不到请求 —— 那是最难查的假绿。
const CONFIG_SRC = readFileSync(new URL("../../public/backend-config.js", import.meta.url), "utf8");
export const API_STUB_BASE = /const\s+BASE_URL\s*=\s*["']([^"']+)["']/.exec(CONFIG_SRC)?.[1];
if (!API_STUB_BASE) throw new Error("backend-config.js 里找不到 BASE_URL —— 桩无法派生地址");

/**
 * 两张卡就够覆盖两条渲染分支：
 * - 预设（`is_preset: true`）⇒ 右上角 badge「预设」+ 只读表单
 * - 自定义 ⇒ badge「自定义」+ 可编辑表单 + 删除按钮可见
 */
export const STYLE_FIXTURE = [
  {
    name: "concise",
    display_name: "简洁",
    tone: "直接、少形容词",
    keywords: ["简洁", "要点"],
    prefix: "请简洁回答：",
    suffix: "",
    is_preset: true,
  },
  {
    name: "warm",
    display_name: "温和",
    tone: "先共情再给建议",
    keywords: ["共情", "建议"],
    prefix: "请温和地：",
    suffix: "谢谢。",
    is_preset: false,
  },
];

/**
 * 给**任意可路由对象**（`Page` 或 `BrowserContext`）装上桩。
 *
 * 之所以要能吃 `BrowserContext`：全量交互测试里点「打开风格编辑器」会
 * `chrome.tabs.create` 出一个**新标签页**，那个页不受 `page.route` 管辖 ——
 * 桩没覆盖到，新页就去真连 `127.0.0.1:8000`，`ERR_CONNECTION_REFUSED` 被记进
 * 「页面 JS 报错」，把**测试环境噪音**混进了被测页面的诊断里（实测 2026-11-25）。
 * 挂在 context 上，所有新开的扩展页自动继承。
 *
 * ## 为什么桩是**有状态**的
 *
 * 第一版只回固定 fixture，结果 `walkthrough-ui-acceptance.mjs` 的 Y4 挂在
 * `locator('.style-card').filter({hasText:'验收临时风格-89123'})` 上等 30s：
 * 它先 POST 建了一张卡，再回列表找 —— 而桩永远回那两张固定卡。
 *
 * 所以桩必须模拟**读写自洽**：POST 建了，GET 就要看得到；DELETE 删了，GET 就不能再有。
 * 这不是「把桩做复杂」，而是「桩要兑现的契约包含写」。
 *
 * ⚠️ 边界照旧：它只证明**前端与这份契约**的联动。真后端的字段名、校验、
 * 持久化，它一个字都证明不了。
 *
 * @param {import("playwright").Page | import("playwright").BrowserContext} target
 * @param {Array<object>} [styles] 初始风格列表（默认 {@link STYLE_FIXTURE}）
 */
export async function stubStyleApiOn(target, styles = STYLE_FIXTURE) {
  /** 桩自己的"数据库"：一次 page/context 生命周期内有效。 */
  let db = styles.map((s) => ({ ...s }));

  await target.route(`${API_STUB_BASE}/**`, async (route) => {
    const req = route.request();
    const url = req.url();
    const method = req.method();
    const json = (body, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

    // 只有 /api/soul/styles 这一族由本桩负责；别的路径明确报 404，
    // 别静默成功 —— 那会让「请求打错地址」变成一个看不见的绿。
    if (!url.includes("/api/soul/styles")) {
      await json({ error: `桩没有实现这个路径：${method} ${url}` }, 404);
      return;
    }

    // 单个风格：/api/soul/styles/:name
    const single = url.match(/\/api\/soul\/styles\/([^/?#]+)/);
    const name = single ? decodeURIComponent(single[1]) : null;

    if (method === "GET" && !name) {
      await json({ styles: db });
      return;
    }
    if (method === "POST" && !name) {
      const body = JSON.parse(req.postData() || "{}");
      if (!body.name) {
        // 真实后端会 400；桩也 400，让「前端有没有处理失败」变成可测的
        await json({ detail: "风格名称必填" }, 400);
        return;
      }
      db = db.filter((s) => s.name !== body.name).concat({ ...body, is_preset: false });
      await json({ success: true, style: { ...body, is_preset: false } });
      return;
    }
    if (method === "PUT" && name) {
      const body = JSON.parse(req.postData() || "{}");
      db = db.map((s) => (s.name === name ? { ...s, ...body, is_preset: s.is_preset } : s));
      await json({ success: true });
      return;
    }
    if (method === "DELETE" && name) {
      const target = db.find((s) => s.name === name);
      if (target?.is_preset) {
        // 预设不可删：真后端会拒。桩也拒，否则走查会验到一个不存在的宽松。
        await json({ detail: "预设风格不可删除" }, 400);
        return;
      }
      db = db.filter((s) => s.name !== name);
      await json({ success: true });
      return;
    }
    await json({ error: `桩没有实现 ${method} ${url}` }, 404);
  });
}

/**
 * 给单个 page 装桩（四个既有脚本都用这个签名）。必须在 `page.goto` **之前**调用。
 *
 * @param {import("playwright").Page} page
 * @param {Array<object>} [styles]
 */
export const stubStyleApi = (page, styles = STYLE_FIXTURE) => stubStyleApiOn(page, styles);

/**
 * 页面上真的出现卡片了吗 —— 没出现时给一句**指向真因**的话。
 *
 * 历史教训：`ui-geometry.mjs` 原来只写「style-editor 没有 .style-card」，
 * 而真因是后端没起。看这句话的人会去改页面或改断言，两条路都错。
 *
 * @param {number} count
 * @param {string} where 调用方自己的位置说明，便于定位
 */
export function assertCardsRendered(count, where) {
  if (count > 0) return;
  throw new Error(
    `${where}：页面上没有 .style-card —— 三种可能，先分清再动手：\n` +
      `  ① 桩没生效（没在 page.goto 之前调 stubStyleApi，或 API 路径改了）；\n` +
      `  ② 页面结构变了（卡片不再是 .style-card）；\n` +
      `  ③ 桩返回的字段与页面期望不符（比如 display_name 缺失导致渲染抛错）。\n` +
      `  ⚠️ 别直接放宽断言：它红的时候多半是尺子坏了，不是页面坏了。`,
  );
}
