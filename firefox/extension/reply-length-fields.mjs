import {REPLY_WORDS} from './core.mjs';

export function makeReplyLengthFields(prefix,range) {
  const fields=document.getElementById('reply-length-template').content.firstElementChild.cloneNode(true);
  const hint=fields.querySelector('.hint');
  hint.id=prefix+'-length-hint';
  for(const bound of ['min','max']) {
    const input=fields.querySelector('[name='+bound+']');
    input.id=prefix+'-length-'+bound;
    input.dataset.key=input.id;
    input.max=REPLY_WORDS.max;
    input.setAttribute('aria-describedby',hint.id);
    input.value=range[bound];
  }
  fields.addEventListener('input',()=>fields.elements.max.setCustomValidity(''));
  return fields;
}

export function readReplyLengthFields(fields) {
  const {min,max}=fields.elements;
  max.setCustomValidity('');
  if(min.valueAsNumber>max.valueAsNumber)max.setCustomValidity('Maximum words must be at least the minimum.');
  for(const input of [min,max]) {
    if(!input.reportValidity())throw new Error(input.validationMessage);
  }
  return {min:min.valueAsNumber,max:max.valueAsNumber};
}
