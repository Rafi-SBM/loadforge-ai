import pytest

from runner.loadforge.agents import DeterministicModel, InvestigationGraph
from runner.loadforge.schemas import EvidencePacket, HypothesisProposal, ObjectiveSpec


def packet():
    return EvidencePacket(
        experiment_id="exp_001",
        load={"target_rps": 100.0, "achieved_rps": 99.0},
        http={"p95_ms": 800.0, "error_rate": 0.02},
        containers={"api_cpu_pct": 95.0},
        postgres={},
        redis={},
        evidence_ids=["E001", "E002"],
    )


def objective():
    return ObjectiveSpec(
        scenario_id="checkout", p95_ms=400, max_error_rate=0.01, max_rps=300
    )


def test_graph_validates_evidence_and_calculates_confidence():
    result = InvestigationGraph(DeterministicModel(), max_llm_calls=1).hypothesis_node(
        objective(), packet()
    )
    assert result.category == "cpu_saturation"
    assert result.status == "SUPPORTED"
    assert result.confidence == 0.86
    assert set(result.evidence_ids) <= {"E001", "E002"}


def test_graph_hard_stops_model_calls():
    graph = InvestigationGraph(DeterministicModel(), max_llm_calls=1)
    graph.hypothesis_node(objective(), packet())
    with pytest.raises(RuntimeError, match="limit exceeded"):
        graph.hypothesis_node(objective(), packet())


def test_model_proposal_is_typed_before_validation():
    proposal = DeterministicModel().propose_hypothesis(objective(), packet())
    assert isinstance(proposal, HypothesisProposal)
    assert proposal.supporting_evidence_ids
    assert proposal.contradicting_evidence_ids == []


def test_contradicting_evidence_downgrades_confidence():
    class ContradictingModel:
        def propose_hypothesis(self, _objective, _packet):
            return HypothesisProposal(
                category="cpu_saturation",
                supporting_evidence_ids=["E001"],
                contradicting_evidence_ids=["E002"],
                rationale="CPU is elevated but another signal conflicts.",
            )

    result = InvestigationGraph(ContradictingModel(), max_llm_calls=1).hypothesis_node(
        objective(), packet()
    )
    assert result.status == "POSSIBLE"
    assert result.confidence == 0.55
    assert "E002" in result.rationale


def test_gemini_model_adapter_fallback_on_missing_or_failed_provider(monkeypatch):
    monkeypatch.delenv("LOADFORGE_MODEL", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    from runner.loadforge.agents import GeminiModelAdapter, get_model_adapter

    adapter = GeminiModelAdapter()
    proposal = adapter.propose_hypothesis(objective(), packet())
    assert isinstance(proposal, HypothesisProposal)
    assert proposal.category == "cpu_saturation"

    default_adapter = get_model_adapter()
    assert isinstance(default_adapter, DeterministicModel)

    monkeypatch.setenv("LOADFORGE_MODEL", "gemini-2.5-flash")
    configured_adapter = get_model_adapter()
    assert isinstance(configured_adapter, GeminiModelAdapter)

