#!/usr/bin/env bash
set -euo pipefail

bundle_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
install_dir="$HOME/.local/share/my-voice"
unit_dir="$HOME/.config/systemd/user"
unit="$unit_dir/myvoice-ollama.service"
runtime="${OLLAMA_BIN:-$HOME/.local/ollama/bin/ollama}"
extension_id='ocpfmaoiocfmhkeeckkfeeoglkdlchon'

if [[ ! -x "$runtime" && -z "${OLLAMA_BIN:-}" ]]; then
  runtime="$(command -v ollama || true)"
fi
if [[ -z "$runtime" || ! -x "$runtime" || ! -f "$bundle_dir/extension/manifest.json" ]]; then
  echo 'Ollama or the extension bundle is missing. Install Ollama, or set OLLAMA_BIN to its executable.' >&2; exit 1
fi
runtime="$(readlink -f -- "$runtime")"
if [[ "$runtime" == *'%'* || "$runtime" == *'"'* || "$runtime" == *'\'* || "$runtime" == *$'\n'* ]]; then
  echo 'The Ollama path contains characters that this service file cannot safely use.' >&2; exit 1
fi
if [[ -e "$install_dir" || -e "$unit" ]]; then
  echo 'A Reddit Bot for Posts or My Voice installation already exists; nothing was overwritten.' >&2; exit 1
fi
if ! systemctl --user show-environment >/dev/null 2>&1; then
  echo 'The systemd user session is unavailable. Run this from the logged-in desktop user.' >&2; exit 1
fi
if ! command -v ss >/dev/null 2>&1; then
  echo 'The ss command is required to check port 11434 (install the iproute2 package).' >&2; exit 1
fi
if [[ -n "$(ss -Hlt '( sport = :11434 )')" ]]; then
  echo 'Port 11434 is already in use. Configure the existing Ollama service instead; see docs/INSTALL.md.' >&2; exit 1
fi
mkdir -p "$install_dir" "$unit_dir"
cp -a "$bundle_dir/extension" "$install_dir/extension"
cp -a "$bundle_dir/reference-template.md" "$install_dir/reference-template.md"
cat > "$unit" <<EOF
[Unit]
Description=Reddit Bot for Posts local Ollama service
After=default.target

[Service]
Environment=OLLAMA_HOST=127.0.0.1:11434
Environment=OLLAMA_ORIGINS=chrome-extension://$extension_id
Environment=OLLAMA_NO_CLOUD=1
Environment=OLLAMA_CONTEXT_LENGTH=16384
ExecStart="$runtime" serve
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now myvoice-ollama.service
echo "Extension folder: $install_dir/extension"
echo "Reference template: $install_dir/reference-template.md"
echo 'Ollama is configured to listen on the local machine and allow the extension origin.'
