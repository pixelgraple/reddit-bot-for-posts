# My Voice for Firefox

My Voice drafts Reddit replies and shows the words as they arrive. Open the toolbar button for the Reply Studio, or use **Make post** on a Reddit thread. GPU settings are at the top right of the studio. [Firefox downloads](https://github.com/pixelgraple/reddit-bot-for-posts/releases/tag/firefox-v1.8.1) · [Live public queue](https://beastai.net/myvoice/)

## Use the shared GPU

1. Download `myvoice-firefox-1.8.1.zip` from the Firefox release.
2. In Firefox 142 or later, open `about:debugging#/runtime/this-firefox`. Choose **Load Temporary Add-on** and select the ZIP. Repeat this after a full Firefox restart.
3. Open **My Voice → GPU settings → Cloud GPU → Public queue → Use public queue**. Anyone with the extension can join while a GPU is online. The public option works directly from Firefox.
4. Open **Test a reply** to try a draft. While waiting, you can see your position and estimated time to start. The words appear in the editor as the GPU generates them.

The public dashboard shows active browser profiles during the past 75 seconds, waiting requests, busy slots and available GPUs. It reports the last completed draft’s time in the queue, model load time, time to first words and total time on the GPU. The wait estimate uses recent timings and the number of online slots. During initial use the dashboard shows **Estimating** until it has enough measurements. [Open the dashboard](https://beastai.net/myvoice/)

When you select the public queue, the service processes the post, writing instructions and context used for the draft. Indexing reference notes and saved answers sends those passages to the service for embedding. Your browser keeps its reference library and search index. Draft text streams back through your private ticket. The public dashboard shows aggregate timing and GPU information. The broker holds active requests and recent results in memory and expires completed tickets.

## Use an Ubuntu GPU or personal rental

Download the Ubuntu `.deb` from the Firefox release and install it with `sudo apt install ./myvoice-firefox_1.8.1_all.deb`. Open **Set up My Voice for Firefox** in your applications menu. Follow the Firefox prompt and select **Desktop → Reddit Bot Files → manifest.json**. Open GPU settings and choose a mode.

- **Local GPU** opens the installer for Ollama and both models. Setup and its progress run under your Ubuntu account. Model downloads require several GB of disk space.
- **Cloud GPU → My Vast rental** accepts the SSH command from the rental’s **Connect** screen. The desktop must already have SSH access. My Voice checks the machine, installs the missing files, downloads the two models and keeps them warm while the rental runs. You can pair another Ubuntu desktop under **Pair a private desktop**.

## Add a GPU to the public queue

On the queue owner’s Ubuntu desktop, double-click **Manage GPUs** or search for it in Applications. You can also click **Manage GPUs** in the Reply Studio sidebar below **Your reference**. Both open the rental SSH field. Paste the new rental’s command from Vast, optionally enter a public display name, and click **Set up & add GPU**. The Ubuntu launcher works with Firefox closed.

The public dashboard lists the new slot when the broker verifies the writing and embedding models. Each registered rental contributes one simultaneous job. Everyone keeps using the same public URL when you add or replace a rental.

Use **Remove slot** to stop assigning new public jobs to a rental. Rental billing is managed in Vast. [Queue operator setup](queue/README.md)

## Build and test

Run from the `firefox` directory on Ubuntu with Python 3.10 or later, Node 22 or later and `dpkg-deb` installed.

```sh
node --test test/*.test.mjs
python3 -m venv .venv
.venv/bin/pip install -r queue/requirements.txt
.venv/bin/python -m unittest discover -s queue
python3 build-package.py --out dist
```

To exercise the Ubuntu manager controls with simulated workers, run `xvfb-run -a /usr/bin/python3 test/test_gpu_manager.py` with GTK 3 and PyGObject installed.

The build produces a Firefox extension ZIP and an Ubuntu package, then checks the Ubuntu install in a fresh home directory. The desktop helper uses Firefox’s native messaging API. The public HTTPS service and GPU worker communicate over a restricted SSH connection.
