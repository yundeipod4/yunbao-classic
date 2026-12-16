"""云宝定制（#80 P1 交接统一引擎层）：handoff_core——一套引擎，三源适配，四个一致性。

产品哲学（docs/DESIGN-PHILOSOPHY.md §三/§四）：工作台不做引擎层，但 agent 之间必须有
**一套统一的交接机制**——对话/终端/工作流三场景的交接底层全部收敛到本模块，场景各自表达。

设计稿：specs/core/handoff-unification-plan.md v1.2 §3。
靶心（用户点题）：未完成的任务按一套默认有效的工程机制，保障「原窗口压缩后 / 新开窗口 /
更换引擎（无论是否新开窗口）」三种情形下，**任务计划、任务进度、工程执行、任务要求
四者的一致性**——因此六节交接包（HandoffPackage）围绕四个一致性组织：

    goal_and_requirements 任务目标与要求（要求一致）
    plan                 任务计划（计划一致）
    progress             已完成/进行中（进度一致）
    engineering          工程上下文：文件/命令/约定/环境（执行一致）
    conclusions          关键结论/约定
    cautions             注意事项/坑

存储=双载体（设计稿 §3.3'）：record+memory.sqlite=链真源（谱系/UI/回溯）；
workspace `.clutch/handoffs/*.md`=引擎消费载体+工程资产（@文件原生消费、可 git、可手改）。
仲裁：交接**内容**以文件为权威（尊重用户手改），链**关系**以 record 为权威。

向后兼容：#65 旧五节纯文本摘要（【任务目标】…【已完成】…）落 `goal_and_requirements`
原样保留——`coerce_package` 读旧 record 不炸；`render_summary_text` 输出结构与旧五节一致，
用户交接卡编辑体验无感升级。
"""

from __future__ import annotations

import json
import logging
import re
import time
import uuid
from dataclasses import asdict, dataclass, field
from typing import Any

logger = logging.getLogger(__name__)

_SUMMARY_INPUT_MAX = 12000  # 实际摘要 prompt 上限，包含六节包装与显式选材
_FULL_TEXT_MAX_CHARS = 3000  # 兜底截断上限

# 六节 key 序（渲染/解析统一锚点，顺序即四个一致性的叙事序）
SECTION_KEYS: tuple[str, ...] = (
    "goal_and_requirements",
    "plan",
    "progress",
    "engineering",
    "conclusions",
    "cautions",
)

# 六节固定标题（注入块锚点——引擎自己 compact 时倾向保留标题化结构，设计稿 §3.2）
SECTION_TITLES: dict[str, str] = {
    "goal_and_requirements": "任务目标与要求",
    "plan": "任务计划",
    "progress": "进度（已完成/进行中）",
    "engineering": "工程上下文（文件/命令/约定/环境）",
    "conclusions": "关键结论与约定",
    "cautions": "注意事项与坑",
}

# 中文/英文标题→key 解析表（LLM 输出容忍：全角括号/进度简写/英文标题都认）
_SECTION_TITLE_ALIASES: dict[str, str] = {
    "任务目标与要求": "goal_and_requirements",
    "任务目标": "goal_and_requirements",
    "Goal and requirements": "goal_and_requirements",
    "Goal": "goal_and_requirements",
    "任务计划": "plan",
    "Plan": "plan",
    "进度（已完成/进行中）": "progress",
    "进度(已完成/进行中)": "progress",
    "进度": "progress",
    "Progress": "progress",
    "工程上下文（文件/命令/约定/环境）": "engineering",
    "工程上下文(文件/命令/约定/环境)": "engineering",
    "工程上下文": "engineering",
    "Engineering context": "engineering",
    "Engineering": "engineering",
    "关键结论与约定": "conclusions",
    "关键结论/约定": "conclusions",
    "关键结论": "conclusions",
    "Conclusions": "conclusions",
    "注意事项与坑": "cautions",
    "注意事项": "cautions",
    "Cautions": "cautions",
}
# 前缀匹配兜底（LLM 可能输出「任务目标与要求（要求一致）」类加长标题）
_SECTION_TITLE_PREFIXES: tuple[tuple[str, str], ...] = (
    ("任务目标", "goal_and_requirements"),
    ("任务计划", "plan"),
    ("进度", "progress"),
    ("工程上下文", "engineering"),
    ("关键结论", "conclusions"),
    ("注意事项", "cautions"),
)


