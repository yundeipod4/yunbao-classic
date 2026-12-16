"""``python -m src.headless_cli`` command for CI and local automation."""

from __future__ import annotations

import argparse
import asyncio
import json
import sys


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run Yunbao Agent headlessly")
    parser.add_argument("-p", "--prompt", required=True)
    parser.add_argument("--workspace", default="")
    parser.add_argument("--agent-id", default="")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    from src.bg_jobs import bind_job_owner, shutdown_job_owner
    from src.headless_agent import run_headless_agent
    from src.main import _apply_bg_jobs_update

    async def run_standalone():
        # Scheduled turns already have the sidecar as their process owner.
        # A standalone CLI owns its children until their output is checkpointed.
        bind_job_owner(_apply_bg_jobs_update)
        try:
            return await run_headless_agent(
                prompt=args.prompt, workspace_path=args.workspace, agent_id=args.agent_id,
            )
        finally:
            await shutdown_job_owner(_apply_bg_jobs_update)

    result = asyncio.run(run_standalone())
    if args.json:
        print(
            json.dumps(
                {
                    "exit_code": result.exit_code,
                    "output": result.output,
                    "error": result.error,
                    "run_id": result.run_id,
                    "logs": result.logs,
                },
                ensure_ascii=False,
            )
        )
    else:
        if result.output:
            print(result.output)
        if result.error:
            print(f"{result.error['code']}: {result.error['message']}", file=sys.stderr)
        elif result.exit_code == 3:
            print("Awaiting approval", file=sys.stderr)
    return result.exit_code


if __name__ == "__main__":
    raise SystemExit(main())
