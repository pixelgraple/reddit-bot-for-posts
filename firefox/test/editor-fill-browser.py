"""Exercise the shipped Chromium add-on against a local Reddit editor and model fixture."""
import argparse
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("archive", type=Path, help="Chrome/Brave extension ZIP")
parser.add_argument("--browser", type=Path, help="Path to Chrome for Testing or Brave")
args = parser.parse_args()
here = Path(__file__).resolve().parent
page_html = (here / "comment-editor.html").read_text(encoding="utf-8")
extension_id = (here.parents[1] / "extension-id.txt").read_text().strip()
url = "https://www.reddit.com/r/gardening/comments/abc123/seedlings/"
reply = ("I mark the date on each basil tray before I plant the seeds. It gives me something concrete "
         "to compare the next spring.\n\nThe first true leaves make a better milestone in my notes "
         "than the first week on the calendar.")


def paragraphs(text):
    return re.sub(r"[ \t]*\n(?:[ \t]*\n)*[ \t]*", "\n", text.strip())


with TemporaryDirectory(prefix="myvoice-editor-") as temp, sync_playwright() as playwright:
    directory = Path(temp)
    extension = directory / "extension"
    with ZipFile(args.archive) as archive:
        archive.extractall(extension)
    context = playwright.chromium.launch_persistent_context(
        str(directory / "profile"), headless=True,
        executable_path=str(args.browser) if args.browser else None,
        ignore_default_args=["--disable-extensions"],
        args=["--enable-unsafe-extension-debugging", "--disable-component-update", "--no-first-run",
              f"--disable-extensions-except={extension}", f"--load-extension={extension}"])
    calls = []

    def respond(route):
        target = urlsplit(route.request.url)
        if target.hostname == "www.reddit.com":
            if target.path == urlsplit(url).path:
                return route.fulfill(content_type="text/html; charset=utf-8", body=page_html)
            if target.path.endswith("/about/rules.json"):
                return route.fulfill(json={"rules":[]})
            if target.path.endswith("/about.json"):
                return route.fulfill(json={"kind":"t5", "data":{"display_name":"gardening"}})
            if target.path.endswith(".json"):
                return route.fulfill(json=[{"data":{"children":[]}}, {"data":{"children":[]}}])
        if target.netloc == "127.0.0.1:11434":
            if target.path == "/api/chat":
                calls.append(target.path)
                return route.fulfill(content_type="application/x-ndjson",
                                     body=json.dumps({"message":{"content":reply}, "done":True}) + "\n")
            if target.path == "/api/tags":
                return route.fulfill(json={"models":[]})
        return route.abort()

    try:
        context.route(re.compile(r"^https?://"), respond)
        studio = context.new_page()
        studio.goto(f"chrome-extension://{extension_id}/studio.html")
        studio.evaluate("() => chrome.storage.local.set({myVoiceGpuRoute:'loopback'})")
        page = context.new_page()
        for mode in ("paste", "late", "cancel", "replace", "shadow", "markdown", "user-edit", "focus"):
            page.goto(url + "?mode=" + mode)
            before = len(calls)
            button = page.locator("[data-my-voice-inline] button")
            expect(button).to_have_text("Make post")
            button.click()
            if mode in ("user-edit", "focus"):
                expect(button).to_have_text("Insert draft", timeout=18000)
                if mode == "user-edit":
                    assert page.evaluate("readDraft()") == "My edit in progress."
                    button.click()
                    expect(button).to_have_text("Insert draft")
                    assert page.evaluate("readDraft()") == "My edit in progress."
                page.evaluate("() => {editor().textContent='';sample.recover=true;editor().focus();}")
                button.click()
            expect(button).to_have_text("Try again", timeout=18000)
            assert paragraphs(page.evaluate("readDraft()")) == paragraphs(reply), mode
            assert page.locator("#nested").input_value() == ""
            assert page.evaluate("sample.submits") == 0
            assert len(calls) == before + 1, mode
            if mode in ("paste", "late"):
                assert page.evaluate("sample.pastes === 1 && sample.edits === 0")
            if mode in ("cancel", "replace", "shadow"):
                assert page.evaluate("sample.pastes === 1 && sample.edits > 0")
            print(mode, "passed", flush=True)
    finally:
        context.close()