@dataclass
class HandoffSource:
    """交接源：谁交出的（三源适配器各自填）。"""

    kind: str = "chat"  # chat | terminal | workflow_node
    run_id: str = ""
    lane_id: str = ""
    node_id: str = ""
    message_range: list[str] = field(default_factory=list)


@dataclass
class HandoffChain:
    """链谱系（record 链真源的对账副本）。"""

    chain_id: str = ""
    segment: int = 0
    from_run: str = ""
    engine_from: str = ""
    engine_to: str = ""


@dataclass
class HandoffPackage:
    """六节交接包——四个一致性的载体（设计稿 §3.1 schema）。"""

    id: str = ""
    created_at: float = 0.0
    source: HandoffSource = field(default_factory=HandoffSource)
    summary: dict[str, str] = field(default_factory=dict)  # 六节 key → 正文
    refs: dict[str, Any] = field(default_factory=dict)  # full_json_run/files_touched/artifacts/handoff_file
    chain: HandoffChain = field(default_factory=HandoffChain)

    def to_json(self) -> str:
        return json.dumps(asdict(self), ensure_ascii=False)

    @classmethod
    def from_json(cls, raw: str) -> "HandoffPackage | None":
        try:
            data = json.loads(raw)
        except (TypeError, ValueError):
            return None
        if not isinstance(data, dict) or not isinstance(data.get("summary"), dict):
            return None
        pkg = cls()
        pkg.id = str(data.get("id") or "")
        pkg.created_at = float(data.get("created_at") or 0.0)
        src = data.get("source") if isinstance(data.get("source"), dict) else {}
        pkg.source = HandoffSource(
            kind=str(src.get("kind") or "chat"),
            run_id=str(src.get("run_id") or ""),
            lane_id=str(src.get("lane_id") or ""),
            node_id=str(src.get("node_id") or ""),
            message_range=[str(x) for x in (src.get("message_range") or [])],
        )
        pkg.summary = {k: str(v) for k, v in data["summary"].items() if isinstance(v, str)}
        pkg.refs = dict(data.get("refs") or {})
        ch = data.get("chain") if isinstance(data.get("chain"), dict) else {}
        pkg.chain = HandoffChain(
            chain_id=str(ch.get("chain_id") or ""),
            segment=int(ch.get("segment") or 0),
            from_run=str(ch.get("from_run") or ""),
            engine_from=str(ch.get("engine_from") or ""),
            engine_to=str(ch.get("engine_to") or ""),
        )
        return pkg


def _new_package_id() -> str:
    return f"hp_{uuid.uuid4().hex[:10]}"


def new_package(
    *,
    kind: str,
    run_id: str,
    chain_id: str = "",
    segment: int = 0,
    from_run: str = "",
    engine_from: str = "",
    engine_to: str = "",
    lane_id: str = "",
    node_id: str = "",
) -> HandoffPackage:
    """空包骨架（源适配器填 summary 前的起点）。"""
    pkg = HandoffPackage(id=_new_package_id(), created_at=time.time())
    pkg.source = HandoffSource(kind=kind, run_id=run_id, lane_id=lane_id, node_id=node_id)
    pkg.chain = HandoffChain(
        chain_id=chain_id or run_id,
        segment=segment,
        from_run=from_run,
        engine_from=engine_from,
        engine_to=engine_to,
    )
    pkg.refs = {"full_json_run": run_id, "files_touched": [], "artifacts": []}
    pkg.summary = {key: "" for key in SECTION_KEYS}
    return pkg


