import json
import os
import re
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright


root = Path(__file__).resolve().parents[1]
extension = root / 'extension'
extension_id = (root / 'extension-id.txt').read_text().strip()
model = 'richardyoung/qwen3-4b-instruct-2507-abliterated'
sample = """# How I write

I like a conversational tone and short paragraphs. When someone is learning something new, I start with a concrete example they can try.

- Use everyday words.
- Give a specific example when it helps.
- Ask a follow-up question if a detail would change the answer.

# Giving advice

I usually start with the easiest thing to check. If that step does not answer the question, I explain what I would look at next and why.

# Topics I know

I like talking about weekend projects, small gardens, and recipes that can be made in one pan.

# When I am unsure

If I am guessing, say what I am basing the guess on and what would make me change my mind.

# Phrases I use

“I'd start by checking the simplest thing first.” “What have you tried so far?”
"""
answers = [
    {'id': 'advice', 'question': 'How do I give someone advice?',
     'answer': 'I start by asking what they have tried. Then I offer one suggestion they can act on, with enough detail to get going.'},
    {'id': 'opinion', 'question': 'How do I disagree respectfully?',
     'answer': 'I explain what I see differently and why. If we mostly agree, I say where we agree.'},
    {'id': 'technical', 'question': 'What do I do when a fix fails?',
     'answer': 'I check what changed, gather one more piece of evidence, and pick the easiest thing to rule out.'},
]


def capture(page, path):
    page.mouse.move(2, 2)
    page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    page.screenshot(path=path, animations='disabled')


