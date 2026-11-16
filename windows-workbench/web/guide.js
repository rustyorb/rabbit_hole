// The rabbit guide. The bunny in the wordmark hops out, stands by the thing it is talking about,
// and hops back into the logo. It lives on <body>, outside #app, because #app is redrawn whole.
import {api,esc} from './ui.js';

const BUNNY_W=60,BUNNY_H=103,INSET=18,EDGE=12;
// His poses are a sprite sheet drawn in AniCraft (motion/build_rabbit_guide.py makes it and prints
// this table): cells 100 x 124, 12 to a row, 24 a second. Each clip starts and ends on the logo shape.
const CELL_W=100,CELL_H=124,COLUMNS=12,FPS=24;
const HOP_RIGHT=0,HOP_LEFT=25,CROUCH=4,TOUCHDOWN=14,HOP_END=24,TWITCH=50,TWITCH_END=69,THINK=70,THINK_FRAMES=32;
const RISE='cubic-bezier(0.5, 1, 0.89, 1)',FALL='cubic-bezier(0.11, 0, 0.5, 0)';
const still=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
const remember=(key,value)=>{try{if(value===undefined)return localStorage.getItem(key);localStorage.setItem(key,value);}catch{return null;}};

// Every place the rabbit can stand. `label` is what a model is told the place is; `tour` is what the
// rabbit says there on the walkthrough (places without it are only reachable by a question).
const spots={
  home:state=>[
    {id:'start-box',sel:'#starting-point',inside:true,label:'The starting point box: type a question, a link or a name here to begin a new investigation',tour:'This is the top of the hole. Type a question, paste a link, or drop a name, then press Start investigation.'},
    {id:'add-files',sel:'[data-action="start-files"]',label:'Add files instead: begin an investigation from files on this computer',tour:'Already holding something? Add files here instead. I keep every original exactly as it arrived.'},
    {id:'trail',sel:'.flow-guide',label:'The four steps every investigation follows',tour:'Every investigation runs the same trail: collect sources, follow leads, examine what turned up, pick it up later.'},
    {id:'investigations',sel:'.investigation-cards',label:'The list of investigations already started; clicking one opens it',tour:'Everything you have started lives down here. Click one to drop back in where you left off.'},
    {id:'search',sel:'.site-header [data-action="search"]',label:'Search everything: searches across every investigation',tour:'Search everything looks through every investigation at once. Ctrl+K opens it from anywhere.'},
    {id:'settings',sel:'.site-header [data-action="settings"]',label:'Settings: connect a model and a web search',tour:model(state)?`Settings is where the model and web search are connected. You are on ${model(state)} right now.`:'Settings is where you connect a model. Research, the Tribunal and I all need one to think.'},
    {id:'restore',sel:'[data-action="home-restore"]',label:'Restore an investigation from an archive file'},
  ],
  investigation:()=>[
    {id:'steps',sel:'.journey-rail',label:'The four steps of this investigation, each showing what it holds so far',tour:'This is your trail for this investigation. Each step tells you what it holds so far.'},
    {id:'add-sources',sel:'.case-actions [data-action="drop"]',label:'Add sources: add links, files or pasted text to this investigation',tour:'Feed me here: links, files, pasted text. The originals are kept untouched.'},
    {id:'sources',sel:'.case-nav [data-nav="sources"]',label:'Sources: read every source, its passages and claims, and compare where sources disagree',tour:'Sources is where you read the passages and the claims pulled from them. Where two sources disagree, it shows up here.'},
    {id:'research',sel:'.case-nav [data-nav="burrow"]',label:'Research: start and follow research runs on a question',tour:'Research follows a question through web pages, step by step, and files what it finds.'},
    {id:'connections',sel:'.case-nav [data-nav="weave"]',label:'Connections: the graph of sources, names and claims, with timeline, map and dossier',tour:'Connections is the map of it all: who and what is linked, plus a timeline and a dossier.'},
    {id:'challenge',sel:'.case-nav [data-nav="tribunal"]',label:'Challenge: write hypotheses and have model reviewers argue them against the evidence',tour:'Challenge is where you write a hypothesis and let model reviewers argue it against the evidence.'},
    {id:'notes',sel:'.case-nav [data-nav="echo"]',label:'Notes: open questions, corrections and working interpretations'},
    {id:'watch',sel:'.case-nav [data-nav="frontier"]',label:'Watch: check chosen source addresses on a schedule and report changes',tour:'Watch keeps an eye on the addresses you choose and tells you when one changes.'},
    {id:'overview',sel:'.case-nav [data-nav="overview"]',label:'Overview: where this investigation stands and the next step'},
    {id:'export',sel:'.case-actions [data-action="export"]',label:'Export: save a dossier or a complete archive with the original files'},
    {id:'details',sel:'.case-actions [data-action="details"]',label:'Edit details: rename or archive this investigation'},
    {id:'start-research',sel:'#workspace-content [data-action="research"]',label:'Start research: opens the form that starts a research run'},
    {id:'model-status',sel:'.model-status',label:'Shows which model is connected, or that none is'},
    {id:'all-investigations',sel:'.back-link',label:'All investigations: back to the home screen'},
    {id:'search',sel:'.site-header [data-action="search"]',label:'Search everything: searches across every investigation'},
    {id:'settings',sel:'.site-header [data-action="settings"]',label:'Settings: connect a model and a web search'},
  ],
};
const model=state=>state.settings?.provider!=='none'&&state.settings?.model||'';

