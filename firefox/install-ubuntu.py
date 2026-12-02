#!/usr/bin/env python3
"""Install Reply Studio and its per-user native messaging host on Ubuntu."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from browser_package import chromium_id, extension_files, manifest_for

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


def desktop_folder():
    if shutil.which("xdg-user-dir"):
        result = subprocess.run(["xdg-user-dir", "DESKTOP"], capture_output=True, text=True)
        folder = Path(result.stdout.strip())
        if result.returncode == 0 and folder.is_absolute() and folder != HOME_DIR:
            return folder
    return HOME_DIR / "Desktop"


def install_manager_shortcuts(desktop):
    if not (HOME_DIR / ".local/share/myvoice-connection/queue-owner").is_file():
        return
    program = str(DEST / "companion/gpu_manager.py")
    # Desktop files process escapes twice, first as a key and then as an Exec command.
    quoted = "".join("\\" + c if c in '"`$\\' else c for c in program)
    quoted = quoted.replace("\\", "\\\\").replace("%", "%%")
    entry = (
        "[Desktop Entry]\nType=Application\nName=Manage GPUs\n"
        "Comment=Add a Vast rental to the My Voice public queue\n"
        f'Exec=/usr/bin/python3 "{quoted}"\n'
        f"Icon={DEST / 'extension/icons/128.png'}\n"
        "Categories=Utility;\nKeywords=My Voice;GPU;Vast;queue;\nTerminal=false\nStartupNotify=true\n"
    ).encode()
    app_id = "io.myvoice.GpuManager.desktop"
    data_dir = Path(os.environ.get("XDG_DATA_HOME") or HOME_DIR / ".local/share")
    replace(data_dir / "applications" / app_id, entry, 0o644)
    shortcut = desktop / app_id
    if not shortcut.is_file() or shortcut.read_bytes() != entry:
        replace(shortcut, entry, 0o700)
    else:
        shortcut.chmod(0o700)
    if shutil.which("gio"):
        try:
            subprocess.run(["gio", "set", "-t", "string", str(shortcut), "metadata::trusted", "true"],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=4)
        except subprocess.TimeoutExpired:
            pass  # The applications menu entry also works outside a graphical install session.


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--windows-identity", help="Optional path to an existing Vast key for Windows OpenSSH under WSL")
    opts = parser.parse_args()
    os.umask(0o077)
    for name in ("ssh", "ssh-keygen", "python3"):
        if not shutil.which(name):
            raise SystemExit("Install this Ubuntu prerequisite first: " + name)
    for browser, folder in (("firefox", "extension"), ("chrome-brave", "chromium-extension")):
        for name, content in extension_files(browser):
            replace(DEST / folder / name, content, 0o644)
    for name in ("host.py", "cloud.py", "model_rpc.py", "remote_setup.py", "install-engine.sh", "keep-warm.py", "public_pool.py", "gpu_manager.py"):
        replace(DEST / "companion" / name, (SOURCE / "companion" / name).read_bytes().replace(b"\r\n", b"\n"), 0o700)
    manifest = {"name": APP, "description": "My Voice local and cloud GPU connection",
                "path": str(DEST / "companion/host.py"), "type": "stdio"}
    config = Path(os.environ.get("XDG_CONFIG_HOME") or HOME_DIR / ".config")
    gecko = manifest_for("firefox")["browser_specific_settings"]["gecko"]["id"]
    firefox_host = {**manifest, "allowed_extensions": [gecko]}
    for folder in (HOME_DIR / ".mozilla", config / "mozilla"):
        replace(folder / "native-messaging-hosts" / (APP + ".json"), json.dumps(firefox_host, indent=2).encode(), 0o600)
    chromium_host = {**manifest, "allowed_origins": [f"chrome-extension://{chromium_id()}/"]}
    for folder in ("google-chrome", "BraveSoftware/Brave-Browser", "chromium"):
        replace(config / folder / "NativeMessagingHosts" / (APP + ".json"), json.dumps(chromium_host, indent=2).encode(), 0o600)
    if opts.windows_identity:
        replace(HOME_DIR / ".local/share/myvoice-connection/desktop.json",
                json.dumps({"windowsIdentity": opts.windows_identity}).encode(), 0o600)
    desktop = desktop_folder()
    desktop.mkdir(parents=True, exist_ok=True)
    install_manager_shortcuts(desktop)
    link = desktop / "Reddit Bot Files"
    if not link.exists() and not link.is_symlink():
        link.symlink_to(DEST / "extension", target_is_directory=True)
    chromium_link = desktop / "My Voice for Chrome and Brave"
    if not chromium_link.exists() and not chromium_link.is_symlink():
        chromium_link.symlink_to(DEST / "chromium-extension", target_is_directory=True)
    replace(desktop / "Reload Reddit Bot.txt", (
        "MY VOICE IN FIREFOX\n\nAfter a full Firefox restart, open about:debugging#/runtime/this-firefox.\n"
        "Click Load Temporary Add-on, then open Desktop > Reddit Bot Files > manifest.json.\n"
        "Open the green My Voice toolbar icon. Click the GPU button at the top right to choose a GPU.\n\n"
        "Cloud GPU: choose Public queue, or paste the SSH command for your own Vast rental.\n"
        "Local GPU: choose Set up local GPU, then Install & use local GPU.\n"
        "On another Ubuntu desktop, install this same package and open Share or join a cloud GPU to pair it.\n"
    ).encode(), 0o644)
    print("Firefox extension folder:", link)
    print("Chrome and Brave extension folder:", chromium_link)


if __name__ == "__main__":
    main()
