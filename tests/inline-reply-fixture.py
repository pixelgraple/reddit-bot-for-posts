import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


root = Path(__file__).resolve().parents[1]
extension = root / 'extension'
reddit = 'https://www.reddit.com'
first_url = '/r/StableDiffusion/comments/abc123/first/'
second_url = '/r/StableDiffusion/comments/def456/second/'
replies = [
    'Start with a single locked room reference, then reuse the camera and depth cues for each image. Change the pose first and compare a few frames before rendering the whole set.',
    'I would make a short test sequence with one set image and a fixed depth map. Reframe that same room for each shot before testing larger camera moves or changing the subject.',
    'Try pinning the room composition before adding the subject. Keeping the walls, windows and furniture aligned through a short test can show whether the reference is strong enough to reuse.',
    'Keep a reference image of the empty room and compare each camera angle against it. That makes it easier to tell whether the room geometry or the direction of the lighting is drifting.',
    'Try keeping the room and lighting locked while changing one camera angle at a time. A short test sequence will show which camera settings are making the background drift between images.',
]
calls = []
comment_reads = []
progress_seen = []
thread_to_open_during_draft = None


def post(path, title, expanded=False):
    share = ('<rpl-dropdown slot="ssr-share-button"><button slot="trigger" type="button" aria-label="Share" aria-haspopup="menu"><span>Share</span></button></rpl-dropdown>'
             if expanded else '<shreddit-post-share-button slot="share-button"><button>Share</button></shreddit-post-share-button>')
    return f'''
    <shreddit-post permalink="{path}" post-title="{title}">
      {share}
      <div slot="text-body">The scene changes from one frame to the next.</div>
    </shreddit-post>'''


page_setup = '''
<script>
customElements.define('shreddit-post', class extends HTMLElement {
  constructor() {
    super();
    const slot = this.querySelector('rpl-dropdown') ? 'ssr-share-button' : 'share-button';
    this.attachShadow({mode:'open'}).innerHTML =
      '<slot name="text-body"></slot><div class="actions"><slot name="'+slot+'"></slot></div>';
  }
});
window.submitClicks = 0;
window.progressDuringPaste = [];
document.querySelector('#native-comment')?.addEventListener('click', () => window.submitClicks++);
document.querySelector('#draft')?.addEventListener('paste', event => {
  event.preventDefault();
  window.progressDuringPaste.push(Boolean(document.querySelector('[data-my-voice-progress]')));
  // Reddit's rich editor can append a synthetic paste despite a DOM selection.
  event.currentTarget.textContent += event.clipboardData.getData('text/plain');
});
document.querySelector('#prompt')?.addEventListener('pointerdown', event => {
  event.currentTarget.hidden = true;
  document.querySelector('shreddit-composer').hidden = false;
});
const overlay=document.querySelector('#save-draft');
const discardRoot=overlay?.attachShadow({mode:'open'});
if(discardRoot) discardRoot.innerHTML='<rpl-modal-card><h2 slot="title">Save Draft?</h2><p>Save this comment as a draft and come back to finish it.</p><button id="discard" type="button">Discard</button></rpl-modal-card>';
document.querySelector('#cancel')?.addEventListener('click', () => {overlay.hidden=false;});
discardRoot?.querySelector('#discard').addEventListener('click', () => {
  document.querySelector('#draft').textContent='';
  document.querySelector('shreddit-composer').hidden=true;
  document.querySelector('#prompt').hidden=false;
  overlay.hidden=true;
});
</script>'''


def respond_json(route, data):
    route.fulfill(status=200, content_type='application/json', body=json.dumps(data),
                  headers={'Access-Control-Allow-Origin': '*'})


def respond_reddit(route):
    path = route.request.url.split('?', 1)[0].removeprefix(reddit)
    if path.endswith('/about/rules.json'):
        return respond_json(route, {'rules': [{'kind': 'comment', 'short_name': 'Be constructive'}]})
    if path.endswith('/about.json'):
        return respond_json(route, {'kind': 't5', 'data': {'display_name': 'StableDiffusion'}})
    if path == '/r/StableDiffusion/comments/abc123/.json':
        params = parse_qs(urlsplit(route.request.url).query)
        assert params['sort'] == ['top'] and params['depth'] == ['1']
        comment_reads.append(params)
        if len(comment_reads) == 2:
            return route.fulfill(status=429, body='Use the comments already displayed in the test post.')
        top = 't3_abc123'
        entries = [
            {'kind': 't1', 'data': {'parent_id': top, 'stickied': True, 'body': 'Pinned moderator notice'}},
            {'kind': 't1', 'data': {'parent_id': top, 'body': '[removed]'}},
            {'kind': 't1', 'data': {'parent_id': 't1_parent', 'body': 'Nested API reply'}},
        ] + [
            {'kind': 't1', 'data': {'parent_id': top, 'body': f'ranked-context-{i:02}'}}
            for i in range(1, 12)
        ]
        return respond_json(route, [
            {'data': {'children': [{'kind': 't3', 'data': {'id': 'abc123', 'subreddit': 'StableDiffusion'}}]}},
            {'data': {'children': entries}},
        ])
    if path == '/':
        body = post(first_url, 'How can ComfyUI keep a room consistent?') + post(second_url, 'A separate SDXL question')
    elif path == first_url:
        body = post(first_url, 'How can ComfyUI keep a room consistent?', expanded=True) + '''
        <shreddit-comment parentid="t3_abc123">
          <div slot="comment">Rendered backup context</div>
          <shreddit-comment parentid="t1_parent"><div slot="comment">Nested visible reply</div></shreddit-comment>
          <shreddit-comment-composer>
          <textarea id="nested" placeholder="Write a comment"></textarea>
        </shreddit-comment-composer></shreddit-comment>
        <comment-composer-host>
          <button id="prompt" type="button">Join the conversation</button>
          <shreddit-composer hidden>
            <div contenteditable="true" id="draft" role="textbox" style="min-height:25px"></div>
            <button id="cancel" type="button">Cancel</button>
            <button id="native-comment" type="submit" slot="submit-button">Comment</button>
          </shreddit-composer>
        </comment-composer-host>
        <div id="save-draft" class="rpl-dialog" hidden></div>'''
    else:
        return route.fulfill(status=404, body='Unknown synthetic route')
    route.fulfill(content_type='text/html', body=f'<!doctype html><html><body>{body}{page_setup}</body></html>')


