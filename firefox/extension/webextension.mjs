// The studio and its background worker share the promise-based WebExtensions API.
if (!globalThis.browser && globalThis.chrome?.runtime) globalThis.browser = globalThis.chrome;
