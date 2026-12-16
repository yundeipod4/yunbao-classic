#!/usr/bin/env python3
"""Generate the executable Presentation ABI from the active G2 dist-web bytes."""

from __future__ import annotations

import argparse
import ast
import hashlib
import html
import json
import re
import sys
from pathlib import Path
from typing import Iterator


ROOT = Path(__file__).resolve().parents[1]
REFERENCE_VERSION = "2.4.0"
REFERENCE_RELEASE = "f26e4d91ef8d5d233f6c20b42a150f96924d4f5e"
DIST_ROOT = (
    Path.home()
    / "Library"
    / "Caches"
    / "kimi-code"
    / "web"
    / REFERENCE_VERSION
    / "darwin-arm64"
    / REFERENCE_RELEASE
    / "dist-web"
)
OUTPUT = (
    ROOT
    / "apps"
    / "desktop"
    / "src"
    / "uiContract"
    / "directDistPresentationAbi.generated.json"
)
DIST_ROOT_ROLE = (
    f"~/Library/Caches/kimi-code/web/{REFERENCE_VERSION}/darwin-arm64/"
    f"{REFERENCE_RELEASE}/dist-web"
)

TRACKED_SELECTORS = frozenset(
    {
        ":root",
        "html[data-color-scheme=dark]",
        ".activity-run",
        ".activity-run-head",
        ".activity-run-body",
        ".activity-run-items",
        ".mascot-canvas",
        ".mascot-canvas.ready",
        ".mascot-fallback",
        ".mascot-host",
        ".chat",
        ".chat-header",
        ".composer-card",
        ".composer",
        ".composer-attach",
        ".composer.expanded .ph",
        ".cin-wrap",
        ".input-row",
        ".toolbar",
        ".toolbar-left",
        ".toolbar-right",
        ".model-pill",
        ".newmsg-pill",
        ".stop",
        ".status-glyph",
        ".send",
        ".send svg",
        ".ch-id",
        ".ch-ws",
        ".ch-sep",
        ".ch-ses",
        ".ch-spacer",
        ".ch-menu",
        ".ctx-ring",
        ".dock-work-panel",
        ".sidebar-toggle-btn",
        ".app.macos-desktop .sidebar-toggle-btn",
        ".app.sidebar-collapsed .chat-header",
        ".app.sidebar-collapsed.macos-desktop .chat-header",
        ".pl",
        ".panel-tab-bar",
        ".ptb-tabs",
        ".ptb-tail",
        ".u-bub",
        ".u-bub .u-text",
        ".u-meta",
        ".u-turn",
        ".a-msg .msg",
        ".ph",
        ".ui-icon-button",
        ".ui-icon-button--sm",
        ".ui-icon-button--md",
        ".ui-icon-button--lg",
        ".ui-icon-button svg",
        ".ui-icon-button--sm svg",
        ".ui-icon-button--lg svg",
        ".ui-spinner--sm",
        ".ui-spinner--md",
        ".ui-spinner--lg",
        ".ui-panel-header",
        ".wi-label",
        ".wi-face",
        ".wi-eyes",
        ".wi-eye",
        ".working-indicator",
    }
)


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _is_escaped(text: str, index: int) -> bool:
    backslashes = 0
    cursor = index - 1
    while cursor >= 0 and text[cursor] == "\\":
        backslashes += 1
        cursor -= 1
    return backslashes % 2 == 1


def _find_unquoted(text: str, needle: str, start: int) -> int:
    quote: str | None = None
    escaped = False
    index = start
    while index < len(text):
        char = text[index]
        if quote is not None:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == quote:
                quote = None
        elif char in {"'", '"'} and not _is_escaped(text, index):
            quote = char
        elif text.startswith(needle, index):
            return index
        index += 1
    return -1


def _matching_brace(text: str, opening: int) -> int:
    depth = 1
    quote: str | None = None
    escaped = False
    index = opening + 1
    while index < len(text):
        char = text[index]
        if quote is not None:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == quote:
                quote = None
        elif char in {"'", '"'} and not _is_escaped(text, index):
            quote = char
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return index
        index += 1
    raise ValueError("Unbalanced CSS block")


def _matching_delimiter(
    text: str,
    opening: int,
    opener: str,
    closer: str,
) -> int:
    if text[opening] != opener:
        raise ValueError(f"Expected {opener!r} at offset {opening}")
    depth = 1
    quote: str | None = None
    escaped = False
    index = opening + 1
    while index < len(text):
        char = text[index]
        if quote is not None:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == quote:
                quote = None
        elif char in {"'", '"'} and not _is_escaped(text, index):
            quote = char
        elif char == opener:
            depth += 1
        elif char == closer:
            depth -= 1
            if depth == 0:
                return index
        index += 1
    raise ValueError(f"Unbalanced {opener}{closer} block")


