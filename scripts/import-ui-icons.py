"""Import reviewed SVG subsets from unpacked open-source packages, offline.

See apps/desktop/public/icons/NOTICES.md for versions and usage. Runtime builds
use the committed JSON and need neither the packages nor a reference install.
"""

import argparse
import json
from pathlib import Path
import re
from xml.etree import ElementTree

UI = Path(__file__).resolve().parents[1] / "apps/desktop/src/components/ui"
# Product names remain stable even when an upstream icon is renamed.
LUCIDE = {name: name for name in """
    archive arrow-down arrow-left arrow-right arrow-up check chevron-down
    chevron-right chevron-up circle-check clock copy download file file-text
    folder folder-open folder-tree globe grip hand image info keyboard link
    list mail microscope minus music pause pencil play power search shield-question
    sliders target terminal undo user zoom-in zoom-out bolt code
    external-link file-plus git-fork git-pull-request pin quote plug bookmark
    circle cloud coffee rocket puzzle flag reply palette history infinity bold
    italic list-ordered hourglass highlighter tag sun newspaper lock map-pin box
    mic film save layout-grid school shield-check strikethrough table brackets
    upload eye eye-off snowflake
""".split()}
LUCIDE.update({
    "add": "plus", "at": "at-sign", "browser": "panels-top-left",
    "checkbox-checked": "square-check-big", "circle-empty": "circle",
    "close": "x", "collapse": "minimize-2", "comment": "message-square",
    "dark-mode": "moon", "edit": "square-pen", "expand": "maximize-2",
    "folder-jump": "folder-output", "follow-system": "monitor",
    "full-access": "shield-alert", "gen-title": "wand-sparkles",
    "histogram": "chart-column", "image-failed": "image-off",
    "key-command": "command", "key-enter": "corner-down-left", "key-plus": "plus",
    "light-mode": "sun", "model": "brain-circuit", "more": "ellipsis",
    "question": "circle-help", "robot": "bot", "screenshot": "scan",
    "send": "arrow-up", "setting": "settings", "side-chat": "messages-square",
    "sign-in": "log-in", "sign-out": "log-out", "task": "sparkles",
    "thinking": "lightbulb", "todo": "list-checks", "translate": "languages",
    "trash": "trash-2", "view-switch": "layout-list", "warning": "triangle-alert",
    "table-widen": "unfold-horizontal", "table-restore": "fold-horizontal",
    "sort": "arrow-down-wide-narrow", "attachment": "paperclip",
    "calendar-close": "calendar-x-2", "calendar-schedule": "calendar-clock",
    "calendar-todo": "calendar-check", "glob": "file-search",
    "star": "star", "star-outline": "star", "tool": "wrench",
    "chat-new": "message-circle-plus", "text-wrap": "wrap-text",
    "text-wrap-disabled": "text-align-justify", "list-numbers": "list-ordered",
    "settings": "settings", "log-in": "log-in", "folder-closed": "folder",
    "dots-horizontal": "ellipsis", "checkbox": "square-check",
    "checkbox-empty": "square", "delete": "trash-2", "delete-sweep": "list-x",
    "file-transfer": "file-input", "forum": "messages-square",
    "auction": "gavel", "node-tree": "network", "museum": "landmark",
    "stack": "layers", "lightbulb": "lightbulb", "markdown": "file-type",
    "monitoring": "chart-no-axes-combined", "restart": "rotate-ccw",
    "align-left": "text-align-start", "flask": "flask-conical",
    "seedling": "sprout", "swap": "arrow-left-right", "volume-mute": "volume-x",
})
# These drawings use named parts, not global SVG IDs. Several sidebar/window
# controls can be visible together. Their animated pivots live in index.css.
DRAWINGS = {
    "add-conversation": (
        '<path data-part="chat-outline" d="M12 3a9 9 0 0 0-7.9 13.3L3 21l4.7-1.1A9 9 0 1 0 12 3Z"/>'
        '<path data-part="chat-plus" d="M8.5 12h7M12 8.5v7"/>'
    ),
    "folder-plus": (
        '<path data-part="folder-outline" d="M21 10V8.7A1.7 1.7 0 0 0 19.3 7H11L8 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h8"/>'
        '<path data-part="folder-plus" d="M15.2 16.3h6.4m-3.2-3.2v6.4"/>'
    ),
    "circle-check-filled": (
        '<path fill="currentColor" fill-rule="evenodd" stroke="none" '
        'd="M12 2a10 10 0 1 1 0 20 10 10 0 1 1 0-20ZM6.4 12.3l3.9 4.1 7.4-7.3-1.5-1.5-5.9 5.9-2.4-2.6Z"/>'
    ),
    "stop": '<rect x="6" y="6" width="12" height="12" rx="2.4" stroke="none" fill="currentColor"/>',
    "tab-close-others": '<path d="M2.5 6.5h19M9 12l6 6m-6 0 6-6M3 11v7m18-7v7"/>',
    "tab-close-right": '<path d="M2.5 6.5h19M13 12l6 6m-6 0 6-6M6 11v7"/>',
    "tab-new-right": '<path d="M2.5 6.5h19M12 15h8m-4-4v8M6 11v7"/>',
}
for edge, divider, bar in (("left", 9.3, "bar"), ("right", 14.7, "rbar")):
    for action in ("", "-expand"):
        DRAWINGS[f"{edge}-panel{action}"] = (
            f'<rect data-part="{bar}-box" x="3" y="4" width="18" height="16" rx="3.5"/>'
            f'<path data-part="{bar}-divider" d="M{divider} 4.5v15"/>'
            f'<path data-part="{bar}-arrow{action}" d="M-1.2-2.6 1.5 0l-2.7 2.6"/>'
        )

