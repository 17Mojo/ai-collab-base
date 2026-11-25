"""
ai_collab/engines/consensus_engine.py 补测
目标: 84% → 95%+
覆盖: _extract_consensus / _verify_consensus / get_consensus_summary /
      模块便捷函数 / _check_ai_clients_health 边界 / retry 失败路径
"""

import pytest

from ai_collab.engines import consensus_engine as ce_mod
from ai_collab.engines.consensus_engine import (
    AIProvider,
    ConsensusEngine,
    generate_consensus,
)


@pytest.fixture
def engine():
    return ConsensusEngine()


# ============================================================
# _check_ai_clients_health 边界
# ============================================================


def test_check_ai_clients_health_returns_false_when_no_enabled_providers(engine):
    """所有 providers enabled=False → 返回 False"""
    for p in engine.providers.values():
        p.enabled = False
    assert engine._check_ai_clients_health() is False


def test_check_ai_clients_health_true_when_client_set(monkeypatch, engine):
    """provider 有 client 时即使环境变量未设也返回 True"""
    for p in engine.providers.values():
        p.enabled = True
        p.client = object()  # 非 None 即可
    monkeypatch.delenv("AI_CLIENTS_AVAILABLE", raising=False)
    assert engine._check_ai_clients_health() is True


# ============================================================
# _extract_consensus
# ============================================================


def test_extract_consensus_joins_responses(engine):
    responses = [
        {"response": "first", "ai": "a", "confidence": 0.9},
        {"response": "second", "ai": "b", "confidence": 0.8},
    ]
    out = engine._extract_consensus(responses)
    assert "first" in out and "second" in out
    assert "\n\n" in out


def test_extract_consensus_empty_returns_empty(engine):
    assert engine._extract_consensus([]) == ""


# ============================================================
# _verify_consensus 三分支
# ============================================================


def test_verify_consensus_short_content(engine):
    """len < 50 → 返回 '共识内容不足'"""
    out = engine._verify_consensus("too short")
    assert "不足" in out


# ⚠️ 2026-11-25（N165）：下面两条原来断言的是「正文含关键词 ⇒ 整篇兜底」，
#    那是把 bug 写成了规格。实测 6779 字真实共识因为正文提到「规格错误」被整篇丢弃，
#    成品只剩 73 字模板。判据现已改为「只否决极短且含错误信号的输入」，
#    所以这两条改成守**新的**契约，并补一条守住「长文不许被关键词否决」。


def test_verify_consensus_short_error_text_is_replaced(engine):
    """短（≥50 字的长度下限之后）+ 含错误信号 ⇒ 认为是 provider 故障串，兜底。

    ⚠️ 样本必须长过 50 字：比 50 还短会先命中「共识内容不足」那条，测不到这一支。
    第一版样本写了 17 字，就是这么被第一条分支接走的。
    """
    text = (
        "请求失败：上游返回错误 500，服务端内部异常，本次未取得任何有效回复。"
        "所有 provider 均调用失败，重试三次后仍然超时，请检查网络或稍后重试。"
    )
    assert 50 <= len(text) < engine.SHORT_ERROR_MAX_CHARS, "样本长度必须落在本分支的可达区间"
    out = engine._verify_consensus(text)
    assert "不确定" in out


def test_verify_consensus_short_uncertainty_text_is_replaced(engine):
    text = (
        "结果不确定：可能是服务端超时，导致本次没有任何一个 provider 返回有效内容。"
        "建议稍后重试，或先检查网络与账号状态，再重新发起一次多平台查询。"
    )
    assert 50 <= len(text) < engine.SHORT_ERROR_MAX_CHARS
    assert "不确定" in engine._verify_consensus(text)


