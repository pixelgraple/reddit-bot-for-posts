import base64
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
STATE = Path.home() / ".local/share/myvoice-connection"
IDENTITY = STATE / "device"
WIN_SSH = Path("/mnt/c/Windows/System32/OpenSSH/ssh.exe")


def atomic(path, data):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as temp:
        json.dump(data, temp, ensure_ascii=False)
    os.replace(temp.name, path)


def read(path, default):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return default


def endpoint(text):
    if not isinstance(text, str) or len(text) > 2048 or "PRIVATE KEY" in text:
        raise ValueError("Paste the SSH command from the Vast Connect button.")
    parts = shlex.split(text.strip())
    if parts[:1] == ["ssh"]:
        parts.pop(0)
    dest = None
    port = 22
    while parts:
        item = parts.pop(0)
        if item == "ssh-ed25519" and dest:
            break
        if item == "-p" or item.startswith("-p") and len(item) > 2:
            value = parts.pop(0) if item == "-p" and parts else item[2:]
            if not value.isascii() or not value.isdigit() or not 1 <= int(value) <= 65535:
                raise ValueError("The SSH port should be between 1 and 65535.")
            port = int(value)
        elif item == "-L" or item.startswith("-L") and len(item) > 2:
            value = parts.pop(0) if item == "-L" and parts else item[2:]
            if not re.fullmatch(r"(?:127\.0\.0\.1:)?[0-9]+:(?:localhost|127\.0\.0\.1):[0-9]+", value):
                raise ValueError("Paste the standard SSH command from Vast.")
        elif item in ("-N", "-T"):
            continue
        elif dest is None and re.fullmatch(r"[a-z_][a-z0-9_-]{0,31}@[A-Za-z0-9.\[\]:-]+", item):
            dest = item
        else:
            raise ValueError("Paste the SSH command shown by Vast, including its port and username.")
    if not dest:
        raise ValueError("The SSH command needs a username and host.")
    user, host = dest.lower().split("@")
    host = host.strip("[]")
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        if not re.fullmatch(r"(?:[a-z0-9][a-z0-9-]*\.)+vast\.ai|vast\.ai", host):
            raise ValueError("Use the rental’s public IP address or its vast.ai SSH hostname.") from None
    else:
        if not addr.is_global or addr.is_multicast:
            raise ValueError("Use the public IP address in the Vast Connect dialog.")
    return {"user": user, "host": host, "port": port}


def address(ep):
    host = f'[{ep["host"]}]' if ":" in ep["host"] else ep["host"]
    return f'ssh -p {ep["port"]} {ep["user"]}@{host}'


def pubkey(text):
    parts = text.strip().split()
    if len(parts) < 2 or parts[0] != "ssh-ed25519" or not re.fullmatch(r"[A-Za-z0-9+/]{68}", parts[1]):
        raise ValueError("Paste the public device key copied from My Voice.")
    key = base64.b64decode(parts[1], validate=True)
    if key[:19] != b"\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20" or len(key) != 51:
        raise ValueError("Invalid public device key.")
    return "ssh-ed25519 " + parts[1]


def device_key():
    with (STATE / "key.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not IDENTITY.exists():
            subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "myvoice-device", "-f", str(IDENTITY)], check=True)
        return pubkey(Path(str(IDENTITY) + ".pub").read_text())


def fingerprint(key):
    raw = base64.b64decode(pubkey(key).split()[1])
    return "SHA256:" + base64.b64encode(hashlib.sha256(raw).digest()).decode().rstrip("=")


def managers():
    yield {"type": "native"}
    yield {"type": "native", "key": str(IDENTITY)}
    for path in sorted((Path.home() / ".ssh").glob("vast*.pub")):
        identity = path.with_suffix("")
        if identity.is_file():
            yield {"type": "native", "key": str(identity)}
    config = read(STATE / "desktop.json", {})
    if WIN_SSH.is_file() and config.get("windowsIdentity"):
        yield {"type": "windows", "key": config["windowsIdentity"]}


