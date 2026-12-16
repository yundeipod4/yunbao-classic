"""Source cards retain pointers; target messages/reviews remain the facts."""

import json
from copy import deepcopy

import pytest

from src import task_notes_service as service, task_notes_store as store, yunbao_artifacts as artifacts
from src.run_history import upsert_session
from src.run_state_store import save_run_state
from src.state import initial_state
from src.task_notes import TaskNoteError, TaskNoteExperience, TaskNoteExperienceContent, TaskNoteExperienceSaveRequest, TaskNotesDocument, task_note_experience_text
from test_task_note_experiences import example, setup_record


def setup_use(*, collect=False, collection_source=True):
    state, document, _ = setup_record()
    content = TaskNoteExperienceContent.model_validate(example()["content"])
    draft = TaskNoteExperience(selection_id="draft", origin="user_selection", context={
        "kind": "live", "run_id": state["run_id"], "document_id": document.id, "revision": document.revision,
    }, text=task_note_experience_text(content), content=content, sources=example()["sources"])
    document, experience_id, _ = store.append_experience(state["run_id"], TaskNoteExperienceSaveRequest(
        request_id="save", document_id=document.id, expected_revision=document.revision, experience=draft,
    ))
    experience = document.experiences[0].revisions[-1].experience.model_dump(mode="json")
    origin = {"reference": experience["reference"]}
    artifact = None
    if collect:
        artifact, _ = artifacts.collect_task_notes({"kind": "experience", "request_id": "collect", "title": content.title, "room": "", "experience": experience})
        origin = {"artifact_id": artifact.id}
        experience["context"] = {"kind": "collection", "artifact_id": artifact.id}
        if collection_source:
            # The original Museum capture prepends its own navigation source.
            experience["sources"].insert(0, {
                "key": {"kind": "artifact", "artifact_id": artifact.id,
                        "content_id": artifact.content.experience.selection_id},
                "excerpt": artifact.title,
            })
    experience["selection_id"] = "sent-material"
    message = {"id": "sent-user", "agent": "User", "text": "参考清单，只补安装核验", "task_note_materials": [{
        "kind": "experience", "experience": experience, "use": {"purpose": "reference", "text": "采用安装核验清单"},
    }]}
    target = initial_state("target-task")
    target["messages"] = [message]
    save_run_state(target)
    upsert_session({"run_id": "target-task", "title": "安装核验"})
    return state, document, experience_id, origin, message, artifact


@pytest.mark.parametrize("collect", [False, True])
def test_actual_send_registers_identity_only_and_never_changes_fixed_content(collect):
    state, document, _, origin, message, artifact = setup_use(collect=collect)
    original_artifact = artifacts.read_task_note_collection(artifact.id) if artifact else None
    assert service.list_note_experience_uses(origin)["uses"] == []
    assert service.link_note_experiences("target-task", message) == []
    assert service.link_note_experiences("target-task", message) == []
    result = service.list_note_experience_uses(origin)
    assert result["total"] == 1
    assert result["uses"][0]["message"] == {"kind": "message", "run_id": "target-task", "message_id": "sent-user"}
    assert result["uses"][0]["material_id"] == "sent-material"
    assert set(result["uses"][0]) == {"message", "material_id", "reference"}
    assert store.load(state["run_id"]) == document, "link metadata must not mutate record revision or old experience"
    if artifact:
        assert artifacts.read_task_note_collection(artifact.id) == original_artifact
        assert service.list_note_experience_uses({"reference": message["task_note_materials"][0]["experience"]["reference"]})["total"] == 1


def test_collection_send_without_added_navigation_source_stays_compatible():
    _, _, _, origin, message, _ = setup_use(collect=True, collection_source=False)
    assert service.link_note_experiences("target-task", message) == []
    assert service.list_note_experience_uses(origin)["total"] == 1


@pytest.mark.parametrize("changed", ["artifact", "content", "duplicate", "original_excerpt", "body"])
def test_collection_navigation_does_not_hide_changed_fixed_material(changed):
    from src.run_state_store import load_run_state

    _, _, _, origin, message, artifact = setup_use(collect=True)
    experience = message["task_note_materials"][0]["experience"]
    if changed in {"artifact", "content"}:
        experience["sources"][0]["key"][f"{changed}_id"] = "wrong-origin"
    elif changed == "duplicate":
        experience["sources"].insert(0, deepcopy(experience["sources"][0]))
    elif changed == "original_excerpt":
        experience["sources"][1]["excerpt"] = "修改后的来源摘录"
    else:
        experience["content"]["body"] += "\n另一种做法"
        experience["text"] = task_note_experience_text(TaskNoteExperienceContent.model_validate(experience["content"]))
    target = initial_state("target-task")
    target["messages"] = [message]
    save_run_state(target)
    assert service.link_note_experiences("target-task", message)
    assert service.list_note_experience_uses(origin)["total"] == 0
    assert service.list_note_experience_uses({"reference": experience["reference"]})["total"] == 0
    assert load_run_state("target-task")["messages"] == [message]
    assert artifacts.read_task_note_collection(artifact.id) == artifact


