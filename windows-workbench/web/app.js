import {api,esc,icon,button,badge,date,label,short,toast,empty,jsonView} from './ui.js';
import {graph} from './graph.js';
import * as views from './views.js';
import * as journey from './journey.js';

const app=document.querySelector('#app'), dialog=document.querySelector('#dialog');
const state={iid:localStorage.getItem('rh-investigation'),page:'home',view:'graph',records:[],history:[],conflicts:[],summaries:{},selected:null,query:'',filter:'',claimQuery:'',claimStatus:'',claimSource:'',claimLimit:200,conflictLimit:50,pulse:0,showArchived:false,graphLimit:120,snapshot:null,focusId:undefined};
let graphControl,selectedRecord,selectionSerial=0,refreshing=false,sourceAnchor=null,shownRoute=null;
const types={graph:'graph',evidence:'file',timeline:'timeline',map:'map',dossier:'file'};
// Every screen has an address, so Back, Forward, reload and a pasted link all land where the reader was.
const routes={overview:['overview'],add:['drop'],sources:['weave','evidence'],connections:['weave','graph'],timeline:['weave','timeline'],map:['weave','map'],dossier:['weave','dossier'],research:['burrow'],challenge:['tribunal'],notes:['echo'],watch:['frontier'],next:['continue']};
const routeFor=()=>state.page==='home'||!state.iid?'#/':`#/${state.iid}/${Object.keys(routes).find(k=>routes[k][0]===state.page&&(!routes[k][1]||routes[k][1]===state.view))||'overview'}`;
const readRoute=()=>{const m=location.hash.match(/^#\/([a-f0-9]+)\/([a-z]+)$/);return m&&routes[m[2]]?{iid:m[1],page:routes[m[2]][0],view:routes[m[2]][1]}:null;};
function settleRoute(){
  const next=routeFor(),moved=next!==shownRoute;
  if(moved&&(location.hash||'#/')!==next)history[shownRoute===null?'replaceState':'pushState'](null,'',next);
  document.title=state.page==='home'?'RABBIT//HOLE · Investigation workbench':`${state.investigation?.title||'Investigation'} · RABBIT//HOLE`;
  if(moved&&shownRoute!==null)window.scrollTo(0,0);
  shownRoute=next;
}
// Rendering replaces the page, which would drop keyboard focus onto nothing. Remember the control that was used and give it focus back.
const focusKey=()=>{const el=document.activeElement;if(!el||!app.contains(el))return null;const group=el.closest('nav,[role=tablist]')?.className.split(' ')[0];for(const k of ['nav','view','action'])if(el.dataset[k])return `${group?'.'+group+' ':''}[data-${k}="${el.dataset[k]}"]`;return null;};
const field=(name,title,type='text',value='',extra='')=>`<label>${esc(title)}<input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
const area=(name,title,value='',extra='')=>`<label>${esc(title)}<textarea name="${name}" ${extra}>${esc(value)}</textarea></label>`;
const selectField=(name,title,choices,value)=>`<label>${esc(title)}<select name="${name}">${choices.map(([v,t])=>`<option value="${esc(v)}" ${v===value?'selected':''}>${esc(t)}</option>`).join('')}</select></label>`;
const sourceChoices=(name,title,selected=[])=>`<label>${title}<select multiple name="${name}" size="4">${state.records.filter(r=>r.kind==='artifact').map(r=>`<option value="${r.id}" ${selected.includes(r.id)?'selected':''}>${esc(r.title)}</option>`).join('')}</select><small>Ctrl / Command + click to select more than one.</small></label>`;

function modal(title,html,onSubmit,submit='Save',wide=false) {
  dialog.className=wide?'wide':'';
  dialog.innerHTML=`<form id="modal-form"><div class="dialog-heading"><h2 id="dialog-title">${esc(title)}</h2><button type="button" data-close aria-label="Close dialog">${icon('close')}</button></div><div class="dialog-body">${html}</div><p class="form-error" role="alert"></p>${onSubmit?`<div class="dialog-footer"><button type="button" data-close>Cancel</button><button type="submit" class="primary">${esc(submit)}</button></div>`:''}</form>`;
  if(!dialog.open)dialog.showModal();
  dialog.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>dialog.close());
  dialog.querySelector('form').onsubmit=async e=>{
    e.preventDefault();if(!onSubmit)return;
    const submitButton=dialog.querySelector('[type=submit]');submitButton.disabled=true;
    dialog.querySelector('.form-error').textContent='';
    try{await onSubmit(new FormData(e.currentTarget),e.currentTarget);dialog.close();}
    catch(error){dialog.querySelector('.form-error').textContent=error.message;}
    finally{submitButton.disabled=false;}
  };
}
dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});

async function bootstrap() {
  const data=await api('/api/bootstrap');state.investigations=data.investigations;state.summaries=data.summaries||{};state.settings=data.settings;state.providers=data.providers;state.savedCredentials=data.saved_credentials;state.credentialAddresses=data.credential_addresses||{};
  const route=shownRoute===null?readRoute():null;
  if(route&&state.investigations.some(i=>i.id===route.iid)){state.iid=route.iid;state.page=route.page;if(route.view)state.view=route.view;}
  if(!state.investigations.some(i=>i.id===state.iid))state.iid=(state.investigations.find(i=>i.status!=='archived')||state.investigations[0])?.id;
  if(state.iid)await load();else render();
}
async function load() {
  if(!state.iid)return;
  const data=await api(`/api/investigations/${state.iid}${state.snapshot?'?before='+encodeURIComponent(state.snapshot):''}`);
  state.investigation=data.investigation;state.records=data.records;state.history=data.history;state.conflicts=data.conflicts||[];state.pulse=data.pulse||0;
  localStorage.setItem('rh-investigation',state.iid);
  if(state.loaded!==state.iid){state.loaded=state.iid;state.claimQuery='';state.claimStatus='';state.claimSource='';state.claimLimit=200;state.conflictLimit=50;}
  if(state.selected&&!state.records.some(r=>r.id===state.selected))state.selected=null;
  if(state.focusId && !state.records.some(r=>r.id===state.focusId))state.focusId=undefined;
  if(state.focusId===undefined)state.focusId=state.records.find(r=>r.id===state.selected&&['artifact','entity','hypothesis'].includes(r.kind))?.id||state.records.find(r=>r.kind==='artifact')?.id;
  render();if(state.selected)await selectRecord(state.selected);
}
function render() {
  graphControl=null;
  const focused=focusKey(),refocus=()=>{if(focused)app.querySelector(focused)?.focus({preventScroll:true});};
  if(state.page==='home'){
    app.innerHTML=journey.homeView(state);
    wireHome();settleRoute();refocus();
    return;
  }
  const title=state.investigation?.title||'New investigation';
  const description=state.investigation?.example?'Fictional example · explore how evidence connects.':state.investigation?.description||'Your question, sources, and findings — in one place.';
  const showViews=state.page==='weave';
  app.innerHTML=`${journey.header()}<div class="case-shell" data-page="${state.page}"><button class="back-link" data-action="home">${icon('arrow')}All investigations</button><header class="case-heading"><div><h1>${esc(title)}</h1><p>${esc(description)}</p></div><div class="case-actions">${button('details','Edit details','note')}${button('export','Export','download')}${button('drop','Add sources','plus','primary')}</div></header>${journey.caseNavigation(state)}${state.snapshot?`<div class="snapshot-banner">Historical snapshot · ${date(state.snapshot)} ${button('live','Return to live workspace')}</div>`:''}${showViews?`<div class="view-tabs" role="tablist" aria-label="Investigation views">${Object.entries(types).map(([id,ico])=>`<button role="tab" aria-selected="${state.view===id}" data-view="${id}" class="${state.view===id?'active':''}">${icon(ico)}${id==='evidence'?'Sources':id[0].toUpperCase()+id.slice(1)}</button>`).join('')}</div>`:''}<div class="workbench${state.selected?' has-selection':''}"><main id="workspace" tabindex="-1"><div id="workspace-content"></div></main><aside class="inspector"><div class="panel-heading"><h2>Source & finding details</h2><button data-action="clear-selection" class="icon-button" aria-label="Clear selection">${icon('close')}</button></div><div id="inspector-content">${views.inspector(null,state.records)}</div><div class="inspector-footer"></div></aside></div><section class="activity-panel"><div class="panel-heading"><div class="panel-title"><h2>Recent activity</h2></div>${button('history','View history','clock')}</div><div id="activity-content">${views.ledger(state.records,state.history,3)}</div></section><footer class="case-footer"><div class="workspace-meta"></div><span>Stored on this computer</span></footer></div>`;
  renderWorkspace();
  updateCounts();settleRoute();refocus();
}
// The details panel takes a third of the width, so it only opens once something has been chosen.
function showDetails(open){
  const bench=document.querySelector('.workbench');if(!bench||bench.classList.contains('has-selection')===open)return;
  bench.classList.toggle('has-selection',open);
  if(state.page==='weave'&&state.view==='graph')drawGraph();
}
function drawClaims(){
  const list=document.querySelector('#claim-list');if(!list)return;
  list.innerHTML=views.claimRows(state.records,state);
  list.querySelectorAll('[data-select]').forEach(el=>el.classList.toggle('selected',el.dataset.select===state.selected));
}
function wireClaims(){
  if(!document.querySelector('#claim-search'))return;
  const bind=(id,key,event)=>{document.querySelector(id)[event]=e=>{state[key]=e.target.value;state.claimLimit=200;drawClaims();};};
  bind('#claim-search','claimQuery','oninput');bind('#claim-status','claimStatus','onchange');bind('#claim-source','claimSource','onchange');
}
function updateCounts(){
  const target=document.querySelector('.workspace-meta');if(!target)return;
  const count=kind=>state.records.filter(r=>r.kind===kind).length;
  target.innerHTML=`<span>${count('artifact')} sources</span><span>${count('entity')} name candidates</span><span>${count('claim')} claims</span><span class="model-status">${state.settings?.provider!=='none'&&state.settings?.model?esc(state.settings.model):'Evidence workspace · no AI model connected'}</span>`;
}
function renderWorkspace() {
  const target=document.querySelector('#workspace-content');
  if(!state.iid){target.innerHTML=empty('Open a new investigation.','Give your next question a place to grow.','new','New investigation');return;}
  if(state.page==='overview')target.innerHTML=journey.overviewView(state);
  else if(state.page==='continue')target.innerHTML=journey.continueView();
  else if(state.page==='drop'){target.innerHTML=views.dropView();wireDrop();}
  else if(state.page==='burrow')target.innerHTML=views.operationsView(state.records);
  else if(state.page==='tribunal')target.innerHTML=views.tribunalView(state.records);
  else if(state.page==='echo')target.innerHTML=views.echoView(state.records,state.history);
  else if(state.page==='frontier')target.innerHTML=views.frontierView(state.records);
  else if(state.view==='graph'){
    target.innerHTML=`<div class="graph-toolbar"><label class="graph-search">${icon('search')}<input id="graph-search" placeholder="Search this investigation…" value="${esc(state.query)}" aria-label="Search graph nodes"></label><label class="entity-filter"><span class="sr-only">Node type</span><select id="node-filter"><option value="">All nodes</option><option value="artifact" ${state.filter==='artifact'?'selected':''}>Sources</option><option value="entity" ${state.filter==='entity'?'selected':''}>Entities</option><option value="hypothesis" ${state.filter==='hypothesis'?'selected':''}>Hypotheses</option></select></label><button class="icon-button" data-action="relationship" aria-label="Propose a relationship" title="Propose a relationship">${icon('link')}</button><button class="icon-button" data-action="fit" aria-label="Fit graph" title="Fit graph">${icon('fit')}</button></div><div class="graph-wrap"><div id="network-container"></div><div class="zoom-controls"><button data-action="zoom-in" aria-label="Zoom in">${icon('plus')}</button><button data-action="zoom-out" aria-label="Zoom out">${icon('minus')}</button><button data-action="fit" aria-label="Reset graph view">${icon('fit')}</button></div></div>`;
    drawGraph();
    document.querySelector('#graph-search').oninput=e=>{state.query=e.target.value;drawGraph();};
    document.querySelector('#node-filter').onchange=e=>{state.filter=e.target.value;drawGraph();};
  }else if(state.view==='evidence'){target.innerHTML=(state.records.some(r=>r.kind==='artifact')?journey.sourceNextStep():'')+views.evidenceView(state.records,state);wireClaims();}
  else if(state.view==='timeline')target.innerHTML=views.timelineView(state.records);
  else if(state.view==='map')target.innerHTML=views.mapView(state.records);
  else if(state.view==='dossier'){
    target.innerHTML=`<div class="section-heading"><div><h2>Research dossier</h2><p>A living record of evidence, interpretation, and open questions.</p></div><a class="button accent" href="/api/dossier/${state.iid}?download=1">${icon('download')}Download Markdown</a></div><div id="dossier-content" class="dossier">Loading dossier…</div>`;
    api(`/api/dossier/${state.iid}`).then(data=>{const el=document.querySelector('#dossier-content');if(el)el.innerHTML=renderMarkdown(data.markdown);}).catch(error=>toast(error.message,true));
  }
}
function renderMarkdown(text) {
  let code=false;
  return text.split('\n').map(line=>{if(line.startsWith('```')){code=!code;return code?'<pre>':'</pre>';}if(code)return esc(line)+'\n';const h=line.match(/^(#{1,3}) (.*)/);if(h)return `<h${h[1].length}>${esc(h[2])}</h${h[1].length}>`;return line.trim()?`<p>${esc(line).replace(/\*\*(.*?)\*\*/g,'<strong>$1</strong>').replace(/`([^`]+)`/g,'<code>$1</code>')}</p>`:'';}).join('');
}
function drawGraph(){const target=document.querySelector('#network-container');if(!target)return;graphControl=graph(target,state.records,state.selected,selectRecord,{iid:state.iid,query:state.query,filter:state.filter,limit:state.graphLimit,focusId:state.query||state.filter?null:state.focusId});}
async function selectRecord(id,reveal=false) {
  if(state.page==='home')return;
  const serial=++selectionSerial;
  try{
    let record=state.snapshot?state.records.find(r=>r.id===id):await api(`/api/records/${id}`);
    if(state.snapshot&&record?.kind==='artifact'){const original=await api(`/api/records/${id}`);record={...record,text:original.text,segments:original.segments};}
    if(serial!==selectionSerial||!record)return;
    if(record.anchor)sourceAnchor={artifact_id:record.artifact_id,...record.anchor};
    state.selected=id;selectedRecord=record;
    document.querySelector('#inspector-content').innerHTML=views.inspector(record,state.records);
    document.querySelector('.inspector-footer').innerHTML=button('investigate-selected','Investigate this','arrow','accent');
    showDetails(true);if(reveal)revealSourceDetails();
    graphControl?.select(id);
    document.querySelectorAll('[data-select]').forEach(el=>el.classList.toggle('selected',el.dataset.select===id));
  }catch(error){toast(error.message,true);}
}
async function navigate(page,view) {if(page==='sources'){page='weave';view='evidence';}else if(page==='weave'&&!view)view='graph';state.page=page;if(view)state.view=view;render();if(state.selected)await selectRecord(state.selected);}
// The home cards show counts, so they are read again each time the reader goes back to them.
async function refreshHome(){try{const data=await api('/api/bootstrap');state.investigations=data.investigations;state.summaries=data.summaries||{};}catch(error){toast(error.message,true);}}
async function afterMutation(message) {await load();if(message)toast(message);}
function revealSourceDetails(){
  if(window.matchMedia('(max-width:720px)').matches)document.querySelector('.inspector')?.scrollIntoView({block:'start'});
}

async function createInvestigation(title,description=''){
  const investigation=await api('/api/investigations',{title,description});
  state.iid=investigation.id;state.selected=null;state.focusId=undefined;state.query='';state.filter='';state.snapshot=null;state.page='overview';
  await bootstrap();return investigation;
}
function wireHome(){
  const form=document.querySelector('#start-form');
  form.onsubmit=async e=>{
    e.preventDefault();const text=new FormData(form).get('starting_point').trim();if(!text)return;
    const submit=form.querySelector('[type=submit]');submit.disabled=true;
    try{
      let source;try{const url=new URL(text);if(['http:','https:'].includes(url.protocol)&&!text.match(/\s/))source=url;}catch{}
      await createInvestigation(source?`Investigate ${source.hostname}`:short(text,120),source?text:text.length>120?text:'');
      if(source){const op=await api('/api/ingest',{investigation_id:state.iid,urls:[source.href]});state.page='burrow';state.selected=op.id;await afterMutation('Your source is being retrieved. Follow its progress here.');}
      else toast('Your question is saved. Add sources or start research.');
    }catch(error){if(form.isConnected)form.querySelector('#start-error').textContent=error.message;else toast(error.message,true);}
    finally{submit.disabled=false;}
  };
  document.querySelector('#start-files').onchange=async e=>{
    const files=[...e.target.files];if(!files.length)return;
    try{await createInvestigation(files.length===1?files[0].name:`Explore ${files[0].name} and ${files.length-1} more sources`);state.page='drop';render();await uploadFiles(files);}
    catch(error){toast(error.message,true);}
  };
}

function researchDialog(objective='',mode='research') {
  modal(mode==='tribunal'?'Challenge an interpretation':'Follow a research question',area('objective','What do you want to find out?',objective||state.investigation?.description||state.investigation?.title||'','required rows="4"')+area('urls','Where should the research start? (optional URLs, one per line)','','rows="3" placeholder="https://…"')+`<p class="help">Your saved sources are included in the analysis. ${state.settings.search_url?'Web search is connected.':"Add URLs to retrieve new pages. You can connect web search in Settings."} ${state.settings.model?`Analysis uses ${esc(state.settings.model)}.`:'Connect a model in Settings for AI analysis.'}</p><div class="form-grid">${field('budget','Maximum research steps','number',mode==='tribunal'?6:8,'min="1" required')}${field('depth','Levels of linked pages to follow','number',1,'min="0" required')}</div><p class="help">One step is a search, a source retrieval, or an AI analysis. You can pause while it runs. ${mode==='tribunal'?'A complete review uses six model requests.':'Findings and each completed step are saved as the research progresses.'}</p>`,async f=>{
    const operation=await api('/api/operations',{investigation_id:state.iid,mode,objective:f.get('objective'),options:{budget:Number(f.get('budget')),depth:Number(f.get('depth')),urls:f.get('urls').split('\n').map(s=>s.trim()).filter(Boolean)}});
    state.page='burrow';state.selected=operation.id;await afterMutation('Research started. Follow progress and open the results here.');
  },mode==='tribunal'?'Start independent reviews':'Start research');
}
function hypothesisDialog(existing) {
  modal(existing?'Edit hypothesis':'New hypothesis',field('title','Working title','text',existing?.title||'','required')+area('statement','Proposed explanation',existing?.statement||'','rows="3" required')+area('falsification','What new evidence would change this assessment?',existing?.falsification||'','rows="3"')+sourceChoices('support','Supporting sources',existing?.support)+sourceChoices('challenge','Challenging sources',existing?.challenge),async f=>{
    const data={title:f.get('title'),statement:f.get('statement'),falsification:f.get('falsification'),support:f.getAll('support'),challenge:f.getAll('challenge')};
    const result=await api(existing?`/api/records/${existing.id}`:'/api/hypotheses',{...data,investigation_id:state.iid});
    state.page='tribunal';state.selected=result.id;await afterMutation('Hypothesis saved with its evidence links.');
  });
}
function settingsDialog(){
  const s=state.settings;
  const profiles=structuredClone(s.profiles),keys={},catalogs=structuredClone(s.model_catalogs||{});let current=s.provider;
  const providerChoices=Object.entries(state.providers).map(([id,p])=>[id,p.name]);
  const capture=()=>{const f=new FormData(form);profiles[current]={...profiles[current],...Object.fromEntries(['base_url','model','key_env','max_output_tokens'].map(k=>[k,f.get(k)])),model:f.get('model_override').trim()||f.get('model')};keys[current]=f.get('api_key');};
  modal('Connections & runtime',`<p class="help">Anthropic, OpenAI, OpenRouter, Venice AI, Ollama, and LM Studio are built in. Each connection remembers its own endpoint and model. Choose the active connection below.</p>`+selectField('provider','Active model connection',providerChoices,s.provider)+field('base_url','Server address','url',s.base_url)+`<div class="key-entry">`+field('api_key','API key (optional for local models)','password','','autocomplete="new-password" placeholder="Leave blank to keep a saved key"')+`<button type="button" id="fetch-models" class="accent">Save key &amp; fetch models</button></div><p id="credential-status" class="help"></p>`+selectField('model','Model',[],'')+`<p id="provider-result" class="help" aria-live="polite"></p><div class="form-grid">`+field('max_output_tokens','Maximum output tokens','number',s.max_output_tokens,'min="1"')+field('context_chars','Evidence context (characters)','number',s.context_chars,'min="1000"')+`</div><details><summary>Advanced connection settings</summary><div class="advanced-fields">`+field('model_override','Manual model ID (optional)','text','','placeholder="For a private model or custom alias"')+field('key_env','Read API key from this server environment variable','text',s.key_env)+field('anthropic_version','Anthropic API version','text',s.anthropic_version)+`</div></details><hr><h3>Semantic retrieval</h3>`+selectField('embedding_provider','Embedding connection',[['','Use the active connection'],...providerChoices.filter(([id])=>!['none','anthropic'].includes(id))],s.embedding_provider)+`<div class="key-entry">`+selectField('embedding_model','Embedding model (optional)',[],'')+`<button type="button" id="fetch-embedding-models">Fetch models</button></div><p id="embedding-result" class="help" aria-live="polite"></p><details><summary>Manual embedding model</summary><div class="advanced-fields">`+field('embedding_override','Manual embedding model ID (optional)','text')+`</div></details><hr><h3>Source discovery</h3>`+field('search_url','SearXNG JSON search endpoint (optional)','url',s.search_url,'placeholder="http://localhost:8080/search"')+`<p class="help">Save key &amp; fetch models saves this connection immediately. Save connections applies your model selections and other settings. Saved keys are encrypted for this Windows account and excluded from research archives. Cloud analysis sends the selected source context to the chosen provider.</p>`,async f=>{capture();const data=Object.fromEntries(f);delete data.api_key;data.model=profiles[current].model;data.embedding_model=f.get('embedding_override').trim()||f.get('embedding_model');delete data.model_override;delete data.embedding_override;state.settings=await api('/api/settings',{...data,profiles,api_keys:keys});await bootstrap();toast('Provider connections saved.');},'Save connections',true);
  const form=dialog.querySelector('form'),input=name=>form.elements.namedItem(name);
  const credentialStatus=()=>{const kept=state.credentialAddresses?.[current],here=input('base_url').value.replace(/\/+$/,'');form.querySelector('#credential-status').textContent=!state.savedCredentials?.includes(current)?'Enter a key for this provider. Local servers can connect without one.':kept&&kept!==here?`The saved key belongs to ${kept}. Enter it again to use it with this address.`:'Key saved. Leave the field blank to reuse it.';};
  const catalogFor=(provider,base)=>catalogs[provider]?.base_url===base.replace(/\/+$/,'')?catalogs[provider].models:null;
  const fillModels=(name,models,value='')=>{
    const all=[...new Set([...(models||[]),...(value?[value]:[])])].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true,sensitivity:'base'})||a.localeCompare(b));
    input(name).innerHTML=`<option value="">${name==='embedding_model'?'No embedding model':models?'Choose a model':'Fetch models to choose'}</option>`+all.map(m=>`<option value="${esc(m)}">${esc(m)}</option>`).join('');input(name).value=value;
  };
  const embeddingProvider=()=>input('embedding_provider').value||current;
  const refreshEmbedding=(value=input('embedding_model').value)=>{const p=embeddingProvider(),profile=p===current?{base_url:input('base_url').value}:profiles[p],models=catalogFor(p,profile?.base_url||'');fillModels('embedding_model',models,value);form.querySelector('#embedding-result').textContent=p==='anthropic'?'Choose a separate connection for embeddings when using Anthropic.':models?`${models.length} server models available. Choose your embedding model.`:'Fetch models from the selected embedding connection.';};
  const refreshMain=()=>{const models=catalogFor(current,input('base_url').value);fillModels('model',models,profiles[current]?.model||'');form.querySelector('#provider-result').textContent=models?`${models.length} models · alphanumeric order. Refresh above for the latest list.`:'Fetch the complete server list using the button above.';credentialStatus();refreshEmbedding();};
  input('model').onchange=()=>{input('model_override').value='';};
  input('embedding_model').onchange=()=>{input('embedding_override').value='';};
  input('provider').onchange=e=>{capture();current=e.target.value;const profile=profiles[current]||state.providers[current];for(const name of ['base_url','key_env','max_output_tokens'])input(name).value=profile[name]??(name==='max_output_tokens'?4096:'');input('model_override').value='';input('api_key').value=keys[current]||'';refreshMain();};
  input('base_url').onchange=()=>{capture();refreshMain();};
  input('embedding_provider').onchange=()=>{input('embedding_override').value='';refreshEmbedding('');form.querySelector('#embedding-result').textContent='';};
  const fetchModels=async(save)=>{
    capture();const provider=save?current:embeddingProvider(),profile=profiles[provider]||state.providers[provider];
    const button=form.querySelector(save?'#fetch-models':'#fetch-embedding-models'),result=form.querySelector(save?'#provider-result':'#embedding-result');
    const request={provider,...profile,api_key:keys[provider]||'',anthropic_version:input('anthropic_version').value,save_connection:save};
    button.disabled=true;result.textContent=save?'Saving connection and fetching all models…':'Fetching all models…';
    try{
      const data=await api('/api/models',request);state.savedCredentials=data.saved_credentials||state.savedCredentials;state.credentialAddresses=data.credential_addresses||state.credentialAddresses;if(data.settings)state.settings=data.settings;
      if(data.connection_saved){keys[provider]='';if(current===provider&&input('api_key').value===request.api_key)input('api_key').value='';credentialStatus();}
      if(data.error)throw new Error('Connection saved; model fetch failed: '+data.error);
      catalogs[provider]={base_url:request.base_url.replace(/\/+$/,''),models:data.models};state.settings.model_catalogs=catalogs;
      if(!dialog.open||!dialog.contains(form))return;
      if(current===provider&&input('base_url').value.replace(/\/+$/,'')===catalogs[provider].base_url){fillModels('model',data.models,input('model').value);form.querySelector('#provider-result').textContent=`${data.connection_saved?'Connection saved. ':''}${data.models.length} models loaded · alphanumeric order.`;}
      if(embeddingProvider()===provider)refreshEmbedding();
    }catch(error){if(dialog.open&&dialog.contains(form)&&(save?current===provider:embeddingProvider()===provider))result.textContent=error.message;}
    finally{button.disabled=false;}
  };
  form.querySelector('#fetch-models').onclick=()=>fetchModels(true);
  form.querySelector('#fetch-embedding-models').onclick=()=>fetchModels(false);
  refreshMain();refreshEmbedding(s.embedding_model);dialog.scrollTop=0;
}
function searchDialog(){
  modal('Search the evidence',`<div class="search-controls"><input id="global-search" type="search" placeholder="A name, phrase, concept, or question…" aria-label="Search query"><select id="search-mode" aria-label="Search method"><option value="keyword">Keyword search</option><option value="semantic">Semantic search</option></select><button id="run-search" type="button" class="primary">Search</button></div><p class="help">Search spans all investigations. Semantic matches are candidates for exploration, not verified connections.</p><div id="search-results"></div>`,null,'',true);
  const run=async()=>{
    const q=dialog.querySelector('#global-search').value.trim(),result=dialog.querySelector('#search-results');if(!q)return;
    result.innerHTML='<p>Searching…</p>';
    try{const data=await api(`/api/search?q=${encodeURIComponent(q)}&mode=${dialog.querySelector('#search-mode').value}`);result.innerHTML=data.results.map(r=>`<button class="search-result" data-search-select="${r.id}" data-iid="${r.investigation_id||r.id}"><span>${badge(r.kind)} ${esc(r.match_type)}</span><strong>${esc(label(r))}</strong><small>${esc(short(r.statement||r.description||r.filename,180))}</small></button>`).join('')||'<p>No matching evidence found. The question can still become a research branch.</p>';result.innerHTML+=`<button type="button" id="research-search" class="accent">Investigate this query ${icon('arrow')}</button>`;dialog.querySelector('#research-search').onclick=()=>researchDialog(q);}
    catch(error){result.textContent=error.message;}
  };
  dialog.querySelector('#run-search').onclick=run;dialog.querySelector('#global-search').focus();
  dialog.querySelector('#global-search').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();run();}};
}
async function historyDialog(){
  const history=await api(`/api/history/${state.iid}`);
  modal('Revision history',`<p class="help">Every change retains its previous record. Original artifact bytes remain immutable.</p><div class="history-list">${history.map(h=>`<details><summary><time>${date(h.at)}</time> ${badge(h.action)} ${esc(short(label(h.snapshot),80))}</summary><pre>${esc(JSON.stringify(h.snapshot,null,2))}</pre></details>`).join('')}</div>`,null,'',true);
}

