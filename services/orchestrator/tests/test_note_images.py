import base64
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src import workspace
from src.main import app
from src.workspace import import_note_image, read_note_image

PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVy8AAAAASUVORK5CYII=')


def test_image_import_save_reopen_move_history_and_export(tmp_path, monkeypatch):
    monkeypatch.setenv('HOME', str(tmp_path))
    monkeypatch.setattr(workspace.subprocess, 'run', lambda *args, **kwargs: None)
    workspace.create_workspace_note('A', 'original')
    src = import_note_image('A.md', data_base64=base64.b64encode(PNG).decode())['src']
    content = f'Before\n![中文图片]({src})\nAfter'
    base = workspace.read_workspace_note_snapshot('A.md')['sha256']
    workspace.write_workspace_note('A.md', content, base_sha256=base)
    assert workspace.read_workspace_note('A.md') == content
    assert read_note_image('A.md', src) == (PNG, 'image/png')
    workspace.snapshot_note_version(workspace._resolve_note_path('A.md'), force=True)
    version = workspace.list_note_versions('A.md')[0]['id']
    base = workspace.read_workspace_note_snapshot('A.md')['sha256']
    workspace.write_workspace_note('A.md', 'without image', base_sha256=base)
    moved = workspace.move_note('A.md', 'Folder')['path']
    renamed = workspace.rename_workspace_note(moved, 'Renamed')['path']
    base = workspace.read_workspace_note_snapshot(renamed)['sha256']
    workspace.restore_note_version(renamed, version, base_sha256=base)
    assert workspace.read_workspace_note(renamed) == content
    assert read_note_image(renamed, src) == (PNG, 'image/png')
    exported = Path(workspace.export_note_markdown(renamed)['exported'])
    assert exported.read_text() == content
    assert (exported.parent / src).read_bytes() == PNG
    imported = workspace.import_dropped_note_paths([str(exported)], 'Imported')[0]['path']
    assert workspace.read_workspace_note(imported) == content
    assert read_note_image(imported, src)[0] == PNG


def test_native_image_and_library_relative_resolution(tmp_path):
    workspace.create_workspace_note('A')
    image = tmp_path / '中文 图.png'
    image.write_bytes(PNG)
    src = import_note_image('A.md', source_path=str(image))['src']
    assert read_note_image('A.md', src)[0] == PNG
    with pytest.raises(workspace.WorkspaceError):
        read_note_image('A.md', '../../outside.png')
    with pytest.raises(workspace.WorkspaceError):
        read_note_image('A.md', str(image))
    workspace.delete_workspace_note('A.md')
    with pytest.raises(workspace.WorkspaceError):
        read_note_image('A.md', src)


def test_image_route_rejects_invalid_missing_oversized_and_symlink(tmp_path):
    workspace.create_workspace_note('A')
    client = TestClient(app)
    endpoint = '/api/workspace/note/image'
    assert client.post(endpoint, json={'note': 'A.md', 'data_base64': 'not base64'}).status_code == 403
    assert client.post(endpoint, json={'note': 'A.md', 'data_base64': base64.b64encode(b'<svg/>').decode()}).status_code == 403
    assert client.post(endpoint, json={'note': 'absent.md', 'data_base64': base64.b64encode(PNG).decode()}).status_code == 403
    large = tmp_path / 'large.png'
    large.write_bytes(PNG + b'0' * (10 * 1024 * 1024))
    assert client.post(endpoint, json={'note': 'A.md', 'source_path': str(large)}).status_code == 403
    outside = tmp_path / 'outside'
    outside.mkdir()
    (workspace._notes_root() / '.attachments').symlink_to(outside)
    assert client.post(endpoint, json={'note': 'A.md', 'data_base64': base64.b64encode(PNG).decode()}).status_code == 403
    assert not list(outside.iterdir())


def test_note_media_requires_header_auth_for_read_and_write(monkeypatch):
    workspace.create_workspace_note('A')
    monkeypatch.setenv('YUNBAO_SIDECAR_TOKEN', 'synthetic-not-a-real-token')
    client = TestClient(app)
    endpoint = '/api/workspace/note/image'
    body = {'note': 'A.md', 'data_base64': base64.b64encode(PNG).decode()}
    assert client.post(endpoint, json=body).status_code == 401
    assert client.post(endpoint + '?token=synthetic-not-a-real-token', json=body).status_code == 401
    result = client.post(endpoint, json=body, headers={'Authorization': 'Bearer synthetic-not-a-real-token'})
    assert result.status_code == 200
    params = {'note': 'A.md', 'src': result.json()['src']}
    assert client.get(endpoint, params=params).status_code == 401
    assert client.get(endpoint, params={**params, 'token': 'synthetic-not-a-real-token'}).status_code == 401
    response = client.get(endpoint, params=params, headers={'Authorization': 'Bearer synthetic-not-a-real-token'})
    assert response.status_code == 200 and response.content == PNG
    assert response.headers['content-type'] == 'image/png'


def test_missing_image_prevents_broken_move_and_export(tmp_path, monkeypatch):
    monkeypatch.setenv('HOME', str(tmp_path))
    content = '![missing](.attachments/' + 'a' * 32 + '.png)'
    workspace.create_workspace_note('A', content)
    with pytest.raises(workspace.WorkspaceError):
        workspace.move_note('A.md', 'Folder')
    assert workspace.read_workspace_note('A.md') == content
    with pytest.raises(workspace.WorkspaceError):
        workspace.export_note_markdown('A.md')
    assert not list((tmp_path / 'Downloads').glob('**/*.md'))
