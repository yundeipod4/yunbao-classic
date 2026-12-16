from __future__ import annotations

import importlib.util
import json
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
E2E_ROOT = ROOT / "e2e"


class E2eSidecarOwnerContractTests(unittest.TestCase):
    def test_sandbox_overrides_inherited_production_settings(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp)
            env_file = target / "sandbox.env"
            env = dict(os.environ, CLUTCH_E2E_ROOT=temp,
                       YUNBAO_STORAGE_DIR=str(target / "outside"),
                       YUNBAO_USE_KEYCHAIN="1", CLUTCH_USE_KEYCHAIN="1")
            subprocess.run(["bash", ROOT / "scripts/e2e-sandbox-setup.sh", env_file],
                           env=env, check=True, capture_output=True)
            result = subprocess.run(
                ["bash", "-ec", 'source "$1"; echo "$YUNBAO_STORAGE_DIR"; '
                 'echo "$YUNBAO_USE_KEYCHAIN,$CLUTCH_USE_KEYCHAIN"', "check", env_file],
                env=env, text=True, capture_output=True, check=True,
            )
            self.assertEqual(result.stdout.splitlines(),
                             [str(target / "clutch-state/storage"), "0,0"])

    def test_acceptance_never_imports_a_personal_model_key(self) -> None:
        spec = importlib.util.spec_from_file_location(
            "e2e_bootstrap", ROOT / "scripts/e2e-real-bootstrap.py"
        )
        bootstrap = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(bootstrap)
        cfg = bootstrap._load_config()["api_models"]
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp)
            old = target / "Library/Application Support/clutch/models.json"
            old.parent.mkdir(parents=True)
            old.write_text(json.dumps({"api_keys": {cfg["text_provider_id"]: "personal",
                                                   cfg["image_provider_id"]: "personal"}}))
            env = {"HOME": temp, "CLUTCH_E2E_ROOT": temp, cfg["text_env_key"]: "sandbox"}
            with patch.dict(os.environ, env, clear=True), \
                    patch.object(bootstrap, "_cli_matrix", return_value=([], [])), \
                    patch.object(bootstrap, "_ollama_tags", return_value=[]), \
                    patch("builtins.print"):
                bootstrap.main()
            models = target / "clutch-state/models.json"
            self.assertEqual(json.loads(models.read_text())["api_keys"],
                             {cfg["text_provider_id"]: "sandbox"})
            self.assertEqual(models.stat().st_mode & 0o077, 0)

    def test_default_desktop_specs_do_not_reintroduce_removed_ui_owners(self) -> None:
        desktop_root = E2E_ROOT / "tests" / "desktop"
        removed_terminal_spec = desktop_root / "terminal-orchestra.spec.ts"
        self.assertFalse(
            removed_terminal_spec.exists(),
            "terminal mode was removed from the product contract; its UI spec must not remain",
        )

        legacy_selectors = {
            'data-testid="sidebar-toggle"',
            'data-testid="settings-lang-zh"',
            'data-testid="settings-close"',
            'data-testid="footer-agent-trigger"',
            'data-testid="footer-model-trigger"',
            'data-testid="footer-workflow-trigger"',
            'data-testid="footer-branch-trigger"',
            'data-testid="right-tab-terminal"',
            'data-testid="terminal-clear-btn"',
            'data-testid="right-panel-toggle"',
            "p.whitespace-pre-wrap",
        }
        offenders: list[str] = []
        for path in desktop_root.glob("*.spec.ts"):
            if path.name == "acceptance.spec.ts":
                continue
            source = path.read_text(encoding="utf-8")
            for selector in sorted(legacy_selectors):
                if selector in source:
                    offenders.append(f"{path.name}: {selector}")

        self.assertEqual(offenders, [])

    def test_typescript_e2e_uses_one_sidecar_endpoint_owner(self) -> None:
        sidecar_owner = (E2E_ROOT / "helpers" / "sidecar.ts").read_text(
            encoding="utf-8"
        )
        self.assertIn("export function sidecarBaseUrl", sidecar_owner)
        self.assertIn("export function sidecarWebSocketBaseUrl", sidecar_owner)

        endpoint_literals: list[str] = []
        for path in E2E_ROOT.rglob("*.ts"):
            if "node_modules" in path.parts:
                continue
            source = path.read_text(encoding="utf-8")
            if re.search(r"(?:https?|wss?)://127\.0\.0\.1:812[345]", source):
                endpoint_literals.append(path.relative_to(ROOT).as_posix())

        self.assertEqual(endpoint_literals, [])

        playwright_config = (E2E_ROOT / "playwright.config.ts").read_text(
            encoding="utf-8"
        )
        self.assertIn(
            "import { sidecarBaseUrl } from './helpers/sidecar.js';",
            playwright_config,
        )
        self.assertIn("use: { baseURL: sidecarBaseUrl() }", playwright_config)
        self.assertIn(
            "testIgnore: /tests\\/desktop\\/acceptance\\.spec\\.ts/",
            playwright_config,
        )

    def test_sandbox_and_runner_share_the_dev_sidecar_port(self) -> None:
        sandbox_setup = (ROOT / "scripts" / "e2e-sandbox-setup.sh").read_text(
            encoding="utf-8"
        )
        self.assertGreaterEqual(
            sandbox_setup.count("export CLUTCH_E2E_SIDECAR_PORT='8124'"),
            2,
        )
        self.assertEqual(
            sandbox_setup.count("export CLUTCH_E2E_FAKE_HYBRID='1'"),
            1,
        )
        self.assertEqual(
            sandbox_setup.count("export CLUTCH_RUNTIME_MODE='hybrid'"),
            1,
        )

        runner = (ROOT / "scripts" / "run-e2e.sh").read_text(encoding="utf-8")
        self.assertNotIn("127.0.0.1:8123", runner)
        self.assertNotIn("--port 8123", runner)
        self.assertIn(
            'sidecar_port="${CLUTCH_E2E_SIDECAR_PORT:',
            runner,
        )
        self.assertIn('curl -sf "http://127.0.0.1:${sidecar_port}/health"', runner)

    def test_runner_cleans_background_processes_inside_the_logged_subshell(self) -> None:
        runner = (ROOT / "scripts" / "run-e2e.sh").read_text(encoding="utf-8")
        self.assertRegex(runner, r"\{\n\s+trap cleanup EXIT\n\s+echo \"=== API E2E ===\"")
        self.assertIn('(cd apps/desktop && pnpm dev) &', runner)
        self.assertIn('vite_pid=$!', runner)
        self.assertIn('if [[ -n "${vite_pid:-}" ]]', runner)
        self.assertIn('source "$root/scripts/e2e-processes.sh"', runner)
        self.assertIn('kill_process_tree "$tauri_pid"', runner)
        self.assertNotIn('disown "$tauri_pid"', runner)
        self.assertIn("pnpm test:visual-browser", runner)


if __name__ == "__main__":
    unittest.main()
