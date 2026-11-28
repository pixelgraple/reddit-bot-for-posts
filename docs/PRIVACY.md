# Privacy, storage, and backups

## What stays in the browser

The extension stores reference text, saved answers, unfinished edits, settings, and search embeddings in your browser profile on your computer. Anyone with access to that profile can read the extension’s data because it is stored without extension-level encryption.

The questions form keeps an unfinished entry locally while you type. Saved questions are included in the extension's searchable reference. When writing a reply, selected notes and questions can be placed into the model's prompt and influence the result. Include only material you are willing to use in a draft, and check the finished reply before sharing it.

If you select **Learn from my comments**, the extension analyzes up to 50 eligible comments from the signed-in account. It saves your account name and summary information such as typical length and writing traits. Use **Remove learned style** to clear that information.

## Network requests

- The extension sends post text, selected reference passages, and writing instructions to the Ollama service at `http://127.0.0.1:11434`. A draft can also use up to 10 comment excerpts and public community information. The default models run locally. A cloud-backed model may handle data differently. The optional Linux user-service script sets `OLLAMA_NO_CLOUD=1`.
- Model downloads go to the model registry over the internet. Models are not included in the repository.
- Reddit-facing features access posts, comments, community information, and account history through the signed-in browser. **Make post** fills Reddit’s comment editor for you to review and submit.

The Ollama origin setting controls which browser origins may make cross-origin requests. Local programs can still reach the service.

## Back up your reference

Open My Voice from the extension toolbar.

1. Select **Export notes** in **Reference notes**.
2. Select **Export answers** in **Questions & answers** to download a JSON backup. My Voice rebuilds the search index when you use imported answers.
3. Store both files securely. They may contain sensitive personal information.

To restore notes, use **Import file**. To restore questions, use **Import answers**. My Voice accepts existing questions backups and skips exact duplicates.

The exports cover your reference notes and saved answers. Preserve the browser profile if you also want to keep your writing settings.

## Before sharing code or screenshots

Never add personal reference files, question exports, browser profiles, cookies, credentials, private messages, or screenshots showing private data to a public repository or issue. The included `.gitignore` covers common filenames but cannot detect every personal file. Review the exact files you upload.