def _split_top_level(text: str, delimiter: str = ",") -> list[str]:
    pieces: list[str] = []
    quote: str | None = None
    escaped = False
    depths = {"(": 0, "[": 0, "{": 0}
    closing = {")": "(", "]": "[", "}": "{"}
    start = 0
    for index, char in enumerate(text):
        if quote is not None:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == quote:
                quote = None
            continue
        if char in {"'", '"'} and not _is_escaped(text, index):
            quote = char
        elif char in depths:
            depths[char] += 1
        elif char in closing:
            opener = closing[char]
            depths[opener] = max(0, depths[opener] - 1)
        elif char == delimiter and not any(depths.values()):
            pieces.append(text[start:index])
            start = index + 1
    pieces.append(text[start:])
    return pieces


def _split_top_level_pair(text: str, delimiter: str) -> tuple[str, str]:
    pieces = _split_top_level(text, delimiter)
    if len(pieces) < 2:
        raise ValueError(f"Missing top-level {delimiter!r} in {text[:80]!r}")
    return pieces[0], delimiter.join(pieces[1:])


def _decode_js_string(value: str) -> str:
    if value.startswith('"'):
        decoded = json.loads(value)
    else:
        decoded = ast.literal_eval(value)
    if not isinstance(decoded, str):
        raise ValueError(f"Expected JavaScript string, got {value[:80]!r}")
    return decoded


def _parse_static_js(value: str) -> object:
    source = value.strip()
    if not source:
        raise ValueError("Empty JavaScript value")
    if source[0] in {"'", '"'}:
        return _decode_js_string(source)
    if source == "null":
        return None
    if source == "true":
        return True
    if source == "false":
        return False
    if re.fullmatch(r"-?\d+(?:\.\d+)?", source):
        return float(source) if "." in source else int(source)
    if source.startswith("[") and source.endswith("]"):
        return [
            _parse_static_js(item)
            for item in _split_top_level(source[1:-1])
            if item.strip()
        ]
    if source.startswith("{") and source.endswith("}"):
        result: dict[str, object] = {}
        for item in _split_top_level(source[1:-1]):
            if not item.strip():
                continue
            raw_key, raw_value = _split_top_level_pair(item, ":")
            key_source = raw_key.strip()
            key = (
                _decode_js_string(key_source)
                if key_source.startswith(("'", '"'))
                else key_source
            )
            result[key] = _parse_static_js(raw_value)
        return result
    call = re.fullmatch(r"([A-Za-z_$][\w$]*)\((.*)\)", source, re.DOTALL)
    if call:
        return {
            "$call": call.group(1),
            "args": [
                _parse_static_js(item)
                for item in _split_top_level(call.group(2))
                if item.strip()
            ],
        }
    if source == "void 0":
        return None
    raise ValueError(f"Unsupported static JavaScript value: {source[:120]!r}")


def _svg_attributes(attributes: object) -> str:
    if attributes is None:
        return ""
    if not isinstance(attributes, dict):
        raise ValueError(f"SVG attributes must be an object, got {attributes!r}")
    rendered: list[str] = []
    for name, value in attributes.items():
        if value is None or value is False:
            continue
        if value is True:
            rendered.append(name)
            continue
        rendered.append(f'{name}="{html.escape(str(value), quote=True)}"')
    return f" {' '.join(rendered)}" if rendered else ""


def _render_static_svg(node: object) -> str:
    if node is None:
        return ""
    if isinstance(node, str):
        return html.escape(node)
    if isinstance(node, list):
        return "".join(_render_static_svg(child) for child in node)
    if not isinstance(node, dict) or "$call" not in node:
        raise ValueError(f"Unsupported static SVG node: {node!r}")
    call = node["$call"]
    args = node.get("args")
    if not isinstance(args, list):
        raise ValueError(f"Malformed {call!r} call")
    # The fixed 2.4.0 module's createStaticVNode and createElementVNode bindings.
    # Unknown bindings fail instead of accepting any minified function call.
    if call == "Lu":
        if not args or not isinstance(args[0], str):
            raise ValueError("Static Vue HTML node has no string body")
        return args[0]
    if call != "C" or not args or not isinstance(args[0], str):
        raise ValueError(f"Unsupported Vue SVG call: {call!r}")
    tag = args[0]
    attributes = args[1] if len(args) > 1 else None
    children = args[2] if len(args) > 2 else None
    opening = f"<{tag}{_svg_attributes(attributes)}"
    if children is None:
        return f"{opening}/>"
    return f"{opening}>{_render_static_svg(children)}</{tag}>"


