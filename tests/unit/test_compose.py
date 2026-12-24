from types import SimpleNamespace

import pytest

from runner.loadforge.runners.compose import ComposeLab


def test_compose_start_failure_still_tears_down(monkeypatch):
    lab = ComposeLab("compose.yml", "run-compose-failure")
    calls = []

    def failed_up():
        calls.append("up")
        raise RuntimeError("partial startup")

    monkeypatch.setattr(lab, "up", failed_up)
    monkeypatch.setattr(lab, "down", lambda: calls.append("down"))

    with pytest.raises(RuntimeError, match="partial startup"):
        lab.__enter__()

    assert calls == ["up", "down"]


def test_compose_network_url_resolves_published_port(monkeypatch):
    lab = ComposeLab("compose.yml", "run-port")
    monkeypatch.setattr(
        lab,
        "_run",
        lambda *args, **kwargs: SimpleNamespace(stdout="0.0.0.0:18080\n"),
    )

    assert lab.host_base_url("http://api:8000", "api") == "http://127.0.0.1:18080"


def test_compose_cleanup_failure_is_actionable(monkeypatch):
    lab = ComposeLab("compose.yml", "run-cleanup-failure")

    def failed_run(*args, **kwargs):
        raise OSError("docker unavailable")

    monkeypatch.setattr(lab, "_run", failed_run)
    with pytest.raises(RuntimeError, match="CLEANUP_FAILED.*lf_runcleanupfailure"):
        lab.down()
