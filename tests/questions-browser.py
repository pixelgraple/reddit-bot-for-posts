from pathlib import Path
from tempfile import TemporaryDirectory
import json
import os
import shutil
from playwright.sync_api import sync_playwright, expect

root=Path(__file__).resolve().parents[1]
extension=root/'extension'
extension_id=(root/'extension-id.txt').read_text().strip()
model='richardyoung/qwen3-4b-instruct-2507-abliterated'

with TemporaryDirectory(prefix='questions-test-',dir=root) as temp:
    with sync_playwright() as pw:
        edge=Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
        browser=os.environ.get('BROWSER_PATH') or (str(edge) if edge.exists() else None) or shutil.which('google-chrome') or pw.chromium.executable_path
        ctx=pw.chromium.launch_persistent_context(str(Path(temp)/'profile'),executable_path=browser,headless=True,
            args=[f'--disable-extensions-except={extension}',f'--load-extension={extension}',
                  '--host-resolver-rules=MAP www.reddit.com ~NOTFOUND'])
        embedded=[]
        chats=[]
        index_available=False
        def api(route):
            path=route.request.url.split('/api/')[-1]
            headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS'}
            if route.request.method=='OPTIONS':route.fulfill(status=204,headers=headers);return
            if path=='tags':
                models=[{'name':model+':latest'}]
                if index_available:
                    models.append({'name':'nomic-embed-text:latest'})
                body={'models':models}
            elif path=='embed':
                assert index_available, 'Drafting without saved answers should work without the embedding model'
                inputs=route.request.post_data_json['input']
                inputs=inputs if isinstance(inputs,list) else [inputs]
                embedded.extend(inputs)
                body={'embeddings':[[1,0,0] if 'astronom' in x.lower() or 'stars' in x.lower() else [0,1,0] for x in inputs]}
            elif path=='chat':
                chats.append(route.request.post_data_json)
                body={'message':{'content':' '.join(['This is a private example reply based on the notes you provided.']*4)}}
            else:route.fulfill(status=404,headers=headers);return
            route.fulfill(status=200,content_type='application/json',headers=headers,body=json.dumps(body))
        ctx.route('http://127.0.0.1:11434/**',api)
        try:
            page=ctx.new_page()
            page.set_default_timeout(20000)
            page.on('dialog',lambda dialog:dialog.accept())
            page.goto(f'chrome-extension://{extension_id}/studio.html',wait_until='domcontentloaded')
            expect(page.locator('#service-status')).to_contain_text('ready')
            expect(page.locator('#reference-short')).to_have_text('Optional reference')
            page.locator('#test-title').fill('What makes a good neighbor?')
            page.locator('#test-generate').click()
            expect(page.locator('#result-card')).to_be_visible()
            expect(page.locator('#used-notes')).to_contain_text('Drafted from the post')
            assert len(chats)==1 and not embedded

            page.locator('[data-panel="reference"]').click()
            page.locator('#reference-editor').fill('Unfinished notes belong in the editor.')
            page.locator('[data-panel="test"]').click()
            page.locator('#test-generate').click()
            expect(page.locator('#test-generate')).to_be_enabled()
            assert len(chats)==2 and not embedded
            assert 'Unfinished notes' not in chats[-1]['messages'][0]['content']
            index_available=True

            page.evaluate("""async()=>{
              const {openStore}=await import('./storage.mjs');const store=await openStore();
              await store.set('postingQueue',{ids:[],activeId:null,nextAt:0,paused:'fixture pause'});
              await store.saveDraft({id:'fixture',status:'rejected',title:'Preserved sample',reply:'Keep this draft',updated:1});
            }""")
            page.locator('[data-panel="reference"]').click()
            page.locator('#question-input').fill('What do I enjoy doing with my family?')
            page.locator('#answer-input').fill('I enjoy astronomy and watching the stars with my father.')
            expect(page.locator('#question-form-status')).to_contain_text('Unfinished question saved locally')
            page.reload(wait_until='domcontentloaded')
            page.locator('[data-panel="reference"]').click()
            assert 'astronomy' in page.locator('#answer-input').input_value(), 'unfinished answer was lost on reload'
            page.locator('#question-save').click()
            expect(page.locator('#question-count')).to_have_text('1 saved')
            expect(page.locator('#question-list')).to_contain_text('watching the stars')
            page.reload(wait_until='domcontentloaded')
            page.locator('[data-panel="reference"]').click()
            expect(page.locator('#question-count')).to_have_text('1 saved')
            assert not page.locator('#question-input').input_value(), 'saved form was restored as an unfinished draft'

            print('Checking questions-only reply and cached embeddings...',flush=True)
            page.locator('[data-panel="test"]').click()
            page.locator('#test-title').fill('Do you enjoy astronomy?')
            page.locator('#test-body').fill('What do you like about the stars?')
            page.locator('#test-generate').click()
            expect(page.locator('#result-card')).to_be_visible()
            expect(page.locator('#used-notes')).to_contain_text('watching the stars')
            assert 'What do I enjoy doing with my family?' in chats[-1]['messages'][0]['content']
            doc_count=sum(x.startswith('search_document:') for x in embedded)
            page.locator('#test-generate').click()
            expect(page.locator('#test-progress')).to_have_text('')
            assert sum(x.startswith('search_document:') for x in embedded)==doc_count, 'unchanged question was embedded twice'

            print('Checking edit, deletion, and backup import...',flush=True)
            page.locator('[data-panel="reference"]').click()
            page.get_by_role('button',name='Edit question: What do I enjoy doing with my family?').click()
            page.locator('#answer-input').fill('I love looking at the stars with my father and sharing what we learn.')
            page.locator('#question-save').click()
            expect(page.locator('#question-list')).to_contain_text('sharing what we learn')
            with page.expect_download() as downloaded:
                page.locator('#questions-export').click()
            backup=Path(temp)/'backup.json'
            downloaded.value.save_as(str(backup))
            assert json.loads(backup.read_text(encoding='utf-8'))['questions'][0]['answer'].startswith('I love')
            page.get_by_role('button',name='Delete question: What do I enjoy doing with my family?').click()
            expect(page.locator('#question-count')).to_have_text('0 saved')
            page.locator('#questions-file').set_input_files(str(backup))
            expect(page.locator('#question-count')).to_have_text('1 saved')
            page.locator('#questions-file').set_input_files(str(backup))
            expect(page.locator('#notice')).to_contain_text('already saved')
            expect(page.locator('#question-count')).to_have_text('1 saved')

            print('Checking questions with a longer existing reference...',flush=True)
            page.locator('#reference-editor').fill('# About me\nI prefer friendly, direct language.\n'+'Unrelated ordinary background. '*400)
            page.locator('#save-reference').click()
            expect(page.locator('#notice')).to_contain_text('indexed and ready',timeout=60000)
            page.locator('[data-panel="test"]').click()
            page.locator('#context-chars').evaluate("el=>{el.value='2000';el.dispatchEvent(new Event('input',{bubbles:true}));}")
            page.locator('#test-title').fill('What do you enjoy about astronomy?')
            page.locator('#test-body').fill('Tell me about looking at the stars.')
            old_count=len(chats)
            page.locator('#test-generate').click()
            expect(page.locator('#test-progress')).to_have_text('')
            assert len(chats)==old_count+1
            assert 'sharing what we learn' in chats[-1]['messages'][0]['content'], 'relevant Q&A was not retrieved with long notes'
            expect(page.locator('#used-notes')).to_contain_text('sharing what we learn')
            state=page.evaluate("""async()=>{
              const {openStore}=await import('./storage.mjs');const s=await openStore();
              return {queue:await s.get('postingQueue'),draft:await s.draft('fixture'),profile:await s.get('profile')};
            }""")
            assert state['queue']['paused']=='fixture pause'
            assert state['draft']['reply']=='Keep this draft'
            assert state['profile']['chars']>10000

            print('Checking desktop and mobile layout...',flush=True)
            page.locator('[data-panel="reference"]').click()
            page.set_viewport_size({'width':1440,'height':1000})
            page.screenshot(path=str(Path(temp)/'questions-desktop.png'),full_page=True)
            page.set_viewport_size({'width':375,'height':850})
            assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'), 'mobile page overflows horizontally'
            page.screenshot(path=str(Path(temp)/'questions-mobile.png'),full_page=True)
            print('Questions browser checks passed.',flush=True)
        finally:
            ctx.close()