const actions={
  home:async()=>{await refreshHome();await navigate('home');},drop:()=>navigate('drop'),settings:settingsDialog,search:searchDialog,history:historyDialog,
  'start-files':()=>document.querySelector('#start-files')?.click(),
  research:()=>researchDialog(),hypothesis:()=>hypothesisDialog(),
  new:()=>modal('New investigation',field('title','What are you investigating?','text','','required autofocus')+area('description','Central question or context','','rows="3"'),async f=>{await createInvestigation(f.get('title'),f.get('description'));toast('Investigation created. Add a source or follow a question.');},'Create investigation'),
  paste:()=>modal('Preserve a passage',field('name','Source title','text','','required placeholder="A name you can find again"')+area('text','Original text','','rows="10" required'),async f=>{const a=await api('/api/ingest',{...Object.fromEntries(f),investigation_id:state.iid,mime:'text/plain'});state.selected=a.id;state.page='weave';state.view='evidence';await afterMutation(a.duplicate?'Identical evidence already preserved.':'Source preserved and indexed.');},'Preserve evidence',true),
  urls:()=>modal('Preserve source URLs',area('urls','One source URL per line','','rows="8" required placeholder="https://…"')+'<p class="help">Original responses are stored locally. Each retrieval is recorded, including failures.</p>',async f=>{const op=await api('/api/ingest',{investigation_id:state.iid,urls:f.get('urls').split('\n').map(v=>v.trim()).filter(Boolean)});state.page='burrow';state.selected=op.id;await afterMutation('Source retrieval started. Follow progress here.');},'Retrieve sources'),
  files:()=>document.querySelector('#files-input')?.click(),folder:()=>document.querySelector('#folder-input')?.click(),restore:()=>document.querySelector('#archive-input')?.click(),
  export:()=>{if(!state.iid)return;modal('Export investigation',`<p>Keep a portable copy of the investigation, originals, claims, typed relationships, hypotheses, operations, and revision history.</p><div class="export-options"><a class="button primary" href="/api/export/${state.iid}">${icon('download')}Complete research archive</a><a class="button" href="/api/dossier/${state.iid}?download=1">${icon('file')}Dossier as Markdown</a></div><p class="help">Archives include source material and research history. Provider settings and credentials are not included.</p>`,null);},
  'zoom-in':()=>graphControl?.zoom(1.2),'zoom-out':()=>graphControl?.zoom(.8),fit:()=>graphControl?.fit(),
  'more-nodes':()=>{state.graphLimit+=120;drawGraph();},
  'full-graph':()=>{state.focusId=null;drawGraph();},
  neighborhood:()=>{state.focusId=state.selected;state.page='weave';state.view='graph';render();selectRecord(state.selected);},
  'clear-selection':()=>{state.selected=null;selectedRecord=null;document.querySelector('#inspector-content').innerHTML=views.inspector(null,state.records);document.querySelector('.inspector-footer').innerHTML='';document.querySelectorAll('[data-select].selected').forEach(el=>el.classList.remove('selected'));showDetails(false);graphControl?.select(null);},
  'toggle-archived':()=>{state.showArchived=!state.showArchived;render();},
  'more-claims':()=>{state.claimLimit+=200;drawClaims();},
  'more-conflicts':()=>{state.conflictLimit+=50;const at=window.scrollY;renderWorkspace();window.scrollTo(0,at);},
  'review-conflicts':async()=>{await navigate('weave','evidence');document.querySelector('#conflicts')?.scrollIntoView({block:'start'});},
  details:()=>{
    const i=state.investigation;
    modal('Investigation details',field('title','Title','text',i.title,'required')+area('description','Central question or context',i.description||'','rows="3"')+`<label class="check-row"><input type="checkbox" name="archived" ${i.status==='archived'?'checked':''}><span>Archive this investigation</span></label><p class="help">An archived investigation leaves the home screen and its watches stop checking. Nothing is deleted. To bring it back, show the archived list on the home screen, open it, and clear this box.</p>`,async f=>{
      const archived=f.get('archived')==='on';
      await api(`/api/records/${i.id}`,{title:f.get('title'),description:f.get('description'),status:archived?'archived':'active'});
      if(archived&&i.status!=='archived')state.page='home';
      await bootstrap();toast(archived&&i.status!=='archived'?'Investigation archived.':'Details saved.');
    },'Save details');
  },
  'investigate-selected':()=>researchDialog(`Investigate ${label(selectedRecord)}: trace its sources, test alternatives, and identify the next evidence needed.`),
  'read-source':()=>{
    const r=selectedRecord;let content=esc(r.text||'No extracted text. Download the original or add a transcript.');
    if(sourceAnchor?.artifact_id===r.id){const {start,end}=sourceAnchor;content=esc(r.text.slice(0,start))+'<mark>'+esc(r.text.slice(start,end))+'</mark>'+esc(r.text.slice(end));}
    modal(r.title,`<p class="help">Extracted derivative · original SHA-256 <code>${r.sha256}</code></p><pre class="source-text">${content}</pre>`,null,'',true);dialog.querySelector('mark')?.scrollIntoView({block:'center'});
  },
  transcript:()=>modal('Attach a transcript',`<p class="help">The transcript becomes a separate, linked artifact. The original remains intact.</p>`+area('text','Transcript or OCR text','','rows="10" required'),async f=>{const r=await api('/api/transcript',{artifact_id:selectedRecord.id,text:f.get('text')});state.selected=r.id;await afterMutation('Transcript preserved and linked to the original.');},'Attach transcript',true),
  reextract:async()=>{toast('Extracting a new text derivative…');const r=await api('/api/reextract',{artifact_id:selectedRecord.id});state.selected=r.id;await afterMutation('New extraction linked to the original. Earlier findings are preserved.');},
  note:()=>noteDialog(),annotate:()=>noteDialog(state.selected),
  classify:()=>{
    const r=selectedRecord;modal('Review this claim',`<blockquote>${esc(r.statement)}</blockquote>`+selectField('status','Evidence classification',['directly-observed','source-documented','independently-corroborated','reasonably-inferred','hypothetical','contested','contradicted','unresolved','currently-untestable'].map(s=>[s,s.replaceAll('-',' ')]),r.status)+area('rationale','Assessment and evidence rationale',r.rationale,'rows="4" required')+sourceChoices('evidence','Supporting evidence',r.evidence)+sourceChoices('challenges','Challenging evidence',r.challenges),async f=>{await api(`/api/records/${r.id}`,{status:f.get('status'),rationale:f.get('rationale'),evidence:f.getAll('evidence'),challenges:f.getAll('challenges')});await afterMutation('Classification saved; earlier assessment retained.');});
  },
  'edit-entity':()=>{const r=selectedRecord;modal('Edit entity',field('name','Preferred name','text',r.name,'required')+field('entity_type','Entity type','text',r.entity_type)+field('aliases','Aliases (comma separated)','text',r.aliases?.join(', '))+area('description','Identity notes',r.description,'rows="4"'),async f=>{await api(`/api/records/${r.id}`,{...Object.fromEntries(f),title:f.get('name'),aliases:f.get('aliases').split(',').map(s=>s.trim()).filter(Boolean)});await afterMutation('Entity updated; history retained.');});},
  relationship:()=>{
    const nodes=state.records.filter(r=>['artifact','entity','hypothesis'].includes(r.kind)).map(r=>[r.id,label(r)]);
    modal('Propose a relationship',selectField('source','From',nodes,state.selected)+selectField('target','To',nodes,'')+field('relation','Relationship','text','proposed association','required')+selectField('artifact_id','Source evidence (optional)',[['','No source attached'],...state.records.filter(r=>r.kind==='artifact').map(r=>[r.id,r.title])],'')+area('rationale','Why is this connection worth investigating?','','required rows="3"')+'<p class="help">A proposed relationship remains hypothetical. A line on the graph is not verification.</p>',async f=>{await api('/api/relationships',{...Object.fromEntries(f),investigation_id:state.iid});await afterMutation('Proposed relationship saved.');});
  },
  watch:()=>modal('New source watch',field('title','Watch name','text','','required')+area('urls','Source URLs (one per line)','','rows="5" required')+field('interval_minutes','Check every (minutes)','number',60,'min="1" required')+'<p class="help">Monitoring starts immediately and runs while the local server is open.</p>',async f=>{await api('/api/watches',{title:f.get('title'),urls:f.get('urls').split('\n').map(s=>s.trim()).filter(Boolean),interval_minutes:Number(f.get('interval_minutes')),investigation_id:state.iid});state.page='frontier';await afterMutation('Source watch created.');},'Start watch'),
  'operation-detail':()=>{const r=selectedRecord;modal(r.title,`${badge(r.status)}<p>${esc(r.message)}</p>${r.error?`<p class="error-text">${esc(r.error)}</p>`:''}${r.analysis?'<h3>Findings & next questions</h3>'+jsonView(r.analysis.output):''}<h3>Sources & saved results</h3>${views.operationResults(r,state.records)||'<p class="muted">No results saved yet.</p>'}<div class="operation-actions"><button type="button" data-result-sources>Read the sources</button><button type="button" data-result-note>Keep an open question</button><button type="button" data-result-followup="${r.id}">Follow up</button></div><details><summary>Every research step</summary><pre>${esc(JSON.stringify(r,null,2))}</pre></details>`,null,'',true);},
  historical:async()=>{const value=document.querySelector('#as-of').value;if(!value){toast('Choose a date and time first.',true);return;}state.snapshot=new Date(value).toISOString();state.page='weave';state.view='graph';await load();},
  live:async()=>{state.snapshot=null;await load();},
};
function noteDialog(recordId,type='note'){modal(recordId?'Annotate this evidence':type==='open question'?'Keep an open question':'Add a research note',field('title','Title','text','','required')+selectField('note_type','Type',[['note','Research note'],['open question','Open question'],['correction','Correction']],type)+area('body','Your note','','rows="6" required'),async f=>{await api('/api/notes',{...Object.fromEntries(f),record_id:recordId,investigation_id:state.iid});await afterMutation('Note saved in the investigation history.');});}

