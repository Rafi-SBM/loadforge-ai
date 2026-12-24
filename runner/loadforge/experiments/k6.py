from __future__ import annotations

import json
import subprocess
import tempfile
import time
from pathlib import Path

from ..schemas import ExperimentSpec
from .compiler import compile_k6


def run_k6(
    spec: ExperimentSpec,
    base_url: str,
    cwd: str | Path = ".",
    timeout: int | None = None,
    should_cancel=None,
) -> dict:
    script = compile_k6(spec, workspace=cwd).replace(
        "http://target", base_url.rstrip("/")
    )
    with tempfile.TemporaryDirectory(prefix="loadforge-k6-") as directory:
        script_path = Path(directory) / "script.js"
        summary_path = Path(directory) / "summary.json"
        script_path.write_text(script)
        command = ["k6", "run", "--summary-export", str(summary_path), str(script_path)]
        process = subprocess.Popen(
            command,
            cwd=Path(cwd),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        started = time.monotonic()
        limit = timeout or spec.duration_seconds + 30
        while process.poll() is None:
            if should_cancel and should_cancel():
                process.kill()
                process.communicate()
                from ..runners.errors import RunCancelled

                raise RunCancelled("run cancelled by control plane")
            if time.monotonic() - started >= limit:
                process.kill()
                stdout, stderr = process.communicate()
                raise subprocess.TimeoutExpired(command, limit, stdout, stderr)
            time.sleep(0.25)
        stdout, stderr = process.communicate()
        completed = subprocess.CompletedProcess(
            command, process.returncode, stdout, stderr
        )
        if completed.returncode != 0:
            raise RuntimeError(f"k6 failed: {completed.stderr[-1000:]}")
        return (
            json.loads(summary_path.read_text())
            if summary_path.exists()
            else {"stdout": completed.stdout}
        )