def check_reference(context, screenshots):
    model_calls = []
    index_available = True

    def reply_with_model_data(route):
        path = route.request.url.rsplit('/', 1)[-1]
        if path == 'tags':
            return route.fulfill(json={'models': [{'name': name} for name in
                                [model + ':latest', 'nomic-embed-text:latest', 'fixture-model:latest']]})
        assert path == 'embed', f'Unexpected model request {path}'
        model_calls.extend(route.request.post_data_json['input'])
        if not index_available:
            return route.fulfill(status=503, json={'error': 'Embedding service is offline.'})
        route.fulfill(json={'embeddings': [[1, 0, 0]] * len(route.request.post_data_json['input'])})

    context.route(re.compile(r'^https?://'), lambda route: route.abort())
    context.route('http://127.0.0.1:11434/**', reply_with_model_data)
    page = context.pages[0]
    url = f'chrome-extension://{extension_id}/studio.html'
    page_errors = []
    page.on('pageerror', lambda error: page_errors.append(str(error)))
    element = page.locator
    page.goto(url)
    expect(element('#service-status')).to_have_text('Local AI ready')
    expect(element('#add-reference-notes')).to_be_visible()
    expect(element('#export-reference')).to_be_disabled()

    # Populate the installed profile's existing storage format with fictional data.
    page.evaluate("""async ({text, answers}) => {
      const {openStore} = await import('./storage.mjs');
      const {importReference} = await import('./engine.mjs');
      const db = await openStore();
      const {hash} = await importReference(db, text, {name: 'my-voice-notes.md'});
      const chunks = await db.referenceChunks(hash);
      await db.saveChunks(chunks.map(chunk => ({...chunk, vector: [1,0,0]})));
      await db.set('questionAnswers', answers);
      await db.set('writingSettings', {targetWords: 70, creativity: 0.45});
    }""", {'text': sample, 'answers': answers})
    page.reload()
    expect(element('#reference-name')).to_have_text('my-voice-notes.md')
    expect(element('#reading-title')).to_have_text('How I write')
    expect(element('#reference-outline button')).to_have_count(5)
    expect(element('#reference-text li')).to_have_count(3)
    expect(element('#index-label')).to_have_text('5 indexed passages')
    assert not model_calls, 'Opening saved notes should only use the existing embeddings'
    if screenshots:
        capture(page, screenshots / 'reference.png')
    element('#reference-outline').get_by_role('button', name='Giving advice').click()
    expect(element('#reading-title')).to_have_text('Giving advice')
    expect(element('#reference-text')).to_contain_text('the easiest thing to check')

    element('[data-view=questions]').click()
    expect(element('#question-list details')).to_have_count(3)
    expect(element('#question-list')).to_contain_text(answers[0]['answer'])
    if screenshots:
        capture(page, screenshots / 'questions.png')
    element('#question-input').fill('What makes a good example?')
    element('#answer-input').fill('Use one realistic case with enough detail to apply it.')
    expect(element('#question-form-status')).to_contain_text('saved locally')
    page.reload()
    expect(element('#answer-input')).to_have_value('Use one realistic case with enough detail to apply it.')
    element('#question-save').click()
    expect(element('#question-list details')).to_have_count(4)
    card = element('details').filter(has_text='What makes a good example?')
    card.locator('summary').click()
    card.get_by_role('button', name=re.compile('Edit question')).click()
    expect(element('#question-form-title')).to_have_text('Edit an answer')
    element('#answer-input').fill('Give an example with an outcome the reader can check.')
    element('#question-save').click()
    expect(card).to_contain_text('outcome the reader can check')
    with page.expect_download() as answer_backup:
        element('#questions-export').click()
    answer_path = answer_backup.value.path()
    data = json.loads(answer_path.read_text(encoding='utf-8'))
    assert data['format'] == 'my-voice-questions' and len(data['questions']) == 4
    element('#questions-file').set_input_files(str(answer_path))
    expect(element('#notice')).to_have_text('Those questions are already saved.')

    element('[data-view=style]').click()
    expect(element('#target-words')).to_have_value('70')
    element('#target-words').fill('130')
    element('.advanced > summary').click()
    element('#model').fill('fixture-model')
    element('#save-settings').click()
    expect(element('#notice')).to_have_text('Writing settings saved on this computer.')
    page.reload()
    expect(element('#target-words')).to_have_value('130')
    expect(element('#model')).to_have_value('fixture-model')

    element('[data-view=notes]').click()
    element('#edit-reference').click()
    new_text = sample + '\n# Friendly replies\nUse plain language.\n'
    element('#reference-editor').fill(new_text)
    expect(element('#editor-status')).to_contain_text('Edits kept in this browser')
    page.reload()
    expect(element('#reference-count')).to_contain_text('Unsaved edits')
    element('#edit-reference').click()
    expect(element('#reference-editor')).to_have_value(new_text)
    index_available = False
    element('#save-reference').click()
    expect(element('#notice')).to_contain_text('Your notes are saved. The search index could not finish.')
    expect(element('#reference-count')).not_to_contain_text('Unsaved edits')
    index_available = True
    element('#resume-index').click()
    expect(element('#index-label')).to_have_text('6 indexed passages')
    assert any('Friendly replies' in entry for entry in model_calls)
    with page.expect_download() as note_backup:
        element('#export-reference').click()
    assert note_backup.value.path().read_text(encoding='utf-8') == new_text

    imported = '# New notes\n\n' + ('Read this line carefully.\n\n' * 1000) + '<script>globalThis.ran = true</script>'
    element('#fallback-file').set_input_files({
        'name': 'test-notes.md', 'mimeType': 'text/markdown', 'buffer': imported.encode()
    })
    expect(element('#notice')).to_have_text('Your reference is indexed and ready.')
    element('#read-reference').click()
    expect(element('#reading-title')).to_have_text('New notes')
    expect(element('#read-more')).to_be_visible()
    element('#read-more').click()
    expect(element('#read-more')).to_be_hidden()
    expect(element('#reference-text')).to_contain_text('<script>globalThis.ran = true</script>')
    assert not page.evaluate('Boolean(globalThis.ran)')

    page.set_viewport_size({'width': 390, 'height': 820})
    for name in ['questions', 'style', 'notes']:
        element(f'[data-view={name}]').click()
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), name
    assert not page_errors, page_errors


if __name__ == '__main__':
    output = os.getenv('REFERENCE_SCREENSHOTS')
    screenshots = Path(output) if output else None
    with TemporaryDirectory(prefix='my-voice-reference-', dir=root) as temp, sync_playwright() as playwright:
        browser = os.getenv('BROWSER_PATH')
        context = playwright.chromium.launch_persistent_context(
            str(Path(temp) / 'profile'), executable_path=browser, headless=True,
            viewport={'width': 1320, 'height': 830},
            args=[f'--disable-extensions-except={extension}', f'--load-extension={extension}'],
        )
        try:
            check_reference(context, screenshots)
        finally:
            context.close()
    print('My Voice reference checks passed.')
