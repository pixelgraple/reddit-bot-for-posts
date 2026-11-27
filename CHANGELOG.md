# Changelog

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
