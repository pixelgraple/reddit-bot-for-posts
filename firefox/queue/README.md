# Operating the My Voice queue

The public broker accepts drafting and reference-indexing requests over HTTPS. It dispatches jobs in arrival order and reserves one slot per registered rental. The owner desktop provisions the model service and installs a dedicated inference-only SSH key on each rental. [Public status](https://beastai.net/myvoice/)

## Start a broker

On a Linux host with systemd, Python 3.10 or later, OpenSSH client tools and Nginx, install the queue files from this directory. Run the following once as a server administrator.

```sh
useradd --system --user-group --home-dir /var/lib/myvoice-queue --shell /usr/sbin/nologin myvoice-queue
install -d -m 755 /opt/myvoice-queue
install -d -m 700 -o myvoice-queue -g myvoice-queue /var/lib/myvoice-queue
install -m 644 server.py pool.py usage.py dashboard.js dashboard.css index.html requirements.txt /opt/myvoice-queue/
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

GPU registrations, host pins, broker keys and usage history live in `/var/lib/myvoice-queue`. Preserve that directory across upgrades. Restarting the broker clears private ticket payloads and marks unfinished operations interrupted. Drain the queue before restarting. Removing a worker stops new assignments and lets an active request finish. Terminate rentals separately in Vast when you are ready to stop the rental.

## Usage records

Every accepted public drafting or indexing request creates one operation in `usage.sqlite3`. Its record includes its model, worker slot, outcome, timings, pseudonymous browser identifier and the input and output token counts reported by the inference worker. Embeddings generate zero output tokens. Missing counts stay unknown. A cancellation before dispatch uses zero tokens. A repeated request ID from the same browser cannot generate a second operation. Local inference and private rental traffic bypass this broker. Public usage is free.

The public dashboard streams queue health, aggregate token history and an anonymous recent activity list. The range buttons cover 24 hours, 7 days and 30 days. For the private owner log, open **Reply Studio → Manage GPUs → Private operation log** on the owner desktop. The authenticated `GET /v1/owner/usage` API accepts `limit` (1–100) and the previous page’s `nextBefore` value as `before`. The desktop helper sends the owner credential.

People can choose to include their signed-in Reddit username in the operator’s log from GPU settings. The broker treats this client-supplied label as informational. The browser identifier tracks this installation and can change if its data is cleared. Neither identifier authenticates a paying account. The log excludes prompts, replies, reference text, embeddings, bearer tokens and IP addresses. Use SQLite’s online backup facility to back up the database while it is live. Update existing workers’ `model_rpc.py` along with the broker to receive model-reported counts.
