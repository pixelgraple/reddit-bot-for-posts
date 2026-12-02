"""Build the unsigned Firefox extension and Ubuntu desktop helper on Linux."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

PROJECT = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--out", type=Path, default=PROJECT / "dist", help="Output directory")
OUTPUTS = parser.parse_args().out.resolve()
VERSION = json.loads((PROJECT / "extension/manifest.json").read_text())["version"]
OUTPUTS.mkdir(parents=True, exist_ok=True)
extension = PROJECT / "extension"
zip_path = OUTPUTS / f"myvoice-firefox-{VERSION}.zip"
with ZipFile(zip_path, "w", ZIP_DEFLATED) as package:
    for file in sorted(extension.rglob("*")):
        if file.is_file():
            package.write(file, file.relative_to(extension))
with ZipFile(zip_path) as package:
    assert package.testzip() is None and json.loads(package.read("manifest.json"))["version"] == VERSION

with tempfile.TemporaryDirectory(prefix="myvoice-deb-") as tmp:
    root = Path(tmp) / "root"
    target = root / "usr/share/myvoice-firefox"
    target.mkdir(parents=True)
    shutil.copytree(PROJECT / "extension", target / "extension")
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
Description: Firefox Reddit reply studio with local and shared GPU connections
 Includes the Ubuntu desktop helper, Firefox extension and graphical setup.
""")
    launcher = root / "usr/bin/myvoice-firefox-setup"
    launcher.parent.mkdir(parents=True)
    launcher.write_text("""#!/bin/sh
set -eu
python3 /usr/share/myvoice-firefox/install-ubuntu.py
zenity --info --title='My Voice for Firefox' --width=440 --ok-label='Open Firefox' --text='In Firefox, choose Load Temporary Add-on. Open Desktop → Reddit Bot Files and select manifest.json.\n\nOpen My Voice, then choose Public queue, My Vast rental, or Local GPU in GPU settings.'
exec firefox --new-tab 'about:debugging#/runtime/this-firefox'
""")
    shortcut = root / "usr/share/applications/myvoice-firefox.desktop"
    shortcut.parent.mkdir(parents=True)
    shortcut.write_text("""[Desktop Entry]
Type=Application
Name=Set up My Voice for Firefox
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
    assert (temp_home / "Desktop/Reddit Bot Files/manifest.json").is_file()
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
