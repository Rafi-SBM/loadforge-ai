import json

from playwright.sync_api import sync_playwright

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True)
    page = browser.new_page()

    def api_mock(route):
        path = route.request.url.split("/api", 1)[-1]
        if path == "/system":
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(
                    {
                        "demo_runner": "LOCAL_ONLY",
                        "active_demo_runs": 0,
                        "max_demo_runs": 1,
                    }
                ),
            )
        else:
            route.continue_()

    page.route("**/api/**", api_mock)
    page.goto("http://127.0.0.1:3000", wait_until="networkidle")
    assert page.get_by_role("button", name="New investigation").is_disabled()
    browser.close()

print("demo guard smoke passed")
