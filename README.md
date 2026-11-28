# Reddit Bot for Posts

**A local reply studio that uses your own words, experiences, and views to help you draft Reddit comments.** It was previously called **My Voice**.

**The reference sheet is optional and strongly recommended.** Try a draft right away with local Ollama. When you’re ready, add a few short answers in **Your reference → Questions & answers** so the AI can use your tone, views, and examples when they fit. Even one opinion with the reasoning behind it gives the model something useful to work with. [Start with the blank reference sheet](reference-template.md).

![Questions and answers screen with fictional sample content](docs/images/questions.png)

> **Reddit access:** This extension reads Reddit pages and can automate comments through the browser; it does not implement a registered Reddit developer app. Reddit's current rules restrict unapproved scraping and describe apps that fail to register or mask as humans as potential violations. Review [Reddit's app and automation rules](https://support.reddithelp.com/hc/en-us/articles/360043512931-Don-t-break-the-site), its [spam policy](https://support.reddithelp.com/hc/en-us/articles/360043504051-Spam), and each community's rules. Obtain any required authorization before using Reddit-facing features. The project does not claim that automation is permitted for your account or use.

## What it does

- Draft right on Reddit by selecting **Make post** next to **Share** on the current Reddit layout. The extension reads the open post and up to 10 top comments, shows live progress, then fills the comment box with one draft. Use **Try again** for another draft. Review, edit, and submit it yourself when it’s ready.
- **Your reference:** write or import notes about your background, opinions, experiences, and preferences. The extension can search long references for relevant passages.
- **Questions & answers:** enter questions and answer them yourself. Edit or delete entries, or export and import a backup. Questions can be used with or without a separate notes file.
- Paste a post or question into **Test a reply** to generate a private draft. Adjust length, creativity, punctuation, and writing guidance. Open **See the context used** to see which notes and other sources helped shape the draft.
- **Prepare a batch:** find posts in one subreddit or use an individual post, then create drafts for review. The extension can check accessible comment history to avoid posts you have already answered.
- **Review and queue:** edit drafts and explicitly approve replies for the posting queue. An optional automatic mode requires a separate confirmation. Queued replies wait 15–35 minutes before the first submission and a fresh 15–35 minutes after each confirmed submission. The queue pauses on problems and avoids automatically retrying a submission that may have reached Reddit.

The queue uses Chrome alarms and can continue while the studio tab is closed. The browser, extension, and computer must remain running. Follow applicable platform and community rules even when a reply has been approved.

## Make it sound like you

You can draft with the reference blank. For more personal replies, start with two or three answers you can write quickly and add more as you go.

1. Open **Your reference → Questions & answers**. Write questions someone might ask you, then answer them in your own words. Explain *why* you hold an opinion and any uncertainty or exceptions.
2. Add a few real examples of how you write, and describe what you would never say or claim. Use **A little about you** for longer notes.
3. Under **Test a reply → Writing style**, use **Always apply** for guidance on personal and opinion drafts, such as “be direct and kind” or “do not invent my experiences.” Set the target length and tone.
4. Paste a sample question into **Test a reply**. Read the draft and open **See the context used**. Improve your questions or notes, adjust the settings, and try again.
5. Review any reply before sharing it. The model can misunderstand you or invent details, even with good notes.

The model is **not retrained** on your answers. The extension selects relevant passages and sends them to the local model with each request; a particular answer may not be selected every time. Existing drafts do not change when you edit your reference. For a complete walkthrough and examples, read **[Writing in your own voice](docs/VOICE_GUIDE.md)**.

## Quick start

The tested setup is a Chromium-based browser and Ollama on the same Ubuntu desktop. Ollama needs enough free disk and memory for the models; an NVIDIA GPU can improve speed, but capacity depends on the model, context size, and other workloads.

1. Download the [latest release ZIP](https://github.com/pixelgraple/reddit-bot-for-posts/releases/latest) or clone this repository. Install [Ollama](https://ollama.com/download) and make sure its local service is running.
2. Download the default writing model:

   ```sh
   ollama pull richardyoung/qwen3-4b-instruct-2507-abliterated
   ```

   To use saved reference notes or answers, also run `ollama pull nomic-embed-text`.

3. Configure Ollama to accept this extension's origin and listen locally. See the complete **[installation guide](docs/INSTALL.md)**, including an option for an existing Ollama service and an optional per-user Linux setup script.
4. In Chrome, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the repository's `extension` folder. Pin the extension for easy access. [Chrome's instructions](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) include screenshots.
5. Open the extension and use **Test a reply**. For personalized drafts, add a few answers or notes in **Your reference**. On Reddit, look for **Make post** next to **Share**.

The default writing model is a third-party modified Qwen model whose publisher describes its safety refusals as reduced. A different installed writing model can be selected in **Test a reply → Advanced settings**. The embedding model remains `nomic-embed-text`. Model weights have their own licenses and are downloaded separately; review the [writing model](https://ollama.com/richardyoung/qwen3-4b-instruct-2507-abliterated) and [embedding model](https://ollama.com/library/nomic-embed-text) terms before use or redistribution.

## Privacy and backups

Notes, questions, settings, and drafts are stored in the browser profile on the computer running Chrome. The extension does not encrypt that data. The default writing and embedding requests go to `127.0.0.1:11434`; use a local model and review your Ollama configuration if privacy matters. Local model inference can still produce content you should not share.

Export notes and questions separately from **Your reference** before changing browser profiles or removing the extension. Do not upload your personal reference, question backups, browser profile, or Reddit credentials to GitHub. [Privacy details and backup instructions](docs/PRIVACY.md).

## Troubleshooting

See [Installation and troubleshooting](docs/INSTALL.md#troubleshooting) for an unavailable local AI, missing models, extension-origin errors, and a paused posting queue. Reddit changes its interface, so page scanning and automated submission can stop working. If the extension cannot verify that the complete draft is in Reddit's editor, it pauses the queue rather than intentionally submitting a partial reply.

## Contributing and license

Contributions and improvements are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for local tests and [SECURITY.md](SECURITY.md) for reporting security issues. The extension and documentation are released under the [MIT License](LICENSE); third-party models and software have separate terms.

See the [changelog](CHANGELOG.md) for release notes. If you are preparing a new repository, see [Publishing to GitHub](docs/PUBLISHING.md).

This project is independent and is not affiliated with Reddit, Ollama, or the model publishers.
