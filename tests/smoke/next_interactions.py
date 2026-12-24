import json

from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page()

    def api_mock(route):
        path = route.request.url.split("/api", 1)[-1]
        if path == "/projects" and route.request.method == "GET":
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(
                    {
                        "projects": [
                            {
                                "id": "proj_smoke",
                                "name": "Example service",
                                "type": "local_runner",
                                "status": "READY",
                                "runner_id": "runner_smoke",
                            }
                        ]
                    }
                ),
            )
        elif path == "/runners" and route.request.method == "GET":
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"runners": []}),
            )
        elif path == "/github/installations" and route.request.method == "GET":
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"installations": []}),
            )
        elif path == "/projects/proj_smoke/runs" and route.request.method == "POST":
            route.fulfill(
                status=202,
                content_type="application/json",
                body=json.dumps({"id": "run_project_smoke", "status": "QUEUED"}),
            )
        elif path == "/runs/run_project_smoke" and route.request.method == "GET":
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(
                    {"run": {"id": "run_project_smoke", "status": "COMPLETE"}}
                ),
            )
        elif path == "/runs/run_project_smoke/report" and route.request.method == "GET":
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(
                    {
                        "run_id": "run_project_smoke",
                        "markdown": "# Persisted smoke report",
                    }
                ),
            )
        else:
            route.continue_()

    page.route("**/api/**", api_mock)
    page.goto("http://127.0.0.1:3000/projects")
    page.wait_for_load_state("networkidle")
    page.get_by_text("Example service").wait_for()
    page.get_by_role("button", name="Run investigation").click()
    page.wait_for_url("**/report?run_id=run_project_smoke")
    assert page.get_by_role("heading", name="Run report.").is_visible()
    page.get_by_text("# Persisted smoke report").wait_for()
    assert page.get_by_text("# Persisted smoke report").is_visible()
    page.unroute("**/api/**")
    page.goto("http://127.0.0.1:3000/projects")
    page.wait_for_load_state("networkidle")
    page.get_by_role("button", name="Add project").click()
    page.get_by_role("button", name="Local runner").click()
    page.get_by_label("PROJECT NAME").fill("Private API")
    assert page.get_by_label("ASSIGNED RUNNER").is_visible()
    page.goto("http://127.0.0.1:3000/runners")
    page.wait_for_load_state("networkidle")
    assert page.get_by_role("button", name="Register runner").is_visible()
    assert page.get_by_text("Gemini’s free tier may use submitted content").is_visible()
    browser.close()
print("next interaction smoke passed")
