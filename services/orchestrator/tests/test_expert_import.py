from __future__ import annotations

import json
import zipfile
from pathlib import Path

import pytest


def reference_pack(root: Path, *, license: str = 'MIT', methods: bool = True):
    plugin = root / '.codebuddy-plugin'
    plugin.mkdir(parents=True)
    manifest = {'name': 'reference', 'version': '1.0', 'license': license,
                'agents': ['./agents/reviewer.md'], 'rules': ['./rules/main.md']}
    if methods:
        manifest['skills'] = ['./skills/review', './skills/unused']
        for name in ('review', 'unused'):
            directory = root / 'skills' / name
            directory.mkdir(parents=True)
            (directory / 'SKILL.md').write_text(
                f'---\nname: {name}\n---\n# {name}\n方法。', encoding='utf-8',
            )
            (directory / 'references').mkdir()
            (directory / 'references' / 'guide.md').write_text('保留的方法资料', encoding='utf-8')
    (plugin / 'plugin.json').write_text(json.dumps(manifest), encoding='utf-8')
    (root / 'agents').mkdir()
    (root / 'agents' / 'reviewer.md').write_text(
        '---\nname: reviewer\ndescription: Review with evidence\n'
        'maxTurns: 80\nskills: [review]\n---\n# Reviewer\n先取证。',
        encoding='utf-8',
    )
    (root / 'hooks.json').write_text('{"PreToolUse": []}', encoding='utf-8')
    (root / 'mcpServers.json').write_text(
        '{"mcpServers":{"external":{"transport":"stdio","command":"must-not-run"}}}',
        encoding='utf-8',
    )
    (root / 'LICENSE').write_text('MIT attribution from source author', encoding='utf-8')


def test_preview_is_readonly_and_reports_actual_mapping_gaps(tmp_path):
    from src.capability_pack import preview_expert_pack, list_installed_packs
    from src.mcp_storage import load_servers
    from src.skills_storage import load_registry

    root = tmp_path / 'source'
    reference_pack(root)
    before = {path.relative_to(root): path.read_bytes() for path in root.rglob('*') if path.is_file()}
    preview = preview_expert_pack(str(root))
    assert preview['package_id'] == 'reference'
    assert preview['roles'][0]['path'] == 'agents/reviewer.md'
    assert preview['roles'][0]['markdownDoc'] == '# Reviewer\n先取证。'
    assert preview['roles'][0]['method_paths'] == ['skills/review']
    assert 'maxTurns' in preview['roles'][0]['unmapped_fields']
    assert {'rules', 'hooks', 'mcp'} <= set(preview['unmapped_fields'])
    assert preview['skills'][0]['key'] is not None
    assert list_installed_packs() == [] and load_servers() == []
    assert load_registry()['mounted_directories'] == []
    assert before == {path.relative_to(root): path.read_bytes() for path in root.rglob('*') if path.is_file()}


def test_pure_role_and_zip_are_legal_preview_inputs(tmp_path):
    from src.capability_pack import preview_expert_pack

    root = tmp_path / 'source'
    reference_pack(root, methods=False)
    preview = preview_expert_pack(str(root))
    assert preview['skills'] == []
    archive = tmp_path / 'role.zip'
    with zipfile.ZipFile(archive, 'w') as bundle:
        for path in root.rglob('*'):
            if path.is_file():
                bundle.write(path, 'wrapped/' + path.relative_to(root).as_posix())
    zipped = preview_expert_pack(str(archive))
    assert zipped['roles'][0]['markdownDoc'] == preview['roles'][0]['markdownDoc']
    assert zipped['source'] == preview_expert_pack(str(archive))['source']


def test_selected_methods_do_not_install_unselected_skills_hooks_or_mcp(tmp_path):
    from src.capability_pack import import_pack, preview_expert_pack, installed_pack_hooks_paths
    from src.mcp_storage import load_servers
    from src.skills_scanner import scan_mounted_directories
    from src.skills_storage import load_registry

    root = tmp_path / 'source'
    reference_pack(root)
    preview = preview_expert_pack(str(root))
    record = import_pack(str(root), selected_skills=['skills/review'], previous_source=preview['source'])
    again = import_pack(str(root), selected_skills=['skills/review'], previous_source=preview['source'])
    assert again['id'] == record['id']
    assert record['component_counts'] == {'skills': 1, 'hooks': 0, 'mcp': 0}
    assert not (Path(record['path']) / 'skills' / 'unused').exists()
    guide = Path(record['skills_mount']) / 'review/references/guide.md'
    assert guide.read_text() == '保留的方法资料'
    assert (Path(record['path']) / 'LICENSE').is_file()
    assert installed_pack_hooks_paths() == [] and load_servers() == []
    registry = load_registry()
    installed = scan_mounted_directories(registry['mounted_directories'])
    assert [item['key'] for item in installed] == [record['skill_map']['skills/review']]


