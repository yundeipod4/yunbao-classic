from __future__ import annotations

import json
import subprocess
import tempfile
import unittest
from pathlib import Path


REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPOSITORY_ROOT / "scripts" / "check-active-ui-owners.py"


class ActiveUiOwnerGuardTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.src = self.root / "apps" / "desktop" / "src"
        (self.src / "components" / "ui").mkdir(parents=True)
        (self.src / "components" / "chat").mkdir(parents=True)
        (self.src / "services").mkdir(parents=True)
        (self.src / "generated").mkdir(parents=True)

        (self.src / "main.tsx").write_text(
            "import App from './App';\nvoid App;\n", encoding="utf-8"
        )
        (self.src / "App.tsx").write_text(
            """
import {LegacySurface} from '@/components/LegacySurface';
import './services/SafeRegistry';
const LazyPanel = import('./components/chat/LazyPanel');
void LegacySurface;
void LazyPanel;
""".strip(),
            encoding="utf-8",
        )
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "import {LegacyIcon} from './ui/LegacyIcon';\n"
            "export const LegacySurface = LegacyIcon;\n",
            encoding="utf-8",
        )
        (self.src / "components" / "ui" / "LegacyIcon.tsx").write_text(
            "export const LegacyIcon = () => null;\n", encoding="utf-8"
        )
        (self.src / "components" / "chat" / "LazyPanel.tsx").write_text(
            "export const LazyPanel = () => null;\n", encoding="utf-8"
        )
        (self.src / "services" / "SafeRegistry.ts").write_text(
            "/** Migrated from LegacyIcon names; this is documentation only. */\n"
            "export const iconName = 'check';\n",
            encoding="utf-8",
        )
        (self.src / "components" / "TodoCardView.tsx").write_text(
            "export const TodoCardView = () => null;\n", encoding="utf-8"
        )
        (self.src / "components" / "OnlyInTest.tsx").write_text(
            "export const OnlyInTest = () => null;\n", encoding="utf-8"
        )
        (self.src / "components" / "OnlyInTest.test.tsx").write_text(
            "import {OnlyInTest} from './OnlyInTest';\nvoid OnlyInTest;\n",
            encoding="utf-8",
        )
        (self.src / "generated" / "Artifact.tsx").write_text(
            "export const Artifact = () => null;\n", encoding="utf-8"
        )
        (self.src / "uiContract").mkdir(parents=True)
        (self.src / "uiContract" / "productSurfaceManifest.ts").write_text(
            """
export const PRODUCT_SURFACE_MANIFEST = [
  { id: 'shell', owners: ['apps/desktop/src/App.tsx'] },
] as const;
""".strip(),
            encoding="utf-8",
        )

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def run_guard(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["python3", str(SCRIPT), "--root", str(self.root), *args],
            check=False,
            capture_output=True,
            text=True,
        )

    def test_classifies_runtime_test_dead_and_generated_modules(self) -> None:
        completed = self.run_guard("--json")
        self.assertEqual(completed.returncode, 0, completed.stderr)
        report = json.loads(completed.stdout)

        self.assertIn("apps/desktop/src/App.tsx", report["reachable"])
        self.assertIn(
            "apps/desktop/src/components/chat/LazyPanel.tsx", report["reachable"]
        )
        self.assertIn(
            "apps/desktop/src/components/OnlyInTest.tsx", report["test_only"]
        )
        self.assertIn(
            "apps/desktop/src/components/TodoCardView.tsx", report["dead"]
        )
        self.assertIn(
            "apps/desktop/src/generated/Artifact.tsx", report["generated"]
        )

    def test_resolves_platform_qualified_module_names_without_dropping_the_qualifier(
        self,
    ) -> None:
        sidebar = self.src / "platform" / "chrome" / "sidebar"
        sidebar.mkdir(parents=True)
        (sidebar / "index.ts").write_text(
            "export {SidebarToggleWindows} from './SidebarToggle.windows';\n",
            encoding="utf-8",
        )
        (sidebar / "SidebarToggle.windows.tsx").write_text(
            "export const SidebarToggleWindows = () => null;\n",
            encoding="utf-8",
        )
        (self.src / "App.tsx").write_text(
            "import {SidebarToggleWindows} from './platform/chrome/sidebar';\n"
            "void SidebarToggleWindows;\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--json")

        self.assertEqual(completed.returncode, 0, completed.stderr)
        report = json.loads(completed.stdout)
        owner = "apps/desktop/src/platform/chrome/sidebar/SidebarToggle.windows.tsx"
        self.assertIn(owner, report["reachable"])
        self.assertNotIn(owner, report["dead"])

    def test_treats_vite_worker_urls_as_runtime_edges(self) -> None:
        workers = self.src / "workers"
        workers.mkdir(parents=True)
        (workers / "demo.worker.ts").write_text("void self;\n", encoding="utf-8")
        (self.src / "services" / "workerClient.ts").write_text(
            "export const worker = new Worker(\n"
            "  new URL('../workers/demo.worker.ts', import.meta.url),\n"
            ");\n",
            encoding="utf-8",
        )
        (self.src / "App.tsx").write_text(
            "import {worker} from './services/workerClient';\nvoid worker;\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--json")

        self.assertEqual(completed.returncode, 0, completed.stderr)
        report = json.loads(completed.stdout)
        worker = "apps/desktop/src/workers/demo.worker.ts"
        self.assertIn(worker, report["reachable"])
        self.assertNotIn(worker, report["dead"])

    def test_excludes_type_declaration_support_files_from_ui_owner_classes(self) -> None:
        declaration = "apps/desktop/src/vite-env.d.ts"
        (self.src / "vite-env.d.ts").write_text(
            '/// <reference types="vite/client" />\n',
            encoding="utf-8",
        )

        completed = self.run_guard("--json")

        self.assertEqual(completed.returncode, 0, completed.stderr)
        report = json.loads(completed.stdout)
        for category in ("reachable", "test_only", "dead", "generated"):
            self.assertNotIn(declaration, report[category])

    def test_check_rejects_reachable_legacy_icon_with_import_chain(self) -> None:
        completed = self.run_guard("--check")
        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable LegacyIcon", completed.stderr)
        self.assertIn(
            "main.tsx -> App.tsx -> components/LegacySurface.tsx",
            completed.stderr,
        )

    def test_check_does_not_reject_dead_retired_owner(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => null;\n", encoding="utf-8"
        )

        completed = self.run_guard("--check")
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("dead retired owner", completed.stdout)

    def test_check_rejects_reachable_retired_owner(self) -> None:
        (self.src / "App.tsx").write_text(
            "import {TodoCardView} from './components/TodoCardView';\n"
            "void TodoCardView;\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable retired owner", completed.stderr)
        self.assertIn("components/TodoCardView.tsx", completed.stderr)

    def test_check_rejects_reachable_component_importing_clutch_state(self) -> None:
        (self.src / "services" / "clutchState.ts").write_text(
            "export const clutchStore = {} as const;\n", encoding="utf-8"
        )
        (self.src / "components" / "RuntimeLeak.tsx").write_text(
            "import {clutchStore} from '../services/clutchState';\n"
            "export const RuntimeLeak = clutchStore;\n",
            encoding="utf-8",
        )
        (self.src / "App.tsx").write_text(
            "import {RuntimeLeak} from './components/RuntimeLeak';\n"
            "void RuntimeLeak;\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable Clutch Runtime boundary leak", completed.stderr)
        self.assertIn("components/RuntimeLeak.tsx", completed.stderr)

    def test_check_rejects_neutral_runtime_facade_importing_clutch_store(self) -> None:
        (self.src / "services" / "clutchState.ts").write_text(
            "export const clutchStore = {} as const;\n", encoding="utf-8"
        )
        (self.src / "services" / "yunbaoRuntimeCommands.ts").write_text(
            "import {clutchStore} from './clutchState';\n"
            "export const runtimeCommands = clutchStore;\n",
            encoding="utf-8",
        )
        (self.src / "App.tsx").write_text(
            "import {runtimeCommands} from './services/yunbaoRuntimeCommands';\n"
            "void runtimeCommands;\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable Clutch Runtime boundary leak", completed.stderr)
        self.assertIn("services/yunbaoRuntimeCommands.ts", completed.stderr)

    def test_check_rejects_legacy_wire_fields_outside_compatibility_boundary(self) -> None:
        (self.src / "services" / "projectionBypass.ts").write_text(
            "export const project = (state: unknown) => "
            "(state as { assistant_stream?: unknown }).assistant_stream;\n",
            encoding="utf-8",
        )
        (self.src / "App.tsx").write_text(
            "import {project} from './services/projectionBypass';\nvoid project;\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable legacy message wire field", completed.stderr)
        self.assertIn("services/projectionBypass.ts", completed.stderr)

    def test_check_accepts_legacy_wire_fields_in_the_decoder_boundary(self) -> None:
        (self.src / "services" / "clutchRuntimeDecoder.ts").write_text(
            "export const decode = (state: { assistant_stream?: unknown }) => "
            "state.assistant_stream;\n",
            encoding="utf-8",
        )
        (self.src / "App.tsx").write_text(
            "import {decode} from './services/clutchRuntimeDecoder';\nvoid decode;\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 0, completed.stderr)

    def test_check_rejects_reachable_retired_rive_hook_owner(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => useRiveMascot();\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable retired visual stack owner", completed.stderr)
        self.assertIn("components/LegacySurface.tsx", completed.stderr)

    def test_check_accepts_official_kimi_mascot_rive_runtime(self) -> None:
        (self.src / "lib").mkdir(parents=True)
        (self.src / "lib" / "rive.ts").write_text(
            "export { Rive } from '@rive-app/canvas';\n",
            encoding="utf-8",
        )
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "import {Rive} from '../lib/rive';\n"
            "export const KimiMascot = () => <canvas data-runtime={Rive.name} />;\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 0, completed.stderr)

    def test_check_rejects_retired_presentation_adoption_vocabulary(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => null;\n", encoding="utf-8"
        )
        (self.src / "uiContract" / "productSurfaceManifest.ts").write_text(
            "export const PRODUCT_SURFACE_MANIFEST = [\n"
            "  { id: 'shell', presentationAdoption: 'interaction-adapt', "
            "owners: ['apps/desktop/src/App.tsx'] },\n"
            "] as const;\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("active contract uses retired presentation adoption", completed.stderr)

    def test_check_rejects_version_label_as_presentation_authority(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => null;\n", encoding="utf-8"
        )
        (self.src / "uiContract" / "productSurfaceManifest.ts").write_text(
            "export const PRESENTATION_AUTHORITY = 'g2-kimi-web-0.39.1';\n"
            "export const PRODUCT_SURFACE_MANIFEST = [\n"
            "  { id: 'shell', owners: ['apps/desktop/src/App.tsx'] },\n"
            "] as const;\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("active contract uses version label as presentation authority", completed.stderr)

    def test_comments_that_name_legacy_icon_are_not_runtime_violations(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => null;\n", encoding="utf-8"
        )

        completed = self.run_guard("--check")
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertNotIn("SafeRegistry", completed.stderr)

    def test_check_rejects_manifest_owner_that_is_not_runtime_reachable(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => null;\n", encoding="utf-8"
        )
        (self.src / "uiContract" / "productSurfaceManifest.ts").write_text(
            """
export const PRODUCT_SURFACE_MANIFEST = [
  { id: 'shell', owners: ['apps/desktop/src/App.tsx'] },
  { id: 'stale', owners: ['apps/desktop/src/components/OnlyInTest.tsx'] },
] as const;
""".strip(),
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("manifest presentation module is not reachable", completed.stderr)
        self.assertIn("components/OnlyInTest.tsx", completed.stderr)

    def test_check_rejects_reachable_visual_module_without_surface_registration(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => null;\n", encoding="utf-8"
        )
        (self.src / "uiContract" / "productSurfaceManifest.ts").write_text(
            """
export const PRODUCT_SURFACE_COVERAGE = 'all-reachable-presentation' as const;
export const PRODUCT_SURFACE_MANIFEST = [
  { id: 'shell', owners: ['apps/desktop/src/App.tsx'], members: [] },
] as const;
""".strip(),
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable presentation module is not registered", completed.stderr)
        self.assertIn("components/LegacySurface.tsx", completed.stderr)

    def test_check_rejects_reachable_raw_presentation_shortcuts(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => "
            "<section className=\"bg-white text-neutral-500 text-xs font-sans\" />;\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable raw palette", completed.stderr)
        self.assertIn("reachable raw typography", completed.stderr)
        self.assertIn("components/LegacySurface.tsx", completed.stderr)

    def test_check_rejects_reachable_component_local_surface_owner(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => "
            '<section className="rounded-xl border border-outline-variant '
            'bg-surface-bright shadow-sm" />;\n',
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable local surface owner", completed.stderr)
        self.assertIn("components/LegacySurface.tsx", completed.stderr)

    def test_check_rejects_anonymous_layout_utilities_in_jsx_class_names(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => "
            '<section className="flex items-center gap-2 px-3" />;\n',
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable anonymous JSX utility owner", completed.stderr)
        self.assertIn("components/LegacySurface.tsx", completed.stderr)

    def test_check_rejects_direct_inline_presentation_properties(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => (\n"
            "  <section style={{ width: 240, background: '#fff', top: 12 }} />\n"
            ");\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable raw inline presentation", completed.stderr)
        self.assertIn("components/LegacySurface.tsx", completed.stderr)

    def test_check_rejects_spread_inline_presentation_properties(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => {\n"
            "  const shared = { style: { left: 12, top: 18 } };\n"
            "  return <section {...shared} />;\n"
            "};\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable raw inline presentation", completed.stderr)
        self.assertIn("components/LegacySurface.tsx", completed.stderr)

    def test_check_accepts_runtime_values_routed_through_css_custom_properties(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => (\n"
            "  <section style={{ '--g2-panel-width': '240px' }} />\n"
            ");\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 0, completed.stderr)

    def test_check_rejects_reachable_button_style_bridge_consumer(self) -> None:
        (self.src / "components" / "ui" / "buttonStyles.ts").write_text(
            "export const BTN_PRIMARY = 'g2-button';\n",
            encoding="utf-8",
        )
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "import {BTN_PRIMARY} from './ui/buttonStyles';\n"
            "export const LegacySurface = () => "
            '<button className={BTN_PRIMARY}>Save</button>;\n',
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable button style bridge", completed.stderr)
        self.assertIn("components/LegacySurface.tsx", completed.stderr)

    def test_check_accepts_reachable_semantic_presentation(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => "
            "<section className=\"g2-legacy-surface\" />;\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 0, completed.stderr)

    def test_check_rejects_retired_app_text_tier_on_reachable_ui(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => "
            "<section className=\"[font-size:var(--app-text-xs)]\" />;\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable raw typography", completed.stderr)
        self.assertIn("components/LegacySurface.tsx", completed.stderr)

    def test_check_rejects_component_local_mono_leading_tracking_and_case(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => "
            '<section className="font-mono leading-relaxed tracking-wide uppercase" />;\n',
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable raw typography", completed.stderr)
        self.assertIn("components/LegacySurface.tsx", completed.stderr)

    def test_check_rejects_inline_font_metrics_that_bypass_semantic_tokens(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const terminalOptions = {\n"
            "  fontFamily: 'JetBrains Mono, Menlo, monospace',\n"
            "  fontSize: 12,\n"
            "  lineHeight: '1.75',\n"
            "};\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable raw inline typography", completed.stderr)
        self.assertIn("components/LegacySurface.tsx", completed.stderr)

    def test_check_rejects_reachable_malformed_style_tokens(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => "
            "<section className=\"bg-primary/10/80 text-on-primary0\" />;\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable malformed style token", completed.stderr)
        self.assertIn("components/LegacySurface.tsx", completed.stderr)

    def test_check_rejects_markdown_heading_weight_on_product_chrome(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => "
            "<section className=\"yunbao-product-meta g2-weight-heading\" />;\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable overweight product chrome", completed.stderr)
        self.assertIn("components/LegacySurface.tsx", completed.stderr)

    def test_check_accepts_semantic_markdown_weight_in_content_style_config(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const markdownHeading = "
            "{ fontWeight: 'var(--yunbao-g2-weight-heading)' };\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 0, completed.stderr)

    def test_check_rejects_local_yunbao_icon_size_and_spinner_overrides(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => (\n"
            "  <YunbaoIcon name=\"progress_activity\"\n"
            "    className=\"animate-spin w-3 h-3 text-[11px] yunbao-product-control\" />\n"
            ");\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable local YunbaoIcon size override", completed.stderr)
        self.assertIn("components/LegacySurface.tsx", completed.stderr)

    def test_check_rejects_typography_classes_as_icon_size_owners(self) -> None:
        (self.src / "components" / "LegacySurface.tsx").write_text(
            "export const LegacySurface = () => (\n"
            "  <YunbaoIcon name=\"folder\" className=\"yunbao-product-title text-on-surface\" />\n"
            ");\n",
            encoding="utf-8",
        )

        completed = self.run_guard("--check")

        self.assertEqual(completed.returncode, 1)
        self.assertIn("reachable local YunbaoIcon size override", completed.stderr)
        self.assertIn("components/LegacySurface.tsx", completed.stderr)


if __name__ == "__main__":
    unittest.main()
