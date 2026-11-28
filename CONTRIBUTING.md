# Contributing

Thanks for helping improve Reddit Bot for Posts. The project uses a browser extension, JavaScript modules, and a local Ollama service. Start with the [README](README.md) and [installation guide](docs/INSTALL.md).

## Before opening a pull request

1. Open an issue for substantial changes so the approach can be discussed.
2. Work with fictional references and mocked Reddit pages. Do not include browser profiles, personal references, cookies, API keys, or private exports.
3. Run the Node checks and, for changes to the interface or Reddit integration, the isolated browser checks described below.
4. Explain what changed, why, and which checks you ran. Include screenshots for visible interface changes.

## Tests

Requires Node.js 20 or newer. The Node suite does not contact Reddit or Ollama:

```sh
node --test tests/*.test.mjs
```

The browser fixtures use Python 3, Playwright, and a Chromium-compatible browser. They mock Reddit and Ollama and use a separate temporary profile:

```sh
python -m pip install -r requirements-dev.txt
python -m playwright install chromium
python tests/inline-reply-fixture.py
python tests/reference-browser.py
```

Set `BROWSER_PATH` to use an installed Chromium-compatible executable such as Brave. Both checks run with fake Reddit pages and model responses.

## Data compatibility

The manifest’s public key, IndexedDB name, and `my-voice-questions` backup format preserve existing My Voice data. Test any changes to them against a profile with saved notes and answers.