export function initGuide(getState){
  const root=document.createElement('div');root.id='guide';
  root.innerHTML=`<div class="guide-ring" hidden></div><div class="guide-unit" hidden><button type="button" class="guide-rabbit" data-guide="home" aria-label="Send the rabbit back to the logo"><span class="guide-bunny"><img src="/assets/rabbit-guide.png" alt=""></span></button><section class="guide-card" role="dialog" aria-label="The rabbit guide"></section></div>`;
  // Straight after the skip link, so his card is early in the Tab order while he is out.
  document.querySelector('.skip-link').after(root);
  const ring=root.querySelector('.guide-ring'),unit=root.querySelector('.guide-unit'),bunny=unit.querySelector('.guide-bunny'),sheet=bunny.firstChild,card=unit.querySelector('.guide-card');
  let mode='logo',target=null,stance=null,pos=null,flight=null,arc=null,reel=0,flick=0,pondering=false,serial=0,steps=[],step=0,log=[],waiting=false,byeTimer=0,route=location.hash;

  const screen=()=>getState().page==='home'?'home':'investigation';
  const here=()=>spots[screen()](getState());
  const find=spot=>{const el=spot&&document.querySelector(spot.sel);return el&&el.getClientRects().length?el:null;};
  const logo=()=>document.querySelector('.wordmark-bunny');
  const out=()=>mode!=='logo';
  const tf=p=>`translate(${p.x}px,${p.y}px) scale(${p.s})`;

  // Where the unit goes: under the thing it points at, above it when there is no room below,
  // beside it when neither fits; with nothing to point at, the bottom right corner.
  // He stands at the right end of the thing, the card hanging to his left, because the page's
  // headings and labels start on the left. Near the left edge, where that card would not fit,
  // he stands at the left end with the card to his right.
  // Which of those he chose is kept in `stance` until he hops again or the window is resized, so
  // scrolling carries him along with the thing instead of making him choose again and jump.
  function place(){
    const w=unit.offsetWidth,h=unit.offsetHeight,vw=document.documentElement.clientWidth,vh=innerHeight,el=find(target);
    if(!el){stance=null;return {x:Math.max(EDGE,vw-w-24),y:Math.max(EDGE,vh-h-24),s:1,right:false};}
    const r=el.getBoundingClientRect(),reach=w-BUNNY_W-INSET*2,far=Math.min(r.right-BUNNY_W-INSET,vw-EDGE-BUNNY_W-INSET*2),low=Math.max(EDGE,vh-h-EDGE);
    // A big empty box (`inside` in the table) holds his card itself: he sits on its top edge at the
    // right, so nothing around the box is covered.
    if(!stance)stance=target.inside&&r.width>=w+20&&r.height>=h-BUNNY_H+32&&far-28-reach>=EDGE?'inside':r.bottom+8+h<=vh-EDGE?'below':r.top-8-h>=EDGE?'above':r.right+12+w<=vw?'right-of':r.left-12-w>=0?'left-of':'over';
    const right=stance==='inside'||stance!=='right-of'&&stance!=='left-of'&&far-reach>=EDGE;
    const x=stance==='inside'?far-28:stance==='right-of'?r.right+12:stance==='left-of'?r.left-12-w:right?far:Math.min(Math.max(r.left-INSET,EDGE),Math.max(EDGE,vw-w-EDGE));
    const y=stance==='inside'?r.top-BUNNY_H+22:stance==='below'?r.bottom+8:stance==='above'?r.top-8-h:low;
    // Held inside the window, so his card and its buttons stay in reach when the thing scrolls away.
    return {x,y:Math.min(Math.max(y,EDGE),low),s:1,right};
  }
  // Moves the unit. A place that says nothing about the side (the logo) leaves the card where it hung.
  function put(p){
    pos=p;unit.style.transform=tf(p);
    if('right' in p)unit.classList.toggle('right',p.right);
  }
  function logoPlace(){
    const r=logo()?.getBoundingClientRect();if(!r)return null;
    const s=r.width/BUNNY_W;return {x:r.left-INSET*s,y:r.top,s};
  }
  function drawRing(){
    const el=out()&&mode!=='bye'&&find(target);
    if(!el){ring.hidden=true;return;}
    const r=el.getBoundingClientRect();
    ring.hidden=false;ring.style.transform=`translate(${r.left-6}px,${r.top-6}px)`;ring.style.width=`${r.width+12}px`;ring.style.height=`${r.height+12}px`;
  }
  // Shows one cell of the sheet.
  const show=frame=>{sheet.style.transform=`translate(${-(frame%COLUMNS)*CELL_W}px,${-Math.floor(frame/COLUMNS)*CELL_H}px)`;};
  // Plays a clip: `frameAt` turns the time since it began into a frame, and the clip is over at `last`.
  function roll(frameAt,last,then){
    cancelAnimationFrame(reel);clearTimeout(flick);
    const began=performance.now();
    const turn=now=>{
      const frame=Math.round(frameAt(now-began));
      if(frame>=last){settle();then?.();return;}
      show(frame);reel=requestAnimationFrame(turn);
    };
    reel=requestAnimationFrame(turn);
  }
  // Back on the logo shape. While he stands there an ear flicks now and then; if he was thinking, he goes on.
  function settle(){
    cancelAnimationFrame(reel);clearTimeout(flick);reel=0;show(0);
    if(pondering)think();
    else if(out()&&!still())flick=setTimeout(()=>{if(out()&&!flight&&!reel)roll(ms=>TWITCH+ms*FPS/1000,TWITCH_END);},3500+Math.random()*4500);
  }
  // One hop: the unit travels in a straight line while the bunny rises and falls inside it, which
  // together make the arc. His body and ears come from the sheet: the crouch and the time in the air
  // are stretched over the jump, then the landing plays at its own speed, so his ears are still
  // settling when the card opens. `done` runs when he touches down, or with `whole` once he is still.
  function hop(to,done,whole){
    const box=unit.getBoundingClientRect(),from={x:box.left,y:box.top,s:box.width/unit.offsetWidth||1};
    flight?.cancel();arc?.cancel();
    put(to);
    const distance=Math.hypot(to.x-from.x,to.y-from.y);
    if(still()||(distance<4&&Math.abs(to.s-from.s)<.01)){flight=null;done?.();return;}
    const duration=Math.round(Math.min(900,Math.max(440,380+distance*.45))),height=Math.min(140,Math.max(26,distance*.3));
    flight=unit.animate([{transform:tf(from),offset:0},{transform:tf(from),offset:.14},{transform:tf(to),offset:.86},{transform:tf(to),offset:1}],{duration,easing:'linear'});
    arc=bunny.animate([
      {transform:'translateY(0)',offset:0},
      {transform:'translateY(0)',offset:.14,easing:RISE},
      {transform:`translateY(${-height}px)`,offset:.5,easing:FALL},
      {transform:'translateY(0)',offset:.86},
      {transform:'translateY(0)',offset:1}],{duration});
    const first=to.x<from.x?HOP_LEFT:HOP_RIGHT,up=duration*.14,down=duration*.86;
    roll(ms=>first+(ms<up?CROUCH*ms/up:ms<down?CROUCH+(TOUCHDOWN-CROUCH)*(ms-up)/(down-up):TOUCHDOWN+(ms-down)*FPS/1000),first+HOP_END,whole&&done);
    flight.onfinish=()=>{flight=null;if(!whole)done?.();};
  }
  // Keeps the rabbit beside its target when the page scrolls, resizes or is redrawn.
  function sync(){
    if(!out()||flight)return;
    if(route!==location.hash){
      route=location.hash;
      if(mode==='tour'||mode==='offer'){goHome();return;}
    }
    if(target&&!find(target))target=null;
    const next=place();
    if(Math.abs(next.x-pos.x)>.5||Math.abs(next.y-pos.y)>.5||next.right!==unit.classList.contains('right'))put(next);
    drawRing();
  }
  // Says something at a place: the card closes, he hops there, the card opens with the new words.
  // With the place unchanged the words are swapped where he stands.
  function say(spot,html,then){
    const mine=++serial,same=card.classList.contains('open')&&spot===target&&!flight;
    clearTimeout(byeTimer);
    if(same){card.innerHTML=html;sync();then?.();return;}
    card.classList.remove('open');ring.hidden=true;
    setTimeout(()=>{
      if(mine!==serial)return;
      card.innerHTML=html;target=spot;
      const el=find(target);
      if(el){
        let r=el.getBoundingClientRect();if(r.top<70||r.bottom>innerHeight-70){el.scrollIntoView({block:'center',behavior:'instant'});r=el.getBoundingClientRect();}
        // No room under it or over it: scroll the page until he fits underneath, when the page has
        // that much left, so he does not have to stand on top of whatever is next to it.
        const h=unit.offsetHeight,need=Math.ceil(r.bottom+8+h-(innerHeight-EDGE))+1,page=document.scrollingElement;
        if(!target.inside&&need>1&&r.top-8-h<EDGE&&page.scrollHeight-page.scrollTop-page.clientHeight>=need)scrollBy({top:need,behavior:'instant'});
      }
      stance=null;hop(place(),()=>{if(mine!==serial)return;card.classList.add('open');sync();then?.();});
    },still()?0:110);
  }
  function leave(){
    if(out())return true;
    const start=logoPlace();if(!start)return false;
    unit.hidden=false;put(start);
    document.body.classList.add('guide-out');route=location.hash;
    return true;
  }
  function goHome(){
    if(!out())return;
    ++serial;clearTimeout(byeTimer);stopThinking();
    // Someone on the keyboard gets focus back on "Ask the rabbit" in the top bar.
    const held=root.contains(document.activeElement);
    mode='logo';target=null;card.classList.remove('open');ring.hidden=true;
    const arrive=()=>{
      unit.hidden=true;document.body.classList.remove('guide-out');
      if(held&&keys)document.querySelector('.site-header [data-guide=call]')?.focus({preventScroll:true});
      else if(root.contains(document.activeElement))document.activeElement.blur();
    };
    // He lands in the logo and comes to rest there before the wordmark's own bunny takes his place.
    const end=logoPlace();
    if(end)hop(end,arrive,true);else arrive();
  }

  const focusIn=selector=>()=>card.querySelector(selector)?.focus({preventScroll:true});
  function showStep(){
    const spot=steps[step],last=step===steps.length-1;
    say(spot,`<p class="guide-say">${esc(spot.tour)}</p><div class="guide-actions"><span class="guide-count">${step+1} of ${steps.length}</span><button type="button" class="text-button" data-guide="skip">Skip</button><button type="button" class="primary" data-guide="next">${last?'Done':'Next'}</button></div>`,focusIn('[data-guide=next]'));
  }
  function tour(){
    if(!leave())return;
    remember('rh-guide-met','1');
    steps=here().filter(spot=>spot.tour&&find(spot));step=0;
    if(!steps.length){chat();return;}
    mode='tour';showStep();
  }
  function bye(words){
    mode='bye';
    say(target,`<p class="guide-say">${esc(words)}</p><div class="guide-actions"><button type="button" class="primary" data-guide="home">Got it</button></div>`,focusIn('[data-guide=home]'));
    byeTimer=setTimeout(goHome,12000);
  }
  function offer(){
    if(!leave())return;
    mode='offer';
    say(null,`<p class="guide-say">First time down here? I can show you around. It takes about a minute.</p><div class="guide-actions"><button type="button" class="text-button" data-guide="decline">Not now</button><button type="button" class="primary" data-guide="tour">Show me around</button></div>`);
  }

  // Standing at a place he carries only his last answer; the whole conversation shows in the corner.
  const chatHtml=spot=>`<div class="guide-log" aria-live="polite">${(spot&&!waiting?log.slice(-1):log).map(line=>`<p class="guide-line ${line.who==='you'?'you':'rabbit'}${line.error?' error':''}">${esc(line.said)}</p>`).join('')}${waiting?'<p class="guide-line rabbit thinking">Thinking…</p>':''}</div>${spot?'':'<div class="guide-chips"><button type="button" data-guide="tour">Show me around</button><button type="button" data-guide-ask="What should I do next?">What should I do next?</button></div>'}<form class="guide-ask"><input name="question" placeholder="Ask me where something is…" autocomplete="off" aria-label="Ask the rabbit" ${waiting?'disabled':''}><button type="submit" class="primary" ${waiting?'disabled':''}>Ask</button></form>`;
  function showChat(spot){
    say(spot,chatHtml(spot),()=>{const box=card.querySelector('.guide-log');box.scrollTop=box.scrollHeight;if(!waiting)focusIn('input')();});
  }
  function chat(){
    if(!leave())return;
    remember('rh-guide-met','1');
    mode='chat';
    if(!log.length)log.push({who:'rabbit',said:model(getState())?'You called? Ask me where something is or what to do next, and I will hop over to it.':'You called? I can show you around. To answer questions I need a model connected in Settings.'});
    showChat(null);
  }
  // Waiting on the model: his ears scissor back and forth while he rocks on his feet.
  function think(){
    if(still())return;
    pondering=true;roll(ms=>THINK+Math.floor(ms*FPS/1000)%THINK_FRAMES,Infinity);
  }
  function stopThinking(){if(!pondering)return;pondering=false;settle();}
  async function ask(question){
    question=question.trim();if(!question||waiting)return;
    log.push({who:'you',said:question});
    const state=getState(),answer=(said,id,error=false)=>{waiting=false;stopThinking();if(mode!=='chat')return;log.push({who:'rabbit',said,error});showChat(here().find(spot=>spot.id===id&&find(spot))||null);};
    if(!model(state)){answer('I can show you around without one, but to answer questions I need a model. Settings is where you connect it.','settings');return;}
    waiting=true;showChat(target);think();
    try{
      const places=here().filter(find).map(({id,label})=>({id,label}));
      const reply=await api('/api/guide',{question,screen:state.page==='home'?'Home: all investigations':`Inside an investigation, on the ${location.hash.split('/')[2]||'overview'} screen`,investigation_id:state.page==='home'?null:state.iid,spots:places,history:log.slice(0,-1).slice(-8)});
      answer(reply.say,reply.spot);
    }catch(error){answer(`That did not work. ${error.message}`,null,true);}
  }

  // The logo bunny is inside the wordmark link, so its click is taken before the link's.
  document.addEventListener('click',e=>{
    if(e.target.closest?.('.wordmark-bunny')){e.preventDefault();e.stopPropagation();if(out())goHome();else chat();return;}
    const el=e.target.closest?.('[data-guide],#guide [data-guide-ask]');if(!el)return;
    if(el.dataset.guideAsk){ask(el.dataset.guideAsk);return;}
    const action=el.dataset.guide;
    if(action==='call'){if(out())goHome();else chat();}
    else if(action==='home')goHome();
    else if(action==='tour')tour();
    else if(action==='next'){if(step<steps.length-1){step++;showStep();}else bye('That is the lot. If you ever need me, I will be up there in the logo. Just click on me.');}
    else if(action==='skip')bye('No problem. If you ever need me, I will be up there in the logo. Just click on me.');
    else if(action==='decline'){remember('rh-guide-met','1');bye('No problem. If you ever need me, I will be up there in the logo. Just click on me.');}
  },true);
  root.addEventListener('submit',e=>{e.preventDefault();const input=e.target.elements.question;const question=input.value;input.value='';ask(question);});
  root.addEventListener('keydown',e=>{if(e.key==='Escape'&&out()){e.stopPropagation();goHome();}});
  let keys=false;addEventListener('keydown',()=>{keys=true;},true);addEventListener('pointerdown',()=>{keys=false;},true);
  let queued=false;const later=()=>{if(queued)return;queued=true;requestAnimationFrame(()=>{queued=false;sync();});};
  addEventListener('scroll',later,{passive:true,capture:true});addEventListener('resize',()=>{stance=null;later();});
  new MutationObserver(later).observe(document.querySelector('#app'),{childList:true,subtree:true});
  // A first visit gets one offer of the walkthrough, once the home screen has settled.
  setTimeout(()=>{if(!out()&&!remember('rh-guide-met')&&getState().page==='home'&&!document.querySelector('dialog[open]')&&logo())offer();},1400);
}
