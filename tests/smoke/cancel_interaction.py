import json

from playwright.sync_api import sync_playwright

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True)
    page = browser.new_page()
    state = {"status": "RUNNING"}

    def api_mock(route):
        path = route.request.url.split("/api", 1)[-1]
        if path == "/system":
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(
                    {
                        "demo_runner": "CONFIGURED",
                        "active_demo_runs": 0,
                        "max_demo_runs": 1,
                    }
                ),
            )
        elif path == "/demo/runs" and route.request.method == "POST":
            route.fulfill(
                status=202,
                content_type="application/json",
                body=json.dumps({"id": "demo_cancel", "status": "QUEUED"}),
            )
        elif path == "/runs/demo_cancel" and route.request.method == "GET":
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(
                    {"run": {"id": "demo_cancel", "status": state["status"]}}
                ),
            )
        elif path == "/runs/demo_cancel/events":
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"events": []}),
            )
        elif path == "/runs/demo_cancel/cancel" and route.request.method == "POST":
            state["status"] = "CANCELLED"
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"cancelled": True}),
            )
        else:
            route.continue_()

    page.route("**/api/**", api_mock)
    page.goto("http://127.0.0.1:3000", wait_until="networkidle")
    page.get_by_role("button", name="New investigation").click()
    page.get_by_role("button", name="Start bounded investigation").click()
    page.wait_for_timeout(200)
    page.get_by_role("button", name="Cancel active investigation").click()
    page.wait_for_timeout(250)
    assert "CANCELLED" in page.locator(".status-badge").inner_text()
    browser.close()

print("cancel interaction smoke passed")
