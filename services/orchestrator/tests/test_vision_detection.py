"""云宝对齐 GAP-1：非 Ollama 模型 vision 能力检测（纯文本主模型拦截发图）。"""

from __future__ import annotations

import pytest

from src.adapters.ollama_adapter import model_supports_vision
from src.llm.router import ModelSpec


@pytest.fixture(autouse=True)
def isolate_native_endpoint(monkeypatch):
    monkeypatch.setattr("src.llm.model_request_policy.resolve_anthropic_transport",
                        lambda **kw: (kw["base_url"], kw["api_model"], kw["api_key"]))


def _spec(mid: str, provider: str, api: str) -> ModelSpec:
    return ModelSpec(id=mid, name=mid, provider_id=provider, api_model=api, base_url="http://x")


def test_text_only_models_have_no_vision():
    # DeepSeek 纯文本主模型 → 无 vision（拦截发图，避免晦涩错）
    assert model_supports_vision(_spec("deepseek-v4pro", "deepseek", "deepseek-chat")) is False
    assert model_supports_vision(_spec("ds", "opencode", "deepseek-v4-flash-free")) is False


def test_kimi_moonshot_vision_supported():
    # 2026-07-21 用户实锤（Moonshot 官方文档）：Kimi K2.6+/K3 原生支持视觉理解——
    # kimi/moonshot 移出纯文本拦截表（此前按 GLM 纯文本一刀切锁死）
    assert model_supports_vision(_spec("kimi-k3", "moonshot", "kimi-k3")) is True
    assert model_supports_vision(_spec("kimi", "moonshot", "moonshot-v1-8k")) is None


def test_vision_variants_and_major_providers_have_vision():
    # 视觉变体 → 有 vision（不被纯文本规则误伤）
    assert model_supports_vision(_spec("deepseek-vl", "deepseek", "deepseek-vl-chat")) is True
    # 主力厂商主力模型 → 乐观 True
    assert model_supports_vision(_spec("gpt-4o", "openai", "gpt-4o")) is True
    assert model_supports_vision(_spec("claude", "anthropic", "claude-3-7-sonnet-latest")) is True
    assert model_supports_vision(_spec("gemini", "google", "gemini-2.5-flash")) is True
    # 未知能力不能伪装成支持。
    assert model_supports_vision(_spec("llama-x", "unknown", "llama-x-70b")) is None
    # GLM 家族（#68 docs.bigmodel.cn 查证）：GLM-5 系纯文本，GLM-4.xV 变体才有视觉
    assert model_supports_vision(_spec("glm-5.2", "zhipu", "glm-5.2")) is False
    assert model_supports_vision(_spec("glm-4.6v-flash", "zhipu", "glm-4.6v-flash")) is True


def test_user_capabilities_override_auto_detection():
    # 多模态拍板（2026-07-21）：用户勾选 capabilities 是最高优先级——
    # 勾了图片=GLM-5.2 也放行；没勾图片=kimi-k3 也拦截
    glm_with_image = ModelSpec(
        id="x", name="x", provider_id="zhipu", api_model="glm-5.2",
        base_url="http://x", capabilities=("text", "image"),
    )
    assert model_supports_vision(glm_with_image) is True
    kimi_without_image = ModelSpec(
        id="y", name="y", provider_id="moonshot", api_model="kimi-k3",
        base_url="http://x", capabilities=("text",),
    )
    assert model_supports_vision(kimi_without_image) is False


def test_reasoning_effort_chain() -> None:
    # Image#208：effort 字段链——ModelSpec 持有 + 校验 + GLM 不注入请求体
    from src.llm.router import ModelSpec
    from src.custom_models import _spec_from_entry

    spec = ModelSpec(
        id="k1", name="k1", provider_id="moonshot", api_model="kimi-k3",
        base_url="http://x", reasoning_effort="high",
    )
    assert spec.reasoning_effort == "high"

    built = _spec_from_entry(
        {"name": "k", "api_model": "kimi-k3", "base_url": "http://x", "reasoning_effort": "xhigh"}
    )
    assert built.reasoning_effort == "xhigh"

    import pytest as _pt
    with _pt.raises(ValueError):
        _spec_from_entry(
            {"name": "k", "api_model": "k", "base_url": "http://x", "reasoning_effort": "bogus"}
        )
