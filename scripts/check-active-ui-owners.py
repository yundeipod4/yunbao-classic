#!/usr/bin/env python3
"""Report and guard the active Yunbao desktop UI import graph.

The release boundary is the graph reachable from apps/desktop/src/main.tsx.
Files mentioned only by tests, dead compatibility owners and generated output are
reported separately so cleanup never guesses from filenames alone.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable


SOURCE_ROOT = Path("apps/desktop/src")
ENTRYPOINT = SOURCE_ROOT / "main.tsx"
PRODUCT_SURFACE_MANIFEST = SOURCE_ROOT / "uiContract" / "productSurfaceManifest.ts"
UPSTREAM_MESSAGE_CONTRACT = Path("docs/upstream-message-sync.v1.json")
SOURCE_EXTENSIONS = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs")
GENERATED_PARTS = {
    "dist",
    "generated",
    "node_modules",
    "target",
    ".vite",
    ".vite-temp",
    "coverage",
}
RETIRED_UI_OWNERS = {
    "apps/desktop/src/components/AgentLiveActivity.tsx",
    "apps/desktop/src/components/AgentCliCapabilityDetails.tsx",
    "apps/desktop/src/components/BackgroundJobsBar.tsx",
    "apps/desktop/src/components/chatAgentCard.tsx",
    "apps/desktop/src/components/ChatDockAccessoryRail.tsx",
    "apps/desktop/src/components/ChatTerminalView.tsx",
    "apps/desktop/src/components/SubtaskCardView.tsx",
    "apps/desktop/src/components/TerminalPanel.tsx",
    "apps/desktop/src/components/TodoCardView.tsx",
    "apps/desktop/src/components/YunbaoAssistantMark.tsx",
    "apps/desktop/src/components/terminal-orchestra/DispatchConfirmCard.tsx",
}
PRESENTATION_ENTRYPOINTS = {
    "apps/desktop/src/App.tsx",
    "apps/desktop/src/sidebar.tsx",
    "apps/desktop/src/services/commandDispatchUtils.ts",
}
RUNTIME_NEUTRAL_BOUNDARY_MODULES = {
    "apps/desktop/src/App.tsx",
    "apps/desktop/src/services/yunbaoRuntimeCommands.ts",
    "apps/desktop/src/services/yunbaoRuntimeComposition.ts",
    "apps/desktop/src/services/yunbaoRuntimePort.ts",
}
CLUTCH_RUNTIME_LEAK = re.compile(
    r"\b(?:ClutchState|clutchStore|useClutchState)\b"
    r"|\bfrom\s*['\"][^'\"]*clutchState['\"]"
)
LEGACY_MESSAGE_WIRE_FIELD = re.compile(
    r"\b(?:assistant_stream|live_response|live_reasoning|content_blocks|"
    r"pending_tool_steps|tool_steps|background_jobs)\b"
)
LEGACY_MESSAGE_WIRE_BOUNDARIES = {
    "apps/desktop/src/services/clutchRuntimeDecoder.ts",
    "apps/desktop/src/services/clutchState.ts",
    "apps/desktop/src/services/clutchStateUtils.ts",
    "apps/desktop/src/services/structuredStateNormalization.ts",
}
RETIRED_VISUAL_STACK_OWNER = re.compile(
    r"\buseRiveMascot\b|\briveMascotRuntime\b|"
    r"\byunbao_working\.riv\b|(?:public/|['\"]/)?rive/rive(?:_fallback)?\.wasm\b"
)
RETIRED_PRESENTATION_ADOPTION = re.compile(
    r"\b(?:exact-presentation-adopt|interaction-adapt|"
    r"no-equivalent-compose-g2-primitives)\b"
)
VERSION_LABEL_PRESENTATION_AUTHORITY = re.compile(
    r"(?:PRESENTATION_AUTHORITY|presentationAuthority)[^\n]*"
    r"(?:g2-kimi-web-0\.39\.1|fixed G2 0\.39\.1)",
    re.IGNORECASE,
)
RAW_TYPOGRAPHY = re.compile(
    r"\bfont-(?:sans|serif)\b"
    r"|(?<![\w-])font-mono(?![\w-])"
    r"|(?<![\w-])(?:leading|tracking)-(?:none|tight|snug|normal|relaxed|loose|tighter|wide|wider|widest)(?![\w-])"
    r"|(?<![\w-])uppercase(?![\w-])"
    r"|(?<![\w-])text-(?:xs|sm|base|lg|xl|2xl|3xl)(?![\w-])"
    r"|text-\[(?:\d+(?:\.\d+)?)px\]"
    r"|--app-text-(?:xs|sm|base)"
)
RAW_FONT_WEIGHT = re.compile(
    r"(?<![\w-])font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)(?![\w-])"
)
OVERWEIGHT_PRODUCT_CHROME = re.compile(r"\bg2-weight-(?:heading|strong)\b")
PRODUCT_CHROME_WEIGHT_EXCEPTIONS = {
    # The shared Markdown renderer maps headings and <strong> to the fixed G2
    # reading hierarchy. Product chrome must stay regular/medium or consume a
    # semantic title class instead of borrowing Markdown emphasis.
    "apps/desktop/src/components/chatContentRender.tsx",
}
RAW_PALETTE = re.compile(
    r"(?<![\w-])(?:bg|text|border|ring|accent|fill|stroke|from|via|to)-"
    r"(?:black|white|zinc|neutral|slate|sky|blue|indigo|violet|rose|red|amber|yellow|green|emerald)"
    r"(?:-\d+)?(?:/(?:\d+|\[[^\]]+\]))?(?![\w-])"
    r"|(?:bg|text|border|ring|fill|stroke|from|via|to)-\[rgba\([^)]*\)\]"
)
MALFORMED_TAILWIND_TOKEN = re.compile(
    r"(?<![\w-])(?:bg|text|border|ring)-[^\s\"'`]+/[^\s\"'`/]+/[^\s\"'`]+"
    r"|(?<![\w-])(?:bg|text|border|ring)-(?:on-primary0|on-surface0|primary0)(?![\w-])"
)
ANONYMOUS_JSX_UTILITY_TOKEN = re.compile(
    r"^(?:(?:sm|md|lg|xl|hover|focus|focus-visible|disabled|group-hover):)*"
    r"(?:"
    r"flex(?:-(?:1|auto|initial|none|col|row|wrap|nowrap))?"
    r"|grid(?:-cols-\d+)?"
    r"|block|inline|inline-flex|hidden|relative|absolute|fixed|sticky"
    r"|items-[\w.-]+|justify-[\w.-]+|self-[\w.-]+|place-[\w.-]+"
    r"|gap-[\w.\[\]-]+|space-[xy]-[\w.\[\]-]+"
    r"|p[trblxy]?-[\w.\[\]-]+|m[trblxy]?-[\w.\[\]-]+"
    r"|w-[\w.\[\]/-]+|h-[\w.\[\]/-]+"
    r"|min-[wh]-[\w.\[\]/-]+|max-[wh]-[\w.\[\]/-]+"
    r"|overflow(?:-[xy])?-[\w.-]+|truncate|whitespace-[\w.-]+"
    r"|break-[\w.-]+|line-clamp-\d+"
    r"|rounded(?:-[\w.-]+)?|border(?:-[\w/.-]+)?"
    r"|bg-[^\s]+|text-[^\s]+|font-[\w.-]+|leading-[\w.\[\]-]+"
    r"|tracking-[\w.\[\]-]+|shadow(?:-[\w.-]+)?|ring(?:-[\w/.-]+)?"
    r"|opacity-[\w.\[\]-]+|transition(?:-[\w.-]+)?"
    r"|duration-[\w.\[\]-]+|ease-[\w.-]+"
    r"|translate-[xy]-[\w.\[\]-]+|scale-[\w.\[\]-]+|rotate-[\w.\[\]-]+"
    r"|cursor-[\w.-]+|select-[\w.-]+|pointer-events-[\w.-]+"
    r"|z-[\w.\[\]-]+|inset-[\w.\[\]-]+"
    r"|top-[\w.\[\]-]+|right-[\w.\[\]-]+"
    r"|bottom-[\w.\[\]-]+|left-[\w.\[\]-]+"
    r"|object-[\w.-]+|aspect-[\w/.[\]-]+"
    r"|grow|shrink(?:-0)?|basis-[\w.\[\]-]+|col-[\w.-]+|row-[\w.-]+"
    r"|group(?:/[\w.-]+)?"
    r")$"
)
LOCAL_SURFACE_BACKGROUND = re.compile(
    r"(?<![:\w-])bg-(?:surface-bright|surface-container(?:-low)?(?:/\d+)?|"
    r"status-(?:success|warning|error)-bg)(?![\w-])"
)
LOCAL_SURFACE_BORDER = re.compile(r"(?<![:\w-])border(?:-[\w/.-]+)?(?![\w-])")
LOCAL_SURFACE_LARGE_RADIUS = re.compile(r"\brounded-(?:lg|xl|2xl)\b")
LOCAL_SURFACE_SHADOW = re.compile(r"\bshadow-(?:xs|sm|md|lg|xl|2xl|3xs)\b")
BUTTON_STYLE_BRIDGE = re.compile(
    r"\bfrom\s*['\"][^'\"]*buttonStyles['\"]"
)
BUTTON_STYLE_BRIDGE_EXCEPTIONS = {
    "apps/desktop/src/components/ui/Button.tsx",
}
YUNBAO_ICON_TAG = re.compile(r"<YunbaoIcon\b[\s\S]{0,500}?/>")
LOCAL_ICON_SIZE = re.compile(
    r"(?<![\w-])(?:w|h)-(?:\d+(?:\.\d+)?|\[[^\]]+\])(?![\w-])"
    r"|text-\[(?:\d+(?:\.\d+)?)px\]"
)
LOCAL_ICON_TYPOGRAPHY = re.compile(
    r"\byunbao-product-(?:meta|code|control|body|heading|title)\b"
    r"|\bg2-weight-(?:regular|medium|heading|strong)\b"
)
INLINE_TYPOGRAPHY_VALUE = re.compile(
    r"\b(fontFamily|fontSize|lineHeight)\s*:\s*(['\"])([^'\"]+)\2"
)
INLINE_NUMERIC_TYPOGRAPHY = re.compile(r"\b(fontSize|lineHeight)\s*:\s*\d")
DIRECT_INLINE_STYLE_OBJECTS = (
    re.compile(r"\bstyle\s*=\s*\{\{([\s\S]*?)\}\}"),
    re.compile(r"\bstyle\s*:\s*\{([\s\S]*?)\}"),
)
INLINE_PRESENTATION_PROPERTY = re.compile(
    r"(?:^|,)\s*(?P<property>"
    r"width|height|minWidth|maxWidth|minHeight|maxHeight"
    r"|top|right|bottom|left|inset|position|display|overflow|overflowX|overflowY"
    r"|padding|paddingTop|paddingRight|paddingBottom|paddingLeft"
    r"|margin|marginTop|marginRight|marginBottom|marginLeft"
    r"|background|backgroundColor|color"
    r"|border|borderTop|borderRight|borderBottom|borderLeft"
    r"|borderColor|borderWidth|borderRadius|boxShadow|outline"
    r"|font|fontFamily|fontSize|fontStyle|fontWeight|lineHeight|letterSpacing"
    r"|textAlign|textDecoration|whiteSpace"
    r"|alignItems|alignSelf|justifyContent|justifySelf|gap|rowGap|columnGap"
    r"|flex|flexGrow|flexShrink|flexBasis|grid|gridTemplateColumns|gridTemplateRows"
    r"|opacity|transform|transformOrigin|transition|animation|zIndex"
    r"|cursor|pointerEvents|objectFit|objectPosition"
    r")\s*(?=:|,|$)"
)
INLINE_PRESENTATION_PROPERTY_EXCEPTIONS = {
    # Museum/cloud-map visualization colours and artifact stacking are data
    # encodings. Geometry and interaction state still flow through CSS vars.
    "apps/desktop/src/components/YunbaoFeaturePanel.tsx": {
        "background",
        "backgroundColor",
        "color",
        "zIndex",
    },
}
PALETTE_EXCEPTIONS = {
    # Museum and cloud-map encode data categories. Their chrome is semantic,
    # while the visualization colours remain an explicit product exception.
    "apps/desktop/src/components/YunbaoFeaturePanel.tsx",
}

IMPORT_PATTERNS = (
    re.compile(
        r"(?:import|export)\s+(?:type\s+)?[^;\"']*?\bfrom\s*[\"']([^\"']+)[\"']",
        re.MULTILINE,
    ),
    re.compile(r"\bimport\s*[\"']([^\"']+)[\"']", re.MULTILINE),
    re.compile(r"\bimport\s*\(\s*[\"']([^\"']+)[\"']\s*\)", re.MULTILINE),
    re.compile(
        r"\bnew\s+URL\(\s*[\"']([^\"']+)[\"']\s*,\s*import\.meta\.url\s*\)",
        re.MULTILINE,
    ),
)


@dataclass(frozen=True)
class Violation:
    kind: str
    path: str
    line: int
    chain: tuple[str, ...]

    def to_json(self) -> dict[str, object]:
        return {
            "kind": self.kind,
            "path": self.path,
            "line": self.line,
            "chain": list(self.chain),
        }


def is_test_file(path: Path) -> bool:
    name = path.name
    return ".test." in name or ".spec." in name or "__tests__" in path.parts


def is_generated(path: Path) -> bool:
    return any(part in GENERATED_PARTS for part in path.parts)


def relative(root: Path, path: Path) -> str:
    return path.relative_to(root).as_posix()


def candidate_paths(base: Path) -> Iterable[Path]:
    if base.suffix in SOURCE_EXTENSIONS:
        yield base
        return
    for extension in SOURCE_EXTENSIONS:
        # Import qualifiers such as `.windows` and `.worker` are part of the
        # module basename, not a file extension to replace.
        yield Path(f"{base}{extension}")
    for extension in SOURCE_EXTENSIONS:
        yield base / f"index{extension}"


def resolve_import(root: Path, importer: Path, specifier: str) -> Path | None:
    if specifier.startswith("@/"):
        base = root / SOURCE_ROOT / specifier[2:]
    elif specifier.startswith("."):
        base = importer.parent / specifier
    else:
        return None

    for candidate in candidate_paths(base):
        if candidate.is_file():
            return candidate.resolve()
    return None


def imported_modules(root: Path, path: Path) -> set[Path]:
    try:
        source = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return set()

    specifiers: set[str] = set()
    for pattern in IMPORT_PATTERNS:
        specifiers.update(pattern.findall(source))
    return {
        resolved
        for specifier in specifiers
        if (resolved := resolve_import(root, path, specifier)) is not None
    }


def walk_graph(
    graph: dict[Path, set[Path]], roots: Iterable[Path]
) -> tuple[set[Path], dict[Path, Path | None]]:
    visited: set[Path] = set()
    parent: dict[Path, Path | None] = {}
    queue: deque[Path] = deque()
    for root in roots:
        resolved = root.resolve()
        if not resolved.is_file() or resolved in visited:
            continue
        visited.add(resolved)
        parent[resolved] = None
        queue.append(resolved)

    while queue:
        current = queue.popleft()
        for dependency in sorted(graph.get(current, set())):
            if dependency in visited:
                continue
            visited.add(dependency)
            parent[dependency] = current
            queue.append(dependency)
    return visited, parent


def import_chain(
    root: Path, target: Path, parent: dict[Path, Path | None]
) -> tuple[str, ...]:
    chain: list[Path] = []
    current: Path | None = target
    while current is not None:
        chain.append(current)
        current = parent.get(current)
    chain.reverse()

    source_root = (root / SOURCE_ROOT).resolve()
    output: list[str] = []
    for path in chain:
        try:
            output.append(path.relative_to(source_root).as_posix())
        except ValueError:
            output.append(relative(root, path))
    return tuple(output)


def strip_js_comments(source: str) -> str:
    """Remove JS comments while preserving newlines and string literals."""

    output: list[str] = []
    index = 0
    quote: str | None = None
    escaped = False
    while index < len(source):
        char = source[index]
        following = source[index + 1] if index + 1 < len(source) else ""

        if quote is not None:
            output.append(char)
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == quote:
                quote = None
            index += 1
            continue

        if char in {"'", '"', "`"}:
            quote = char
            output.append(char)
            index += 1
            continue

        if char == "/" and following == "/":
            output.extend((" ", " "))
            index += 2
            while index < len(source) and source[index] != "\n":
                output.append(" ")
                index += 1
            continue

        if char == "/" and following == "*":
            output.extend((" ", " "))
            index += 2
            while index < len(source):
                if source[index] == "*" and index + 1 < len(source) and source[index + 1] == "/":
                    output.extend((" ", " "))
                    index += 2
                    break
                output.append("\n" if source[index] == "\n" else " ")
                index += 1
            continue

        output.append(char)
        index += 1
    return "".join(output)


def jsx_class_string_literals(source: str) -> list[tuple[str, int]]:
    """Return literal fragments owned by JSX ``className`` attributes.

    This intentionally scans the attribute expression rather than every source
    string: product values such as ``mode === 'fixed'`` are not UI owners unless
    they sit inside a className initializer. Template literals and conditional
    class fragments are both included.
    """

    literals: list[tuple[str, int]] = []
    attribute = re.compile(r"\bclassName\s*=")

    for match in attribute.finditer(source):
        index = match.end()
        while index < len(source) and source[index].isspace():
            index += 1
        if index >= len(source):
            continue

        if source[index] in {"'", '"'}:
            quote = source[index]
            start = index + 1
            index += 1
            escaped = False
            while index < len(source):
                char = source[index]
                if escaped:
                    escaped = False
                elif char == "\\":
                    escaped = True
                elif char == quote:
                    literals.append((source[start:index], start))
                    break
                index += 1
            continue

        if source[index] != "{":
            continue

        depth = 1
        index += 1
        quote: str | None = None
        quote_start = 0
        escaped = False
        while index < len(source) and depth > 0:
            char = source[index]
            if quote is not None:
                if escaped:
                    escaped = False
                elif char == "\\":
                    escaped = True
                elif char == quote:
                    literals.append((source[quote_start:index], quote_start))
                    quote = None
                index += 1
                continue

            if char in {"'", '"', "`"}:
                quote = char
                quote_start = index + 1
            elif char == "{":
                depth += 1
            elif char == "}":
                depth -= 1
            index += 1

    return literals


def legacy_icon_line(path: Path) -> int | None:
    try:
        source = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None
    source = strip_js_comments(source)
    for line_number, line in enumerate(source.splitlines(), start=1):
        if re.search(r"\bLegacyIcon\b", line):
            return line_number
    return None


def is_presentation_module(rel_path: str, path: Path) -> bool:
    return (
        rel_path in PRESENTATION_ENTRYPOINTS
        or (
            rel_path.startswith("apps/desktop/src/components/")
            and path.suffix in {".ts", ".tsx", ".js", ".jsx"}
        )
    )


def has_raw_inline_typography(line: str) -> bool:
    """Reject JS style/config metrics that bypass the shared G2 token layer."""

    if INLINE_NUMERIC_TYPOGRAPHY.search(line):
        return True
    for property_name, _, value in INLINE_TYPOGRAPHY_VALUE.findall(line):
        if property_name == "fontFamily":
            if value == "inherit" or value.startswith("var(--yunbao-font-"):
                continue
            return True
        if not value.startswith("var(--yunbao-"):
            return True
    return False


def direct_inline_presentation_lines(
    source: str, rel_path: str
) -> set[int]:
    """Find JSX style-object properties that bypass the shared CSS owner.

    Runtime values are allowed only as CSS custom properties (for example
    ``--g2-panel-width``). Content renderers may still pass a precomputed
    ``style={...}`` object; this guard targets direct ``style={{ ... }}``
    presentation ownership in reachable product components.
    """

    allowed = INLINE_PRESENTATION_PROPERTY_EXCEPTIONS.get(rel_path, set())
    lines: set[int] = set()
    for style_pattern in DIRECT_INLINE_STYLE_OBJECTS:
        for style_match in style_pattern.finditer(source):
            style_body = style_match.group(1)
            for property_match in INLINE_PRESENTATION_PROPERTY.finditer(style_body):
                if property_match.group("property") in allowed:
                    continue
                offset = style_match.start(1) + property_match.start()
                lines.add(source.count("\n", 0, offset) + 1)
    return lines


def presentation_drift(path: Path, rel_path: str) -> list[tuple[str, int]]:
    """Return active raw UI shortcuts after comments have been removed."""

    if not is_presentation_module(rel_path, path):
        return []
    try:
        source = strip_js_comments(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError):
        return []

    issues: list[tuple[str, int]] = []
    anonymous_utility_lines: set[int] = set()
    for literal, offset in jsx_class_string_literals(source):
        for token in re.split(r"\s+", literal.strip()):
            if ANONYMOUS_JSX_UTILITY_TOKEN.fullmatch(token):
                anonymous_utility_lines.add(source.count("\n", 0, offset) + 1)
                break
    issues.extend(
        ("reachable anonymous JSX utility owner", line_number)
        for line_number in sorted(anonymous_utility_lines)
    )
    issues.extend(
        ("reachable raw inline presentation", line_number)
        for line_number in sorted(direct_inline_presentation_lines(source, rel_path))
    )
    for match in YUNBAO_ICON_TAG.finditer(source):
        tag = match.group(0)
        progress_has_local_animation = (
            re.search(r"\bname\s*=\s*['\"]progress_activity['\"]", tag) is not None
            and re.search(r"(?<![\w-])animate-spin(?![\w-])", tag) is not None
        )
        if (
            LOCAL_ICON_SIZE.search(tag)
            or LOCAL_ICON_TYPOGRAPHY.search(tag)
            or progress_has_local_animation
        ):
            line_number = source.count("\n", 0, match.start()) + 1
            issues.append(("reachable local YunbaoIcon size override", line_number))
    for line_number, line in enumerate(source.splitlines(), start=1):
        has_local_card = (
            LOCAL_SURFACE_BACKGROUND.search(line) is not None
            and LOCAL_SURFACE_BORDER.search(line) is not None
            and LOCAL_SURFACE_LARGE_RADIUS.search(line) is not None
        )
        has_local_elevated_shell = (
            LOCAL_SURFACE_LARGE_RADIUS.search(line) is not None
            and LOCAL_SURFACE_SHADOW.search(line) is not None
        )
        if has_local_card or has_local_elevated_shell:
            issues.append(("reachable local surface owner", line_number))
        if (
            rel_path not in BUTTON_STYLE_BRIDGE_EXCEPTIONS
            and BUTTON_STYLE_BRIDGE.search(line)
        ):
            issues.append(("reachable button style bridge", line_number))
        if RAW_TYPOGRAPHY.search(line):
            issues.append(("reachable raw typography", line_number))
        if RAW_FONT_WEIGHT.search(line):
            issues.append(("reachable raw font weight", line_number))
        if has_raw_inline_typography(line):
            issues.append(("reachable raw inline typography", line_number))
        if (
            rel_path not in PRODUCT_CHROME_WEIGHT_EXCEPTIONS
            and OVERWEIGHT_PRODUCT_CHROME.search(line)
            # CodeMirror/other content renderers express semantic Markdown
            # weights as JS style values. They are content grammar, not a
            # class-based product-chrome override.
            and "fontWeight:" not in line
        ):
            issues.append(("reachable overweight product chrome", line_number))
        if rel_path not in PALETTE_EXCEPTIONS and RAW_PALETTE.search(line):
            issues.append(("reachable raw palette", line_number))
        if MALFORMED_TAILWIND_TOKEN.search(line):
            issues.append(("reachable malformed style token", line_number))
        if re.search(r"\btransition-all\b", line):
            issues.append(("reachable transition-all", line_number))
    return issues


def runtime_boundary_drift(path: Path, rel_path: str) -> int | None:
    """Reject Clutch state/store ownership outside the concrete Runtime boundary."""

    guarded = (
        rel_path in RUNTIME_NEUTRAL_BOUNDARY_MODULES
        or rel_path.startswith("apps/desktop/src/components/")
    )
    if not guarded:
        return None
    try:
        source = strip_js_comments(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError):
        return None
    for line_number, line in enumerate(source.splitlines(), start=1):
        if CLUTCH_RUNTIME_LEAK.search(line):
            return line_number
    return None


def active_residual_drift(path: Path, rel_path: str) -> list[tuple[str, int]]:
    """Reject obsolete presentation and wire owners in the active graph.

    Clutch transport normalization and the single decoder may still name wire
    fields. Every later Runtime-neutral, projection and presentation module
    must consume the canonical Yunbao contract instead.
    """

    try:
        source = strip_js_comments(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError):
        return []

    issues: list[tuple[str, int]] = []
    for line_number, line in enumerate(source.splitlines(), start=1):
        if RETIRED_VISUAL_STACK_OWNER.search(line):
            issues.append(("reachable retired visual stack owner", line_number))
        if (
            rel_path not in LEGACY_MESSAGE_WIRE_BOUNDARIES
            and LEGACY_MESSAGE_WIRE_FIELD.search(line)
        ):
            issues.append(("reachable legacy message wire field", line_number))
    return issues


def active_contract_residuals(path: Path) -> list[tuple[str, int]]:
    """Reject superseded vocabulary in executable/current machine contracts."""

    try:
        source = strip_js_comments(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError):
        return []

    issues: list[tuple[str, int]] = []
    for line_number, line in enumerate(source.splitlines(), start=1):
        if RETIRED_PRESENTATION_ADOPTION.search(line):
            issues.append(
                ("active contract uses retired presentation adoption", line_number)
            )
        if VERSION_LABEL_PRESENTATION_AUTHORITY.search(line):
            issues.append(
                (
                    "active contract uses version label as presentation authority",
                    line_number,
                )
            )
    return issues


def manifest_modules(root: Path) -> list[tuple[str, int]]:
    """Read primary owner/member paths from the executable surface manifest."""

    path = root / PRODUCT_SURFACE_MANIFEST
    if not path.is_file():
        return []
    source = strip_js_comments(path.read_text(encoding="utf-8"))
    owner_pattern = re.compile(
        r"['\"]((?:apps/desktop/src/)[^'\"]+\.(?:ts|tsx|js|jsx|mjs|cjs))['\"]"
    )
    modules: list[tuple[str, int]] = []
    for line_number, line in enumerate(source.splitlines(), start=1):
        modules.extend((match, line_number) for match in owner_pattern.findall(line))
    return modules


def manifest_requires_full_presentation_coverage(root: Path) -> bool:
    path = root / PRODUCT_SURFACE_MANIFEST
    if not path.is_file():
        return False
    source = strip_js_comments(path.read_text(encoding="utf-8"))
    return "'all-reachable-presentation'" in source or '"all-reachable-presentation"' in source


def is_reachable_presentation_module(root: Path, path: Path) -> bool:
    rel_path = relative(root, path)
    return (
        path.suffix in {".tsx", ".jsx"}
        and not is_test_file(path)
        and (
            rel_path in {
                "apps/desktop/src/App.tsx",
                "apps/desktop/src/sidebar.tsx",
            }
            or rel_path.startswith("apps/desktop/src/components/")
        )
    )


def build_report(root: Path) -> dict[str, object]:
    root = root.resolve()
    source_root = root / SOURCE_ROOT
    if not source_root.is_dir():
        raise FileNotFoundError(f"desktop source root does not exist: {source_root}")

    modules = {
        path.resolve()
        for path in source_root.rglob("*")
        if path.is_file()
        and path.suffix in SOURCE_EXTENSIONS
        and not path.name.endswith(".d.ts")
    }
    graph = {path: imported_modules(root, path) for path in modules}

    runtime, runtime_parent = walk_graph(graph, [root / ENTRYPOINT])
    test_roots = [path for path in modules if is_test_file(path)]
    test_reachable, _ = walk_graph(graph, test_roots)

    generated = {path for path in modules if is_generated(path)}
    test_files = set(test_roots)
    test_only = (test_reachable - runtime - test_files) - generated
    dead = modules - runtime - test_reachable - test_files - generated

    violations: list[Violation] = []
    for path in sorted(runtime):
        rel_path = relative(root, path)
        chain = import_chain(root, path, runtime_parent)
        line = legacy_icon_line(path)
        if line is not None:
            violations.append(Violation("reachable LegacyIcon", rel_path, line, chain))
        if rel_path in RETIRED_UI_OWNERS:
            violations.append(Violation("reachable retired owner", rel_path, 1, chain))
        if is_generated(path):
            violations.append(Violation("reachable generated UI", rel_path, 1, chain))
        runtime_leak_line = runtime_boundary_drift(path, rel_path)
        if runtime_leak_line is not None:
            violations.append(
                Violation(
                    "reachable Clutch Runtime boundary leak",
                    rel_path,
                    runtime_leak_line,
                    chain,
                )
            )
        for kind, line_number in active_residual_drift(path, rel_path):
            violations.append(Violation(kind, rel_path, line_number, chain))
        for kind, line_number in presentation_drift(path, rel_path):
            violations.append(Violation(kind, rel_path, line_number, chain))

    manifest_module_entries = manifest_modules(root)
    manifest_module_paths = {module for module, _ in manifest_module_entries}
    for module, manifest_line in manifest_module_entries:
        module_path = (root / module).resolve()
        if not module_path.is_file():
            violations.append(
                Violation(
                    "manifest presentation module is missing",
                    module,
                    manifest_line,
                    (PRODUCT_SURFACE_MANIFEST.as_posix(),),
                )
            )
        elif module_path not in runtime:
            violations.append(
                Violation(
                    "manifest presentation module is not reachable",
                    module,
                    manifest_line,
                    (ENTRYPOINT.as_posix(), "<not reachable>", module),
                )
            )

    if manifest_requires_full_presentation_coverage(root):
        for path in sorted(runtime):
            if not is_reachable_presentation_module(root, path):
                continue
            rel_path = relative(root, path)
            if rel_path in manifest_module_paths:
                continue
            violations.append(
                Violation(
                    "reachable presentation module is not registered",
                    rel_path,
                    1,
                    import_chain(root, path, runtime_parent),
                )
            )

    for contract_path in (PRODUCT_SURFACE_MANIFEST, UPSTREAM_MESSAGE_CONTRACT):
        absolute_contract_path = root / contract_path
        if not absolute_contract_path.is_file():
            continue
        for kind, line_number in active_contract_residuals(absolute_contract_path):
            violations.append(
                Violation(
                    kind,
                    contract_path.as_posix(),
                    line_number,
                    (contract_path.as_posix(),),
                )
            )

    def sorted_relative(paths: Iterable[Path]) -> list[str]:
        return sorted(relative(root, path) for path in paths)

    return {
        "entrypoint": ENTRYPOINT.as_posix(),
        "manifest_owners": sorted(manifest_module_paths),
        "reachable": sorted_relative(runtime),
        "test_only": sorted_relative(test_only),
        "dead": sorted_relative(dead),
        "generated": sorted_relative(generated),
        "dead_retired_owners": sorted(
            path for path in RETIRED_UI_OWNERS if path in sorted_relative(dead)
        ),
        "test_only_retired_owners": sorted(
            path for path in RETIRED_UI_OWNERS if path in sorted_relative(test_only)
        ),
        "violations": [violation.to_json() for violation in violations],
    }


def print_human_report(report: dict[str, object]) -> None:
    print(f"active UI entrypoint: {report['entrypoint']}")
    manifest_owners = report["manifest_owners"]
    assert isinstance(manifest_owners, list)
    print(f"manifest presentation modules: {len(manifest_owners)}")
    for category in ("reachable", "test_only", "dead", "generated"):
        paths = report[category]
        assert isinstance(paths, list)
        print(f"{category}: {len(paths)}")

    for path in report["dead_retired_owners"]:
        print(f"dead retired owner: {path}")
    for path in report["test_only_retired_owners"]:
        print(f"test-only retired owner: {path}")


def print_violations(report: dict[str, object]) -> None:
    violations = report["violations"]
    assert isinstance(violations, list)
    for item in violations:
        assert isinstance(item, dict)
        chain = item["chain"]
        assert isinstance(chain, list)
        print(
            f"active UI owner guard: {item['kind']} at "
            f"{item['path']}:{item['line']}\n"
            f"  import chain: {' -> '.join(chain)}",
            file=sys.stderr,
        )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--check", action="store_true")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        report = build_report(args.root)
    except FileNotFoundError as error:
        print(f"active UI owner guard: {error}", file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print_human_report(report)

    if args.check and report["violations"]:
        print_violations(report)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
