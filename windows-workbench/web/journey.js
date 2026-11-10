import {esc,icon,button,label,short} from './ui.js';

export function header(home=false){
  return `<header class="site-header${home?' site-header--home':''}"><a href="#" class="wordmark" data-action="home" aria-label="rabbit hole · all investigations"><span class="wordmark-art" aria-hidden="true"><img src="/assets/rabbit-hole-wordmark-lettering.svg" alt="" width="568.49" height="99.27"><img class="wordmark-bunny" src="/assets/rabbit-hole-wordmark-bunny.svg" alt="" width="57.84389" height="99.29786" title="Click the rabbit for help"></span></a><nav aria-label="Main navigation"><button data-action="home" class="${home?'active':''}">Investigations</button><button data-action="search">${icon('search')}<span>Search everything</span></button><button data-action="settings">${icon('settings')}<span>Settings</span></button><button data-guide="call" aria-label="Ask the rabbit" title="The rabbit shows you around and answers questions"><img class="icon" src="/assets/rabbit-hole-bunny.svg" alt=""><span>Ask the rabbit</span></button></nav></header>`;
}

const trail=[
  ['Start somewhere','Bring a question or an original source.'],
  ['Follow the leads','Research, collect sources, and inspect the trail.'],
  ['Examine the findings','Read the evidence and challenge interpretations.'],
  ['Pick it up later','Keep notes, export, or watch for changes.'],
];

const plural=(n,word)=>`${n} ${word}${n===1?'':'s'}`;
// A long question is kept whole as the description and cut for the title; showing both would say it twice.
export const repeats=i=>!!i?.description&&i.title?.endsWith('…')&&i.description.startsWith(i.title.slice(0,-1));
const day=value=>new Intl.DateTimeFormat(undefined,{dateStyle:'medium'}).format(new Date(value));

export function homeView(state){
  const summaries=state.summaries||{},changed=i=>{const records=summaries[i.id]?.last_activity||'';return records>i.updated_at?records:i.updated_at;};
  const all=[...(state.investigations||[])].sort((a,b)=>Number(!!a.example)-Number(!!b.example)||changed(b).localeCompare(changed(a)));
  const sorted=all.filter(i=>i.status!=='archived'),archived=all.filter(i=>i.status==='archived');
  const holds=i=>{const c=summaries[i.id]?.counts||{};return `${c.artifact?[plural(c.artifact,'source'),c.claim?plural(c.claim,'claim'):''].filter(Boolean).join(', '):'No sources yet'}. Last changed ${day(changed(i))}.`;};
  const card=i=>`<button class="investigation-row" data-open-investigation="${i.id}"><strong>${esc(i.title)}</strong><span>${esc(i.example?'Fictional example · explore how evidence connects.':repeats(i)?'Open your sources, findings, and next questions.':short(i.description||'Open your sources, findings, and next questions.',140))}</span><small>${esc(holds(i))}</small>${icon('arrow')}</button>`;
  return `${header(true)}<main id="workspace" tabindex="-1" class="home-main"><div class="home-intro"><section class="start-section"><h1>What pulled you in?</h1><p class="intro-copy">Start with a question, a link, or something you found.</p><form id="start-form" class="start-composer"><label for="starting-point">Your starting point</label><textarea id="starting-point" name="starting_point" placeholder="A question, a link, a name, a theory…" rows="3" required></textarea><div class="composer-actions"><button type="button" data-action="start-files">${icon('file')}Add files instead</button><button type="submit" class="primary">Start investigation ${icon('arrow')}</button></div><p id="start-error" role="alert"></p></form><p class="start-caption">Your sources, findings, and next questions stay together.</p><input id="start-files" type="file" multiple hidden></section><aside class="flow-guide" aria-label="How an investigation works"><h2>A trail you can follow.</h2><ol>${trail.map(([title,description],i)=>`<li><span class="step-number">0${i+1}</span><div><h3>${title}</h3><p>${description}</p></div></li>`).join('')}</ol></aside></div><section class="investigation-list"><h2>Pick up the trail</h2>${sorted.length?`<div class="investigation-cards">${sorted.map(card).join('')}</div>`:'<p>Your investigations will appear here. Start with something you’re curious about.</p>'}${archived.length?`<button class="text-button archive-toggle" data-action="toggle-archived" aria-expanded="${!!state.showArchived}">${state.showArchived?'Hide archived investigations':`Show ${plural(archived.length,'archived investigation')}`}</button>${state.showArchived?`<div class="investigation-cards archived">${archived.map(card).join('')}</div>`:''}`:''}</section><p class="home-restore"><button type="button" class="text-button" data-action="home-restore">Restore an investigation from an archive file</button><input id="home-archive" type="file" accept=".zip" hidden></p><footer class="home-footer">Stored on this computer</footer></main>`;
}

