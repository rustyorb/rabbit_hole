import {esc, label, short} from './ui.js';

export function graph(container, records, selected, select, options={}) {
  let nodes=records.filter(r=>['artifact','entity','hypothesis'].includes(r.kind));
  const totalGraph=nodes.length;
  if(options.focusId){
    const neighborhood=new Set([options.focusId]);
    records.filter(r=>r.kind==='relationship'&&(r.source===options.focusId||r.target===options.focusId)).forEach(r=>{neighborhood.add(r.source);neighborhood.add(r.target);});
    nodes=nodes.filter(n=>neighborhood.has(n.id));
    // A source can name hundreds of things and only eight fit around it: show the ones it mentions most.
    const weight=new Map();
    records.filter(r=>r.kind==='relationship'&&(r.source===options.focusId||r.target===options.focusId)).forEach(r=>{const other=r.source===options.focusId?r.target:r.source;weight.set(other,(weight.get(other)||0)+(r.occurrences||1));});
    nodes.sort((a,b)=>a.id===options.focusId?-1:b.id===options.focusId?1:(weight.get(b.id)||0)-(weight.get(a.id)||0)||label(a).localeCompare(label(b)));
  }
  if (options.filter) nodes=nodes.filter(r=>r.kind===options.filter);
  if (options.query) nodes=nodes.filter(r=>label(r).toLowerCase().includes(options.query.toLowerCase()));
  const total=nodes.length; nodes=nodes.slice(0,options.focusId?9:(options.limit||120));
  const ids=new Set(nodes.map(n=>n.id));
  const edges=records.filter(r=>r.kind==='relationship' && ids.has(r.source) && ids.has(r.target));
  const compact=container.clientWidth<600;
  const layoutKey=`rh-layout-${options.iid}${compact?'-compact':''}`;
  const allPositions=JSON.parse(localStorage.getItem(layoutKey)||'{}');
  const cols=Math.min(5,Math.max(1,Math.ceil(Math.sqrt(nodes.length*1.4))));
  const width=options.focusId?Math.max(300,container.clientWidth):Math.max(600,cols*220+40), height=options.focusId?Math.max(440,container.clientHeight):Math.max(590,Math.ceil(nodes.length/cols)*140+70);
  const nodeWidth=compact&&options.focusId?Math.min(160,width/2-16):184;
  const byId=new Map();
  nodes.forEach((n,i)=> {
    const angle=(i-1)*Math.PI*2/Math.max(1,nodes.length-1)-Math.PI/2;
    const x=options.focusId?(compact?(i===0?width/2:width*((i-1)%2===0?.25:.75)):(i===0?width/2:width/2+(width/2-108)*Math.cos(angle))):130+(i%cols)*220;
    const y=options.focusId?(compact?(i===0?45:125+Math.floor((i-1)/2)*(height-245)/Math.max(1,Math.ceil((nodes.length-1)/2)-1)):(i===0?height/2:height/2+(height/2-75)*Math.sin(angle))):90+Math.floor(i/cols)*140;
    byId.set(n.id,{...n,x:allPositions[n.id]?.x??x,y:allPositions[n.id]?.y??y});
  });
  const nodeList=[...byId.values()];
  let transform=options.transform || {x:0,y:0,scale:1};
  let svg,layer,drag=null,moved=false;
  const edgePath=e=>{
    const s=byId.get(e.source),t=byId.get(e.target);
    return `M${s.x} ${s.y} C${s.x} ${(s.y+t.y)/2},${t.x} ${(s.y+t.y)/2},${t.x} ${t.y}`;
  };
  container.innerHTML=`<svg class="network ${compact?'compact':''}" viewBox="0 0 ${width} ${height}" role="group" aria-label="Evidence graph. Select a node to inspect its source. Drag to arrange. Hold Control and scroll to zoom.">
    <defs><marker id="arrowhead" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0L6 3 0 6" fill="#59646f"/></marker></defs>
    <g class="graph-layer"><g class="edges">${edges.map(e=>`<g data-edge="${e.id}"><path d="${edgePath(e)}" class="edge"/><text class="edge-label" x="${(byId.get(e.source).x+byId.get(e.target).x)/2}" y="${(byId.get(e.source).y+byId.get(e.target).y)/2-8}">${esc(e.relation)}</text></g>`).join('')}</g>
    ${nodeList.map(n=>`<g class="graph-node ${n.kind} ${selected===n.id?'selected':''}" data-node="${n.id}" transform="translate(${n.x-nodeWidth/2},${n.y-29})" tabindex="0" role="button" aria-label="Inspect ${esc(label(n))}"><rect width="${nodeWidth}" height="58" rx="6"/><circle cx="14" cy="23" r="4"/><svg class="node-text" width="${nodeWidth-8}" height="58"><text class="node-title" x="25" y="25">${esc(short(label(n),compact?18:22))}</text><text class="node-kind" x="25" y="43">${esc(n.kind==='entity'?'NAME CANDIDATE':n.kind.toUpperCase())}</text></svg><title>${esc(label(n))}</title></g>`).join('')}
    </g></svg><div class="graph-foot"><span>${nodes.length} of ${totalGraph} nodes${options.focusId&&total>nodes.length?', most mentioned first':''} · ${edges.length} sourced relationships</span>${options.focusId?'<button type="button" data-action="full-graph">Show full graph</button>':total>nodes.length?'<button type="button" data-action="more-nodes">Show more</button>':''}<span>Drag to arrange · Ctrl + scroll to zoom</span></div>`;
  svg=container.querySelector('svg'); layer=svg.querySelector('.graph-layer');
  const updateTransform=()=>layer.setAttribute('transform',`translate(${transform.x},${transform.y}) scale(${transform.scale})`);
  updateTransform();
  const point=e=>{const p=svg.createSVGPoint();p.x=e.clientX;p.y=e.clientY;return p.matrixTransform(svg.getScreenCTM().inverse());};
  const repaint=()=>{
    nodeList.forEach(n=>svg.querySelector(`[data-node="${n.id}"]`).setAttribute('transform',`translate(${n.x-nodeWidth/2},${n.y-29})`));
    edges.forEach(e=>{const g=svg.querySelector(`[data-edge="${e.id}"]`);g.querySelector('path').setAttribute('d',edgePath(e));const text=g.querySelector('text');text.setAttribute('x',(byId.get(e.source).x+byId.get(e.target).x)/2);text.setAttribute('y',(byId.get(e.source).y+byId.get(e.target).y)/2-8);});
  };
  svg.addEventListener('pointerdown',e=>{const p=point(e);const node=e.target.closest('[data-node]');drag={id:node?.dataset.node,x:p.x,y:p.y};moved=false;svg.setPointerCapture(e.pointerId);});
  svg.addEventListener('pointermove',e=>{if(!drag)return;const p=point(e),dx=p.x-drag.x,dy=p.y-drag.y;if(Math.abs(dx)+Math.abs(dy)>1)moved=true;if(drag.id){const n=byId.get(drag.id);n.x+=dx/transform.scale;n.y+=dy/transform.scale;repaint();}else{transform.x+=dx;transform.y+=dy;updateTransform();}drag.x=p.x;drag.y=p.y;});
  svg.addEventListener('pointerup',()=>{if(drag?.id){if(moved){const n=byId.get(drag.id);allPositions[n.id]={x:n.x,y:n.y};localStorage.setItem(layoutKey,JSON.stringify(allPositions));}else select(drag.id);}drag=null;});
  svg.addEventListener('pointercancel',()=>drag=null);
  svg.addEventListener('keydown',e=>{if(['Enter',' '].includes(e.key)&&e.target.dataset.node){e.preventDefault();select(e.target.dataset.node);}});
  const zoom=(factor,center={x:width/2,y:height/2})=>{const next=Math.max(.2,Math.min(4,transform.scale*factor));const ratio=next/transform.scale;transform.x=center.x-(center.x-transform.x)*ratio;transform.y=center.y-(center.y-transform.y)*ratio;transform.scale=next;updateTransform();};
  // A plain wheel scrolls the page past the graph; with Control (or a pinch, which browsers report the same way) it zooms.
  svg.addEventListener('wheel',e=>{if(!e.ctrlKey&&!e.metaKey)return;e.preventDefault();zoom(e.deltaY<0?1.1:.9,point(e));},{passive:false});
  return {zoom,fit(){transform.x=0;transform.y=0;transform.scale=1;updateTransform();},select(id){svg.querySelectorAll('[data-node]').forEach(n=>n.classList.toggle('selected',n.dataset.node===id));},transform};
}