def respond_ai(route):
    assert route.request.url.endswith('/api/chat'), route.request.url
    calls.append(route.request.post_data_json)
    assert calls[-1]['stream'] is True
    page.wait_for_timeout(150)
    progress_seen.append(progress_text(cdp.send('DOM.getDocument', {'depth': -1, 'pierce': True})['root']))
    if thread_to_open_during_draft:
        open_thread_in_place(*thread_to_open_during_draft)
    reply = replies[len(calls)-1]
    parts = [
        {'message': {'thinking': 'Mock private reasoning'}, 'done': False},
        {'message': {'content': reply[:42]}, 'done': False},
        {'message': {'content': reply[42:]}, 'done': True},
    ]
    route.fulfill(status=200, content_type='application/x-ndjson',
                  body='\n'.join(json.dumps(part) for part in parts))


def progress_text(node, inside=False):
    attrs = node.get('attributes', [])[::2]
    inside = inside or 'data-my-voice-progress' in attrs
    text = [node.get('nodeValue', '')] if inside and node['nodeType'] == 3 else []
    for child in node.get('children', []) + node.get('shadowRoots', []):
        text.extend(progress_text(child, inside))
    return text


def open_thread_in_place(path, title):
    thread = post(path, title, expanded=True) + '''
        <comment-composer-host><textarea id="draft"></textarea>
          <button type="submit" id="native-comment">Comment</button>
        </comment-composer-host>'''
    page.evaluate('''([path, html]) => {
      history.pushState({}, '', path);
      document.querySelectorAll('shreddit-post,comment-composer-host').forEach(node => node.remove());
      document.body.insertAdjacentHTML('afterbegin', html);
      document.querySelector('#native-comment').addEventListener('click', () => window.submitClicks++);
    }''', [path, thread])


