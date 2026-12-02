import {desktop,DesktopHostMissing,infer} from './gpu-client.mjs';
import {selectedRoute,publicInference,publicStatus} from './public-queue.mjs';
export const OLLAMA='http://127.0.0.1:11434';
export const EMBED_MODEL='nomic-embed-text';
export const CHAT_MODEL='richardyoung/qwen3-4b-instruct-2507-abliterated';

async function request(path,body,read=response=>response.json()) {
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),240000);
  try {
    const response=await fetch(OLLAMA+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal});
    if(!response.ok){let message=`Local AI returned HTTP ${response.status}`;try{message=(await response.json()).error||message;}catch{}throw new Error(message);}
    return await read(response);
  } catch(error) {
    if(error.name==='AbortError')throw new Error('The local AI took too long. Try a shorter context or check the AI service.');
    if(error instanceof TypeError)throw new Error('Cannot reach the local AI. Check that Ollama is running and permits this extension.');
    throw error;
  } finally {clearTimeout(timer);}
}

async function readReplyStream(response,onText) {
  let draft='',done=false;
  function take(packet) {
    if(packet.error)throw new Error(String(packet.error));
    const text=packet.message?.content;
    if(typeof text==='string'&&text) {
      draft+=text;
      onText(text);
    }
    if(packet.done===true)done=true;
  }
  if(response.headers.get('Content-Type')?.includes('application/json')) {
    take(await response.json());
    return draft.trim();
  }
  const reader=response.body.getReader();
  const decoder=new TextDecoder();
  let pending='';
  try {
    while(!done) {
      const chunk=await reader.read();
      pending+=decoder.decode(chunk.value,{stream:!chunk.done});
      const lines=pending.split('\n');
      pending=lines.pop();
      if(chunk.done&&pending.trim())lines.push(pending);
      for(const line of lines) {
        if(line.trim())take(JSON.parse(line));
        if(done)break;
      }
      if(chunk.done)break;
    }
    if(!done)throw new Error('The local AI stopped before completing the draft. Try again.');
    return draft.trim();
  } finally {
    await reader.cancel().catch(()=>{});
  }
}

async function inferenceRoute() {
  const route = await selectedRoute();
  if (route !== 'auto') return route;
  if (!globalThis.browser?.runtime?.connectNative) return 'loopback';
  try { await desktop('view'); return 'desktop'; }
  catch (error) {
    if (error instanceof DesktopHostMissing) return 'loopback';
    throw error;
  }
}

export async function localModels() {
  const response=await fetch(OLLAMA+'/api/tags',{signal:AbortSignal.timeout(5000)});
  if(!response.ok)throw new Error(`Local AI returned HTTP ${response.status}`);
  return (await response.json()).models || [];
}

export async function health() {
  const route = await inferenceRoute();
  if(route==='public')return (await publicStatus(true)).capacity ? [CHAT_MODEL,EMBED_MODEL].map(name=>({name})) : [];
  if(route==='desktop')return (await infer({action:'models'})).map(name=>({name}));
  return localModels();
}

export async function embed(input,onQueue) {
  const route = await inferenceRoute();
  if(route==='public') {
    const vectors=await publicInference({action:'embed',input},undefined,onQueue);
    if(vectors.length!==(Array.isArray(input)?input.length:1))throw new Error('The public GPU returned an incomplete reference index.');
    return vectors;
  }
  if(route==='desktop') {
    const vectors=await infer({action:'embed',input});
    if(vectors.length!==(Array.isArray(input)?input.length:1))throw new Error('The GPU returned an incomplete reference index.');
    return vectors;
  }
  const result=await request('/api/embed',{model:EMBED_MODEL,input,truncate:false,keep_alive:'5m'});
  if(!Array.isArray(result.embeddings) || result.embeddings.length!==(Array.isArray(input)?input.length:1))throw new Error('The local embedding model returned incomplete results.');
  return result.embeddings;
}

export async function chat(messages,settings,{maxTokens=550,onText,onQueue}={}) {
  const route = await inferenceRoute();
  if(route==='public') {
    return publicInference({action:'chat',model:settings.model||CHAT_MODEL,messages,temperature:settings.creativity,maxTokens},onText,onQueue);
  }
  if(route==='desktop') {
    return infer({action:'chat',model:settings.model||CHAT_MODEL,messages,temperature:settings.creativity,maxTokens},onText);
  }
  const body={model:settings.model || CHAT_MODEL,messages,stream:Boolean(onText),
    options:{temperature:settings.creativity,num_ctx:16384,num_predict:maxTokens},keep_alive:'5m'};
  if(onText)return request('/api/chat',{...body,think:false},response=>readReplyStream(response,onText));
  const result=await request('/api/chat',body);
  return String(result.message?.content || '').trim();
}
