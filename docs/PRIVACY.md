# Privacy, storage, and backups

## What stays in the browser

The extension stores reference text, saved answers, unfinished edits, settings, and search embeddings in your browser profile on your computer. Anyone with access to that profile can read the extension’s data because it is stored without extension-level encryption.

Each browser profile has its own library. Switching Reddit accounts within the same profile keeps the same library. A fresh profile or a different browser starts empty. The distributed extension contains no personal reference sheet.

When an imported file or a downloaded library profile is active, the browser keeps your manual notes, saved answers and learned comment style for later. New drafts use the selected source. Your personal “Always apply” instructions resume with your manual reference.

The questions form keeps an unfinished entry locally while you type. Saved questions are included in the extension's searchable reference. When writing a reply, selected notes and questions can be placed into the model's prompt and influence the result. Include only material you are willing to use in a draft, and check the finished reply before sharing it.

If you select **Learn from my comments**, the extension analyzes up to 50 eligible comments from the signed-in account. It saves your account name and summary information such as typical length and writing traits. Use **Remove learned style** to clear that information.

## Network requests

For shared GPU requests, the operator keeps an operation record with model, timing, outcome, a pseudonymous browser ID and model-reported input and output token counts. The public dashboard shows queue health, active browser counts, GPU availability and draft timings. The private owner report groups token usage and completed drafts by opted-in Reddit name or anonymous browser. Anonymous requests stay grouped by browser when a person later opts in. The operator can also see the latest IP address associated with a browser. Check-in IPs stay in memory while active; the latest accepted request IP is removed from the active database about 30 days after that request, although backups may retain it longer. This collection began with the admin update and cannot recover earlier IPs. The usage log excludes prompts, replies, reference content and vectors. Local GPU and personal rental requests bypass this shared-service log. The service is currently free.

In GPU settings you can opt in to sharing your current Reddit username with the operator. The extension checks that the opted-in account is signed in before including it in a new shared request. Switching this off omits the name from future requests. The public dashboard never displays usernames.

Admins may restrict shared GPU access for a browser installation or a Reddit account. The private list of active bans stores the pseudonymous browser ID or account name, the reason category and the date. Lifting a ban removes its entry from the live list. A browser ban covers that installation. An account ban covers requests sharing that name, including from other browsers. [Shared GPU Terms of Service](https://beastai.net/myvoice/terms/)

The fictional profile library starts empty. Opening **Browse GitHub** requests the public catalog from GitHub. Clicking **Download** fetches that character’s sheet. Each copy, its switches and your active selection are stored locally in that browser profile. The download requests contain no notes or answers. For ordinary Reddit drafts, the selected GPU receives the enabled character's writing guidance; full fictional memories and personality portraits may be used for direct private character questions. Your personal notes, saved answers and learned Reddit style are excluded from fictional-profile drafts.

- Your selected GPU receives the note passages you index. When drafting, it receives post text, relevant excerpts and writing instructions. A draft can also use up to 10 comment excerpts and public community information. **Local GPU** uses your computer, **My Vast rental** uses your connected machine, and **Public queue** sends those requests to the shared queue and its assigned GPU. The public dashboard shows aggregate activity and timing. The browser keeps its own library and search index.
- The local-only Chromium edition sends these requests to Ollama at `http://127.0.0.1:11434`. The optional Linux user-service script sets `OLLAMA_NO_CLOUD=1`.
- Model downloads go to the model registry over the internet. Models are not included in the repository.
- Reddit-facing features access posts, comments, community information, and account history through the signed-in browser. **Make post** fills Reddit’s comment editor for you to review and submit.

The Ollama origin setting controls which browser origins may make cross-origin requests. Local programs can still reach the service.

## Back up your reference

In Reply Studio, open **Your reference → Edit my notes** and click **Export text backup** for your notes. Use **Export questions** for your answers. In another browser profile, open **Your reference** and choose **Import text file** or **Import questions**.

In the older local-only Chromium edition, open My Voice from the extension toolbar.

1. Select **Export notes** in **Reference notes**.
2. Select **Export answers** in **Questions & answers** to download a JSON backup. My Voice rebuilds the search index when you use imported answers.
3. Store both files securely. They may contain sensitive personal information.

To restore notes, use **Import file**. To restore questions, use **Import answers**. My Voice accepts existing questions backups and skips exact duplicates.

The exports cover your reference notes and saved answers. Preserve the browser profile if you also want to keep your writing settings.

## Before sharing code or screenshots

Never add personal reference files, question exports, browser profiles, cookies, credentials, private messages, or screenshots showing private data to a public repository or issue. The included `.gitignore` covers common filenames but cannot detect every personal file. Review the exact files you upload.
