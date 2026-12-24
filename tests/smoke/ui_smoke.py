import json
import os

from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page(viewport={"width": 1440, "height": 1000})
    base = os.getenv("LOADFORGE_SMOKE_URL", "http://127.0.0.1:3000")

    def api_mock(route):
        request = route.request
        path = request.url.split("/api", 1)[-1]
        if path == "/demo/runs" and request.method == "POST":
            route.fulfill(
                status=202,
                content_type="application/json",
                body=json.dumps({"id": "run_smoke", "status": "QUEUED"}),
            )
        elif path == "/runs/run_smoke" and request.method == "GET":
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"run": {"id": "run_smoke", "status": "COMPLETE"}}),
            )
        elif path.startswith("/runs/run_smoke/events"):
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(
                    {
                        "events": [
                            {
                                "seq": 1,
                                "type": "RUN_STARTED",
                                "timestamp": "2026-08-26T09:41:08Z",
                                "payload": {"status": "Started"},
                            },
                            {
                                "seq": 2,
                                "type": "RUN_FINISHED",
                                "timestamp": "2026-08-26T09:41:10Z",
                                "payload": {"status": "COMPLETE"},
                            },
                        ]
                    }
                ),
            )
        else:
            route.continue_()

    page.route("**/api/**", api_mock)
    page.goto(base, wait_until="networkidle")
    assert page.get_by_role("heading", name="Reliability, measured.").is_visible()
    page.get_by_role("button", name="New investigation").click()
    assert page.get_by_role("heading", name="State the objective").is_visible()
    page.get_by_role("button", name="Start bounded investigation").click()
    assert page.locator(".status-badge").inner_text() == "Running"
    page.wait_for_timeout(3000)
    assert page.get_by_text("Complete", exact=True).is_visible()
    assert page.get_by_text("RUN FINISHED").is_visible()
    page.goto(base + "/system", wait_until="networkidle")
    assert page.get_by_role("heading", name="System status.").is_visible()
    page.goto(base + "/projects", wait_until="networkidle")
    page.get_by_role("button", name="Add project").click()
    assert page.get_by_text("Choose an execution plane").is_visible()
    page.goto(base + "/runners", wait_until="networkidle")
    assert page.get_by_role("heading", name="Local runners.").is_visible()
    page.goto(base + "/evaluation", wait_until="networkidle")
    assert page.get_by_role("heading", name="Measure the diagnosis.").is_visible()
    assert page.get_by_text("100%", exact=True).count() >= 2
    page.goto(base + "/login", wait_until="networkidle")
    assert page.get_by_role("heading", name="Bring your repository.").is_visible()
    assert page.get_by_text("Gemini’s free tier may use submitted content").is_visible()
    page.goto(base + "/device?code=ABCD1234", wait_until="networkidle")
    assert page.get_by_role("heading", name="Approve device.").is_visible()
    page.screenshot(path="/tmp/loadforge-dashboard.png", full_page=True)
    browser.close()
