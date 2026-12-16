"""Bundled role drafts use the original editor/storage, not startup seeding."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src.main import app

NAMES = [
    '云宝研发专家', '云宝全栈交付专家', '云宝工程推进专家',
    '云宝 Web 应用专家', '云宝 Agent 工程专家', '云宝编程教练',
]


def preview():
    response = TestClient(app).get('/api/agents/examples')
    assert response.status_code == 200
    return response.json()


def candidate(role, source, index):
    return {
        'id': f'example-{index}', 'name': role['name'],
        'profileKind': 'expert', 'agentType': 'clutch',
        'description': role['description'], 'markdownDoc': role['markdownDoc'],
        'skills': [], 'skillUsage': {}, 'deliverables': [],
        'avatar': role['defaults']['avatar'], 'tags': role['defaults']['tags'],
        'examplePrompts': role['defaults'].get('examplePrompts', []),
        'expertSource': {
            'packageId': source['package_id'], 'rolePath': role['path'],
            'version': source['version'], 'license': source['license'],
            'adaptationNotes': role['defaults']['adaptationNotes'],
        },
    }


def test_viewing_examples_does_not_seed_agents_or_install_source_methods():
    from src.agent_storage import list_agents
    from src.capability_pack import list_installed_packs
    from src.skills_storage import load_registry

    before = list_agents()
    source = preview()
    assert [role['name'] for role in source['roles']] == NAMES
    assert source['skills'] == [] and source['unmapped_fields'] == []
    assert list_agents() == before
    assert list_installed_packs() == []
    assert load_registry()['mounted_directories'] == []
    for role in source['roles']:
        assert role['copy_allowed'] and role['unresolved_methods'] == []
        assert role['markdownDoc'].startswith('# ' + role['name'])
        assert len(role['markdownDoc'].split('\n## ')) == 8
        for removed in ('吴八哥', '鹏城信息', '程枢', '工序达', 'WorkBuddy', '/Users/'):
            assert removed not in role['markdownDoc']
        assert role['defaults']['avatar'].startswith('yunbao-form:')
        assert role['defaults']['adaptationNotes']


def test_six_examples_save_individually_and_do_not_overwrite_an_old_execution():
    from src.agent_storage import get_agent_by_id, save_agent

    original = save_agent({'id': 'existing', 'name': 'Original', 'modelId': 'fixed'}, None)
    source = preview()
    client = TestClient(app)
    for index, role in enumerate(source['roles']):
        record = candidate(role, source, index)
        response = client.put('/api/agents/' + record['id'], json={'agent': record, 'previous': None})
        assert response.status_code == 200
        assert response.json()['agent']['avatar'] == record['avatar']
    assert get_agent_by_id('existing') == original
    again = preview()
    assert [role['existing_agent_id'] for role in again['roles']] == [
        f'example-{index}' for index in range(6)
    ]


def test_fullstack_source_update_keeps_saved_edits_and_accepted_role():
    from src.agent_prompt import compose_agent_prompt_assembly
    from src.agent_storage import get_agent_by_id, list_agents, resolve_expert_snapshot

    client = TestClient(app)
    source = preview()
    role = next(item for item in source['roles'] if item['path'] == 'agents/fullstack.md')
    record = candidate(role, source, 'fullstack')
    assert len(record['examplePrompts']) == 3
    assert record['skills'] == []
    record['markdownDoc'] = '# 旧全栈角色\n保留用户手工约定。'
    record['examplePrompts'] = ['保留用户自己的示例问题']
    record['expertSource']['version'] = '1.0.0'
    response = client.put('/api/agents/' + record['id'], json={'agent': record, 'previous': None})
    assert response.status_code == 200
    previous = response.json()['agent']
    execution = {'id': 'runner', 'name': 'Runner', 'agentType': 'clutch', 'modelId': 'fixed'}
    accepted = resolve_expert_snapshot(record['id'], execution_agent=execution)
    before = list_agents()

    refreshed = preview()
    incoming = next(item for item in refreshed['roles'] if item['path'] == role['path'])
    assert incoming['existing_agent_id'] == record['id']
    assert list_agents() == before
    assert get_agent_by_id(record['id'])['examplePrompts'] == record['examplePrompts']

    # The original editor saves only after the user reviews and applies source fields.
    updated = {**previous, 'markdownDoc': incoming['markdownDoc'],
               'examplePrompts': incoming['defaults']['examplePrompts'],
               'expertSource': {**previous['expertSource'], 'version': refreshed['version']}}
    response = client.put('/api/agents/' + record['id'], json={'agent': updated, 'previous': previous})
    assert response.status_code == 200
    assert get_agent_by_id(record['id'])['examplePrompts'] == incoming['defaults']['examplePrompts']
    assert len(list_agents()) == len(before)
    old_prompt = compose_agent_prompt_assembly(
        execution, model_name='Existing model', model_api='existing-api',
        expert_snapshot=accepted,
    ).as_system_prompt()
    new_snapshot = resolve_expert_snapshot(record['id'], execution_agent=execution)
    new_prompt = compose_agent_prompt_assembly(
        execution, model_name='Existing model', model_api='existing-api',
        expert_snapshot=new_snapshot,
    ).as_system_prompt()
    assert record['markdownDoc'] in old_prompt and incoming['markdownDoc'] not in old_prompt
    assert new_prompt.count(incoming['markdownDoc']) == 1


@pytest.mark.parametrize('index', range(6), ids=NAMES)
def test_each_role_composes_once_and_can_read_an_exact_bound_method(tmp_path, index):
    from src.agent_prompt import compose_agent_prompt_assembly
    from src.agent_storage import resolve_expert_snapshot, save_agent
    from src.builtin_tools import execute_builtin_tool
    from src.skills_scanner import scan_mounted_directories
    from src.skills_storage import save_registry

    source = preview()
    role = source['roles'][index]
    method_root = tmp_path / 'methods'
    method = method_root / 'evidence'
    method.mkdir(parents=True)
    body = '# 核对方法\nREAL_FILE_CONTENT_NOT_PRELOADED\n核对实际结果，失败保留错误。'
    (method / 'SKILL.md').write_text(body, encoding='utf-8')
    registry = scan_mounted_directories([str(method_root)])
    save_registry(mounted_directories=[str(method_root)], skills=registry)
    key = registry[0]['key']
    record = candidate(role, source, index)
    record.update(skills=[key], skillUsage={key: {
        'required': True, 'when': '核对本次实际产物', 'avoid': '不适用的闲聊不调用',
    }})
    save_agent(record, None)
    execution = {'id': 'execution', 'name': 'Original', 'markdownDoc': 'OLD_ROLE',
                 'modelId': 'fixed', 'mcpServerIds': ['original-connection']}
    accepted = resolve_expert_snapshot(record['id'], execution_agent=execution)
    assembly = compose_agent_prompt_assembly(
        execution, model_name='Existing model', model_api='existing-api',
        expert_snapshot=accepted,
    )
    system = assembly.as_system_prompt()
    assert system.count(role['markdownDoc']) == 1 and 'OLD_ROLE' not in system
    assert key in system and body not in system
    assert execution['modelId'] == 'fixed'
    assert execution['mcpServerIds'] == ['original-connection']
    actual = execute_builtin_tool('read_skill', {'key': key})
    assert body in actual
    (method / 'SKILL.md').unlink()
    with pytest.raises(ValueError, match='Required expert Skills unavailable'):
        resolve_expert_snapshot(record['id'], execution_agent=execution)


@pytest.mark.parametrize('index', range(6), ids=NAMES)
def test_each_example_rejects_cli_without_switching_execution(index):
    from src.agent_storage import resolve_expert_snapshot, save_agent

    source = preview()
    record = candidate(source['roles'][index], source, index)
    save_agent(record, None)
    execution = {'id': 'cli', 'name': 'CLI', 'agentType': 'claude-cli'}
    with pytest.raises(ValueError, match='native execution'):
        resolve_expert_snapshot(record['id'], execution_agent=execution)
    assert execution['agentType'] == 'claude-cli'


def test_packaged_sidecar_includes_authoring_assets():
    spec = Path(__file__).parents[1] / 'yunbao-workstation.spec'
    assert 'src/expert_examples' in spec.read_text()