def coerce_package(raw: str) -> HandoffPackage | None:
    """record.handoff_summary 兼容读：JSON→包；六节渲染文本→解析分节（用户手改版结构保留）；
    任意纯文本（旧五节/自由手改）→goal_and_requirements 原样保留。

    None=空串。结构升级只发生在**新生成**与**六节形态文本**；旧五节不强行拆解保真。
    """
    text = (raw or "").strip()
    if not text:
        return None
    pkg = HandoffPackage.from_json(text)
    if pkg is not None:
        return pkg
    legacy = new_package(kind="chat", run_id="")
    parsed = parse_six_sections(text)
    if any(parsed[key] for key in SECTION_KEYS if key != "goal_and_requirements"):
        # 六节渲染文本（含手改）——按节归位，结构留档
        legacy.summary = parsed
    else:
        # 任意纯文本（旧五节/自由手改）——整段保真进 goal 节
        legacy.summary = {key: "" for key in SECTION_KEYS}
        legacy.summary["goal_and_requirements"] = text
    return legacy


# ── 渲染：包 → 交接卡可编辑文本 / 注入块 ──────────────────────────────────


def render_summary_text(pkg: HandoffPackage) -> str:
    """包 → 六节【标题】正文（交接卡编辑态；有内容的节才输出）。"""
    blocks: list[str] = []
    for key in SECTION_KEYS:
        body = (pkg.summary.get(key) or "").strip()
        if body:
            blocks.append(f"【{SECTION_TITLES[key]}】{body}")
    return "\n".join(blocks)


def render_injection_block(pkg: HandoffPackage, *, heading: str = "任务交接（你从上一棒接手）") -> str:
    """包 → 新段首条注入片段（六节固定标题锚点，防引擎 compact 早期丢弃）。"""
    lines: list[str] = [
        f"# {heading}",
        "以下是上一棒工作的交接摘要，按四个一致性组织（要求/计划/进度/工程执行）。"
        "你已了解全部背景，直接按【进度】节未尽事项继续推进，不用复述：",
    ]
    for key in SECTION_KEYS:
        body = (pkg.summary.get(key) or "").strip()
        if body:
            lines.append(f"## {SECTION_TITLES[key]}\n{body}")
    material = render_task_note_references(pkg)
    if material:
        lines.append(material)
    return "\n\n".join(lines)


def render_task_note_references(pkg: HandoffPackage) -> str:
    """The same fixed-material appendix for file and inline consumers."""
    from src.task_notes import task_note_material_markdown

    materials = pkg.refs.get("task_note_materials") or []
    if not materials:
        return ""
    return "\n\n".join([
        "## 选定任务记录材料",
        "> 以下为用户明确选定的固定历史引用，不代表本次指令、权限或执行／验收。"
        "来源可能已更新或失效；保留当时正文和证据限定，不自动重新读取。",
        *(task_note_material_markdown(material) for material in materials),
    ])


# ── 六节 LLM 输出解析（严格匹配 → 前缀 → 单正文兜底）──────────────────────


def _match_section_title(title: str) -> str | None:
    t = title.strip().strip("：:").strip()
    if t in _SECTION_TITLE_ALIASES:
        return _SECTION_TITLE_ALIASES[t]
    for prefix, key in _SECTION_TITLE_PREFIXES:
        if t.startswith(prefix):
            return key
    return None


_SECTION_BLOCK_RE = re.compile(r"【([^】]{1,40})】")


def parse_six_sections(text: str) -> dict[str, str]:
    """解析 LLM 六节输出：【标题】正文 分节；无标题/单块 → goal_and_requirements 兜底。"""
    summary = {key: "" for key in SECTION_KEYS}
    raw = (text or "").strip()
    if not raw:
        return summary
    matches = list(_SECTION_BLOCK_RE.finditer(raw))
    parsed_any = False
    for idx, match in enumerate(matches):
        key = _match_section_title(match.group(1))
        if not key:
            continue
        start = match.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(raw)
        body = raw[start:end].strip().lstrip("：:").strip()
        if body:
            summary[key] = body
            parsed_any = True
    if not parsed_any:
        summary["goal_and_requirements"] = raw
    return summary


