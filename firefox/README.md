# My Voice Reply Studio

My Voice drafts Reddit replies in Chrome, Brave and Firefox and shows the words as they arrive. Open the toolbar button for Reply Studio, or use **Make post** on a Reddit thread. GPU settings are at the top right. [Browser downloads and Ubuntu package](https://github.com/pixelgraple/reddit-bot-for-posts/releases/tag/v2.10.0) · [Live public queue](https://beastai.net/myvoice/)

**Make post** fills the thread’s comment editor for review. If placement is interrupted, **Insert draft** retries the finished text in the open tab. **Try again** generates a fresh version after a successful fill.

## Install the extension

- **Chrome and Brave**. Extract `myvoice-chrome-brave-2.10.0.zip` to a permanent folder. Open `chrome://extensions` or `brave://extensions`, enable **Developer mode**, click **Load unpacked**, and select the folder containing `manifest.json`. Both use the existing My Voice Chromium ID. To upgrade an unpacked copy, replace its files in the same folder and click **Reload** on its extension card.
- **Firefox**. In Firefox 142 or later, open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `myvoice-firefox-2.10.0.zip`. Repeat after a full Firefox restart. Ubuntu helper installations can select **Desktop → Reddit Bot Files → manifest.json**.

## Edit your reference

Open **Your reference → Edit my notes**. Click **Save and index my reference** when you want new drafts to use your edits. **Export text backup** saves a copy of your manual notes.

**Import text file** selects a separate text or Markdown reference. While a file or downloaded library profile is active, your manual notes, saved answers, learned comment style and personal “Always apply” instructions are paused. **View imported text** shows the file. **Use my manual reference** restores your editor and unfinished edits. **Use imported file** selects the saved file again.

Older versions kept files and manual edits in one sheet. On upgrade, a recognizable named file gets its own copy and the last editable text is preserved. An active library profile or unfinished manual edit keeps its selection. An older sheet saved under the default manual filename without a file handle stays in manual mode until you select a file.

Each browser profile starts with an empty reference. Switching Reddit accounts within one profile keeps the same sheet. To move notes between browsers, export and import them. Questions and answers have their own export and import buttons.

## Choose a fictional profile

Each typing switch includes a short example of the character’s phrasing. Drafting uses the enabled writing habits and checks for details unsupported by the post. **Customize → Typing style** lets you read each example. Private character questions can use relevant background memories. The model can still invent details, so review the result.

In **Customize**, open **Childhood memories** or **Adult memories**, choose an age, then open **Full memory** to read a complete scene. Each age represented in the original sheet contains six memories, and each memory has at least 21 sentences. Search the full text or use the switches to choose individual stories. Open **Personality** to read either portrait. Previously downloaded profiles update from the GitHub collection when the browser is online and retain their choices and reply length.

In **Profile library → Customize → Personality → Desired reply length**, enter the fewest and most words you want, then click **Save range**. For example, 10–80 allows a ten-word reaction and gives an explanation room for eighty. Each profile remembers its range. **Use browser default** restores the range in **Test a reply → Writing style**, which also applies to your manual reference and imported text. The initial range is 10–300 words. If you previously set a target, it becomes your maximum. You can use any whole numbers from 1 to 300, including the same number in both fields.

In **Test a reply**, try “Tell me a full memory from when you were four.” With a fictional profile selected, Studio opens the complete matching story from your downloaded sheet. This works offline and uses no GPU tokens.

On a Reddit thread, Make post and batch drafts also use up to ten top-ranked, top-level comments to learn sentence length, paragraph breaks and conversational phrasing for that reply. If Reddit’s ranked listing is unavailable, visible comments can supply the context. An empty thread uses your selected voice and writing settings. Make post, Test a reply and batch drafts all check the finished word count against your selected range.

You can also draft with a fictional sheet. Open **Profile library → Browse GitHub**, find a name or role and click **Download**. Turn on **Use profile** to select it. Switching to another profile retains both sets of choices. **Customize** opens six groups of switches, with childhood and adult memories grouped by age. **Export sheet** saves your enabled choices as readable Markdown. Turn off the active profile to use your own notes and answers again. [Browse all 30 reference sheets](../profiles/README.md)

## Use the shared GPU

1. Open **My Voice → GPU settings → Cloud GPU → Public queue → Use public queue**. Anyone with the extension can join while a GPU is online. All three browsers can use the queue directly.
2. Open **Test a reply** to try a draft. While waiting, you can see your position and estimated time to start. The words appear in the editor as the GPU generates them.

The public dashboard shows active Reply Studio browser check-ins, waiting requests, GPU availability and estimated wait. The browser count is not a verified count of people. The last completed draft shows queue time, model load, first words and generation. Shared GPU usage is currently free. Everyone shares the available slots, so waits can grow when more people use the service; availability and estimates can change. [Open the dashboard](https://beastai.net/myvoice/)

On the paired Ubuntu desktop, open **My Voice Admin** to see active browser IDs and their latest known IP addresses, average queue wait, reported tokens, and completed drafts by opted-in Reddit name or anonymous browser. The report includes a searchable table, time filters and usage history. The usage table and **Shared GPU access** section let the owner ban a browser installation or an opted-in Reddit account and lift a ban. **My Voice Admin Code** lets the owner sign in on another device. [Private web admin](https://beastai.net/myvoice/admin/) · [Owner shortcut setup](queue/README.md#enable-the-owner-desktop) · [Shared GPU Terms of Service](https://beastai.net/myvoice/terms/)

When you select the public queue, the service processes the post, writing instructions and context used for the draft. Indexing sends the selected reference passages to the service. Your browser keeps its library and search index. Private ticket content expires. Each operation has a durable usage record with its token counts and outcome. The latest accepted request IP per browser is kept in the active database for approximately 30 days; backups may retain it longer. GPU settings let you opt in to sharing your Reddit username with the operator. On an owner desktop, **Manage GPUs → Private operation log** shows recent records. [Privacy details](../docs/PRIVACY.md)

## Use an Ubuntu GPU or personal rental

Download the Ubuntu `.deb` and install it with `sudo apt install ./myvoice-firefox_2.10.0_all.deb`. Open **Set up My Voice** in Applications and select your browser. Chrome and Brave use **Desktop → My Voice for Chrome and Brave**. The helper supports the standard Linux desktop browser packages. Open GPU settings and choose a mode.

- **Local GPU** opens the installer for Ollama and both models. Setup and its progress run under your Ubuntu account. Model downloads require several GB of disk space.
- **Cloud GPU → My Vast rental** accepts the SSH command from the rental’s **Connect** screen. The desktop must already have SSH access. My Voice checks the machine, installs the missing files, downloads the two models and keeps them warm while the rental runs. You can pair another Ubuntu desktop under **Pair a private desktop**.

Your personal rental is not added to the public queue by connecting it here. Your paired desktops and anyone else with access to its machine or credentials may use it. If you also add that machine through **Manage GPUs** as a public slot, the shared queue can send work to it. Keep its SSH access private. The rental provider's charges are separate from the free public service.

If Ollama and the models are already installed on the computer running your browser, Reply Studio can also connect directly to `127.0.0.1:11434`. In Chrome and Brave, the existing [local Ollama origin setup](../docs/INSTALL.md#3-allow-the-extension-to-reach-ollama) applies. Choose **Use local GPU** in GPU settings to switch back from the public queue.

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

To check comment insertion with a built ZIP, run `python3 test/editor-fill-firefox.py dist/myvoice-firefox-2.10.0.zip` with Firefox, geckodriver and OpenSSL installed. The Chromium equivalent is `python3 test/editor-fill-browser.py dist/myvoice-chrome-brave-2.10.0.zip --browser /path/to/browser` with Python Playwright. Both use a disposable profile and a simulated Reddit thread.

The build produces a Chrome/Brave ZIP, a Firefox ZIP, and the shared Ubuntu package. It checks each browser’s native messaging registration in a fresh home directory. To build just the two extension ZIPs on any platform, pass `--extensions-only`.
