import {wordCount} from './core.mjs';

// Only the completed and validated result is returned to the caller for saving.
export function liveDraft(output, count, status) {
  let text = '';
  function reset() {
    text = '';
    output.value = '';
    count.textContent = '0 words';
  }
  reset();
  status.textContent = 'Preparing the reply…';
  return event => {
    switch (event.stage) {
      case 'assembling':
        status.textContent = 'Preparing the reply…';
        break;
      case 'generating':
        status.textContent = 'Waiting for the first words…';
        break;
      case 'queue':
        status.textContent = 'Public queue · slot ' + event.position +
          (event.etaSeconds == null ? ' · estimating wait' : ' · about ' + event.etaSeconds + ' s to start');
        break;
      case 'revising':
        reset();
        status.textContent = 'Revising the draft…';
        break;
      case 'checking':
        status.textContent = 'Checking the draft…';
        break;
      case 'text': {
        if (!event.text) break;
        if (!text) status.textContent = 'Writing…';
        const top = output.scrollTop;
        const follow = top + output.clientHeight >= output.scrollHeight - 12;
        text += event.text;
        output.value = text;
        output.scrollTop = follow ? output.scrollHeight : top;
        const words = wordCount(text);
        count.textContent = words + (words === 1 ? ' word' : ' words');
        break;
      }
    }
  };
}
