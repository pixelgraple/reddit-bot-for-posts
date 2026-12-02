export const COMMENT_STYLE_KEY = 'redditCommentStyle';
export const COMMENT_SAMPLE_LIMIT = 50;

const STYLE_TRAITS = {
  shortSentences: 'Use short sentences and plain wording.',
  singleParagraph: 'Favor one compact paragraph when it fits.',
  lowercase: 'Starting a comment in lowercase is typical. Keep proper names and code accurate.',
  casual: 'Use natural contractions and conversational wording.',
  direct: 'Get to a practical point or specific opinion early.',
  questions: 'A brief question is natural when it advances the discussion.',
  fewQuestions: 'Usually close with a statement.',
  emoji: 'An occasional emoji fits the style.',
  fewEmoji: 'Emoji are rare in this style.',
  markdown: 'Use light Markdown when it improves readability.',
};

const words = text => text.match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu) || [];
const matchText = text => String(text || '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
const accountKey = account => String(account || '').trim().replace(/^\/?u\//i, '').toLowerCase();
const possiblySubmitted = new Set(['posted', 'submitting', 'uncertain']);

export function manualCommentFilter(drafts, account) {
  const submittedPosts = new Set();
  const knownReplies = new Map();
  for (const draft of drafts) {
    const postId = String(draft?.postId || '').toLowerCase();
    if (!postId) continue;
    if (possiblySubmitted.has(draft.status) && (!draft.postingAccount || accountKey(draft.postingAccount) === accountKey(account))) {
      submittedPosts.add(postId);
    }
    const versions = knownReplies.get(postId) || new Set();
    for (const reply of [draft.reply, draft.generatedReply]) {
      if (matchText(reply)) versions.add(matchText(reply));
    }
    knownReplies.set(postId, versions);
  }
  return comment => {
    const body = String(comment.body || '').trim();
    const original = body.replace(/^\s*>.*$/gm, '').replace(/https?:\/\/\S+/gi, '').trim();
    return body && !/^\[(?:deleted|removed)\]$/i.test(body) && words(original).some(word => /\p{L}/u.test(word))
      && !submittedPosts.has(comment.postId) && !knownReplies.get(comment.postId)?.has(matchText(body));
  };
}

function median(values) {
  const sorted = [...values].sort((a,b) => a-b);
  return Math.round((sorted[Math.floor((sorted.length-1)/2)] + sorted[Math.floor(sorted.length/2)])/2);
}

export function learnCommentStyle(comments, account, now = Date.now()) {
  const bodies = comments.slice(0, COMMENT_SAMPLE_LIMIT).map(comment => String(comment.body).replace(/^\s*>.*$/gm, '')
    .replace(/https?:\/\/\S+/gi, '').trim());
  if (!bodies.length) return null;
  const totals = bodies.map(body => words(body).length);
  const frequency = pattern => bodies.filter(body => pattern.test(body)).length/bodies.length;
  const firstLetters = bodies.map(body => body.match(/\p{L}/u)?.[0]).filter(Boolean);
  const lowercase = firstLetters.filter(letter => letter.toLowerCase() === letter && letter.toUpperCase() !== letter).length;
  const sentenceSizes = bodies.map((body,index) => totals[index]/Math.max(1,body.split(/[.!?]+(?:\s|$)|\n+/).filter(part => part.trim()).length));
  const questionRate = frequency(/\?/);
  const emojiRate = frequency(/\p{Extended_Pictographic}/u);
  const traits = [
    median(sentenceSizes)<=14 && 'shortSentences',
    frequency(/\n\s*\n/)<0.35 && 'singleParagraph',
    lowercase>=bodies.length*0.55 && 'lowercase',
    frequency(/\b[\p{L}]+['’](?:m|s|d|ll|ve|re|t)\b|\b(?:lol|imo|tbh|idk|gonna|kinda|yeah|yep)\b/iu)>=0.25 && 'casual',
    frequency(/^(?:i['’]d\b|try\b|yeah\b|yep\b|it['’]s\b|you can\b|just\b|use\b|i think\b)/i)>=0.3 && 'direct',
    questionRate>=0.3 ? 'questions' : 'fewQuestions',
    emojiRate>=0.15 ? 'emoji' : 'fewEmoji',
    frequency(/^\s*[-*] |^\s*\d+\. |\x60|(?:\*\*[^*]+\*\*)/m)>=0.25 && 'markdown',
  ].filter(Boolean);
  return {account, count:bodies.length, medianWords:median(totals), traits, learnedAt:now};
}

export function learnedStyleRules(style) {
  return [...new Set(Array.isArray(style?.traits) ? style.traits : [])]
    .filter(trait => Object.hasOwn(STYLE_TRAITS,trait)).map(trait => STYLE_TRAITS[trait]);
}

export function threadWritingStyle(excerpts) {
  const bodies=excerpts.map(text=>text.replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/g,'')
    .replace(/^\s*>.*$/gm,'').replace(/https?:\/\/\S+/gi,'').trim()).filter(text=>words(text).length>=2);
  if(!bodies.length)return null;
  const counts=bodies.map(text=>words(text).length);
  const sentences=bodies.map(text=>Math.max(1,text.split(/[.!?]+(?:\s|$)|\n+/).filter(s=>s.trim()).length));
  const sentenceWords=median(counts.map((count,i)=>count/sentences[i]));
  const paragraphs=median(bodies.map(text=>text.split(/\n\s*\n/).length));
  const casual=bodies.filter(text=>/\b(?:[\p{L}]+['’](?:m|s|d|ll|ve|re|t)|lol|tbh|idk|yeah|yep|gonna|kinda)\b/iu.test(text)).length>=bodies.length/2;
  const often=pattern=>bodies.length>=3 && bodies.filter(text=>pattern.test(text)).length>=Math.ceil(bodies.length/2);
  const spelling=[
    often(/^[\s"'“‘(]*[a-z]/u) ? 'Lowercase openings are common.' : '',
    often(/\b(?:dont|didnt|cant|isnt|wont|youre|thats|ive|idk|tbh)\b/i) ? 'Short forms and dropped apostrophes are common here.' : '',
  ].filter(Boolean).join(' ');
  const guide=[
    sentenceWords<=11?'Use short clauses.':sentenceWords>=21?'Let related ideas share a sentence.':'Mix short and medium sentences.',
    paragraphs>=2?'Break distinct thoughts into small paragraphs.':'One paragraph is typical here.',
    median(sentences)===1?'Most thoughts fit in a single sentence.':'',
    casual?'Everyday contractions fit this thread.':'',
    counts.length>=3?`Typical reply length here is around ${median(counts)} words.`:'',
  ].filter(Boolean).join(' ');
  return {count:counts.length,medianWords:median(counts),guide,spelling};
}