async function fileBase64(file){const bytes=new Uint8Array(await file.arrayBuffer());let result='';for(let i=0;i<bytes.length;i+=32768)result+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(result);}
async function uploadFiles(files){
  if(!files.length)return;
  const target=document.querySelector('#upload-progress');let successful=0;const failures=[];
  for(const file of files){
    if(target)target.textContent=`Preserving ${successful+failures.length+1}/${files.length}: ${file.name}`;
    try{const r=await api('/api/ingest',{investigation_id:state.iid,name:file.webkitRelativePath||file.name,mime:file.type||undefined,data:await fileBase64(file)});state.selected=r.id;successful++;}
    catch(error){failures.push(`${file.name}: ${error.message}`);}
  }
  state.page='weave';state.view='evidence';await load();
  if(failures.length)modal('Import results',`<p>${successful} files preserved; ${failures.length} failed.</p><ul>${failures.map(e=>`<li>${esc(e)}</li>`).join('')}</ul>`,null);else toast(`${successful} file${successful===1?'':'s'} preserved and indexed.`);
}
function wireDrop(){
  const drop=document.querySelector('#drop-zone');
  drop.addEventListener('dragover',e=>{e.preventDefault();drop.classList.add('dragging');});
  drop.addEventListener('dragleave',()=>drop.classList.remove('dragging'));
  drop.addEventListener('drop',e=>{e.preventDefault();drop.classList.remove('dragging');uploadFiles([...e.dataTransfer.files]);});
  drop.addEventListener('keydown',e=>{if(e.target===drop&&['Enter',' '].includes(e.key)){e.preventDefault();actions.files();}});
  for(const id of ['files-input','folder-input'])document.getElementById(id).onchange=e=>uploadFiles([...e.target.files]);
  document.querySelector('#archive-input').onchange=async e=>{const f=e.target.files[0];if(!f)return;try{const i=await api('/api/import-archive',{data:await fileBase64(f)});state.iid=i.id;state.selected=null;state.page='weave';state.view='graph';await bootstrap();toast('Archive restored as a new investigation.');}catch(error){toast(error.message,true);}};
}

