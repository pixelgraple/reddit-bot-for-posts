(() => {
  const runtime=(globalThis.browser ?? globalThis.chrome).runtime;
  function runtimeAvailable() {
    try {return Boolean(runtime.id);}
    catch {return false;}
  }
  if(!runtimeAvailable())return;
  const version=runtime.getManifest().version;
  const firefox = runtime.getURL('').startsWith('moz-extension://');
  const previous=globalThis.__myVoiceContent;
  if(previous?.runtime===runtime&&previous.version===version)return;
  previous?.stop();
  for(const popup of document.querySelectorAll('[data-my-voice-progress]'))popup.remove();
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const postSelector='shreddit-post,article[data-testid="post-container"],.thing.link';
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
      if(u.protocol!=='https:'||!['www.reddit.com','old.reddit.com','reddit.com','new.reddit.com'].includes(u.hostname)||!m||(sub&&m[1].toLowerCase()!==sub.toLowerCase()))return null;
      const slug=m[3]&&/^[a-z0-9_.%-]{1,240}$/i.test(m[3])?m[3]+'/':'';
      return {id:m[2].toLowerCase(),subreddit:m[1],url:`https://www.reddit.com/r/${m[1]}/comments/${m[2]}/${slug}`};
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
  function linkForPost(node,sub) {
    for(const value of [node.getAttribute('permalink'),node.getAttribute('content-href')]) {
      const post=value && normalize(value,sub);
      if(post)return post;
    }
    return deepAll('a[href*="/comments/"]',node).map(a=>normalize(a.href,sub)).find(Boolean);
  }
  function scan() {
    const sub=subreddit();
    if(!sub)throw new Error('Open a Reddit community or post first, then click the extension.');
    if(/\/comments\//i.test(location.pathname)){
      const post=postDetails();
      return {subreddit:sub,posts:[{id:post.id,url:post.url,title:post.title,createdUtc:post.createdUtc}],url:location.href,singlePost:true};
    }
    const nodes=deepAll(postSelector);
    const result=[],seen=new Set();
    for(const node of nodes){
      const info=linkForPost(node,sub),title=titleOf(node);
      if(!info || !title || seen.has(info.id))continue;
      seen.add(info.id);result.push({...info,title,createdUtc:timeOf(node)});
    }
    return {subreddit:sub,posts:result,url:location.href};
  }
  function postDetails(node) {
    const sub=subreddit(),info=normalize(location.href,sub);
    if(!info)throw new Error('The tab is not a Reddit post.');
    const post=node||deep(postSelector);
    if(!post)throw new Error('The post has not loaded.');
    const title=titleOf(post)||document.title.replace(/\s*[:|–-]\s*reddit.*$/i,'').trim();
    const bodyNode=deep('[slot="text-body"], [data-testid="post-content"], [data-click-id="text"], .usertext-body',post);
    const body=(bodyNode?.innerText||bodyNode?.textContent||post.getAttribute('post-content')||'').trim();
    const locked=['is-locked','locked','is-archived','archived'].some(name=>post.hasAttribute(name)&&post.getAttribute(name)!=='false') ||
      deepAll('[data-testid="post_locked"],[aria-label="Locked post"],[aria-label="Archived post"]',post).some(visible);
    const type=post.getAttribute('post-type');
    const media=['image','gallery','video','link'].includes(type) ? type : '';
    const flair=deep('[slot="post-flair"], [data-testid="post-flair"], .linkflairlabel',post)?.textContent.trim().slice(0,200) || '';
    return {...info,subreddit:sub,title,body,media,flair,locked,createdUtc:timeOf(post)};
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
  async function readyComposer(expectedId, inline=false) {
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
    throw new Error(inline ? 'Reddit did not open a comment box. Check that you’re signed in and the post accepts comments.' :
      'Reddit did not open a top-level reply box within 25 seconds. Your draft is saved. Open the original post and check whether Reddit offers “Join the conversation”.');
  }
  function plainText(value) {
    return String(value ?? '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim();
  }
  function richTextLines(value) {
    // Rich editors can show the same paragraph boundary with one or several
    // line breaks. Keep line boundaries and all wording for the comparison.
    return plainText(value).replace(/[ \t]*\n(?:[ \t]*\n)*[ \t]*/g, '\n');
  }
  function editorMatches(field, text) {
    if (!field.isContentEditable) return plainText(field.value) === plainText(text);
    const expected = richTextLines(text);
    if (richTextLines(field.innerText) === expected) return true;
    const blocks = Array.from(field.childNodes).filter(node =>
      node.nodeType !== Node.COMMENT_NODE && (node.nodeType !== Node.TEXT_NODE || node.textContent.trim()));
    if (!blocks.length || !blocks.every(node => node.matches?.('p,div') && visible(node))) return false;
    return richTextLines(blocks.map(block => block.innerText).join('\n')) === expected;
  }
  function control(scope, label) {
    return deepAll('button,[role="button"]',scope).find(button=>enabled(button)&&
      [button.getAttribute('aria-label'),button.innerText,button.textContent].some(text=>text?.trim()===label));
  }
  function draftDiscard() {
    const dialogs=deepAll('dialog,[role="dialog"],[role="alertdialog"],[aria-modal="true"],.rpl-dialog,rpl-modal-card,rpl-dialog,faceplate-dialog,faceplate-modal');
    for(const dialog of dialogs) {
      const root=dialog.shadowRoot||dialog.openOrClosedShadowRoot||dialog;
      const text=(dialog.textContent||'')+' '+(root.textContent||'');
      if(/Save Draft\?/i.test(text)&&/save this comment as a draft/i.test(text)) {
        const discard=control(dialog,'Discard')||(root!==dialog&&control(root,'Discard'));
        if(discard)return discard;
      }
    }
    return null;
  }
  async function openFreshComposer(target,previous,expectedId) {
    checkPost(expectedId);
    if(composer()?.field!==target.field||!editorMatches(target.field,previous)) {
      throw new Error('The comment changed while drafting. Your edits are still in Reddit.');
    }
    const cancel=control(target.wrapper,'Cancel');
    if(!cancel)throw new Error('Reddit could not reset this editor. Clear the previous draft to try again.');
    cancel.click();
    const deadline=performance.now()+4000;
    let discarded=false;
    do {
      await sleep(100);
      checkPost(expectedId);
      const discard=!discarded && draftDiscard();
      if(discard) {
        discarded=true;
        discard.click();
        continue;
      }
      const active=composer();
      if((active&&editorMatches(active.field,''))||(!visible(target.field)&&collapsedTrigger()))break;
    } while(performance.now()<deadline);
    const {field}=await readyComposer(expectedId,true);
    if(!editorMatches(field,''))throw new Error('Reddit did not clear the previous draft. Review the comment box.');
    field.focus();
    return field;
  }
  async function insertRichText(field, text, expectedId) {
    // Firefox can expose an empty DataTransfer to a page receiving an
    // extension-created paste. Use the focused editor's native input there.
    if (!firefox) {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', text);
      const unhandled = field.dispatchEvent(new ClipboardEvent('paste', {
        clipboardData, bubbles: true, cancelable: true, composed: true,
      }));
      // A cancelled paste may render asynchronously or leave the editor empty.
      // Once any text appears, verification owns the result. Never append to it.
      const deadline = performance.now() + (unhandled ? 150 : 3500);
      do {
        checkPost(expectedId);
        const current = composer();
        if (current && !editorMatches(current.field, '')) return;
        await sleep(75);
      } while (performance.now() < deadline);
    }
    checkPost(expectedId);
    const active = composer()?.field;
    if (!active?.isContentEditable || !editorMatches(active, '')) return;
    if (active !== field) {
      if (field.isConnected && visible(field)) return;
      if (active.getRootNode().activeElement !== active && document.activeElement !== document.body) return;
      field = active;
      field.focus();
    }
    const assertEditorFocused = () => {
      checkPost(expectedId);
      if (composer()?.field !== field || field.getRootNode().activeElement !== field) {
        throw new Error('The comment editor lost focus or changed. Review the open editor.');
      }
    };
    assertEditorFocused();
    const selection = field.getRootNode().getSelection?.() || document.getSelection();
    if (!selection) throw new Error('Reddit could not place the caret in the comment editor.');
    if (!selection.isCollapsed || !field.contains(selection.anchorNode)) {
      const caret = document.createRange();
      caret.selectNodeContents(field.querySelector('p') || field);
      caret.collapse(true);
      selection.removeAllRanges();
      selection.addRange(caret);
      await sleep(0);
    }
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    let written = '';
    for (let i = 0; i < lines.length; i++) {
      assertEditorFocused();
      if (!editorMatches(field, written)) return;
      if (i) {
        if (!document.execCommand('insertParagraph', false, null)) {
          throw new Error('The comment editor refused a paragraph break. Review the open editor.');
        }
        await sleep(40);
        assertEditorFocused();
        written += '\n';
        if (!editorMatches(field, written)) return;
      }
      written += lines[i];
      if (lines[i] && !document.execCommand('insertText', false, lines[i]) && !editorMatches(field, written)) {
        throw new Error('The comment editor refused the draft. Review the open editor.');
      }
      await sleep(40);
    }
  }
  async function fill(text, expectedId, {previous='',inline=false}={}) {
    let target = await readyComposer(expectedId,inline);
    target.field.click();
    await sleep(150);
    target = await readyComposer(expectedId,inline);
    let {field} = target;
    field.focus();
    const current = plainText(field.value ?? field.innerText);
    if (editorMatches(field, text)) return true;
    const replace=current && previous && editorMatches(field,previous);
    if(current&&!replace)throw new Error(inline?'The comment editor contains text. Clear it if you want to insert this draft.':
      'The comment editor already contains text. Review it in Reddit before filling a draft.');
    if(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement){
      const proto=field instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(field,text);
      field.dispatchEvent(new Event('input',{bubbles:true,composed:true}));field.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
    } else {
      if(replace)field=await openFreshComposer(target,previous,expectedId);
      await insertRichText(field, text, expectedId);
    }
    const deadline = performance.now() + 3500;
    let matchedField = null;
    do {
      await sleep(125);
      checkPost(expectedId);
      const active = composer();
      if (active && editorMatches(active.field, text)) {
        if (active.field === matchedField) return true;
        matchedField = active.field;
      } else matchedField = null;
    } while (performance.now() < deadline);
    throw new Error('Reddit did not retain the complete draft. Review the open comment editor.');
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
  function commentExcerpts(postId) {
    const tree=document.querySelector('shreddit-comment-tree,#comment-tree,[data-testid="comments-list"]')||document;
    const excerpts=[];
    for(const comment of deepAll(commentSelector,tree)) {
      if(closestComposed(comment.parentElement||comment.getRootNode().host,commentSelector)||comment.hasAttribute('is-stickied'))continue;
      if((comment.getAttribute('author')||comment.getAttribute('data-author')||'').toLowerCase()==='automoderator')continue;
      const parent=comment.getAttribute('parentid')||comment.getAttribute('parent-id');
      if(parent&&parent!=='t3_'+postId)continue;
      const body=deepAll('[slot="comment"],[data-testid="comment-body"],.usertext-body',comment)
        .find(node=>closestComposed(node,commentSelector)===comment);
      const text=String(body?.innerText||body?.textContent||'').trim().slice(0,650);
      if(!text||/^\[(?:deleted|removed)\]$/i.test(text)||excerpts.includes(text))continue;
      excerpts.push(text);
      if(excerpts.length===10)break;
    }
    return excerpts;
  }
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
      if (!plainText(text)) throw new Error('The approved reply is empty.');
      const deadline = performance.now() + 4000;
      let problem;
      do {
        checkPost(expectedId);
        const target = composer();
        if (!target) {
          problem = 'The comment editor closed before submission.';
        } else if (!editorMatches(target.field, text)) {
          problem = 'The editor does not contain the expected reply.';
        } else {
          button = findSubmitButton(target);
          if (button) break;
          problem = 'Reddit has not enabled the Comment button.';
        }
        await sleep(125);
      } while (performance.now() < deadline);
      if (!button) throw new Error(problem);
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

  function showDraftProgress(post) {
    const host=document.createElement('div');
    host.dataset.myVoiceProgress='';
    const shadow=host.attachShadow({mode:'closed'});
    const css=new CSSStyleSheet();
    css.replaceSync(`
      :host{all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483000;
        display:block;width:min(410px,calc(100vw - 32px));color-scheme:light dark}
      aside{box-sizing:border-box;max-height:calc(100dvh - 32px);overflow:auto;font:14px/1.45 system-ui,sans-serif;
        background:light-dark(#fff,#1c2225);color:light-dark(#192326,#eaf1f0);border:1px solid light-dark(#c8d8d4,#4a5e5b);
        border-radius:16px;padding:16px;box-shadow:0 8px 30px #17272a30}
      header{font-weight:750;color:light-dark(#136359,#8fddc7)}
      h2{font-size:16px;line-height:1.3;margin:6px 0 10px;overflow-wrap:anywhere}
      p{margin:0}
      .status{display:flex;align-items:center;gap:8px;font-weight:650}
      .status:before{content:'';width:12px;height:12px;flex:none;border-radius:50%;
        border:2px solid light-dark(#cadcd7,#49645f);border-top-color:light-dark(#136359,#8fddc7);animation:spin 1s linear infinite}
      @keyframes spin{to{transform:rotate(360deg)}}
      @media(prefers-reduced-motion:reduce){.status:before{animation:none}}
      details,.empty,.preview{margin-top:12px;padding-top:9px;border-top:1px solid light-dark(#e4ebe9,#3c4a48)}
      summary{cursor:pointer;font-weight:650}
      ol{max-height:min(140px,23dvh);overflow:auto;overscroll-behavior:contain;margin:6px 0 0;padding-inline-start:24px}
      li{padding:2px 5px 3px 0;overflow-wrap:anywhere}
      .empty{font-size:13px}
      h3{font-size:13px;margin:0 0 5px}
      .draft{white-space:pre-wrap;overflow-wrap:anywhere;max-height:min(132px,22dvh);overflow:auto;overscroll-behavior:contain}
    `);
    shadow.adoptedStyleSheets=[css];
    function add(parent,tag,text='',className='') {
      const node=document.createElement(tag);
      node.textContent=text;
      if(className)node.className=className;
      parent.append(node);
      return node;
    }
    const panel=add(shadow,'aside');
    panel.setAttribute('aria-label','MyVoice draft progress');
    add(panel,'header','MyVoice');
    add(panel,'h2',post.title||'Reddit post');
    const status=add(panel,'p','Opening the comment box…','status');
    status.setAttribute('role','status');
    const comments=add(panel,'details');
    comments.open=true;
    comments.hidden=true;
    const summary=add(comments,'summary');
    const excerpts=add(comments,'ol');
    const empty=add(panel,'p','No thread comments available','empty');
    empty.hidden=true;
    const preview=add(panel,'section','','preview');
    preview.hidden=true;
    add(preview,'h3','Draft so far');
    const text=add(preview,'p','','draft');
    let buffer='',frame=0,revising=false;
    function onNavigation() {
      if(normalize(location.href)?.id!==post.id)close();
    }
    function close() {
      cancelAnimationFrame(frame);
      host.remove();
      window.removeEventListener('pagehide',close);
      window.removeEventListener('popstate',onNavigation);
      window.navigation?.removeEventListener('navigatesuccess',onNavigation);
    }
    window.addEventListener('pagehide',close);
    window.addEventListener('popstate',onNavigation);
    window.navigation?.addEventListener('navigatesuccess',onNavigation);
    document.body.append(host);

    function update(event) {
      onNavigation();
      if(!host.isConnected)return;
      switch(event?.stage) {
        case 'reading-comments': status.textContent='Reading the thread comments…';break;
        case 'comments':
          comments.hidden=!event.excerpts.length;
          empty.hidden=event.excerpts.length>0;
          summary.textContent=event.excerpts.length+(event.ranked?' top comments selected':' comments selected from the page')+' for context and writing rhythm';
          excerpts.replaceChildren();
          for(const excerpt of event.excerpts)add(excerpts,'li',excerpt);
          break;
        case 'assembling': status.textContent='Building the prompt from the post and context…';break;
        case 'generating': status.textContent='Prompt ready. Waiting for the selected GPU…';break;
        case 'queue': status.textContent='Public queue · slot '+event.position+(event.etaSeconds==null?' · estimating wait':' · about '+event.etaSeconds+' s to start');break;
        case 'revising':
          revising=true;
          cancelAnimationFrame(frame);
          frame=0;
          buffer='';
          text.textContent='';
          preview.hidden=true;
          status.textContent='Revising the draft…';
          break;
        case 'text':
          buffer+=event.text;
          if(!frame)frame=requestAnimationFrame(()=>{
            frame=0;
            text.textContent=buffer;
            preview.hidden=false;
            text.scrollTop=text.scrollHeight;
          });
          if(!revising&&(status.textContent==='Prompt ready. Waiting for the selected GPU…'||status.textContent.startsWith('Public queue'))) {
            status.textContent='Writing the reply…';
          }
          break;
        case 'checking': status.textContent='Checking the draft…';break;
      }
    }
    return {update,close};
  }

  function requestInlineDraft(post,previous,onProgress,identity) {
    return new Promise((resolve,reject)=>{
      const port=runtime.connect({name:'voice:inline-draft'});
      let finished=false;
      const finish=(error,reply)=>{
        if(finished)return;
        finished=true;
        clearInterval(heartbeat);
        clearTimeout(timeout);
        try {port.disconnect();}catch{}
        if(error)reject(new Error(error));else resolve(reply);
      };
      const heartbeat=setInterval(()=>{
        try {port.postMessage({type:'ping'});}
        catch {finish('MyVoice disconnected. Try again.');}
      },15000);
      const expired=()=>finish('The GPU took too long. Check GPU settings and try again.');
      let timeout=setTimeout(expired,270000);
      port.onDisconnect.addListener(()=>{
        let error;
        try {error=runtime.lastError;}catch{}
        finish(error?.message||'MyVoice disconnected. Try again.');
      });
      port.onMessage.addListener(result=>{
        if(result?.type==='progress') {
          if(result.event?.stage==='queue'){clearTimeout(timeout);timeout=setTimeout(expired,270000);}
          onProgress(result.event);
          return;
        }
        finish(result?.ok && typeof result.reply==='string' ? '' : (result?.error||'My Voice could not write a draft.'),result);
      });
      try {
        port.postMessage({type:'draft',postId:post.id,title:post.title,body:post.body,media:post.media,flair:post.flair,
          previous,identity,comments:commentExcerpts(post.id)});
      } catch(error) {finish(error.message);}
    });
  }

  async function inlineCommand(type,data={}) {
    const response=await runtime.sendMessage({type,...data});
    if(!response?.ok)throw new Error(response?.error||'MyVoice is reconnecting. Try again shortly.');
    return response.result;
  }

  function shareAnchor(post) {
    const trigger=deep('shreddit-post-share-button,shreddit-share-button,[slot="share-button"],[slot="post-share-button"],[slot="ssr-share-button"],[data-testid="share-button"],button[aria-label="Share"],button[data-click-id="share"]',post)||
      deepAll('rpl-dropdown button,[slot="trigger"][aria-haspopup="menu"]',post)
        .find(button=>button.textContent.trim()==='Share');
    const share=trigger&&closestComposed(trigger,'shreddit-post-share-button,shreddit-share-button,rpl-dropdown')||trigger;
    // Reddit supplies the expanded post's Share as a slotted dropdown. Keep
    // both controls in that visible slot so a layout swap moves them together.
    if(share?.slot==='ssr-share-button' && share.parentNode===post)return share;
    if(share?.assignedSlot)return share.assignedSlot;
    if(share?.parentNode && share.parentNode!==post)return share;
    return post.shadowRoot?.querySelector('slot[name="share-button"],slot[name="post-share-button"]')||null;
  }

  function installInlineButtons() {
    const posts=new WeakMap();
    const states=new Map();
    const observed=new WeakSet();
    let timer=null,checkedIntent='',working=false,stopped=false,activeProgress;
    const observer=new MutationObserver(schedule);
    function stop() {
      stopped=true;
      observer.disconnect();
      clearTimeout(timer);
      activeProgress?.close();
      window.removeEventListener('popstate',schedule);
      window.navigation?.removeEventListener('navigatesuccess',schedule);
    }
    function schedule() {
      if(stopped||timer!==null)return;
      timer=setTimeout(mount,100);
    }
    function update(widget) {
      const {state,button,status}=widget;
      button.disabled=state.busy;
      const label=state.pending ? (state.busy ? 'Inserting…' : 'Insert draft') :
        (state.busy ? 'Drafting…' : state.draft ? 'Try again' : 'Make post');
      if(button.textContent!==label)button.textContent=label;
      if(state.pending)button.title='Insert the finished draft into this comment editor';
      else if(state.draft)button.title=state.commentsUsed
        ? 'Used '+state.commentsUsed+(state.commentsUsed===1?' thread comment':' thread comments')
        : 'Used the original post';
      if(status.textContent!==state.error)status.textContent=state.error;
      status.hidden=!state.error;
    }
    async function makeDraft(widget) {
      if(working||stopped)return;
      const {post,node,state}=widget;
      if(!runtimeAvailable()) {
        state.error='MyVoice is reconnecting. Try again shortly.';
        update(widget);
        stop();
        return;
      }
      working=true;
      state.busy=true;
      state.error='';
      states.set(post.id,state);
      update(widget);
      let progress;
      try {
        if(normalize(location.href)?.id!==post.id) {
          const url=await inlineCommand('voice:inline-open',{url:post.url});
          if(runtimeAvailable())location.assign(url);
          return;
        }
        const details=postDetails(node);
        if(details.locked)throw new Error('This Reddit post is locked or archived.');
        if(!state.pending) {
          activeProgress=progress=showDraftProgress(details);
          const {field}=await readyComposer(post.id,true);
          if(stopped||!runtimeAvailable())return;
          if(plainText(field.value??field.innerText)&&(!state.draft||!editorMatches(field,state.draft))) {
            throw new Error('Clear your edited comment before making a new draft.');
          }
          progress.update({stage:'reading-comments'});
          state.pending=await requestInlineDraft(details,state.draft,progress.update,state.identity);
          progress.close();
          update(widget);
        }
        if(stopped||!runtimeAvailable())return;
        const {reply,commentsUsed,identity}=state.pending;
        await fill(reply,post.id,{previous:state.draft,inline:true});
        state.draft=reply;
        state.identity=identity;
        state.commentsUsed=commentsUsed;
        state.pending=null;
      } catch(error) {
        state.error=/extension context invalidated/i.test(error.message)
          ?'MyVoice is reconnecting. Try again shortly.':error.message;
      } finally {
        progress?.close();
        activeProgress=undefined;
        state.busy=false;
        working=false;
        update(widget);
        schedule();
      }
    }
    function addButton(node,post,anchor) {
      // Older scripts can still hold this wrapper after a reload. Keep it in
      // place and replace only the controls, whose handlers need a fresh context.
      const adjacent=anchor.nextElementSibling;
      const wrap=adjacent?.matches('span[data-my-voice-inline]') ? adjacent : document.createElement('span');
      wrap.dataset.myVoiceInline='';
      wrap.style.cssText='display:inline-flex;align-items:center;gap:6px;vertical-align:middle;margin-inline-start:4px;flex-wrap:wrap';
      const button=document.createElement('button');
      button.type='button';
      button.style.cssText='font:inherit;font-size:14px;font-weight:600;line-height:18px;min-height:32px;padding:5px 12px;border:1px solid currentColor;border-radius:999px;background:var(--color-neutral-background-weak,#eff4f5);color:var(--color-neutral-content-strong,#17232b);cursor:pointer;white-space:nowrap';
      const status=document.createElement('span');
      status.setAttribute('role','status');
      status.style.cssText='font-size:12px;max-width:240px;color:var(--color-neutral-content-strong,#17232b)';
      wrap.replaceChildren(button,status);
      const state=states.get(post.id)||{draft:'',busy:false,error:'',commentsUsed:0};
      const widget={node,post,state,wrap,button,status};
      posts.set(node,widget);
      button.addEventListener('click',event=>{
        event.preventDefault();
        event.stopPropagation();
        if(event.isTrusted)makeDraft(widget);
      });
      place(anchor,wrap);
      update(widget);
      return widget;
    }
    function place(anchor,wrap) {
      const slot=anchor.getAttribute('slot')||'';
      if(wrap.slot!==slot)wrap.slot=slot;
      if(anchor.nextSibling!==wrap)anchor.after(wrap);
    }
    function mount() {
      timer=null;
      if(!runtimeAvailable()) {stop();return;}
      const current=normalize(location.href);
      const candidates=Array.from(document.querySelectorAll(postSelector))
        .filter(node=>!closestComposed(node.parentElement,postSelector));
      const seen=new Set();
      for(const node of candidates) {
        if(node.shadowRoot&&!observed.has(node.shadowRoot)) {
          observed.add(node.shadowRoot);
          observer.observe(node.shadowRoot,{childList:true,subtree:true});
        }
        const prior=posts.get(node);
        const linked=linkForPost(node);
        const post=linked||((node===candidates[0])?current:null);
        if(!post||(current&&post.id!==current.id)||seen.has(post.id)) {
          prior?.wrap.remove();
          continue;
        }
        const anchor=shareAnchor(node);
        if(!anchor) {
          prior?.wrap.remove();
          continue;
        }
        seen.add(post.id);
        let widget=prior;
        if(!widget||widget.post.id!==post.id) {
          prior?.wrap.remove();
          widget=addButton(node,post,anchor);
        } else {
          place(anchor,widget.wrap);
          update(widget);
        }
        if(current&&checkedIntent!==current.id) {
          checkedIntent=current.id;
          inlineCommand('voice:inline-claim').then(pending=>{if(pending)makeDraft(widget);}).catch(()=>{});
        }
      }
    }
    observer.observe(document.documentElement,{
      childList:true,subtree:true,attributes:true,attributeFilter:['permalink','content-href','slot'],
    });
    window.addEventListener('popstate',schedule);
    window.navigation?.addEventListener('navigatesuccess',schedule);
    window.customElements?.whenDefined('shreddit-post').then(schedule);
    setTimeout(schedule,1000);
    setTimeout(schedule,3000);
    schedule();
    return stop;
  }

  const stopInline=(location.hostname==='www.reddit.com'||location.hostname==='reddit.com')&&installInlineButtons();
  const onMessage=(message,_sender,respond)=>{
    (async()=>{
      if(message?.type==='voice:scan')return scan();
      if(message?.type==='voice:scroll'){window.scrollBy({top:Math.max(800,window.innerHeight*2),behavior:'instant'});return true;}
      if(message?.type==='voice:post'){const post=postDetails();return {...post,comments:commentExcerpts(post.id)};}
      if(message?.type==='voice:prepare'){await readyComposer(message.postId);return true;}
      if(message?.type==='voice:fill')return fill(String(message.text||''),message.postId);
      if(message?.type==='voice:submit')return submit(String(message.text||''),String(message.username||''),message.postId);
      throw new Error('Unknown request.');
    })().then(value=>respond({ok:true,value}),error=>respond({ok:false,error:error.message||String(error),beforeClick:error.beforeClick===true}));
    return true;
  };
  runtime.onMessage.addListener(onMessage);
  globalThis.__myVoiceContent={runtime,version,stop(){
    if(stopInline)stopInline();
    if(runtimeAvailable())runtime.onMessage.removeListener(onMessage);
  }};
})();
