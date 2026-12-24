import re
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse

import yaml
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class ServiceConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str
    compose_file: str
    target_service: str
    base_url: str
    health_path: str
    startup_timeout_seconds: int = Field(gt=0, le=600)

    @field_validator("compose_file")
    @classmethod
    def safe_path(cls, value: str) -> str:
        if Path(value).is_absolute() or ".." in Path(value).parts:
            raise ValueError("compose_file must stay within the repository")
        return value

    @field_validator("health_path")
    @classmethod
    def safe_health_path(cls, value: str) -> str:
        if not value.startswith("/") or value.startswith("//"):
            raise ValueError(
                "health_path must be an absolute path on the local service"
            )
        return value


class ScenarioConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    method: Literal["GET", "POST", "PUT", "PATCH"]
    path: str
    body_fixture: str | None = None
    expected_status: list[int] = Field(min_length=1)

    @field_validator("path")
    @classmethod
    def safe_scenario_path(cls, value: str) -> str:
        if not value.startswith("/") or value.startswith("//"):
            raise ValueError("scenario path must be an absolute local service path")
        return value

    @field_validator("expected_status")
    @classmethod
    def safe_statuses(cls, value: list[int]) -> list[int]:
        if any(status < 100 or status > 599 for status in value):
            raise ValueError("expected_status must contain valid HTTP status codes")
        return value

    @field_validator("body_fixture")
    @classmethod
    def safe_fixture_path(cls, value: str | None) -> str | None:
        if value is not None and (
            Path(value).is_absolute() or ".." in Path(value).parts
        ):
            raise ValueError("fixture must stay within the repository")
        return value


class LimitsConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    max_rps: int = Field(gt=0, le=10_000)
    max_vus: int = Field(gt=0, le=1_000)
    max_run_seconds: int = Field(gt=0, le=3_600)


class DependencyTelemetryConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool = False
    service: str = Field(min_length=1, max_length=64)

    @field_validator("service")
    @classmethod
    def safe_service(cls, value: str) -> str:
        if not value.replace("_", "").replace("-", "").isalnum():
            raise ValueError("telemetry service must be a simple Compose service name")
        return value


class OtelTelemetryConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool = False
    service: str = Field(default="otel-collector", min_length=1, max_length=64)


class TelemetryConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    docker: bool = True
    postgres: DependencyTelemetryConfig = DependencyTelemetryConfig(
        enabled=False, service="postgres"
    )
    redis: DependencyTelemetryConfig = DependencyTelemetryConfig(
        enabled=False, service="redis"
    )
    otel: OtelTelemetryConfig = OtelTelemetryConfig()


class FaultConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool = False
    dependencies: list[str] = Field(default_factory=list, max_length=16)

    @field_validator("dependencies")
    @classmethod
    def safe_dependencies(cls, value: list[str]) -> list[str]:
        if any(
            not item or not item.replace("_", "").replace("-", "").isalnum()
            for item in value
        ):
            raise ValueError("fault dependencies must be named adapters")
        return value


class MutationConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool = False
    allowed_knobs: list[Literal["db_pool_size", "request_timeout_ms"]] = Field(
        default_factory=list, max_length=8
    )


class SlaDefaults(BaseModel):
    model_config = ConfigDict(extra="forbid")
    p95_ms: int = Field(gt=0, le=60_000)
    max_error_rate: float = Field(ge=0, le=1)


class LoadForgeConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int = 1
    service: ServiceConfig
    scenarios: dict[str, ScenarioConfig] = Field(min_length=1)
    sla_defaults: SlaDefaults
    limits: LimitsConfig
    telemetry: TelemetryConfig = TelemetryConfig()
    faults: FaultConfig = FaultConfig()
    mutations: MutationConfig = MutationConfig()

    @model_validator(mode="after")
    def local_target_only(self):
        parsed = urlparse(self.service.base_url)
        allowed = {
            "localhost",
            "127.0.0.1",
            "::1",
            self.service.target_service,
            self.service.name,
        }
        if (
            parsed.scheme != "http"
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
            or parsed.hostname not in allowed
        ):
            raise ValueError(
                "service.base_url must target the local Compose service or loopback; remote URLs are not allowed"
            )
        return self


def load_config(path: str | Path) -> LoadForgeConfig:
    file = Path(path)
    raw = yaml.safe_load(file.read_text())
    config = LoadForgeConfig.model_validate(raw)
    for scenario in config.scenarios.values():
        if scenario.body_fixture and (
            Path(scenario.body_fixture).is_absolute()
            or ".." in Path(scenario.body_fixture).parts
        ):
            raise ValueError("fixture must be repository-relative")
        if scenario.body_fixture:
            fixture = file.parent / scenario.body_fixture
            if not fixture.exists() or not fixture.is_file():
                raise ValueError(f"fixture does not exist: {scenario.body_fixture}")
            if fixture.stat().st_size > 64 * 1024:
                raise ValueError("fixture must not exceed 64 KiB")
            fixture_text = fixture.read_text(errors="ignore")
            if re.search(
                r"[\"'](?:authorization|cookie|password|token|access[_-]?token|refresh[_-]?token|secret|api[_-]?key)[\"']\s*:",
                fixture_text,
                re.IGNORECASE,
            ):
                raise ValueError("fixture contains a credential-shaped field")
    return config
