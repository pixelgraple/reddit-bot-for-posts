"""Build the Chrome/Brave and Firefox extensions plus their optional Ubuntu helper."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from browser_package import build_extensions, chromium_id, extension_files, manifest_for

PROJECT = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--out", type=Path, default=PROJECT / "dist", help="Output directory")
parser.add_argument("--extensions-only", action="store_true", help="Build browser ZIPs without dpkg-deb")
args = parser.parse_args()
OUTPUTS = args.out.resolve()
VERSION = manifest_for("firefox")["version"]
OUTPUTS.mkdir(parents=True, exist_ok=True)
assert chromium_id() == (PROJECT.parent / "extension-id.txt").read_text().strip()
build_extensions(OUTPUTS)
if args.extensions_only:
    raise SystemExit(0)

with tempfile.TemporaryDirectory(prefix="myvoice-deb-") as tmp:
    root = Path(tmp) / "root"
    target = root / "usr/share/myvoice-firefox"
    target.mkdir(parents=True)
    for name, content in extension_files("firefox"):
        path = target / "extension" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    (target / "chromium-manifest.json").write_text(json.dumps(manifest_for("chrome-brave"), ensure_ascii=False), encoding="utf-8")
    shutil.copyfile(PROJECT / "browser_package.py", target / "browser_package.py")
    target.joinpath("companion").mkdir()
    for name in ("host.py", "model_rpc.py", "cloud.py", "remote_setup.py", "install-engine.sh", "keep-warm.py", "public_pool.py", "gpu_manager.py"):
        shutil.copyfile(PROJECT / "companion" / name, target / "companion" / name)
    shutil.copyfile(PROJECT / "install-ubuntu.py", target / "install-ubuntu.py")
    control = root / "DEBIAN/control"
    control.parent.mkdir()
    control.write_text(f"""Package: myvoice-firefox
Version: {VERSION}
Architecture: all
Maintainer: My Voice
Depends: python3 (>= 3.9), python3-gi, gir1.2-gtk-3.0, openssh-client, curl, zstd, zenity
Section: utils
Priority: optional
Description: My Voice reply studio for Firefox, Google Chrome and Brave
 Includes per-user GPU connections, browser extensions and graphical setup.
""")
    launcher = root / "usr/bin/myvoice-firefox-setup"
    launcher.parent.mkdir(parents=True)
    launcher.write_text("""#!/bin/sh
set -eu
python3 /usr/share/myvoice-firefox/install-ubuntu.py
browser=$(zenity --list --title='Set up My Voice' --text='Which browser will you use?' --column=Browser 'Firefox' 'Google Chrome' 'Brave') || exit 0
case "$browser" in
  Firefox)
    zenity --info --title='My Voice for Firefox' --width=440 --ok-label='Open Firefox' --text='Choose Load Temporary Add-on. Open Desktop → Reddit Bot Files and select manifest.json. Repeat after fully restarting Firefox.'
    exec firefox --new-tab 'about:debugging#/runtime/this-firefox' ;;
  'Google Chrome') page='chrome://extensions'; program=google-chrome ;;
  Brave) page='brave://extensions'; program=brave-browser ;;
  *) exit 0 ;;
esac
zenity --info --title="My Voice for $browser" --width=440 --text="In $browser open $page and turn on Developer mode. Click Load unpacked and choose Desktop → My Voice for Chrome and Brave."
if command -v "$program" >/dev/null 2>&1; then exec "$program" "$page"; fi
""")
    shortcut = root / "usr/share/applications/myvoice-firefox.desktop"
    shortcut.parent.mkdir(parents=True)
    shortcut.write_text("""[Desktop Entry]
Type=Application
Name=Set up My Voice
Comment=Install the Firefox, Chrome or Brave extension and GPU helper
Keywords=My Voice;Firefox;Google Chrome;Brave;GPU;
Exec=/usr/bin/myvoice-firefox-setup
Icon=/usr/share/myvoice-firefox/extension/icons/128.png
Categories=Utility;
Terminal=false
""")
    for path in root.rglob("*"):
        os.chmod(path, 0o755 if path.is_dir() or path == launcher else 0o644)
    name = f"myvoice-firefox_{VERSION}_all.deb"
    subprocess.run(["dpkg-deb", "--root-owner-group", "--build", str(root), str(OUTPUTS / name)], check=True)
    extract = Path(tmp) / "verify"
    subprocess.run(["dpkg-deb", "-x", str(OUTPUTS / name), str(extract)], check=True)
    temp_home = Path(tmp) / "new-desktop"
    temp_home.mkdir()
    setup_env = {**os.environ, "HOME": str(temp_home), "XDG_CONFIG_HOME": str(temp_home / ".config"),
                 "XDG_DATA_HOME": str(temp_home / ".local/share")}
    setup = ["python3", str(extract / "usr/share/myvoice-firefox/install-ubuntu.py")]
    subprocess.run(setup, check=True, env=setup_env)
    manifest = json.loads((temp_home / ".mozilla/native-messaging-hosts/io.myvoice.gpu.json").read_text())
    assert os.access(manifest["path"], os.X_OK)
    assert manifest["allowed_extensions"] == [manifest_for("firefox")["browser_specific_settings"]["gecko"]["id"]]
    assert (temp_home / "Desktop/Reddit Bot Files/manifest.json").is_file()
    chromium_folder = temp_home / "Desktop/My Voice for Chrome and Brave"
    assert json.loads((chromium_folder / "manifest.json").read_text()) == manifest_for("chrome-brave")
    for folder in ("google-chrome", "BraveSoftware/Brave-Browser", "chromium"):
        host = json.loads((temp_home / ".config" / folder / "NativeMessagingHosts/io.myvoice.gpu.json").read_text())
        assert host["allowed_origins"] == [f"chrome-extension://{chromium_id()}/"]
        assert "allowed_extensions" not in host and host["path"] == manifest["path"]
    shortcut = temp_home / "Desktop/io.myvoice.GpuManager.desktop"
    assert not shortcut.exists()
    owner = temp_home / ".local/share/myvoice-connection/queue-owner"
    owner.parent.mkdir(parents=True)
    owner.touch(mode=0o600)
    subprocess.run(setup, check=True, env=setup_env)
    assert os.access(shortcut, os.X_OK)
    assert (temp_home / ".local/share/applications" / shortcut.name).read_bytes() == shortcut.read_bytes()
    assert (temp_home / ".local/share/reddit-bot-firefox/companion/gpu_manager.py").is_file()
    assert not list(target.rglob("*.pub")) and not list(target.rglob("*.pyc"))
    print("Verified the package and per-user setup in a fresh Ubuntu home.")