def test_unsent_queue_assistant_and_modified_source_do_not_register():
    _, _, _, origin, message, _ = setup_use()
    target = initial_state("target-task")
    target["pending_chat_queue"] = [{"client_message_id": message["id"], "text": message["text"], "task_note_materials": message["task_note_materials"]}]
    save_run_state(target)
    assert service.link_note_experiences("target-task", message)
    assert service.list_note_experience_uses(origin)["total"] == 0
    target["messages"] = [{**message, "agent": "Assistant"}]
    save_run_state(target)
    assert service.link_note_experiences("target-task", target["messages"][0]) == []
    target["messages"] = [deepcopy(message)]
    content = target["messages"][0]["task_note_materials"][0]["experience"]["content"]
    content["body"] += "\n另一个做法"
    target["messages"][0]["task_note_materials"][0]["experience"]["text"] = task_note_experience_text(TaskNoteExperienceContent.model_validate(content))
    save_run_state(target)
    assert service.link_note_experiences("target-task", target["messages"][0])
    assert service.list_note_experience_uses(origin)["total"] == 0


def test_link_failure_preserves_actual_send_and_explicit_retry_is_not_a_send(monkeypatch):
    from src.run_state_store import load_run_state
    _, _, _, origin, message, _ = setup_use()
    original = store._write_payload
    monkeypatch.setattr(store, "_write_payload", lambda *_: (_ for _ in ()).throw(OSError("disk full")))
    errors = service.link_note_experiences("target-task", message)
    assert errors and "关联待补" in errors[0]
    assert load_run_state("target-task")["messages"] == [message]
    detail = service.read_note_experience_use("target-task", "sent-user", "sent-material")
    assert detail["link_errors"] and detail["entries"] == []
    monkeypatch.setattr(store, "_write_payload", original)
    assert service.retry_note_experience_links("target-task", "sent-user", "sent-material") == []
    assert service.list_note_experience_uses(origin)["total"] == 1
    assert load_run_state("target-task")["messages"] == [message]


def test_known_target_read_is_proposed_not_effective_and_does_not_create_record():
    _, _, _, origin, message, _ = setup_use()
    service.link_note_experiences("target-task", message)
    detail = service.read_note_experience_use("target-task", "sent-user", "sent-material")
    assert detail["use"]["outcome"] == "unknown" and detail["use"]["action"] is None
    assert detail["source"]["key"]["message_id"] == "sent-user" and detail["entries"] == []
    assert detail["link_errors"] == [] and store.load("target-task") is None
    assert service.list_note_experience_uses(origin, offset=1)["uses"] == []


def test_unsaved_fixed_material_cannot_claim_a_source_or_repair_it():
    _, _, _, origin, message, _ = setup_use()
    message["task_note_materials"][0]["experience"].pop("reference")
    target = initial_state("target-task")
    target["messages"] = [message]
    save_run_state(target)
    assert service.link_note_experiences("target-task", message) == []
    assert service.list_note_experience_uses(origin)["total"] == 0
    with pytest.raises(TaskNoteError, match="尚无已保存的源经验"):
        service.retry_note_experience_links("target-task", "sent-user", "sent-material")


def test_deleted_source_does_not_block_collection_pointer_or_recreate_record():
    state, _, _, origin, message, artifact = setup_use(collect=True)
    store.record_path(state["run_id"]).unlink()
    assert service.link_note_experiences("target-task", message), "missing live origin is explicit, not silently replaced"
    assert service.list_note_experience_uses(origin)["total"] == 1
    assert artifacts.read_task_note_collection(artifact.id).content.experience.content
    assert store.load(state["run_id"]) is None


def test_pointer_metadata_survives_record_recovery_validation():
    state, _, _, origin, message, _ = setup_use()
    service.link_note_experiences("target-task", message)
    payload = json.loads(store.record_path(state["run_id"]).read_text())
    store.validate_recovery_payload(state["run_id"], payload)
    assert service.list_note_experience_uses(origin)["total"] == 1


def target_followup(message):
    from test_task_note_experience_uses import use_case
    document, source, _, candidate = use_case(outcome="effective")
    document = TaskNotesDocument.model_validate_json(document.model_dump_json().replace('"run-a"', '"target-task"'))
    source = json.loads(json.dumps(source).replace('"run-a"', '"target-task"'))
    source["messages"][3] = message
    candidate = json.loads(json.dumps(candidate).replace('"run-a"', '"target-task"').replace('"sent-use"', '"sent-user"'))
    candidate["updates"][0]["reviews"][0]["experience_use"].update(
        material_id="sent-material", context=message["task_note_materials"][0]["experience"]["context"],
        reference=message["task_note_materials"][0]["experience"]["reference"],
    )
    return document, source, candidate


