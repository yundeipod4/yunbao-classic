"""The record rules must run without a Yunbao model, session root or store."""

import json
import subprocess
import sys
from pathlib import Path

import pytest


def test_merge_works_in_memory_with_host_modules_unavailable():
    # A second application's adapter supplies an authorized capture and its
    # tool classification. Importing Yunbao's runtime or file owners is a bug.
    script = r'''
import importlib.abc
import json
import sys

class NoYunbaoHost(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        allowed = {"src", "src.task_notes", "src.task_notes_merge", "src.task_notes_evidence"}
        if fullname.startswith("src.") and fullname not in allowed:
            raise AssertionError(f"record rules attempted to load host dependency: {fullname}")

sys.meta_path.insert(0, NoYunbaoHost())
from src.task_notes import TaskNoteError, TaskNoteUpdateRequest
from src.task_notes_evidence import CapturedNoteSources
from src.task_notes_merge import merge_note_update

capture = CapturedNoteSources.model_validate({
    "run_id": "external-task", "source_range": {
        "captured_at": "2026-09-27T00:00:00Z", "first_message_id": "m1",
        "last_message_id": "m1", "coverage": "partial", "limitations": ["no historical tool output"],
    }, "sources": [{"key": {"kind": "message", "run_id": "external-task", "message_id": "m1"},
        "text": "Keep the original goal; installation is not verified.",
        "data": {"agent": "User"}, "limitations": []}],
})
statement = {"text": "Installation is not verified", "basis": "inference", "sources": [{
    "key": capture.sources[0].key.model_dump(), "excerpt": "installation is not verified",
}]}
candidate = {"updates": [], "creates": [{"title": "Installation", "task_context": statement}],
    "evolution": {"overview": statement, "mainline": ["goal"], "updates": [], "creates": [{
        "key": "goal", "kind": "goal", "title": "Keep the original goal", "origin_node_id": None,
        "report": {"summary": statement, "instruction": statement, "choice": None, "result": None,
            "status": "awaiting", "evidence_refs": [], "remaining_questions": [statement],
            "return_to_node_id": None},
    }]}}
request = TaskNoteUpdateRequest(request_id="first", document_id=None, expected_revision=0,
                                range=None, entry_ids=None)
before = json.dumps(candidate, sort_keys=True)
document = merge_note_update(None, candidate, capture, request, is_report_tool=lambda name: name == "host_report")
saved = document.model_dump_json()
second_request = request.model_copy(update={"request_id": "second", "document_id": document.id,
                                            "expected_revision": document.revision})
second = merge_note_update(document, {"updates": [], "creates": [], "evolution": {"overview": statement}},
                           capture, second_request, is_report_tool=lambda name: name == "host_report")
assert second.revision == 2
assert len(second.evolution.summaries) == 2
assert second.evolution.nodes == document.evolution.nodes
assert second.entries == document.entries
assert second.source_range.limitations == ["no historical tool output"]
assert second.evolution.nodes[0].reports[-1].status == "awaiting"
assert document.model_dump_json() == saved
assert json.dumps(candidate, sort_keys=True) == before
try:
    merge_note_update(document, candidate, capture, request, is_report_tool=lambda name: False)
except TaskNoteError as exc:
    assert exc.detail["code"] == "DOCUMENT_CHANGED" and exc.status == 409
else:
    raise AssertionError("stale revision accepted")
print(json.dumps({"revision": second.revision, "status": "awaiting", "history": 2}))
'''
    result = subprocess.run(
        [sys.executable, "-c", script], cwd=Path(__file__).parents[1],
        text=True, capture_output=True, check=False,
    )
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {"revision": 2, "status": "awaiting", "history": 2}


@pytest.mark.parametrize("tool,status,expected", [
    ("external_test", "completed", "accepted"),
    ("external_report", "completed", "INVALID_SUMMARY"),
    ("external_test", "failed", "INVALID_SUMMARY"),
])
def test_host_tool_classification_does_not_promote_reports_or_failures(tool, status, expected):
    from src.task_notes import TaskNoteError, TaskNoteUpdateRequest
    from src.task_notes_evidence import CapturedNoteSources
    from src.task_notes_merge import merge_note_update

    key = {"kind": "tool", "run_id": "external-task", "turn_id": "t1", "tool_id": "tool-1"}
    capture = CapturedNoteSources.model_validate({
        "run_id": "external-task", "source_range": {
            "captured_at": "2026-09-27T00:00:00Z", "first_message_id": None,
            "last_message_id": None, "coverage": "partial", "limitations": ["preview only"],
        }, "sources": [{"key": key, "text": "test output", "limitations": [],
                       "data": {"tool": tool, "status": status}}],
    })
    statement = {"text": "Check test result", "basis": "inference",
                 "sources": [{"key": key, "excerpt": "test output"}]}
    candidate = {"updates": [], "creates": [{
        "title": "Test evidence", "task_context": statement,
        "evidence": [{**statement, "id": "e1", "kind": "tool_result",
                      "scope": "unit test only", "outcome": "passed"}],
    }]}
    request = TaskNoteUpdateRequest(request_id="first", document_id=None, expected_revision=0,
                                    range=None, entry_ids=None)
    if expected != "accepted":
        with pytest.raises(TaskNoteError) as error:
            merge_note_update(None, candidate, capture, request,
                              is_report_tool=lambda name: name == "external_report")
        assert error.value.detail["code"] == expected
        return
    document = merge_note_update(None, candidate, capture, request,
                                 is_report_tool=lambda name: name == "external_report")
    assert document.entries[0].evidence[0].outcome == "passed"
    assert document.entries[0].evidence[0].scope == "unit test only"
    assert document.entries[0].reviews == []
    assert document.source_range.limitations == ["preview only"]
