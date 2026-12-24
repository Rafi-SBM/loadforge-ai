from runner.loadforge.schemas import ObjectiveSpec
from runner.loadforge.telemetry import normalize_container_stats, normalize_k6_summary


def test_normalize_k6_export_and_recompute_sla():
    raw = {
        "metrics": {
            "http_req_duration": {
                "values": {"p(50)": 100, "p(90)": 150, "p(95)": 350, "p(99)": 250}
            },
            "http_req_failed": {"values": {"rate": 0.005}},
            "http_reqs": {"values": {"count": 100, "rate": 10}},
            "checks": {"values": {"rate": 1}},
        }
    }
    result = normalize_k6_summary(
        "exp_1",
        raw,
        10,
        ObjectiveSpec(
            scenario_id="checkout", p95_ms=400, max_error_rate=0.01, max_rps=300
        ),
    )
    assert (
        result.sla_pass
        and result.p95_ms == 350
        and result.achieved_rps == 10
        and result.request_count == 100
        and result.p50_ms == 100
        and result.p90_ms == 150
        and result.p99_ms == 250
        and result.check_failure_rate == 0
        and result.evidence_ids == ["E001", "E002", "E003"]
    )


def test_normalize_k6_direct_metric_shape():
    result = normalize_k6_summary(
        "exp_direct",
        {
            "metrics": {
                "http_req_duration": {"p(95)": 12.5},
                "http_req_failed": {"rate": 0.02},
                "http_reqs": {"count": 50, "rate": 5.0},
            }
        },
        5,
        ObjectiveSpec(
            scenario_id="checkout", p95_ms=400, max_error_rate=0.05, max_rps=300
        ),
    )
    assert (
        result.p95_ms == 12.5 and result.error_rate == 0.02 and result.achieved_rps == 5
    )


def test_normalize_container_stats_is_numeric():
    result = normalize_container_stats(
        [
            {"name": "lf_run-api-1", "cpu_pct": 2.5, "memory_pct": 12.0},
            {
                "name": "postgres",
                "cpu_pct": 1.25,
                "memory_pct": 8.0,
                "network_io": "1.5kB / 2kB",
                "block_io": "3kB / 4kB",
            },
        ]
    )
    assert result == {
        "container_count": 2.0,
        "cpu_pct_sum": 3.75,
        "cpu_pct_max": 2.5,
        "memory_pct_max": 12.0,
        "api_cpu_pct": 2.5,
        "api_mem_pct": 12.0,
        "network_rx_bytes": 1500.0,
        "network_tx_bytes": 2000.0,
        "block_read_bytes": 3000.0,
        "block_write_bytes": 4000.0,
    }


def test_normalize_marks_runner_saturation_invalid():
    result = normalize_k6_summary(
        "exp_saturated",
        {
            "metrics": {
                "http_req_duration": {"p(95)": 100},
                "http_req_failed": {"rate": 0},
                "http_reqs": {"count": 100, "rate": 10},
            }
        },
        10,
        ObjectiveSpec(
            scenario_id="checkout", p95_ms=400, max_error_rate=0.01, max_rps=300
        ),
        runner={"host_load_pct": 95},
    )
    assert not result.valid_sample
    assert result.runner_saturated
    assert not result.sla_pass
