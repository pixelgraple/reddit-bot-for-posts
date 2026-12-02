# Reddit Bot for Posts

## Reply Studio for Chrome, Brave and Firefox

Use the same My Voice studio in all three browsers. Draft with a shared GPU or local Ollama, or connect a personal Vast rental through the Ubuntu desktop helper. [Download Reply Studio 2.9.0](https://github.com/pixelgraple/reddit-bot-for-posts/releases/tag/v2.9.0) · [GPU and Ubuntu setup](firefox/README.md) · [Live GPU queue](https://beastai.net/myvoice/)

| Browser | Install |
| --- | --- |
| Chrome or Brave | Extract `myvoice-chrome-brave-2.9.0.zip` to a permanent folder. Open `chrome://extensions` or `brave://extensions`, turn on **Developer mode**, choose **Load unpacked**, and select the folder containing `manifest.json`. |
| Firefox | Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and select `myvoice-firefox-2.9.0.zip`. Load it again after fully restarting regular Firefox. |

Open **My Voice → Your reference → Edit my notes** to change your sheet. Click **Save and index my reference** to use the edits for replies. Your browser saves a draft as you type. **Export text backup** downloads an editable copy you can import into another profile.

Open **Profile library → Browse GitHub** to explore 30 fictional voices. Download any sheets you like, then turn on **Use profile** for one. **Customize** lets you choose individual writing habits, personality traits, life experiences and memories. Switch off the active profile to return to your personal reference. [Meet the 30 profiles](profiles/README.md)

Set a profile’s word range in **Customize → Personality → Desired reply length**, then choose **Save range**. For your own reference, use **Test a reply → Writing style**. Replies default to 10–300 words and use the space the post calls for.

Each browser profile stores its own reference, answers and drafts. Reddit accounts used in the same profile share that profile’s reference. When you choose a cloud GPU, it processes the reference passages you index and the excerpts selected for a draft. [Privacy and backups](docs/PRIVACY.md)

## Local-only Chrome and Brave edition (2.0.0)

**Make post** appears beside **Share** on modern Reddit, in the feed and on the open thread. Click it to draft a comment for that post with local Ollama. The draft opens in Reddit’s editor, where you can revise it and submit it yourself. Use **Try again** for another draft while the editor still contains the generated text.

### Your My Voice reference in 2.0.0

Open the extension’s toolbar icon to explore your reference. You can start drafting with an empty reference and add your own material as you go.

![My Voice reference reader with an outline and fictional notes](docs/images/reference.png)

- **Reference notes** supports text and Markdown imports, section-by-section reading, editing, and export. Headings in your notes appear in the outline.
- **Questions & answers** is a searchable library for your opinions and examples. Write a question someone might ask you, then answer it in your own words. You can import or export the library separately.
- **Writing style** lets you set the target length, tone, and guidance. You can also learn writing patterns from recent comments by your signed-in Reddit account.

To draft a reply, the extension reads the post, community guidance, and up to 10 top comments. My Voice selects relevant reference passages and sends them to your local model with the writing request. See the [reference guide](docs/VOICE_GUIDE.md) or start with the [blank reference sheet](reference-template.md).

### Install the local-only edition

1. Download and extract the [2.0.0 release ZIP](https://github.com/pixelgraple/reddit-bot-for-posts/releases/tag/v2.0.0), or use the repository's top-level `extension` folder.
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

My Voice stores notes, answers, and settings in your browser profile. Your selected GPU processes inference requests. Back up your notes and answers separately before changing profiles or removing the extension. [Privacy and backup instructions](docs/PRIVACY.md).

Reddit-facing features read Reddit content through the signed-in browser. Review Reddit’s platform rules and your community’s comment rules before using the extension. [Reddit app rules](https://support.reddithelp.com/hc/en-us/articles/360043512931-Don-t-break-the-site) and [Reddit spam policy](https://support.reddithelp.com/hc/en-us/articles/360043504051-Spam).

## Help and contributions

See the [installation and troubleshooting guide](docs/INSTALL.md#troubleshooting) for help with local AI, models, or the **Make post** button. See the [changelog](CHANGELOG.md), [test instructions](CONTRIBUTING.md), and [security reporting guide](SECURITY.md). The code and documentation are available under the [MIT License](LICENSE).
