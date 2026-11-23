/**
 * Pack 输入字段的显示名与填写提示（台账 N96）
 *
 * ## 为什么单独一个文件
 *
 * 这些字段名来自 Pack 作者（`workflow.steps[].input_fields`），值是英文 key。
 * 修复前 popup 直接把 key 当 label、又当 placeholder，于是用户看到的是
 *
 *     topic
 *     [ topic ]
 *     target_audience_level
 *     [ target_audience_level ]
 *
 * —— 等于把 schema 摊到脸上，label 与 placeholder 还是同一个字符串。
 *
 * 放成独立的**经典脚本**（不是 ESM）有两个原因：
 *   1. `public/popup.js` 是普通脚本，`tests/extension-wiring.test.mjs` 用
 *      `dom.window.eval(popupJs)` 在 jsdom 里跑它；改成 module 会让那条链路断掉。
 *   2. 单独成文件才能被测试直接加载，把「仓里每个 Pack 的首个输入字段都有显示名」
 *      做成门禁——表一旦漂移就红，而不是等用户看到 `target_audience_level`。
 *
 * ## 约定
 *
 * - `label`：给用户看的中文名。
 * - `hint`：**示例值**，进 placeholder。不要再写一遍字段名。
 * - 只登记**用户真要填的**字段。`draft_* / final_* / *_analysis` 这类中间产物
 *   出现在后续步骤的 input_fields 里，popup 不会渲染它们，登记了反而是噪音。
 * - 没登记的字段不猜中文：直接显示原 key 并标注「未登记字段」，
 *   让 Pack 作者一眼看出该补哪一条（静默音译比露 key 更容易误导）。
 */

globalThis.PACK_FIELD_LABELS = Object.freeze({
  // ── 通用写作 ──
  topic: { label: "主题", hint: "例如：冬天窗玻璃上为什么会结出冰花" },
  style: { label: "风格", hint: "例如：通俗科普 / 犀利点评 / 温柔叙事" },
  tone: { label: "语气", hint: "例如：专业克制 / 轻松幽默 / 真诚热忱" },
  length: { label: "篇幅", hint: "例如：800 字左右" },
  target_audience: { label: "目标读者", hint: "例如：刚接触 AI 的职场人" },
  target_audience_level: { label: "读者层次", hint: "例如：入门 / 进阶 / 专业" },
  target_emotion: { label: "想激发的情绪", hint: "例如：好奇、共鸣、紧迫感" },
  key_features: { label: "核心亮点", hint: "想让人记住的两三件事" },
  angle: { label: "切入角度", hint: "例如：从一次踩坑说起" },
  hot_topic: { label: "热点话题", hint: "例如：AI 编程工具上新" },

  // ── 小红书 / 内容平台 ──
  shop_name: { label: "店名", hint: "例如：巷子口牛肉面" },
  address: { label: "地址", hint: "例如：广州市越秀区xx路 12 号" },
  cuisine_type: { label: "菜系", hint: "例如：粤菜 / 川菜 / 日料" },
  price_range: { label: "人均价位", hint: "例如：40–60 元" },
  product_name: { label: "产品名称", hint: "例如：某某精华水" },
  brand: { label: "品牌", hint: "例如：某某堂" },
  category: { label: "品类", hint: "例如：护肤 / 彩妆 / 食品" },
  key_ingredients: { label: "核心成分", hint: "例如：烟酰胺、神经酰胺" },
  price: { label: "价格", hint: "例如：299 元 / 30ml" },

  // ── 视频 / 脚本 ──
  video_topic: { label: "视频主题", hint: "例如：三分钟讲清什么是 RAG" },
  video_type: { label: "视频类型", hint: "例如：口播 / Vlog / 剧情" },

  // ── 邮件 ──
  incoming_email: { label: "收到的邮件", hint: "粘贴对方发来的原文" },
  reply_context: { label: "回复要点", hint: "想让这封回信达成什么" },
  urgency: { label: "紧急程度", hint: "例如：今天内 / 本周内 / 不急" },

  // ── 汇报 ──
  tasks_completed: { label: "已完成事项", hint: "一行一条，写清结果" },
  tasks_in_progress: { label: "进行中事项", hint: "一行一条，写清卡在哪" },
  blockers: { label: "阻塞项", hint: "需要谁做什么才能继续" },

  // ── 文档 ──
  doc_type: { label: "文档类型", hint: "例如：接口文档 / 使用手册 / 设计说明" },
  project_name: { label: "项目名称", hint: "例如：Prompt Pack 扩展" },
  content_outline: { label: "内容大纲", hint: "章节标题或要点，一行一条" },

  // ── 问答 / 回答优化 ──
  question_title: { label: "问题标题", hint: "例如：为什么我的请求总是超时" },
  question_detail: { label: "问题详情", hint: "补充背景、报错、已试过什么" },
  original_answer: { label: "原回答", hint: "粘贴待优化的回答全文" },

  // ── 调试 / 示例 Pack ──
  initial_response: { label: "初始回复", hint: "用于错误处理演示的输入" },
  input_data: { label: "输入数据", hint: "示例或调试用的原始输入" },
});
