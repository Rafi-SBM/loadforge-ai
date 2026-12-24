from __future__ import annotations

from ..schemas import EvidencePacket, HypothesisProposal, ValidatedHypothesis

ALLOWED = {
    "cpu_saturation",
    "memory_pressure",
    "db_connection_saturation",
    "db_query_bottleneck",
    "downstream_latency",
    "rate_limit_or_gateway",
    "cache_degradation",
    "network_or_connection",
    "unknown",
}


def _validated_confidence(supporting_count: int, has_contradiction: bool) -> float:
    """Calculate confidence from validated evidence, never model assertions."""
    if supporting_count <= 0:
        return 0.25
    # The packet currently exposes two evidence tiers to the diagnostic
    # validator. A second independent citation raises confidence; a known
    # contradiction removes more than one tier can add.
    score = 0.66 + 0.10 * min(supporting_count, 2)
    if has_contradiction:
        score -= 0.21
    return round(max(0.25, min(score, 0.95)), 2)


def classify_evidence(packet: EvidencePacket) -> dict[str, bool]:
    return {
        "cpu_saturation": packet.containers.get("api_cpu_pct", 0) >= 85,
        "memory_pressure": packet.containers.get("api_mem_pct", 0) >= 90,
        "db_connection_saturation": packet.postgres.get("connections_active", 0)
        >= packet.postgres.get("connections_max", float("inf"))
        or packet.postgres.get("wait_ms_p95", 0) > 100,
        "db_query_bottleneck": packet.postgres.get("query_wait_ms_p95", 0) > 150,
        "downstream_latency": packet.redis.get("latency_ms_p95", 0) > 100,
        "rate_limit_or_gateway": packet.http.get("error_rate", 0) > 0
        and packet.http.get("429_rate", 0) > 0,
        "cache_degradation": packet.redis.get("evictions", 0) > 0
        or packet.redis.get("miss_rate", 0) > 0.5,
        "network_or_connection": packet.http.get("connect_ms_p95", 0)
        > packet.http.get("p95_ms", 0) * 0.5,
    }


def validate_hypothesis(
    proposal: HypothesisProposal, packet: EvidencePacket
) -> ValidatedHypothesis:
    category = proposal.category if proposal.category in ALLOWED else "unknown"
    known = set(packet.evidence_ids)
    valid_ids = list(
        dict.fromkeys(
            item for item in proposal.supporting_evidence_ids if item in known
        )
    )
    contradicting_ids = list(
        dict.fromkeys(
            item for item in proposal.contradicting_evidence_ids if item in known
        )
    )
    features = classify_evidence(packet)
    supported = (
        category != "unknown" and bool(valid_ids) and features.get(category, False)
    )
    has_contradiction = bool(contradicting_ids)
    return ValidatedHypothesis(
        category=category,
        status=(
            "POSSIBLE"
            if supported and has_contradiction
            else "SUPPORTED"
            if supported
            else "INCONCLUSIVE"
        ),
        confidence=_validated_confidence(
            len(valid_ids) if supported else 0, has_contradiction
        ),
        evidence_ids=valid_ids,
        rationale=(
            f"{proposal.rationale[:1400]} Contradicting evidence: "
            + ", ".join(contradicting_ids)
            if contradicting_ids
            else proposal.rationale[:1500]
        ),
    )