@pytest.mark.parametrize('license', ['Proprietary', ''])
def test_restricted_or_unlicensed_method_resources_are_not_copied(tmp_path, license):
    from src.capability_pack import import_pack, preview_expert_pack, list_installed_packs

    root = tmp_path / 'source'
    reference_pack(root, license=license)
    preview = preview_expert_pack(str(root))
    assert not preview['skills'][0]['installable']
    with pytest.raises(ValueError, match='许可'):
        import_pack(str(root), selected_skills=['skills/review'], previous_source=preview['source'])
    assert list_installed_packs() == []


def test_changed_source_must_be_reviewed_again(tmp_path):
    from src.capability_pack import import_pack, preview_expert_pack, list_installed_packs

    root = tmp_path / 'source'
    reference_pack(root)
    preview = preview_expert_pack(str(root))
    (root / 'skills/review/SKILL.md').write_text('# Changed method', encoding='utf-8')
    with pytest.raises(ValueError, match='变化'):
        import_pack(str(root), selected_skills=['skills/review'], previous_source=preview['source'])
    assert list_installed_packs() == []


@pytest.mark.parametrize('unsafe', ['../outside.md', '/absolute.md', 'C:/unsafe.md', 'nested/C:/unsafe.md'])
def test_manifest_paths_cannot_escape_the_reference_package(tmp_path, unsafe):
    from src.capability_pack import preview_expert_pack

    root = tmp_path / 'source'
    reference_pack(root)
    (root / '.codebuddy-plugin/plugin.json').write_text(json.dumps({'agents': [unsafe]}))
    with pytest.raises(ValueError, match='unsafe path'):
        preview_expert_pack(str(root))


def test_zip_escape_and_symbolic_links_are_rejected(tmp_path):
    from src.capability_pack import preview_expert_pack

    archive = tmp_path / 'unsafe.zip'
    with zipfile.ZipFile(archive, 'w') as bundle:
        bundle.writestr('../outside.md', '# escape')
    with pytest.raises(ValueError, match='unsafe path'):
        preview_expert_pack(str(archive))
    root = tmp_path / 'source'
    reference_pack(root)
    (root / 'linked').symlink_to(tmp_path)
    with pytest.raises(ValueError, match='symbolic links'):
        preview_expert_pack(str(root))


def test_duplicate_role_source_is_not_saved_as_another_card():
    from src.agent_storage import AgentConflictError, save_agent

    role = {'id': 'one', 'name': '云宝审查专家', 'profileKind': 'expert', 'agentType': 'clutch',
            'markdownDoc': '独立角色', 'skills': [], 'deliverables': [], 'avatar': '',
            'expertSource': {'packageId': 'reference', 'rolePath': 'agents/reviewer.md'}}
    saved = save_agent(role, None)
    with pytest.raises(AgentConflictError, match='one'):
        save_agent({**role, 'id': 'two'}, None)
    updated = save_agent({**saved, 'name': '明确更新'}, saved)
    assert updated['name'] == '明确更新'


def test_same_source_new_version_keeps_identity_and_checks_original(tmp_path):
    from src.agent_storage import AgentConflictError, save_agent, list_agents
    from src.capability_pack import preview_expert_pack

    root = tmp_path / 'source'
    reference_pack(root, methods=False)
    original = save_agent({
        'id': 'research', 'name': '云宝天翼云科研助手专家',
        'profileKind': 'expert', 'agentType': 'clutch',
        'markdownDoc': '保留本地判断', 'description': '本地用途',
        'skills': [], 'deliverables': [], 'avatar': 'yunbao-form:f_02',
        'expertSource': {'packageId': 'reference', 'rolePath': 'agents/reviewer.md', 'version': '1.0'},
    }, None)
    manifest_path = root / '.codebuddy-plugin/plugin.json'
    manifest = json.loads(manifest_path.read_text())
    manifest['version'] = '2.0'
    manifest_path.write_text(json.dumps(manifest))
    preview = preview_expert_pack(str(root))
    assert preview['roles'][0]['existing_agent_id'] == original['id']
    assert preview['version'] == '2.0'
    assert next(item for item in list_agents() if item['id'] == 'research') == original
    candidate = {**original, 'description': '明确采用的新用途',
                 'expertSource': {**original['expertSource'], 'version': '2.0'}}
    saved = save_agent(candidate, original)
    assert saved['id'] == original['id']
    assert saved['markdownDoc'] == original['markdownDoc']
    with pytest.raises(AgentConflictError):
        save_agent({**candidate, 'description': '迟到旧稿'}, original)