def ssh(ep, login=None):
    windows = login and login.get("type") == "windows"
    args = [str(WIN_SSH) if windows else "/usr/bin/ssh", "-F", "NUL" if windows else "/dev/null",
            "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new",
            "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=12", "-o", "ServerAliveCountMax=2",
            "-o", "ClearAllForwardings=yes", "-o", "LogLevel=ERROR", "-p", str(ep["port"])]
    if login is None:
        args += ["-o", "IdentitiesOnly=yes", "-i", str(IDENTITY)]
        runtime = Path("/run/user") / str(os.getuid())
        if runtime.is_dir() and runtime.stat().st_uid == os.getuid() and not runtime.stat().st_mode & 0o077:
            # OpenSSH adds a temporary suffix when opening a Unix socket. A long
            # home directory can exceed its path limit before authentication.
            device = hashlib.sha256(str(IDENTITY).encode()).hexdigest()[:12]
            args += ["-o", "ControlMaster=auto", "-o", "ControlPersist=60",
                     "-o", f"ControlPath={runtime}/mv-{device}-%C"]
    elif login.get("key"):
        args += ["-o", "IdentitiesOnly=yes", "-i", login["key"]]
    return args + [ep["user"] + "@" + ep["host"]]


def run_ssh(ep, login, command, data=b"", timeout=22):
    return subprocess.run(ssh(ep, login) + [command], input=data, capture_output=True, timeout=timeout)


def ssh_reason(output):
    msg = output.decode(errors="replace").lower()
    if "host identification has changed" in msg or "host key verification failed" in msg:
        return "The rental’s SSH host key changed. Verify its identity in Vast before trusting the new key."
    if "permission denied" in msg:
        return "SSH access was denied. Add this desktop’s public key in Vast, or ask the GPU owner to pair it."
    if "timed out" in msg or "refused" in msg or "no route" in msg or "resolve hostname" in msg:
        return "The rental is offline or its SSH address is unreachable."
    return "The SSH connection closed. Check that the rental is running and the SSH port is correct."


def remote_config(ep, login, key, *, full=False, remove=False):
    script = base64.b64encode((HERE / "remote_setup.py").read_bytes()).decode()
    command = 'python3 -I -c "import base64;exec(base64.b64decode(\'' + script + '\'))"'
    options = {"key": pubkey(key), "remove": remove}
    if full:
        options["files"] = {"rpc": (HERE / "model_rpc.py").read_text(), "engine": (HERE / "install-engine.sh").read_text(),
                            "warm": (HERE / "keep-warm.py").read_text()}
    result = run_ssh(ep, login, command, json.dumps(options).encode(), timeout=45)
    if result.returncode:
        last = result.stderr.decode(errors="replace").strip().splitlines()
        raise ValueError(last[-1][:240] if last and result.returncode != 255 else ssh_reason(result.stderr))


def remote_status(ep):
    result = run_ssh(ep, None, INFERENCE, b'{"action":"models"}\n', timeout=14)
    if result.returncode:
        raise ValueError(ssh_reason(result.stderr))
    try:
        packet = json.loads(result.stdout)
        if packet.get("error"):
            raise ValueError("Ollama is starting or the cloud model service is offline.")
        if not isinstance(packet["models"], list):
            raise ValueError("Invalid model list from the rental.")
        return packet
    except (json.JSONDecodeError, KeyError):
        raise ValueError("This desktop has not been paired with this GPU yet.") from None


def remote_models(ep):
    return remote_status(ep)["models"]


# A rental on which the user registered this device with Vast may already allow
# its key before our restricted entry is read. Use the same fixed RPC in that case.
INFERENCE = 'if test -r /usr/local/lib/myvoice-gpu/model_rpc.py; then exec /usr/bin/python3 -I /usr/local/lib/myvoice-gpu/model_rpc.py; else exec /usr/bin/python3 -I "$HOME/.local/share/myvoice-gpu/model_rpc.py"; fi'
