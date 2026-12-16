"""云宝生成网页 —— 工作台自建 artifacts 库（#52，port 云宝 ArtifactWebView）。

对某条/多条对话内容一次性调 LLM 生成完整自包含 HTML 网页，存工作台**自己的**
数据目录（`get_storage_dir()/artifacts`，区别于桌宠 ~/.ctyunpet），回写博物馆。

- ``build_prompt`` / ``extract_html`` 1:1 port 云宝 ArtifactWebView.buildPrompt/extractHTML
- ``generate_artifact`` 走 ``LLMProviderRouter.complete``（工作台当前模型）
- 路径前缀 ``wsartifacts/`` 与桌宠 ``artifacts/`` 区分，media/delete 按前缀分流
"""

from __future__ import annotations

import json
import re
import threading
import time
import uuid
from datetime import datetime
from functools import wraps
from pathlib import Path
from typing import Any, Callable, Iterable, ParamSpec, TypeVar

from pydantic import TypeAdapter

from src.task_notes import (
    TaskNoteCollection, TaskNoteCollectRequest, TaskNoteError,
    TaskNoteExperienceUsePointer,
    normalize_task_note_materials, task_note_material_markdown, utc_now,
)

_artifact_lock = threading.RLock()
_collect_request = TypeAdapter(TaskNoteCollectRequest)
_P = ParamSpec("_P")
_R = TypeVar("_R")


def _serialized(operation: Callable[_P, _R]) -> Callable[_P, _R]:
    """All original index/room read-modify-writes share one short critical section."""
    @wraps(operation)
    def locked(*args: _P.args, **kwargs: _P.kwargs) -> _R:
        with _artifact_lock:
            return operation(*args, **kwargs)
    return locked


def ws_artifacts_dir() -> Path:
    from src.storage_helper import get_storage_dir

    directory = get_storage_dir() / "artifacts"
    directory.mkdir(parents=True, exist_ok=True)
    return directory


def _index_path() -> Path:
    return ws_artifacts_dir() / "index.json"


def _load_index() -> list[dict[str, Any]]:
    path = _index_path()
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise TaskNoteError("STORAGE_FAILED", "博物馆索引无法读取，原文件已保留", 503) from exc
    if not isinstance(data, list):
        raise TaskNoteError("STORAGE_FAILED", "博物馆索引格式无效，原文件已保留", 503)
    return data


