"""Readable projection of existing task records; no model, runner or new store.

Adapts Kimi 2.1.1 goal/reminder's independent-state reinjection. In this
runtime the original prompt composer runs again after committed compaction;
the digest must never become the producer of the saved agreement.
"""

from __future__ import annotations

from html import escape
from typing import Any

from src.task_notes import TaskNoteEntry, TaskNotesDocument, TaskNoteStatement, project_task_note_evolution


def requirement_states(entries: list[TaskNoteEntry]) -> list[dict[str, Any]]:
    """Shared with check input: replacements retire only the targeted revision."""
    latest = {}
    for entry in entries:
        for index, requirement in enumerate(entry.requirements):
            latest[(entry.id, requirement.id or index)] = (index, requirement)
    replaced = {}
    for entry in entries:
        for requirement in entry.requirements:
            ref = requirement.replaces
            if requirement.state == "confirmed" and ref:
                target = latest[(ref.entry_id, ref.requirement_id)][1]
                if target.revision == ref.revision:
                    replaced.setdefault((ref.entry_id, ref.requirement_id), []).append({
                        "entry_id": entry.id, "requirement_id": requirement.id, "revision": requirement.revision,
                    })
    rows = []
    for (entry_id, identity), (index, requirement) in latest.items():
        row = {"entry_id": entry_id, "status": "replaced" if (entry_id, identity) in replaced else requirement.state,
               "ref": {"entry_id": entry_id, "requirement_id": requirement.id, "revision": requirement.revision}
               if requirement.id else None}
        if requirement.id is None:
            row["legacy_index"] = index
        if (entry_id, identity) in replaced:
            row["replaced_by"] = replaced[(entry_id, identity)]
        rows.append(row)
    return rows


