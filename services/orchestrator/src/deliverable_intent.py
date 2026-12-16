"""Infer deliverable shape from natural-language goals, not file keywords alone."""

from __future__ import annotations

import re
from typing import Literal

DeliverableKind = Literal["html", "image", "video", "code", "answer", "mixed"]
Goal = Literal["search", "summarize", "visualize", "present", "implement", "ask"]

_GOAL_PATTERNS: dict[Goal, re.Pattern[str]] = {
    "search": re.compile(
        r"(搜索|搜一下|查一下|查下|查找|检索|look\s*up|search\s+(for|the)|"
        r"关于.+的介绍|资料|相关信息)",
        re.IGNORECASE,
    ),
    "summarize": re.compile(
        r"(总结|概括|归纳|简介|介绍一下|講講|讲讲|summarize|summary|"
        r"概述|梳理一下)",
        re.IGNORECASE,
    ),
    "visualize": re.compile(
        r"(生成图片|画[一张張]|画个|画一|出图|配图|配一张|海报|插画|封面|"
        r"示意图|视觉|好看的图|一张图|圖像|图像|图片|写真|信息图|資訊圖|"
        r"可视化|視覺化|图表|圖表|infographic|短视频|短片|视频|片头|动画|动图|"
        r"\b(image|picture|photo|poster|illustration|cover|video|clip|animation|"
        r"infographic|chart|diagram)\b|"
        r"(generate|create|make|draw)\s+(an?\s+)?"
        r"(image|picture|photo|poster|video|infographic))",
        re.IGNORECASE,
    ),
    "present": re.compile(
        r"(\bhtml\b|\.html?\b|网页|落地页|站点页|单页|首页|展示页|介绍页|"
        r"介绍站|展示站|打开看|能打开|可浏览|做成页|做成一个页|做个页|"
        r"页面展示|登录页|注册页|登錄頁|註冊頁|登录|登錄|注册|註冊|"
        r"\b(login|signup|sign[-_ ]?up|sign[-_ ]?in|auth)\b|"
        r"\b(web\s*page|webpage|landing\s*page|static\s*site|single[- ]page)\b)",
        re.IGNORECASE,
    ),
    "implement": re.compile(
        r"(写[一段]?代码|写个脚本|实现|函数|pytest|单元测试|"
        r"\b(python|typescript|javascript|rust|go)\b|"
        r"\b(code|script|function|implement|refactor)\b|跑一下测试|写测试)",
        re.IGNORECASE,
    ),
    "ask": re.compile(
        r"(^(什么|什麼|谁|誰|为什么|為什麼|怎么|怎麼|哪|是否|是不是|"
        r"怎么样|怎麼樣)\b|\b(what|who|why|how|which|is)\b|[?？]\s*$)",
        re.IGNORECASE,
    ),
}

_VIDEO_RE = re.compile(
    r"(短视频|短片|视频|片头|动画|\b(video|clip|animation|mp4)\b)",
    re.IGNORECASE,
)

# Describing visuals is not authorization to generate a separate media asset.
# Keep broad goal tags for planning; require an explicit deliverable for media.
_MEDIA_REQUEST_RE = re.compile(
    r"(画[一张張个]|画一|出图|配图|配一张|"
    r"(?:生成|制作|做|绘制|设计).{0,12}(?:图片|图像|海报|插画|封面|信息图|视频|短片|动画)|"
    r"(?:generate|create|make|draw|design)\s+(?:an?\s+)?(?:\w+\s+){0,2}"
    r"(?:image|picture|photo|poster|illustration|cover|video|clip|animation|infographic)\b)",
    re.IGNORECASE,
)


def decompose_user_goals(user_text: str | None) -> frozenset[str]:
    """Split a natural-language request into stable goal tags."""
    text = (user_text or "").strip()
    if not text:
        return frozenset()

    goals: set[str] = set()
    for name, pattern in _GOAL_PATTERNS.items():
        if pattern.search(text):
            goals.add(name)
    if (
        re.search(r"(做|写|生成).{0,8}介绍", text)
        and "present" not in goals
        and "visualize" not in goals
    ):
        goals.add("summarize")
    if not goals:
        goals.add("ask" if len(text) < 40 else "summarize")
    return frozenset(goals)


