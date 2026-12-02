#!/usr/bin/env python3
"""Install or open the private My Voice usage dashboard from its paired Ubuntu desktop."""
import argparse
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

OWNER = Path.home() / ".local/share/myvoice-connection/queue-owner"
ADMIN_URL = "https://beastai.net/myvoice/admin/"


def open_code():
    token = OWNER.read_text(encoding="ascii").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{40,128}", token):
        raise ValueError("Pair this Ubuntu account with the queue owner first.")
    conn = http.client.HTTPSConnection("beastai.net", timeout=12)
    try:
        conn.request("POST", "/myvoice/v1/owner/web-login", body=b"",
                     headers={"Authorization": "Bearer " + token})
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError("The queue could not authorize this desktop. Check the connection and owner pairing.")
        code = json.loads(response.read(2048)).get("code")
        if not isinstance(code, str) or not re.fullmatch(r"[A-Z2-7]{24}", code):
            raise ValueError("The queue did not return a valid sign-in code.")
        return code
    finally:
        conn.close()


def write_file(path, content, mode):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(content)
        os.fchmod(tmp.fileno(), mode)
    os.replace(tmp.name, path)


def install():
    if not OWNER.is_file():
        raise ValueError("Install this shortcut on the Ubuntu account already paired as the GPU queue owner.")
    data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    program = data / "myvoice-admin/owner_desktop.py"
    write_file(program, Path(__file__).read_bytes(), 0o700)
    desktop = Path.home() / "Desktop"
    if shutil.which("xdg-user-dir"):
        candidate = Path(subprocess.check_output(["xdg-user-dir", "DESKTOP"], text=True).strip())
        if candidate.is_absolute() and candidate != Path.home():
            desktop = candidate
    target = ''.join('\\' + char if char in '"`$\\' else char for char in str(program))
    target = target.replace('\\', '\\\\').replace('%', '%%')
    icon = Path.home() / ".local/share/reddit-bot-firefox/extension/icons/128.png"
    admin_icon = str(icon) if icon.is_file() else "utilities-system-monitor"
    for name, file, arg in [("My Voice Admin", "io.myvoice.UsageAdmin.desktop", ""),
                            ("My Voice Admin Code", "io.myvoice.UsageCode.desktop", " --show-code")]:
        entry = ("[Desktop Entry]\nType=Application\nName=" + name + "\n"
                 + 'Exec=/usr/bin/python3 "' + target + '"' + arg + "\n"
                 + "Icon=" + ("dialog-password" if arg else admin_icon) + "\n"
                 + "Categories=Utility;\nKeywords=My Voice;GPU;usage;tokens;admin;\nTerminal=false\n").encode()
        write_file(data / "applications" / file, entry, 0o644)
        shortcut = desktop / file
        write_file(shortcut, entry, 0o700)
        if shutil.which("gio"):
            subprocess.run(["gio", "set", "-t", "string", str(shortcut), "metadata::trusted", "true"],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False, timeout=5)
    print("Installed My Voice Admin and My Voice Admin Code on the desktop and in Applications.")


def dialog(title, message, code=None):
    # WSLg can expose a Wayland socket alongside an active X11 remote desktop.
    if os.environ.get("XDG_SESSION_TYPE") == "x11" and os.environ.get("DISPLAY"):
        os.environ.setdefault("GDK_BACKEND", "x11")
    import gi
    gi.require_version("Gtk", "3.0")
    from gi.repository import Gtk
    box = Gtk.MessageDialog(text=title, buttons=Gtk.ButtonsType.CLOSE)
    box.set_title(title)
    box.format_secondary_text(message)
    if code:
        field = Gtk.Entry()
        field.set_text("-".join(code[i:i+6] for i in range(0, len(code), 6)))
        field.set_width_chars(32)
        field.set_editable(False)
        field.set_alignment(0.5)
        box.get_message_area().pack_start(field, False, False, 6)
        field.show()
        field.grab_focus()
        field.select_region(0, -1)
    box.run()
    box.destroy()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--install", action="store_true")
    group.add_argument("--show-code", action="store_true")
    args = parser.parse_args()
    if args.install:
        install()
        return
    try:
        code = open_code()
        if args.show_code:
            dialog("My Voice Admin Code", "Enter this single-use code at beastai.net/myvoice/admin/ within two minutes.", code)
        else:
            opener = ["firefox"] if shutil.which("firefox") else ["xdg-open"]
            subprocess.Popen(opener + [ADMIN_URL + "#" + code], start_new_session=True,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except (OSError, ValueError, http.client.HTTPException) as exc:
        message = str(exc) if isinstance(exc, ValueError) and not isinstance(exc, json.JSONDecodeError) else "Check your network and the My Voice owner pairing, then try again."
        dialog("Could not open My Voice Admin", message)


if __name__ == "__main__":
    main()
