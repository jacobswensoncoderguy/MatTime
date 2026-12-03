const {open,snap,ms,close,fx}=require('./h.js'); let fails=0; const ok=(c,m)=>{ console.log((c?'ok   ':'FAIL ')+m); if(!c) fails++; };
const alerts=p=>p.evaluate(()=>document.getElementById('alertState').textContent+' | '+document.getElementById('alertSub').textContent+' | '+document.getElementById('alerts').className);
(async()=>{
  // 1. live store, GET only
  let a=await open({mode:'live',wait:5000}); let s=await snap(a.page);
  ok(a.log.errors.length===0&&a.log.blocked.filter(b=>!/functions\/v1\/mt-push/.test(b)).length===0&&a.log.gets>5,'live store: no page errors, no store write attempted (a GO NOW alert request on meet day is allowed), '+a.log.gets+' reads; blocked '+JSON.stringify(a.log.blocked)); ok(/Up to date/.test(s.status),'live store status: '+s.status);
  ok((s.score===''&&/Waiting for the bout sheet/.test(s.lbl))||/#\d+/.test(s.lbl),'live store, current meet (sheet or waiting): board "'+s.lbl+'", score line empty'); console.log('     alerts:',await alerts(a.page)); console.log('     header:',await a.page.evaluate(()=>document.getElementById('meetTitle').textContent));
  await a.ctx.close();
  // 2. score leak: phone that last viewed Nov 18 opens to the Dec 2 meet
  a=await open({mode:'replay',meet:'2026-11-18',T:ms('2026-11-18T19:30:00-07:00'),onlyUpTo:'2026-11-18',noMask:true,keepSummary:true}); s=await snap(a.page); const sc18=s.score;
  let b=await open({mode:'replay',meet:'2026-12-02',current:'2026-11-18',T:ms('2026-11-23T10:30:00-07:00'),ctx:a.ctx,noMask:true,keepSummary:true}); s=await snap(b.page);
  ok(/THIS BOUT \d+\/100 · 60 guesses/.test(sc18),'Nov 18 score from the 60 stored guesses: '+sc18); ok(!/60 guesses/.test(s.score),'no Nov 18 score carried onto Dec 2: "'+s.score+'"'); await a.ctx.close();
  // 3. server already sent GO NOW: phone does not send a second one, panel says sent
  a=await open({mode:'replay',meet:'2026-11-18',T:ms('2026-11-18T17:42:00-07:00'),push:{'2026-11-18|go':{ms:ms('2026-11-18T17:17:00-07:00'),ahead:8,by:'server'}},hb:{v:3}}); s=await snap(a.page);
  ok(s.go&&a.log.ntfy.length===0,'GO NOW showing, no duplicate phone push when the server sent one (ntfy posts: '+a.log.ntfy.length+')'); ok(/Alerts are off on this phone/.test(await alerts(a.page)),'panel on a phone that has not turned alerts on: '+await alerts(a.page));
  await a.page.click('#goBanner'); await a.page.waitForTimeout(1500); ok(!(await snap(a.page)).go,'GO banner hides on tap and stays hidden'); await a.ctx.close();
  // 4. no server push yet: phone sends exactly one, even across a reload
  a=await open({mode:'replay',meet:'2026-11-18',T:ms('2026-11-18T17:42:00-07:00')}); b=await open({mode:'replay',meet:'2026-11-18',T:ms('2026-11-18T17:43:00-07:00'),ctx:a.ctx});
  ok(a.log.ntfy.length===1&&a.log.ntfy[0].title==='go'&&b.log.ntfy.length===0,'phone asks the server to send GO NOW once: '+JSON.stringify(a.log.ntfy[0])); 
  // 5. test alert button
  await b.page.click('#alertTest'); await b.page.waitForTimeout(1500); ok(b.log.errors.length===0,'turn-on button without permission: '+await alerts(b.page)); await a.ctx.close();
  // 6. armed wording with and without the server job v3
  a=await open({mode:'replay',meet:'2026-12-02',T:ms('2026-12-02T15:00:00-07:00'),hb:{v:3}}); ok(/Alerts are off on this phone \| Turn them on once/.test(await alerts(a.page))&&await a.page.evaluate(()=>document.getElementById('alertTest').textContent)==='Turn on alerts','button reads Turn on alerts'); await a.ctx.close();
  a=await open({mode:'replay',meet:'2026-12-02',T:ms('2026-12-02T15:00:00-07:00')}); ok(a.log.errors.length===0,'no page errors'); await a.ctx.close();
  // 7. Flo heartbeat stale during the meet
  a=await open({mode:'replay',meet:'2026-11-18',T:ms('2026-11-18T17:30:00-07:00'),hb:{ms:ms('2026-11-18T17:20:00-07:00')}}); s=await snap(a.page); ok(/Flo check stalled since 5:20:00 PM/.test(s.status),'stale Flo job is called out: '+s.status.slice(-60)); await a.ctx.close();
  // 8. future meet with a sheet and the wrestler 3rd in line: no GO NOW days before, none hours before, GO NOW by 20 min before the earliest time
  const mats={m1:{name:'Mat 1',sections:[{label:'JV',bouts:[[85,'A One','B One'],[90,'A Two','B Two'],[110,'Oliver Swenson','B Three'],[115,'A Four','B Four']]}]},m2:{name:'Mat 2',sections:[]}};
  for(const [t,want] of [['2026-11-23T17:00:00-07:00',false],['2026-12-02T14:00:00-07:00',false],['2026-12-02T16:35:00-07:00',true]]){ a=await open({mode:'replay',meet:'2026-12-02',T:ms(t),meetPatch:{mats,flo:[]}}); s=await snap(a.page);
    ok(s.go===want&&(a.log.ntfy.length>0)===want,t.slice(5,16)+' GO NOW '+(s.go?'on':'off')+' · '+s.up+' · '+s.win+' · '+s.note.slice(0,110)); await a.ctx.close(); }
  // 9. history numbers on the Dec 2 meet: stored copy said first whistle -15 min at 5.7 min/bout
  a=await open({mode:'replay',meet:'2026-12-02',T:ms('2026-12-02T14:00:00-07:00'),meetPatch:{mats,flo:[]}}); s=await snap(a.page); ok(/first whistle 4:4\d PM at 4\.\d min\/bout/.test(s.note),'Dec 2 uses history from Nov 12 + Nov 18: '+s.note.slice(0,90)); await a.ctx.close();
  // 10. Dec 2 as recorded: drive time moves GO NOW earlier; two empty extra mats must not pull the window in (the 4:33 PM false GO NOW)
  { const T=ms('2026-12-02T16:50:00-07:00'); a=await open({mode:'replay',meet:'2026-12-02',T,meetPatch:{drive:null}}); s=await snap(a.page); ok(!s.go&&!/Leave by/.test(s.note),'Dec 2 4:50 PM, no drive time: no GO NOW · '+s.win); await a.ctx.close();
    a=await open({mode:'replay',meet:'2026-12-02',T,meetPatch:{drive:44}}); s=await snap(a.page); ok(s.go&&a.log.ntfy.length===1,'Dec 2 4:50 PM, 44 min drive: GO NOW · '+s.win); await a.ctx.close();
    a=await open({mode:'replay',meet:'2026-12-02',T:ms('2026-12-02T16:34:00-07:00'),meetPatch:{drive:44}}); s=await snap(a.page); ok(!s.go&&/Leave by \d+:\d\d PM \(44 min drive\)/.test(s.note),'Dec 2 4:34 PM, 44 min drive: '+s.note.slice(-40)); await a.ctx.close();
    const fm=fx('meets').find(r=>r.id==='2026-12-02').data.mats; const m4=Object.assign({},fm,{m3:{name:'JV · Heritage',sections:[]},m4:{name:'Varsity · Heritage',sections:[]}});
    a=await open({mode:'replay',meet:'2026-12-02',T:ms('2026-12-02T16:33:00-07:00'),meetPatch:{mats:m4,drive:null}}); s=await snap(a.page); ok(!s.go,'Dec 2 4:33 PM with two empty extra mats: no GO NOW · '+s.win); await a.ctx.close(); }
  // 11. live drive time (TomTom mocked): used over the typed number, falls back when the key is refused, never asked without a key
  { const T=ms('2026-12-02T16:34:00-07:00'), venue={name:'Victory Middle School',lat:43.5833,lon:-116.4054}; const init=k=>'try{localStorage.setItem("mt.home",JSON.stringify({name:"Home",lat:43.73,lon:-116.29}));'+(k?'localStorage.setItem("mt.ttkey","k");':'')+'}catch(e){}';
    const drv=p=>p.evaluate(()=>document.getElementById('driveState').textContent+' | '+document.getElementById('driveSub').textContent);
    a=await open({mode:'replay',meet:'2026-12-02',T,meetPatch:{drive:20,venue},init:init(true),tt:{secs:2610,delay:840},wait:7000}); s=await snap(a.page); let d=await drv(a.page);
    ok(/Drive: 44 min · live traffic/.test(d)&&/traffic adds 14 min/.test(d)&&/\(44 min drive, live traffic\)/.test(s.note)&&a.log.errors.length===0,'live traffic 44 min beats typed 20: '+d+' || '+s.note.slice(-48)); await a.ctx.close();
    a=await open({mode:'replay',meet:'2026-12-02',T,meetPatch:{drive:20,venue},init:init(true),tt:{secs:2610,status:403},wait:7000}); s=await snap(a.page); d=await drv(a.page);
    ok(/Drive: 20 min \(typed in, not live\)/.test(d)&&/did not accept the key/.test(d)&&/\(20 min drive\)/.test(s.note),'key refused: typed number used and the reason shown: '+d); await a.ctx.close();
    a=await open({mode:'replay',meet:'2026-12-02',T,meetPatch:{drive:20,venue},init:init(false),tt:{secs:2610},wait:7000}); d=await drv(a.page); ok(!a.log.tt&&/Add a free TomTom key/.test(d),'no key: TomTom never called: '+d); await a.ctx.close();
    a=await open({mode:'replay',meet:'2026-11-18',T:ms('2026-11-18T17:00:00-07:00'),init:init(true),tt:{secs:2610},wait:7000}); d=await drv(a.page); ok(/Drive: 44 min · live traffic/.test(d)&&/Eagle Middle School, Idaho/.test(d)&&a.log.errors.length===0,'home meet with no saved location: found from the title: '+d); await a.ctx.close();
    a=await open({mode:'replay',meet:'2026-12-02',T,meetPatch:{drive:20,venue:null},init:init(true),tt:{secs:2610},wait:7000}); d=await drv(a.page); ok(/Drive: 44 min · live traffic/.test(d)&&/to Victory Middle School, Idaho/.test(d),'away meet Eagle at Victory / Heritage with no saved location: '+d); await a.ctx.close(); }
  // 12. a wrestler listed twice: both matches shown with their own numbers, tap switches, nothing logged for the peeked match; one match: list hidden
  { const T=ms('2026-12-02T16:50:00-07:00'); const fm=JSON.parse(JSON.stringify(fx('meets').find(r=>r.id==='2026-12-02').data.mats)); fm.m1.sections[1].bouts[11][1]='Oliver Swenson';
    const multi=p=>p.evaluate(()=>{ const b=document.getElementById('multi'); return {hidden:b.hidden,rows:[...b.querySelectorAll('button')].map(x=>x.innerText.replace(/\n/g,' / '))}; });
    a=await open({mode:'replay',meet:'2026-12-02',T,meetPatch:{mats:fm,drive:null},wait:4000}); s=await snap(a.page); let m=await multi(a.page);
    ok(!m.hidden&&m.rows.length===2&&/Match 1 · 110 lb vs Maxwell Mason.*#25.*18 ahead.*showing above/.test(m.rows[0])&&/Match 2 · 110 lb vs Cole Fletcher.*ahead/.test(m.rows[1])&&/#25/.test(s.lbl)&&/18/.test(s.up)&&a.log.errors.length===0,'two matches listed, board still on #25: '+JSON.stringify(m.rows)+' | board '+s.lbl+' '+s.up+' '+s.win);
    await a.page.click('#multi button:nth-of-type(2)'); await a.page.waitForTimeout(800); s=await snap(a.page); m=await multi(a.page); ok(/#50/.test(s.lbl)&&/showing above/.test(m.rows[1])&&a.log.blocked.filter(b=>/rest\/v1/.test(b)).length===0,'tap switches the board to match 2 with no store write: '+s.lbl+' '+s.up+' '+s.win); await a.ctx.close();
    a=await open({mode:'replay',meet:'2026-12-02',T,meetPatch:{drive:null},wait:4000}); m=await multi(a.page); ok(m.hidden&&m.rows.length===0,'one match: list hidden'); await a.ctx.close(); }
  // 13. phone location: at the meet -> no GO NOW, no leave-by, no alert request; away -> route starts from the phone; switched off -> never asked
  { const T=ms('2026-12-02T16:50:00-07:00'), venue={name:'Victory Middle School',lat:43.5833,lon:-116.4054};
    const init=(lat,lon,off)=>'try{localStorage.setItem("mt.home",JSON.stringify({name:"Home",lat:43.73,lon:-116.29}));localStorage.setItem("mt.ttkey","k");'+(off?'localStorage.setItem("mt.loc","0");':'')+'}catch(e){} window.__geo=0; Object.defineProperty(navigator,"geolocation",{configurable:true,value:{getCurrentPosition:function(ok){ window.__geo++; ok({coords:{latitude:'+lat+',longitude:'+lon+'}}); }}});';
    const drv=p=>p.evaluate(()=>document.getElementById('driveState').textContent+' | '+document.getElementById('driveSub').textContent+' | geo '+window.__geo+' | boxes '+['alerts','drive'].map(i=>getComputedStyle(document.getElementById(i)).display==='none'?'hidden':'shown').join(','));
    a=await open({mode:'replay',meet:'2026-12-02',T,meetPatch:{drive:44,venue},init:init(43.5834,-116.4050),tt:{secs:2610},wait:7000}); s=await snap(a.page); let d=await drv(a.page);
    ok(!s.go&&/You are at the meet/.test(s.note)&&!/GO NOW|Leave by/.test(s.note)&&/boxes hidden,hidden/.test(d)&&a.log.ntfy.length===0&&a.log.errors.length===0,'phone at the meet: no GO NOW, no alert request: '+d+' || '+s.note.slice(-60)); await a.ctx.close();
    a=await open({mode:'replay',meet:'2026-12-02',T,meetPatch:{drive:44,venue},init:init(43.66,-116.35),tt:{secs:1200},wait:7000}); s=await snap(a.page); d=await drv(a.page);
    ok(/Drive: 20 min · live traffic from here/.test(d)&&/boxes hidden,shown/.test(d)&&!s.go&&/On the way, about 20 min out/.test(s.note)&&a.log.ntfy.length===0,'phone on the road: drive counted from the phone: '+d); await a.ctx.close();
    a=await open({mode:'replay',meet:'2026-12-02',T,meetPatch:{drive:44,venue},init:init(43.5834,-116.4050,true),tt:{secs:2610},wait:7000}); s=await snap(a.page); d=await drv(a.page);
    ok(/geo 0/.test(d)&&/boxes shown,shown/.test(d)&&s.go,'location switched off: never asked, GO NOW as before: '+d); await a.ctx.close(); }
  console.log(fails?'FAILED '+fails:'ALL OK'); await close(); process.exit(fails?1:0);
})().catch(e=>{ console.error(e); process.exit(2); });