def test_original_target_result_survives_compression_without_copying_effect_to_source(monkeypatch):
    from src.task_notes_sources import NoteSourceArchive
    from test_task_note_experience_uses import apply

    state, original, _, origin, message, _ = setup_use()
    service.link_note_experiences("target-task", message)
    document, source, candidate = target_followup(message)
    store.save(document, None, 0)
    updated = apply(document, source, candidate)
    store.save(updated, document.id, document.revision)
    save_run_state(source)
    detail = service.read_note_experience_use("target-task", "sent-user", "sent-material")
    assert detail["entries"][0]["reviews"][0]["experience_use"]["outcome"] == "effective"
    assert detail["entries"][0]["evidence"][0]["scope"] == "本次安装核验"
    assert detail["source_missing"] is False
    source["messages"] = []
    save_run_state(source)
    monkeypatch.setattr(service, "read_note_archive", lambda *_: NoteSourceArchive(messages=[message]))
    assert service.read_note_experience_use("target-task", "sent-user", "sent-material")["source_missing"] is False
    monkeypatch.setattr(service, "read_note_archive", lambda *_: NoteSourceArchive())
    missing = service.read_note_experience_use("target-task", "sent-user", "sent-material")
    assert missing["source_missing"] and missing["entries"] == detail["entries"]
    with pytest.raises(TaskNoteError, match="不能猜测补关联"):
        service.retry_note_experience_links("target-task", "sent-user", "sent-material")
    assert store.load(state["run_id"]) == original
    assert service.list_note_experience_uses(origin)["total"] == 1


@pytest.mark.parametrize("still_fails", [False, True])
async def test_target_result_is_saved_before_source_retry_and_remains_saved_on_failure(monkeypatch, still_fails):
    from test_task_notes_service import request, router_for

    state, original, _, origin, message, _ = setup_use()
    source_write = store._write_payload
    failed = True
    attempts = []

    def write(run_id, payload):
        if run_id == state["run_id"]:
            attempts.append(bool(store.load("target-task") and store.load("target-task").entries[0].reviews))
            if failed:
                raise OSError("source metadata temporarily unwritable")
        return source_write(run_id, payload)

    monkeypatch.setattr(store, "_write_payload", write)
    assert service.link_note_experiences("target-task", message)
    document, source, candidate = target_followup(message)
    save_run_state(source)
    store.save(document, None, 0)
    calls = []

    async def response(**kwargs):
        nonlocal failed
        failed = still_fails
        calls.append(kwargs)
        return json.dumps(candidate)

    result = await service.generate_note_update(source, request(document, model_id="chosen", entry_ids=[document.entries[0].id]),
                                               router=router_for(response), model_id="chosen")
    assert store.load("target-task") == result and result.entries[0].reviews[-1].experience_use.outcome == "effective"
    assert attempts == [False, True], "source retry must follow target result commit, never precede it"
    assert len(calls) == 1 and store.load(state["run_id"]) == original
    detail = service.read_note_experience_use("target-task", "sent-user", "sent-material")
    assert bool(detail["link_errors"]) is still_fails
    if still_fails:
        assert "结果已保存" in detail["link_errors"][0]
    else:
        assert service.list_note_experience_uses(origin)["total"] == 1


def test_http_origin_validation_freeze_missing_and_repair_boundaries(monkeypatch):
    from fastapi.testclient import TestClient
    from src.main import app
    from src.run_state_store import load_run_state

    _, _, _, origin, message, _ = setup_use()
    client = TestClient(app)
    listing = "/api/yunbao/task-note-experience-uses"
    target = "/api/yunbao/task-notes/target-task/experience-uses/sent-user/sent-material"
    before = deepcopy(load_run_state("target-task"))
    assert client.post(listing, json={}).status_code == 422
    assert client.post(listing, json={**origin, "artifact_id": "other"}).status_code == 422
    assert client.post(listing + "?limit=21", json=origin).status_code == 422
    assert client.get(target).json()["link_errors"], "reading pending linkage must not repair it"
    assert client.post(listing, json=origin).json()["total"] == 0
    upsert_session({"run_id": "target-task", "frozen": True})
    assert client.get(target).status_code == 200, "frozen history remains read-only"
    assert client.post(target + "/link").status_code == 409
    upsert_session({"run_id": "target-task", "frozen": False})
    assert client.post(target + "/link").json() == {"link_errors": []}
    assert client.post(listing, json=origin).json()["total"] == 1
    assert load_run_state("target-task") == before, "retry cannot send or update target state"
    monkeypatch.setattr("src.routes.task_notes.load_run_state", lambda _: None)
    assert client.get(target).status_code == 404
    assert client.post(target + "/link").status_code == 404


def test_later_experience_revision_never_relabels_an_earlier_use():
    state, document, experience_id, origin, message, _ = setup_use()
    service.link_note_experiences("target-task", message)
    saved = TaskNoteExperience.model_validate(message["task_note_materials"][0]["experience"])
    content = saved.content.model_copy(update={"title": "修订后的清单"})
    saved = saved.model_copy(update={"content": content, "text": task_note_experience_text(content)})
    revised, _, _ = store.append_experience(state["run_id"], TaskNoteExperienceSaveRequest(
        request_id="revise", document_id=document.id, expected_revision=document.revision,
        experience_id=experience_id, experience=saved,
    ))
    latest = revised.experiences[0].revisions[-1].experience.reference
    assert service.list_note_experience_uses({"reference": latest.model_dump(mode="json")})["total"] == 0
    assert service.list_note_experience_uses(origin)["uses"][0]["reference"] == origin["reference"]
