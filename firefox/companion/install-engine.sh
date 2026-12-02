#!/usr/bin/env bash
set -euo pipefail
umask 077
role=${1:?local or cloud}
case "$role" in local|cloud) ;; *) exit 2 ;; esac
base="$HOME/.local/share/myvoice-gpu"
mkdir -p "$base"
exec 9>"$base/install.lock"
flock -w 1800 9 || { echo "Another GPU installation is still running." >&2; exit 1; }
port=11436
url="http://127.0.0.1:$port"
stage() { printf 'STEP %s\n' "$*"; }
if ! command -v nvidia-smi >/dev/null && [ -x /usr/lib/wsl/lib/nvidia-smi ]; then
  export PATH="/usr/lib/wsl/lib:$PATH"
fi
gpu=$(nvidia-smi --query-gpu=name --format=csv,noheader | head -1)
[ -n "$gpu" ] || { echo "Ubuntu could not find an NVIDIA GPU." >&2; exit 1; }
stage "Found $gpu"
case "$(uname -m)" in x86_64) arch=amd64 ;; aarch64) arch=arm64 ;; *) echo "This GPU installer needs x86-64 or ARM64 Linux." >&2; exit 1 ;; esac
if ! command -v curl >/dev/null || ! command -v zstd >/dev/null; then
  if [ "$(id -u)" = 0 ] && command -v apt-get >/dev/null; then
    apt-get -qq update && DEBIAN_FRONTEND=noninteractive apt-get -qq install -y curl zstd
  else
    echo "Install curl and zstd in Ubuntu, then choose Install again." >&2; exit 1
  fi
fi
# An existing local Ollama installation can be used without changing its service.
if [ "$role" = local ] && curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:11434/api/version 2>/dev/null | python3 -c 'import json,sys; assert json.load(sys.stdin)["version"]' 2>/dev/null; then
  port=11434
  url="http://127.0.0.1:$port"
else
  if [ ! -x "$base/runtime/bin/ollama" ]; then
    stage "Downloading the Ollama runtime"
    mkdir -p "$base/downloads"
    archive="$base/downloads/ollama-$arch.tar.zst"
    curl --proto '=https' --proto-redir '=https' --retry 4 --retry-delay 2 --connect-timeout 20 --speed-time 90 --speed-limit 1024 -fsSL -C - -o "$archive" "https://ollama.com/download/ollama-linux-$arch.tar.zst" ||
      curl --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 20 --speed-time 90 --speed-limit 1024 -fsSL -o "$archive" "https://ollama.com/download/ollama-linux-$arch.tar.zst"
    stage "Unpacking the GPU runtime"
    staging=$(mktemp -d "$base/runtime.XXXXXX")
    trap 'rm -rf -- "$staging"' EXIT
    tar --zstd --no-same-owner -xf "$archive" -C "$staging"
    test -x "$staging/bin/ollama"
    mv -T "$staging" "$base/runtime"
    trap - EXIT
    rm -f -- "$archive"
  fi
  stage "Starting the private model service"
  cat >"$base/serve.sh.tmp" <<'SERVICE'
#!/bin/sh
set -eu
base="$HOME/.local/share/myvoice-gpu"
export OLLAMA_HOST=127.0.0.1:11436 OLLAMA_MODELS="$base/models" OLLAMA_NUM_PARALLEL=1 OLLAMA_MAX_LOADED_MODELS=1 OLLAMA_NO_CLOUD=1
export LD_LIBRARY_PATH="/usr/lib/wsl/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
SERVICE
  if [ "$role" = cloud ]; then
    test -f "$base/keep-warm.py"
    printf '%s\n' 'exec /usr/bin/python3 "$base/keep-warm.py"' >>"$base/serve.sh.tmp"
  else
    printf '%s\n' 'exec "$base/runtime/bin/ollama" serve' >>"$base/serve.sh.tmp"
  fi
  chmod 700 "$base/serve.sh.tmp"
  mv -f "$base/serve.sh.tmp" "$base/serve.sh"
  if [ "$role" = cloud ] && [ "$(id -u)" = 0 ] && [ -d /etc/supervisor/conf.d ] && command -v supervisorctl >/dev/null; then
    conf=/etc/supervisor/conf.d/myvoice-gpu.conf
    stamp=$(cat "$base/serve.sh" "$base/keep-warm.py" | sha256sum | cut -c1-16)
    cat >"$conf.tmp" <<EOF
[program:myvoice-gpu]
command=$base/serve.sh
environment=HOME="$HOME",MYVOICE_SERVICE_VERSION="$stamp"
autostart=true
autorestart=true
stopasgroup=true
killasgroup=true
stdout_logfile=$base/service.log
stdout_logfile_maxbytes=2MB
stderr_logfile=$base/service-error.log
stderr_logfile_maxbytes=2MB
EOF
    mv -f "$conf.tmp" "$conf"
    supervisorctl reread >/dev/null && supervisorctl update myvoice-gpu >/dev/null
    if ! supervisorctl status myvoice-gpu | grep -Eq 'RUNNING|STARTING'; then supervisorctl start myvoice-gpu >/dev/null; fi
  elif [ "$role" = local ] && command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; then
    mkdir -p "$HOME/.config/systemd/user"
    cat >"$HOME/.config/systemd/user/myvoice-gpu.service" <<'UNIT'
[Unit]
Description=My Voice local GPU
[Service]
ExecStart="%h/.local/share/myvoice-gpu/serve.sh"
Restart=on-failure
[Install]
WantedBy=default.target
UNIT
    systemctl --user daemon-reload
    systemctl --user enable --now myvoice-gpu.service
  elif ! curl --noproxy '*' -fsS --max-time 2 "$url/api/version" >/dev/null 2>&1; then
    nohup "$base/serve.sh" </dev/null >"$base/service.log" 2>&1 9>&- &
  fi
fi
for _ in $(seq 1 60); do
  if curl --noproxy '*' -fsS --max-time 2 "$url/api/version" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl --noproxy '*' -fsS --max-time 3 "$url/api/version" >/dev/null || { echo "Ollama could not start. Check the GPU service log." >&2; exit 1; }
python3 - "$port" <<'MODELS'
import http.client, json, os, pathlib, sys
port=int(sys.argv[1])
for label, model in [('writing model','richardyoung/qwen3-4b-instruct-2507-abliterated'), ('reference model','nomic-embed-text')]:
    conn=http.client.HTTPConnection('127.0.0.1',port,timeout=180)
    conn.request('GET','/api/tags')
    tags=json.load(conn.getresponse()).get('models',[])
    if any(item.get('name') in (model,model+':latest') for item in tags):
        conn.close()
        continue
    print('STEP Downloading the '+label,flush=True)
    conn.request('POST','/api/pull',json.dumps({'model':model,'stream':True}),{'Content-Type':'application/json'})
    response=conn.getresponse()
    if response.status!=200: raise SystemExit('Model download returned HTTP '+str(response.status))
    last=-1
    ok=False
    for raw in response:
        packet=json.loads(raw)
        if packet.get('error'): raise SystemExit(packet['error'])
        if packet.get('total',0)>40_000_000:
            percent=100*packet.get('completed',0)//packet['total']
            if percent//5!=last:
                print(f'STEP Downloading the {label} · {percent}%',flush=True)
                last=percent//5
        ok=packet.get('status')=='success'
    conn.close()
    if not ok: raise SystemExit('The model download ended early. Run setup again to resume.')
base=pathlib.Path.home()/'.local/share/myvoice-gpu'
tmp=base/'port.tmp'
tmp.write_text(str(port))
os.replace(tmp,base/'port')
MODELS
stage "Both models are ready"