with TemporaryDirectory(prefix='my-voice-inline-', dir=root) as temp, sync_playwright() as playwright:
    candidates = [
        Path("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"),
        Path("C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe"),
    ]
    browser = os.getenv('BROWSER_PATH') or next((str(p) for p in candidates if p.exists()), None)
    context = playwright.chromium.launch_persistent_context(
        str(Path(temp) / 'profile'), headless=True, executable_path=browser,
        args=[f'--disable-extensions-except={extension}', f'--load-extension={extension}',
              '--host-resolver-rules=MAP www.reddit.com ~NOTFOUND'],
    )
    try:
        context.route(reddit+'/**', respond_reddit)
        context.route('http://127.0.0.1:11434/**', respond_ai)
        page = context.pages[0]
        cdp = context.new_cdp_session(page)
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('console', lambda message: errors.append(message.text) if message.type == 'error' else None)
        page.goto(reddit+'/')
        buttons = page.get_by_role('button', name='Make post', exact=True)
        try:
            expect(buttons).to_have_count(2)
        except AssertionError:
            print('Workers:', [w.url for w in context.service_workers], 'Errors:', errors)
            print('Post shell:', page.locator('shreddit-post').first.evaluate(
                "post=>({light:post.outerHTML,shadow:post.shadowRoot?.innerHTML,slot:!!post.firstElementChild.assignedSlot})"
            ))
            raise
        assert page.locator('shreddit-post').first.evaluate(
            "post=>post.shadowRoot.querySelector('slot[name=share-button]').nextElementSibling.firstElementChild.textContent"
        ) == 'Make post'
        assert not calls
        # A page script cannot start generation with a synthetic click.
        buttons.first.evaluate('button => button.click()')
        assert page.url == reddit+'/'
        buttons.first.click()
        expect(page).to_have_url(reddit+first_url)
        editor = page.locator('#draft')
        expect(editor).to_have_text(replies[0], timeout=20000)
        expect(page.get_by_role('button', name='Try again', exact=True)).to_be_visible()
        assert page.locator('shreddit-post').evaluate(
            """post=>{const share=post.querySelector('rpl-dropdown'),button=share.nextElementSibling;
                return share.assignedSlot===button.assignedSlot && button.firstElementChild.textContent==='Try again';
            }"""
        )
        assert len(context.pages) == 1 and len(calls) == 1
        first_prompt = json.dumps(calls[0])
        assert 'keep a room consistent' in first_prompt and 'separate SDXL question' not in first_prompt
        assert 'specific take on a choice' in first_prompt and 'Be constructive' not in first_prompt
        assert 'How can ComfyUI keep a room consistent?' in progress_seen[0]
        assert '10 top comments selected' in progress_seen[0]
        assert 'ranked-context-01' in progress_seen[0]
        assert 'Prompt ready. Waiting for the local model…' in progress_seen[0]
        assert all(f'ranked-context-{i:02}' in first_prompt for i in range(1, 11))
        assert not any(excluded in first_prompt for excluded in ('ranked-context-11', 'Nested API reply',
                                                             '[removed]', 'Pinned moderator notice',
                                                             'Rendered backup context'))
        expect(page.get_by_role('button', name='Try again')).to_have_attribute('title', 'Used 10 thread comments')
        page.get_by_role('button', name='Try again', exact=True).click()
        expect(editor).to_have_text(replies[1], timeout=15000)
        assert len(calls) == 2 and replies[0] in json.dumps(calls[1])
        fallback_prompt = json.dumps(calls[1])
        assert 'Rendered backup context' in fallback_prompt and 'Nested visible reply' not in fallback_prompt
        expect(page.get_by_role('button', name='Try again')).to_have_attribute('title', 'Used 1 thread comment')
        assert 'Rendered backup context' in progress_seen[1]
        expect(page.locator('[data-my-voice-progress]')).to_have_count(0)
        assert page.evaluate('window.progressDuringPaste') == [False, False]
        editor.fill('My own edit should stay.')
        page.get_by_role('button', name='Try again', exact=True).click()
        expect(page.get_by_role('status')).to_have_text('Clear your edited comment before making a new draft.')
        expect(editor).to_have_text('My own edit should stay.')
        assert len(calls) == 2
        assert page.evaluate('window.submitClicks') == 0
        assert page.locator('#nested').input_value() == ''

        # Reload the extension while a Reddit document and its unsent comment
        # are still open. The old wrapper can still be held by the old script.
        page.evaluate("""() => {
          const wrap=document.querySelector('[data-my-voice-inline]');
          window.beforeMyVoiceReload={wrap,button:wrap.firstElementChild};
          const popup=document.createElement('div');
          popup.dataset.myVoiceProgress='';
          document.body.append(popup);
        }""")
        manager = context.new_page()
        manager.goto('chrome://extensions/')
        developer_mode = manager.locator('#devMode')
        if developer_mode.get_attribute('aria-checked') != 'true':
            developer_mode.click()
        manager.locator('#dev-reload-button').click()
        expect(manager.get_by_role('alert')).to_have_text('Reloaded')
        manager.close()
        expect(page.get_by_role('button', name='Make post', exact=True)).to_be_visible(timeout=12000)
        assert page.evaluate("""() => {
          const old=window.beforeMyVoiceReload;
          return old && old.wrap===document.querySelector('[data-my-voice-inline]') && !old.button.isConnected;
        }""")
        expect(page.locator('[data-my-voice-inline]')).to_have_count(1)
        expect(page.locator('[data-my-voice-progress]')).to_have_count(0)
        expect(editor).to_have_text('My own edit should stay.')
        assert len(calls) == 2
        editor.fill('')
        page.get_by_role('button', name='Make post', exact=True).click()
        expect(editor).to_have_text(replies[2], timeout=15000)
        assert len(calls) == 3 and page.evaluate('window.submitClicks') == 0

        # Reddit can replace the feed with a thread without reloading the document.
        page.goto(reddit+'/')
        expect(page.get_by_role('button', name='Make post', exact=True)).to_have_count(2)
        open_thread_in_place(first_url, 'How can ComfyUI keep a room consistent?')
        expect(page).to_have_url(reddit+first_url)
        page.get_by_role('button', name='Make post', exact=True).click()
        expect(page.locator('#draft')).to_have_value(replies[3], timeout=10000)
        assert len(calls) == 4 and 'keep a room consistent' in json.dumps(calls[3])

        # A result for the first thread must never fill the second thread's editor.
        thread_to_open_during_draft = (second_url, 'A separate SDXL question')
        retry = page.get_by_role('button', name='Try again', exact=True)
        retry.evaluate('button => { window.oldDraftButton = button; }')
        retry.click()
        expect(page).to_have_url(reddit+second_url)
        page.wait_for_function('!window.oldDraftButton.disabled')
        expect(page.locator('#draft')).to_have_value('')
        expect(page.locator('[data-my-voice-progress]')).to_have_count(0)
        assert len(calls) == 5 and page.evaluate('window.submitClicks') == 0
        print('Inline drafting, popup cleanup, same-document navigation, and extension reload passed.')
    finally:
        context.close()
