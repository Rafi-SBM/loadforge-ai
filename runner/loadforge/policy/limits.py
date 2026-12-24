from dataclasses import dataclass

from ..schemas.core import ExperimentSpec, MutationSpec


@dataclass(frozen=True)
class DemoLimits:
    max_rps: int = 300
    max_vus: int = 100
    max_experiment_seconds: int = 30
    max_experiments: int = 4


DEFAULT_DEMO_LIMITS = DemoLimits()


def validate_experiment(
    spec: ExperimentSpec, limits: DemoLimits | None = None
) -> ExperimentSpec:
    limits = limits or DEFAULT_DEMO_LIMITS
    if spec.target_rps > limits.max_rps:
        raise ValueError(f"target_rps exceeds policy maximum ({limits.max_rps})")
    if spec.duration_seconds > limits.max_experiment_seconds:
        raise ValueError("experiment duration exceeds policy maximum")
    return spec


def validate_mutation(
    mutation: MutationSpec,
    *,
    enabled: bool,
    allowed_knobs: list[str],
) -> MutationSpec:
    """Validate a typed follow-up mutation against repository policy."""
    if not enabled:
        raise ValueError("mutations are disabled by project policy")
    if mutation.knob not in allowed_knobs:
        raise ValueError(f"mutation knob is not allowlisted: {mutation.knob}")
    return mutation