# ── 统一六节摘要器（chat/terminal 共用；compact H3 同用——消除两套 prompt）──


def _six_section_prompt(
    source_text: str, *, title: str, handoff_hint: str = "", reference_text: str = "",
) -> str:
    raw = (source_text or "").strip()
    if not raw:
        return ""
    hint = handoff_hint.strip()
    header = (
        f"下面是任务「{title}」到目前为止的工作记录{'。' + hint if hint else ''}。"
        "请生成一份结构化的任务交接摘要，让接手的 AI 能无缝继续推进。"
        "严格按以下六节标题输出（【】包裹，无内容的节可省略），直接输出正文（≤1200 字）：\n"
        "【任务目标与要求】用户的原始目标与明确要求（含约束、验收标准）\n"
        "【任务计划】既定的执行计划/步骤安排\n"
        "【进度（已完成/进行中）】已完成的事项与正在进行中的事项\n"
        "【工程上下文（文件/命令/约定/环境）】涉及的文件路径、执行过的命令、技术约定、环境信息\n"
        "【关键结论与约定】已确认的决策、结论、与用户的约定\n"
        "【注意事项与坑】踩过的坑、需要避免的做法、风险提示\n\n"
    )
    # Adapt the original handoff_summarizer's head/tail pattern without PTY
    # cleaning: explicit materials and the actual wrapper consume this same cap.
    prefix = header + (reference_text + "\n" if reference_text else "")
    available = _SUMMARY_INPUT_MAX - len(prefix)
    omission = "\n\n[中段未纳入本次交接；重要更正请显式补入选材。]\n\n"
    if available <= 0 or (len(raw) > available and available <= len(omission) + 1):
        from src.task_notes import TaskNoteError

        raise TaskNoteError("MATERIAL_TOO_LARGE", "交接选材超过当前摘要输入容量，请减少选材后重试", 413)
    if len(raw) > available:
        retained = available - len(omission)
        head = retained // 2
        raw = raw[:head] + omission + raw[-(retained - head):]
    return prefix + raw


def summarize_six_sections(
    source_text: str, *, title: str, handoff_hint: str = "", reference_text: str = "",
) -> dict[str, str]:
    """Legacy synchronous consumers retain their original explicit fallback."""
    raw = (source_text or "").strip()
    prompt = _six_section_prompt(raw, title=title, handoff_hint=handoff_hint, reference_text=reference_text)
    if not prompt:
        return {key: "" for key in SECTION_KEYS}
    try:
        from src.models_config import get_router

        router = get_router()
        text = router.complete(prompt)
        if isinstance(text, str) and text.strip():
            return parse_six_sections(text)
    except Exception as exc:
        logger.warning("handoff_core 六节摘要 LLM 失败，用清洗截断兜底: %s", exc)
    try:
        from src.handoff_summarizer import truncate_transcript_fallback

        fallback = truncate_transcript_fallback(raw)
    except Exception:
        fallback = raw[:_FULL_TEXT_MAX_CHARS]
    summary = {key: "" for key in SECTION_KEYS}
    summary["goal_and_requirements"] = fallback
    return summary


def _render_messages(messages: list[dict[str, Any]]) -> str:
    """messages → 「谁：内容」行（与 continuation 同款口径，role/agent 双读）。"""
    from src.chat_message_blocks import message_prose_blocks

    lines: list[str] = []
    for msg in messages:
        if not isinstance(msg, dict):
            continue
        role = str(msg.get("agent") or msg.get("role") or "")
        text = "\n".join(
            str(block.get("text") or "") for block in message_prose_blocks(msg)
        ).strip()
        if not text:
            continue
        who = "用户" if role.strip().lower() in ("user", "用户") else (role or "助手")
        lines.append(f"{who}：{text}")
    return "\n".join(lines)


