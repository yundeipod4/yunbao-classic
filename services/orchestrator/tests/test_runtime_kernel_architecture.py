"""Architecture gates for the chat persistence / shell queue runtime kernel."""

from __future__ import annotations

import ast
from pathlib import Path


SRC_ROOT = Path(__file__).parents[1] / "src"
RUNTIME_KERNEL = {
    "src.hybrid_concurrency",
    "src.plain_chat_pool_queue",
    "src.run_history",
    "src.run_state_store",
    "src.shell_session",
}
TOOL_RUNTIME_KERNEL = {
    "src.builtin_tools",
    "src.mcp_react",
    "src.subagent_runner",
}
AGENT_RUNTIME_KERNEL = {
    "src.agent_storage",
    "src.agent_type",
    "src.engine_router",
    "src.tools_status",
}
MODEL_RUNTIME_KERNEL = {
    "src.credentials.sources",
    "src.custom_models",
    "src.image_router",
    "src.models_config",
    "src.video_router",
}


def _module_imports(module_name: str) -> set[str]:
    source_path = SRC_ROOT / f"{module_name.removeprefix('src.').replace('.', '/')}.py"
    if not source_path.is_file():
        source_path = source_path.with_suffix("") / "__init__.py"
    tree = ast.parse(source_path.read_text(encoding="utf-8"))
    imports: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module:
            imports.add(node.module)
        elif isinstance(node, ast.Import):
            imports.update(alias.name for alias in node.names)
    return imports


def _production_modules() -> set[str]:
    modules: set[str] = set()
    for source_path in SRC_ROOT.rglob("*.py"):
        relative = source_path.relative_to(SRC_ROOT).with_suffix("")
        parts = list(relative.parts)
        if parts[-1] == "__init__":
            parts.pop()
        modules.add("src" + (f".{'.'.join(parts)}" if parts else ""))
    return modules


def _has_cycle(graph: dict[str, set[str]]) -> bool:
    visiting: set[str] = set()
    visited: set[str] = set()

    def visit(node: str) -> bool:
        if node in visiting:
            return True
        if node in visited:
            return False
        visiting.add(node)
        if any(visit(target) for target in graph[node]):
            return True
        visiting.remove(node)
        visited.add(node)
        return False

    return any(visit(node) for node in graph)


def test_chat_persistence_shell_queue_kernel_is_acyclic() -> None:
    """Core run recovery must not depend back on the queue or shell owner."""
    graph = {
        module: _module_imports(module) & RUNTIME_KERNEL
        for module in RUNTIME_KERNEL
    }

    assert not _has_cycle(graph), graph


def test_builtin_tool_and_subagent_kernel_is_acyclic() -> None:
    """Nested delegation receives the parent ReAct port; it cannot import it back."""
    graph = {
        module: _module_imports(module) & TOOL_RUNTIME_KERNEL
        for module in TOOL_RUNTIME_KERNEL
    }

    assert not _has_cycle(graph), graph


def test_agent_manager_and_engine_routing_kernel_is_acyclic() -> None:
    """Agent records and capability probes cannot import the execution router back."""
    graph = {
        module: _module_imports(module) & AGENT_RUNTIME_KERNEL
        for module in AGENT_RUNTIME_KERNEL
    }

    assert not _has_cycle(graph), graph


def test_model_credentials_and_media_routing_kernel_is_acyclic() -> None:
    """Media adapters receive a router; they cannot import model assembly back."""
    graph = {
        module: _module_imports(module) & MODEL_RUNTIME_KERNEL
        for module in MODEL_RUNTIME_KERNEL
    }

    assert not _has_cycle(graph), graph


def test_production_module_graph_is_acyclic() -> None:
    """Future feature syncs must not reintroduce partially initialized owners."""
    modules = _production_modules()
    modules.discard("src")
    graph = {
        module: _module_imports(module) & modules
        for module in modules
    }

    assert not _has_cycle(graph)


def test_websocket_assembly_does_not_own_plain_chat_fifo_lifecycle() -> None:
    """Queue admission and drain stay in ChatRunner, not the WebSocket route."""
    main_path = SRC_ROOT / "main.py"
    tree = ast.parse(main_path.read_text(encoding="utf-8"))
    imported_modules = {
        node.module
        for node in ast.walk(tree)
        if isinstance(node, ast.ImportFrom) and node.module
    }
    nested_function_names = {
        node.name for node in ast.walk(tree) if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef)
    }

    assert "src.chat_queue" not in imported_modules
    assert "_enqueue_plain_chat" not in nested_function_names
    assert "_drain_plain_chat_queue" not in nested_function_names
