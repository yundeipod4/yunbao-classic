"""Image model router tests."""

from __future__ import annotations

from unittest.mock import patch

import pytest

from src.image_router import (
    format_image_reply,
    generate_image_for_model,
    is_image_model,
    resolve_image_backend,
    verify_image_model_connection,
)
from src.llm.router import BUILTIN_MODELS, ModelSpec


@pytest.mark.parametrize("backend", ["openai_images", "agnes"])
@pytest.mark.parametrize("failure", [None, "http", "empty", "malformed"])
def test_image_request_measurement_preserves_usage_and_failure_without_context_pollution(
    monkeypatch, backend, failure,
):
    import io
    import json
    import urllib.error
    from src.llm import context_usage as cu
    from src.task_notes_sources import _public_model_requests

    image = {"b64_json": "PRIVATE_IMAGE"}
    payload = {"data": [image], "usage": {
        "input_tokens": 12, "output_tokens": 30, "total_tokens": 42,
        "input_tokens_details": {"text_tokens": 10, "image_tokens": 2},
        "output_tokens_details": {"text_tokens": 0, "image_tokens": 30},
    }}
    if failure == "empty":
        payload["data"] = []
    response = io.BytesIO(b"not-json" if failure == "malformed" else json.dumps(payload).encode())
    sent = []

    def request(req, **kwargs):
        sent.append(json.loads(req.data))
        if failure == "http":
            raise urllib.error.HTTPError(req.full_url, 429, "limited", {}, io.BytesIO(b"limited"))
        return response

    monkeypatch.setattr("urllib.request.urlopen", request)
    spec = ModelSpec(id="image-fixture", name="Image", provider_id="custom", api_model="image-model",
                     base_url="https://fixture.invalid/v1", model_kind="image", image_backend=backend)
    cu.record_context_usage({"usage": {"prompt_tokens": 87}})
    with cu.capture_model_requests(purpose="chat") as measured:
        if failure:
            with pytest.raises(RuntimeError):
                generate_image_for_model(spec, "PRIVATE_PROMPT", api_key="PRIVATE_KEY")
        else:
            assert generate_image_for_model(spec, "PRIVATE_PROMPT", api_key="PRIVATE_KEY") == image
    assert len(measured["requests"]) == 1
    record = measured["requests"][0]
    assert record["provider"] == ("openai_images" if backend == "openai_images" else "agnes_images")
    assert record["status"] == ("failed" if failure else "completed")
    assert len(record["attempts"]) == 1
    attempt = record["attempts"][0]
    assert attempt["transport"] == "json"
    assert attempt["elapsedMs"] >= 0
    assert attempt["status"] == ("failed" if failure in {"http", "malformed"} else "completed")
    if failure == "http":
        assert attempt["httpStatus"] == 429
    elif failure is None or failure == "empty":
        assert attempt["usage"] == {"format": "openai_images", "inputTokens": 12, "outputTokens": 30,
            "inputTextTokens": 10, "inputImageTokens": 2, "outputTextTokens": 0, "outputImageTokens": 30}
    assert _public_model_requests(measured) == measured
    assert "PRIVATE" not in str(measured)
    assert "yunbao" not in str(sent)
    assert cu.take_context_tokens() == 87


@pytest.mark.parametrize("usage,expected", [
    (None, None), ({}, None), ({"total_tokens": 99}, None),
    ({"input_tokens": 0, "output_tokens": 0}, {"format": "openai_images", "inputTokens": 0, "outputTokens": 0}),
    ({"input_tokens": True, "output_tokens": -1}, None),
    ({"input_tokens_details": {"text_tokens": 3, "image_tokens": -1}},
     {"format": "openai_images", "inputTextTokens": 3}),
])
def test_image_usage_is_explicit_not_anthropic_or_estimated(usage, expected):
    from src.llm.context_usage import normalize_image_request_usage

    assert normalize_image_request_usage({"usage": usage}) == expected


