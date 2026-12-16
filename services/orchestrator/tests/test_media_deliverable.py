"""Image/video intents use configured media models and report missing setup clearly."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from src.media_deliverable import finalize_media_deliverables


@pytest.mark.parametrize("kind, prompt", [("image", "画一张海报"), ("video", "做一个短视频")])
@pytest.mark.parametrize("entry", ["finalizer", "tool"])
@pytest.mark.parametrize("cancel_at", ["before", "response", "error"])
def test_cancelled_media_never_generates_late_or_persists(monkeypatch, kind, prompt, entry, cancel_at):
    from unittest.mock import Mock
    from src.builtin_tools import execute_builtin_tool

    cancelled = cancel_at == "before"
    def check():
        if cancelled:
            raise RuntimeError("original cancellation")

    def generate(*_args, **_kwargs):
        nonlocal cancelled
        cancelled = True
        if cancel_at == "error":
            raise ValueError("provider returned late error")
        return {"url": "https://fixture.invalid/media"}

    generated = Mock(side_effect=generate)
    persisted = Mock(return_value={"local_media_path": f"generated/{kind}s/mock"})
    monkeypatch.setattr(f"src.{kind}_router.resolve_configured_{kind}_model", lambda _r: (SimpleNamespace(id="fixture", name="Fixture"), ""))
    monkeypatch.setattr(f"src.{kind}_router.generate_{kind}_for_model", generated)
    monkeypatch.setattr(f"src.{kind}_router.persist_generated_{kind}", persisted)
    files = []
    with pytest.raises(RuntimeError, match="original cancellation"):
        if entry == "finalizer":
            finalize_media_deliverables(output="partial", user_text=prompt, chat_messages=[],
                                        files_changed=files, logs=[], log_prefix="TEST", check_cancelled=check)
        else:
            execute_builtin_tool(f"generate_{kind}", {"prompt": prompt}, check_cancelled=check)
    assert generated.call_count == (0 if cancel_at == "before" else 1)
    persisted.assert_not_called()
    assert files == []


@pytest.mark.parametrize('entry', ['tool', 'finalizer'])
def test_cancel_during_video_download_prevents_persistence(monkeypatch, tmp_path, entry):
    from src.builtin_tools import execute_builtin_tool
    cancelled = False

    def check():
        if cancelled:
            raise RuntimeError('original cancellation')

    class Response:
        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def read(self, _limit):
            nonlocal cancelled
            cancelled = True
            return b'fixture video bytes'

    monkeypatch.setattr('src.video_router.resolve_configured_video_model', lambda _: (SimpleNamespace(id='fixture', name='Fixture'), ''))
    monkeypatch.setattr('src.video_router.generate_video_for_model', lambda *a, **kw: {'video_url': 'https://fixture.invalid/video'})
    monkeypatch.setattr('src.video_router.urllib.request.urlopen', lambda *a, **kw: Response())
    monkeypatch.setattr('src.workspace.require_workspace', lambda: tmp_path)
    monkeypatch.setattr('src.workspace.resolve_allowed_path', lambda path: tmp_path / path)
    files = []
    with pytest.raises(RuntimeError, match='original cancellation'):
        if entry == 'tool':
            execute_builtin_tool('generate_video', {'prompt': '做一个短视频'}, check_cancelled=check)
        else:
            finalize_media_deliverables(output='partial', user_text='做一个短视频', chat_messages=[],
                files_changed=files, logs=[], log_prefix='TEST', check_cancelled=check)
    assert files == []
    assert list(tmp_path.rglob('*.mp4')) == []


def test_finalize_image_calls_configured_model(monkeypatch) -> None:
    called = {"count": 0}
    monkeypatch.setattr(
        "src.image_router.resolve_configured_image_model",
        lambda _router: (
            SimpleNamespace(
                id="image-test",
                name="Image Test",
                provider_id="test",
            ),
            "sk-test",
        ),
    )
    monkeypatch.setattr(
        "src.image_router.generate_image_for_model",
        lambda spec, prompt, api_key=None, **kwargs: (
            called.__setitem__("count", called["count"] + 1)
            or {"b64_json": "data:image/png;base64,aaa"}
        ),
    )
    monkeypatch.setattr(
        "src.image_router.persist_generated_image",
        lambda result, filename_stem=None: {
            **result,
            "local_media_path": ".clutch/generated/images/x.png",
        },
    )
    monkeypatch.setattr(
        "src.image_router.format_image_reply",
        lambda result: "![img](data:image/png;base64,aaa)",
    )

    files: list[str] = []
    result = finalize_media_deliverables(
        output="调研完成。",
        user_text="搜索 AI Agent 并生成信息图",
        chat_messages=[],
        files_changed=files,
        logs=[],
        log_prefix="TEST",
    )
    assert called["count"] == 1
    assert files == [".clutch/generated/images/x.png"]
    assert "调研完成" in result and "![img]" in result


def test_finalize_media_missing_models_is_explicit(monkeypatch) -> None:
    monkeypatch.setattr(
        "src.image_router.resolve_configured_image_model",
        lambda _router: None,
    )
    image = finalize_media_deliverables(
        output="",
        user_text="画一张海报",
        chat_messages=[],
        files_changed=[],
        logs=[],
        log_prefix="TEST",
    )
    assert "最后一步失败" in image or "Last step failed" in image

    monkeypatch.setattr(
        "src.video_router.resolve_configured_video_model",
        lambda _router: None,
    )
    video = finalize_media_deliverables(
        output="",
        user_text="做一个短视频",
        chat_messages=[],
        files_changed=[],
        logs=[],
        log_prefix="TEST",
    )
    assert "最后一步失败" in video or "Last step failed" in video


def test_media_tools_are_advertised_by_builtin_server() -> None:
    from src.builtin_tools import list_builtin_tools

    names = {tool["name"] for tool in list_builtin_tools()}
    assert {"generate_image", "generate_video"} <= names
