# Reddit Bot for Posts

**Firefox users** can draft on a shared GPU, connect a personal Vast rental, or use a local Ubuntu GPU. Check the public queue for available slots, estimated waits and model load times. [Firefox downloads](https://github.com/pixelgraple/reddit-bot-for-posts/releases/tag/firefox-v1.8.1) · [Firefox setup](firefox/README.md) · [Live GPU queue](https://beastai.net/myvoice/)

## Chrome and Brave

**Make post** appears beside **Share** on modern Reddit, in the feed and on the open thread. Click it to draft a comment for that post with local Ollama. The draft opens in Reddit’s editor, where you can revise it and submit it yourself. Use **Try again** for another draft while the editor still contains the generated text.

## Your My Voice reference

Open the extension’s toolbar icon to explore your reference. You can start drafting with an empty reference and add your own material as you go.

![My Voice reference reader with an outline and fictional notes](docs/images/reference.png)

- **Reference notes** supports text and Markdown imports, section-by-section reading, editing, and export. Headings in your notes appear in the outline.
- **Questions & answers** is a searchable library for your opinions and examples. Write a question someone might ask you, then answer it in your own words. You can import or export the library separately.
- **Writing style** lets you set the target length, tone, and guidance. You can also learn writing patterns from recent comments by your signed-in Reddit account.

To draft a reply, the extension reads the post, community guidance, and up to 10 top comments. My Voice selects relevant reference passages and sends them to your local model with the writing request. See the [reference guide](docs/VOICE_GUIDE.md) or start with the [blank reference sheet](reference-template.md).

## Quick start

1. Download and extract the [latest release ZIP](https://github.com/pixelgraple/reddit-bot-for-posts/releases/latest), or clone this repository.
2. Install [Ollama](https://ollama.com/download) on the computer running the browser, then download the writing model.

   ```sh
   ollama pull richardyoung/qwen3-4b-instruct-2507-abliterated
   ```

   For reference notes or answers, also run `ollama pull nomic-embed-text`.

3. Follow the [installation guide](docs/INSTALL.md) to allow the extension’s origin in Ollama. It includes instructions for using an existing service and an optional Linux setup script.
4. Open `chrome://extensions` in Chrome or `brave://extensions` in Brave. Turn on **Developer mode**, choose **Load unpacked**, and select the extracted `extension` folder. Open the extension’s toolbar icon and look for **Local AI ready**.
5. Open a Reddit post and click **Make post** beside **Share**. Review the draft in Reddit’s editor before sharing it.

The default writing model is a third-party modified Qwen model. To use a different installed model, go to **Writing style → Local model settings**. The models have separate licenses. [Writing model](https://ollama.com/richardyoung/qwen3-4b-instruct-2507-abliterated) and [embedding model](https://ollama.com/library/nomic-embed-text).

## Privacy and Reddit use

My Voice stores notes, answers, and settings in your browser profile. By default, inference requests go to Ollama at `127.0.0.1:11434`. Back up your notes and answers separately before changing profiles or removing the extension. [Privacy and backup instructions](docs/PRIVACY.md).

Reddit-facing features read Reddit content through the signed-in browser. Review Reddit’s platform rules and your community’s comment rules before using the extension. [Reddit app rules](https://support.reddithelp.com/hc/en-us/articles/360043512931-Don-t-break-the-site) and [Reddit spam policy](https://support.reddithelp.com/hc/en-us/articles/360043504051-Spam).

## Help and contributions

See the [installation and troubleshooting guide](docs/INSTALL.md#troubleshooting) for help with local AI, models, or the **Make post** button. See the [changelog](CHANGELOG.md), [test instructions](CONTRIBUTING.md), and [security reporting guide](SECURITY.md). The code and documentation are available under the [MIT License](LICENSE).
