export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const label = record => record?.title || record?.name || record?.statement || record?.relation?.replaceAll('_',' ') || (record?.kind ? `${record.kind} record` : 'Investigation updated');
export const date = value => value ? new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(value)) : 'Not yet';
// Cut by what a reader sees as one character, so an emoji or an accented letter is never split in two.
const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, {granularity:'grapheme'}) : null;
export const short = (text, length=95) => {
  const value = String(text || '');
  if (value.length <= length) return value;
  const parts = segmenter ? Array.from(segmenter.segment(value), part => part.segment) : Array.from(value);
  return parts.length > length ? parts.slice(0, length-1).join('') + '…' : value;
};
export const badge = status => `<span class="badge ${esc(status)}">${esc(String(status || 'unresolved').replaceAll('-', ' '))}</span>`;
export const button = (action, text, symbol='', cls='') => `<button type="button" data-action="${action}" class="${cls}">${symbol ? icon(symbol) : ''}<span>${esc(text)}</span></button>`;
const paths = {
  drop:'M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4', burrow:'M3 7h7l2 3h9v10H3zM3 7V4h7l2 3',
  graph:'M6 7 11 3l7 5M6 7l-2 11 9 3 5-13M6 7l7 14M11 3l2 18M18 8l3 10-8 3',
  tribunal:'M12 3v18M6 5h12M6 5 2 13h8L6 5zm12 0-4 8h8l-4-8zM8 21h8',
  echo:'M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14M8 8a6 6 0 0 0 0 8M16 8a6 6 0 0 1 0 8M12 11v9',
  frontier:'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0zM15 9l-2 5-4 1 2-5z',
  settings:'M10 3h4l1 3 3 1 3 3v4l-3 1-1 3-3 3h-4l-1-3-3-1-3-3v-4l3-1 1-3zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  file:'M5 3h9l5 5v13H5zM14 3v6h5M8 13h8M8 17h6', search:'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0zM15 15l6 6',
  timeline:'M3 12h18M6 9v6M12 7v10M18 9v6', map:'M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0zM14 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  plus:'M12 4v16M4 12h16', minus:'M4 12h16', close:'M5 5l14 14M19 5 5 19', arrow:'M4 12h16M14 6l6 6-6 6',
  link:'M9 15l6-6M8 16l-2 2a4 4 0 0 1-5-5l5-5a4 4 0 0 1 5 0m2 0 2-2a4 4 0 0 1 5 5l-5 5a4 4 0 0 1-5 0',
  ledger:'M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1',
  fit:'M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5', entity:'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM4 21v-3c0-5 16-5 16 0v3z',
  check:'M4 12l5 5L20 6', play:'M7 4l13 8-13 8z', pause:'M8 4v16M16 4v16', clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 6v6l4 3',
  download:'M12 3v12m-5-5 5 5 5-5M4 19h16', note:'M5 3h14v18H5zM8 8h8M8 12h8M8 16h5',
};
export const icon = name => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name] || paths.file}"/></svg>`;
export async function api(path, body) {
  let response;
  try { response = await fetch(path, body === undefined ? {} : {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)}); }
  catch { throw Object.assign(new Error('The app’s server is not running, so nothing can be read or saved. Start it again (RABBIT-HOLE in the Start menu, or start.cmd in its folder), then reload this page.'), {offline:true}); }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}
export function toast(message, error=false) {
  const element=document.querySelector('#toast'); element.textContent=message; element.className=error?'visible error':'visible';
  clearTimeout(toast.timer); toast.timer=setTimeout(()=>element.className='',6500);
}
export function empty(title, text, action='drop', actionLabel='Add sources') {
  return `<div class="empty">${icon(action==='drop'?'drop':'graph')}<h2>${esc(title)}</h2><p>${esc(text)}</p>${action?button(action,actionLabel,'plus','primary'):''}</div>`;
}
export function jsonView(value) {
  if (value == null) return '';
  if (Array.isArray(value)) return `<ul class="analysis-list">${value.map(v=>`<li>${typeof v === 'object'?jsonView(v):esc(v)}</li>`).join('')}</ul>`;
  if (typeof value === 'object') return Object.entries(value).map(([k,v])=>`<section class="analysis-section"><h4>${esc(k.replaceAll('_',' '))}</h4>${jsonView(v)}</section>`).join('');
  return `<p>${esc(value)}</p>`;
}
