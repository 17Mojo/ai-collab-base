# 决策期的真页面候选渲染（2026-11-25）

这些图是 N163① 决策当时，把 A1 / A2 / D 三个候选**套在真 `pack-editor.html` 上**渲染出来的
（`wide-*` 900px 视口、`narrow-*` 460px 视口，均 2x）。

**现在生成它们的脚本已经不存在了。**

决策完成后 `pack-actions-render.mjs` 收敛成「只渲染当前生产代码」——
那三个候选 patch 是针对**旧布局**写的（A1 假设「编辑在最左」、A2 是把两个按钮反过来），
套到已修的生产代码上实测**四版全报 68px 偏移**，留下来会被误读成回归，所以删掉了。

⇒ 这些 png 只能看，不能重跑。要重现「改前长什么样」，用：

- `pack-actions-preview.mjs` —— 手写复刻版四版对比（可复现，但它不是真页面）
- 或 `git show 36b6a33:chrome-extension/tests/real-machine/pack-actions-render.mjs`
  取回当时的脚本再跑

三者的边界写在提案文档 §9。
