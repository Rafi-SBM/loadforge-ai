import pytest

from runner.loadforge.experiments.k6 import run_k6
from runner.loadforge.runners.errors import RunCancelled
from runner.loadforge.schemas import ExperimentSpec


def test_k6_terminates_when_control_plane_cancels(monkeypatch):
    class FakeProcess:
        returncode = -9

        def __init__(self, *args, **kwargs):
            self.killed = False

        def poll(self):
            return None if not self.killed else self.returncode

        def kill(self):
            self.killed = True

        def communicate(self):
            return "", ""

    process = FakeProcess()
    monkeypatch.setattr(
        "runner.loadforge.experiments.k6.subprocess.Popen",
        lambda *args, **kwargs: process,
    )

    with pytest.raises(RunCancelled, match="control plane"):
        run_k6(
            ExperimentSpec(target_rps=1, duration_seconds=1, scenario_id="checkout"),
            "http://127.0.0.1:8080",
            should_cancel=lambda: True,
        )
    assert process.killed is True
