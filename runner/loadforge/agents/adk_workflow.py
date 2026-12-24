"""Optional Google ADK 2.x graph integration.

The deterministic runner remains the source of truth for measurements. This
adapter exposes bounded investigation phases as a real ADK composition; the
runner supplies immutable evidence and validates model output before state
transitions.
"""

from __future__ import annotations

import inspect
from collections.abc import Callable
from typing import Any


def build_adk_workflow(model: str = "gemini-2.5-flash"):
    try:
        from google.adk.agents import (
            Agent,
            BaseAgent,
            InvocationContext,
            LoopAgent,
            ParallelAgent,
            SequentialAgent,
        )
        from google.adk.events.event import Event
        from pydantic import PrivateAttr
    except ImportError as exc:
        raise RuntimeError(
            'Install the optional ADK dependency: pip install "loadforge-runner[adk]"'
        ) from exc
    from ..schemas import ExperimentSpec, HypothesisProposal, ObjectiveSpec

    class DeterministicNode(BaseAgent):
        """ADK node wrapper for a runner-owned, non-LLM operation."""

        _operation: Callable[[InvocationContext], Any] = PrivateAttr()

        def __init__(self, name: str, operation: Callable[[InvocationContext], Any]):
            super().__init__(name=name, sub_agents=[])
            self._operation = operation

        async def _run_async_impl(self, ctx):
            result = self._operation(ctx)
            if inspect.isawaitable(result):
                await result
            yield Event(
                invocation_id=ctx.invocation_id,
                author=self.name,
            )

    def runner_operation(_ctx: InvocationContext) -> None:
        # The Python lifecycle performs the real operation. This node makes the
        # boundary explicit in the ADK trace without granting the model tools.
        return None

    preflight_node = DeterministicNode("preflight_node", runner_operation)
    experiment_policy_node = DeterministicNode(
        "experiment_policy_node", runner_operation
    )
    k6_compile_node = DeterministicNode("k6_compile_node", runner_operation)
    execute_node = DeterministicNode("execute_node", runner_operation)
    telemetry_node = DeterministicNode("telemetry_node", runner_operation)
    boundary_node = DeterministicNode("boundary_node", runner_operation)
    evidence_validator_node = DeterministicNode(
        "evidence_validator_node", runner_operation
    )
    finalize_node = DeterministicNode("finalize_node", runner_operation)

    requirement_agent = Agent(
        name="requirement_agent",
        model=model,
        output_schema=ObjectiveSpec,
        instruction="Convert the user objective into a typed ObjectiveSpec. Never emit commands or URLs.",
    )
    planner_agent = Agent(
        name="initial_planner_agent",
        model=model,
        output_schema=ExperimentSpec,
        instruction="Choose a bounded typed ExperimentSpec within the supplied policy. Never emit shell, imports, or arbitrary URLs.",
    )
    hypothesis_agent = Agent(
        name="hypothesis_agent",
        model=model,
        output_schema=HypothesisProposal,
        instruction="Rank only evidence-backed hypotheses and cite existing evidence IDs. Do not invent confidence.",
    )
    report_agent = Agent(
        name="report_agent",
        model=model,
        instruction="Write a readable report from validated facts. Do not alter measured values or omit lab-relative caveats.",
    )
    followup_agent = Agent(
        name="followup_agent",
        model=model,
        output_schema=ExperimentSpec,
        instruction=(
            "Select the next experiment only from the allowed catalog: repeat_fixed_load, "
            "lower_or_raise_load, inject_dependency_latency, disable_dependency, or "
            "change_allowed_knob. Stay within supplied limits and never emit commands."
        ),
    )
    interpretation = ParallelAgent(
        name="interpretation_agents",
        sub_agents=[hypothesis_agent, report_agent],
    )
    bounded_follow_up = LoopAgent(
        name="validated_hypothesis_loop",
        sub_agents=[planner_agent, followup_agent],
        max_iterations=3,
    )
    return SequentialAgent(
        name="loadforge_investigation",
        sub_agents=[
            preflight_node,
            requirement_agent,
            experiment_policy_node,
            k6_compile_node,
            execute_node,
            telemetry_node,
            boundary_node,
            bounded_follow_up,
            evidence_validator_node,
            interpretation,
            finalize_node,
        ],
    )


def run_adk_deterministic_smoke(run_id: str = "adk_smoke", scenario: str = "db_pool"):
    """Execute an ADK 2.x workflow without a provider call.

    This is the CI-safe execution path: ADK owns the node scheduling and event
    trace, while the deterministic LoadForge engine remains the source of
    measurements and the typed ``RunResult``. Provider-backed interpretation is
    deliberately exercised only by an explicitly configured user run.
    """
    try:
        from google.adk.agents import BaseAgent, SequentialAgent
        from google.adk.events.event import Event
        from google.adk.runners import Runner
        from google.adk.sessions import InMemorySessionService
        from google.genai import types
        from pydantic import PrivateAttr
    except ImportError as exc:
        raise RuntimeError(
            'Install the optional ADK dependency: pip install "loadforge-runner[adk]"'
        ) from exc

    # Construct the provider-capable production graph as part of the smoke.
    # No LLM node is invoked here, so ordinary CI never spends model quota.
    build_adk_workflow()
    from ..experiments import run_investigation
    from ..schemas import ObjectiveSpec

    trace: list[str] = []
    results = []

    class SmokeNode(BaseAgent):
        _operation: Callable[[], Any] = PrivateAttr()

        def __init__(self, name: str, operation: Callable[[], Any]):
            super().__init__(name=name, sub_agents=[])
            self._operation = operation

        async def _run_async_impl(self, ctx):
            trace.append(self.name)
            self._operation()
            yield Event(invocation_id=ctx.invocation_id, author=self.name)

    objective = ObjectiveSpec(
        scenario_id=scenario,
        p95_ms=400,
        max_error_rate=0.01,
        max_rps=300,
    )
    nodes = [
        SmokeNode("preflight_node", lambda: None),
        SmokeNode("experiment_policy_node", lambda: None),
        SmokeNode("k6_compile_node", lambda: None),
        SmokeNode("execute_node", lambda: None),
        SmokeNode("telemetry_node", lambda: None),
        SmokeNode("boundary_node", lambda: None),
        SmokeNode(
            "evidence_validator_node",
            lambda: results.append(run_investigation(run_id, objective, 6)),
        ),
        SmokeNode("finalize_node", lambda: None),
    ]
    workflow = SequentialAgent(name="loadforge_deterministic_smoke", sub_agents=nodes)

    async def execute():
        sessions = InMemorySessionService()
        await sessions.create_session(
            app_name="loadforge_deterministic_smoke",
            user_id="ci",
            session_id=run_id,
        )
        runner = Runner(
            agent=workflow,
            app_name="loadforge_deterministic_smoke",
            session_service=sessions,
        )
        events = list(
            runner.run(
                user_id="ci",
                session_id=run_id,
                new_message=types.Content(
                    role="user", parts=[types.Part(text="run deterministic smoke")]
                ),
            )
        )
        return len(events)

    event_count = __import__("asyncio").run(execute())
    if len(results) != 1:
        raise RuntimeError("ADK deterministic workflow did not produce a RunResult")
    return results[0], tuple(trace), event_count
