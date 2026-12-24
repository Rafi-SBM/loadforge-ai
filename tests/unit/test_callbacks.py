import pytest

from runner.loadforge.callbacks.client import CallbackClient
from runner.loadforge.runners.errors import RunCancelled
from runner.loadforge.schemas.runner import RunnerEvent


def test_github_terminal_callback_is_treated_as_cancellation(monkeypatch):
    class Response:
        status_code = 409

        def json(self):
            return {"error": "run_is_terminal"}

        def raise_for_status(self):
            raise AssertionError(
                "terminal cancellation should not reach raise_for_status"
            )

    monkeypatch.setattr(
        "runner.loadforge.callbacks.client.httpx.post",
        lambda *args, **kwargs: Response(),
    )
    client = CallbackClient("https://control.example", "oidc", "owner/repo", "workflow")
    event = RunnerEvent(
        run_id="run_1", seq=1, type="RUN_STARTED", payload={"mode": "demo"}
    )

    with pytest.raises(RunCancelled, match="control plane"):
        client.send(event)
