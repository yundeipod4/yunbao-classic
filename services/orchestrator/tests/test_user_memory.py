"""user_memory 阶段④（#30 画像注入）单测：存储/注入/开关/限长/修订更新节流。"""

from __future__ import annotations

import pytest


@pytest.fixture()
def _mem(tmp_path, monkeypatch):
    monkeypatch.setattr("src.storage_helper.get_storage_dir", lambda: tmp_path)
    from src import user_memory

    return user_memory


def test_empty_injection_is_none(_mem):
    assert _mem.injection_text() is None


def test_write_read_roundtrip(_mem):
    _mem.write_user_memory("# 关于用户\n用户在做云宝工作台")
    assert "云宝工作台" in _mem.read_user_memory()


def test_injection_wraps_when_present(_mem):
    _mem.write_user_memory("用户在做 X")
    inj = _mem.injection_text()
    assert inj is not None
    assert "关于这位用户" in inj and "用户在做 X" in inj


def test_disabled_returns_none(_mem):
    _mem.write_user_memory("用户在做 X")
    _mem.set_enabled(False)
    assert _mem.is_enabled() is False
    assert _mem.injection_text() is None


def test_truncate_to_maxchars(_mem):
    _mem.write_user_memory("x" * (_mem.MAX_CHARS + 1000))
    assert len(_mem.read_user_memory()) <= _mem.MAX_CHARS


def test_update_prompt_has_sections_and_guards(_mem):
    prompt = _mem._build_update_prompt("", ["查最便宜的 GPU 开发机"])
    assert "# 关于用户" in prompt
    assert "怎么配合 TA 最好" in prompt
    assert "绝不臆造" in prompt  # 防臆造规则在


def test_update_revises_then_throttles(_mem, monkeypatch):
    calls: list[str] = []

    class _FakeRouter:
        def complete(self, prompt, **kwargs):
            calls.append(prompt)
            return "# 关于用户\n用户在测试画像功能"

    monkeypatch.setattr("src.models_config.get_router", lambda: _FakeRouter())
    _mem.update_from_messages(["帮我查 GPU"])  # 首次 → 更新
    assert len(calls) == 1
    assert "用户在测试画像功能" in _mem.read_user_memory()
    _mem.update_from_messages(["再查 Redis"])  # 节流窗口内 → 不更新
    assert len(calls) == 1


def test_update_skips_when_disabled(_mem, monkeypatch):
    calls: list[str] = []
    monkeypatch.setattr(
        "src.models_config.get_router",
        lambda: type("R", (), {"complete": lambda self, p, **k: calls.append(p) or ""})(),
    )
    _mem.set_enabled(False)
    _mem.update_from_messages(["hi"])
    assert len(calls) == 0
