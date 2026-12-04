/**
 * 本地后端地址——**唯一事实源**（2026-12-05）
 *
 * ## 为什么要有这个文件
 *
 * 换端口时发现旧地址（本地 8000 端口）曾散在 5 处代码 + manifest 权限里。
 * 2026-12-05 ComfyUI 占用 8000 后，风格编辑器拿到 404，而人只能看到
 * 「后端暂时不可用」——他无从知道是另一个服务占着端口。
 *
 * 现在地址只有这一份：
 *   - public 页面：`<script src="backend-config.js">` 必须排在业务脚本之前；
 *   - src/background：直接 `import "../../public/backend-config.js"`，
 *     读 `globalThis.AI_COLLAB_BACKEND_BASE`；
 *   - manifest 的 host_permissions 仍须静态声明同一 origin（Chrome 不支持
 *     运行时扩权），由 tests/backend-config.test.mjs 守住两者一致。
 *
 * ## 为什么不用 fetch JSON / chrome.runtime.getManifest()
 *
 * fetch 会把所有页面初始化变成异步（popup 每次打开都要等一次网络往返）；
 * getManifest() 在 jsdom 里不存在，会逼测试写假 chrome。两者都是拿稳定性
 * 换「看起来更优雅」。这里选同步全局量 + 一致性测试。
 */
(function installBackendConfig(root) {
  "use strict";
  const BASE_URL = "http://127.0.0.1:18080";
  Object.defineProperty(root, "AI_COLLAB_BACKEND_BASE", {
    value: BASE_URL,
    enumerable: true,
    configurable: false,
    writable: false,
  });
})(typeof globalThis !== "undefined" ? globalThis : this);
