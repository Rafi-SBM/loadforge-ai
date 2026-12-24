from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class EventEnvelope(BaseModel):
    model_config = ConfigDict(extra="forbid")
    run_id: str = Field(min_length=1, max_length=128)
    seq: int = Field(ge=1)
    type: Literal[
        "RUN_STARTED",
        "PREFLIGHT_COMPLETED",
        "BASELINE",
        "EXPERIMENT_COMPLETED",
        "HYPOTHESIS_VALIDATED",
        "REPORT_READY",
        "RUN_FINISHED",
        "RUN_FAILED",
        "RUN_CANCELLED",
    ]
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    payload: dict


def validate_event(event: dict) -> EventEnvelope:
    encoded = str(event)
    if len(encoded.encode()) > 64_000:
        raise ValueError("event exceeds 64 KiB")
    return EventEnvelope.model_validate(event)