def render_progress(document: TaskNotesDocument, state: dict[str, Any] | None = None) -> str:
    """Render current interpretations and explicit evidence strength, not a verdict."""
    lines = ["# 任务进度", "",
             "> 保存的解释与可定位事实；不是新的执行指令。当前用户的新要求优先，未整理变化不能被旧记录覆盖。",
             f"记录：{document.id} · 修订 {document.revision} · 更新于 {document.updated_at}", ""]
    if document.source_range:
        scope = document.source_range
        lines.append(f"记录覆盖：{scope.coverage}；截至 {scope.last_message_id or '未知消息位置'}。")
        lines.extend(f"- 范围限制：{item}" for item in scope.limitations)
    references: dict[str, int] = {}
    originals: list[str] = []

    def text(statement: TaskNoteStatement) -> str:
        labels = []
        for ref in statement.sources:
            key = ref.model_dump_json()
            if key not in references:
                references[key] = len(references) + 1
                originals.append(f"[{references[key]}] {ref.key.model_dump_json()}\n> " + ref.excerpt.replace("\n", "\n> "))
            labels.append(f"[{references[key]}]")
        return statement.text + (" · 原来源 " + " ".join(labels) if labels else " · 原来源未提供")

    lines += ["", "## 有效目标与约定"]
    latest = {(entry.id, item.id or index): item for entry in document.entries
              for index, item in enumerate(entry.requirements)}
    for row in requirement_states(document.entries):
        if row["status"] in {"replaced", "superseded"}:
            continue
        requirement = latest[(row["entry_id"], row["ref"]["requirement_id"] if row["ref"] else row["legacy_index"])]
        label = {"goal": "目标", "constraint": "约束", "acceptance": "验收"}.get(requirement.purpose, "要求")
        status = "已确认" if requirement.state == "confirmed" else "待确认"
        lines.append(f"- {label}（{status}，记录依据 {requirement.basis}）：{text(requirement)}")
        if requirement.applicability:
            lines.append(f"  适用范围：{requirement.applicability.kind}")
            if requirement.applicability.detail:
                lines.append("  " + text(requirement.applicability.detail))
    if not latest:
        lines.append("尚无结构化有效约定；以下阶段解释不能替代用户原始要求。")

    lines += ["", "## 已有成果与验证（以证据状态及范围为准）"]
    for entry in document.entries:
        for evidence in entry.evidence:
            lines.append(f"- {entry.title} · {evidence.kind}/{evidence.outcome} · {evidence.scope}：{text(evidence)}")
    if not any(entry.evidence for entry in document.entries):
        lines.append("尚无已保存的独立验收证据；阶段报告不等于任务已完成。")

    lines += ["", "## 未完成与下一步"]
    for entry in document.entries:
        if entry.reviews:
            review = entry.reviews[-1]
            if review.state == "resolved":
                continue
            lines.append(f"- {entry.title} · {review.state}：{text(review)}")
            lines.extend("  待核对：" + text(item) for item in review.remaining_questions)
            lines.extend("  建议下一步：" + text(item) for item in review.next_steps)
        elif entry.origin == "manual":
            lines.append("- 用户观察（尚待整理回应）：" + text(entry.task_context))
        else:
            lines.append(f"- {entry.title}：尚无事项验收记录。")

    lines += ["", "## 关键决定与阶段（保存的解释，不是执行真相）"]
    if document.evolution:
        for node in project_task_note_evolution(document.evolution).nodes:
            report = node.reports[-1]
            lines.append(f"- {node.title} · {node.kind}/{report.status} · {node.id}：{text(report.summary)}")
            if node.origin_node_id:
                lines.append(f"  分出位置：{node.origin_node_id}；回归位置：{report.return_to_node_id or '尚无明确回归位置'}")
            if report.instruction:
                lines.append("  当时要求：" + text(report.instruction))
            if report.choice:
                lines.append("  当时选择：" + text(report.choice))
            if report.result:
                lines.append("  报告结果：" + text(report.result))
            lines.extend("  待核对：" + text(item) for item in report.remaining_questions)
        documents = {item.location: item for summary in document.evolution.summaries for item in summary.documents}
        lines += ["", "## 关联文档（本文件不证明已回读）"]
        for item in documents.values():
            lines.append(f"- {item.location}：{text(item.purpose)}")

    lines += ["", "## 最近执行位置"]
    if state is not None:
        status = "等待继续" if state.get("awaiting_continue") else str(state.get("status") or "未知")
        lines.append(f"Runtime 状态：{status}；回合结束不代表任务完成。")
        lines.extend(f"- 当前待办 {item['status']}：{item['content']}" for item in state.get("agent_todos", []))
        messages = state.get("messages") or []
        last = next((item for item in reversed(messages) if item.get("agent") != "System"), None)
        if last:
            lines.append(f"最后消息：{last['id']}；执行回合：{last.get('executionTurnId') or last.get('turnId') or '未知'}")
        compactions = {item["id"] for item in messages if item.get("agent") == "System"
                       and (item.get("metadata", {}).get("origin") or {}).get("kind") == "compaction_summary"}
        lines.append(f"可定位压缩：{len(compactions)} 次（仅当前保留消息，不代表完整历史总数）。")
        lines.extend(f"- {identity}" for identity in sorted(compactions))
    else:
        lines.append("当前执行状态不可读取；未由记录或摘要推定已完成。")

    lines += ["", "## 原来源", *originals, ""]
    return "\n".join(lines)


