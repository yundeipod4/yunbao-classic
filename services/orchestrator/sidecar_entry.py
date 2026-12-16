"""PyInstaller entrypoint — bundled Yunbao Workstation orchestrator sidecar."""

from __future__ import annotations

import asyncio
import os
from socket import socket
import sys

import uvicorn

class WorkstationServer(uvicorn.Server):
    async def shutdown(self, sockets: list[socket] | None = None) -> None:
        from src.pragma_task_host import shutdown_task_hosts

        # A live HTTP observer can only finish once its SDK host checkpoints.
        # Waiting for HTTP before closing the host deadlocks desktop quit.
        await asyncio.gather(super().shutdown(sockets), shutdown_task_hosts())


def main() -> None:
    if sys.argv[1:2] == ["--extract-pdf"]:
        from src.rich_read_util import pdf_worker_main

        pdf_worker_main(sys.argv[2:])
        return
    from src.main import app
    from src.chat_lifecycle_delivery import configure_delivery_diagnostics
    from src.storage_helper import get_storage_dir

    configure_delivery_diagnostics(get_storage_dir() / "logs")

    # Pass the app directly; packaged resources resolve from PyInstaller's runtime.
    # 端口 8125：与原版 Clutch.app（8123）隔离，避免双开时抢端口→token 错配→全部 401。
    port = int(os.environ.get("YUNBAO_SIDECAR_PORT", "8125"))
    if not 1 <= port <= 65535:
        raise ValueError("YUNBAO_SIDECAR_PORT must be between 1 and 65535")
    WorkstationServer(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="info")).run()


if __name__ == "__main__":
    main()