def icon_registry_contract(script: str) -> dict[str, dict[str, object]]:
    registry: dict[str, dict[str, object]] = {}
    component_pattern = re.compile(
        r'const\s+[A-Za-z_$][\w$]*=[A-Za-z_$][\w$]*\('
        r'\{name:"(kimi-[^"]+)",render:([A-Za-z_$][\w$]*)\}\)'
    )
    for component_match in component_pattern.finditer(script):
        component_name, render_function = component_match.groups()
        function_matches = list(
            re.finditer(
                rf"function\s+{re.escape(render_function)}\([^)]*\)\{{",
                script[: component_match.start()],
            )
        )
        if not function_matches:
            raise ValueError(f"Missing render function for {component_name}")
        function_match = function_matches[-1]
        function_opening = function_match.end() - 1
        function_closing = _matching_brace(script, function_opening)
        function_body = script[function_opening + 1 : function_closing]

        root_attributes_name = required_match(
            r'[A-Za-z_$][\w$]*\("svg",([A-Za-z_$][\w$]*),',
            function_body,
            f"{component_name} SVG attributes",
        ).group(1)
        attributes_marker = f"{root_attributes_name}={{"
        attributes_start = script.rfind(
            attributes_marker,
            0,
            function_match.start(),
        )
        if attributes_start < 0:
            raise ValueError(f"Missing SVG root attributes for {component_name}")
        attributes_opening = attributes_start + len(root_attributes_name) + 1
        attributes_closing = _matching_brace(script, attributes_opening)
        root_attributes = _parse_static_js(
            script[attributes_opening : attributes_closing + 1]
        )
        if not isinstance(root_attributes, dict):
            raise ValueError(f"Malformed SVG root attributes for {component_name}")

        static_marker = "t[0]=["
        static_start = function_body.find(static_marker)
        if static_start < 0:
            raise ValueError(f"Missing static SVG body for {component_name}")
        static_opening = static_start + len(static_marker) - 1
        static_closing = _matching_delimiter(
            function_body,
            static_opening,
            "[",
            "]",
        )
        static_nodes = _parse_static_js(
            function_body[static_opening : static_closing + 1]
        )
        body = _render_static_svg(static_nodes)
        icon_name = component_name.removeprefix("kimi-")
        if icon_name in registry:
            raise ValueError(f"Duplicate active dist-web icon: {component_name}")
        view_box = root_attributes.get("viewBox")
        if not isinstance(view_box, str):
            raise ValueError(f"Missing viewBox for {component_name}")
        registry[icon_name] = {
            "componentName": component_name,
            "viewBox": view_box,
            # Reference fingerprints track upstream changes. Only licensed local
            # artwork is shipped, including in the source distribution.
            "sha256": hashlib.sha256(body.encode("utf-8")).hexdigest(),
        }
    return dict(sorted(registry.items()))


def _split_unquoted(text: str, delimiter: str) -> list[str]:
    pieces: list[str] = []
    quote: str | None = None
    escaped = False
    parens = 0
    start = 0
    for index, char in enumerate(text):
        if quote is not None:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == quote:
                quote = None
            continue
        if char in {"'", '"'} and not _is_escaped(text, index):
            quote = char
        elif char == "(":
            parens += 1
        elif char == ")":
            parens = max(0, parens - 1)
        elif char == delimiter and parens == 0:
            pieces.append(text[start:index])
            start = index + 1
    pieces.append(text[start:])
    return pieces


def _normalize_selector(selector: str) -> str:
    selector = re.sub(r"\[data-v-[^\]]+\]", "", selector)
    selector = re.sub(r"\s+", " ", selector.strip())
    return selector


def _normalize_scope(scope: str) -> str:
    return re.sub(r"\s+", "", scope.strip())


def _declarations(body: str) -> dict[str, str]:
    declarations: dict[str, str] = {}
    for item in _split_unquoted(body, ";"):
        if ":" not in item:
            continue
        name, value = item.split(":", 1)
        name = name.strip()
        value = value.strip()
        if name and value:
            declarations[name] = value
    return dict(sorted(declarations.items()))


def iter_css_rules(css: str, scope: str = "global") -> Iterator[dict[str, object]]:
    index = 0
    while index < len(css):
        opening = _find_unquoted(css, "{", index)
        if opening < 0:
            return
        prelude = css[index:opening].strip()
        closing = _matching_brace(css, opening)
        body = css[opening + 1 : closing]
        index = closing + 1
        if not prelude:
            continue
        if prelude.startswith(("@media", "@supports", "@container", "@layer")):
            nested_scope = _normalize_scope(prelude)
            if scope != "global":
                nested_scope = f"{scope} && {nested_scope}"
            yield from iter_css_rules(body, nested_scope)
            continue
        if prelude.startswith("@"):
            continue

        declarations = _declarations(body)
        if not declarations:
            continue
        selectors = {
            _normalize_selector(selector)
            for selector in _split_unquoted(prelude, ",")
        }
        for selector in sorted(selectors & TRACKED_SELECTORS):
            yield {
                "scope": scope,
                "selector": selector,
                "declarations": declarations,
            }


