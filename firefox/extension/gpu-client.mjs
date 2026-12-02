export const HOST = 'io.myvoice.gpu';

export async function desktop(op, fields = {}) {
  let result;
  try {
    result = await browser.runtime.sendNativeMessage(HOST, {op, ...fields});
  } catch (error) {
    if (/native application|native messaging|native host/i.test(error.message)) {
      throw new Error('Install the My Voice desktop helper from the Ubuntu package, then reopen GPU settings.');
    }
    throw error;
  }
  if (result?.error) throw new Error(result.error);
  return result;
}

export function infer(request, onText) {
  return new Promise((resolve, reject) => {
    let port;
    try { port = browser.runtime.connectNative(HOST); } catch (error) { reject(error); return; }
    let text = '', vectors = [], finished = false;
    const timeout = setTimeout(() => finish(new Error('The GPU took too long. Open GPU settings to check its connection.')), 250000);
    function finish(error, value) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      try { port.disconnect(); } catch {}
      if (error) reject(error);
      else resolve(value);
    }
    port.onMessage.addListener(packet => {
      if (packet.error) { finish(new Error(packet.error)); return; }
      if (typeof packet.text === 'string') {
        text += packet.text;
        onText?.(packet.text);
      }
      if (Array.isArray(packet.vector)) vectors.push(packet.vector);
      if (packet.done) finish(null, request.action === 'embed' ? vectors : request.action === 'models' ? packet.models : text.trim());
    });
    port.onDisconnect.addListener(() => {
      if (!finished) finish(new Error(port.error?.message || 'The GPU connection closed before the request finished.'));
    });
    try { port.postMessage({op: 'infer', request}); }
    catch (error) { finish(error); }
  });
}
