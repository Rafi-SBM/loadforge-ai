from runner.loadforge.runners import faults


def test_payment_latency_uses_only_allowlisted_toxic(monkeypatch):
    calls = []
    monkeypatch.setattr(
        faults,
        "_request",
        lambda method, target, payload=None: calls.append((method, target, payload)),
    )

    faults.configure_faults("payment_latency")

    assert calls[0] == (
        "DELETE",
        "http://127.0.0.1:8474/proxies/payment/toxics/loadforge_payment_latency",
        None,
    )
    assert calls[-1][0:2] == (
        "POST",
        "http://127.0.0.1:8474/proxies/payment/toxics",
    )
    assert calls[-1][2]["type"] == "latency"
    assert calls[-1][2]["attributes"] == {"latency": 150, "jitter": 25}


def test_unknown_scenario_does_not_touch_toxiproxy(monkeypatch):
    monkeypatch.setattr(
        faults, "_request", lambda *_args: (_ for _ in ()).throw(AssertionError())
    )
    faults.configure_faults("db_pool")


def test_redis_down_uses_only_allowlisted_toxic(monkeypatch):
    calls = []
    monkeypatch.setattr(
        faults,
        "_request",
        lambda method, target, payload=None: calls.append((method, target, payload)),
    )

    faults.configure_faults("redis_down")

    assert calls[-1] == (
        "POST",
        "http://127.0.0.1:8474/proxies/redis/toxics",
        {
            "name": "loadforge_redis_down",
            "type": "timeout",
            "attributes": {"timeout": 1000},
        },
    )


def test_missing_toxic_is_safe_to_delete(monkeypatch):
    def missing_delete(method, target, payload=None):
        if method == "DELETE":
            raise RuntimeError("Toxiproxy returned HTTP 404")

    monkeypatch.setattr(faults, "_request", missing_delete)
    faults.configure_faults("healthy")
