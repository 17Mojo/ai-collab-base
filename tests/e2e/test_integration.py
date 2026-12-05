"""
端到端集成测试
测试 Chrome Extension + Local Backend 的完整流程
"""

import json
import os
import re
import sys

import pytest

# 添加项目根目录到路径
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

# 本文件测的是 schema 反序列化，不要求 Pack 可运行。
# 2026-11-03 目录拆分后，xiaohongshu_beauty_review.json（无 prompt_template）
# 从 packs/examples/ 移入 packs/templates/。
SAMPLE_PACK = os.path.join(
    os.path.dirname(__file__),
    "..",
    "..",
    "packs",
    "templates",
    "xiaohongshu_beauty_review.json",
)


class TestPackWorkflow:
    """Pack 工作流端到端测试"""

    def test_load_pack_from_file(self):
        """测试从文件加载 Pack"""
        pack_path = SAMPLE_PACK

        # 以前这里是 pytest.skip——文件被挪走就静默变绿，什么都没测。
        # 仓库自带的 fixture 缺失属于真回归，必须红。
        assert os.path.exists(pack_path), f"缺少示例 Pack: {pack_path}"

        with open(pack_path, encoding="utf-8") as f:
            pack_data = json.load(f)

        assert "metadata" in pack_data
        assert "workflow" in pack_data
        assert pack_data["metadata"]["pack_id"] == "xiaohongshu-beauty-review"

    def test_pack_schema_validation(self):
        """测试 Pack Schema 验证"""
        from ai_collab.pack.schema_v2 import PromptPackV2

        pack_path = SAMPLE_PACK

        # 以前这里是 pytest.skip——文件被挪走就静默变绿，什么都没测。
        # 仓库自带的 fixture 缺失属于真回归，必须红。
        assert os.path.exists(pack_path), f"缺少示例 Pack: {pack_path}"

        with open(pack_path, encoding="utf-8") as f:
            pack_data = json.load(f)

        # 反序列化为对象
        pack = PromptPackV2.from_dict(pack_data)

        assert pack.metadata.pack_name == "小红书美妆测评文案生成包"
        assert len(pack.workflow.steps) == 6  # 6 个工作流步骤

    def test_workflow_steps_integrity(self):
        """测试工作流步骤完整性"""
        from ai_collab.pack.schema_v2 import PromptPackV2

        pack_path = SAMPLE_PACK

        # 以前这里是 pytest.skip——文件被挪走就静默变绿，什么都没测。
        # 仓库自带的 fixture 缺失属于真回归，必须红。
        assert os.path.exists(pack_path), f"缺少示例 Pack: {pack_path}"

        with open(pack_path, encoding="utf-8") as f:
            pack_data = json.load(f)

        pack = PromptPackV2.from_dict(pack_data)

        # 验证步骤 ID 唯一性
        step_ids = [step.id for step in pack.workflow.steps]
        assert len(step_ids) == len(set(step_ids))

        # 验证步骤类型
        for step in pack.workflow.steps:
            assert step.type.value in [
                "local",
                "analysis",
                "generation",
                "validation",
                "fusion",
                "tracking",
            ]


