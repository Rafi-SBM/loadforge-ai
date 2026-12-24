import pytest


def test_adk_workflow_has_bounded_execution_graph():
    pytest.importorskip("google.adk")
    from runner.loadforge.agents.adk_workflow import build_adk_workflow

    workflow = build_adk_workflow()
    names = [agent.name for agent in workflow.sub_agents]
    assert workflow.name == "loadforge_investigation"
    assert names == [
        "preflight_node",
        "requirement_agent",
        "experiment_policy_node",
        "k6_compile_node",
        "execute_node",
        "telemetry_node",
        "boundary_node",
        "validated_hypothesis_loop",
        "evidence_validator_node",
        "interpretation_agents",
        "finalize_node",
    ]


def test_adk_deterministic_smoke_returns_typed_result():
    pytest.importorskip("google.adk")
    from runner.loadforge.agents.adk_workflow import run_adk_deterministic_smoke

    result, trace, event_count = run_adk_deterministic_smoke("adk_test", "db_pool")
    assert result.status == "COMPLETE"
    assert result.report_markdown
    assert result.hypotheses[0].evidence_ids
    assert trace[0] == "preflight_node"
    assert trace[-1] == "finalize_node"
    assert event_count == len(trace)