export function caseNavigation(state){
  const current=state.page==='weave'?(state.view==='evidence'?'sources':state.view==='dossier'?'continue':'weave'):state.page==='drop'?'sources':state.page;
  const step=['drop'].includes(state.page)||current==='sources'?0:state.page==='burrow'?1:['weave','tribunal'].includes(state.page)?2:['echo','frontier','continue'].includes(state.page)?3:-1;
  const stages=[['drop','Collect sources'],['burrow','Follow leads'],['weave','Review findings'],['continue','Keep going']];
  const links=[['overview','Overview'],['sources','Sources'],['burrow','Research'],['weave','Connections'],['tribunal','Challenge'],['echo','Notes'],['frontier','Watch']];
  // The rail reports what the investigation holds at each step, so it reads as progress and not only as a menu.
  const count=kind=>state.records.filter(r=>r.kind===kind).length;
  const runs=state.records.filter(r=>r.kind==='operation'&&!r.parent_id&&r.mode!=='monitor');
  const running=runs.filter(r=>['queued','running','pausing'].includes(r.status)).length;
  const sources=count('artifact'),claims=count('claim'),notes=count('note'),watches=state.records.filter(r=>r.kind==='watch'&&!r.retired).length,conflicts=state.conflicts?.length||0,suggested=state.suggested?.pairs?.length||0;
  const holds=[
    sources?plural(sources,'source'):'None yet',
    running?`${running} running now`:runs.length?plural(runs.length,'run'):'Not started',
    claims?`${plural(claims,'claim')}${conflicts?`, ${plural(conflicts,'conflict')}`:''}${suggested?`, ${suggested} suggested by a model`:''}`:'Nothing to read yet',
    notes||watches?[notes?plural(notes,'note'):'',watches?plural(watches,'watch'):''].filter(Boolean).join(', '):'Nothing kept yet',
  ];
  const reached=[sources,runs.length,claims,notes+watches];
  return `<nav class="journey-rail" aria-label="Investigation steps">${stages.map(([id,title],i)=>`<button data-nav="${id}" class="${step===i?'active':''}${reached[i]?' reached':''}" ${step===i?'aria-current="step"':''}><span class="journey-dot"></span><span><span class="journey-number">0${i+1}</span> ${title}</span><small class="journey-holds">${holds[i]}</small></button>`).join('')}</nav><nav class="case-nav" aria-label="Investigation tools">${links.map(([id,title])=>`<button data-nav="${id}" class="${current===id?'active':''}" ${current===id?'aria-current="page"':''}>${title}</button>`).join('')}</nav>`;
}

export function overviewView(state){
  const sources=state.records.filter(r=>r.kind==='artifact');
  const operations=state.records.filter(r=>r.kind==='operation'&&!r.parent_id).reverse();
  const active=operations.find(r=>['queued','running','pausing'].includes(r.status));
  const latest=operations.find(r=>['complete','partial','failed','blocked','paused'].includes(r.status));
  const heading=active?'Your trail is growing.':latest?'There’s more to examine.':sources.length?'You have a starting point.':'Your question has a home.';
  const description=active?'Research is running. You can follow each step now, or come back when it finishes.':latest?'Open the latest research to see what happened, which sources were found, and what remains unanswered.':sources.length?'Your sources are saved. Open a passage to see what it says, or follow a question further.':'Add a source to examine, or begin researching the question. Your work will stay together here.';
  const primary=active?'<button class="primary" data-nav="burrow">See research progress</button>':latest?`<button class="primary" data-open-operation="${latest.id}">Read latest research ${icon('arrow')}</button>`:button('research','Start research','arrow','primary');
  return `<div class="overview-layout"><section class="overview-main"><h2>${heading}</h2><p class="overview-description">${description}</p><div class="overview-actions">${primary}${sources.length?'<button data-nav="sources">Read the sources</button>':button('drop','Add your first source','plus')}</div>${state.conflicts?.length||state.suggested?.pairs?.length?`<p class="overview-flag">${state.conflicts?.length?`Your sources disagree in ${plural(state.conflicts.length,'place')}. `:''}${state.suggested?.pairs?.length?`A model suggested ${plural(state.suggested.pairs.length,'more pair')} to read; ${state.suggested.pairs.length===1?'it is':'they are'} not findings. `:''}<button class="text-button" data-action="review-conflicts">Compare the passages ${icon('arrow')}</button></p>`:''}<section class="source-preview"><h3>Your source material${sources.length?` <span>${sources.length}</span>`:''}</h3>${sources.length?sources.slice(0,6).map(s=>`<button class="source-preview-row" data-open-source="${s.id}">${icon('file')}<strong>${esc(label(s))}</strong><span>Open source ${icon('arrow')}</span></button>`).join(''):`<p>A document, webpage, passage, image, or recording can be your starting point.</p><button class="text-button" data-action="drop">Choose something to add ${icon('arrow')}</button>`}${sources.length>6?'<button class="text-button" data-nav="sources">See every source</button>':''}</section></section><aside class="next-guide"><h2>What happens next?</h2><section><h3>Research follows your question.</h3><p>Choose starting URLs or search, and watch each step as it runs.</p></section><section><h3>Findings stay connected to sources.</h3><p>Read passages, inspect relationships, and compare interpretations.</p></section><section><h3>You choose where to go next.</h3><p>Keep an open question, save a dossier, or watch a source for changes.</p><button class="text-button" data-nav="continue">See your next options ${icon('arrow')}</button></section></aside></div>`;
}

export function continueView(){
  return `<div class="section-heading"><div><h2>Keep the trail alive.</h2><p>Everything you’ve collected is already saved. Choose where to take it next.</p></div></div><div class="continuation-list"><button data-action="research"><strong>Follow another question</strong><span>Start a new research branch inside this investigation.</span>${icon('arrow')}</button><button data-nav="echo"><strong>Leave a note for next time</strong><span>Keep an open question, correction, or working interpretation.</span>${icon('arrow')}</button><button data-view="dossier"><strong>Read your research dossier</strong><span>Bring the sources, claims, and research trail together.</span>${icon('arrow')}</button><button data-action="export"><strong>Take the investigation with you</strong><span>Export a Markdown dossier or a complete archive with original files.</span>${icon('arrow')}</button><button data-nav="frontier"><strong>Watch for changes</strong><span>Check selected source URLs on a schedule while the app is running.</span>${icon('arrow')}</button></div>`;
}

export function sourceNextStep(){
  return `<div class="next-action"><div><strong>What next?</strong><p>Open a source below to read its passages, or ask the investigator to follow a question.</p></div>${button('research','Start research','arrow','primary')}</div>`;
}