class TestChromeExtensionFiles:
    """Chrome Extension 文件完整性测试（新架构: chrome-extension/）

    守护 chrome-extension/ 目录下 ESM + service-worker + platform adapters 的真实结构。
    """

    @staticmethod
    def _ext_root():
        return os.path.join(os.path.dirname(__file__), "..", "..", "chrome-extension")

    def test_manifest_exists(self):
        """测试 chrome-extension/manifest.json 存在"""
        manifest_path = os.path.join(self._ext_root(), "manifest.json")
        assert os.path.exists(manifest_path), "chrome-extension/manifest.json 不存在"

    def test_manifest_valid(self):
        """测试 manifest.json 满足 Manifest V3 关键字段"""
        manifest_path = os.path.join(self._ext_root(), "manifest.json")
        with open(manifest_path, encoding="utf-8") as f:
            manifest = json.load(f)

        assert manifest["manifest_version"] == 3
        assert "name" in manifest
        assert "version" in manifest
        assert "permissions" in manifest
        # 新架构 permissions
        for required_perm in ("storage", "activeTab", "scripting"):
            assert required_perm in manifest["permissions"], f"缺少权限: {required_perm}"
        # background 是 service_worker (Manifest V3)
        assert manifest["background"]["service_worker"] == "src/background/service-worker.js"
        # content_scripts：主脚本单文件注入（ISOLATED world）
        # 另允许 MAIN world 辅助脚本并存（N72① 服务端错误码必须在页面上下文里读）
        content_scripts = manifest["content_scripts"]
        isolated = [c for c in content_scripts if c.get("world", "ISOLATED") == "ISOLATED"]
        assert len(isolated) == 1, "主 content script 必须唯一（ISOLATED world）"
        assert isolated[0]["js"] == ["src/content/content-script.js"]
        for aux in (c for c in content_scripts if c.get("world") == "MAIN"):
            assert aux["run_at"] == "document_start", "MAIN world 辅助脚本须在 document_start 注入"
            assert aux["js"] != isolated[0]["js"], "辅助脚本不得与主脚本重复注入"

    def test_content_script_exists(self):
        """测试 src/content/content-script.js 存在（ESM 入口）"""
        path = os.path.join(self._ext_root(), "src", "content", "content-script.js")
        assert os.path.exists(path), "content-script.js 不存在"

    def test_dom_observer_exists(self):
        """测试 src/utils/dom-observer.js 存在（替代旧的 error-recovery.js）"""
        path = os.path.join(self._ext_root(), "src", "utils", "dom-observer.js")
        assert os.path.exists(path), "dom-observer.js 不存在"

    def test_dom_observer_api_methods(self):
        """测试 DOMObserver 暴露完整的观察 API"""
        path = os.path.join(self._ext_root(), "src", "utils", "dom-observer.js")
        with open(path, encoding="utf-8") as f:
            content = f.read()

        for method in ("observeMessages", "observeTypingStatus", "observeInput"):
            assert method in content, f"缺少 {method} 公开方法"
        assert "MutationObserver" in content, "缺少 MutationObserver 基础设施"

    def test_service_worker_exists(self):
        """测试 src/background/service-worker.js 存在（替代 enhanced-message-handler.js）"""
        path = os.path.join(self._ext_root(), "src", "background", "service-worker.js")
        assert os.path.exists(path), "service-worker.js 不存在"

    def test_service_worker_handles_pack_execution(self):
        """测试 Service Worker 处理 Pack 执行相关消息"""
        path = os.path.join(self._ext_root(), "src", "background", "service-worker.js")
        with open(path, encoding="utf-8") as f:
            content = f.read()

        for msg_type in (
            "EXECUTE_PACK",
            "GET_ADAPTER",
            "GET_PACK_STATUS",
            "GET_ALL_PACKS",
            "GENERATE_STUDIO_ARTIFACTS",
        ):
            assert msg_type in content, f"缺少消息类型处理: {msg_type}"
        assert "packExecutor" in content, "缺少 packExecutor 引用"
        # 只认「调用了 execute、且第一个参数是 message.packId」——
        # 源码里的换行/缩进随时会变（参数从 2 个增加到 3 个时就会变），
        # 按字面量匹配源码格式，注定会被一次无害的格式化弄红。
        flat = re.sub(r"\s+", "", content)
        assert "execute(message.packId" in flat, "缺少 packExecutor.execute 调用"
        assert "new PackExecutor" in content, "缺少 PackExecutor 构造"

    def test_default_packs_registry(self):
        """测试 DEFAULT_PACKS 至少注册 knowledge-query 与 article-writing

        事实源是 src/background/default-packs.js：原 pack-storage-manager.js 从未接线，
        已在 5c4eabc 删除，DEFAULT_PACKS 从 git 历史（5c4eabc^）还原到独立模块。
        守护点不止「id 在」——schema 必须是 metadata.pack_id + workflow.steps，
        否则首装播种写进 storage 的 Pack 执行器读不懂，等于没播种。
        """
        path = os.path.join(self._ext_root(), "src", "background", "default-packs.js")
        assert os.path.exists(path), "default-packs.js 不存在"
        with open(path, encoding="utf-8") as f:
            content = f.read()

        assert "export const DEFAULT_PACKS" in content, "缺少 DEFAULT_PACKS 导出"
        for pack_id in ("knowledge-query", "article-writing"):
            assert f'pack_id: "{pack_id}"' in content, f"缺少默认包: {pack_id}"
        assert "workflow:" in content, "默认 Pack 缺少 workflow 字段"
        assert "steps: [" in content, "默认 Pack 缺少 workflow.steps"

    def test_seed_default_packs_wiring(self):
        """测试首装播种真的接在 onInstalled 上（N10）

        default-packs.js 存在但没人 import，等于零 Pack 空列表照旧出现。
        守三条：service-worker 导入它、播种函数存在、只有 install 才播种
        （update 时用户可能已主动删光，不该被复活）。
        """
        path = os.path.join(self._ext_root(), "src", "background", "service-worker.js")
        with open(path, encoding="utf-8") as f:
            content = f.read()

        assert 'from "./default-packs.js"' in content, "service-worker 未导入 default-packs.js"
        assert "function seedDefaultPacksIfEmpty" in content, "缺少 seedDefaultPacksIfEmpty"
        flat = re.sub(r"\s+", "", content)
        assert 'details.reason==="install"' in flat, "播种未限制在 install 分支"
        assert "chrome.storage.local.set({packs:" in flat, "播种未写入 storage 的 packs 键"

    def test_content_script_initialization_order(self):
        """注入时序：主脚本 document_idle 唯一；MAIN world 辅助脚本 document_start 先行。"""
        manifest_path = os.path.join(self._ext_root(), "manifest.json")
        with open(manifest_path, encoding="utf-8") as f:
            manifest = json.load(f)

        content_scripts = manifest.get("content_scripts", [])
        isolated = [c for c in content_scripts if c.get("world", "ISOLATED") == "ISOLATED"]
        assert len(isolated) == 1, "应只有一个主 content_script 注入配置（ISOLATED world）"
        cs = isolated[0]
        assert "src/content/content-script.js" in cs["js"]
        assert cs["run_at"] == "document_idle"
        # 必须覆盖至少 5 个 AI 平台域名
        assert len(cs["matches"]) >= 5, "matches 应覆盖至少 5 个平台域名"
        for aux in (c for c in content_scripts if c.get("world") == "MAIN"):
            assert aux["run_at"] == "document_start"
            assert aux["js"] != cs["js"]

    def test_platform_adapter_registry(self):
        """测试 Service Worker 注册 10+ 平台适配器（新架构: adapters 字典 + getAdapter）"""
        path = os.path.join(self._ext_root(), "src", "background", "service-worker.js")
        with open(path, encoding="utf-8") as f:
            content = f.read()

        assert "const adapters = {" in content, "缺少 adapters 注册表"
        assert "function getAdapter" in content, "缺少 getAdapter(url) 函数"

        # 从注册表本身取域名，避免「平台替换后测试还守着旧名单」；
        # 但期望集合是硬编码的，新增/删除平台必须显式改测试，不能被静默吞掉。
        registry = content.split("const adapters = {", 1)[1].split("};", 1)[0]
        registered = set(re.findall(r'"([^"]+)"\s*:', registry))
        expected = {
            "gemini.google.com",
            "duck.ai",
            "qianwen.aliyun.com",
            "tongyi.aliyun.com",
            "qianwen.com",
            "chatglm.cn",
            "kimi.moonshot.cn",
            "kimi.com",
            "yiyan.baidu.com",
            "wenxin.baidu.com",
            "yuanbao.tencent.com",
            "longcat.ai",
            "longcat.chat",
            "chat.deepseek.com",
            "studio.stepfun.com",
        }
        assert registered == expected, (
            f"适配器注册表漂移：缺少 {sorted(expected - registered)}，多出 {sorted(registered - expected)}"
        )

    def test_content_script_error_handling(self):
        """测试 Content Script 错误处理路径（handleInjectText/handleClickSend）"""
        path = os.path.join(self._ext_root(), "src", "content", "content-script.js")
        with open(path, encoding="utf-8") as f:
            content = f.read()

        for fn in ("handleInjectText", "handleClickSend", "handleWaitForResponse", "getPageState"):
            assert fn in content, f"缺少处理函数: {fn}"
        # 新架构错误抛出
        assert "No adapter available" in content, "缺少适配器不可用错误抛出"
        assert "Chat input not found" in content, "缺少输入框未找到错误抛出"

    def test_background_service_worker_registered(self):
        """测试 Background Service Worker 以 module 类型注册"""
        path = os.path.join(self._ext_root(), "src", "background", "service-worker.js")
        assert os.path.exists(path)
        manifest_path = os.path.join(self._ext_root(), "manifest.json")
        with open(manifest_path, encoding="utf-8") as f:
            manifest = json.load(f)
        assert manifest["background"].get("type") == "module", "background.type 应为 module"

    # 已删除 test_background_storage_cache_keys：它断言的 cacheKey / cacheTimestampKey /
    # cacheTTL / 5 分钟 TTL 全部来自 5c4eabc 删掉的 pack-storage-manager.js。
    # 现行架构里 storage 是唯一事实源（syncPacksToExecutor 直读），没有缓存层，
    # 继续断言一个不存在的契约只会让门禁永久红着、最后被当成噪音忽略。

    def test_settings_handler_api(self):
        """测试设置处理器（替代 options/options.js + getSettings/updateSettings）"""
        path = os.path.join(self._ext_root(), "src", "background", "settings-handler.js")
        assert os.path.exists(path), "settings-handler.js 不存在"
        with open(path, encoding="utf-8") as f:
            content = f.read()

        for token in (
            "DEFAULT_SETTINGS",
            "platforms",
            "execution",
            "timeout",
            "retries",
            "retryDelay",
            "handleSettingsMessage",
            "SETTINGS_UPDATED",
            "GET_SETTINGS",
        ):
            assert token in content, f"缺少设置 API 元素: {token}"

    def test_options_use_background_settings_api(self):
        """测试 Service Worker 暴露 settings 消息总线（替代前端 options.js 直调）"""
        path = os.path.join(self._ext_root(), "src", "background", "service-worker.js")
        with open(path, encoding="utf-8") as f:
            content = f.read()

        assert "SETTINGS_UPDATED" in content, "缺少 SETTINGS_UPDATED 消息处理"
        sw_path = os.path.join(self._ext_root(), "src", "background", "settings-handler.js")
        assert os.path.exists(sw_path), "缺少 settings-handler.js 模块"
        with open(sw_path, encoding="utf-8") as f:
            handler_content = f.read()
        assert "handleSettingsMessage" in handler_content, "缺少 handleSettingsMessage 入口"
        assert "GET_SETTINGS" in handler_content, "settings-handler 缺少 GET_SETTINGS 消息类型"