def classify_deliverable_intent(user_text: str | None) -> DeliverableKind:
    """Map decomposed goals to the primary deliverable kind."""
    goals = decompose_user_goals(user_text)
    text = (user_text or "").strip()
    wants_present = "present" in goals
    wants_visual = "visualize" in goals and bool(_MEDIA_REQUEST_RE.search(text))
    wants_video = wants_visual and bool(_VIDEO_RE.search(text))
    wants_code = "implement" in goals and not wants_present and not wants_visual

    if wants_present and wants_visual:
        return "mixed"
    if wants_present:
        return "html"
    if wants_video:
        return "video"
    if wants_visual:
        return "image"
    if wants_code:
        return "code"
    return "answer"


def wants_browser_preview(user_text: str | None) -> bool:
    return classify_deliverable_intent(user_text) in {"html", "mixed"}


def forbids_html_substitute(user_text: str | None) -> bool:
    return classify_deliverable_intent(user_text) in {
        "image",
        "video",
        "code",
        "answer",
    }


def is_html_deliverable_path(path: str) -> bool:
    return bool(re.search(r"\.html?$", (path or "").strip(), re.IGNORECASE))


def html_deliverable_wrapup_nudge(*, paths: list[str]) -> str:
    listed = (
        ", ".join(path for path in paths if is_html_deliverable_path(path))
        or "the HTML file"
    )
    return (
        "[System reminder — HTML deliverable ready] You already wrote "
        f"{listed}. Yunbao can open it in the system browser for the user. "
        "Now: (1) call `todo_write` to mark remaining todos completed, "
        "(2) give a short final reply with the file path — do NOT call "
        "web_search / web_fetch again, and do not start another large rewrite."
    )


def html_substitute_correction_nudge(
    *,
    paths: list[str],
    user_text: str | None,
) -> str:
    kind = classify_deliverable_intent(user_text)
    listed = (
        ", ".join(path for path in paths if is_html_deliverable_path(path))
        or "an HTML file"
    )
    if kind == "image":
        need = "an image (poster/illustration), not an HTML page"
        tip = (
            "Use `generate_image` with the configured image model, or tell the "
            "user that an image model must be configured. Do not polish HTML as "
            "a substitute."
        )
    elif kind == "video":
        need = "a video, not an HTML page"
        tip = (
            "Use `generate_video` with the configured video model, or report that "
            "one is required. Do not use HTML as a substitute."
        )
    elif kind == "code":
        need = "code/scripts, not an HTML page"
        tip = "Write the requested code files. Do not ship an HTML showcase instead."
    else:
        need = "a text answer or summary, not an HTML page"
        tip = (
            "Answer in Chat from the collected evidence. Do not create HTML unless "
            "the user requested a browsable page or site."
        )
    return (
        f"[System reminder — wrong deliverable] You wrote {listed}, but this turn "
        f"needs {need}. {tip}"
    )


def deliverable_system_reminder(
    user_text: str | None,
    *,
    current_model_kind: str = "chat",
) -> str | None:
    """Create the Prompt Layer that constrains the turn's concrete output."""
    goals = decompose_user_goals(user_text)
    kind = classify_deliverable_intent(user_text)
    if not goals and kind == "answer":
        return None

    parts = [
        "## Deliverable intent (inferred from the user request)",
        f"Decomposed goals: {', '.join(sorted(goals)) or 'ask'}. "
        f"Primary deliverable: **{kind}**.",
    ]
    if kind == "image":
        parts.append(
            "Deliver a real image via `generate_image`. Do not write an HTML/CSS "
            "page as a fake visual. Research notes belong under "
            "`.clutch/artifacts/*.md`, never at the project root."
        )
    elif kind == "video":
        parts.append(
            "Deliver a real video via `generate_video`; do not substitute an HTML page."
        )
    elif kind == "html":
        parts.append(
            "Deliver a browsable HTML page under `.clutch/artifacts/`, not at the "
            "project root. Yunbao may offer to open it in the system browser."
        )
    elif kind == "mixed":
        parts.append(
            "Deliver both the browsable page and the requested visual. Do not skip "
            "the visual by shipping only HTML decoration."
        )
    elif kind == "code":
        parts.append(
            "Deliver code or scripts in the workspace. Do not create an HTML "
            "showcase unless explicitly requested."
        )
    else:
        parts.append(
            "Prefer a concise Chat answer. If notes must be saved, use "
            "`.clutch/artifacts/`; do not create HTML unless a page was requested."
        )

    model_kind = (current_model_kind or "chat").strip().lower()
    if kind in {"image", "video"} and model_kind == "chat":
        parts.append(
            f"The current chat model cannot emit {kind} bytes by itself. Be honest "
            "and use the matching media tool; never fake the result with a webpage."
        )
    return "\n".join(parts)


def allows_html_feature_plan(user_text: str | None) -> bool:
    return classify_deliverable_intent(user_text) in {"html", "mixed"}
