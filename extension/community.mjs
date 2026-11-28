export function subredditName(value) {
  const name = String(value ?? '').trim().replace(/^\/?r\//i, '').replace(/\/$/, '');
  return /^[A-Za-z0-9_]{2,21}$/.test(name) ? name : '';
}

function cleanText(value, limit) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim().slice(0,limit) : '';
}

export function commentRules(items) {
  if (!Array.isArray(items)) return null;
  return items.filter(rule => rule && !['post','link'].includes(rule.kind))
    .map(rule => ({
      name:cleanText(rule.short_name ?? rule.name,140),
      description:cleanText(rule.description,700),
    }))
    .filter(rule => rule.name || rule.description).slice(0,20);
}

function ruleText(rule) {
  return [rule.name,rule.description].filter(Boolean).join('. ');
}

export function commentRulesText(rules, limit = 5500) {
  return (rules || []).map((rule,index) => (index+1)+'. '+ruleText(rule)).join('\n').slice(0,limit);
}

export function blocksAiComments(rules) {
  const automation = '(?:ai|llm|bot)[ -]?(?:generated|written|assisted)|(?:automated|bot[ -]generated)';
  const objects = '(?:comments?|repl(?:y|ies))';
  const forbidden = new RegExp('\\b(?:no|do not post|don.t post|ban on) (?:'+automation+') '+objects+'\\b|\\b(?:'+automation+') '+objects+' (?:are|is) (?:not allowed|prohibited|forbidden|banned)\\b','i');
  return (rules || []).some(rule => {
    const text = ruleText(rule).replace(/[\u2010-\u2015]/g,'-').replace(/\s+/g,' ');
    return forbidden.test(text)
      || /\b(?:comments|replies) must be (?:written|authored) by (?:a human|humans)\b/i.test(text)
      || /\b(?:do not|don.t) use (?:ai|llms?) to (?:write|generate) (?:your )?(?:comments|replies)\b/i.test(text);
  });
}

async function readPublicJson(name, path) {
  const url = new URL('/r/'+encodeURIComponent(name)+'/about'+path+'.json','https://www.reddit.com');
  url.searchParams.set('raw_json','1');
  try {
    const response = await fetch(url,{credentials:'include',redirect:'error',signal:AbortSignal.timeout(7000)});
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

export async function readCommunityRules(subreddit) {
  const name = subredditName(subreddit);
  if (!name) return null;
  const data = await readPublicJson(name,'/rules');
  return commentRules(data?.rules);
}

export async function readCommunityContext(subreddit) {
  const name = subredditName(subreddit);
  if (!name) return {about:'',rules:null};
  const [result,rules] = await Promise.all([readPublicJson(name,''),readCommunityRules(name)]);
  const data = result?.kind === 't5' && subredditName(result.data?.display_name).toLowerCase() === name.toLowerCase()
    ? result.data : null;
  const about = cleanText(data?.public_description,1500) || cleanText(data?.description,1500);
  return {about,rules};
}
