# Installation and troubleshooting

The tested setup is Ubuntu Linux with Chrome and Ollama running on the **same computer**. The browser may be on a remote desktop: `127.0.0.1` means that remote desktop, not the computer used to view it. Other operating systems and Chromium-based browsers may work, but are not claimed as fully tested configurations.

You need several gigabytes of free disk for the Ollama runtime and models, plus memory for inference. A GPU can improve performance; the memory needed varies with the model, the 16K context used by the extension, and other GPU workloads. Downloads require internet access. Your notes and drafts are not included in this repository.

## 1. Get the project

Clone the repository or download and extract its ZIP. Keep the extracted folder in a stable location: Chrome reads the unpacked extension from the folder you select.

The folder to load in Chrome is **`extension`**, the one containing `manifest.json`. The repository root is not the extension folder.

## 2. Install Ollama and models

Install Ollama using the [official instructions](https://docs.ollama.com/linux), or use an existing local installation. Start its service and confirm that this command returns a version:

```sh
curl -fsS http://127.0.0.1:11434/api/version
```

Download the default writing model:

```sh
ollama pull richardyoung/qwen3-4b-instruct-2507-abliterated
ollama list
```

If `ollama` is not on your PATH, use the full path to its executable. The default writing model is a third-party modified model whose publisher describes its safety refusals as reduced. You can use a different installed chat model by entering its name in **Test a reply → Advanced settings**. For optional reference notes and answers, also run `ollama pull nomic-embed-text` to enable local search. Review the model publishers' licenses and terms separately from this project's MIT license.

## 3. Allow the extension to reach Ollama

The included manifest has a public key that gives this unpacked build the following extension ID:

```text
ocpfmaoiocfmhkeeckkfeeoglkdlchon
```

The browser sends requests with the origin `chrome-extension://ocpfmaoiocfmhkeeckkfeeoglkdlchon`. Configure your Ollama server's `OLLAMA_ORIGINS` to include that origin. Ollama documents the setting and platform-specific instructions in its [local FAQ](https://docs.ollama.com/faq#how-can-i-allow-additional-web-origins-to-access-ollama).

For a standard Linux systemd **system** service named `ollama.service`, the following is an example. Check existing service settings first; restarting a shared Ollama service affects its other users. If it already permits other origins, preserve the ones you need when adding this one.

```sh
sudo systemctl edit ollama.service
```

In the editor, add:

```ini
[Service]
Environment="OLLAMA_ORIGINS=chrome-extension://ocpfmaoiocfmhkeeckkfeeoglkdlchon"
Environment="OLLAMA_HOST=127.0.0.1:11434"
Environment="OLLAMA_NO_CLOUD=1"
```

Save, then apply the change:

```sh
sudo systemctl daemon-reload
sudo systemctl restart ollama.service
curl -fsS http://127.0.0.1:11434/api/version
```

Setting the host to loopback is appropriate for a local-only setup but can disconnect other computers that use the service. Adapt the service configuration to your environment. On Windows, macOS, containers, and other service managers, set the same environment variables using Ollama's documentation and restart the appropriate service.

The extension origin is a browser cross-origin setting, not authentication. Other local processes may still be able to access a loopback service. `OLLAMA_NO_CLOUD=1` is used by the optional setup below; verify your own Ollama configuration and chosen model if you need local-only inference.

## 4. Load the extension

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose this project's `extension` folder.
4. Pin **Reddit Bot for Posts** from the extensions menu if you want it on the toolbar.
5. Click the icon, check for **Local AI ready**, and try a draft. Add a few answers in **Your reference** when you want replies to sound more like you.

See [Chrome's official unpacked-extension guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked). If you edit the manifest, background worker, or content script, reload the extension from `chrome://extensions`; content-script changes also require a reload of the Reddit page. Reloading an extension can interrupt an active posting operation, so wait until it is idle and inspect any paused or uncertain reply before continuing.

## Optional: create a separate Linux user service

`setup-user.sh` is an optional convenience for a **fresh** per-user installation on a Linux desktop with `systemd --user`. It copies the extension and template into `~/.local/share/my-voice`, then creates `myvoice-ollama.service` with loopback binding and the extension origin. Those names are retained for compatibility with the earlier My Voice release.

The script requires the `ss` command from `iproute2`, an active systemd user session, and an installed Ollama executable. It checks whether port 11434 is already in use and refuses to overwrite an existing My Voice installation or service. It does not install or download Ollama or its models. If you already have an Ollama service, configure that service as described above instead of starting a second one.

For a new user-level service when the port is free:

```sh
bash setup-user.sh
ollama pull richardyoung/qwen3-4b-instruct-2507-abliterated
```

The script first looks for `~/.local/ollama/bin/ollama`, then `ollama` on PATH. Set `OLLAMA_BIN=/absolute/path/to/ollama` before running it to select a different executable. Load `~/.local/share/my-voice/extension` in Chrome. Pull `nomic-embed-text` when you want to use saved references. If the user-level executable is not on PATH, use its full path for the model pulls.

## Use with Reddit

On modern reddit.com, each post in the feed and on its own page has **Make post** beside **Share**. Select it to draft a comment in Reddit’s editor. **Try again** creates another draft when the current one is still the generated text. Review and submit the comment yourself.

Open a subreddit listing or individual post, then click the extension icon from that tab. Under **Prepare a batch**, choose the maximum number of posts and select **Find posts from that page** or **Use this post**. Drafts appear in **Review drafts**.

Read [Reddit's app rules](https://support.reddithelp.com/hc/en-us/articles/360043512931-Don-t-break-the-site), [spam policy](https://support.reddithelp.com/hc/en-us/articles/360043504051-Spam), and community rules before using Reddit-facing features. The extension reads pages and automates a browser; it does not provide a registered Reddit developer app or establish permission to scrape or post. A random delay is a queue feature, not authorization.

## Troubleshooting

### “Local AI is unavailable”

- Confirm the browser and Ollama run on the same machine, and `curl -fsS http://127.0.0.1:11434/api/version` succeeds there.
- Check the service's `OLLAMA_ORIGINS` and restart it after changes. Make sure the extension ID in Chrome matches the origin configured in Ollama.
- Open a fresh studio tab after changing the service; the status is checked when the studio opens.

### A model is missing or replies take a long time

- Run `ollama list` and verify that your writing model is present. If you use reference notes or answers, check for `nomic-embed-text` as well. Enter the exact name of your writing model under **Advanced settings**.
- Check free disk and memory. Other applications using the same GPU can slow inference or reduce available VRAM. Smaller models, shorter references, or CPU inference may be options for your setup.

### The posting queue is paused

Open **Review drafts** and read the pause reason. If Reddit did not retain the complete draft, the extension reports that it did not submit that attempt and returns the draft for review. Check any open comment editor; approve the draft again if you want it requeued. If the app says a submission is **uncertain**, check the Reddit post before retrying to avoid a duplicate.

Only select **Resume queue** after you understand the problem and are ready for the queued replies to continue. The first reply after resuming gets a new 15–35 minute wait. Reddit's interface can change, so a repeated editor error may require an extension fix or manual posting.

### My older My Voice data is missing

The manifest public key, extension ID, IndexedDB name, queue alarm name, and questions-backup format are intentionally retained from My Voice. Check that you opened the same Chrome profile and the same extension ID. Keep backups before removing an extension or browser profile. Import questions and notes separately; the app does not offer a complete export of saved draft history.
