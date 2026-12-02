"""Check profile upgrades, concurrent IndexedDB changes and the age-grouped editor in Chromium."""
import argparse
import re
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--browser", type=Path, help="Path to Chrome for Testing or Brave")
args = parser.parse_args()
firefox = Path(__file__).resolve().parents[1]
studio = (firefox / "extension/studio.html").read_text(encoding="utf-8")
panel = re.search(r'<section[^>]+id="panel-personas".*?</section>', studio, re.S).group()
template = re.search(r'<template id="reply-length-template".*?</template>', studio, re.S).group()
html = f'<!doctype html><html lang="en"><title>Profile library test</title><body>{template}{panel}</body></html>'


def respond(route):
    target = urlsplit(route.request.url)
    if target.hostname != "myvoice.test":
        return route.abort()
    if target.path == "/":
        return route.fulfill(content_type="text/html", body=html)
    if target.path.startswith("/profiles/"):
        root = firefox.parent
    elif target.path.startswith(("/test/fixtures/", "/extension/")):
        root = firefox
    else:
        return route.abort()
    file = (root / target.path.lstrip("/")).resolve()
    assert file.is_relative_to(root) and file.suffix in (".mjs", ".json")
    route.fulfill(path=file, content_type="application/javascript" if file.suffix == ".mjs" else "application/json")


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True, executable_path=str(args.browser) if args.browser else None)
    page = browser.new_page()
    page.route("**/*", respond)
    page.goto("https://myvoice.test/")
    result = page.evaluate("async () => (await import('/test/fixtures/profile-memory-browser.mjs')).exerciseStorage()")
    print("Passed real IndexedDB migration, rollback, switching, and concurrent updates across 30 downloaded profiles.", flush=True)
    expect(page.locator(".pl-card")).to_have_count(30)
    page.locator('[data-key="current-edit"]').click()
    childhood = page.locator('[data-facet="childhood"]')
    childhood.locator("summary").first.click()
    first_age = childhood.locator(f'details[data-age="{result["age"]}"]')
    expect(first_age.locator('[role="switch"]')).to_have_count(6)
    expect(first_age.locator('.pl-choice strong')).to_have_text([f'Age {result["age"]} · Memory {n}' for n in range(1,7)])
    other_age = childhood.locator('details[data-age]').nth(1)
    expect(other_age.locator('[role="switch"]')).to_have_count(0)
    other_age.locator("summary").click()
    expect(other_age.locator('[role="switch"]')).to_have_count(6)
    expect(first_age.locator(".pl-age-count")).to_have_text("5 of 6 enabled")
    search = childhood.get_by_role("searchbox")
    search.fill(result["token"])
    expect(childhood.locator(".pl-memory-age")).to_have_count(1)
    expect(childhood.locator(".pl-switch")).to_have_count(1)
    expect(first_age.locator('.pl-choice strong')).to_have_text(f'Age {result["age"]} · Memory 6')
    expect(first_age.locator(".pl-story-text")).to_have_count(0)
    switch = first_age.locator(".pl-switch")
    expect(switch).to_be_checked()
    switch.uncheck()
    expect(page.locator('#library-feedback')).to_have_text("Childhood memories updated.")
    expect(search).to_have_value(result["token"])
    expect(switch).not_to_be_checked()
    assert result["idOfMatch"] not in page.evaluate("() => window.memoryTest.selectedChoices()")
    first_age.locator('.pl-reading summary').click()
    expect(first_age.locator('.pl-reading .pl-story-text p')).to_have_count(2)
    expect(first_age.locator('.pl-reading .pl-story-text')).to_contain_text(result["token"])
    search.fill("")
    expect(other_age.locator('[role="switch"]')).to_have_count(6)
    expect(first_age.locator(".pl-age-count")).to_have_text("4 of 6 enabled")
    childhood.locator('[data-key="childhood-none"]').click()
    expect(childhood.locator(".pl-count")).to_have_text(f'0 of {result["all"]}')
    assert page.evaluate("() => window.memoryTest.selectedChoices()") == []
    childhood.locator('[data-key="childhood-all"]').click()
    expect(childhood.locator(".pl-count")).to_have_text(f'{result["all"]} of {result["all"]}')
    assert page.evaluate("() => window.memoryTest.writes") == []
    browser.close()
    print("Passed migration rollback and retry, 30 downloaded sheets, 3,768 memory slots, active-only reads, concurrent updates and the memory editor.")
