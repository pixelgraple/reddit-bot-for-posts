#!/usr/bin/env python3
"""Install the Firefox files and the per-user native messaging host on Ubuntu."""
import argparse
import json
import os
from pathlib import Path
import shutil
import tempfile

SOURCE = Path(__file__).resolve().parent
HOME_DIR = Path.home()
DEST = HOME_DIR / ".local/share/reddit-bot-firefox"
APP = "io.myvoice.gpu"


def replace(path, data, mode):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temp.write(data)
        os.fchmod(temp.fileno(), mode)
    os.replace(temp.name, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--windows-identity", help="Optional path to an existing Vast key for Windows OpenSSH under WSL")
    opts = parser.parse_args()
    os.umask(0o077)
    for name in ("ssh", "ssh-keygen", "python3"):
        if not shutil.which(name):
            raise SystemExit("Install this Ubuntu prerequisite first: " + name)
    for path in sorted((SOURCE / "extension").rglob("*")):
        if path.is_file():
            replace(DEST / path.relative_to(SOURCE), path.read_bytes(), 0o644)
    for name in ("host.py", "cloud.py", "model_rpc.py", "remote_setup.py", "install-engine.sh", "keep-warm.py", "public_pool.py"):
        replace(DEST / "companion" / name, (SOURCE / "companion" / name).read_bytes().replace(b"\r\n", b"\n"), 0o700)
    manifest = {"name": APP, "description": "My Voice local and cloud GPU connection",
                "path": str(DEST / "companion/host.py"), "type": "stdio",
                "allowed_extensions": ["reddit-bot-for-posts@pixelgraple.github.io"]}
    dirs = [HOME_DIR / ".mozilla", Path(os.environ.get("XDG_CONFIG_HOME", HOME_DIR / ".config")) / "mozilla"]
    for folder in dirs:
        replace(folder / "native-messaging-hosts" / (APP + ".json"), json.dumps(manifest, indent=2).encode(), 0o600)
    if opts.windows_identity:
        replace(HOME_DIR / ".local/share/myvoice-connection/desktop.json",
                json.dumps({"windowsIdentity": opts.windows_identity}).encode(), 0o600)
    desktop = HOME_DIR / "Desktop"
    desktop.mkdir(exist_ok=True)
    link = desktop / "Reddit Bot Files"
    if not link.exists() and not link.is_symlink():
        link.symlink_to(DEST / "extension", target_is_directory=True)
    replace(desktop / "Reload Reddit Bot.txt", (
        "MY VOICE IN FIREFOX\n\nAfter a full Firefox restart, open about:debugging#/runtime/this-firefox.\n"
        "Click Load Temporary Add-on, then open Desktop > Reddit Bot Files > manifest.json.\n"
        "Open the green My Voice toolbar icon. Click the GPU button at the top right to choose a GPU.\n\n"
        "Cloud GPU: choose Public queue, or paste the SSH command for your own Vast rental.\n"
        "Local GPU: choose Set up local GPU, then Install & use local GPU.\n"
        "On another Ubuntu desktop, install this same package and open Share or join a cloud GPU to pair it.\n"
    ).encode(), 0o644)
    print("My Voice is installed for this Ubuntu user. Firefox extension folder:", DEST / "extension")


if __name__ == "__main__":
    main()
