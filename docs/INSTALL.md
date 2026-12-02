# Installation and troubleshooting

For **Reply Studio 2.1** in Chrome, Brave or Firefox, follow the [browser installation and GPU setup guide](../firefox/README.md). The steps below cover the earlier local-only Chromium edition and direct connections to an existing Ollama installation.

Run your Chromium-based browser and Ollama on the **same computer**. If you access the browser through a remote desktop, `127.0.0.1` refers to the machine running the browser.

You need several gigabytes of free disk for Ollama and its models, plus memory for inference. A GPU can improve performance. Memory needs vary with the model, the extension’s 16K context, and other GPU workloads.

## 1. Get the project

Clone the repository or download and extract its ZIP. Keep the extracted folder in a stable location because the browser loads the extension from that folder.

Load the **`extension`** folder that contains `manifest.json`.

## 2. Install Ollama and models

Install Ollama using the [official instructions](https://docs.ollama.com/linux), or use an existing local installation. Start its service and confirm that this command returns a version:

```sh
curl -fsS http://127.0.0.1:11434/api/version
```

Download the default writing model.

```sh
ollama pull richardyoung/qwen3-4b-instruct-2507-abliterated
ollama list
```

You can select a different installed writing model under **Writing style → Local model settings**. For optional reference notes and answers, run `ollama pull nomic-embed-text` to enable local search. The model publishers provide separate licenses and terms.

## 3. Allow the extension to reach Ollama

The public key in the manifest gives the unpacked build this extension ID.

```text
ocpfmaoiocfmhkeeckkfeeoglkdlchon
```

The browser sends requests with the origin `chrome-extension://ocpfmaoiocfmhkeeckkfeeoglkdlchon`. Configure your Ollama server's `OLLAMA_ORIGINS` to include that origin. Ollama documents the setting and platform-specific instructions in its [local FAQ](https://docs.ollama.com/faq#how-can-i-allow-additional-web-origins-to-access-ollama).

For a standard Linux systemd service named `ollama.service`, open its configuration. Preserve any other origins the service already uses.

```sh
sudo systemctl edit ollama.service
```

Add these service settings.

```ini
[Service]
Environment="OLLAMA_ORIGINS=chrome-extension://ocpfmaoiocfmhkeeckkfeeoglkdlchon"
Environment="OLLAMA_HOST=127.0.0.1:11434"
Environment="OLLAMA_NO_CLOUD=1"
```

Save the file and apply the changes.

```sh
sudo systemctl daemon-reload
sudo systemctl restart ollama.service
curl -fsS http://127.0.0.1:11434/api/version
```

The example binds Ollama to loopback for use on this computer. For Windows, macOS, containers, and other service managers, set the equivalent environment variables and restart the service. [Ollama configuration](https://docs.ollama.com/faq#how-do-i-configure-ollama-server).

Ollama uses the extension origin to control browser cross-origin access. Other local processes can reach the loopback service. The optional Linux setup below uses `OLLAMA_NO_CLOUD=1`.

## 4. Load the extension

1. Open `chrome://extensions` in Chrome or `brave://extensions` in Brave.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose this project's `extension` folder.
4. Pin **Reddit Bot for Posts** from the extensions menu if you want it on the toolbar.
5. Click the icon and check for **Local AI ready**. To draft a comment, open Reddit and select **Make post** on the post you’re reading.

To update an existing installation, back up your notes and answers, replace the files in its unpacked `extension` folder, and use **Reload** on the browser’s extensions page. Refresh open Reddit tabs so they load the new **Make post** control. [Chrome’s unpacked extension guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked).

## Optional Linux user service

`setup-user.sh` sets up a **fresh** per-user installation on a Linux desktop with `systemd --user`. It copies the extension and template into `~/.local/share/my-voice`, then creates `myvoice-ollama.service` with loopback binding and the extension origin.

The script requires the `ss` command from `iproute2`, an active systemd user session, and an installed Ollama executable. It checks whether port 11434 is already in use and refuses to overwrite an existing My Voice installation or service. It does not install or download Ollama or its models. If you already have an Ollama service, configure that service as described above instead of starting a second one.

Run the setup when port 11434 is free.

```sh
bash setup-user.sh
ollama pull richardyoung/qwen3-4b-instruct-2507-abliterated
```

The script first looks for `~/.local/ollama/bin/ollama`, then `ollama` on PATH. Set `OLLAMA_BIN=/absolute/path/to/ollama` before running it to select a different executable. Load `~/.local/share/my-voice/extension` in Chrome. Pull `nomic-embed-text` when you want to use saved references. If the user-level executable is not on PATH, use its full path for the model pulls.

## Use with Reddit

On modern Reddit, each post in the feed and on its own page has **Make post** beside **Share**. Select it to draft a comment in Reddit’s editor. **Try again** creates another draft when the editor still contains the generated text. Review and submit the comment yourself.

Follow Reddit’s platform rules and the community’s comment rules. [Reddit app rules](https://support.reddithelp.com/hc/en-us/articles/360043512931-Don-t-break-the-site) and [Reddit spam policy](https://support.reddithelp.com/hc/en-us/articles/360043504051-Spam).

## Troubleshooting

### “Local AI is unavailable”

- Confirm the browser and Ollama run on the same machine, and `curl -fsS http://127.0.0.1:11434/api/version` succeeds there.
- Check the service's `OLLAMA_ORIGINS` and restart it after changes. Make sure the extension ID in Chrome matches the origin configured in Ollama.
- Open a fresh studio tab after changing the service; the status is checked when the studio opens.

### A model is missing or replies take a long time

- Run `ollama list` and verify that your writing model is present. If you use reference notes or answers, check for `nomic-embed-text` as well. Enter the exact writing model name under **Writing style → Local model settings**.
- Check free disk and memory. Other applications using the same GPU can slow inference or reduce available VRAM. Smaller models, shorter references, or CPU inference may be options for your setup.

### The Make post button is missing

Open a post on modern reddit.com and refresh the tab after loading the extension. Check that the extension has access to Reddit in your browser’s extension settings.

### My older My Voice data is missing

Check that you opened the same browser profile and the same extension ID. Back up your reference notes and answers before removing an extension or browser profile. You can import both from the My Voice toolbar page.