document.addEventListener('click',async e=>{
  const el=e.target.closest('button,a[data-action],tr[data-select],g[data-select]');if(!el||el.dataset.busy)return;
  el.dataset.busy='1';
  try{
    if(el.dataset.action){e.preventDefault();await actions[el.dataset.action]?.();}
    else if(el.dataset.openInvestigation){state.iid=el.dataset.openInvestigation;state.selected=null;state.focusId=undefined;state.query='';state.snapshot=null;state.page='overview';await load();}
    else if(el.dataset.openSource){state.selected=el.dataset.openSource;await navigate('weave','evidence');revealSourceDetails();}
    else if(el.dataset.openOperation){await selectRecord(el.dataset.openOperation);actions['operation-detail']();}
    else if(el.dataset.resultSource){dialog.close();state.selected=el.dataset.resultSource;await navigate('weave','evidence');revealSourceDetails();}
    else if(el.hasAttribute('data-result-sources')){dialog.close();await navigate('weave','evidence');}
    else if(el.hasAttribute('data-result-note')){dialog.close();noteDialog(undefined,'open question');}
    else if(el.dataset.resultFollowup){const objective=state.records.find(r=>r.id===el.dataset.resultFollowup)?.objective||selectedRecord?.objective;researchDialog(objective);}
    else if(el.dataset.nav)await navigate(el.dataset.nav);
    else if(el.dataset.view)await navigate('weave',el.dataset.view);
    else if(el.dataset.select){if(['overview','continue'].includes(state.page)){state.selected=el.dataset.select;await navigate('weave','evidence');}else await selectRecord(el.dataset.select,true);}
    else if(el.dataset.control){await api(`/api/operations/${el.dataset.id}/control`,{action:el.dataset.control});await afterMutation('Operation updated.');}
    else if(el.dataset.fork)researchDialog(state.records.find(r=>r.id===el.dataset.fork).objective);
    else if(el.dataset.tribunal){const h=state.records.find(r=>r.id===el.dataset.tribunal);researchDialog(h.statement||h.title,'tribunal');}
    else if(el.dataset.editHypothesis)hypothesisDialog(state.records.find(r=>r.id===el.dataset.editHypothesis));
    else if(el.dataset.toggleWatch){const w=state.records.find(r=>r.id===el.dataset.toggleWatch);await api(`/api/records/${w.id}`,{enabled:!w.enabled,next_run:new Date().toISOString()});await afterMutation('Watch updated.');}
    else if(el.dataset.checkWatch){const w=state.records.find(r=>r.id===el.dataset.checkWatch);await api('/api/operations',{investigation_id:state.iid,mode:'monitor',objective:w.title,options:{watch_id:w.id}});await afterMutation('Source check queued.');}
    else if(el.dataset.searchSelect){dialog.close();state.iid=el.dataset.iid;state.selected=el.dataset.searchSelect;state.page='weave';state.view='evidence';state.snapshot=null;await load();}
  }catch(error){toast(error.message,true);}
  finally{delete el.dataset.busy;}
});
document.addEventListener('keydown',e=>{
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();searchDialog();}
  if(e.key==='Enter'&&e.target.matches('tr[data-select],g[data-select]'))selectRecord(e.target.dataset.select);
});