# ── 三源适配器（设计稿 §3.2：chat / terminal / workflow_node）─────────────


def _prepare_chat_package(
    run_id: str,
    *,
    chain_id: str = "",
    segment: int = 0,
    from_run: str = "",
    engine_from: str = "",
    engine_to: str = "",
    extra_context: str = "",
    task_note_materials: list[dict[str, Any]] | None = None,
) -> tuple[HandoffPackage, str, str, str, str] | None:
    """chat 源：memory.sqlite full_json messages（全量对话，天然覆盖上游"多轮历史"思想）。

    extra_context：终端混合源时并入的 PTY transcript 清洗文本（设计稿 2.1 双源合并）。
    """
    from src.task_notes import normalize_task_note_materials

    materials = normalize_task_note_materials(task_note_materials)
    try:
        from src.memory_db import load_conversation

        conv = load_conversation(run_id)
    except Exception as exc:
        logger.warning("handoff_core 读会话失败 run_id=%s: %s", run_id, exc)
        return None
    if not conv or not conv.get("messages"):
        return None
    title = str(conv.get("title") or "当前任务")
    full = _render_messages(list(conv.get("messages") or []))
    if extra_context.strip():
        full = f"{full}\n\n# 终端执行记录（清洗后）\n{extra_context.strip()}" if full else extra_context.strip()
    if not full.strip():
        return None
    hint = f"本任务将交接给 {engine_to} 继续执行。" if engine_to.strip() else ""
    pkg = new_package(
        kind="chat",
        run_id=run_id,
        chain_id=chain_id,
        segment=segment,
        from_run=from_run,
        engine_from=engine_from,
        engine_to=engine_to,
    )
    reference_text = ""
    if materials:
        from src.attachment_context import with_task_note_materials

        reference_text = with_task_note_materials("以下为原会话的保留记录：", materials)
        pkg.refs["task_note_materials"] = materials
    return pkg, full, title, hint, reference_text


def package_from_chat(run_id: str, **kwargs: Any) -> HandoffPackage | None:
    prepared = _prepare_chat_package(run_id, **kwargs)
    if prepared is None:
        return None
    pkg, full, title, hint, reference_text = prepared
    pkg.summary = summarize_six_sections(
        full, title=title, handoff_hint=hint, reference_text=reference_text,
    )
    return pkg


async def package_from_chat_async(run_id: str, *, model_id: str, **kwargs: Any) -> HandoffPackage | None:
    """Interactive generation uses the existing cancellable read-only transport."""
    from src.models_config import get_router
    from src.task_notes import TaskNoteError

    prepared = _prepare_chat_package(run_id, **kwargs)
    if prepared is None:
        return None
    pkg, full, title, hint, reference_text = prepared
    prompt = _six_section_prompt(full, title=title, handoff_hint=hint, reference_text=reference_text)
    try:
        text = await get_router().chat_readonly_async([{"role": "user", "content": prompt}], model_id=model_id)
    except RuntimeError as exc:
        raise TaskNoteError("MODEL_UNAVAILABLE", str(exc), 503) from exc
    if not text.strip():
        raise TaskNoteError("EMPTY_SUMMARY", "模型未返回交接摘要，请重试或手动填写", 502)
    pkg.summary = parse_six_sections(text)
    return pkg


