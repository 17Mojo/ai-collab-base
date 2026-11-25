# 通识生成引擎 - v1.2
# ai_collab/engines/consensus_engine.py

"""
通识生成引擎
核心功能：多AI并发查询 + 共识提取

集成模式：
- MOCK: 仅使用模拟响应
- FALLBACK: 优先尝试 REAL，失败后回退 MOCK
- REAL: 仅真实链路，失败直接抛错

遥测诚实化（2026-11-05 收口）：
- provider 调用失败/配置缺口（client=None、缺 query 方法）一律如实抛错，
  由 _query_multiple_ais_real 过滤——**禁止**用 mock 填充冒充成功
  （历史上存在 "[X REAL] …真实观点" 假文本 + mode="real" 的误导性遥测）；
- 结果携带 failed_providers 显式降级清单（mode="real" 且 sources 均为真产出）。

v1.2 新增:
- 可插拔 provider 架构
- 超时控制
- 失败回退
- 结果归一化
"""

from __future__ import annotations

import asyncio
import logging
import os
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from ..config.integration_flags import IntegrationMode, get_mode


@dataclass
class AIProvider:
    """AI Provider 配置"""

    name: str
    client: Any | None = None
    timeout: float = 30.0
    max_retries: int = 3
    enabled: bool = True


