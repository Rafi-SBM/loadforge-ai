from __future__ import annotations

import os
import sys

import httpx

from ..runners.errors import RunCancelled
from ..schemas.runner import RunnerEvent


def github_oidc_token(audience="loadforge-control") -> str | None:
    request_url = os.getenv("ACTIONS_ID_TOKEN_REQUEST_URL")
    request_token = os.getenv("ACTIONS_ID_TOKEN_REQUEST_TOKEN")
    if not request_url or not request_token:
        return None
    response = httpx.get(
        request_url,
        headers={"Authorization": f"Bearer {request_token}"},
        params={"audience": audience},
        timeout=10,
    )
    response.raise_for_status()
    return response.json().get("value")


class CallbackClient:
    def __init__(
        self, control_url: str, oidc_token: str, repository: str, workflow: str
    ):
        self.control_url = control_url.rstrip("/")
        self.oidc_token = oidc_token
        self.repository = repository
        self.workflow = workflow

    def send(self, event: RunnerEvent):
        response = httpx.post(
            self.control_url + "/api/internal/github/events",
            headers={"Authorization": f"Bearer {self.oidc_token}"},
            json={
                "run_id": event.run_id,
                "repository": self.repository,
                "workflow": self.workflow,
                "event": event.model_dump(mode="json"),
            },
            timeout=20,
        )
        if response.status_code == 409:
            try:
                if response.json().get("error") == "run_is_terminal":
                    raise RunCancelled("run cancelled by control plane")
            except ValueError:
                pass
        if response.status_code >= 400:
            print(
                f"[loadforge] control-plane callback rejected "
                f"({response.status_code}): {response.text}",
                file=sys.stderr,
            )
        response.raise_for_status()
