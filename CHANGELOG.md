# Changelog

## 1.6.4 — 2026-11-27

- Draft with an empty reference using just the local writing model. The studio and setup guide recommend starting with a few short answers for more personal drafts.
- Add **Make post** beside **Share** on Reddit. Review one draft in Reddit’s comment box and use **Try again** to regenerate it. Inline drafts use up to 10 top comments and show progress as the local model writes.
- Recognize the current thread after Reddit switches posts within one tab. Keep drafts tied to their original comment editor.
- Ground replies in the post and discussion. Detailed posts get room for a specific opinion and its reasoning. The writing prompt excludes community rules and flair, and clear moderation verdicts are retried.
- Add optional writing-style learning from your existing Reddit comments and controls to clear and restore review drafts and waiting replies.

## 1.2.1 — 2026-11-27

- Prepared the project for sharing as **Reddit Bot for Posts**, previously My Voice.
- Added a detailed guide to writing a personal reference, installation instructions, privacy and backup guidance, contribution information, and the MIT license.
- Made the optional Linux user-service setup check for an existing installation and a busy Ollama port before writing files. It can locate Ollama on PATH or use `OLLAMA_BIN`.
- Documented that Reddit-facing automation is subject to Reddit's rules and authorization requirements. The extension does not implement a registered developer app.

## 1.2.0 — 2026-11-27

- Added questions and answers to the reference, including local drafts, editing, deletion, backup import/export, and searchable retrieval for replies.
- Allowed questions and answers to be used without a separate reference file.

## 1.1.0 — 2026-11-25

- Added a persistent queue for approved replies, randomized 15–35 minute waits, pause and resume, and protections for interrupted or uncertain submissions.
