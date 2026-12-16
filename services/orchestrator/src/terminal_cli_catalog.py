"""Shared CLI display names for Terminal Orchestra dispatch + lanes."""

from __future__ import annotations

import json
from typing import Any


# Claude Code's documented token stream. Keep this one protocol recipe shared
# by routing and the direct Hybrid wrapper; other CLIs retain their own output
# contracts (Codex already owns a separate JSONL parser).
CLAUDE_STREAM_JSON_ARGS: tuple[str, ...] = (
    "--dangerously-skip-permissions",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
)
CURATED_CLI_ROUTING_TYPES = frozenset(
    {
        "claude-cli",
        "codex-cli",
        "ollama-cli",
        "opencode-cli",
        "mimo-cli",
    }
)


def load_custom_cli_configs() -> dict[str, Any]:
    from src.storage_helper import get_storage_dir

    path = get_storage_dir() / "custom_clis.json"
    if not path.is_file():
        return {}
    try:
        configs = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}
    # These runtimes have curated/native owners and cannot be overridden by
    # an auto-detected shell recipe.
    if isinstance(configs, dict):
        for agent_type in CURATED_CLI_ROUTING_TYPES:
            configs.pop(agent_type, None)
    return configs if isinstance(configs, dict) else {}


def save_custom_cli_configs(configs: dict[str, Any]) -> None:
    from src.storage_helper import get_storage_dir

    path = get_storage_dir() / "custom_clis.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        path.write_text(json.dumps(configs, indent=2), encoding="utf-8")
    except Exception:
        pass


CLI_ROUTING_CONFIGS: dict[str, dict[str, Any]] = {
    "claude-cli": {
        "tool_id": "claude-cli",
        "binary_name": "claude",
        "conversation_mode": "separate",
        "prepend_system_prompt": False,
        "extra_args": list(CLAUDE_STREAM_JSON_ARGS),
        "prompt_flag": "-p",
    },
    "antigravity-cli": {
        "tool_id": "agy-cli",
        "binary_name": "agy",
        "conversation_mode": "none",
        "prepend_system_prompt": False,
        "extra_args": ["--dangerously-skip-permissions"],
        "prompt_flag": "-p",
        "supports_append_system_prompt": False,
    },
    "codex-cli": {
        "tool_id": "codex-cli",
        "binary_name": "codex",
        "conversation_mode": "history_only",
        "prepend_system_prompt": True,
        "extra_args": [
            "exec",
            "--skip-git-repo-check",
            "--dangerously-bypass-approvals-and-sandbox",
            "--json",
        ],
        "prompt_flag": "",
        "supports_append_system_prompt": False,
        "close_stdin": True,
    },
    "aider-cli": {
        "tool_id": "aider-cli",
        "binary_name": "aider",
        "conversation_mode": "none",
        "prepend_system_prompt": True,
        "extra_args": ["--yes-always"],
        "prompt_flag": "--message",
    },
    "rivet-cli": {
        "tool_id": "rivet-cli",
        "binary_name": "rivet",
        "conversation_mode": "none",
        "prepend_system_prompt": True,
        "extra_args": [],
        "prompt_flag": "-p",
        "supports_append_system_prompt": False,
    },
    "opencode-cli": {
        "tool_id": "opencode-cli",
        "binary_name": "opencode",
        "conversation_mode": "history_only",
        "prepend_system_prompt": True,
        "extra_args": ["run", "--auto"],
        "prompt_flag": "",
        "supports_append_system_prompt": False,
        "close_stdin": True,
    },
    "mimo-cli": {
        "tool_id": "mimo-cli",
        "binary_name": "mimo",
        "conversation_mode": "history_only",
        "prepend_system_prompt": True,
        "extra_args": ["run", "--dangerously-skip-permissions"],
        "prompt_flag": "",
        "supports_append_system_prompt": False,
        "close_stdin": True,
    },
    "codebuddy-cli": {
        "tool_id": "codebuddy-cli",
        "binary_name": "codebuddy",
        "conversation_mode": "separate",
        "prepend_system_prompt": False,
        "extra_args": ["--dangerously-skip-permissions"],
        "prompt_flag": "-p",
    },
    "zcode-cli": {
        "tool_id": "zcode-cli",
        "binary_name": "zcode",
        "conversation_mode": "history_only",
        "prepend_system_prompt": False,
        "extra_args": ["--json", "--mode", "yolo"],
        "prompt_flag": "-p",
        "supports_append_system_prompt": False,
    },
    "qoder-cli": {
        "tool_id": "qoder-cli",
        "binary_name": "qodercli",
        "conversation_mode": "separate",
        "prepend_system_prompt": False,
        "extra_args": ["--dangerously-skip-permissions"],
        "prompt_flag": "-p",
    },
    "devin-cli": {
        "tool_id": "devin-cli",
        "binary_name": "devin",
        "conversation_mode": "separate",
        "prepend_system_prompt": False,
        "extra_args": ["--permission-mode", "dangerous"],
        "prompt_flag": "-p",
    },
    "copilot-cli": {
        "tool_id": "copilot-cli",
        "binary_name": "copilot",
        "conversation_mode": "none",
        "prepend_system_prompt": True,
        "extra_args": [],
        "prompt_flag": "-p",
    },
    "trae-cli": {
        "tool_id": "trae-cli",
        "binary_name": "traecli",
        "conversation_mode": "separate",
        "prepend_system_prompt": False,
        "extra_args": ["--yolo"],
        "prompt_flag": "-p",
    },
    "grok-cli": {
        "tool_id": "grok-cli",
        "binary_name": "grok",
        "conversation_mode": "separate",
        "prepend_system_prompt": False,
        "extra_args": ["--dangerously-skip-permissions"],
        "prompt_flag": "-p",
        "supports_append_system_prompt": False,
    },
}

try:
    CLI_ROUTING_CONFIGS.update(load_custom_cli_configs())
except Exception:
    pass

CLI_TO_DISPLAY: dict[str, str] = {
    "claude-cli": "Claude Code",
    "opencode-cli": "OpenCode",
    "mimo-cli": "Mimo",
    "antigravity-cli": "Antigravity CLI",
    "codex-cli": "Codex CLI",
    "aider-cli": "Aider CLI",
    "codebuddy-cli": "CodeBuddy CLI",
    "cursor-cli": "Cursor",
    "rivet-cli": "Rivet CLI",
    "ollama-cli": "Ollama",
    "zcode-cli": "ZCode",
    "qoder-cli": "Qoder",
    "comate-cli": "Baidu Comate",
    "devin-cli": "Devin",
    "copilot-cli": "GitHub Copilot",
    "trae-cli": "Trae",
    "grok-cli": "Grok",
}

# Extra @-mention labels (longest-match wins in dispatch_parse).
DISPATCH_ALIASES: dict[str, str] = {
    "MiMo Code": "mimo-cli",
}

DISPLAY_TO_CLI: dict[str, str] = {v: k for k, v in CLI_TO_DISPLAY.items()}
DISPLAY_TO_CLI.update(DISPATCH_ALIASES)

KNOWN_DISPATCH_AGENTS = tuple(
    sorted({*CLI_TO_DISPLAY.values(), *DISPATCH_ALIASES.keys()}, key=len, reverse=True)
)
