from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass


@dataclass(frozen=True)
class SearchResult:
    low_pass_rps: int
    high_fail_rps: int
    probes: tuple[int, ...]
    bracketed: bool


def adaptive_boundary(
    max_rps: int,
    measure: Callable[[int], bool],
    *,
    initial_rps: int = 10,
    max_experiments: int = 6,
) -> SearchResult:
    if max_rps < 1 or max_experiments < 2:
        raise ValueError("invalid search bounds")
    probes = []
    low = 0
    high = None
    target = max(1, min(initial_rps, max_rps))
    while len(probes) < max_experiments:
        probes.append(target)
        passed = measure(target)
        if not passed:
            high = target
            break
        low = target
        if target == max_rps:
            return SearchResult(low, max_rps, tuple(probes), False)
        target = min(max_rps, target * 2)
    if high is None:
        return SearchResult(low, max_rps, tuple(probes), False)
    while len(probes) < max_experiments and high - low > 10:
        target = (low + high) // 2
        probes.append(target)
        if measure(target):
            low = target
        else:
            high = target
    return SearchResult(low, high, tuple(probes), True)