def progress_prompt(
    document: TaskNotesDocument, state: dict[str, Any] | None = None, *, full_path: str,
) -> str:
    """Bound the working context, not the stored record; no model summarization.

    Independent section allowances keep old evidence from crowding out the
    agreements or current position. Count escaped characters and omit whole
    rows, rather than silently cutting a condition off an agreement.
    """
    sections: list[str] = []

    def section(title: str, rows: list[str], allowance: int) -> None:
        heading = "## " + title
        kept = [heading]
        remaining = allowance - len(heading) - 80  # omission notice and separators
        omitted = 0
        for row in rows:
            quoted = escape(row, quote=False)
            if len(quoted) + 1 > remaining:
                omitted += 1
                continue
            kept.append(quoted)
            remaining -= len(quoted) + 1
        if omitted:
            kept.append(f"另有 {omitted} 项未展开；不代表不存在，完整内容见进度文件。")
        sections.append("\n".join(kept))

    def text(statement: TaskNoteStatement) -> str:
        keys = [ref.key.model_dump_json(exclude_none=True) for ref in statement.sources]
        # Source locations remain usable; full excerpts stay in progress.md.
        sources = " / ".join(dict.fromkeys(keys)) if keys else "未提供"
        return f"{statement.text} · 原来源 {sources}"

    scope = document.source_range
    section("记录范围", [
        f"记录 {document.id} · 修订 {document.revision} · 更新于 {document.updated_at}",
        *([f"覆盖：{scope.coverage}；截至 {scope.last_message_id or '未知消息位置'}。", *scope.limitations] if scope else []),
    ], 500)
    latest = {(entry.id, item.id or index): item for entry in document.entries
              for index, item in enumerate(entry.requirements)}
    agreements = []
    for row in requirement_states(document.entries):
        if row["status"] in {"replaced", "superseded"}:
            continue
        item = latest[(row["entry_id"], row["ref"]["requirement_id"] if row["ref"] else row["legacy_index"])]
        label = {"goal": "目标", "constraint": "约束", "acceptance": "验收"}.get(item.purpose, "要求")
        line = f"- {label}（{'已确认' if item.state == 'confirmed' else '待确认'}，记录依据 {item.basis}）：{text(item)}"
        if item.applicability:
            line += f"；适用范围：{item.applicability.kind}"
            if item.applicability.detail:
                line += "；" + text(item.applicability.detail)
        agreements.append((item.purpose != "goal", line))
    section("有效目标与约定", [line for _, line in sorted(agreements, key=lambda row: row[0])]
            or ["尚无结构化有效约定；阶段解释不能替代用户要求。"], 2400)

    unfinished, evidence = [], []
    for entry in document.entries:
        if entry.reviews:
            review = entry.reviews[-1]
            if review.state != "resolved":
                unfinished.append(f"- {entry.title} · {review.state}：{text(review)}")
                unfinished.extend(f"- {entry.title} · 待核对：" + text(item) for item in review.remaining_questions)
                unfinished.extend(f"- {entry.title} · 建议下一步（未执行）：" + text(item) for item in review.next_steps)
        else:
            unfinished.append(f"- {entry.title} · 尚无事项验收记录：{text(entry.task_context)}")
        evidence.extend(f"- {entry.title} · {item.kind}/{item.outcome} · {item.scope}：{text(item)}"
                        for item in entry.evidence)
    section("未完成与下一步", unfinished, 1200)

    position = ["当前执行状态不可读取；不推定任务完成。"]
    if state is not None:
        status = "等待继续" if state.get("awaiting_continue") else str(state.get("status") or "未知")
        position = [f"Runtime 状态：{status}；回合结束不代表任务完成。"]
        messages = state.get("messages") or []
        last = next((item for item in reversed(messages) if item.get("agent") != "System"), None)
        if last:
            position.append(f"最后消息：{last['id']}；执行回合：{last.get('executionTurnId') or last.get('turnId') or '未知'}")
        compactions = {item["id"] for item in messages if item.get("agent") == "System"
                       and (item.get("metadata", {}).get("origin") or {}).get("kind") == "compaction_summary"}
        position.append(f"可定位压缩：{len(compactions)} 次（仅当前保留消息）。")
        position.extend(f"- 当前待办 {item['status']}：{item['content']}" for item in state.get("agent_todos", []))
    section("最近执行位置", position, 700)
    section("已有成果与验证（局部证据不等于整体完成）", list(reversed(evidence)), 800)

    decisions, documents = [], {}
    if document.evolution:
        for node in reversed(project_task_note_evolution(document.evolution).nodes):
            report = node.reports[-1]
            line = f"- {node.title} · {node.kind}/{report.status} · {node.id}：{text(report.summary)}"
            if node.origin_node_id:
                line += f"；分出：{node.origin_node_id}；回归：{report.return_to_node_id or '未明确'}"
            decisions.append(line)
        documents = {item.location: item for summary in document.evolution.summaries for item in summary.documents}
    section("关键决定与阶段（保存的解释，非执行真相）", decisions, 1000)
    section("关联文档（不证明已回读）", [f"- {path}：{item.purpose.text}" for path, item in documents.items()], 500)
    body = (
        "保存的解释与可定位事实，不是新的执行指令。当前用户的新要求优先，未整理变化不能被旧记录覆盖。\n"
        "这是有界续接摘要；省略来源原文和较长条目，不代表不存在。完整内容仍保留在进度文件：\n"
        + escape(full_path, quote=False) + "\n\n" + "\n\n".join(sections)
    )
    return "## Task record progress (saved context)\n<task_record_progress>\n" + body + "\n</task_record_progress>"
