export const OLLAMA='http://127.0.0.1:11434';
export const EMBED_MODEL='nomic-embed-text';
export const CHAT_MODEL='richardyoung/qwen3-4b-instruct-2507-abliterated';

async function request(path,body,timeout=240000) {
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeout);
  try {
    const response=await fetch(OLLAMA+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal});
    if(!response.ok){let message=`Local AI returned HTTP ${response.status}`;try{message=(await response.json()).error||message;}catch{}throw new Error(message);}
    return await response.json();
  } catch(error) {
    if(error.name==='AbortError')throw new Error('The local AI took too long. Try a shorter context or check the AI service.');
    if(error instanceof TypeError)throw new Error('Cannot reach the local AI. Check that Ollama is running and permits this extension.');
    throw error;
  } finally {clearTimeout(timer);}
}

export async function health() {
  const response=await fetch(OLLAMA+'/api/tags',{signal:AbortSignal.timeout(5000)});
  if(!response.ok)throw new Error(`Local AI returned HTTP ${response.status}`);
  return (await response.json()).models || [];
}

export async function embed(input) {
  const result=await request('/api/embed',{model:EMBED_MODEL,input,truncate:false,keep_alive:'5m'});
  if(!Array.isArray(result.embeddings) || result.embeddings.length!==(Array.isArray(input)?input.length:1))throw new Error('The local embedding model returned incomplete results.');
  return result.embeddings;
}

export async function chat(messages,settings) {
  const result=await request('/api/chat',{model:settings.model || CHAT_MODEL,messages,stream:false,
    options:{temperature:settings.creativity,num_ctx:16384,num_predict:550},keep_alive:'5m'});
  return String(result.message?.content || '').trim();
}
