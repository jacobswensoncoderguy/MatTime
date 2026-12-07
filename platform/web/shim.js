// Platform data layer: same collection/doc API the app already uses, but every row is scoped to the parent's school
// and every request carries the parent's sign-in token instead of the shared PIN. Loaded after gate.js has signed in.
window.MT_DB=(function(){
  var c=window.MT_CONFIG, A=window.MT_AUTH; if(!c||!c.key||!A) return null;
  var base=c.url+'/rest/v1/docs', SCH=A.school;
  var editor=function(){ return A.role==='editor'; };
  window.MT_HASPIN=editor;
  window.MT_NEEDPIN=function(){ return editor(); };   // no PIN: only school editors can change sheets
  function req(method,qs,body,extra){
    var write=method!=='GET';
    if(write&&!editor()){ if(/guesslog/.test(qs)||(body&&/guesslog/.test(body.path||''))) return Promise.resolve(null); var le=new Error('view only'); le.code='view only'; return Promise.reject(le); }
    return A.token().then(function(tok){
      var hd=Object.assign({apikey:c.key,Authorization:'Bearer '+tok,'Content-Type':'application/json'},extra||{});
      var ac=window.AbortController?new AbortController():null, tm=ac?setTimeout(function(){ ac.abort(); },8000):0;
      return fetch(base+qs,{method:method,headers:hd,body:body?JSON.stringify(body):undefined,signal:ac?ac.signal:undefined}).then(function(r){ clearTimeout(tm); return r; },function(e){ clearTimeout(tm); var slow=e&&e.name==='AbortError'; var te=new Error(slow?'timed out':'no connection'); te.code=slow?'timed out':'no connection'; throw te; });
    }).then(function(r){
      return r.text().then(function(t){ if(!r.ok){ var e=new Error(t||String(r.status)); e.code=r.status; if(r.status===401) A.signedOut(); throw e; } return t?JSON.parse(t):null; }); });
  }
  var S='&school_id=eq.'+encodeURIComponent(SCH);
  function snapDoc(row){ return {id:row.id,exists:true,data:function(){return row.data;}}; }
  function upsert(path,id,d){ return req('POST','?on_conflict=school_id,path',{school_id:SCH,path:path+'/'+id,coll:path,id:id,data:d,updated_at:new Date().toISOString()},{Prefer:'resolution=merge-duplicates,return=minimal'}); }
  function coll(path){
    function list(){ return req('GET','?select=id,data&coll=eq.'+encodeURIComponent(path)+S+'&limit=5000').then(function(rows){ return {docs:(rows||[]).map(snapDoc)}; }); }
    return {
      get:list,
      doc:function(id){
        var p=path+'/'+id;
        function get(){ return req('GET','?select=id,data&path=eq.'+encodeURIComponent(p)+S).then(function(rows){ return rows&&rows[0]?snapDoc(rows[0]):{id:id,exists:false,data:function(){return null;}}; }); }
        return { get:get,
          set:function(d){ return upsert(path,id,d); },
          update:function(d){ return get().then(function(sn){ return upsert(path,id,Object.assign({},sn.exists?sn.data():{},d)); }); },
          delete:function(){ return req('DELETE','?path=eq.'+encodeURIComponent(p)+S); } };
      },
      onSnapshot:function(cb,err,ok){
        var stop=false,last=null;
        function tick(){ if(stop) return;
          list().then(function(sn){ var sig=JSON.stringify(sn.docs.map(function(d){return [d.id,d.data()];})); if(sig!==last){ last=sig; cb(sn); } if(ok) ok(); })
            .catch(function(e){ if(err) err(e); })
            .then(function(){ if(!stop) setTimeout(tick,3000); }); }
        tick(); return function(){ stop=true; };
      }
    };
  }
  return {collection:coll};
})();
