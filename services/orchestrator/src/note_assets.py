"""Image files owned by the existing Notes library, referenced by portable Markdown.

Files are immutable and are retained for undo/history. Relocation copies referenced
assets alongside the destination note instead of rewriting document offsets/history.
"""

from __future__ import annotations

import base64
import binascii
import re
import shutil
import uuid
from pathlib import Path
from urllib.parse import unquote

from src.yunbao_errors import WorkspaceError

MAX_IMAGE_BYTES = 10 * 1024 * 1024
ASSET_DIR = ".attachments"
MANAGED_REFERENCE = re.compile(r"\.attachments/([a-f0-9]{32}\.(?:png|jpg|gif|webp))")


def image_format(data: bytes) -> tuple[str, str]:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png", "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg", "image/jpeg"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "gif", "image/gif"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "webp", "image/webp"
    raise WorkspaceError("请选择 PNG、JPEG、GIF 或 WebP 图片")


def _bounded_image(path: Path) -> bytes:
    with path.open("rb") as stream:
        data = stream.read(MAX_IMAGE_BYTES + 1)
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise WorkspaceError("图片为空或超过 10 MB")
    image_format(data)
    return data


def store_note_image(target: Path, *, data_base64: str = "", source_path: str = "") -> dict[str, str]:
    if bool(data_base64) == bool(source_path):
        raise WorkspaceError("请提供一个图片文件")
    if source_path:
        source = Path(source_path).expanduser()
        if not source.is_absolute() or not source.is_file():
            raise WorkspaceError("图片文件不存在")
        data = _bounded_image(source)
    else:
        if len(data_base64) > (MAX_IMAGE_BYTES + 2) // 3 * 4:
            raise WorkspaceError("图片超过 10 MB")
        try:
            data = base64.b64decode(data_base64, validate=True)
        except (ValueError, binascii.Error) as exc:
            raise WorkspaceError("图片数据无效") from exc
        if not data or len(data) > MAX_IMAGE_BYTES:
            raise WorkspaceError("图片为空或超过 10 MB")
    extension, _ = image_format(data)
    if not target.is_file():
        raise WorkspaceError("目标笔记不存在，请重新打开笔记")
    directory = target.parent / ASSET_DIR
    if directory.is_symlink():
        raise WorkspaceError("笔记附件目录不能是符号链接")
    directory.mkdir(exist_ok=True)
    filename = f"{uuid.uuid4().hex}.{extension}"
    asset = directory / filename
    stream = asset.open("xb")
    try:
        with stream:
            stream.write(data)
    except OSError:
        asset.unlink(missing_ok=True)
        raise
    return {"src": f"{ASSET_DIR}/{filename}"}


def load_note_image(target: Path, src: str, notes_root: Path) -> tuple[bytes, str]:
    # A missing note is not authority to browse arbitrary library resources.
    if not target.is_file():
        raise WorkspaceError("笔记不存在")
    relative = Path(unquote(src))
    if relative.is_absolute() or "\\" in src:
        raise WorkspaceError("图片路径必须相对于笔记")
    asset = (target.parent / relative).resolve()
    if not asset.is_relative_to(notes_root.resolve()) or not asset.is_file():
        raise WorkspaceError("图片不存在或超出笔记库")
    data = _bounded_image(asset)
    return data, image_format(data)[1]


def copy_note_images(source: Path, destination: Path, contents: list[str]) -> None:
    """Keep Markdown bytes unchanged, including restored historical references."""
    names = {match.group(1) for content in contents for match in MANAGED_REFERENCE.finditer(content)}
    if not names or source.parent.resolve() == destination.parent.resolve():
        return
    origin = source.parent / ASSET_DIR
    output = destination.parent / ASSET_DIR
    if origin.is_symlink() or output.is_symlink():
        raise WorkspaceError("笔记附件目录不能是符号链接")
    # Check all sources before copying; do not report a successful broken export.
    for name in names:
        asset = origin / name
        if asset.is_symlink() or not asset.is_file():
            raise WorkspaceError("笔记引用的图片缺失，未完成移动或导出")
        _bounded_image(asset)
    output.mkdir(parents=True, exist_ok=True)
    for name in names:
        src, dest = origin / name, output / name
        if dest.exists():
            if dest.is_symlink() or dest.read_bytes() != src.read_bytes():
                raise WorkspaceError("目标位置已有不同的同名图片，未覆盖")
            continue
        stream = dest.open("xb")
        try:
            with stream, src.open("rb") as original:
                shutil.copyfileobj(original, stream)
        except OSError:
            dest.unlink(missing_ok=True)
            raise