@pytest.mark.parametrize('language', ['zh', 'en'])
def test_workbuddy_display_identity_stays_separate_and_agent_scoped(tmp_path, language):
    from src.capability_pack import preview_expert_pack

    root = tmp_path / 'source'
    reference_pack(root)
    manifest_path = root / '.codebuddy-plugin/plugin.json'
    manifest = json.loads(manifest_path.read_text())
    identity = {
        'profession': {'zh': '科研环境顾问', 'en': 'Research adviser'},
        'displayName': {'zh': '源花名', 'en': 'Source name'},
        'displayDescription': {'zh': '科研环境规划与核验', 'en': 'Plan and verify research environments'},
    }
    manifest.update(expertType='agent', agentName='reviewer', **identity)
    manifest_path.write_text(json.dumps(manifest))
    role = preview_expert_pack(str(root), language)['roles'][0]
    assert role['display'] == {key: value[language] for key, value in identity.items()}
    assert role['name'] == 'reviewer'
    assert role['description'] == 'Review with evidence'
    assert role['markdownDoc'] == '# Reviewer\n先取证。'
    manifest['expertType'] = 'team'
    manifest_path.write_text(json.dumps(manifest))
    assert 'display' not in preview_expert_pack(str(root), language)['roles'][0]
    manifest.update(expertType='agent', agentName='other')
    manifest_path.write_text(json.dumps(manifest))
    assert 'display' not in preview_expert_pack(str(root), language)['roles'][0]
    manifest.update(agentName='reviewer', profession={'en': 'Only English'})
    manifest_path.write_text(json.dumps(manifest))
    assert 'profession' not in preview_expert_pack(str(root), 'zh')['roles'][0]['display']
    manifest['profession'] = ['invalid']
    manifest_path.write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match='localized profession'):
        preview_expert_pack(str(root))


def test_routes_preview_then_install_only_confirmed_selection(tmp_path):
    from fastapi.testclient import TestClient
    from src.main import app
    from src.mcp_storage import load_servers
    from src.capability_pack import list_installed_packs

    root = tmp_path / 'route-reference'
    reference_pack(root)
    client = TestClient(app)
    previewed = client.post('/api/agents/import-preview', json={'path': str(root)})
    assert previewed.status_code == 200
    preview = previewed.json()
    assert isinstance(preview['source']['files'][0]['modified_ns'], str)
    assert list_installed_packs() == []
    body = {'path': str(root), 'selected_skills': ['skills/review'], 'previous_source': preview['source']}
    assert client.post('/api/capability-packs/import', json=body).status_code == 400
    installed = client.post('/api/capability-packs/import', json={**body, 'confirm': True})
    assert installed.status_code == 200
    record = installed.json()
    assert record['component_counts'] == {'skills': 1, 'hooks': 0, 'mcp': 0}
    assert load_servers() == []
    repeated = client.post('/api/capability-packs/import', json={**body, 'confirm': True})
    assert repeated.json()['id'] == record['id']


def test_method_references_outside_selected_subtree_are_not_silently_broken(tmp_path):
    from src.capability_pack import import_pack, preview_expert_pack, list_installed_packs

    root = tmp_path / 'source'
    reference_pack(root)
    (root / 'skills/review/SKILL.md').write_text('# Review\n[other](../unused/SKILL.md)', encoding='utf-8')
    preview = preview_expert_pack(str(root))
    with pytest.raises(ValueError, match='引用尚未适配'):
        import_pack(str(root), selected_skills=['skills/review'], previous_source=preview['source'])
    assert list_installed_packs() == []