def _save_index(entries: list[dict[str, Any]]) -> None:
    tmp = _index_path().with_suffix(".json.tmp")
    tmp.write_text(json.dumps(entries, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(_index_path())


# ── 提示词 + 抽取（1:1 云宝 ArtifactWebView；风格段可插拔）──────────────────

#: 网页风格库（#52 用户要求：生成前先选风格；后续加风格 = 在此加一条 + 前端 ARTIFACT_STYLES 加一卡）
ARTIFACT_STYLES: dict[str, str] = {
    "elegant-light": (
        "- 现代高级的视觉语言：克制的配色、卡片化分区、清晰的视觉层级；顶部做一个有质感的标题区（主题 + 日期/副标题）。\n"
        "- 响应式布局，在窗口里看着舒服；优先做精致的浅色风格。"
    ),
}

_DEFAULT_STYLE = "elegant-light"


def build_prompt(title: str, markdown: str, style: str = _DEFAULT_STYLE) -> str:
    """让 AI 产出完整、自包含、可直接渲染的精美 HTML（port 云宝 buildPrompt；风格段按选择注入）。"""
    style_lines = ARTIFACT_STYLES.get(style, ARTIFACT_STYLES[_DEFAULT_STYLE])
    return f"""你是一名顶尖的网页设计师 + 资深前端工程师。请把下面这份文档内容，设计成一个**精美、现代、可直接在浏览器打开**的单文件 HTML 网页。

## 设计要求
- 输出一个**完整、自包含**的 HTML 文档（从 <!DOCTYPE html> 到 </html>），不依赖任何本地文件。
- 可以引入 Tailwind CSS CDN（必须写成 <script defer src="https://cdn.tailwindcss.com"></script>，不得用同步阻塞脚本）来获得精致排版；但**关键排版必须同时写一份内联 CSS 兜底**，确保即使 CDN 没加载成功，页面依然清晰好看、不塌。
- 中文正文用优雅的无衬线字体栈（如 system-ui, "PingFang SC", "Microsoft YaHei", sans-serif），行距舒展、留白充足。
{style_lines}
- 内容里若有要点 / 决策 / 待办 / 数据 / 时间线，用合适的视觉组件呈现（卡片、标签 chips、时间线、表格等），不要干巴巴堆文字。
- **只能重新组织和美化已有内容，绝不编造文档里没有的事实**。

## 输出格式（重要）
- **只输出 HTML 代码本身**，不要任何解释、不要说明文字、不要寒暄。
- 可以用 ```html 代码块包裹。

## 网页主题
{title.strip() or "（未命名）"}

## 文档内容（Markdown）
{markdown}
"""


def build_revision_prompt(
    title: str,
    html: str,
    feedback: str,
    style: str = _DEFAULT_STYLE,
) -> str:
    """Build a page-revision prompt that preserves unrequested source content."""

    instruction = feedback.strip()
    if not instruction:
        raise ValueError("修改意见不能为空")
    style_lines = ARTIFACT_STYLES.get(style, ARTIFACT_STYLES[_DEFAULT_STYLE])
    return f"""你是一名顶尖的网页设计师 + 资深前端工程师。
请以当前完整 HTML 为基础，根据用户的修改意见输出修改后的完整单文件 HTML。

## 修改约束
- 严格落实用户明确提出的修改。
- 未要求修改的事实、正文和结构尽量保留。
- 绝不编造当前网页中没有的事实。
{style_lines}
- 输出从 <!DOCTYPE html> 到 </html> 的完整、自包含、响应式 HTML。
- 只输出 HTML，不解释修改过程。

## 网页标题
{title}

## 用户修改意见
{instruction}

## 当前完整 HTML
{html}
"""


def extract_html(raw: str) -> str:
    """从 AI 输出里抽出 HTML：剥 ```html 围栏 → 截到 <!DOCTYPE / <html>（port extractHTML）。"""
    text = raw
    fence = re.search(r"```html", text, re.IGNORECASE) or re.search(r"```", text)
    if fence:
        after = text[fence.end():]
        close = after.find("```")
        text = after[:close] if close >= 0 else after
    doc = re.search(r"<!DOCTYPE", text, re.IGNORECASE) or re.search(r"<html", text, re.IGNORECASE)
    if doc:
        text = text[doc.start():]
    return text.strip()


_BLOCKING_TAILWIND_RE = re.compile(
    r'<script(?![^>]*\bdefer\b)([^>]*\bsrc=["\']https://cdn\.tailwindcss\.com'
    r'(?:/[^"\']*)?["\'][^>]*)>',
    re.IGNORECASE,
)
_BODY_RE = re.compile(r"<body\b[^>]*>(.*?)</body\s*>", re.IGNORECASE | re.DOTALL)
_BODY_OPEN_RE = re.compile(r"<body\b[^>]*>", re.IGNORECASE)
_BODY_CLOSE_RE = re.compile(r"</body\s*>", re.IGNORECASE)
_HTML_CLOSE_RE = re.compile(r"</html\s*>", re.IGNORECASE)
_VISIBLE_MEDIA_RE = re.compile(
    r"<(?:img|svg|canvas|video|iframe)\b",
    re.IGNORECASE,
)


def validate_generated_html(html: str) -> None:
    """Reject truncated model output before it can become a blank museum item."""

    body = _BODY_RE.search(html)
    if body is None or _HTML_CLOSE_RE.search(html) is None:
        raise ValueError("AI 返回的网页不完整（正文或结束标签缺失），请重新生成")
    without_non_content = re.sub(
        r"<(?:script|style)\b.*?</(?:script|style)\s*>",
        " ",
        body.group(1),
        flags=re.IGNORECASE | re.DOTALL,
    )
    visible_text = re.sub(r"<[^>]+>", " ", without_non_content)
    if not visible_text.strip() and _VISIBLE_MEDIA_RE.search(body.group(1)) is None:
        raise ValueError("AI 返回的网页没有可见正文，请重新生成")


def _incomplete_legacy_preview() -> str:
    return """<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>藏品内容不完整</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center;
      background: #f7fafc; color: #334155; font-family: system-ui, -apple-system,
      "PingFang SC", sans-serif; }
    main { width: min(520px, calc(100vw - 48px)); padding: 32px; border: 1px solid #dbe5ec;
      border-radius: 18px; background: white; box-shadow: 0 18px 50px rgba(51,65,85,.08); }
    h1 { margin: 0 0 10px; font-size: 20px; color: #1e3a4f; }
    p { margin: 0; line-height: 1.7; font-size: 14px; }
  </style>
</head>
<body data-yunbao-artifact-recovery="incomplete">
  <main>
    <h1>这件藏品的原始网页不完整</h1>
    <p>历史生成过程在正文出现前中断，无法安全恢复。请回到原笔记或对话重新生成网页。</p>
  </main>
</body>
</html>"""


def make_html_embeddable(html: str) -> str:
    """Prevent legacy museum pages from blocking before their body is parsed.

    Older generated artifacts placed Tailwind's CDN script synchronously in
    ``<head>``.  WKWebView can wait a long time for that host, leaving the
    preview completely white even though the local HTML and media endpoint are
    healthy.  ``defer`` keeps document parsing/rendering independent from the
    optional CDN while preserving the script for browsers that can load it.
    """

    repaired = _BLOCKING_TAILWIND_RE.sub(r"<script defer\1>", html)
    if _BODY_OPEN_RE.search(repaired) is None:
        return _incomplete_legacy_preview()
    if _BODY_CLOSE_RE.search(repaired) is None:
        repaired = f"{repaired.rstrip()}\n</body>"
    if _HTML_CLOSE_RE.search(repaired) is None:
        repaired = f"{repaired.rstrip()}\n</html>"
    return repaired


# ── 生成 + 存档 + 列表 + 删除 ────────────────────────────────────────


class ArtifactStreamError(RuntimeError):
    """A bounded stream failure with enough state to prevent duplicate work."""

    def __init__(
        self,
        message: str,
        *,
        partial: bool = False,
        fallback_allowed: bool = False,
    ) -> None:
        super().__init__(message)
        self.partial = partial
        self.fallback_allowed = fallback_allowed


ARTIFACT_STREAM_TOTAL_TIMEOUT_SEC = 540.0


def _consume_openai_sse(
    lines: Iterable[bytes],
    *,
    on_progress: Callable[[int], None] | None = None,
    monotonic: Callable[[], float] = time.monotonic,
    total_timeout_sec: float = ARTIFACT_STREAM_TOTAL_TIMEOUT_SEC,
) -> str:
    """Consume OpenAI-compatible SSE with a total deadline and terminal markers."""

    started_at = monotonic()
    chunks: list[str] = []
    chars = 0
    try:
        for raw_line in lines:
            if monotonic() - started_at > total_timeout_sec:
                raise ArtifactStreamError(
                    f"网页生成超过 {int(total_timeout_sec)} 秒，已停止",
                    partial=bool(chunks),
                    fallback_allowed=False,
                )
            line = raw_line.decode("utf-8", errors="replace").strip()
            if not line.startswith("data:"):
                continue
            payload = line[5:].strip()
            if payload == "[DONE]":
                break
            try:
                choice = json.loads(payload)["choices"][0]
                delta = choice.get("delta", {})
            except (ValueError, KeyError, IndexError, TypeError):
                continue
            piece = delta.get("content")
            if piece:
                text_piece = str(piece)
                chunks.append(text_piece)
                chars += len(text_piece)
                if on_progress is not None:
                    try:
                        on_progress(chars)
                    except Exception:
                        pass
            if choice.get("finish_reason") is not None:
                break
    except ArtifactStreamError:
        raise
    except Exception as exc:
        partial = bool(chunks)
        raise ArtifactStreamError(
            f"网页生成流中断：{exc}",
            partial=partial,
            fallback_allowed=not partial,
        ) from exc

    text = "".join(chunks).strip()
    if not text:
        raise ArtifactStreamError(
            "流式生成未返回正文",
            partial=False,
            fallback_allowed=True,
        )
    return text


def _stream_openai_complete(
    router: Any,
    prompt: str,
    inactivity_timeout_sec: float = 90.0,
    total_timeout_sec: float = ARTIFACT_STREAM_TOTAL_TIMEOUT_SEC,
    on_progress: Any = None,
) -> str:
    """OpenAI 兼容 SSE 流式补全，边收边攒（与聊天同路，借鉴云宝 streamOneShotAsk）。

    为什么必须流式：长内容生成非流式请求可能 1-2 分钟不吐一个字节，
    部分网关会在上游超时后掐成 502 bad gateway（用户实测：聊天流式正常、生成 502）。
    """
    import urllib.request

    spec, api_key = router.resolve_for_model(None)
    base_url = str(spec.base_url or "")
    if "anthropic" in base_url:  # anthropic messages 协议不同，交回退路径
        raise ArtifactStreamError(
            "anthropic provider: use non-streaming fallback",
            partial=False,
            fallback_allowed=True,
        )
    url = f"{base_url.rstrip('/')}/chat/completions"
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    body = {
        "model": spec.api_model,
        "messages": [{"role": "user", "content": prompt}],
        "stream": True,
        "max_tokens": 16384,
    }
    req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=inactivity_timeout_sec) as resp:
            return _consume_openai_sse(
                resp,
                on_progress=on_progress,
                total_timeout_sec=total_timeout_sec,
            )
    except ArtifactStreamError:
        raise
    except Exception as exc:
        raise ArtifactStreamError(
            f"网页生成连接失败：{exc}",
            partial=False,
            fallback_allowed=True,
        ) from exc


def _llm_complete(prompt: str, on_progress: Any = None) -> str:
    """生成用补全：优先流式（防网关 502 + 可回传进度），失败回退一次非流式 router.complete。"""
    from src.models_config import get_router

    router = get_router()
    try:
        return _stream_openai_complete(router, prompt, on_progress=on_progress)
    except ArtifactStreamError as exc:
        if exc.partial or not exc.fallback_allowed:
            raise
        return router.complete(prompt)
    except Exception:  # noqa: BLE001 — 建连前的协议/假路由错误允许单次回退
        return router.complete(prompt)


def generate_artifact(
    title: str,
    markdown: str,
    mode: str = "chat",
    style: str = _DEFAULT_STYLE,
    on_progress: Any = None,
) -> dict[str, Any]:
    """一次性生成网页并落盘 + 写索引。返回博物馆卡形状。on_progress(chars) 回传流式进度。"""
    prompt = build_prompt(title, markdown, style)
    raw = _llm_complete(prompt, on_progress=on_progress)
    return persist_generated_artifact(
        title=title,
        html=extract_html(raw),
        mode=mode,
    )


@_serialized
def persist_generated_artifact(
    *,
    title: str,
    html: str,
    mode: str,
    room: str = "",
) -> dict[str, Any]:
    """Validate and atomically index a newly generated independent artifact."""

    validate_generated_html(html)
    entries = _load_index()
    ready_html = make_html_embeddable(html)
    art_id = uuid.uuid4().hex
    file_name = f"artifact-{art_id}.html"
    target = ws_artifacts_dir() / file_name
    target.write_text(ready_html, encoding="utf-8")

    created_at = datetime.now().strftime("%Y-%m-%dT%H:%M:%S")
    friendly = title.strip() or "AI 网页"
    entry = {
        "id": art_id,
        "title": friendly,
        "fileName": file_name,
        "createdAt": created_at,
        "modeRaw": mode,
    }
    if room:
        entry["room"] = room
    entries.insert(0, entry)
    try:
        _save_index(entries)
    except Exception:
        target.unlink(missing_ok=True)
        raise

    return {
        "id": art_id,
        "title": friendly,
        "created_at": created_at,
        "mode": mode,
        "path": f"wsartifacts/{file_name}",
        "room": room,
    }


@_serialized
def artifact_entry_for_path(rel_path: str) -> dict[str, Any]:
    """Return the index record for a guarded workspace HTML artifact."""

    target = resolve_ws_artifact(rel_path)
    if target.suffix.lower() != ".html":
        raise ValueError("这件藏品不支持修改后重新生成")
    if not target.is_file():
        raise ValueError("原网页已不存在，无法继续修改")
    for entry in _load_index():
        if isinstance(entry, dict) and str(entry.get("fileName", "")) == target.name:
            return dict(entry)
    raise ValueError("原网页已不存在，无法继续修改")


def revise_artifact(
    rel_path: str,
    feedback: str,
    on_progress: Any = None,
) -> dict[str, Any]:
    """Generate a new independent artifact from an existing page and feedback."""

    entry = artifact_entry_for_path(rel_path)
    source = resolve_ws_artifact(rel_path).read_text(encoding="utf-8")
    title = str(entry.get("title", "")).strip() or "AI 网页"
    raw = _llm_complete(
        build_revision_prompt(title, source, feedback),
        on_progress=on_progress,
    )
    return persist_generated_artifact(
        title=f"{title} · 修改版",
        html=extract_html(raw),
        mode=str(entry.get("modeRaw", "chat")),
        room=str(entry.get("room", "") or ""),
    )


def _experience_card_metadata(entry: dict[str, Any]) -> dict[str, Any]:
    """Describe a saved selection without opening a record or following its sources."""
    stored = entry.get("experience")
    metadata = dict(stored) if isinstance(stored, dict) else {}
    for key in ("when_to_use", "scenario", "excerpt"):
        if not isinstance(metadata.get(key), str):
            metadata.pop(key, None)
    if entry.get("type") != "task-note" or entry.get("content_kind") != "experience":
        return metadata
    if not (metadata.get("when_to_use") or metadata.get("scenario")):
        # Legacy items can share the same default title. Only the text the
        # user originally selected belongs here, never the source document.
        request = entry.get("request")
        selection = request.get("experience") if isinstance(request, dict) else None
        text = selection.get("text") if isinstance(selection, dict) else None
        if isinstance(text, str) and (excerpt := text.strip()):
            metadata["excerpt"] = excerpt[:120] + ("…" if len(excerpt) > 120 else "")
    return metadata


@_serialized
def list_ws_artifacts(
    *, workspace_id: str | None = None, kind: str | None = None,
    unassociated: bool = False, query: str = "", limit: int | None = None, offset: int = 0,
) -> list[dict[str, Any]]:
    """原博物馆元数据列表；固定记录按 ID 读取，不扫描或渲染正文。"""
    directory = ws_artifacts_dir()
    items: list[dict[str, Any]] = []
    needle = query.strip().casefold()
    for entry in _load_index():
        if not isinstance(entry, dict):
            continue
        metadata = _experience_card_metadata(entry)
        if kind == "experience":
            if entry.get("type") != "task-note" or entry.get("content_kind") != "experience":
                continue
            project = entry.get("project")
            if workspace_id and (project or {}).get("workspace_id") != workspace_id:
                continue
            if unassociated and project:
                continue
            use_case = metadata.get("when_to_use") or metadata.get("scenario") or metadata.get("excerpt", "")
            if needle and needle not in f'{entry["title"]} {use_case}'.casefold():
                continue
        if entry.get("type") == "task-note":
            items.append({
                "id": entry["id"], "type": "task-note", "title": entry["title"],
                "created_at": entry["createdAt"], "room": entry.get("room", ""),
                **{key: entry[key] for key in ("project", "content_kind", "revises") if key in entry},
                **({"experience": metadata} if metadata else {}),
            })
            continue
        file_name = str(entry.get("fileName", ""))
        if not file_name or not (directory / file_name).is_file():
            continue
        items.append(
            {
                "id": str(entry.get("id", file_name)),
                "title": str(entry.get("title", "")).strip() or file_name,
                "created_at": str(entry.get("createdAt", "")),
                "mode": str(entry.get("modeRaw", "chat")),
                "path": f"wsartifacts/{file_name}",
                # #79 储藏间：归属房间 id（空=在主馆）；只由用户拖入设定，不自动分类
                "room": str(entry.get("room", "") or ""),
            }
        )
    items.sort(key=lambda item: item["created_at"], reverse=True)
    if kind == "experience":
        seen = set()
        candidates = []
        for item in items:
            reference = (item.get("experience") or {}).get("reference")
            if reference:
                identity = tuple(reference[key] for key in ("run_id", "document_id", "experience_id", "revision"))
                if identity in seen:
                    continue
                seen.add(identity)
            candidates.append(item)
        items = candidates
    return items[offset:offset + limit] if limit is not None else items[offset:]


def resolve_ws_artifact(rel_path: str) -> Path:
    """把 wsartifacts/<file> 解析到工作台 artifacts 目录内（越界即抛）。"""
    from src.yunbao_errors import YunbaoDataError

    root = ws_artifacts_dir().resolve()
    name = rel_path.split("/", 1)[1] if "/" in rel_path else ""
    target = (root / name).resolve()
    if target == root or root in target.parents:
        return target
    raise YunbaoDataError("路径越界：仅允许访问工作台自建网页")


# ---------------------------------------------------------------------------
# #79 储藏间（Image#175 用户设计）：主题目录——**只由用户创建**、藏品**拖入才入间**（不自动
# 分类）、主网格隐藏已入间（拍板三点）。数据留在博物馆域：rooms.json + index 条目 room 字段。
# ---------------------------------------------------------------------------


def _rooms_path() -> Path:
    return ws_artifacts_dir() / "rooms.json"


@_serialized
def list_rooms() -> list[dict[str, Any]]:
    if not _rooms_path().exists():
        return []
    try:
        raw = json.loads(_rooms_path().read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise TaskNoteError("STORAGE_FAILED", "博物馆房间无法读取，原文件已保留", 503) from exc
    if not isinstance(raw, list):
        raise TaskNoteError("STORAGE_FAILED", "博物馆房间格式无效，原文件已保留", 503)
    return [room for room in raw if isinstance(room, dict) and room.get("id")]


def _save_rooms(rooms: list[dict[str, Any]]) -> None:
    path = _rooms_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")  # 原子写（与 index 同纪律）
    tmp.write_text(json.dumps(rooms, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


@_serialized
def create_room(name: str) -> dict[str, Any] | None:
    clean = str(name or "").strip()[:30]
    if not clean:
        return None
    rooms = list_rooms()
    if any(r.get("name") == clean for r in rooms):
        return next(r for r in rooms if r.get("name") == clean)  # 同名幂等返回已有
    room = {
        "id": f"room_{uuid.uuid4().hex[:8]}",
        "name": clean,
        "createdAt": datetime.now().strftime("%Y-%m-%dT%H:%M:%S"),
    }
    rooms.append(room)
    _save_rooms(rooms)
    return room


@_serialized
def rename_room(room_id: str, name: str) -> bool:
    clean = str(name or "").strip()[:30]
    if not clean:
        return False
    rooms = list_rooms()
    hit = False
    for r in rooms:
        if r.get("id") == room_id:
            r["name"] = clean
            hit = True
    if hit:
        _save_rooms(rooms)
    return hit


@_serialized
def delete_room(room_id: str) -> bool:
    """删房间：里面的藏品**退回主馆**（清 room 字段），不删藏品本身。"""
    rooms = [r for r in list_rooms() if r.get("id") != room_id]
    entries = _load_index()
    updated = [
        {**entry, "room": ""}
        if isinstance(entry, dict) and entry.get("room") == room_id else entry
        for entry in entries
    ]
    if updated != entries:
        _save_index(updated)
    try:
        _save_rooms(rooms)
    except OSError:
        if updated != entries:
            _save_index(entries)
        raise
    return True


def _artifact_file(entry: dict[str, Any]) -> Path:
    """Resolve an indexed object's own file, never a client-provided basename."""
    if entry.get("type") == "task-note":
        filename = entry.get("dataFileName")
        if filename != f'task-note-{entry["id"]}.json':
            raise TaskNoteError("STORAGE_FAILED", "收藏文件索引无效", 503)
    elif entry.get("type") in (None, "html"):
        filename = entry.get("fileName")
        if not isinstance(filename, str) or Path(filename).suffix.lower() != ".html":
            raise TaskNoteError("STORAGE_FAILED", "网页文件索引无效", 503)
    else:
        raise TaskNoteError("INVALID_INPUT", "此藏品类型暂不支持该操作")
    root = ws_artifacts_dir().resolve()
    if not isinstance(filename, str) or Path(filename).name != filename:
        raise TaskNoteError("STORAGE_FAILED", "藏品文件路径无效", 503)
    path = root / filename
    if path.resolve() != path:
        raise TaskNoteError("STORAGE_FAILED", "藏品文件路径不匹配", 503)
    return path


def _selected_artifact(
    entries: list[dict[str, Any]], rel_path: str | None, artifact_id: str | None,
) -> dict[str, Any] | None:
    if (rel_path is None) == (artifact_id is None):
        raise TaskNoteError("INVALID_INPUT", "必须且只能选择一种藏品标识")
    if artifact_id is not None:
        entry = next((e for e in entries if isinstance(e, dict) and e.get("id") == artifact_id), None)
        if entry is None:
            raise TaskNoteError("SOURCE_NOT_FOUND", "藏品不存在", 404)
        if not _artifact_file(entry).is_file():
            raise TaskNoteError("SOURCE_NOT_FOUND", "藏品文件不存在，索引已保留", 404)
        return entry
    target = resolve_ws_artifact(rel_path)
    if any(isinstance(e, dict) and e.get("dataFileName") == target.name for e in entries):
        raise TaskNoteError("INVALID_INPUT", "任务记录藏品需要通过藏品 ID 操作")
    if (
        rel_path != f"wsartifacts/{target.name}"
        or target.parent != ws_artifacts_dir().resolve()
        or target.suffix.lower() != ".html"
    ):
        return None
    return next((e for e in entries if isinstance(e, dict)
                 and e.get("fileName") == target.name and e.get("type") in (None, "html")), None)


@_serialized
def assign_room(rel_path: str | None, room_id: str, *, artifact_id: str | None = None) -> bool:
    """藏品入间/移出（room_id 空串=退回主馆）。只改索引，文件不动。"""
    entries = _load_index()
    entry = _selected_artifact(entries, rel_path, artifact_id)
    if entry is None:
        return False
    if room_id and not any(r.get("id") == room_id for r in list_rooms()):
        return False
    entry["room"] = room_id
    _save_index(entries)
    return True


@_serialized
def rename_ws_artifact(rel_path: str | None, title: str, *, artifact_id: str | None = None) -> bool:
    """Image#174 藏品重命名：只改索引 title（文件名/URL 不动，已有引用不断）。"""
    entries = _load_index()
    entry = _selected_artifact(entries, rel_path, artifact_id)
    if entry is None:
        return False
    clean = title.strip()[:60]
    if not clean:
        return False
    entry["title"] = clean
    _save_index(entries)
    return True


@_serialized
def delete_ws_artifact(rel_path: str | None, *, artifact_id: str | None = None) -> bool:
    """删工作台自建网页（文件 + 索引条目）。"""
    entries = _load_index()
    entry = _selected_artifact(entries, rel_path, artifact_id)
    if entry is None:
        return False
    target = _artifact_file(entry)
    updated = [e for e in entries if e is not entry]

    def delete_content() -> bool:
        _save_index(updated)
        try:
            target.unlink()
        except OSError:
            _save_index(entries)
            return False
        return True

    if entry.get("type") == "task-note":
        from src.annotation_store import AnnotationStoreError, delete_artifact_with_annotations
        try:
            return delete_artifact_with_annotations(entry["id"], delete_content)
        except (AnnotationStoreError, OSError) as exc:
            raise TaskNoteError("STORAGE_FAILED", str(exc), 503) from exc
    return delete_content()


@_serialized
def artifact_export_content(artifact_id: str) -> tuple[str, bytes]:
    entry = _selected_artifact(_load_index(), None, artifact_id)
    path = _artifact_file(entry)
    if entry.get("type") != "task-note":
        return path.name, path.read_bytes()
    artifact = read_task_note_collection(artifact_id)
    content = artifact.content.model_dump(mode="json")
    markdown = "\n".join([
        f"# {artifact.title}", "", f"收藏 ID：{artifact.id}",
        f"收藏时间：{artifact.created_at}", "",
        *([f"修订自原收藏：{artifact.revises}", ""] if artifact.revises else []),
        "> 固定任务记录快照；不表示已执行或已通过验证。", "",
        task_note_material_markdown(content), "",
    ])
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", artifact.title).strip(" .")[:100] or "任务记录"
    return f"{name}.md", markdown.encode("utf-8")


def _collection_payload(path: Path, artifact_id: str) -> dict[str, Any]:
    try:
        if path.resolve().parent != ws_artifacts_dir().resolve():
            raise ValueError("收藏路径越界")
        payload = json.loads(path.read_text(encoding="utf-8"))
        artifact = TaskNoteCollection.model_validate(payload["artifact"])
        request = _collect_request.validate_python(payload["request"])
        if artifact.id != artifact_id or artifact_id != uuid.uuid5(
            uuid.NAMESPACE_URL, f"yunbao:task-note:{request.request_id}"
        ).hex:
            raise ValueError("收藏标识不匹配")
        if artifact.content.kind != "task_note_snapshot":
            normalize_task_note_materials([artifact.content])
        return payload
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise TaskNoteError("STORAGE_FAILED", "任务记录收藏无法读取，原文件已保留", 503) from exc


@_serialized
def read_task_note_collection(artifact_id: str) -> TaskNoteCollection:
    entry = next((e for e in _load_index() if isinstance(e, dict) and e.get("id") == artifact_id), None)
    if entry is None or entry.get("type") != "task-note":
        raise TaskNoteError("SOURCE_NOT_FOUND", "任务记录收藏不存在", 404)
    filename = entry.get("dataFileName")
    # Only the server-generated basename is legal, including when index data is corrupt.
    if filename != f"task-note-{artifact_id}.json" or Path(filename).name != filename:
        raise TaskNoteError("STORAGE_FAILED", "任务记录收藏路径无效", 503)
    path = ws_artifacts_dir() / filename
    payload = _collection_payload(path, artifact_id)
    try:
        return TaskNoteCollection.model_validate({
            **payload["artifact"], "title": entry["title"], "room": entry.get("room", ""),
        })
    except (ValueError, KeyError, TypeError) as exc:
        raise TaskNoteError("STORAGE_FAILED", "任务记录收藏元数据无效，原文件已保留", 503) from exc


@_serialized
def collection_experience_use_pointers(artifact_id: str, pointer: TaskNoteExperienceUsePointer | None = None) -> list[dict[str, Any]]:
    """Mutable index identities only; the fixed collection file stays untouched."""
    collection = read_task_note_collection(artifact_id)
    if collection.content.kind != "experience" or collection.content.experience.content is None:
        raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "此收藏不是具备具体内容的项目经验", 403)
    entries = _load_index()
    entry = next(entry for entry in entries if entry.get("id") == artifact_id)
    rows = [TaskNoteExperienceUsePointer.model_validate(row).model_dump(mode="json") for row in entry.get("experience_uses", [])]
    if pointer is not None:
        value = pointer.model_dump(mode="json")
        if value not in rows:
            rows.append(value)
            entry["experience_uses"] = rows
            _save_index(entries)
    return rows


def _collection_source_project(body: TaskNoteCollectRequest) -> dict[str, str] | None:
    from src.run_history import get_run_record

    source = body.experience.context if body.kind == "experience" else body
    if source.kind == "collection":
        entry = next((entry for entry in _load_index() if isinstance(entry, dict)
                      and entry.get("type") == "task-note" and entry.get("id") == source.artifact_id), None)
        return (entry or {}).get("project")
    record = get_run_record(source.run_id)
    if not record or not record.get("workspace_id"):
        return None
    return {"workspace_id": record["workspace_id"], "name": record.get("workspace_name") or "关联项目"}


@_serialized
def collect_task_notes(body: TaskNoteCollectRequest) -> tuple[TaskNoteCollection, bool]:
    """Save explicit selection directly; no generation job or live-record mutation."""
    from src import task_notes_store

    body = _collect_request.validate_python(body)
    normalized = body.model_dump(mode="json")
    normalized["title"] = body.title.strip() or "任务记录"
    entries = _load_index()
    artifact_id = uuid.uuid5(uuid.NAMESPACE_URL, f"yunbao:task-note:{body.request_id}").hex
    filename = f"task-note-{artifact_id}.json"
    target = ws_artifacts_dir() / filename
    indexed = next((e for e in entries if isinstance(e, dict) and e.get("id") == artifact_id), None)
    if indexed is not None:
        if indexed.get("request") != normalized:
            raise TaskNoteError("REQUEST_CONFLICT", "同一请求标识对应不同收藏内容", 409)
        return read_task_note_collection(artifact_id), False

    if body.room and not any(r.get("id") == body.room for r in list_rooms()):
        raise TaskNoteError("SOURCE_NOT_FOUND", "收藏房间不存在，请重新选择", 404)
    captured_before = target.exists()
    if captured_before:
        payload = _collection_payload(target, artifact_id)
        if payload["request"] != normalized:
            raise TaskNoteError("REQUEST_CONFLICT", "同一请求标识对应不同收藏内容", 409)
        artifact = TaskNoteCollection.model_validate(payload["artifact"])
    else:
        now = utc_now()
        if body.kind == "experience" and body.revises is not None:
            parent = read_task_note_collection(body.revises)
            experience = body.experience
            if (parent.content.kind != "experience" or parent.content.experience.content is None
                    or experience.content is None or experience.context.kind != "collection"
                    or experience.context.artifact_id != parent.id
                    or not any(ref.key.kind == "artifact" and ref.key.artifact_id == parent.id
                               and ref.key.content_id == parent.content.experience.selection_id
                               for ref in experience.sources)):
                raise TaskNoteError("SOURCE_OUT_OF_SCOPE", "新修订须关联原收藏的具体经验；原收藏仍保留", 403)
        if body.kind in {"entries", "snapshot"}:
            with task_notes_store.record_lock:
                document = task_notes_store.load(body.run_id)
                if document is None or document.id != body.document_id:
                    raise TaskNoteError("SELECTION_CHANGED", "所选任务记录已变化，请重新选择", 409)
                if body.kind == "snapshot":
                    if document.revision != body.revision:
                        raise TaskNoteError("SELECTION_CHANGED", "任务历程已变化，请刷新后重新确认收藏", 409)
                    material = {"kind": "task_note_snapshot", "document": document.model_dump(mode="json")}
                else:
                    by_id = {entry.id: entry for entry in document.entries}
                    if any(item.entry_id not in by_id or by_id[item.entry_id].updated_revision != item.revision for item in body.selected):
                        raise TaskNoteError("SELECTION_CHANGED", "所选事项已变化，请重新选择", 409)
                    material = {"kind": "task_note_selection", "selection": {
                        "selection_id": artifact_id, "selected_at": now,
                        "source": {"kind": "live", "run_id": document.run_id,
                                   "document_id": document.id, "revision": document.revision},
                        "entries": [by_id[item.entry_id].model_dump(mode="json") for item in body.selected],
                    }}
        else:
            material = {"kind": "experience", "experience": body.experience.model_dump(mode="json")}
        content = material if body.kind == "snapshot" else normalize_task_note_materials([material])[0]
        artifact = TaskNoteCollection.model_validate({
            "id": artifact_id, "type": "task-note", "title": normalized["title"],
            "room": body.room, "created_at": now, "content": content,
            "project": _collection_source_project(body),
            **({"revises": body.revises} if body.kind == "experience" and body.revises is not None else {}),
        })
        payload = {"request": normalized, "artifact": artifact.model_dump(mode="json")}

    entry = {"id": artifact_id, "type": "task-note", "dataFileName": filename,
             "title": artifact.title, "room": artifact.room, "createdAt": artifact.created_at,
             "request_id": body.request_id, "request": normalized,
             "content_kind": artifact.content.kind}
    if artifact.project is not None:
        entry["project"] = artifact.project.model_dump(mode="json")
    if artifact.revises is not None:
        entry["revises"] = artifact.revises
    if artifact.content.kind == "experience":
        experience = artifact.content.experience
        entry["experience"] = {
            "selection_id": experience.selection_id,
            **({"reference": experience.reference.model_dump(mode="json")} if experience.reference else {}),
            **({"kind": experience.content.kind, "scenario": experience.content.scenario,
                "when_to_use": experience.content.when_to_use} if experience.content else {}),
        }
    temporary = target.with_suffix(".json.tmp")
    try:
        if not captured_before:
            temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            temporary.replace(target)
        _save_index([entry, *entries])
    except OSError as exc:
        if not captured_before:
            target.unlink(missing_ok=True)
        temporary.unlink(missing_ok=True)
        raise TaskNoteError("STORAGE_FAILED", "收藏未保存，原藏品已保留，请重试", 503) from exc
    return artifact, True