def test_cancelled_capture_rejects_late_image_usage(monkeypatch):
    import contextvars
    import io
    import json
    import threading
    from concurrent.futures import ThreadPoolExecutor
    from copy import deepcopy
    from src.llm.context_usage import capture_model_requests

    ready, release = threading.Event(), threading.Event()
    def request(*args, **kwargs):
        ready.set()
        assert release.wait(5)
        return io.BytesIO(json.dumps({"data": [{"b64_json": "AA=="}],
                                     "usage": {"input_tokens": 999}}).encode())

    monkeypatch.setattr("urllib.request.urlopen", request)
    with ThreadPoolExecutor(max_workers=1) as executor:
        try:
            with capture_model_requests(purpose="chat") as measured:
                context = contextvars.copy_context()
                future = executor.submit(context.run, generate_image_for_model,
                    BUILTIN_MODELS["agnes-image-2.1-flash"], "fixture", api_key="fixture")
                assert ready.wait(5)
            saved = deepcopy(measured)
            assert saved == {"requests": [], "omitted": 0, "incomplete": 1}
        finally:
            release.set()
        future.result(timeout=5)
    assert measured == saved


def test_is_image_model_uses_model_kind() -> None:
    assert is_image_model(BUILTIN_MODELS["agnes-image-2.1-flash"])
    assert not is_image_model(BUILTIN_MODELS["agnes-2.0-flash"])
    assert not is_image_model(BUILTIN_MODELS["deepseek-v4pro"])


def test_resolve_image_backend_explicit() -> None:
    spec = ModelSpec(
        id="custom-img",
        name="Custom Image",
        provider_id="openai",
        api_model="dall-e-3",
        base_url="https://api.openai.com/v1",
        model_kind="image",
        image_backend="openai_images",
    )
    assert resolve_image_backend(spec) == "openai_images"


def test_resolve_image_backend_infers_agnes() -> None:
    assert resolve_image_backend(BUILTIN_MODELS["agnes-image-2.1-flash"]) == "agnes"


def test_resolve_image_backend_defaults_to_openai_images() -> None:
    spec = ModelSpec(
        id="dall-e-3",
        name="DALL-E 3",
        provider_id="openai",
        api_model="dall-e-3",
        base_url="https://api.openai.com/v1",
        model_kind="image",
    )
    assert resolve_image_backend(spec) == "openai_images"


def test_generate_image_for_model_dispatches_backend() -> None:
    spec = ModelSpec(
        id="dall-e-3",
        name="DALL-E 3",
        provider_id="openai",
        api_model="dall-e-3",
        base_url="https://api.openai.com/v1",
        model_kind="image",
        image_backend="openai_images",
    )
    captured: dict[str, str] = {}

    def fake_generator(*_args, **kwargs):
        captured.update(kwargs)
        return {"b64_json": "abc123"}

    with patch("src.image_router._generator_for", return_value=fake_generator):
        result = generate_image_for_model(spec, "a white dog", api_key="sk-test")
    assert result["b64_json"] == "abc123"
    assert captured["response_format"] == "b64_json"


def test_format_image_reply_url() -> None:
    text = format_image_reply({"url": "https://example.com/dog.png"})
    assert "https://example.com/dog.png" in text


def test_format_image_reply_prefers_b64_for_tauri_csp() -> None:
    text = format_image_reply(
        {"url": "https://example.com/dog.png", "b64_json": "abc123"}
    )
    assert "data:image/png;base64,abc123" in text
    assert "example.com" not in text


def test_ensure_inline_image_fetches_url_when_b64_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    from src.image_router import _ensure_inline_image

    class FakeResp:
        headers = {"Content-Type": "image/png"}

        def read(self) -> bytes:
            return b"\x89PNG"

        def __enter__(self) -> "FakeResp":
            return self

        def __exit__(self, *_args: object) -> bool:
            return False

    monkeypatch.setattr("urllib.request.urlopen", lambda *_a, **_k: FakeResp())
    out = _ensure_inline_image({"url": "https://cdn.example.com/out.png"})
    assert out["b64_json"].startswith("data:image/png;base64,")


def test_verify_image_model_connection_agnes() -> None:
    with patch(
        "src.image_router._verifier_for",
        return_value=lambda **_kwargs: None,
    ):
        verify_image_model_connection(
            BUILTIN_MODELS["agnes-image-2.1-flash"],
            api_key="sk-test",
        )
