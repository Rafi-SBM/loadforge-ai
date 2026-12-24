from __future__ import annotations

import os
import subprocess
from pathlib import Path
from urllib.parse import urlparse, urlunparse


class ComposeLab:
    def __init__(
        self,
        compose_file: str | Path,
        run_id: str,
        cwd: str | Path = ".",
        scenario: str = "healthy",
        max_run_seconds: int | None = None,
    ):
        self.compose_file = Path(compose_file)
        self.run_id = run_id
        self.cwd = Path(cwd)
        self.scenario = scenario
        self.max_run_seconds = max_run_seconds
        self.project = f"lf_{run_id.replace('-', '')[:32]}"

    def _run(self, *args, timeout=120):
        environment = dict(os.environ)
        environment["LOADFORGE_SCENARIO"] = self.scenario
        return subprocess.run(
            [
                "docker",
                "compose",
                "-p",
                self.project,
                "-f",
                str(self.compose_file),
                *args,
            ],
            cwd=self.cwd,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=True,
            env=environment,
        )

    def up(self):
        timeout = min(600, self.max_run_seconds) if self.max_run_seconds else 600
        self._run("up", "-d", "--build", timeout=timeout)

    def down(self):
        try:
            self._run("down", "-v", timeout=180)
        except (OSError, subprocess.SubprocessError) as exc:
            raise RuntimeError(
                f"CLEANUP_FAILED: Compose project {self.project} could not be removed; "
                "inspect leaked containers, networks, and volumes"
            ) from exc

    def host_base_url(self, base_url: str, target_service: str) -> str:
        """Resolve a Compose-network URL to the published host port for k6."""
        parsed = urlparse(base_url)
        if parsed.hostname not in {target_service, "localhost", "127.0.0.1", "::1"}:
            return base_url
        if parsed.hostname in {"localhost", "127.0.0.1", "::1"}:
            return base_url
        container_port = parsed.port or (443 if parsed.scheme == "https" else 80)
        published = self._run("port", target_service, str(container_port), timeout=15)
        endpoint = next(
            (line.strip() for line in published.stdout.splitlines() if line.strip()), ""
        )
        if ":" not in endpoint:
            raise RuntimeError(
                f"published port unavailable for Compose service {target_service}"
            )
        host, port = endpoint.rsplit(":", 1)
        if host in {"0.0.0.0", "::"}:
            host = "127.0.0.1"
        return urlunparse(parsed._replace(netloc=f"{host}:{port}"))

    def __enter__(self):
        try:
            self.up()
        except BaseException:
            # Compose can create part of the project before failing.  Since
            # __exit__ is not called when __enter__ raises, tear down here too.
            try:
                self.down()
            except RuntimeError as cleanup_error:
                raise RuntimeError(str(cleanup_error)) from cleanup_error
            raise
        return self

    def __exit__(self, exc_type, exc, tb):
        self.down()
