# Privacy, storage, and backups

## What stays in the browser

The extension stores reference text, question-and-answer entries, unfinished edits, settings, embeddings, saved drafts, and queue state in the Chrome profile's IndexedDB on the computer where Chrome runs. This is not encrypted by the extension. Anyone with sufficient access to that browser profile or computer may be able to read it. The extension's source package does not include your profile or personal content.

The questions form keeps an unfinished entry locally while you type. Saved questions are included in the extension's searchable reference. When writing a reply, selected notes and questions can be placed into the model's prompt and influence the result. Include only material you are willing to use in a draft, and check the finished reply before sharing it.

If you select **Learn from my Reddit comments**, the extension analyzes up to 50 eligible comments from the signed-in account. It saves your account name and summary information such as typical length and writing traits. Use **Remove learned style** to clear that information.

## Network requests

- The extension sends post text, selected reference passages, and writing instructions to the Ollama service at `http://127.0.0.1:11434`. An inline Reddit draft can also use up to 10 comment excerpts and the community's public About description. The default models run locally. A different Ollama configuration or cloud-backed model may handle data differently. The optional Linux user-service script sets `OLLAMA_NO_CLOUD=1`.
- Model downloads go to the model registry over the internet. Models are not included in the repository.
- Reddit-facing features access Reddit pages and account/history endpoints through the signed-in browser. Approving a reply for the queue can eventually submit that reply to Reddit; optional automatic mode can also schedule generated replies. See the queue state in **Review drafts**.

The Ollama origin setting controls which browser origins may make cross-origin requests; it does not prevent other local programs from connecting. Do not expose the local service to a wider network without understanding and securing that access.

## Back up your reference

In **Your reference**:

1. Select **Export text backup** to download your notes as a text file.
2. Select **Export questions** to download the questions and answers as JSON. Embedding vectors are not needed in the backup and will be prepared again when needed.
3. Store both files securely. They may contain sensitive personal information.

To restore notes, use **Import text file** and save and index them. To restore questions, use **Import questions**; it adds the entries and skips exact duplicates. My Voice question backups use the same internal format and can be imported.

These exports are not a complete backup of your saved drafts, queue, browser cookies, or settings. Removing a browser profile or extension can make profile data inaccessible. Preserve the browser profile and make appropriate backups before changing or removing it.

## Before sharing code or screenshots

Never add personal reference files, question exports, browser profiles, cookies, credentials, private messages, or screenshots showing private data to a public repository or issue. The included `.gitignore` covers common filenames but cannot detect every personal file. Review the exact files you upload.