def test_verify_consensus_long_text_with_error_words_is_kept(engine):
    """★ N165 回归锚：长文里出现「错误 / 不确定」是论述内容，不是故障信号。

    这条用真机回执里那段真实文字（6779 字共识的开头），因为造出来的假数据
    很容易不触发旧判据 —— 而这条判据恰恰是被**真实文本**打穿的。
    """
    real = (
        "构建视频工作流的核心目标，是把「创意决策」和「机械执行」彻底分离，让返工只发生在纸面上，"
        "而不发生在时间线上。框架分五层：策略层明确目标受众、平台规则与转化目标，产出《视频策略单》；"
        "脚本层把策略翻译成分镜与口播稿；拍摄层按分镜取素材；剪辑层按节奏表组装；分发层做多尺寸导出与数据回收。"
        "返工高发区集中在策略与脚本之间：目标模糊会导致全片推翻，规格错误会导致素材白拍，无复盘会导致重复踩坑。"
        "核心原则是越上游的层修改成本越低，越下游成本指数级上升，因此所有「不确定」都应在 L2 之前解决。"
        "通病一：开头留不住人，前 3 秒没有给出「为什么值得看」的信息差；"
        "通病二：剪辑节奏断层，画面切换与信息密度不同步；"
        "通病三：工具链割裂，素材与工程文件散落在不同工具里，改一版要重走全流程。"
    )
    assert len(real) > engine.SHORT_ERROR_MAX_CHARS, "样本必须长到足以越过「极短」判据"
    assert "错误" in real and "不确定" in real, "样本必须同时含旧判据的两个关键词"
    assert engine._verify_consensus(real) == real


def test_verify_consensus_clean_returns_input(engine):
    long = "x" * 100
    assert engine._verify_consensus(long) == long


# ============================================================
# get_consensus_summary
# ============================================================


def test_get_consensus_summary_includes_all_sources(engine):
    result = {
        "topic": "AI 协作",
        "timestamp": "2026-09-15T00:00:00",
        "version": "1.0",
        "mode": "consensus",
        "consensus": "核心结论: 多 AI 协同可显著提升效率",
        "sources": [
            {"ai": "claude", "confidence": 0.9},
            {"ai": "gpt", "confidence": 0.8},
        ],
    }
    summary = engine.get_consensus_summary(result)
    assert "AI 协作" in summary
    assert "claude" in summary
    assert "gpt" in summary
    assert "0.9" in summary
    assert "0.8" in summary


def test_get_consensus_summary_no_sources(engine):
    result = {
        "topic": "T",
        "timestamp": "ts",
        "version": "v",
        "consensus": "c",
        "sources": [],
    }
    summary = engine.get_consensus_summary(result)
    assert "T" in summary


# ============================================================
# 模块便捷函数 generate_consensus
# ============================================================


@pytest.mark.asyncio
async def test_module_generate_consensus_function(monkeypatch):
    """generate_consensus(topic) → 走 ConsensusEngine().generate_consensus(topic)"""

    async def fake_generate(self, topic):
        return {"topic": topic, "sources": [], "consensus": "ok", "timestamp": "t", "version": "v"}

    monkeypatch.setattr(ConsensusEngine, "generate_consensus", fake_generate)
    out = await generate_consensus("hello")
    assert out["topic"] == "hello"
    assert out["consensus"] == "ok"


# ============================================================
# _query_single_provider retry 路径
# ============================================================


@pytest.mark.asyncio
async def test_query_single_provider_raises_after_max_retries(engine):
    """_call_provider_api 一直失败 → 重试 max_retries 次后 re-raise 最后一次异常。
    （ConnectionError 分支是死代码：for 循环最后一次失败总会先 raise）"""
    provider = AIProvider(name="test", client=None, max_retries=2)

    async def always_fail(topic, prov):
        raise RuntimeError("boom")

    engine._call_provider_api = always_fail
    with pytest.raises(RuntimeError) as exc_info:
        await engine._query_single_provider("topic", provider)
    assert "boom" in str(exc_info.value)


@pytest.mark.asyncio
async def test_query_single_provider_succeeds_on_retry(engine):
    """前 1 次失败, 第 2 次成功"""
    provider = AIProvider(name="test", client=None, max_retries=3)
    calls = {"n": 0}

    async def flaky(topic, prov):
        calls["n"] += 1
        if calls["n"] < 2:
            raise RuntimeError("transient")
        return {"response": "ok"}

    engine._call_provider_api = flaky
    out = await engine._query_single_provider("t", provider)
    assert out["response"] == "ok"
    assert calls["n"] == 2


# ============================================================
# __main__ 入口防御（避免 import 副作用触发异步执行）
# ============================================================


def test_main_module_reexported():
    """smoke: 模块顶层 import 不抛异常"""
    assert hasattr(ce_mod, "ConsensusEngine")
    assert hasattr(ce_mod, "AIProvider")
