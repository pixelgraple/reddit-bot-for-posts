"""Build both browser manifests from the same Reply Studio source tree."""
import base64
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

PROJECT = Path(__file__).resolve().parent
EXTENSION = PROJECT / "extension"


def manifest_for(browser):
    manifest = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))
    if browser == "firefox":
        return manifest
    if browser != "chrome-brave":
        raise ValueError(f"Unknown browser: {browser}")
    # Ubuntu packages include the generated manifest, so installation is offline.
    bundled = PROJECT / "chromium-manifest.json"
    if bundled.is_file():
        return json.loads(bundled.read_text(encoding="utf-8"))
    # Reuse the published Chromium ID so an upgrade can read existing references.
    previous = json.loads((PROJECT.parent / "extension/manifest.json").read_text(encoding="utf-8"))
    manifest["key"] = previous["key"]
    del manifest["browser_specific_settings"]
    manifest["background"] = {"service_worker": "background.js", "type": "module"}
    manifest["minimum_chrome_version"] = "121"
    return manifest


def chromium_id():
    public_key = base64.b64decode(manifest_for("chrome-brave")["key"], validate=True)
    return hashlib.sha256(public_key).hexdigest()[:32].translate(
        str.maketrans("0123456789abcdef", "abcdefghijklmnop"))


def extension_files(browser):
    yield "manifest.json", (json.dumps(manifest_for(browser), indent=2, ensure_ascii=False) + "\n").encode()
    for file in sorted(EXTENSION.rglob("*")):
        if file.is_file() and file.suffix in {".js", ".mjs", ".css", ".html", ".png"}:
            yield file.relative_to(EXTENSION).as_posix(), file.read_bytes()


def build_extensions(directory):
    version = manifest_for("firefox")["version"]
    for browser in ("firefox", "chrome-brave"):
        path = directory / f"myvoice-{browser}-{version}.zip"
        with ZipFile(path, "w") as archive:
            for name, contents in extension_files(browser):
                info = ZipInfo(name)
                info.external_attr = 0o100644 << 16
                archive.writestr(info, contents, compress_type=ZIP_DEFLATED)
        with ZipFile(path) as archive:
            assert archive.testzip() is None
            assert json.loads(archive.read("manifest.json")) == manifest_for(browser)
        print("Built", path.name)
