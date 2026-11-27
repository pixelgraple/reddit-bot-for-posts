(() => {
  if(globalThis.__myVoiceInstalled)return;
  globalThis.__myVoiceInstalled=true;
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  function allRoots(root=document) {
    const result=[root],seen=new Set(result);
    if(root.shadowRoot){result.push(root.shadowRoot);seen.add(root.shadowRoot);}
    for(let i=0;i<result.length;i++) {
      for(const node of result[i].querySelectorAll('*'))if(node.shadowRoot && !seen.has(node.shadowRoot)){seen.add(node.shadowRoot);result.push(node.shadowRoot);}
    }
    return result;
  }
  function deep(selector,root=document) { for(const r of allRoots(root)){const match=r.querySelector(selector);if(match)return match;}return null; }
  function deepAll(selector,root=document) { return allRoots(root).flatMap(r=>Array.from(r.querySelectorAll(selector))); }
  function subreddit() {const m=location.pathname.match(/^\/r\/([A-Za-z0-9_]{2,21})(?:\/|$)/);return m?.[1]||'';}
  function normalize(value,sub) {
    try {const u=new URL(value,location.href),m=u.pathname.match(/^\/r\/([A-Za-z0-9_]{2,21})\/comments\/([a-z0-9]+)(?=\/|$)(?:\/([^/]+))?/i);
      if(u.protocol!=='https:'||!['www.reddit.com','old.reddit.com','reddit.com','new.reddit.com'].includes(u.hostname)||!m||m[1].toLowerCase()!==sub.toLowerCase())return null;
      const slug=m[3]&&/^[a-z0-9_.%-]{1,240}$/i.test(m[3])?m[3]+'/':'';
      return {id:m[2].toLowerCase(),url:`https://www.reddit.com/r/${m[1]}/comments/${m[2]}/${slug}`};
    }catch{return null;}
  }
  function visible(node) {
    for(let current=node;current;current=current.parentElement||current.getRootNode?.()?.host||null){
      if(current.nodeType!==1)continue;
      const style=getComputedStyle(current);
      if(current.hidden || current.getAttribute('aria-hidden')==='true' || style.display==='none' || style.visibility==='hidden' || style.visibility==='collapse')return false;
    }
    const box=node.getBoundingClientRect();return box.width>0 && box.height>0;
  }
  function titleOf(node) {
    return (node.getAttribute('post-title')||node.getAttribute('data-title')||deep('h1,h2,h3,[slot="title"],[slot="post-title"]',node)?.innerText||'').trim().slice(0,1000);
  }
  function timeOf(node) {
    const raw=node.getAttribute('created-timestamp')||node.getAttribute('data-created')||deep('time[datetime]',node)?.getAttribute('datetime')||'';
    if(/^\d+(?:\.\d+)?$/.test(raw)){const n=Number(raw);return n>1e11?n/1000:n;}
    const parsed=Date.parse(raw);return Number.isFinite(parsed)?parsed/1000:0;
  }
  function scan() {
    const sub=subreddit();
    if(!sub)throw new Error('Open a Reddit community or post first, then click the extension.');
    if(/\/comments\//i.test(location.pathname)){
      const post=postDetails();
      return {subreddit:sub,posts:[{id:post.id,url:post.url,title:post.title,createdUtc:post.createdUtc}],url:location.href,singlePost:true};
    }
    const nodes=deepAll('shreddit-post, article[data-testid="post-container"], .thing.link');
    const result=[],seen=new Set();
    for(const node of nodes){
      const candidates=[node.getAttribute('permalink'),node.getAttribute('content-href'),...deepAll('a[href*="/comments/"]',node).map(a=>a.href)];
      const info=candidates.map(x=>x&&normalize(x,sub)).find(Boolean),title=titleOf(node);
      if(!info || !title || seen.has(info.id))continue;
      seen.add(info.id);result.push({...info,title,createdUtc:timeOf(node)});
    }
    return {subreddit:sub,posts:result,url:location.href};
  }
  function postDetails() {
    const sub=subreddit(),info=normalize(location.href,sub);
    if(!info)throw new Error('The tab is not a Reddit post.');
    const post=deep('shreddit-post, article[data-testid="post-container"], .thing.link');
    if(!post)throw new Error('The post has not loaded.');
    const title=titleOf(post)||document.title.replace(/\s*[:|–-]\s*reddit.*$/i,'').trim();
    const bodyNode=deep('[slot="text-body"], [data-testid="post-content"], [data-click-id="text"], .usertext-body',post);
    const body=(bodyNode?.innerText||bodyNode?.textContent||post.getAttribute('post-content')||'').trim();
    const locked=post.hasAttribute('is-locked') && post.getAttribute('is-locked')!=='false' || post.hasAttribute('locked') && post.getAttribute('locked')!=='false' || deepAll('[data-testid="post_locked"],[aria-label="Locked post"]',post).some(visible);
    return {...info,title,body,locked,createdUtc:timeOf(post)};
  }
  function closestComposed(node, selector) {
    for (let current = node; current; current = current.assignedSlot || current.parentElement || current.getRootNode()?.host) {
      if (current.matches?.(selector)) return current;
    }
    return null;
  }
  const nestedComment = 'shreddit-comment,[data-testid="comment"],.thing.comment,[parent-id^="t1_"]';
  const composerScopes = 'comment-composer-host,shreddit-composer,shreddit-comment-composer,[data-testid="comment-composer"],.usertext-edit';
  const triggerSelector = '[data-testid="trigger-button"],faceplate-textarea-input[placeholder]';
  const replyPrompt = /^(?:join the conversation|add a comment|write a comment|leave a comment)[.!…]*$/i;

  function enabled(node) {
    return !node.disabled && !node.readOnly && !closestComposed(node, '[inert],[aria-disabled="true"]') && visible(node);
  }
  function checkPost(expectedId) {
    const current = normalize(location.href, subreddit());
    if (!current || (expectedId && current.id !== expectedId)) throw new Error('This tab has left the original Reddit post.');
  }
  function composer() {
    const lightScopes = document.querySelectorAll(composerScopes);
    const scopes = lightScopes.length ? lightScopes : deepAll(composerScopes);
    for (const scope of scopes) {
      if (closestComposed(scope, nestedComment)) continue;
      const field = deepAll('textarea,[contenteditable="true"]', scope).find(node =>
        !closestComposed(node, nestedComment + ',' + triggerSelector) && enabled(node));
      if (field) return {field, wrapper: closestComposed(scope, 'comment-composer-host') || scope};
    }
    // Some older layouts use an ordinary form without a named composer.
    for (const field of document.querySelectorAll('form textarea[placeholder], form [contenteditable="true"][aria-label]')) {
      const label = field.getAttribute('placeholder') || field.getAttribute('aria-label') || '';
      if (replyPrompt.test(label.trim()) && !closestComposed(field, nestedComment + ',' + triggerSelector) && enabled(field)) {
        return {field, wrapper: field.closest('form')};
      }
    }
    return null;
  }
  function collapsedTrigger() {
    const selector = triggerSelector + ',button:not([type="submit"]),[role="button"],textarea[placeholder]';
    for (const element of deepAll(selector)) {
      if (closestComposed(element, nestedComment)) continue;
      const label = (element.getAttribute('placeholder') || element.getAttribute('aria-label') || element.innerText || '').trim();
      const knownTrigger = element.matches('[data-testid="trigger-button"]') && closestComposed(element, 'comment-composer-host');
      if (!knownTrigger && !replyPrompt.test(label)) continue;
      // A custom element can have a zero-sized box around its visible shadow textarea.
      const inner = deepAll('textarea,button,[role="button"]', element).find(enabled);
      const trigger = inner || element;
      if (enabled(trigger) && !trigger.matches('button[type="submit"],[slot="submit-button"]')) return trigger;
    }
    return null;
  }
  function activatePrompt(trigger) {
    trigger.scrollIntoView({block: 'center', behavior: 'instant'});
    const options = {bubbles: true, cancelable: true, composed: true, view: window, button: 0};
    trigger.dispatchEvent(new PointerEvent('pointerdown', {...options, pointerType: 'mouse'}));
    trigger.dispatchEvent(new MouseEvent('mousedown', options));
    trigger.focus();
    trigger.dispatchEvent(new PointerEvent('pointerup', {...options, pointerType: 'mouse'}));
    trigger.dispatchEvent(new MouseEvent('mouseup', options));
    trigger.click();
  }
  async function readyComposer(expectedId) {
    // The post shell, collapsed prompt, event listeners, and rich-text editor
    // can each arrive separately. Re-query after every render or replacement.
    const deadline = performance.now() + 25000;
    let lastTrigger = null, lastActivation = 0, lastAnchor = null;
    do {
      checkPost(expectedId);
      const target = composer();
      if (target) return target;
      const trigger = collapsedTrigger();
      if (trigger && (trigger !== lastTrigger || performance.now() - lastActivation >= 1500)) {
        lastTrigger = trigger;
        lastActivation = performance.now();
        activatePrompt(trigger);
      } else if (!trigger) {
        const anchor = document.querySelector('shreddit-comment-tree,#comment-tree') || document.querySelector('shreddit-post,article[data-testid="post-container"],.thing.link');
        if (anchor && anchor !== lastAnchor) {
          lastAnchor = anchor;
          anchor.scrollIntoView({block: anchor.matches('shreddit-comment-tree,#comment-tree') ? 'start' : 'end', behavior: 'instant'});
        }
      }
      await sleep(300);
    } while (performance.now() < deadline);
    throw new Error('Reddit did not open a top-level reply box within 25 seconds. Your draft is saved. Open the original post and check whether Reddit offers “Join the conversation”.');
  }
  function plainText(value) {
    return String(value ?? '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim();
  }
  function editorMatches(field, text) {
    const expected = plainText(text);
    if (plainText(field.value ?? field.innerText) === expected) return true;
    // innerText may add layout-dependent blank lines between paragraph blocks.
    const blocks = Array.from(field.childNodes);
    if (!field.isContentEditable || !blocks.length || !blocks.every(node => node.matches?.('p,div'))) return false;
    const lines = blocks.map(node => node.textContent.trim() || node.querySelector(':not(br)') ? node.innerText : '');
    return plainText(lines.join('\n')) === expected;
  }
  async function fill(text, expectedId) {
    let target = await readyComposer(expectedId);
    target.field.click();
    await sleep(150);
    target = await readyComposer(expectedId);
    const {field} = target;
    field.focus();
    const current = plainText(field.value ?? field.innerText);
    if (editorMatches(field, text)) return true;
    if(current)throw new Error('The comment editor already contains text. Review it in Reddit before filling a draft.');
    if(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement){
      const proto=field instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(field,text);
      field.dispatchEvent(new Event('input',{bubbles:true,composed:true}));field.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
    } else {
      const selection=window.getSelection(),range=document.createRange();range.selectNodeContents(field);selection.removeAllRanges();selection.addRange(range);
      // Reddit's Lexical editor can discard newlines passed to a single
      // insertText command. Insert each line and break separately, letting the
      // editor process each input before the next one. Never submit unless the
      // finished editor still matches the complete draft below.
      const lines=String(text).replace(/\r\n?/g,'\n').split('\n');
      for(let i=0;i<lines.length;i++){
        if(i && !document.execCommand('insertParagraph',false,null))throw new Error('The comment editor refused a paragraph break. Review the open editor.');
        if(i)await sleep(40);
        if(lines[i] && !document.execCommand('insertText',false,lines[i]))throw new Error('The comment editor refused the draft. Review the open editor.');
        await sleep(40);
      }
    }
    await sleep(100);
    checkPost(expectedId);
    const active = composer();
    if(!active || !editorMatches(active.field,text))throw new Error('Reddit did not retain the complete draft. Review the open comment editor.');
    return true;
  }
  function findSubmitButton(target) {
    const buttons = deepAll('button,[role="button"],input[type="submit"]', target.wrapper)
      .filter(node => !closestComposed(node, nestedComment) && enabled(node));
    return buttons.find(node => node.matches('[slot="submit-button"]')) || buttons.find(node => {
      const label = (node.getAttribute('aria-label') || node.innerText || node.value || '').trim();
      return /^(comment|post comment|reply)$/i.test(label) || (target.wrapper.matches('.usertext-edit') && /^save$/i.test(label));
    });
  }
  const commentSelector = 'shreddit-comment,[data-testid="comment"],.thing.comment';
  function commentKey(comment) {
    return comment.getAttribute('thingid') || comment.getAttribute('data-fullname') || comment.id;
  }
  function matchesReceipt(comment, username, expected) {
    if (closestComposed(comment.parentElement || comment.getRootNode().host, commentSelector)) return false;
    const own = selector => deepAll(selector, comment).find(node => closestComposed(node, commentSelector) === comment);
    const author = comment.getAttribute('author') || comment.getAttribute('data-author') || own('[data-testid="comment_author_link"],a.author')?.textContent || '';
    if (author.trim().replace(/^\/?u\//i, '').toLowerCase() !== username.toLowerCase()) return false;
    const body = own('[slot="comment"],[data-testid="comment-body"],.usertext-body');
    if (!body && deep(commentSelector, comment)) return false;
    // Reddit renders paragraphs with different visual spacing from the editor.
    // Only compare rendered whitespace here, after the draft itself was checked.
    return plainText((body || comment).innerText).replace(/\s+/g, ' ') === expected;
  }
  async function submit(text,username,expectedId) {
    let button;
    try {
      checkPost(expectedId);
      const target = composer();
      if (!target) throw new Error('The comment editor closed before submission.');
      if (!plainText(text) || !editorMatches(target.field, text)) throw new Error('The editor does not contain the expected reply.');
      button = findSubmitButton(target);
      if (!button) throw new Error('Reddit has not enabled the Comment button.');
    } catch (error) {
      error.beforeClick = true;
      throw error;
    }
    const previous = deepAll(commentSelector);
    const previousNodes = new Set(previous);
    const previousKeys = new Set(previous.map(commentKey).filter(Boolean));
    const expected = plainText(text).replace(/\s+/g, ' ');
    button.click();
    for(let i=0;i<30;i++){
      await sleep(500);
      checkPost(expectedId);
      const matched = deepAll(commentSelector).some(comment =>
        !previousNodes.has(comment) && !previousKeys.has(commentKey(comment)) && matchesReceipt(comment, username, expected));
      if (matched) return {confirmed:true};
    }
    return {confirmed:false};
  }
  chrome.runtime.onMessage.addListener((message,_sender,respond)=>{
    (async()=>{
      if(message?.type==='voice:scan')return scan();
      if(message?.type==='voice:scroll'){window.scrollBy({top:Math.max(800,window.innerHeight*2),behavior:'instant'});return true;}
      if(message?.type==='voice:post')return postDetails();
      if(message?.type==='voice:prepare'){await readyComposer(message.postId);return true;}
      if(message?.type==='voice:fill')return fill(String(message.text||''),message.postId);
      if(message?.type==='voice:submit')return submit(String(message.text||''),String(message.username||''),message.postId);
      throw new Error('Unknown request.');
    })().then(value=>respond({ok:true,value}),error=>respond({ok:false,error:error.message||String(error),beforeClick:error.beforeClick===true}));
    return true;
  });
})();
