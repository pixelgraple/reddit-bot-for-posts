"""Run over the owner's existing SSH login. A paired key can only call model_rpc."""
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile


def install(path, data, mode):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temp.write(data)
        os.fchmod(temp.fileno(), mode)
    os.replace(temp.name, path)


def configure(data):
    ssh_dir = Path.home() / ".ssh"
    ssh_dir.mkdir(mode=0o700, exist_ok=True)
    pair_key = data["key"].split()
    if len(pair_key) < 2 or pair_key[0] != "ssh-ed25519" or not re.fullmatch(r"[A-Za-z0-9+/]{68}", pair_key[1]):
        raise ValueError("Paste the public pairing key from My Voice.")
    key = base64.b64decode(pair_key[1], validate=True)
    if len(key) != 51 or key[:19] != b"\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20":
        raise ValueError("Invalid pairing key.")
    base = Path.home() / ".local/share/myvoice-gpu"
    base.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Reuse Vast's existing SSH endpoint. Paired keys cannot open shells, PTYs or tunnels.
    if os.geteuid() == 0:
        rpc_dir = Path("/usr/local/lib/myvoice-gpu")
        rpc_dir.mkdir(mode=0o755, parents=True, exist_ok=True)
        runuser = shutil.which("runuser")
        if not runuser:
            raise ValueError("This image needs runuser for restricted GPU sharing.")
        command = f"{runuser} -u nobody -- /usr/bin/python3 -I /usr/local/lib/myvoice-gpu/model_rpc.py"
    else:
        rpc_dir = base
        command = "/usr/bin/python3 -I .local/share/myvoice-gpu/model_rpc.py"
    files = data.get("files")
    if files is not None:
        install(rpc_dir / "model_rpc.py", files["rpc"].encode(), 0o644)
        install(base / "install-engine.sh", files["engine"].encode(), 0o700)
        install(base / "keep-warm.py", files["warm"].encode(), 0o600)
    if not (rpc_dir / "model_rpc.py").is_file():
        raise ValueError("Connect the rental as its owner first.")
    ident = hashlib.sha256(key).hexdigest()
    peers = rpc_dir / "peers"
    peers.mkdir(mode=0o755, exist_ok=True)
    # The parent/root directory may have an inherited 077 umask on a fresh image.
    if os.geteuid() == 0:
        rpc_dir.chmod(0o755)
        peers.chmod(0o755)
    old_line = f'restrict,command="{command}" ssh-ed25519 {pair_key[1]} myvoice-device'
    line = f'restrict,command="{command} --peer={ident}" ssh-ed25519 {pair_key[1]} myvoice-device'
    path = ssh_dir / "authorized_keys"
    # Keep every pre-existing owner key and every other paired desktop.
    with (ssh_dir / ".myvoice-keys.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        original = path.read_text() if path.exists() else ""
        lines = original.splitlines()
        lines = [entry for entry in lines if entry != old_line]
        if data.get("remove"):
            (peers / ident).unlink(missing_ok=True)
            lines = [entry for entry in lines if entry != line]
        else:
            install(peers / ident, b"paired\n", 0o644)
            if line not in lines:
                lines.append(line)
        if lines != original.splitlines():
            install(path, ("\n".join(lines) + "\n").encode(), 0o600)


if __name__ == "__main__":
    configure(json.load(sys.stdin))