class TestLocalBackendFiles:
    """Local Backend 文件完整性测试"""

    def test_main_app_exists(self):
        """测试主应用文件存在"""
        main_path = os.path.join(os.path.dirname(__file__), "..", "..", "local-backend", "app", "main.py")

        assert os.path.exists(main_path), "main.py 不存在"

    def test_docker_config_exists(self):
        """测试 Docker 配置存在"""
        dockerfile_path = os.path.join(os.path.dirname(__file__), "..", "..", "local-backend", "Dockerfile")

        compose_path = os.path.join(os.path.dirname(__file__), "..", "..", "local-backend", "docker-compose.yml")

        assert os.path.exists(dockerfile_path), "Dockerfile 不存在"
        assert os.path.exists(compose_path), "docker-compose.yml 不存在"


class TestProjectStructure:
    """项目结构测试（新架构: chrome-extension/）"""

    def test_required_directories(self):
        """测试必要目录存在"""
        base_path = os.path.join(os.path.dirname(__file__), "..", "..")

        required_dirs = [
            "chrome-extension/src/content",
            "chrome-extension/src/background",
            "chrome-extension/src/platforms",
            "chrome-extension/src/utils",
            "chrome-extension/public",
            "ai_collab/pack",
            "local-backend/app",
            "local-backend/app/api",
            "packs/examples",
        ]

        for dir_path in required_dirs:
            full_path = os.path.join(base_path, dir_path)
            assert os.path.exists(full_path), f"目录不存在: {dir_path}"


# 运行测试
if __name__ == "__main__":
    pytest.main([__file__, "-v"])
