from __future__ import annotations

import errno
import json

import pytest


@pytest.mark.parametrize("tool", ["search", "fetch"])
def test_missing_local_tls_resource_is_not_reported_as_remote_search_failure(
    monkeypatch, tool
):
    import certifi
    from src.web_fetch_util import fetch_url_text
    from src.web_search_util import search_web

    monkeypatch.delenv("SSL_CERT_FILE", raising=False)
    monkeypatch.delenv("SSL_CERT_DIR", raising=False)
    monkeypatch.setattr(certifi, "where", lambda: "/missing-yunbao-runtime/cacert.pem")
    with pytest.raises(ValueError, match="local_network_resource_missing") as error:
        if tool == "search":
            search_web("test")
        else:
            fetch_url_text("https://example.invalid")
    assert "Errno 2" in str(error.value)
    assert "Try web_search" not in str(error.value)


def test_missing_file_error_does_not_get_retried():
    from src.web_fetch_util import _should_retry

    assert not _should_retry(FileNotFoundError(errno.ENOENT, "No such file or directory"))


def test_web_tool_catalog_follows_network_preference(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.builtin_tools import execute_builtin_tool, list_builtin_tools
    from src.preferences_storage import save_allow_network

    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(tmp_path / "preferences"))
    save_allow_network(False)
    assert "web_search" not in {tool["name"] for tool in list_builtin_tools()}
    assert "disabled" in execute_builtin_tool(
        "web_search", {"query": "Yunbao"}
    ).lower()

    save_allow_network(True)
    names = {tool["name"] for tool in list_builtin_tools()}
    assert {"web_search", "web_fetch"} <= names


def test_web_search_and_fetch_return_structured_results(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src import web_fetch_util, web_search_util
    from src.builtin_tools import execute_builtin_tool
    from src.preferences_storage import save_allow_network

    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(tmp_path / "preferences"))
    save_allow_network(True)

    sample_html = """
    <a class="result__a" href="https://example.com/a">Alpha</a>
    <a class="result__snippet">Snippet A</a>
    """

    class _SearchResponse:
        text = sample_html

        def raise_for_status(self) -> None:
            return None

    class _SearchClient:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def get(self, *args, **kwargs):
            return _SearchResponse()

    monkeypatch.setattr(web_search_util.httpx, "Client", lambda **kwargs: _SearchClient())
    search = json.loads(execute_builtin_tool("web_search", {"query": "alpha"}))
    assert search["result_count"] == 1
    assert search["results"][0]["url"] == "https://example.com/a"

    class _FetchResponse:
        status_code = 200
        headers = {"content-type": "text/html; charset=utf-8"}
        content = b"<html><body><h1>Yunbao</h1><script>bad()</script></body></html>"
        url = "https://example.com/a"

    class _FetchClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def get(self, *args, **kwargs):
            return _FetchResponse()

    monkeypatch.setattr(web_fetch_util.httpx, "Client", _FetchClient)
    fetched = json.loads(
        execute_builtin_tool("web_fetch", {"url": "https://example.com/a"})
    )
    assert fetched["status"] == 200
    assert "Yunbao" in fetched["text"]
    assert "bad()" not in fetched["text"]


def test_web_fetch_redirects_search_result_urls_to_search(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.builtin_tools import execute_builtin_tool
    from src.preferences_storage import save_allow_network

    monkeypatch.setenv("CLUTCH_PREFERENCES_DIR", str(tmp_path / "preferences"))
    save_allow_network(True)
    monkeypatch.setattr(
        "src.web_search_util.search_web",
        lambda query, max_results=5: {
            "query": query,
            "provider": "test",
            "results": [],
            "result_count": 0,
        },
    )

    payload = json.loads(
        execute_builtin_tool(
            "web_fetch", {"url": "https://www.google.com/search?q=yunbao"}
        )
    )
    assert payload["redirected_from_web_fetch"] is True
    assert payload["query"] == "yunbao"