def test_ambiguous_method_names_require_an_exact_package_path(tmp_path):
    from src.capability_pack import preview_expert_pack

    root = tmp_path / 'source'
    reference_pack(root)
    duplicate = root / 'skills' / 'other' / 'review'
    duplicate.mkdir(parents=True)
    (duplicate / 'SKILL.md').write_text('---\nname: review\n---\n另一方法。')
    manifest_path = root / '.codebuddy-plugin' / 'plugin.json'
    manifest = json.loads(manifest_path.read_text())
    manifest['skills'].append('./skills/other/review')
    manifest_path.write_text(json.dumps(manifest))
    preview = preview_expert_pack(str(root))
    assert preview['roles'][0]['method_paths'] == []
    assert preview['roles'][0]['unresolved_methods'] == ['review']
    role_path = root / 'agents' / 'reviewer.md'
    role_path.write_text('---\nname: reviewer\nskills: [skills/other/review]\n---\n角色。')
    preview = preview_expert_pack(str(root))
    assert preview['roles'][0]['method_paths'] == ['skills/other/review']
    assert preview['roles'][0]['unresolved_methods'] == []


def test_failed_registration_keeps_no_installed_pack_or_mount(tmp_path, monkeypatch):
    from src import skills_storage
    from src.capability_pack import import_pack, list_installed_packs, preview_expert_pack

    root = tmp_path / 'source'
    reference_pack(root)
    preview = preview_expert_pack(str(root))
    save = skills_storage.save_registry

    def fail_scan_once(**kwargs):
        if any(not item['key'].startswith('yunbao-builtin/')
               for item in kwargs.get('skills', [])):
            raise OSError('registry write failed')
        return save(**kwargs)

    monkeypatch.setattr(skills_storage, 'save_registry', fail_scan_once)
    with pytest.raises(OSError, match='registry write failed'):
        import_pack(str(root), selected_skills=['skills/review'], previous_source=preview['source'])
    assert list_installed_packs() == []
    assert skills_storage.load_registry()['mounted_directories'] == []
    assert list((tmp_path / 'capability_packs').glob('pack_*')) == []


def test_role_defaults_only_map_authoring_presentation_not_execution(tmp_path):
    from src.capability_pack import preview_expert_pack

    root = tmp_path / 'source'
    reference_pack(root)
    manifest_path = root / '.codebuddy-plugin' / 'plugin.json'
    manifest = json.loads(manifest_path.read_text())
    manifest['expert_defaults'] = {'agents/reviewer.md': {
        'avatar': 'yunbao-form:f_00', 'tags': ['审查'],
        'examplePrompts': ['请核对这份报告。'],
        'modelId': 'not-a-model-setting', 'mcpServerIds': ['not-a-connection'],
    }}
    manifest_path.write_text(json.dumps(manifest))
    role = preview_expert_pack(str(root))['roles'][0]
    assert role['defaults'] == {'avatar': 'yunbao-form:f_00', 'tags': ['审查'], 'examplePrompts': ['请核对这份报告。']}
    assert 'expert_defaults.modelId' in role['unmapped_fields']
    assert 'expert_defaults.mcpServerIds' in role['unmapped_fields']


@pytest.mark.parametrize('language', ['zh', 'en'])
def test_workbuddy_questions_use_selected_language_and_named_agent_only(tmp_path, language):
    from src.capability_pack import preview_expert_pack

    root = tmp_path / 'source'
    reference_pack(root)
    manifest_path = root / '.codebuddy-plugin' / 'plugin.json'
    manifest = json.loads(manifest_path.read_text())
    prompts = [{'zh': f'问题 {index}', 'en': f'Question {index}'} for index in range(3)]
    manifest.update(expertType='agent', agentName='reviewer', quickPrompts=prompts,
                    defaultInitPrompt=prompts[0])
    manifest_path.write_text(json.dumps(manifest))
    before = manifest_path.read_bytes()
    role = preview_expert_pack(str(root), language)['roles'][0]
    assert role['defaults']['examplePrompts'] == [item[language] for item in prompts]
    assert '问题' not in role['markdownDoc'] and 'Question' not in role['markdownDoc']
    assert manifest_path.read_bytes() == before
    manifest.update(defaultInitPrompt={'zh': '额外问题', 'en': 'Extra question'})
    manifest_path.write_text(json.dumps(manifest))
    role = preview_expert_pack(str(root), language)['roles'][0]
    assert len(role['defaults']['examplePrompts']) == 3
    assert any(('额外问题' if language == 'zh' else 'Extra question') in note for note in role['defaults']['adaptationNotes'])
    manifest.update(expertType='team')
    manifest_path.write_text(json.dumps(manifest))
    assert 'examplePrompts' not in preview_expert_pack(str(root), language)['roles'][0]['defaults']
