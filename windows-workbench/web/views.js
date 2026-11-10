import {esc,icon,button,badge,date,label,short,empty,jsonView} from './ui.js';

const TOKEN=/(?:(?<![\p{L}\p{N}])[-−](?=\p{Nd}))?[\p{L}\p{N}]+(?:[-.,:/'’][\p{L}\p{N}]+)*/gu;
// Marks the numbers a conflict turns on. Tokens are counted the way rabbit/conflicts.py counts them.
function markNumbers(statement,positions){
  let out='',last=0,n=-1;
  for(const m of statement.matchAll(TOKEN)){
    if(/\p{L}/u.test(m[0]))continue;
    n++;if(!positions.has(n))continue;
    out+=esc(statement.slice(last,m.index))+`<mark>${esc(m[0])}</mark>`;last=m.index+m[0].length;
  }
  return out+esc(statement.slice(last));
}

export function conflictList(conflicts,records,limit=50){
  if(!conflicts?.length)return '';
  const all=conflicts.length;conflicts=conflicts.slice(0,limit);
  const title=id=>label(records.find(r=>r.id===id));
  return `<section id="conflicts" class="conflicts"><div class="section-heading"><div><h2>Where sources disagree</h2><p>The same sentence appears in two sources with a different number or date. Read both passages before deciding which to trust.</p></div><span class="count">${all}</span></div>${conflicts.map(c=>{const positions=new Set(c.differences.map(d=>d.position));return `<article class="conflict">${[0,1].map(side=>`<button class="conflict-side" data-select="${c.claims[side]}"><small>${esc(title(c.artifacts[side]))}</small><span>${markNumbers(c.statements[side],positions)}</span></button>`).join('')}</article>`;}).join('')}${all>conflicts.length?`<p class="muted claim-tally">Showing ${conflicts.length} of ${all}. <button class="text-button" data-action="more-conflicts">Show ${Math.min(50,all-conflicts.length)} more</button></p>`:''}</section>`;
}

export function claimRows(records,{claimQuery='',claimStatus='',claimSource='',claimLimit=200}={}){
  const words=claimQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const titles=new Map(records.filter(r=>r.kind==='artifact').map(a=>[a.id,a.title]));
  const all=records.filter(r=>r.kind==='claim');
  const shown=all.filter(c=>(!claimStatus||c.status===claimStatus)&&(!claimSource||c.artifact_id===claimSource)&&words.every(w=>c.statement.toLowerCase().includes(w)));
  if(!shown.length)return `<p class="muted claim-tally" role="status">${all.length?'No claim matches these filters.':'No claims yet. They appear when a source with readable text is added.'}</p>`;
  return shown.slice(0,claimLimit).map(c=>`<button class="claim-row" data-select="${c.id}">${badge(c.status)}<span>${esc(c.statement)}</span><small>${esc(short(titles.get(c.artifact_id)||'',30))} · p. ${esc(c.anchor?.page||'—')} · line ${esc(c.anchor?.line||'—')}</small>${icon('arrow')}</button>`).join('')+`<p class="muted claim-tally" role="status">${shown.length===all.length?`${all.length} claim${all.length===1?'':'s'}`:`${shown.length} of ${all.length} claims match`}${shown.length>claimLimit?`, showing the first ${claimLimit}. <button class="text-button" data-action="more-claims">Show ${Math.min(200,shown.length-claimLimit)} more</button>`:'.'}</p>`;
}

export function evidenceView(records, options={}) {
  const artifacts=records.filter(r=>r.kind==='artifact');
  if(!artifacts.length) return empty('Every fragment is an entry point.','Drop a document, paste a passage, or preserve a webpage to begin.');
  const claims=records.filter(r=>r.kind==='claim'),statuses=[...new Set(claims.map(c=>c.status))].sort();
  const filters=claims.length?`<div class="claim-filter"><label class="graph-search">${icon('search')}<input id="claim-search" type="search" placeholder="Filter by words in the claim…" value="${esc(options.claimQuery||'')}" aria-label="Filter claims by words"></label><select id="claim-status" aria-label="Filter claims by classification"><option value="">Every classification</option>${statuses.map(s=>`<option value="${esc(s)}" ${s===options.claimStatus?'selected':''}>${esc(s.replaceAll('-',' '))}</option>`).join('')}</select><select id="claim-source" aria-label="Filter claims by source"><option value="">Every source</option>${artifacts.map(a=>`<option value="${a.id}" ${a.id===options.claimSource?'selected':''}>${esc(short(a.title,60))}</option>`).join('')}</select></div>`:'';
  return `<div class="section-heading"><div><h2>Your sources</h2><p>Original sources, preserved independently of interpretation.</p></div>${button('drop','Add evidence','plus','primary')}</div><div class="table-wrap"><table><thead><tr><th>Source</th><th>Extraction</th><th>Acquired</th><th>Integrity</th></tr></thead><tbody>${artifacts.map(a=>`<tr data-select="${a.id}" tabindex="0"><td><div class="source-name">${icon('file')}<div><strong>${esc(a.title)}</strong><small>${esc(a.url||a.filename)}</small></div></div></td><td>${badge(a.status)}<small>${esc(a.extraction.method)}</small></td><td>${date(a.created_at)}</td><td><code>${esc(String(a.sha256).slice(0,10))}…</code><small>${(a.size/1024).toFixed(1)} KB</small></td></tr>`).join('')}</tbody></table></div>${conflictList(options.conflicts,records,options.conflictLimit)}<div class="section-heading"><div><h2>What the sources say</h2><p>What each source says. These are candidates for review, not verified facts.</p></div><span class="count">${claims.length}</span></div>${filters}<div id="claim-list" class="claim-list">${claimRows(records,options)}</div>`;
}

export function timelineView(records) {
  const events=records.filter(r=>r.kind==='event').sort((a,b)=>a.date.localeCompare(b.date));
  if(!events.length)return empty('The chronology starts with a source.','Dates found in your evidence will appear here with their original passages.');
  return `<div class="section-heading"><div><h2>Dates in your sources</h2><p>Source date mentions. A date in a document does not establish an event.</p></div></div><div class="timeline">${events.map(e=>`<button class="timeline-item" data-select="${e.id}"><time>${esc(e.date)}</time><span class="timeline-dot"></span><div><strong>${esc(e.title)}</strong><small>${esc(label(records.find(r=>r.id===e.artifact_id)))} · ${esc(e.precision)} precision</small></div></button>`).join('')}</div>`;
}

export function mapView(records) {
  const locations=records.filter(r=>r.kind==='location');
  return `<div class="section-heading"><div><h2>Places in your sources</h2><p>Explicit coordinate candidates · longitude / latitude grid</p></div></div><div class="geo-canvas"><svg viewBox="0 0 900 450" role="group" aria-label="Longitude latitude plot">${Array.from({length:13},(_,i)=>`<line x1="${i*75}" y1="0" x2="${i*75}" y2="450"/><text x="${i*75+4}" y="440">${i*30-180}°</text>`).join('')}${Array.from({length:7},(_,i)=>`<line x1="0" y1="${i*75}" x2="900" y2="${i*75}"/><text x="5" y="${i*75+16}">${90-i*30}°</text>`).join('')}${locations.map(l=>`<g data-select="${l.id}" tabindex="0" role="button" aria-label="Inspect coordinate ${esc(l.title)}"><circle cx="${(l.longitude+180)*2.5}" cy="${(90-l.latitude)*2.5}" r="8"/><text class="location-label" x="${Math.min(730,(l.longitude+180)*2.5+14)}" y="${(90-l.latitude)*2.5-10}">${esc(l.title)}</text></g>`).join('')}</svg></div><div class="callout">${icon('map')}<p>${locations.length?`${locations.length} coordinate candidate${locations.length===1?'':'s'} extracted. Select a point to inspect its source. Spatial proximity is not evidence of a connection.`:'No coordinates found yet. Import source text containing explicit latitude, longitude pairs to plot them.'} This view uses a coordinate grid; a geographic basemap is not connected.</p></div>`;
}

export function operationsView(records) {
  const operations=records.filter(r=>r.kind==='operation' && !r.parent_id).reverse();
  return `<div class="section-heading"><div><h2>Follow the leads.</h2><p>Follow a question. Preserve every source and every unfinished trail.</p></div>${button('research','Start research','play','primary')}</div><div class="callout">${icon('burrow')}<p>Research follows supplied URLs, linked references, and a configured search provider. Depth and request budgets are visible for each operation.</p></div>${operations.length?operations.map(o=>`<article class="operation"><div class="operation-top"><button class="text-button" data-select="${o.id}"><h3>${esc(o.title)}</h3></button>${badge(o.status)}</div><p>${esc(o.message||'Waiting')}</p><div class="operation-meta"><span>${esc(o.mode)} · ${date(o.created_at)}</span><span>${records.filter(r=>r.parent_id===o.id).length} tool actions</span></div><div class="operation-actions"><button data-open-operation="${o.id}" class="accent">${['complete','partial'].includes(o.status)?'Read findings':'Open progress & details'}</button><button data-select="${o.id}">See research steps</button>${['queued','running'].includes(o.status)?`<button data-control="pause" data-id="${o.id}">${icon('pause')}Pause</button>`:''}${['paused','failed','blocked'].includes(o.status)||(o.mode==='tribunal'&&o.status==='partial')?`<button data-control="resume" data-id="${o.id}">${icon('play')}Resume</button>`:''}${!['complete','cancelled','partial'].includes(o.status)?`<button data-control="cancel" data-id="${o.id}">Stop</button>`:''}<button data-fork="${o.id}">Follow up</button></div></article>`).join(''):empty('There is always another question.','Launch a bounded research branch from a question or a source URL.','research','Start research')}`;
}

export function operationResults(record,records){
  if(!Array.isArray(record.output))return jsonView(record.output);
  return record.output.map(item=>{
    if(item?.artifact_id){
      const source=records.find(r=>r.id===item.artifact_id);
      return `<article class="result-source"><button type="button" class="source-preview-row" data-result-source="${esc(item.artifact_id)}">${icon('file')}<strong>${esc(source?.title||item.title||'Collected source')}</strong><span>Read source ${icon('arrow')}</span></button>${item.url?`<p class="muted">${esc(item.url)}</p>`:''}${item.duplicate?'<p class="help">This source was already preserved in the investigation.</p>':''}</article>`;
    }
    if(item?.error)return `<section class="analysis-section"><h4>One lead could not be completed</h4><p>${esc(item.task?.url||item.task?.query||'Research step')}</p><p class="error-text">${esc(item.error)}</p></section>`;
    if(item?.results)return `<section class="analysis-section"><h4>Search leads: ${esc(item.search||'source discovery')}</h4>${item.results.map(r=>`<p><a href="${esc(r.url)}" target="_blank" rel="noreferrer">${esc(r.title||r.url)}</a></p>`).join('')}<p class="help">${esc(item.note||'Search results are leads to inspect.')}</p></section>`;
    return jsonView(item);
  }).join('');
}

export function tribunalView(records) {
  const hypotheses=records.filter(r=>r.kind==='hypothesis');
  return `<div class="section-heading"><div><h2>Challenge an interpretation.</h2><p>Competing explanations. Inspectable disagreements.</p></div>${button('hypothesis','New hypothesis','plus','primary')}</div><div class="callout">${icon('tribunal')}<p>Five independent model reviews examine support, contradictions, source lineage, context, and methodology. An adjudicator compares them without erasing dissent. Model agreement is not independent evidence.</p></div>${hypotheses.length?hypotheses.map(h=>`<article class="hypothesis"><div class="operation-top"><button class="text-button" data-select="${h.id}"><h3>${esc(h.title)}</h3></button>${badge(h.status)}</div><p>${esc(h.statement)}</p><div class="falsification"><small>WHAT WOULD CHALLENGE THIS?</small><p>${esc(h.falsification||'No falsification criteria recorded yet.')}</p></div><div class="operation-meta"><span>${h.support?.length||0} supporting · ${h.challenge?.length||0} challenging sources</span></div><div class="operation-actions"><button data-select="${h.id}">Inspect hypothesis</button><button class="accent" data-tribunal="${h.id}">${icon('tribunal')}Convene Tribunal</button><button data-edit-hypothesis="${h.id}">Edit evidence</button></div></article>`).join(''):empty('Keep a possibility open.','Record an explanation, attach evidence, and define what would change your mind.','hypothesis','New hypothesis')}`;
}

export function echoView(records, history) {
  const notes=records.filter(r=>r.kind==='note');
  return `<div class="section-heading"><div><h2>Notes & open questions</h2><p>Nothing important disappears when an investigation pauses.</p></div>${button('note','Add note','plus','primary')}</div><div class="memory-tools">${button('search','Search all investigations','search')}${button('history','Inspect revision history','clock')}<label class="inline-label">Graph as of <input id="as-of" type="datetime-local" aria-label="Historical graph time"></label>${button('historical','Open snapshot','graph')}</div><h3 class="subheading">Notes & open questions</h3>${notes.map(n=>`<button class="note-row" data-select="${n.id}">${icon('note')}<div><small>${esc(n.note_type||'note')}</small><strong>${esc(n.title)}</strong><p>${esc(n.body)}</p></div></button>`).join('')||'<p class="muted">Your notes and unresolved questions will appear here.</p>'}<h3 class="subheading">Recent changes</h3>${ledger(records,history,20)}`;
}

export function frontierView(records) {
  const watches=records.filter(r=>r.kind==='watch');
  const briefings=records.filter(r=>r.kind==='operation' && r.mode==='monitor').reverse();
  return `<div class="section-heading"><div><h2>Watch for changes.</h2><p>Notice what changes. Keep the source and the trail.</p></div>${button('watch','New source watch','plus','primary')}</div><div class="callout">${icon('clock')}<p>Watches retrieve the URLs you choose while this app's local server is running. Each run preserves changed originals and records failures. Pausing a watch leaves its research history intact.</p></div>${watches.map(w=>`<article class="operation"><div class="operation-top"><h3>${esc(w.title)}</h3>${badge(w.enabled?'monitoring':'paused')}</div><p class="source-urls">${w.urls.map(esc).join('<br>')}</p><div class="operation-meta"><span>Every ${esc(w.interval_minutes)} minutes</span><span>Last checked ${date(w.last_run)}</span><span>Next ${date(w.next_run)}</span></div><div class="operation-actions"><button data-toggle-watch="${w.id}">${w.enabled?'Pause watch':'Resume watch'}</button><button data-check-watch="${w.id}">Check now</button></div>${w.last_error?`<p class="error-text">${esc(w.last_error)}</p>`:''}</article>`).join('')||empty('Keep an eye on the horizon.','Watch source URLs for changes and preserve each version.','watch','New source watch')}<h3 class="subheading">Discovery briefings</h3>${briefings.map(b=>`<button class="note-row" data-select="${b.id}">${icon('frontier')}<div><strong>${esc(b.title)}</strong><p>${esc(b.message)}</p><small>${date(b.created_at)} · ${esc(b.status)}</small></div></button>`).join('')||'<p class="muted">Briefings appear after a watch retrieves its sources.</p>'}`;
}

export function dropView() {
  return `<div class="section-heading"><div><h2>Add something to investigate.</h2><p>Choose a source below. Once it’s saved, you can read its passages or start research.</p></div></div><div id="drop-zone" class="drop-zone" tabindex="0" role="button" aria-label="Choose evidence files">${icon('drop')}<h2>Bring your source material.</h2><p>Drop documents, images, recordings, or a whole collection here.</p><div class="drop-actions">${button('files','Choose files','file','primary')}${button('folder','Choose a folder','burrow')}</div><small>Originals stay local. Every finding keeps its source.</small></div><div class="intake-options"><button data-action="paste">${icon('note')}<strong>Paste a passage</strong><span>Text, notes, code, or coordinates</span>${icon('arrow')}</button><button data-action="urls">${icon('link')}<strong>Preserve a webpage</strong><span>One URL or a collection of sources</span>${icon('arrow')}</button><button data-action="restore">${icon('echo')}<strong>Restore an investigation</strong><span>Reopen a portable research archive</span>${icon('arrow')}</button></div><div class="callout">${icon('file')}<p>Text, webpages, searchable PDFs, DOCX, ODT, and XLSX can be extracted here. Images, audio, video, and other formats are preserved intact; attach a transcript when automated extraction is unavailable.</p></div><input id="files-input" type="file" multiple hidden><input id="folder-input" type="file" webkitdirectory multiple hidden><input id="archive-input" type="file" accept=".zip" hidden><div id="upload-progress" aria-live="polite"></div>`;
}

export function ledger(records, history, limit=5) {
  const byId=new Map(records.map(r=>[r.id,r]));
  return `<div class="ledger-list">${history.slice(0,limit).map(h=>`<button class="ledger-row" data-select="${h.record_id}"><time>${date(h.at)}</time><span class="ledger-action">${esc(h.action)}</span><span>${esc(label(byId.get(h.record_id))||'Investigation updated')}</span></button>`).join('')||'<p class="muted">Import evidence to start the record.</p>'}</div>`;
}

export function inspector(record, records) {
  if(!record)return `<div class="inspector-empty">${icon('search')}<h3>Follow the evidence.</h3><p>Select a node, claim, or source to inspect its provenance.</p></div>`;
  const source=record.kind==='artifact'?record:records.find(r=>r.id===record.artifact_id);
  let content=`<div class="inspector-title">${icon(record.kind==='entity'?'entity':record.kind==='operation'?'burrow':'file')}<div><h2>${esc(label(record))}</h2><small>${esc(record.kind.toUpperCase())} · ${record.id.slice(0,8)}</small></div></div>${badge(record.status)}`;
  if(record.kind==='artifact') {
    const passage=record.segments?.find(s=>s.text.length>60)?.text||record.text?.slice(0,400);
    content+=`<h3>Original passage</h3><blockquote>${esc(passage||'No text extracted. The original file is preserved.')}</blockquote><h3>Provenance</h3><dl class="provenance"><dt>Source</dt><dd>${record.url?`<a href="${esc(record.url)}" target="_blank" rel="noreferrer">${esc(short(record.url,45))}</a>`:'User supplied'}</dd><dt>Acquired</dt><dd>${date(record.created_at)}</dd><dt>Original</dt><dd>${esc(record.filename)}</dd><dt>Extraction</dt><dd>${esc(record.extraction.method)}</dd><dt>SHA-256</dt><dd class="hash" title="${record.sha256}">${record.sha256}</dd></dl>${record.extraction.warnings.map(w=>`<p class="notice">${esc(w)}</p>`).join('')}<div class="inspector-actions"><button data-action="read-source">Read full source</button><a class="button" href="/api/original/${record.id}">${icon('download')}Original file</a><button data-action="transcript">Attach transcript</button></div>`;
    if(record.acquisition?.original_id){const original=records.find(r=>r.id===record.acquisition.original_id);content+=`<h3>Derived from original</h3><button class="source-link" data-select="${esc(record.acquisition.original_id)}">${icon('file')}${esc(label(original))}${icon('arrow')}</button><small>${esc(record.acquisition.method)}</small>`;}
  } else if(['claim','event','location','relationship'].includes(record.kind)) {
    content+=`<h3>Source passage</h3><blockquote>${esc(record.anchor?.quote||record.statement||record.title||record.derivation)}</blockquote>${source?`<button class="source-link" data-select="${source.id}">${icon('file')}${esc(source.title)}${icon('arrow')}</button>`:''}<dl class="provenance"><dt>Location</dt><dd>Page ${esc(record.anchor?.page||'—')} · line ${esc(record.anchor?.line||'—')}</dd><dt>Method</dt><dd>${esc(record.method||record.derivation||'Literal text extraction')}</dd></dl><p>${esc(record.rationale||record.interpretation||record.description||'This relationship remains open to review.')}</p>${record.kind==='claim'?button('classify','Review classification','tribunal'):''}`;
  } else if(record.kind==='entity') {
    content+=`<p>${esc(record.description)}</p><h3>Source occurrences</h3>${records.filter(r=>r.kind==='relationship'&&r.target===record.id).map(r=>`<button class="source-link" data-select="${r.id}">${icon('file')}${esc(label(records.find(a=>a.id===r.source)))}${icon('arrow')}</button>`).join('')}<h3>Aliases</h3><p>${esc(record.aliases?.join(', ')||'No aliases recorded')}</p>${button('edit-entity','Edit entity','note')}`;
  } else if(record.kind==='hypothesis') {
    content+=`<p>${esc(record.statement)}</p><h3>Falsification criteria</h3><p>${esc(record.falsification||'Not yet specified')}</p><h3>Supporting evidence</h3>${(record.support||[]).map(id=>`<button class="source-link" data-select="${esc(id)}">${icon('file')}${esc(label(records.find(r=>r.id===id)))}</button>`).join('')||'<p class="muted">None attached</p>'}<h3>Challenging evidence</h3>${(record.challenge||[]).map(id=>`<button class="source-link" data-select="${esc(id)}">${icon('file')}${esc(label(records.find(r=>r.id===id)))}</button>`).join('')||'<p class="muted">None attached</p>'}<button data-tribunal="${record.id}" class="accent">${icon('tribunal')}Convene Tribunal</button>`;
  } else if(record.kind==='operation') {
    content+=`<p>${esc(record.message)}</p><h3>Research settings</h3><dl class="provenance"><dt>Mode</dt><dd>${esc(record.mode)}</dd><dt>Model</dt><dd>${esc(record.model||'No model selected')}</dd><dt>Requests</dt><dd>${esc(record.usage?.requests??'—')} / ${esc(record.options?.budget??'—')}</dd><dt>Depth</dt><dd>${esc(record.options?.depth??'—')}</dd></dl><h3>Tool activity</h3>${records.filter(r=>r.parent_id===record.id).map(r=>`<button class="tool-row" data-select="${r.id}"><span>${esc(r.title)}</span>${badge(r.status)}</button>`).join('')}<button data-action="operation-detail">Read findings & full details</button>${record.error?`<p class="error-text">${esc(record.error)}</p>`:''}`;
  } else if(record.kind==='note') {
    content+=`<p class="note-content">${esc(record.body)}</p><small>${date(record.created_at)}</small>`;
  }
  const attached=records.filter(r=>r.kind==='note'&&r.record_id===record.id);
  if(attached.length)content+=`<h3>Notes on this</h3>${attached.map(n=>`<button class="source-link" data-select="${n.id}">${icon('note')}${esc(n.title)}${icon('arrow')}</button>`).join('')}`;
  if(record.kind==='note'&&record.record_id){const about=records.find(r=>r.id===record.record_id);if(about)content+=`<h3>Written about</h3><button class="source-link" data-select="${about.id}">${icon('file')}${esc(short(label(about),60))}${icon('arrow')}</button>`;}
  content+=`<div class="inspector-bottom">${['artifact','entity','hypothesis'].includes(record.kind)?button('neighborhood','Expand neighborhood','graph'):''}${record.kind==='artifact'?button('reextract','Extract again','file'):''}${button('annotate','Add annotation','note')}</div>`;
  return content;
}