LANGUAGES = """
    ada applescript assembly clojure cobol crystal dart dlang d docker dockerfile
    elixir erlang fortran groovy haskell julia lisp lua nim objectivec objectivecpp
    ocaml perl prolog r scala solidity svelte svg swift terraform vbnet plain
    javascript typescript jsx tsx html css scss json python ruby go java kotlin
    c cpp csharp php shell powershell sql yaml markdown xml rust vue mermaid unknown
""".split()
LANG_ALIASES = {
    "dlang": "d", "dockerfile": "docker", "objectivec": "objective-c",
    "objectivecpp": "objective-cpp", "jsx": "react", "tsx": "react-ts",
    "scss": "sass", "shell": "console", "sql": "database",
}
LANG_FALLBACKS = {"plain": "file-text", "vbnet": "file-code-2", "unknown": "file-code"}


def icon(source: str, glyph: str, body: str, width: int = 24, height: int = 24) -> dict[str, str]:
    """Only vector primitives are permitted in the static SVG outlet."""
    tree = ElementTree.fromstring(f"<svg>{body}</svg>")
    valid_tags = {"path", "g", "rect", "circle", "ellipse", "line", "polygon", "polyline"}
    valid_attrs = {
        "d", "cx", "cy", "x", "y", "x1", "x2", "y1", "y2", "points", "fill",
        "fill-rule", "opacity", "fill-opacity", "stroke", "stroke-linecap", "stroke-linejoin",
        "stroke-width", "stroke-miterlimit", "data-part", "height", "width", "r", "rx",
        "ry", "transform", "clip-rule",
    }
    for node in tree.iter():
        if node is tree:
            continue
        if node.tag not in valid_tags or node.attrib.keys() - valid_attrs:
            raise ValueError(f"{glyph}: unexpected {node.tag} or {node.attrib.keys() - valid_attrs}")
        if any(re.search(r"url\s*\(", value, re.I) for value in node.attrib.values()):
            raise ValueError(f"{glyph}: external reference")
    return {"source": source, "glyph": glyph, "viewBox": f"0 0 {width} {height}", "body": body}


def outline(source: str, glyph: str, body: str, *, filled: bool = False) -> dict[str, str]:
    fill = "currentColor" if filled else "none"
    return icon(
        source, glyph, f'<g stroke="currentColor" stroke-width="1.9" fill="{fill}" '
        f'stroke-linejoin="round" stroke-linecap="round">{body}</g>'
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("lucide", type=Path, help="lucide-static package directory")
    parser.add_argument("material", type=Path, help="material-icon-theme icons.json")
    args = parser.parse_args()
    version = json.loads((args.lucide / "package.json").read_text())["version"]
    if version != "0.577.0":
        raise ValueError(f"Unreviewed Lucide version {version}")
    material = json.loads(args.material.read_text(encoding="utf-8"))
    if material["prefix"] != "material-icon-theme":
        raise ValueError("Expected Material Icon Theme")

    def lucide(glyph: str, *, filled: bool = False) -> dict[str, str]:
        svg = (args.lucide / "icons" / f"{glyph}.svg").read_text(encoding="utf-8")
        body = re.split(r"<svg[^>]*>", svg)[1].split("</svg>")[0]
        return outline("lucide", glyph, "".join(line.strip() for line in body.splitlines()), filled=filled)

    ui = {key: lucide(name, filled=key == "star") for key, name in LUCIDE.items()}
    ui.update({key: outline("yunbao", key, body) for key, body in DRAWINGS.items()})
    code = {"code-copy": lucide("copy"), "code-copied": lucide("check")}
    for name in LANGUAGES:
        key = f"code-language-{name}"
        if name in LANG_FALLBACKS:
            code[key] = lucide(LANG_FALLBACKS[name])
            continue
        glyph = LANG_ALIASES.get(name, name)
        data = material["icons"][glyph]
        body = data["body"]
        if glyph == "kotlin":
            # Flat fill avoids a repeated document-wide gradient id in code blocks.
            body = re.sub(r'fill="url\(#[\w-]+\)"', 'fill="#9555e8"', body.split("</defs>")[-1])
        code[key] = icon(
            "material-icon-theme", glyph, body,
            data.get("width", material.get("width", 16)),
            data.get("height", material.get("height", 16)),
        )
    for filename, artwork in (("uiIcons.json", ui), ("markdownCodeIcons.json", code)):
        (UI / filename).write_text(
            json.dumps(artwork, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8"
        )


if __name__ == "__main__":
    main()
