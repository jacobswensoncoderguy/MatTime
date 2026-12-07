// Drives the built page in jsdom against a fake Supabase: sign-in, join, paywall, name, app start, school scoping.
// Run: NODE_PATH=<dir with jsdom> node platform/tests/gate_test.js <built index.html>
const {JSDOM,VirtualConsole}=require('jsdom'); const fs=require('fs');
const html=fs.readFileSync(process.argv[2],'utf8');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let pass=0, fail=0; const ok=(c,m)=>{ if(c){pass++;console.log('PASS',m);} else {fail++;console.log('FAIL',m);} };

function backend(){
  const B={paid:false, member:false, follow:null, calls:[], docAuth:[], code:'123456'};
  B.fetch=async(url,o={})=>{
    const u=new URL(url), m=(o.method||'GET'), body=o.body?JSON.parse(o.body):null, auth=(o.headers||{}).Authorization||'';
    B.calls.push(m+' '+u.pathname+u.search);
    const J=(s,j)=>({ok:s<300,status:s,text:async()=>j===undefined?'':JSON.stringify(j)});
    if(u.pathname==='/auth/v1/otp') return J(200,{});
    if(u.pathname==='/auth/v1/verify') return body.token===B.code?J(200,{access_token:'tokA',refresh_token:'rA',expires_in:3600,user:{id:'11111111-1111-1111-1111-111111111111',email:body.email}}):J(403,{msg:'Token has expired or is invalid'});
    if(u.pathname==='/auth/v1/token') return J(200,{access_token:'tokB',refresh_token:'rB',expires_in:3600,user:{id:'11111111-1111-1111-1111-111111111111',email:'p@x.com'}});
    if(auth!=='Bearer tokA'&&auth!=='Bearer tokB') return J(401,{message:'JWT'});
    if(u.pathname==='/rest/v1/memberships') return J(200,B.member?[{school_id:'S1',role:'parent'}]:[]);
    if(u.pathname==='/rest/v1/rpc/mt_join_school'){ if(body.p_code!=='EAGLE123') return J(400,{message:'Join code not found'}); B.member=true; return J(200,'S1'); }
    if(u.pathname==='/rest/v1/rpc/mt_has_access') return J(200,B.paid);
    if(u.pathname==='/rest/v1/follows'){ if(m==='POST'){ B.follow=body; return J(201); } return J(200,B.follow?[{wrestler:B.follow.wrestler}]:[]); }
    if(u.pathname==='/rest/v1/docs'){ B.docAuth.push(u.search); return J(200,[]); }
    return J(404,{});
  };
  return B;
}
function page(B,ls){
  const vc=new VirtualConsole(); const errs=[]; vc.on('jsdomError',e=>errs.push(String(e.message||e).slice(0,140)+' @ '+String((e.detail&&e.detail.stack)||'').split('\n').slice(1,3).join(' | ')));
  const dom=new JSDOM(html,{url:'https://beta.example/?x=1',runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
    w.fetch=B.fetch; w.reloads=0; Object.entries(ls||{}).forEach(([k,v])=>w.localStorage.setItem(k,v));
  }});
  return {dom,w:dom.window,errs};
}
const $=(w,id)=>w.document.getElementById(id);
async function tap(w,id){ $(w,id).click(); await sleep(60); }
function typ(w,id,v){ $(w,id).value=v; }

