from runner.loadforge.agents import DeterministicModel, InvestigationGraph
from runner.loadforge.evidence.diagnostics import _validated_confidence
from runner.loadforge.schemas import EvidencePacket, ObjectiveSpec


def test_graph_requires_real_evidence_ids_and_validates_features():
    packet = EvidencePacket(
        experiment_id="exp_1",
        load={"target_rps": 200, "achieved_rps": 199},
        http={"p95_ms": 800, "error_rate": 0.03},
        postgres={"connections_active": 50, "connections_max": 50, "wait_ms_p95": 280},
        evidence_ids=["E1", "E2"],
    )
    hypothesis = InvestigationGraph(DeterministicModel()).hypothesis_node(
        ObjectiveSpec(
            scenario_id="checkout", p95_ms=400, max_error_rate=0.01, max_rps=300
        ),
        packet,
    )
    assert hypothesis.status == "SUPPORTED"
    assert set(hypothesis.evidence_ids) <= {"E1", "E2"}


def test_confidence_is_derived_from_evidence_and_contradictions():
    assert _validated_confidence(0, False) == 0.25
    assert _validated_confidence(1, False) == 0.76
    assert _validated_confidence(2, False) == 0.86
    assert _validated_confidence(2, True) == 0.65
    assert _validated_confidence(10, False) <= 0.95
