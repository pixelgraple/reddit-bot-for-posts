# Operating the My Voice queue

The public broker accepts drafting and reference-indexing requests over HTTPS. It dispatches jobs in arrival order and reserves one slot per registered rental. The owner desktop provisions the model service and installs a dedicated inference-only SSH key on each rental. [Public status](https://beastai.net/myvoice/)

## Start a broker

On a Linux host with systemd, Python 3.10 or later, OpenSSH client tools and Nginx, install the queue files from this directory. Run the following once as a server administrator.

```sh
useradd --system --user-group --home-dir /var/lib/myvoice-queue --shell /usr/sbin/nologin myvoice-queue
install -d -m 755 /opt/myvoice-queue
install -d -m 700 -o myvoice-queue -g myvoice-queue /var/lib/myvoice-queue
install -m 644 server.py pool.py usage.py web_admin.py dashboard.js dashboard.css index.html terms.html admin.html admin.js moderation.js history.js requirements.txt /opt/myvoice-queue/
python3 -m venv /opt/myvoice-queue/venv
/opt/myvoice-queue/venv/bin/pip install -r /opt/myvoice-queue/requirements.txt
runuser -u myvoice-queue -- python3 -c 'import os,pathlib,secrets; os.umask(0o077); p=pathlib.Path("/var/lib/myvoice-queue/owner-token"); f=p.open("x"); f.write(secrets.token_urlsafe(48)); f.close()'
runuser -u myvoice-queue -- ssh-keygen -q -t ed25519 -N '' -f /var/lib/myvoice-queue/inference_key
install -m 644 myvoice-queue.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now myvoice-queue
```

Include the supplied `nginx.conf` locations inside the HTTPS virtual host. Check the configuration with `nginx -t` before reloading Nginx. The listener is bound to `127.0.0.1:18176`. For a deployment behind a CDN, configure Nginx to trust client IP headers only from your CDN’s verified addresses so per-network limits work. The included route overwrites the upstream address header. Check `/myvoice/v1/status` for availability.

The distributed Firefox client and helper use `https://beastai.net/myvoice/`. To operate a separate installation, change the service URL in `extension/public-queue.mjs`, `extension/studio.html`, `extension/manifest.json` and `companion/public_pool.py` before building the package.

## Enable the owner desktop

Create `~/.local/share/myvoice-connection/` with mode `0700` for the Ubuntu account running Firefox. Transfer the server’s `owner-token` over an authenticated private channel to `~/.local/share/myvoice-connection/queue-owner` with mode `0600`. Run **Set up My Voice for Firefox** under that account to add **Manage GPUs** to the desktop and Applications. The native helper reads the token when the owner uses the manager.

Open **Manage GPUs** from Ubuntu or the Firefox Reply Studio sidebar. Paste the rental connection command and choose **Set up & add GPU**. The desktop needs working non-interactive SSH access to that rental. It adds the broker’s restricted public key, pins the rental’s SSH host key and verifies both models before advertising the slot. Add separate SSH endpoints for additional slots.

To install both shortcuts on the paired Ubuntu desktop and in Applications, run `python3 firefox/queue/owner_desktop.py --install` as that desktop user. **My Voice Admin** opens the private report and shared GPU access controls in Firefox. Double-click **My Voice Admin Code** to see a single-use, two-minute code for signing in on another device. The desktop keeps its existing owner key. The browser session expires after eight hours, on sign-out or when the queue service restarts. [Web admin](https://beastai.net/myvoice/admin/)

Use **Ban browser** or **Ban account** in the usage table, or **Ban a Reddit account** in Shared GPU access to enter a name directly. Choose the reason and confirm. **Lift ban** removes that restriction. Restrictions persist across service restarts and stop matching shared drafts, reference indexing and ticket access. A browser ban targets the installation. A Reddit-account ban matches the voluntarily supplied username across installations, ignoring case. The public terms explain fair use and moderation. [Terms of Service](https://beastai.net/myvoice/terms/)

GPU registrations, host pins, broker keys and usage history live in `/var/lib/myvoice-queue`. Preserve that directory across upgrades. Restarting the broker clears private ticket payloads and marks unfinished operations interrupted. Drain the queue before restarting. Removing a worker stops new assignments and lets an active request finish. Terminate rentals separately in Vast when you are ready to stop the rental.

## Usage records

Every accepted public drafting or indexing request creates one operation in `usage.sqlite3`. Its record includes its model, worker slot, outcome, timings, pseudonymous browser identifier and the input and output token counts reported by the inference worker. Embeddings generate zero output tokens. Missing counts stay unknown. A cancellation before dispatch uses zero tokens. A repeated request ID from the same browser cannot generate a second operation. Local inference and private rental traffic bypass this broker. Public usage is free.

The public dashboard streams queue health, active browser counts, GPU availability and recent draft timings. The private web admin shows active browser IDs and their latest known IPs, distinct known IPs, input and output tokens, completed drafts and last activity by opted-in Reddit name or anonymous browser. Check-in IPs stay in memory while active. The latest accepted request IP is retained in the active database for approximately 30 days after that request; backups may retain it longer. The average queue wait is the arithmetic mean of recorded waits for operations that started during the selected period, including reference indexing, independent of the people search filter. Anonymous requests remain under their browser ID when the user later shares a name. A person can appear on multiple rows, and neither browser IDs nor IPs are verified people counts. The report supports all recorded time, 24 hours, 7 days and 30 days, with an expandable usage chart and recent operation list.

For the native owner log, open **Reply Studio → Manage GPUs → Private operation log**. The authenticated `GET /v1/owner/usage` API accepts `limit` (1–100) and the previous page’s `nextBefore` value as `before`. The desktop helper sends the owner credential.

People can choose to include their signed-in Reddit username in the operator’s log from GPU settings. The broker treats this client-supplied label as informational. The browser identifier tracks this installation and can change if its data is cleared. Neither identifier authenticates a paying account. The usage database excludes prompts, replies, reference text, embeddings and bearer tokens. The broker retains the latest validated request IP per browser for about 30 days; it trusts the proxy's address header only from a local peer. Keep the Nginx trusted-proxy settings correct and protect backups containing IPs. Use SQLite’s online backup facility to back up the database while it is live. Update existing workers’ `model_rpc.py` along with the broker to receive model-reported counts.