(async()=>{
  // 1. new parent, full path
  const B=backend(); const {w,errs}=page(B); await sleep(100);
  ok($(w,'gEmail')&&!w.MT_AUTH, 'new visitor sees the email sign-in, app not started');
  ok(!B.calls.some(c=>c.includes('/rest/v1/docs')), 'no team data is requested before sign-in');
  typ(w,'gEmail','bad'); await tap(w,'gSend'); ok(/email/i.test($(w,'gMsg').textContent),'bad email is caught');
  typ(w,'gEmail','p@x.com'); await tap(w,'gSend'); ok($(w,'gCode'),'code screen after sending');
  typ(w,'gCode','999999'); await tap(w,'gGo'); ok(/invalid|expired/i.test($(w,'gMsg').textContent),'wrong code shows the error');
  typ(w,'gCode','123 456'); await tap(w,'gGo'); ok($(w,'gJoin'),'right code (with a space) signs in, then asks for the join code');
  typ(w,'gJoin','NOPE'); await tap(w,'gJoinB'); ok(/not found/i.test($(w,'gMsg').textContent),'bad join code is refused');
  typ(w,'gJoin','EAGLE123'); await tap(w,'gJoinB'); await sleep(50);
  const a=w.document.querySelector('#mtGate a[href*="buy.stripe.com"]');
  ok(a&&a.href.includes('client_reference_id=11111111-1111-1111-1111-111111111111')&&a.href.includes('prefilled_email=p%40x.com'),'unpaid parent sees the $4.99 link carrying their user id and email');
  await tap(w,'gChk'); ok(/No payment found/.test($(w,'gMsg').textContent),'"I paid" before paying says not found');
  B.paid=true; await tap(w,'gChk'); await sleep(50); ok($(w,'gKid'),'after payment, asks for the wrestler name');
  typ(w,'gKid','Jo'); await tap(w,'gKidB'); ok(/full name/.test($(w,'gMsg').textContent),'too-short name is caught');
  typ(w,'gKid','Sam Parent'); await tap(w,'gKidB'); await sleep(400);
  ok(B.follow&&B.follow.school_id==='S1'&&B.follow.wrestler==='Sam Parent','follow saved for this parent and school');
  ok(w.MT_AUTH&&w.MT_AUTH.follow==='Sam Parent'&&w.MT_AUTH.school==='S1','app started with the parent, school and wrestler');
  ok(!$(w,'mtGate'),'sign-in screen removed once the app starts');
  ok(w.MT_DB&&typeof w.MT_DB.collection==='function','school-scoped data layer is live');
  ok(B.docAuth.length>0&&B.docAuth.every(q=>q.includes('school_id=eq.S1')),'every team-data read is scoped to the parent\'s school ('+B.docAuth.length+' reads)');
  ok(w.MT_NEEDPIN&&w.MT_NEEDPIN()===false,'parent is view-only for sheets');
  let rej=null; await w.MT_DB.collection('meets').doc('x').set({a:1}).catch(e=>rej=e); ok(rej&&rej.code==='view only','parent write to a sheet is refused in the page (the database refuses it too)');
  const gl=await w.MT_DB.collection('meets/x/guesslog').doc('g').set({a:1}); ok(gl===null,'guess-log write from a parent is skipped quietly');
  console.log('page errors after start (app runs in a fake browser):',errs.length,errs.slice(0,4));

  // 2. returning paid parent goes straight in
  const B2=backend(); B2.member=true; B2.paid=true; B2.follow={wrestler:'Sam Parent'};
  const sess=JSON.stringify({access_token:'tokA',refresh_token:'rA',expires_at:Math.floor(Date.now()/1000)+3000,user:{id:'11111111-1111-1111-1111-111111111111',email:'p@x.com'}});
  const p2=page(B2,{'mt.sess':sess}); await sleep(400);
  ok(p2.w.MT_AUTH&&!p2.w.document.getElementById('mtGate'),'returning paid parent opens straight to the app');
  ok(!B2.calls.some(c=>c.includes('/auth/v1/otp')),'no new code needed on return');

  // 3. expired token refreshes
  const B3=backend(); B3.member=true; B3.paid=true; B3.follow={wrestler:'Sam Parent'};
  const old=JSON.stringify({access_token:'dead',refresh_token:'rA',expires_at:Math.floor(Date.now()/1000)-10,user:{id:'11111111-1111-1111-1111-111111111111',email:'p@x.com'}});
  const p3=page(B3,{'mt.sess':old}); await sleep(400);
  ok(B3.calls.some(c=>c.startsWith('POST /auth/v1/token'))&&p3.w.MT_AUTH,'expired sign-in refreshes on its own');

  // 4. lapsed subscription is stopped at the paywall
  const B4=backend(); B4.member=true; B4.paid=false; B4.follow={wrestler:'Sam Parent'};
  const p4=page(B4,{'mt.sess':sess}); await sleep(300);
  ok(!p4.w.MT_AUTH&&p4.w.document.querySelector('#mtGate a[href*="buy.stripe.com"]'),'lapsed parent sees the paywall, app not started');

  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail?1:0);
})();
