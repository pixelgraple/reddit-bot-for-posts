from pathlib import Path
import os
from tempfile import TemporaryDirectory
import json
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
extension = root / 'extension'
extension_id = (root / 'extension-id.txt').read_text().strip()
studio_url = f'chrome-extension://{extension_id}/studio.html'
base = 'https://www.reddit.com'
model = 'richardyoung/qwen3-4b-instruct-2507-abliterated'
wrong = 'Keep your moss moist and check that the soil is not drying out. It can be tricky to grow moss indoors and indirect light helps it stay healthy.'
right = 'MOSS-Image has me curious about your workflow. Are you using the base checkpoint or a fine-tune? It would be helpful to know which setup gave you the results you like.'
requests = []
community_calls = []


def reply(route, body):
    route.fulfill(status=200,content_type='application/json',body=json.dumps(body),
                  headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type'})


def ai(route):
    if route.request.method == 'OPTIONS':
        route.fulfill(status=204, headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type'})
    elif route.request.url.endswith('/api/tags'):
        reply(route,{'models':[{'name':model+':latest'},{'name':'nomic-embed-text:latest'}]})
    else:
        data = route.request.post_data_json
        assert route.request.url.endswith('/api/chat'), route.request.url
        requests.append(data['messages'])
        reply(route,{'message':{'content':wrong if len(requests)==1 else right}})


def comment(id, post, text):
    return {'kind':'t1','data':{'name':'t1_'+id,'link_id':'t3_'+post,'author':'ExampleWriter','body':text}}


def reddit(route):
    path = route.request.url.split('?',1)[0].removeprefix(base)
    if path == '/api/me.json':
        reply(route,{'kind':'t2','data':{'name':'ExampleWriter'}})
    elif path == '/user/ExampleWriter/comments.json':
        reply(route,{'data':{'children':[
            comment('one','old1',"lol i'd try a smaller batch first."),
            comment('two','old2','yeah that looks sharper to me.'),
            comment('three','old3','idk if that is supposed to happen.'),
            comment('four','posted','This was a My Voice submission.'),
            comment('five','drafted','This was the original My Voice draft.'),
        ],'after':None}})
    elif path.endswith('/about/rules.json'):
        community_calls.append(path)
        rules = [{'kind':'comment','short_name':'No AI-written comments'}] if '/BanExample/' in path else [
            {'kind':'all','short_name':'Be constructive','description':'Keep feedback civil.'},
            {'kind':'post','short_name':'Post-only rule'},
        ]
        reply(route,{'rules':rules})
    elif path.endswith('/about.json'):
        community_calls.append(path)
        reply(route,{'kind':'t5','data':{'display_name':path.split('/')[2],'public_description':'A community for AI-generated art and image generation workflows.'}})
    elif '/comments/moss1/' in path and path.endswith('/.json'):
        reply(route,[{'data':{'children':[{'kind':'t3','data':{
            'id':'moss1','subreddit':'StableDiffusion','title':'Moss is amazing!!','selftext':'',
            'is_gallery':True,'link_flair_text':'Showcase','locked':False,'created_utc':1900000000,
            'permalink':'/r/StableDiffusion/comments/moss1/moss_is_amazing/',
        }}]}}])
    else:
        route.fulfill(content_type='text/html',body='<shreddit-post post-title="Moss is amazing!!" permalink="/r/StableDiffusion/comments/moss1/moss_is_amazing/" created-timestamp="2026-11-25T00:00:00Z"></shreddit-post>')


with TemporaryDirectory(prefix='my-voice-community-',dir=root) as temp, sync_playwright() as pw:
    candidates = [
        Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'),
        Path('C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe'),
    ]
    browser = os.getenv('BROWSER_PATH') or next((str(path) for path in candidates if path.exists()), None)
    context = pw.chromium.launch_persistent_context(
        str(Path(temp)/'profile'),headless=True,
        executable_path=browser,
        args=[f'--disable-extensions-except={extension}',f'--load-extension={extension}',
              '--host-resolver-rules=MAP www.reddit.com ~NOTFOUND'],
    )
    try:
        context.route('http://127.0.0.1:11434/**', ai)
        context.route('https://www.reddit.com/**', reddit)
        source=context.new_page()
        source.goto(base+'/r/StableDiffusion/new/')
        page=context.new_page()
        page.goto(studio_url)
        source_id=page.evaluate("async()=>{const tabs=await chrome.tabs.query({url:'https://www.reddit.com/r/StableDiffusion/*'});return tabs[0].id}")
        page.goto(f'{studio_url}?source={source_id}')
        page.evaluate("""async()=>{const {openStore}=await import('./storage.mjs');const store=await openStore();
            await store.saveDraft({id:'test:posted',postId:'posted',status:'posted',postingAccount:'ExampleWriter',reply:'Originally submitted text.',updated:1});
            await store.saveDraft({id:'test:drafted',postId:'drafted',status:'draft',reply:'An edited draft.',generatedReply:'This was the original My Voice draft.',updated:2});}""")
        page.locator('[data-panel="reference"]').click()
        page.get_by_role('button',name='Learn from my Reddit comments').click()
        expect(page.locator('#comment-style-status')).to_contain_text('Learned from 3 comments',timeout=15000)
        style=page.evaluate("async()=>{const {openStore}=await import('./storage.mjs');return (await openStore()).get('redditCommentStyle')}")
        assert style['account']=='ExampleWriter' and 'lowercase' in style['traits']
        assert 'smaller batch' not in json.dumps(style)

        page.locator('[data-panel="test"]').click()
        page.locator('#test-title').fill('Moss is amazing!!')
        page.locator('#test-subreddit').fill('r/aiArt')
        page.get_by_role('button',name='Generate a reply').click()
        expect(page.locator('#test-output')).to_have_value(right,timeout=15000)
        assert len(requests)==2, 'The gardening draft should be rejected and replaced.'
        assert '/r/aiArt/about.json' in community_calls and '/r/aiArt/about/rules.json' in community_calls
        prompt=json.dumps(requests)
        assert 'Keep feedback civil' not in prompt and 'Post-only rule' not in prompt
        assert 'Community About' in prompt and 'Starting a comment in lowercase' in prompt
        assert 'smaller batch' not in prompt
        expect(page.locator('#used-notes')).to_contain_text('r/aiArt · About and 1 comment rule')

        page.locator('#test-subreddit').fill('BanExample')
        page.get_by_role('button',name='Generate a reply').click()
        expect(page.locator('#notice')).to_contain_text('prohibit AI-written',timeout=10000)
        assert len(requests)==2

        page.locator('[data-panel="batch"]').click()
        page.locator('#batch-limit').fill('1')
        page.locator('#scan-posts').click()
        expect(page.locator('#scan-status')).to_contain_text('Found 1 post')
        page.locator('#start-batch').click()
        expect(page.locator('textarea[aria-label="Reply to Moss is amazing!!"]')).to_have_value(right,timeout=15000)
        assert '/r/StableDiffusion/about/rules.json' in community_calls
        assert 'This is a gallery post' in json.dumps(requests[-1])
        print('Passed: style import, About and comment rules, MOSS retry, and normal batch drafting.')
    finally:
        context.close()