document.querySelector('.skip-link').addEventListener('click',e=>{
  e.preventDefault();const main=document.querySelector('#workspace');main?.focus();main?.scrollIntoView({block:'start'});
});
window.addEventListener('popstate',async()=>{
  // Any other fragment (an in-page anchor) is not a screen: put the screen's address back and stay where we are.
  if(location.hash&&!location.hash.startsWith('#/')){history.replaceState(null,'',shownRoute||'#/');return;}
  if(dialog.open)dialog.close();
  const route=readRoute();
  // An address for an investigation this page has not heard of yet (made on another device) is looked up before giving up on it.
  if(route&&!state.investigations?.some(i=>i.id===route.iid))await refreshHome();
  if(!route||!state.investigations?.some(i=>i.id===route.iid)){if(!route)await refreshHome();state.page='home';render();return;}
  state.page=route.page;if(route.view)state.view=route.view;
  try{
    if(route.iid===state.iid){render();if(state.selected)await selectRecord(state.selected);}
    else{state.iid=route.iid;state.selected=null;state.focusId=undefined;state.query='';state.snapshot=null;await load();}
  }catch(error){toast(error.message,true);}
});

let resizeTimer;
window.addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(drawGraph,120);});

setInterval(async()=>{
  if(refreshing||!state.iid||state.snapshot||dialog.open||state.page==='home')return;
  const active=state.records.some(r=>(r.kind==='operation'&&['queued','running'].includes(r.status))||(r.kind==='watch'&&r.enabled));
  if(!active)return;refreshing=true;
  try{const {pulse}=await api(`/api/investigations/${state.iid}/pulse`);const changed=pulse!==state.pulse;if(changed){const data=await api(`/api/investigations/${state.iid}`);state.records=data.records;state.history=data.history;state.conflicts=data.conflicts||[];state.pulse=data.pulse||pulse;updateCounts();const rail=document.querySelector('.journey-rail');if(rail){const held=rail.contains(document.activeElement)?focusKey():null,fresh=document.createElement('div');fresh.innerHTML=journey.caseNavigation(state);rail.replaceWith(fresh.firstElementChild);if(held)app.querySelector(held)?.focus({preventScroll:true});}document.querySelector('#activity-content').innerHTML=views.ledger(state.records,state.history,3);if(['overview','burrow','frontier'].includes(state.page))renderWorkspace();else if(state.page==='weave'&&state.view==='graph')drawGraph();if(state.selected)await selectRecord(state.selected);}}
  catch(error){toast('Could not refresh live operations: '+error.message,true);}finally{refreshing=false;}
},2500);

bootstrap().catch(error=>{app.innerHTML=`<div class="startup-error"><h1>Could not open the evidence store.</h1><p>${esc(error.message)}</p><button onclick="location.reload()">Try again</button></div>`;});
