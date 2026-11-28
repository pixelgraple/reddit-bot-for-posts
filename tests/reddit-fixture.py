from pathlib import Path
import os
import shutil
from playwright.sync_api import sync_playwright

source=Path(__file__).resolve().parents[1]/'extension'/'reddit.js'
feed='''<!doctype html><html><body>
<shreddit-post post-title="First post" permalink="/r/testsub/comments/abc123/first/" created-timestamp="2026-11-25T00:00:00Z"></shreddit-post>
<shreddit-post post-title="Second post" permalink="/r/testsub/comments/def456/second/" created-timestamp="1795564800000"></shreddit-post>
<shreddit-post post-title="Other community" permalink="/r/other/comments/f00/other/"></shreddit-post>
</body></html>'''
post='''<!doctype html><html><body><shreddit-post post-title="First post" permalink="/r/testsub/comments/abc123/first/">
<div slot="text-body">The original post text.</div><shreddit-status-icons></shreddit-status-icons></shreddit-post><shreddit-comment><shreddit-comment-composer><textarea placeholder="Write a comment"></textarea><button>Reply</button></shreddit-comment-composer></shreddit-comment>
<shreddit-comment-composer id="top"><textarea placeholder="Write a comment"></textarea><button>Comment</button></shreddit-comment-composer>
<script>document.querySelector('shreddit-status-icons').attachShadow({mode:'open'}).innerHTML='<style>.hidden{display:none}</style><svg aria-label="Locked post" class="hidden" width="12" height="12"></svg>';document.querySelector('#top button').onclick=()=>{const c=document.createElement('shreddit-comment');c.setAttribute('author','example_user');c.innerText=document.querySelector('#top textarea').value;document.body.append(c);};</script></body></html>'''
with sync_playwright() as p:
 edge=Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
 executable=os.environ.get('BROWSER_PATH') or (str(edge) if edge.exists() else None) or shutil.which('google-chrome') or shutil.which('chromium') or p.chromium.executable_path
 browser=p.chromium.launch(executable_path=executable,headless=True)
 try:
  page=browser.new_page()
  page.route('https://www.reddit.com/**',lambda r:r.fulfill(status=200,body=post if '/comments/' in r.request.url else feed,content_type='text/html'))
  def install():
   page.evaluate("window.chrome={runtime:{id:'mock-extension',getManifest:()=>({version:'test'}),onMessage:{addListener:fn=>window.__voiceListener=fn,removeListener:()=>{}}}}")
   page.add_script_tag(path=str(source))
  def call(kind,extra=None):
   return page.evaluate('msg=>new Promise(resolve=>window.__voiceListener(msg,{},resolve))',{'type':kind,**(extra or {})})
  page.goto('https://www.reddit.com/r/testsub/new/');install()
  feed_result=call('voice:scan');assert feed_result['ok'] and len(feed_result['value']['posts'])==2
  assert feed_result['value']['posts'][0]['url'].endswith('/abc123/first/')
  assert feed_result['value']['posts'][1]['createdUtc']==1795564800
  page.goto('https://www.reddit.com/r/testsub/comments/abc123/');install()
  info=call('voice:post');assert info['ok'] and info['value']['body']=='The original post text.' and not info['value']['locked']
  single=call('voice:scan')
  assert single['ok'] and single['value']['singlePost'] and single['value']['subreddit']=='testsub'
  assert len(single['value']['posts'])==1 and single['value']['posts'][0]['id']=='abc123'
  page.evaluate("document.querySelector('shreddit-status-icons').shadowRoot.querySelector('svg').classList.remove('hidden')")
  assert call('voice:post')['value']['locked'],'Visible locked status was not detected'
  page.evaluate("document.querySelector('shreddit-status-icons').shadowRoot.querySelector('svg').classList.add('hidden')")
  text='A carefully reviewed sample reply.';assert call('voice:fill',{'text':text})['ok']
  assert page.locator('#top textarea').input_value()==text
  assert call('voice:fill',{'text':text})['ok'],'Filling the same draft should be idempotent'
  assert not call('voice:fill',{'text':'Do not replace existing text'})['ok'],'An existing editor draft must be preserved'
  assert page.locator('#top textarea').input_value()==text
  assert page.locator('shreddit-comment textarea').input_value()==''
  bad=call('voice:submit',{'text':'different text','username':'example_user'});assert not bad['ok']
  assert page.locator('shreddit-comment').count()==1
  result=call('voice:submit',{'text':text,'username':'example_user'});assert result['ok'] and result['value']['confirmed']
  page.evaluate('''() => {const top=document.querySelector('#top');top.innerHTML='<div contenteditable="true" role="textbox" data-lexical-editor="true"><p><br></p></div><button>Comment</button>';top.querySelector('div').addEventListener('click',()=>top.dataset.expanded='yes');window.inputEvents=0;top.querySelector('div').addEventListener('input',()=>window.inputEvents++)}''')
  rich='A neutral rich text sample.';assert call('voice:fill',{'text':rich})['ok'],'Rich text fill failed'
  assert page.locator('#top').get_attribute('data-expanded')=='yes','The collapsed composer was not opened'
  assert page.locator('#top [contenteditable]').inner_text()==rich
  assert page.evaluate('window.inputEvents')==1,'A rich-text draft emitted duplicate input events'
  assert not call('voice:fill',{'text':'A different reply'})['ok'],'Rich text draft was overwritten'
  page.evaluate('''() => {
    const old=document.querySelector('#top');const top=document.createElement('comment-composer-host');top.id='top';old.replaceWith(top);
    top.innerHTML='<faceplate-textarea-input data-testid="trigger-button" placeholder="Join the conversation"></faceplate-textarea-input><shreddit-composer style="display:none"><div contenteditable="true" role="textbox" data-lexical-editor="true"><p><br></p></div><button>Comment</button></shreddit-composer>';
    const trigger=top.querySelector('faceplate-textarea-input');
    trigger.attachShadow({mode:'open'}).innerHTML='<textarea></textarea>';
    trigger.shadowRoot.querySelector('textarea').addEventListener('pointerdown',()=>{trigger.style.display='none';top.querySelector('shreddit-composer').style.display='block'});
  }''')
  collapsed='A sample for the collapsed editor.'
  collapsed_result=call('voice:fill',{'text':collapsed})
  if not collapsed_result['ok']:
   diagnostic=page.evaluate('''() => {const trigger=document.querySelector('#top faceplate-textarea-input'),editor=document.querySelector('#top shreddit-composer');return {triggerDisplay:getComputedStyle(trigger).display,triggerRect:trigger.getBoundingClientRect().toJSON(),editorDisplay:getComputedStyle(editor).display}}''')
   raise AssertionError(f'Collapsed composer was not opened and filled: {collapsed_result}; {diagnostic}')
  assert page.locator('#top shreddit-composer [contenteditable]').inner_text()==collapsed
  # A fresh Reddit tab can render its post shell and nested replies before its
  # top-level prompt, and hydrate that prompt after it first appears.
  page.evaluate('''() => {
    document.querySelector('#top').remove();
    const other=document.body.appendChild(document.createElement('button'));
    other.textContent='Comment';
    other.onclick=()=>window.wrongClicks++;
    window.wrongClicks=0; window.topClicks=0; window.promptAttempts=0;
    const nested=document.querySelector('shreddit-comment textarea');
    nested.addEventListener('input',()=>window.wrongClicks++);
    setTimeout(()=>{
      const host=document.createElement('comment-composer-host'); host.id='delayed'; document.body.append(host);
      host.innerHTML='<faceplate-textarea-input data-testid="trigger-button" placeholder="Join the conversation" style="display:contents"></faceplate-textarea-input>';
      const trigger=host.firstElementChild;
      const shadow=trigger.attachShadow({mode:'open'});
      shadow.innerHTML='<textarea placeholder="Join the conversation"></textarea>';
      shadow.firstChild.onpointerdown=()=>window.promptAttempts++;
      setTimeout(()=>{
        shadow.firstChild.addEventListener('pointerdown',()=>{
          trigger.hidden=true;
          if (host.querySelector('shreddit-composer')) return;
          const editor=document.createElement('shreddit-composer');
          editor.innerHTML='<div slot="rte" contenteditable="true" role="textbox"><p><br></p></div>';
          const button=document.createElement('button');
          button.slot='submit-button'; button.type='submit'; button.textContent='Comment';
          button.onclick=()=>{window.topClicks++;const comment=document.createElement('shreddit-comment');comment.setAttribute('author','example_user');comment.innerText=editor.firstChild.innerText;document.body.append(comment);};
          host.append(editor,button);
        },{once:true});
      },900);
    },700);
  }''')
  no_post=call('voice:prepare',{'postId':'different'})
  assert not no_post['ok'] and 'original Reddit post' in no_post['error']
  assert call('voice:prepare',{'postId':'abc123'})['ok'], 'A delayed top-level prompt must be given time to mount and hydrate'
  assert page.locator('#delayed [contenteditable]').inner_text().strip()==''
  assert page.evaluate('window.promptAttempts')>=2
  assert page.evaluate('window.topClicks + window.wrongClicks')==0
  # The live Reddit Lexical editor dropped newlines supplied within one
  # insertText operation. Model that behavior and require explicit breaks.
  page.evaluate('''() => {
    const original=document.execCommand.bind(document); window.editorCommands=[];
    document.execCommand=(command,show,value)=>{
      window.editorCommands.push([command,value]);
      if(command.toLowerCase()==='inserttext') value=value.replace(/\\n/g,'');
      return original(command,show,value);
    };
  }''')
  paragraphs='A neutral first paragraph.\n\nHere is another paragraph with punctuation.'
  filled=call('voice:fill',{'postId':'abc123','text':paragraphs})
  assert filled['ok'], filled
  assert page.evaluate("window.editorCommands.filter(x=>x[0]==='insertParagraph').length")==2
  assert page.evaluate("window.editorCommands.filter(x=>x[0]==='insertText').every(x=>!x[1].includes('\\n'))")
  assert call('voice:fill',{'postId':'abc123','text':paragraphs})['ok']
  assert not call('voice:fill',{'postId':'abc123','text':'Replace the existing text'})['ok']
  page.locator('#delayed button').evaluate('el=>el.disabled=true')
  missing=call('voice:submit',{'postId':'abc123','text':paragraphs,'username':'example_user'})
  assert not missing['ok'] and missing['beforeClick'] and page.evaluate('window.topClicks')==0
  page.locator('#delayed button').evaluate('el=>el.disabled=false')
  posted=call('voice:submit',{'postId':'abc123','text':paragraphs,'username':'example_user'})
  assert posted['ok'] and posted['value']['confirmed'], (posted, page.locator('#delayed [contenteditable]').inner_html(), page.locator('shreddit-comment').last.inner_text())
  assert page.evaluate('window.topClicks')==1 and page.evaluate('window.wrongClicks')==0
  # The rich editor can rebuild paragraphs inside a wrapper. Its rendered text
  # has CSS paragraph spacing even when the original used a single line break.
  page.evaluate(r'''() => {
    const host=document.querySelector('#delayed');
    host.innerHTML='<shreddit-composer><div contenteditable="true" data-lexical-editor="true"><p><br></p></div></shreddit-composer><button slot="submit-button" disabled>Comment</button>';
    const field=host.querySelector('[contenteditable]'),button=host.querySelector('button');
    let typed='';
    window.pasteCount=0;
    const render=text=>{
      const wrapper=document.createElement('div');
      for (const line of text.split(/\n+/)) {
        const p=document.createElement('p');
        p.textContent=line;
        wrapper.append(p);
      }
      field.replaceChildren(wrapper);
    };
    const previousCommand=document.execCommand.bind(document);
    document.execCommand=(command,show,value)=>{
      if(document.activeElement!==field)return previousCommand(command,show,value);
      if(command==='insertParagraph')typed+='\n';
      else if(command==='insertText')typed+=value;
      else return false;
      render(typed);
      return true;
    };
    field.addEventListener('paste',event=>{
      event.preventDefault();
      const text=event.clipboardData.getData('text/plain');
      window.pasteCount++;
      setTimeout(()=>render(text),350);
    });
    button.addEventListener('click',()=>{
      window.topClicks++;
      const comment=document.createElement('shreddit-comment');
      comment.setAttribute('author','example_user');
      comment.innerText=field.innerText;
      document.body.append(comment);
    });
  }''')
  approved="One approved paragraph.\nA second approved paragraph.\n\n\nKeep this ending, too."
  filled=call('voice:fill',{'postId':'abc123','text':approved})
  assert filled['ok'], (filled,page.locator('#delayed [contenteditable]').inner_text())
  assert page.evaluate('window.pasteCount')==1, 'The editor must receive the complete draft in one paste'
  assert not call('voice:fill',{'postId':'abc123','text':'Different text'})['ok']
  page.locator('#delayed button').evaluate('el=>el.disabled=false')
  missing=call('voice:submit',{'postId':'abc123','text':approved+' Extra approved words.','username':'example_user'})
  assert not missing['ok'] and missing['beforeClick'] and page.evaluate('window.topClicks')==1,'A partial draft must never be submitted'
  page.locator('#delayed button').evaluate('el=>{el.disabled=true;setTimeout(()=>el.disabled=false,700);}')
  posted=call('voice:submit',{'postId':'abc123','text':approved,'username':'example_user'})
  assert posted['ok'] and posted['value']['confirmed'], posted
  assert page.evaluate('window.topClicks')==2 and page.evaluate('window.wrongClicks')==0
  print('Synthetic feed, nested editors, asynchronous paste, paragraph spacing, exact wording and delayed Comment button passed.')
 finally:browser.close()
