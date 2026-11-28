from pathlib import Path
from tempfile import TemporaryDirectory
import json
import os
import re
import shutil
from playwright.sync_api import sync_playwright,expect

root=Path(__file__).resolve().parents[1]
extension=root/'extension'
extension_id=(root/'extension-id.txt').read_text().strip()
model='richardyoung/qwen3-4b-instruct-2507-abliterated'

with TemporaryDirectory(prefix='voice-test-',dir=root) as temp:
    temp=Path(temp);notes=temp/'reference.md'
    lines=[f'Line {i}: I enjoy everyday activities and like to be considerate.' for i in range(20000)]
    lines[10000]='My father and I enjoy astronomy, looking at the stars, and being curious about the universe.'
    original_notes='# Personal notes\n'+'\n'.join(lines)
    notes.write_text(original_notes,encoding='utf-8')
    with sync_playwright() as pw:
      print('Launching isolated extension browser...',flush=True)
      edge=Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
      browser=os.environ.get('BROWSER_PATH') or (str(edge) if edge.exists() else None) or shutil.which('google-chrome') or shutil.which('chromium') or pw.chromium.executable_path
      def launch():
        return pw.chromium.launch_persistent_context(str(temp/'profile'),executable_path=browser,headless=True,
            args=[f'--disable-extensions-except={extension}',f'--load-extension={extension}',
                  '--host-resolver-rules=MAP www.reddit.com ~NOTFOUND'])
      ctx=launch()
      try:
        submitted=[]; embedded=[]; technical_prompts=[]; already_commented=[True]; next_post=[False]
        session_user = ['example_user']
        posting_tab_user = [None]
        disable_comment_button = [False]
        def api(route):
          path=route.request.url.split('/api/')[-1]
          headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS'}
          if route.request.method=='OPTIONS':route.fulfill(status=204,headers=headers);return
          if path=='tags':body={'models':[{'name':model+':latest'},{'name':'nomic-embed-text:latest'}]}
          elif path=='embed':
            payload=route.request.post_data_json;inputs=payload['input'];inputs=inputs if isinstance(inputs,list) else [inputs]
            embedded.extend(inputs)
            body={'embeddings':[[1,0,0] if 'astronomy' in x.lower() or 'stars' in x.lower() else [0,1,0] for x in inputs]}
          elif path=='chat':
            messages=route.request.post_data_json['messages']
            if 'Give practical technical advice when the post asks for help.' in messages[0]['content']:
              technical_prompts.append(messages)
              body={'message':{'content':'Start by checking the PHP error log for the request that fails. If you see an undefined array key, validate that the key exists before reading it and trace where the input is assembled.'}}
            else:body={'message':{'content':' '.join(['This is a local sample response based on the notes you provided.']*4)}}
          else:route.fulfill(status=404,headers=headers);return
          route.fulfill(status=200,content_type='application/json',headers=headers,body=json.dumps(body))
        def reddit(route):
          url=route.request.url
          if '/api/me.json' in url:
            name = session_user[0]
            if posting_tab_user[0] and '/comments/' in route.request.frame.url:
              name = posting_tab_user[0]
            account = {'kind':'t2','data':{'name':name}} if name else {'data':{'features':{}}}
            route.fulfill(status=200,content_type='application/json',body=json.dumps(account));return
          if '/comments.json' in url:
            children=[{'data':{'link_id':'t3_abc123','created_utc':1900000000}}] if already_commented[0] else []
            route.fulfill(status=200,content_type='application/json',body=json.dumps({'data':{'children':children,'after':None}}));return
          if '/r/techsupport/' in url:
            if '/.json' in url:
              post={'id':'cafe42','subreddit':'techsupport','title':'Which check should I try first?','selftext':'The request omits an optional field.','locked':False,'archived':False,'permalink':'/r/techsupport/comments/cafe42/warning/','created_utc':1900000000}
              route.fulfill(status=200,content_type='application/json',body=json.dumps([{'data':{'children':[{'kind':'t3','data':post}]}}]));return
            route.fulfill(status=200,content_type='text/html',body='<shreddit-post post-title="Which check should I try first?" permalink="/r/techsupport/comments/cafe42/warning/" created-timestamp="2026-11-25T00:00:00Z"></shreddit-post>');return
          if '/.json' in url:
            post_id='def456' if '/def456/' in url else 'abc123'
            post={'id':post_id,'subreddit':'testsub','title':'Stargazing question','selftext':'Do you enjoy astronomy with your family?','locked':False,'archived':False,'permalink':f'/r/testsub/comments/{post_id}/question/','created_utc':1900000000}
            route.fulfill(status=200,content_type='application/json',body=json.dumps([{'data':{'children':[{'kind':'t3','data':post}]}}]));return
          if '/comments/' in url:
            body='''<html><body><shreddit-post post-title="Stargazing question" created-timestamp="2026-11-25T00:00:00Z"><div slot="text-body">Do you enjoy astronomy with your family?</div></shreddit-post>
              <script>setTimeout(()=>{
                const host=document.createElement('comment-composer-host');
                host.innerHTML='<shreddit-composer><textarea placeholder="Write a comment"></textarea></shreddit-composer><button slot="submit-button" type="submit">Comment</button>';
                document.body.append(host);
                const button=host.querySelector('button');
                button.disabled=DISABLED;
                button.onclick=()=>{
                  console.log('SYNTHETIC_SUBMIT');
                  const comment=document.createElement('shreddit-comment');
                  comment.setAttribute('author','example_user');
                  comment.innerText=host.querySelector('textarea').value;
                  document.body.append(comment);
                };
              },850);</script></body></html>'''.replace('DISABLED',json.dumps(disable_comment_button[0]))
          else:
            post_id='def456' if next_post[0] else 'abc123'
            body=f'''<html><body><shreddit-post post-title="Stargazing question" permalink="/r/testsub/comments/{post_id}/question/" created-timestamp="2026-11-25T00:00:00Z"></shreddit-post></body></html>'''
          route.fulfill(status=200,body=body,content_type='text/html')
        def configure(context):
          context.on('page',lambda p:p.on('console',lambda message:submitted.append(re.search(r'/comments/([^/]+)',p.url)[1]) if message.text=='SYNTHETIC_SUBMIT' else None))
          context.route('http://127.0.0.1:11434/**',api)
          context.route('https://www.reddit.com/**',reddit)
        configure(ctx)
        page=ctx.new_page();page.set_default_timeout(30000)
        print('Opening extension studio...',flush=True)
        page.goto(f'chrome-extension://{extension_id}/studio.html',wait_until='domcontentloaded',timeout=20000)
        expect(page.locator('#service-status')).to_contain_text('ready',timeout=20000)
        print('Checking controls in a fresh installation...',flush=True)
        page.locator('#test-title').fill('A new user question')
        page.locator('#test-generate').click()
        expect(page.locator('#notice')).to_contain_text('Reply generated locally',timeout=10000)
        expect(page.locator('#used-notes')).to_contain_text('Drafted from the post')
        assert not embedded, 'An empty reference should skip embedding requests'
        print('Indexing sample notes...',flush=True)
        page.locator('#fallback-file').set_input_files(str(notes))
        for step in range(120):
          page.wait_for_timeout(1000)
          message=page.locator('#notice').inner_text();status=page.locator('#index-label').inner_text()
          if step%10==0:print('Index status:',status,'Notice:',message,flush=True)
          if 'error' in (page.locator('#notice').get_attribute('class') or ''):raise RuntimeError(message)
          if 'indexed and ready' in message or 'Reference indexed.' in message:break
        else:raise RuntimeError('Indexing timed out')
        expect(page.locator('#reference-short')).to_contain_text('reference.md')
        page.locator('[data-panel="reference"]').click()
        assert 'astronomy' in page.locator('#reference-editor').input_value()
        page.locator('#reference-editor').click();page.keyboard.press('Control+End')
        page.keyboard.insert_text('\nI would like my replies to be thoughtful and friendly.')
        page.wait_for_timeout(1500);page.reload(wait_until='domcontentloaded')
        page.locator('[data-panel="reference"]').click()
        assert page.locator('#reference-editor').input_value().endswith('thoughtful and friendly.'), 'Unsaved editor draft was lost'
        initial_embeddings=len(embedded)
        page.locator('#save-reference').click()
        expect(page.locator('#notice')).to_contain_text('indexed and ready',timeout=120000)
        assert len(embedded)-initial_embeddings<=3, 'Saving a small edit re-indexed unchanged passages'
        page.locator('[data-panel="test"]').click()
        print('Testing retrieval and generation...',flush=True)
        page.locator('#test-title').fill('Do you and your father enjoy astronomy?')
        page.locator('#test-body').fill('What do you think about looking at the stars together?')
        page.locator('#test-generate').click()
        expect(page.locator('#result-card')).to_be_visible(timeout=30000)
        expect(page.locator('#used-notes')).to_contain_text('astronomy')
        assert len(page.locator('#test-output').input_value().split())>=30
        assert 'error' not in (page.locator('#notice').get_attribute('class') or '')
        page.screenshot(path=str(temp/'studio-test.png'),full_page=True)
        print('Checking that technical drafts skip the saved reference...',flush=True)
        initial_embeddings=len(embedded)
        page.locator('#always').fill('PRIVATE_ALWAYS_DO_NOT_INCLUDE')
        page.locator('#test-title').fill('Fixing an undefined array key in PHP')
        page.locator('#test-body').fill('The PHP handler throws a warning before it builds the response.')
        page.locator('#test-generate').click()
        expect(page.locator('#notice')).to_have_text('Technical reply generated locally.',timeout=10000)
        assert 'checking the PHP error log' in page.locator('#test-output').input_value()
        assert 'Technical advice uses the post' in page.locator('#used-notes').text_content()
        assert 'astronomy' not in json.dumps(technical_prompts)
        assert 'PRIVATE_ALWAYS_DO_NOT_INCLUDE' not in json.dumps(technical_prompts)
        assert len(technical_prompts)==1
        assert len(embedded)==initial_embeddings
        page.locator('#always').fill('')
        page.set_viewport_size({'width':375,'height':850})
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'), 'Mobile studio overflows horizontally'
        page.screenshot(path=str(temp/'studio-mobile-test.png'),full_page=True)
        page.set_viewport_size({'width':1440,'height':1000})
        print('Testing the review-first batch and explicit approval...',flush=True)
        source=ctx.new_page();source.goto('https://www.reddit.com/r/testsub/new/',wait_until='domcontentloaded')
        source_id=page.evaluate("async()=>{const t=await chrome.tabs.query({url:'https://www.reddit.com/*'});return t[0].id}")
        page.goto(f'chrome-extension://{extension_id}/studio.html?source={source_id}',wait_until='domcontentloaded')
        page.locator('[data-panel="batch"]').click();page.locator('#batch-limit').fill('1');page.locator('#scan-posts').click()
        expect(page.locator('#scan-status')).to_contain_text('Found 1 post',timeout=30000)
        expect(page.locator('#batch-status')).to_have_text('1 post ready for drafts.')
        assert page.locator('#username').input_value() == ''
        page.locator('#start-batch').click()
        expect(page.locator('#batch-status')).to_contain_text('0 drafts saved',timeout=30000)
        already_commented[0]=False
        page.evaluate('''async()=>{const r=indexedDB.open('local-reddit-writer',2);const db=await new Promise((ok,fail)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error)});const tx=db.transaction('drafts','readwrite');tx.objectStore('drafts').put({id:'testsub:abc123',postId:'abc123',subreddit:'testsub',url:'https://www.reddit.com/r/testsub/comments/abc123/question/',title:'Stargazing question',reply:'',status:'locked',updated:Date.now()});await new Promise((ok,fail)=>{tx.oncomplete=ok;tx.onerror=()=>fail(tx.error)})}''')
        assert not page.locator('#auto-post').is_checked(), 'Automatic posting must start disabled'
        page.locator('#start-batch').click()
        expect(page.locator('#panel-history')).to_be_visible(timeout=60000)
        expect(page.locator('#review-summary')).to_contain_text('1 draft waiting')
        expect(page.locator('[data-panel="history"]')).to_have_attribute('aria-current','page')
        expect(page.locator('#notice-wrap')).to_be_visible()
        page.locator('#notice-dismiss').click()
        expect(page.locator('#notice-wrap')).to_be_hidden()
        assert not submitted, 'Draft-only batch submitted a comment'
        page.screenshot(path=str(temp/'studio-review-test.png'),full_page=True)
        editor=page.locator('#draft-list textarea').first
        editor.fill('This is my edited reply for the synthetic post. ' * 3)
        page.get_by_role('button',name='Review & approve').click()
        expect(page.locator('#approval-preview')).to_contain_text('my edited reply')
        expect(page.locator('#approval-username')).to_have_value('u/example_user')
        page.locator('#approval-cancel').click()
        expect(page.locator('#approval-dialog')).to_be_hidden()
        assert not submitted, 'Cancelling review submitted a comment'
        page.get_by_role('button',name='Review & approve').click()
        expect(page.locator('#approval-dialog')).to_be_visible()
        expect(page.locator('#approval-username')).to_have_value('u/example_user')
        expect(page.locator('#approval-confirm')).to_be_enabled()
        session_user[0] = 'second_user'
        page.locator('#approval-confirm').click()
        expect(page.locator('#approval-error')).to_contain_text('u/second_user')
        expect(page.locator('#approval-confirm')).to_be_disabled()
        assert not submitted, 'A changed Reddit account submitted the previous account’s draft'
        session_user[0] = None
        page.locator('#approval-refresh').click()
        expect(page.locator('#approval-error')).to_contain_text('signed out')
        expect(page.locator('#approval-confirm')).to_be_disabled()
        session_user[0] = 'example_user'
        page.locator('#approval-refresh').click()
        expect(page.locator('#approval-username')).to_have_value('u/example_user')
        def approve_first():
          page.get_by_role('button',name='Review & approve').first.click()
          expect(page.locator('#approval-confirm')).to_be_enabled()
          page.locator('#approval-confirm').click()
          expect(page.locator('#approval-dialog')).to_be_hidden()

        def schedule():
          return page.evaluate('''async()=>{const {openStore}=await import('./storage.mjs');
            const queue=await (await openStore()).get('postingQueue');
            const alarm=await chrome.alarms.get('my-voice-next-reply');
            return {...queue,alarm:alarm?.scheduledTime,now:Date.now()}}''')

        def fire_due():
          # Advance the saved deadline only in this disposable profile. Let a real
          # browser alarm invoke the worker, using the production submission path.
          page.evaluate('''async()=>{const {openStore}=await import('./storage.mjs');
            const store=await openStore();
            await store.updatePostingQueue(null,(q)=>{if(q.activeId||q.paused||!q.ids.length)throw Error('Fixture expected a waiting reply');
              q.nextAt=Date.now()-7200000});
            await chrome.alarms.create('my-voice-next-reply',{when:Date.now()+900})}''')

        def assert_timer(state):
          assert 15*60000-5000 <= state['nextAt']-state['now'] <= 35*60000, state
          assert state['nextAt']==state['alarm'], state

        page.locator('#approval-confirm').click()
        expect(page.locator('#posting-status')).to_contain_text('1 reply in')
        expect(page.locator('#posting-clock')).to_contain_text('remaining')
        first=schedule();assert_timer(first)
        assert not submitted and not any('/comments/' in p.url for p in ctx.pages), 'Opened a post before its timer'
        page.reload(wait_until='domcontentloaded');page.locator('[data-panel="history"]').click()
        expect(page.locator('#posting-clock')).to_be_visible()
        assert schedule()['nextAt']==first['nextAt'], 'Reopening the studio reset the timer'
        page.get_by_role('button',name='Remove from posting queue').click()
        expect(page.locator('#posting-status')).to_have_text('No replies scheduled')
        assert not schedule().get('alarm'), 'Cancelled reply left an alarm'
        approve_first()
        posting_tab_user[0] = 'different_tab_user'
        fire_due()
        expect(page.locator('#posting-reason')).to_contain_text('u/different_tab_user',timeout=60000)
        expect(page.locator('#review-summary')).to_contain_text('1 draft waiting')
        assert not submitted, 'The destination tab submitted under a different account'
        posting_tab_user[0] = None
        page.locator('#posting-toggle').click()
        expect(page.locator('#posting-reason')).to_be_hidden()
        disable_comment_button[0] = True
        approve_first();fire_due()
        expect(page.locator('#posting-reason')).to_contain_text('Nothing was submitted',timeout=60000)
        expect(page.locator('#review-summary')).to_contain_text('1 draft waiting')
        assert not submitted, 'A disabled submit button was clicked'
        disable_comment_button[0] = False
        page.locator('#posting-toggle').click()
        expect(page.locator('#posting-reason')).to_be_hidden()
        approve_first()
        first=schedule();assert_timer(first)

        print('Queuing an automatic batch behind a manually approved draft...',flush=True)
        next_post[0]=True;source.reload(wait_until='domcontentloaded')
        page.locator('[data-panel="batch"]').click()
        page.locator('#batch-limit').fill('1');page.locator('#scan-posts').click()
        expect(page.locator('#scan-status')).to_contain_text('Found 1 post')
        page.locator('#auto-post').check();page.on('dialog',lambda dialog:dialog.accept())
        page.locator('#start-batch').click()
        expect(page.locator('#posting-status')).to_contain_text('2 replies in',timeout=60000)
        state=schedule()
        assert state['ids']==['testsub:abc123','testsub:def456'] and state['nextAt']==first['nextAt'], state
        assert not submitted, 'Enqueuing a second reply triggered posting'
        page.locator('.posting-schedule').screenshot(path=str(temp/'posting-queue-test.png'))
        page.locator('#posting-toggle').click()
        expect(page.locator('#posting-status')).to_contain_text('Queue paused')
        assert not schedule().get('alarm'), 'Paused queue retained an alarm'
        page.locator('#posting-toggle').click()
        expect(page.locator('#posting-clock')).to_contain_text('remaining')
        assert_timer(schedule())

        print('Restarting the isolated browser with a saved queue and a missing alarm...',flush=True)
        deadline=schedule()['nextAt']
        page.evaluate("()=>chrome.alarms.clear('my-voice-next-reply')")
        ctx.close();ctx=launch();configure(ctx)
        source=ctx.new_page();source.goto('https://www.reddit.com/r/testsub/new/',wait_until='domcontentloaded')
        page=ctx.new_page();page.goto(f'chrome-extension://{extension_id}/studio.html',wait_until='domcontentloaded')
        source_id=page.evaluate("async()=>{const tabs=await chrome.tabs.query({url:'https://www.reddit.com/r/testsub/*'});return tabs[0].id}")
        studio_url=f'chrome-extension://{extension_id}/studio.html?source={source_id}'
        page.goto(studio_url,wait_until='domcontentloaded')
        page.locator('[data-panel="history"]').click()
        expect(page.locator('#posting-status')).to_contain_text('2 replies in')
        page.wait_for_function("""async due=>(await chrome.alarms.get('my-voice-next-reply'))?.scheduledTime===due""",arg=deadline)
        assert schedule()['nextAt']==deadline

        print('Firing an overdue alarm with the studio closed and checking FIFO spacing...',flush=True)
        fire_due();page.close()
        for _ in range(150):
          source.wait_for_timeout(200)
          if submitted:break
        assert submitted==['abc123'], 'First reply should post once with the studio closed: '+repr(submitted)
        page=ctx.new_page();page.goto(studio_url,wait_until='domcontentloaded')
        page.locator('[data-panel="history"]').click()
        expect(page.locator('#posting-status')).to_contain_text('1 reply in')
        state=schedule();assert state['ids']==['testsub:def456'];assert_timer(state)
        expect(page.locator('.draft-status',has_text='POSTED')).to_have_count(1)
        fire_due()
        expect(page.locator('#posting-status')).to_have_text('No replies scheduled',timeout=60000)
        expect(page.locator('.draft-status',has_text='POSTED')).to_have_count(2)
        assert submitted==['abc123','def456'], submitted
        assert not schedule().get('alarm')
        page.locator('[data-panel="batch"]').click()
        page.locator('#batch-limit').fill('1');page.locator('#scan-posts').click()
        expect(page.locator('#scan-status')).to_contain_text('Found 1 post')
        page.locator('#start-batch').click()
        expect(page.locator('#batch-status')).to_contain_text('0 drafts saved')
        assert submitted==['abc123','def456'], 'A previously handled post was submitted twice'

        print('Checking a technical batch with an unavailable reference file...',flush=True)
        tech_source=ctx.new_page();tech_source.goto('https://www.reddit.com/r/techsupport/new/',wait_until='domcontentloaded')
        tech_id=page.evaluate("async()=>{const tabs=await chrome.tabs.query({url:'https://www.reddit.com/r/techsupport/*'});return tabs[0].id}")
        page.goto(f'chrome-extension://{extension_id}/studio.html?source={tech_id}',wait_until='domcontentloaded')
        page.locator('[data-panel="batch"]').click()
        page.evaluate("async()=>{const {openStore}=await import('./storage.mjs');const store=await openStore();await store.set('fileHandle',{})}")
        before=len(embedded)
        page.locator('#batch-limit').fill('1')
        page.locator('#scan-posts').click()
        expect(page.locator('#scan-status')).to_contain_text('Found 1 post')
        assert not page.locator('#auto-post').is_checked()
        page.locator('#start-batch').click()
        expect(page.locator('#review-summary')).to_contain_text('1 draft waiting')
        assert len(technical_prompts)==2
        assert len(embedded)==before
        assert submitted==['abc123','def456'], 'The technical draft was submitted without approval'
        print('Passed the private test, technical batch, reference retrieval and posting-queue fixture.')
      finally:ctx.close()

