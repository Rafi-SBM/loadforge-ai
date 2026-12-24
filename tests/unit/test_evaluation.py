from runner.loadforge.evaluation import evaluate_scenarios


def test_evaluation_reports_accuracy_and_healthy_false_positive_rate():
    metrics, rows = evaluate_scenarios(["healthy", "db_pool"])
    assert metrics.total == 2 and metrics.accuracy == 1
    assert metrics.false_positive_rate == 0
    assert {row["actual"] for row in rows} == {"unknown", "db_connection_saturation"}


def test_evaluation_reports_docx_release_metrics():
    metrics, rows = evaluate_scenarios(["healthy", "db_pool", "cpu"])
    assert metrics.macro_f1 > 0
    assert metrics.mean_boundary_error_rps >= 0
    assert metrics.median_experiments > 0
    assert metrics.median_wall_clock_seconds >= 0
    assert metrics.evidence_citation_validity == 1
    assert metrics.trajectory_correctness == 1
    assert all("wall_clock_seconds" in row for row in rows)
