import sys
import types

import pytest

from runner.loadforge import preflight


class _FakeResponse:
    def __init__(self, text):
        self.text = text


class _FakeModels:
    def __init__(self, response):
        self.response = response
        self.calls = []

    def generate_content(self, **kwargs):
        self.calls.append(kwargs)
        return self.response


def _install_fake_genai(monkeypatch, response):
    models = _FakeModels(response)

    class Client:
        def __init__(self, **kwargs):
            self.kwargs = kwargs
            self.models = models

    google = types.ModuleType("google")
    google.genai = types.SimpleNamespace(Client=Client)
    monkeypatch.setitem(sys.modules, "google", google)
    monkeypatch.setitem(sys.modules, "google.genai", google.genai)
    return models


def test_provider_smoke_requires_exact_json(monkeypatch):
    models = _install_fake_genai(monkeypatch, _FakeResponse('{"ok":true}'))

    assert preflight._probe_model_provider("gemini-test") == (
        "Provider responded to the typed JSON smoke"
    )
    assert models.calls[0]["model"] == "gemini-test"
    assert "external data" in models.calls[0]["contents"]


@pytest.mark.parametrize(
    "response", ["not-json", '{"ok":false}', '```json\n{"ok":true}\n```']
)
def test_provider_smoke_rejects_unvalidated_response(monkeypatch, response):
    _install_fake_genai(monkeypatch, _FakeResponse(response))

    with pytest.raises(RuntimeError, match="smoke"):
        preflight._probe_model_provider("gemini-test")