def required_match(pattern: str, text: str, label: str, flags: int = 0) -> re.Match[str]:
    match = re.search(pattern, text, flags)
    if not match:
        raise ValueError(f"Active dist-web does not expose {label}")
    return match


def active_asset(index_html: str, pattern: str, label: str) -> str:
    path = required_match(pattern, index_html, label, re.IGNORECASE).group(1)
    return path.lstrip("/")


def _first_declaration(
    rules: list[dict[str, object]], selector: str, property_name: str
) -> str:
    for rule in rules:
        if rule["scope"] != "global" or rule["selector"] != selector:
            continue
        declarations = rule["declarations"]
        if isinstance(declarations, dict):
            value = declarations.get(property_name)
            if isinstance(value, str):
                return value
    raise ValueError(f"Active dist-web does not expose {selector} {property_name}")


def working_indicator_contract(
    script: str,
    css_rules: list[dict[str, object]],
) -> dict[str, object]:
    required_match(r'__name:"WorkingIndicator"', script, "WorkingIndicator component")
    required_match(r'class:"wi-face"', script, "WorkingIndicator CSS face")
    return {
        "component": "WorkingIndicator",
        "implementation": "css-face",
        "width": _first_declaration(css_rules, ".wi-face", "width"),
        "height": _first_declaration(css_rules, ".wi-face", "height"),
        "radius": _first_declaration(css_rules, ".wi-face", "border-radius"),
        "gap": _first_declaration(css_rules, ".working-indicator", "gap"),
    }


def generate_contract(
    dist_root: Path = DIST_ROOT,
    dist_root_role: str = DIST_ROOT_ROLE,
) -> dict[str, object]:
    index_path = dist_root / "index.html"
    index_html = index_path.read_text(encoding="utf-8")
    script_relative = active_asset(
        index_html,
        r'<script[^>]+src=["\']([^"\']*/assets/index-[^"\']+\.js)["\']',
        "application script",
    )
    stylesheet_relative = active_asset(
        index_html,
        r'<link[^>]+href=["\']([^"\']+\.css)["\']',
        "application stylesheet",
    )
    script_path = dist_root / script_relative
    stylesheet_path = dist_root / stylesheet_relative
    boot_path = dist_root / "boot.js"
    script = script_path.read_text(encoding="utf-8")
    css = stylesheet_path.read_text(encoding="utf-8")
    css_rules = list(iter_css_rules(css))
    icon_registry = icon_registry_contract(script)
    icon_names = sorted(
        entry["componentName"] for entry in icon_registry.values()
    )

    return {
        "schemaVersion": 1,
        "authority": {
            "kind": "direct-dist-generated-abi",
            "conflictRule": "direct-dist-web-wins",
            "directDistRoot": dist_root_role,
            "referenceVersion": REFERENCE_VERSION,
        },
        "artifacts": {
            "index": {"path": "index.html", "sha256": sha256(index_path)},
            "boot": {"path": "boot.js", "sha256": sha256(boot_path)},
            "script": {"path": script_relative, "sha256": sha256(script_path)},
            "stylesheet": {
                "path": stylesheet_relative,
                "sha256": sha256(stylesheet_path),
            },
        },
        "css": {
            "trackedSelectors": sorted(TRACKED_SELECTORS),
            "rules": css_rules,
        },
        "javascript": {
            "workingIndicator": working_indicator_contract(script, css_rules),
            "iconComponentNames": icon_names,
            "iconRegistry": icon_registry,
        },
    }


def rendered_contract() -> str:
    return json.dumps(generate_contract(), ensure_ascii=False, indent=2) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--stdout", action="store_true")
    args = parser.parse_args()

    rendered = rendered_contract()
    if args.stdout:
        sys.stdout.write(rendered)
        return 0
    if args.check:
        if not OUTPUT.exists():
            print(f"G2 Presentation ABI is missing: {OUTPUT.relative_to(ROOT)}", file=sys.stderr)
            return 1
        if OUTPUT.read_text(encoding="utf-8") != rendered:
            print(
                "G2 Presentation ABI drifted; run scripts/g2_presentation_abi.py",
                file=sys.stderr,
            )
            return 1
        print("G2 Presentation ABI: current")
        return 0

    OUTPUT.write_text(rendered, encoding="utf-8")
    print(f"wrote {OUTPUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
