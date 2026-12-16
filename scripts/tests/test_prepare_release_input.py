from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
PREPARE = ROOT / "scripts" / "prepare-release-input.sh"
BUILD = ROOT / "scripts" / "build-macos-app.sh"
BUILD_PET = ROOT / "scripts" / "build-embedded-pet.sh"
BUILD_SIDECAR = ROOT / "scripts" / "build-sidecar.py"


def test_release_input_reset_has_an_explicit_generated_path_allowlist() -> None:
    source = PREPARE.read_text(encoding="utf-8")

    assert '"$DESKTOP_DIR/dist"' in source
    assert '"$DESKTOP_DIR/node_modules/.vite"' in source
    assert '"$DESKTOP_DIR/node_modules/.vite-temp"' in source
    assert '"$TARGET_BUNDLE"' in source
    assert 'rm -rf -- "$candidate"' in source


def test_release_input_reset_cannot_touch_source_or_user_data() -> None:
    source = PREPARE.read_text(encoding="utf-8")

    assert "git clean" not in source
    assert "Application Support" not in source
    assert 'rm -rf -- "$DESKTOP_DIR/src-tauri/target"' not in source
    assert 'rm -rf -- "$ROOT_DIR"' not in source
    assert 'rm -rf -- "$DESKTOP_DIR"' not in source


def test_canonical_macos_build_resets_generated_release_input_first() -> None:
    source = BUILD.read_text(encoding="utf-8")

    prepare = 'bash "$ROOT_DIR/scripts/prepare-release-input.sh"'
    build = 'corepack pnpm exec tauri build "${ARGS[@]}"'
    assert prepare in source
    assert source.index(prepare) < source.index(build)


def test_embedded_pet_build_uses_committed_head_snapshot() -> None:
    source = BUILD_PET.read_text(encoding="utf-8")

    assert 'PET_SOURCE_COMMIT="$(git -C "$ROOT_DIR" rev-parse HEAD)"' in source
    assert (
        'git -C "$ROOT_DIR" archive --format=tar "$PET_SOURCE_COMMIT" '
        'apps/desktop-pet'
    ) in source
    assert 'PET_PROJECT_DIR="$WORK_DIR/apps/desktop-pet"' in source
    assert 'PET_PROJECT_DIR="$ROOT_DIR/apps/desktop-pet"' not in source


def test_sidecar_manifest_uses_the_same_committed_pet_source_boundary() -> None:
    source = BUILD_SIDECAR.read_text(encoding="utf-8")

    assert 'committed_source_roots=("apps/desktop-pet",)' in source