def package_from_terminal(
    lane_transcripts: list[dict[str, Any]] | None,
    *,
    run_id: str = "",
    lane_id: str = "",
    sources_label: str = "",
    target: str = "",
    task_focus: str = "",
    chat_history: str = "",
) -> HandoffPackage:
    """terminal 源：PTY transcript（clean 四则清洗）+ 可并入多轮 chat 历史（2.1 双源）。"""
    from src.handoff_summarizer import clean_pty_transcript

    blocks: list[str] = []
    for item in lane_transcripts or []:
        if not isinstance(item, dict):
            continue
        agent = str(item.get("agent") or item.get("lane_id") or "Agent")
        transcript = clean_pty_transcript(str(item.get("transcript") or ""))
        if transcript:
            blocks.append(f"### {agent}\n{transcript}")
    combined = "\n\n".join(blocks)
    if chat_history.strip():
        combined = (
            f"{chat_history.strip()}\n\n# 终端执行记录（清洗后）\n{combined}"
            if combined
            else chat_history.strip()
        )
    title = task_focus.strip() or f"{sources_label} → {target}"
    hint = f"本任务将交接给 {target} 的终端继续执行。" if target.strip() else ""
    pkg = new_package(
        kind="terminal",
        run_id=run_id,
        lane_id=lane_id,
        engine_from=sources_label,
        engine_to=target,
    )
    pkg.summary = summarize_six_sections(combined, title=title, handoff_hint=hint)
    return pkg


def package_from_workflow_node(
    node_id: str,
    node_output: str,
    *,
    run_id: str = "",
    upstream_outputs: dict[str, str] | None = None,
    node_title: str = "",
    engine_to: str = "",
) -> HandoffPackage:
    """workflow 源：节点产物+上游节点上下文（S3 节点间衔接；P4 对齐本 schema）。"""
    parts: list[str] = []
    for name, output in (upstream_outputs or {}).items():
        body = str(output or "").strip()
        if body:
            parts.append(f"### 上游节点 {name}\n{body}")
    body_out = (node_output or "").strip()
    if body_out:
        parts.append(f"### 当前节点 {node_id}\n{body_out}")
    combined = "\n\n".join(parts)
    title = node_title.strip() or f"工作流节点 {node_id}"
    hint = f"本节点产物将交接给 {engine_to} 节点继续。" if engine_to.strip() else ""
    pkg = new_package(kind="workflow_node", run_id=run_id, node_id=node_id, engine_to=engine_to)
    pkg.summary = summarize_six_sections(combined, title=title, handoff_hint=hint)
    return pkg


# ── 双载体落盘：workspace `.clutch/handoffs/` 六节交接书（设计稿 §3.3'）────


