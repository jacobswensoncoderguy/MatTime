// Sign-in, school and beta-access gate. Runs before the app; starts the app only when the parent
// is signed in, belongs to a school and has access (paid, comped or admin). The database enforces
// the same rules, so this screen is a convenience, not the lock.
(function(){
  var C=window.MT_CONFIG, P=window.MT_PLATFORM||{}, AUTH=C.url+'/auth/v1', REST=C.url+'/rest/v1';
  var LS={get:function(k){ try{ return JSON.parse(localStorage.getItem(k)||'null'); }catch(e){ return null; } }, set:function(k,v){ try{ if(v==null) localStorage.removeItem(k); else localStorage.setItem(k,JSON.stringify(v)); }catch(e){} }};
  var sess=LS.get('mt.sess'), box, refreshing=null;

  function call(url,method,body,tok){
    var h={apikey:C.key,'Content-Type':'application/json'}; if(tok) h.Authorization='Bearer '+tok;
    return fetch(url,{method:method||'GET',headers:h,body:body?JSON.stringify(body):undefined}).then(function(r){
      return r.text().then(function(t){ var j=null; try{ j=t?JSON.parse(t):null; }catch(e){} if(!r.ok){ var e=new Error((j&&(j.msg||j.message||j.error_description))||('error '+r.status)); e.status=r.status; throw e; } return j; }); });
  }
  function save(s){ sess={access_token:s.access_token,refresh_token:s.refresh_token,expires_at:s.expires_at||(Math.floor(Date.now()/1000)+(s.expires_in||3600)),user:{id:s.user.id,email:s.user.email}}; LS.set('mt.sess',sess); }
  function token(){
    if(!sess) return Promise.reject(new Error('signed out'));
    if(sess.expires_at*1000-Date.now()>60000) return Promise.resolve(sess.access_token);
    if(!refreshing) refreshing=call(AUTH+'/token?grant_type=refresh_token','POST',{refresh_token:sess.refresh_token}).then(function(s){ save(s); refreshing=null; return sess.access_token; },function(e){ refreshing=null; if(e.status>=400&&e.status<500){ signedOut(); } throw e; });
    return refreshing;
  }
  function signedOut(){ LS.set('mt.sess',null); LS.set('mt.school',null); sess=null; location.reload(); }
  function rpc(fn,args){ return token().then(function(t){ return call(REST+'/rpc/'+fn,'POST',args||{},t); }); }
  function rest(q){ return token().then(function(t){ return call(REST+q,'GET',null,t); }); }

  function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g,function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function show(html){
    if(!box){ box=document.createElement('div'); box.id='mtGate'; box.setAttribute('style','position:fixed;inset:0;z-index:9999;background:#0b0f14;color:#fff;display:flex;align-items:center;justify-content:center;padding:24px;font:16px -apple-system,system-ui,sans-serif'); document.body.appendChild(box); }
    box.innerHTML='<div style="max-width:360px;width:100%"><h2 style="margin:0 0 12px">Mat Time</h2>'+html+'<p id="gMsg" style="color:#f88;min-height:1.2em"></p></div>';
  }
  function msg(t){ var m=document.getElementById('gMsg'); if(m) m.textContent=t||''; }
  var IN='style="width:100%;box-sizing:border-box;padding:12px;font-size:18px;border-radius:10px;border:1px solid #445;margin:6px 0;background:#141a22;color:#fff"';
  var BT='style="width:100%;padding:14px;font-size:17px;border-radius:10px;border:0;background:#e11d2a;color:#fff;margin-top:6px"';
  function on(id,fn){ var b=document.getElementById(id); if(b) b.onclick=function(){ b.disabled=true; Promise.resolve().then(fn).catch(function(e){ msg(e.message); }).then(function(){ b.disabled=false; }); }; }

  function stepEmail(){
    show('<p>Sign in with your email. We send a 6-digit code.</p><input id="gEmail" type="email" autocomplete="email" placeholder="you@example.com" '+IN+'><button id="gSend" '+BT+'>Send code</button>');
    on('gSend',function(){ var em=document.getElementById('gEmail').value.trim(); if(!/^\S+@\S+\.\S+$/.test(em)) throw new Error('Enter your email.');
      return call(AUTH+'/otp','POST',{email:em,create_user:true}).then(function(){ stepCode(em); }); });
  }
  function stepCode(em){
    show('<p>Enter the 6-digit code sent to '+esc(em)+'.</p><input id="gCode" inputmode="numeric" autocomplete="one-time-code" maxlength="10" '+IN+'><button id="gGo" '+BT+'>Sign in</button><p><a href="#" id="gBack" style="color:#9ab">Use a different email</a></p>');
    document.getElementById('gBack').onclick=function(e){ e.preventDefault(); stepEmail(); };
    on('gGo',function(){ var code=document.getElementById('gCode').value.replace(/\D/g,'');
      return call(AUTH+'/verify','POST',{type:'email',email:em,token:code}).then(function(s){ save(s); return next(); }); });
  }
  function stepSchool(){
    show('<p>Enter the join code for your school. Ask your team\'s Mat Time contact for it.</p><input id="gJoin" autocapitalize="characters" placeholder="Join code" '+IN+'><button id="gJoinB" '+BT+'>Join</button>');
    on('gJoinB',function(){ return rpc('mt_join_school',{p_code:document.getElementById('gJoin').value}).then(function(sid){ LS.set('mt.school',{id:sid,role:'parent'}); return next(); }); });
  }
  function stepKid(sch){
    show('<p>Your wrestler\'s name, the way it appears on the bout sheet.</p><input id="gKid" autocomplete="off" placeholder="First Last" '+IN+'><button id="gKidB" '+BT+'>Save</button>');
    on('gKidB',function(){ var n=document.getElementById('gKid').value.trim(); if(n.length<3) throw new Error('Enter the full name.');
      return token().then(function(t){ return fetch(REST+'/follows',{method:'POST',headers:{apikey:C.key,Authorization:'Bearer '+t,'Content-Type':'application/json',Prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify({user_id:sess.user.id,school_id:sch.id,wrestler:n})}); }).then(function(r){ if(!r.ok) throw new Error('Could not save the name.'); return next(); }); });
  }
  function stepPay(){
    var link=P.payLink?(P.payLink+(P.payLink.indexOf('?')<0?'?':'&')+'client_reference_id='+encodeURIComponent(sess.user.id)+'&prefilled_email='+encodeURIComponent(sess.user.email||'')):'';
    show('<p>Mat Time beta is $4.99 a month. Cancel any time.</p>'+(link?'<a href="'+esc(link)+'" '+BT.replace('style="','style="display:block;text-align:center;text-decoration:none;box-sizing:border-box;')+'>Start beta, $4.99/mo</a>':'<p>Payments are not set up yet.</p>')+'<button id="gChk" style="width:100%;padding:12px;margin-top:10px;border-radius:10px;border:1px solid #445;background:none;color:#fff">I paid, check again</button><p><a href="#" id="gOut" style="color:#9ab">Sign out</a></p>');
    document.getElementById('gOut').onclick=function(e){ e.preventDefault(); signedOut(); };
    on('gChk',function(){ return rpc('mt_has_access').then(function(ok){ if(ok) return next(); msg('No payment found yet. It can take a minute.'); }); });
  }
  function next(){
    if(!sess) return stepEmail();
    return rest('/memberships?select=school_id,role&user_id=eq.'+sess.user.id).then(function(ms){
      if(!ms||!ms.length) return stepSchool();
      var keep=LS.get('mt.school'), m=ms.filter(function(x){ return keep&&x.school_id===keep.id; })[0]||ms[0];
      var sch={id:m.school_id,role:m.role}; LS.set('mt.school',sch);
      return rpc('mt_has_access').then(function(ok){
        if(!ok){ if(/[?&]paid=1/.test(location.search)) return pollPaid(0); return stepPay(); }
        return rest('/follows?select=wrestler&user_id=eq.'+sess.user.id+'&school_id=eq.'+encodeURIComponent(sch.id)).then(function(fs){
          if(!fs||!fs.length) return stepKid(sch);
          boot(sch,fs[0].wrestler); });
      });
    });
  }
  function pollPaid(n){ show('<p>Confirming your payment…</p>'); return new Promise(function(r){ setTimeout(r,3000); }).then(function(){ return rpc('mt_has_access'); }).then(function(ok){ if(ok) return next(); if(n<20) return pollPaid(n+1); stepPay(); msg('Payment not confirmed yet. Tap "I paid, check again" in a minute.'); }); }
  function boot(sch,kid){
    window.MT_AUTH={uid:sess.user.id,email:sess.user.email,school:sch.id,role:sch.role,follow:kid,token:token,signedOut:signedOut};
    if(box){ box.remove(); box=null; }
    var parts=document.querySelectorAll('script[type="text/mt-app"]');
    for(var i=0;i<parts.length;i++){ var s=document.createElement('script'); s.text=parts[i].text; document.body.appendChild(s); }
  }
  window.MT_GATE={next:next};
  function start(){ Promise.resolve().then(next).catch(function(e){ if(!box) show(''); msg('Could not reach Mat Time ('+e.message+'). Check signal and reopen.'); }); }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',start); else start();
})();
