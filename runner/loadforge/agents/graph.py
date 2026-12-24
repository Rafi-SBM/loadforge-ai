import logging
import os
from dataclasses import dataclass
from typing import Protocol

logger = logging.getLogger(__name__)

from ..evidence import classify_evidence, validate_hypothesis
from ..schemas import (
    EvidencePacket,
    HypothesisProposal,
    ObjectiveSpec,
    ValidatedHypothesis,
)


class ModelAdapter(Protocol):
    def propose_hypothesis(
        self, objective: ObjectiveSpec, packet: EvidencePacket
    ) -> HypothesisProposal: ...


class DeterministicModel:
    def propose_hypothesis(
        self, objective: ObjectiveSpec, packet: EvidencePacket
    ) -> HypothesisProposal:
        features = classify_evidence(packet)
        priority = [
            "db_connection_saturation",
            "db_query_bottleneck",
            "cpu_saturation",
            "memory_pressure",
            "rate_limit_or_gateway",
            "cache_degradation",
            "downstream_latency",
            "network_or_connection",
        ]
        for category in priority:
            if features.get(category):
                return HypothesisProposal(
                    category=category,
                    supporting_evidence_ids=packet.evidence_ids[:2],
                    rationale=f"{category.replace('_', ' ')} evidence correlates with the failing load.",
                )
        return HypothesisProposal(
            category="unknown",
            supporting_evidence_ids=packet.evidence_ids[:1],
            rationale="No single diagnostic feature crossed its validation rule.",
        )


class GeminiModelAdapter:
    """Provider-backed hypothesis generator for authenticated BYOK / demo runs.

    Uses Google GenAI SDK to generate structured HypothesisProposal objects.
    Falls back gracefully to the deterministic model on network/credential errors.
    """

    def __init__(self, model: str | None = None, api_key: str | None = None):
        self.model = model or os.getenv("LOADFORGE_MODEL", "gemini-2.5-flash")
        self.api_key = (
            api_key or os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
        )
        self._fallback = DeterministicModel()

    def propose_hypothesis(
        self, objective: ObjectiveSpec, packet: EvidencePacket
    ) -> HypothesisProposal:
        try:
            from google import genai

            client_kwargs = {"api_key": self.api_key} if self.api_key else {}
            client = genai.Client(**client_kwargs)
            prompt = (
                f"You are the LoadForge diagnostic engine. Analyze the following evidence packet and propose a bottleneck hypothesis.\n"
                f"Objective: scenario={objective.scenario_id}, p95_ms={objective.p95_ms}, max_error_rate={objective.max_error_rate}\n"
                f"Evidence Packet: {packet.model_dump_json()}\n"
                f"Allowed categories: cpu_saturation, memory_pressure, db_connection_saturation, db_query_bottleneck, "
                f"downstream_latency, rate_limit_or_gateway, cache_degradation, network_or_connection, unknown.\n"
                f"Instructions: Only cite evidence IDs present in the packet. Return a valid JSON matching HypothesisProposal schema."
            )
            response = client.models.generate_content(
                model=self.model,
                contents=prompt,
            )
            text = (getattr(response, "text", None) or "").strip()
            # If wrapped in markdown code fence, strip it
            if text.startswith("```"):
                text = text.split("\n", 1)[-1].rsplit("```", 1)[0].strip()
            if text:
                return HypothesisProposal.model_validate_json(text)
        except Exception as exc:  # noqa: BLE001 - fall back to deterministic model on any provider/network error
            logger.debug(
                "Gemini hypothesis generation failed, using deterministic fallback: %s",
                exc,
            )
        return self._fallback.propose_hypothesis(objective, packet)


def get_model_adapter() -> ModelAdapter:
    """Return the configured model adapter: Gemini if model/key is present, else Deterministic."""
    if (
        os.getenv("LOADFORGE_MODEL")
        or os.getenv("GEMINI_API_KEY")
        or os.getenv("GOOGLE_API_KEY")
    ):
        return GeminiModelAdapter()
    return DeterministicModel()


@dataclass
class InvestigationGraph:
    model: ModelAdapter
    max_llm_calls: int = 8
    calls: int = 0

    def hypothesis_node(
        self, objective: ObjectiveSpec, packet: EvidencePacket
    ) -> ValidatedHypothesis:
        if self.calls >= self.max_llm_calls:
            raise RuntimeError("LLM call limit exceeded")
        self.calls += 1
        proposal = HypothesisProposal.model_validate(
            self.model.propose_hypothesis(objective, packet)
        )
        return validate_hypothesis(proposal, packet)