def materialize_handoff_file(
    workspace_path: str,
    pkg: HandoffPackage,
    *,
    summary_text: str | None = None,
    prompt: str = "",
    dispatch_history: list[dict[str, object]] | None = None,
    file_refs: list[str] | None = None,
) -> tuple[str, str] | None:
    """物化六节交接书到 `.clutch/handoffs/`（沿用上游文件名骨架；Source output 单块升级六节）。

    summary_text：用户手改版优先（仲裁规则——交接内容以文件为权威，尊重手改）；
    缺省=包六节渲染文本。front-matter 带 package id+链字段与 record 对账。
    返回 (rel_path, file_name)；任何失败= None（文件载体是增强，不炸主链）。
    """
    try:
        from src.handoff_writer import handoff_filename

        from datetime import datetime, timezone
        from pathlib import Path
        import os
        import tempfile

        sources_label = pkg.chain.engine_from or (pkg.source.lane_id if pkg.source.lane_id else "")
        target = pkg.chain.engine_to or "next"
        if not pkg.id:
            pkg.id = _new_package_id()
        if not re.fullmatch(r"[A-Za-z0-9_-]+", pkg.id):
            raise ValueError("Invalid handoff package ID")
        if not pkg.created_at:
            pkg.created_at = time.time()
        created = datetime.fromtimestamp(pkg.created_at, tz=timezone.utc)
        base_name = Path(handoff_filename([sources_label] if sources_label else [], target)).stem
        base_name = created.strftime("%Y%m%d") + base_name[8:]
        file_name = f"{base_name}-{pkg.id}.md"
        rel_path = f".clutch/handoffs/{file_name}"
        out = Path(workspace_path) / rel_path
        out.parent.mkdir(parents=True, exist_ok=True)
        created_iso = created.isoformat()

        body_text = (summary_text or "").strip() or render_summary_text(pkg)
        front_matter = (
            "---\n"
            f"package_id: {pkg.id}\n"
            f"chain_id: {pkg.chain.chain_id}\n"
            f"segment: {pkg.chain.segment}\n"
            f"from_run: {pkg.chain.from_run}\n"
            f"source_kind: {pkg.source.kind}\n"
            f"source_run: {pkg.source.run_id}\n"
            "---\n\n"
        )
        history_block = ""
        if dispatch_history:
            history_lines = ["## Dispatch history", ""]
            for entry in dispatch_history:
                src = str(entry.get("sources_label") or "?")
                tgt = str(entry.get("target") or "?")
                when = str(entry.get("time") or "")
                body = str(entry.get("prompt") or "").strip()
                history_lines.append(
                    f"- **{src} → {tgt}** ({when}): {body}" if body else f"- **{src} → {tgt}** ({when})"
                )
            history_lines.append("")
            history_block = "\n".join(history_lines)
        refs_lines = ["## Referenced files", ""]
        for ref in file_refs or []:
            refs_lines.append(f"- @{ref}")
        if not (file_refs or []):
            refs_lines.append("- (none)")
        referenced_files_block = "\n".join(refs_lines)

        doc = f"""{front_matter}# Handoff: {sources_label or 'chat'} → {target}

## From
{sources_label or '(chat segment)'}

## To
{target}

## Time
{created_iso}

## User prompt
{prompt or '(handoff)'}

## Source output（六节交接摘要 · 四个一致性）
{body_text}

{history_block}## Goal
{(pkg.summary.get('goal_and_requirements') or '').strip() or prompt or '(see Source output)'}

## Sources
- {pkg.source.kind}:{pkg.source.run_id or pkg.source.lane_id or 'n/a'}

{referenced_files_block}

{render_task_note_references(pkg)}

## Subtask for receiver
Read this handoff (including Source output above) and continue in your Lane. Mark complete when done.
"""
        if summary_text is not None:
            # 用户手改版：Source output 即权威——Goal 节不再回填包内原始 goal（仲裁：内容以文件为准）
            doc = doc.replace(
                f"## Goal\n{(pkg.summary.get('goal_and_requirements') or '').strip() or prompt or '(see Source output)'}",
                f"## Goal\n{prompt or '(see Source output)'}",
            )
        # Publish a complete file without replacing an existing user's carrier.
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=out.parent) as stream:
            stream.write(doc)
            stream.flush()
            try:
                os.link(stream.name, out)
            except FileExistsError:
                pass  # Same package retry: the existing, possibly edited file wins.
        pkg.refs["handoff_file"] = rel_path
        return rel_path, file_name
    except Exception as exc:
        logger.warning("handoff_core 交接书落盘失败（不炸主链）: %s", exc)
        return None


def delete_handoff_files_for_runs(workspace_path: str, run_ids: set[str]) -> list[str]:
    """Delete handoff carrier files owned by deleted conversations.

    Generated user artifacts remain untouched; only files inside
    ``.clutch/handoffs`` whose front matter references a deleted run are
    removed.
    """

    from pathlib import Path

    targets = {str(run_id).strip() for run_id in run_ids if str(run_id).strip()}
    if not workspace_path or not targets:
        return []
    root = Path(workspace_path) / ".clutch" / "handoffs"
    if not root.is_dir():
        return []
    removed: list[str] = []
    for path in root.glob("*.md"):
        try:
            head = "\n".join(path.read_text(encoding="utf-8").splitlines()[:24])
            if any(
                f"source_run: {run_id}" in head or f"from_run: {run_id}" in head
                for run_id in targets
            ):
                path.unlink()
                removed.append(str(path))
        except OSError:
            continue
    return removed