class ConsensusEngine:
    """通识生成引擎"""

    #: 含这些信号且**极短**的共识，判为 provider 故障串（N165）。
    #: ⚠️ 只在「整篇很短」时才用，不要单独拿去否决长文 —— 那正是 N165。
    ERROR_SIGNALS = ("错误", "不确定", "失败", "超时", "timeout", "error")

    #: 「极短」的上界：兜底文案 18 字，provider 错误串几十字，真实共识数千字。
    SHORT_ERROR_MAX_CHARS = 200

    def __init__(self):
        # 可插拔 provider 配置
        self.providers: dict[str, AIProvider] = {
            "chatgpt": AIProvider(name="chatgpt", timeout=30.0),
            "claude": AIProvider(name="claude", timeout=30.0),
            "kimi": AIProvider(name="kimi", timeout=30.0),
            "qianwen": AIProvider(name="qianwen", timeout=30.0),
        }
        self.cache: dict[str, dict[str, Any]] = {}
        self._logger = logging.getLogger(__name__)

        self._mode = get_mode("consensus_engine")
        self._mock = self._mode == IntegrationMode.MOCK
        self._mock_reason = f"ConsensusEngine运行在{self._mode.value}模式"

        # 全局超时配置
        self.global_timeout = float(os.getenv("CONSENSUS_GLOBAL_TIMEOUT", "60.0"))

    def register_provider(self, name: str, client: Any, timeout: float = 30.0) -> None:
        """
        注册 AI provider

        Args:
            name: Provider 名称
            client: AI 客户端实例
            timeout: 超时时间(秒)
        """
        self.providers[name] = AIProvider(name=name, client=client, timeout=timeout)
        self._logger.info(f"[Consensus] 注册 provider: {name}")

    def _check_ai_clients_health(self) -> bool:
        """检查真实 AI 客户端可用性"""
        # 检查是否有可用的 provider
        enabled_providers = [p for p in self.providers.values() if p.enabled]
        if not enabled_providers:
            return False

        # 检查环境变量或实际客户端
        return os.getenv("AI_CLIENTS_AVAILABLE", "false").lower() == "true" or any(
            p.client is not None for p in enabled_providers
        )

    async def generate_consensus(self, topic: str) -> dict[str, Any]:
        """生成通识内容。

        并发契约（2026-10-24 固化，见 `tests/unit/test_consensus_engine_concurrency.py`）：

        - `self.cache` 是**实例级、无锁**的普通 dict；
        - 并发请求**同一 topic** 时可能**重复计算**（多个协程同时 cache miss，
          各自算一遍）。幂等性由 dict 的单键赋值语义保证——不会把字典写坏，
          但**不保证只算一次**，也不保证各协程拿到同一份 `timestamp`；
        - 并发请求**不同 topic** 时互不影响（dict 按键隔离）；
        - 命中缓存的重复调用走 cache 路径，不再触发 provider；
        - 单个协程抛异常不影响其它协程（异常由调用方的
          `asyncio.gather(..., return_exceptions=True)` 收集）。

        本方法**没有**加锁，也**不应**在本次改动中顺手加锁——改并发语义
        （加锁 / 去重 / 保证只算一次）属于另一个工单。
        """
        if topic in self.cache:
            return self.cache[topic]

        mode_used = "mock"
        failed_providers: list[str] = []
        if self._mock:
            self._logger.warning(f"[Mock模式] {self._mock_reason}")
            responses = await self._query_multiple_ais_mock(topic)
        else:
            try:
                responses = await self._query_multiple_ais_real(topic)
                mode_used = "real"
                # 降级遥测：失败 provider 显式列出，禁止用假填充掩盖（2026-11-05 收口）
                attempted = [n for n, p in self.providers.items() if p.enabled]
                succeeded = {r.get("provider") for r in responses}
                failed_providers = [n for n in attempted if n not in succeeded]
                if failed_providers:
                    self._logger.warning(f"[Consensus] REAL 部分降级，失败 provider: {failed_providers}")
            except Exception as exc:
                if self._mode == IntegrationMode.FALLBACK:
                    self._logger.warning(f"[Consensus] REAL失败,回退到Mock: {exc}")
                    self._mock = True
                    mode_used = "fallback"
                    responses = await self._query_multiple_ais_mock(topic)
                else:
                    raise

        consensus = self._extract_consensus(responses)
        verified = self._verify_consensus(consensus)

        result = {
            "topic": topic,
            "consensus": verified,
            "sources": responses,
            "timestamp": datetime.now().isoformat(),
            "version": "1.1",
            "mode": mode_used,
            "failed_providers": failed_providers,
        }
        self.cache[topic] = result
        return result

    async def _query_multiple_ais(self, topic: str) -> list[dict[str, Any]]:
        """兼容旧接口，默认走 mock 响应"""
        return await self._query_multiple_ais_mock(topic)

    async def _query_multiple_ais_mock(self, topic: str) -> list[dict[str, Any]]:
        """模拟多 AI 并发查询"""
        await asyncio.sleep(0)
        return [
            {
                "ai": "chatgpt",
                "response": f"[ChatGPT Mock] 关于{topic}的核心观点是...",
                "confidence": 0.9,
            },
            {
                "ai": "claude",
                "response": f"[Claude Mock] {topic}的关键要素包括...",
                "confidence": 0.85,
            },
            {
                "ai": "kimi",
                "response": f"[Kimi Mock] 从{topic}的角度来看...",
                "confidence": 0.88,
            },
        ]

    async def _query_multiple_ais_real(self, topic: str) -> list[dict[str, Any]]:
        """
        真实链路查询（支持超时、失败回退、结果归一）

        Args:
            topic: 查询主题

        Returns:
            AI 响应列表

        Raises:
            ConnectionError: 所有 provider 都不可用
        """
        if not self._check_ai_clients_health():
            raise ConnectionError("AI clients unavailable")

        # 并发查询所有启用的 provider
        tasks = []
        provider_names = []

        for name, provider in self.providers.items():
            if provider.enabled:
                task = self._query_single_provider(topic, provider)
                tasks.append(task)
                provider_names.append(name)

        if not tasks:
            raise ConnectionError("No enabled providers")

        # 使用 asyncio.gather 并发执行,设置全局超时
        try:
            results = await asyncio.wait_for(
                asyncio.gather(*tasks, return_exceptions=True), timeout=self.global_timeout
            )
        except asyncio.TimeoutError:
            self._logger.error(f"[Consensus] 全局超时 ({self.global_timeout}s)")
            raise ConnectionError(f"Consensus query timeout after {self.global_timeout}s")

        # 处理结果,过滤失败和异常
        successful_results = []
        for i, result in enumerate(results):
            provider_name = provider_names[i]
            if isinstance(result, Exception):
                self._logger.warning(f"[Consensus] Provider {provider_name} 失败: {result}")
            elif result is not None and isinstance(result, dict):
                # 归一化结果格式
                normalized = self._normalize_response(result, provider_name)
                successful_results.append(normalized)

        if not successful_results:
            raise ConnectionError("All providers failed")

        self._logger.info(f"[Consensus] 成功获取 {len(successful_results)}/{len(tasks)} 个响应")
        return successful_results

    async def _query_single_provider(self, topic: str, provider: AIProvider) -> dict[str, Any]:
        """
        查询单个 provider (带超时和重试)

        Args:
            topic: 查询主题
            provider: Provider 配置

        Returns:
            AI 响应

        Raises:
            Exception: 查询失败
        """
        for attempt in range(provider.max_retries):
            try:
                # 使用 provider 特定的超时
                result = await asyncio.wait_for(self._call_provider_api(topic, provider), timeout=provider.timeout)
                return result
            except asyncio.TimeoutError:
                self._logger.warning(
                    f"[Consensus] Provider {provider.name} 超时 (attempt {attempt + 1}/{provider.max_retries})"
                )
                if attempt == provider.max_retries - 1:
                    raise
            except Exception as e:
                self._logger.warning(
                    f"[Consensus] Provider {provider.name} 失败: {e} (attempt {attempt + 1}/{provider.max_retries})"
                )
                if attempt == provider.max_retries - 1:
                    raise

        raise ConnectionError(f"Provider {provider.name} failed after {provider.max_retries} retries")

    async def _call_provider_api(self, topic: str, provider: AIProvider) -> dict[str, Any]:
        """
        调用 provider API (支持 async/sync 兼容)

        Args:
            topic: 查询主题
            provider: Provider 配置

        Returns:
            AI 响应

        Raises:
            ConnectionError: Provider 不可用
        """
        # 检查是否有真实的 client
        if provider.client is None:
            # 配置缺口不是可用性：如实抛错，不造假填充（2026-11-05 收口——
            # 此前这里返回 "[X REAL] …真实观点" 假文本冒充成功，是误导性遥测）
            raise ConnectionError(f"Provider {provider.name} 未配置真实 client")

        # 尝试调用真实的 provider client
        try:
            # 检查 client 是否支持 async
            if hasattr(provider.client, "query"):
                # 检查是否是 async 方法
                import inspect

                if inspect.iscoroutinefunction(provider.client.query):
                    # Async 调用
                    result = await provider.client.query(topic)
                else:
                    # Sync 调用 (在 executor 中运行)
                    import asyncio

                    loop = asyncio.get_event_loop()
                    result = await loop.run_in_executor(None, provider.client.query, topic)
                return self._normalize_client_response(result, provider)
            raise ConnectionError(f"Provider {provider.name} client 缺少 query 方法")

        except ConnectionError:
            raise
        except Exception as e:
            self._logger.error(f"[Consensus] Provider {provider.name} client 调用失败: {e}")
            # 失败如实上抛，由 _query_multiple_ais_real 过滤/汇总；
            # 禁止用 mock 填充冒充成功（2026-11-05 收口）
            raise

    def _normalize_client_response(self, response: Any, provider: AIProvider) -> dict[str, Any]:
        """
        归一化 client 响应格式

        Args:
            response: 原始响应
            provider: Provider 配置

        Returns:
            归一化后的响应
        """
        # 如果响应已经是字典格式
        if isinstance(response, dict):
            return {
                "ai": response.get("ai", provider.name),
                "response": response.get("response", str(response)),
                "confidence": response.get("confidence", 0.9),
            }

        # 如果响应是字符串
        if isinstance(response, str):
            return {
                "ai": provider.name,
                "response": response,
                "confidence": 0.9,
            }

        # 其他类型,转换为字符串
        return {
            "ai": provider.name,
            "response": str(response),
            "confidence": 0.9,
        }

    def _normalize_response(self, response: dict[str, Any], provider_name: str) -> dict[str, Any]:
        """
        归一化响应格式

        Args:
            response: 原始响应
            provider_name: Provider 名称

        Returns:
            归一化后的响应
        """
        return {
            "ai": response.get("ai", provider_name),
            "response": response.get("response", ""),
            "confidence": response.get("confidence", 0.0),
            "timestamp": datetime.now().isoformat(),
            "provider": provider_name,
        }

    def _extract_consensus(self, responses: list[dict[str, Any]]) -> str:
        """提取共识内容"""
        return "\n\n".join(response["response"] for response in responses)

    def _verify_consensus(self, consensus: str) -> str:
        """校验共识文本 —— **只否决「整篇就是一句错误信号」的输入**。

        ## 2026-11-25（N165）：旧判据把好内容判成了坏内容

        旧实现是「正文里出现『错误』或『不确定』就整篇作废」：:

            if "错误" in consensus or "不确定" in consensus:
                return "共识内容存在不确定性，需要进一步验证"

        实测（范例二真机重跑，4 站真实回复）：拼接后的共识 **6779 字**，
        因为正文第 353 字有「规格错误」、第 405 字有「所有『不确定』都应在 L2 之前解决」，
        整篇被替换成 18 字兜底 ⇒ 风格注入后成品只剩 73 字模板句。

        **子串命中 ≠ 整篇无效。** 讨论「通病 / 错误 / 不确定性」这类话题，
        正文必然出现这些词 —— 话题本身决定了它。11-22 那轮没触发，是因为
        主题是「雨后空气气味」，不是判据对。

        ## 现在的判据

        - 太短 ⇒ 真的不足，兜底；
        - **极短且含错误信号** ⇒ 认为是 provider 故障串，兜底；
        - 其余一律原样返回 —— 长文里的「错误」是论述内容，不是故障信号。
        """
        if len(consensus) < 50:
            return "共识内容不足，需要更多信息"
        # 兜底只留给「整篇几乎就是一句错误信息」的形态。200 字的界线：
        # 兜底文案本身 18 字，provider 的错误串通常几十字；而真实共识动辄数千字。
        stripped = consensus.strip()
        if len(stripped) < self.SHORT_ERROR_MAX_CHARS and any(
            w in stripped for w in self.ERROR_SIGNALS
        ):
            return "共识内容存在不确定性，需要进一步验证"
        return consensus

    def get_consensus_summary(self, result: dict[str, Any]) -> str:
        """获取通识摘要"""
        summary = f"""
# 通识摘要

**主题**: {result["topic"]}
**时间**: {result["timestamp"]}
**版本**: {result["version"]}
**模式**: {result.get("mode", "unknown")}

## 核心共识

{result["consensus"]}

## 来源

"""
        for source in result["sources"]:
            summary += f"- {source['ai']}: 置信度 {source['confidence']}\n"
        return summary


async def generate_consensus(topic: str) -> dict[str, Any]:
    """生成通识便捷函数"""
    engine = ConsensusEngine()
    return await engine.generate_consensus(topic)


async def test_consensus_engine():
    """手动测试入口"""
    engine = ConsensusEngine()
    result = await engine.generate_consensus("知识付费")
    print(engine.get_consensus_summary(result))


if __name__ == "__main__":
    asyncio.run(test_consensus_engine())
