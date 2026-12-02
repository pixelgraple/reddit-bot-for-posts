# My Voice — Reply Studio for Reddit

My Voice helps you draft Reddit replies in a voice you choose. Watch the words appear as the model writes, edit the result, and put it into Reddit's comment editor for review. You can write with your own reference or download one of 30 fictional personalities.

[Download My Voice 2.10.0](https://github.com/pixelgraple/reddit-bot-for-posts/releases/tag/v2.10.0) · [Live shared GPU queue](https://beastai.net/myvoice/) · [Detailed setup guide](firefox/README.md) · [Meet the personalities](profiles/README.md)

## Get started

1. Download the package for your browser from the [2.10.0 release](https://github.com/pixelgraple/reddit-bot-for-posts/releases/tag/v2.10.0).
2. **Chrome or Brave:** extract `myvoice-chrome-brave-2.10.0.zip` to a permanent folder. Open `chrome://extensions` or `brave://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the folder containing `manifest.json`.
3. **Firefox 142 or later:** open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `myvoice-firefox-2.10.0.zip`. Regular Firefox removes this unsigned temporary add-on on a full restart, so load it again afterward.
4. Open the My Voice toolbar button. In **GPU settings**, choose the **Public queue**, your own local GPU, or your personal Vast rental. Open **Test a reply**, paste a post, and generate a draft. On Reddit, **Make post** can put a draft into the comment editor for you to review.

The optional Ubuntu package (`myvoice-firefox_2.10.0_all.deb`) adds graphical setup for local GPUs and personal rentals. Download it, open a terminal in the download folder, and run `sudo apt install ./myvoice-firefox_2.10.0_all.deb`. Then open **Set up My Voice** in Applications and select your browser. [Full installation instructions](firefox/README.md#install-the-extension)

## Choose how to run the AI

### Free shared GPU

We provide a public GPU queue for My Voice. In **GPU settings → Cloud GPU → Public queue**, choose **Use public queue**. It is **currently free**, with no token charges. The [live queue page](https://beastai.net/myvoice/) shows active browser check-ins, waiting requests, available GPU slots, and an estimated wait.

Everyone using the public queue shares its available GPUs. When more requests arrive than there are slots, requests wait their turn and the wait can increase. Estimates and availability can change; the shared service may sometimes be offline. Your queue position and estimated time to start appear in the extension. The queue uses a third-party, Heretic-modified Qwen3 4B writing model and a separate embedding model.

### Your own GPU or private rental

On an Ubuntu desktop, the helper can set up **Local GPU** with Ollama and the required models, or connect a **Cloud GPU → My Vast rental**. For a Vast rental, set up SSH access to the machine first, copy its SSH command from Vast's **Connect** screen, paste it into My Voice, and choose **Connect & set up**. The helper checks access and installs missing files and models. A rental's provider charges are separate from the free public queue.

Your personal rental is used through your own SSH connection and is **not added to the public queue** by connecting it this way. It can be used by your desktop and any other desktops you explicitly pair; others with access to the machine or its credentials may also be able to use it. If you separately register that same rental as a public GPU, it can serve public requests. Keep SSH access restricted. An existing local Ollama service can also be used directly; see the [GPU setup guide](firefox/README.md#use-an-ubuntu-gpu-or-personal-rental).

## Choose and customize a personality

The fictional library starts empty in each browser profile. To add a personality:

1. Open **Profile library → Browse GitHub**, find a person or role, and click **Download**.
2. Turn on **Use profile**. Only one fictional profile can be active at a time. Download as many as you want and switch between them.
3. Choose **Customize** to turn personality traits, typing style, typo habits, life and emotion entries, and individual memories on or off. Open **Childhood memories** or **Adult memories**, choose an age, and click **Full memory** to read a story. You can search the stories and export the enabled choices as Markdown.
4. Under **Personality → Desired reply length**, set a minimum and maximum from 1 to 300 words and click **Save range**. A reply can be short or longer within the range according to the context.

The 30 fictional profiles include farmers, healthcare and school workers, a mechanic, a carpenter, gamers, and other everyday characters. The collection has 3,768 full stories: six for each age represented in a profile's original sheet. Downloads, choices, and your active profile are stored in that browser profile and remain available offline. [Browse the complete collection](profiles/README.md)

Ordinary Reddit drafts use the selected character's voice and writing traits while responding to the supplied post; the full fictional memories are available for direct, private character questions. For example, in **Test a reply**, ask for a full memory from age four to open the matching enabled story offline. Review any generated draft: the model can still invent details.

## Use your own reference

Open **Your reference → Edit my notes**, write your experiences and preferences, and click **Save and index my reference**. You can also add questions and answers, learn writing habits from up to 50 eligible comments on your signed-in Reddit account, or import a text or Markdown reference. While an imported file or fictional profile is active, manual notes and learned personal style are paused and preserved for when you switch back. Use the export buttons to back up notes and answers. Each browser profile has its own reference; Reddit accounts in the same browser profile share it. [Reference guide](docs/VOICE_GUIDE.md) · [Privacy and backups](docs/PRIVACY.md)

My Voice can use the structure of up to 10 top comments on a thread for a draft. **Prepare a batch** finds posts and saves drafts for review; automatic posting is optional and can submit without reviewing each reply. Check Reddit and community rules, disclose AI assistance where required, and review drafts for invented claims or inappropriate advice. Automation and AI-generated content can result in moderation or account restrictions. [Shared GPU terms](https://beastai.net/myvoice/terms/) · [Reddit rules](https://redditinc.com/policies/reddit-rules)

## Privacy and shared-service administration

Notes, downloaded profiles, and drafts are stored in the browser profile. Your selected GPU receives the post and relevant writing context; shared-queue indexing sends reference passages to the shared service. The shared service keeps usage records including token counts, timings, a pseudonymous browser ID, and the latest accepted request IP. Check-in IPs are held in memory while active; request IPs are removed from the active database about 30 days after the last request, although backups may retain them longer. Sharing your Reddit username with the operator is optional. The usage log excludes prompts, draft text, and reference passages. [Privacy details](docs/PRIVACY.md) · [Public privacy notice](https://beastai.net/myvoice/#privacy)

The queue owner can open **My Voice Admin** on a paired Ubuntu desktop to review active browser IDs and IPs, average queue wait, token usage, drafts, and access restrictions. This is a private admin view. [Queue operator guide](firefox/queue/README.md)

## More information

[Detailed browser and GPU setup](firefox/README.md) · [Changelog](CHANGELOG.md) · [Contributing and tests](CONTRIBUTING.md) · [Security reporting](SECURITY.md) · [MIT License](LICENSE)

The older local-only Chrome and Brave edition remains available in the [2.0.0 release](https://github.com/pixelgraple/reddit-bot-for-posts/releases/tag/v2.0.0).
