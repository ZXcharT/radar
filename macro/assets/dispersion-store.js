(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;root.DispersionDataStore=api})(typeof window!=='undefined'?window:globalThis,function(){
const SCHEMA='dispersion-public-v2';
const STATE_SCHEMA='onechart_macro_daily_bundle_v3';
const DAY=86400000;
const hex=b=>Array.from(new Uint8Array(b)).map(v=>v.toString(16).padStart(2,'0')).join('');
const exactKeys=(value,keys)=>{const actual=Object.keys(value).sort();const expected=[...keys].sort();return actual.length===expected.length&&actual.every((k,i)=>k===expected[i])};
// Both charts start from the same no-store bundle. Never reuse a pointer on a later boot.
let startup;
function startBundle(){
 const read=async()=>{
  const r=await fetch('state.json',{cache:'no-store',signal:globalThis.AbortSignal?.timeout?.(8000)});
  if(!r.ok)throw Object.assign(Error('http-'+r.status+':state.json'),{
   status:r.status,cooldown:r.headers?.has('Retry-After')
  });
  return r.json();
 };
 // Keep both initial consumers on the same revision, even after a transient failure.
 const first=read().catch(async error=>{
  if(error.cooldown||error instanceof SyntaxError||
    (error.status&&![502,503,504].includes(error.status)))throw error;
  await new Promise(resolve=>setTimeout(resolve,300));
  return read();
 });
 // Early request can fail before ECharts and its consumers load.
 first.catch(()=>{});
 const pending=new Set(['main','contribution']);
 startup=name=>pending.delete(name)?first:read();
}
if(typeof document!=='undefined'&&document.currentScript?.hasAttribute('data-start-bundle'))startBundle();

class DataStore{
 constructor({base='dispersion/',fetcher,digest,now=()=>Date.now(),maxAgeDays=30}={}){this.base=base;this.readBundle=fetcher?null:startup;this.fetcher=fetcher??((...args)=>globalThis.fetch(...args));this.digest=digest||((b)=>crypto.subtle.digest('SHA-256',b).then(hex));this.now=now;this.maxAgeDays=maxAgeDays;this.calendar=[];this.manifest=null;this.selectedBuild=null;this.selectedAsOf=null;this.expired=false;this.rowMap=new Map();this.cache=new Map();this.pending=new Map();this.requestLog=[];this.generation=0;this.currentTarget=null;this.lastError=null;this.state='cold-start'}
 async bytes(path,hash,signal){if(this.cache.has(path))return this.cache.get(path);if(this.pending.has(path))return this.pending.get(path);const task=(async()=>{this.requestLog.push(path);
 const immutable=path.startsWith('builds/')&&/^[a-f0-9]{64}$/.test(hash??'');
 const verified=async cache=>{
  const r=await this.fetcher(this.base+path,{cache,signal});
  if(!r.ok)throw Error('http-'+r.status+':'+path);
  const bytes=await r.arrayBuffer();
  return hash&&await this.digest(bytes)!==hash?null:bytes;
 };
 let b=await verified(immutable?'force-cache':'no-store');
 if(!b&&immutable)b=await verified('reload');
 if(!b)throw Error('bad-hash:'+path);
 const x=JSON.parse(new TextDecoder().decode(b));this.cache.set(path,x);return x})().finally(()=>this.pending.delete(path));this.pending.set(path,task);return task}
 ageDays(asOf){if(!/^\d{8}$/.test(asOf||''))throw Error('invalid-as-of');const iso=asOf.slice(0,4)+'-'+asOf.slice(4,6)+'-'+asOf.slice(6,8)+'T00:00:00+08:00';const age=(this.now()-Date.parse(iso))/DAY;if(!Number.isFinite(age))throw Error('invalid-as-of');return age}
 validManifest(m,slot){if(!m||m.schema_version!==SCHEMA||m.build_id!==slot.build_id||!Array.isArray(m.date_index)||m.date_index.length<91||m.industry_count!==124||m.index_count!==7)throw Error('invalid-manifest');if(m.as_of!==slot.as_of||m.date_index.at(-1)!==slot.as_of)throw Error('manifest-as-of');for(let i=0;i<m.date_index.length;i++){if(!/^\d{8}$/.test(m.date_index[i])||(i&&m.date_index[i]<=m.date_index[i-1]))throw Error('invalid-calendar')}return m}
 validBlock(b,file,m){if(!b||b.schema_version!==SCHEMA||b.build_id!==m.build_id||!Array.isArray(b.rows)||!b.rows.length)throw Error('invalid-block');if(b.display_start!==file.display_start||b.display_end!==file.display_end||b.context_start!==file.context_start||b.context_end!==file.context_end)throw Error('range-mismatch');const rowKeys=['date','D','MA3','K','K_MA5','industries','indices'],industryKeys=['code','name','normalized','return90','C','O'],indexKeys=['code','name','normalized'];const dates=b.rows.map(r=>r.date);if(dates[0]!==b.context_start||dates.at(-1)!==b.display_end||new Set(dates).size!==dates.length)throw Error('block-dates');for(let j=0;j<dates.length;j++)if(!/^\d{8}$/.test(dates[j])||(j&&dates[j]<=dates[j-1]))throw Error('block-order');let industryOrder=null,indexOrder=null;for(const r of b.rows){if(!exactKeys(r,rowKeys)||![r.D,r.MA3,r.K,r.K_MA5].every(Number.isFinite)||!Array.isArray(r.industries)||r.industries.length!==124||!Array.isArray(r.indices)||r.indices.length!==7)throw Error('row-shape');if(!industryOrder)industryOrder=r.industries.map(x=>x.code).join('|');if(!indexOrder)indexOrder=r.indices.map(x=>x.code).join('|');if(r.industries.map(x=>x.code).join('|')!==industryOrder||r.indices.map(x=>x.code).join('|')!==indexOrder)throw Error('code-order');for(const i of r.industries)if(!exactKeys(i,industryKeys)||!Number.isFinite(i.normalized)||!Number.isFinite(i.return90)||!Number.isFinite(i.C)||!Number.isFinite(i.O))throw Error('industry-shape');for(const i of r.indices)if(!exactKeys(i,indexKeys)||(i.normalized!==null&&!Number.isFinite(i.normalized)))throw Error('index-shape')}return b}
 async choose(state,slot){const ref=state[slot];if(!ref||ref.schema_version!==SCHEMA)throw Error('invalid-version');const age=this.ageDays(ref.as_of);if(slot==='current'&&age>this.maxAgeDays)throw Error('stale-current');const m=this.validManifest(await this.bytes(ref.manifest_path,ref.manifest_sha256),ref);const f=m.files.find(x=>x.kind==='latest180');if(!f)throw Error('missing-latest');const b=this.validBlock(await this.bytes('builds/'+m.build_id+'/'+f.path,f.sha256),f,m);return {ref,m,b,slot,age,expired:age>this.maxAgeDays}}
 async boot(){try{let state;
 if(this.readBundle)state=await this.readBundle('contribution');
 else {
  const response=await this.fetcher('state.json',{cache:'no-store'});
  if(!response.ok)throw Error('http-'+response.status+':state.json');
  state=JSON.parse(new TextDecoder().decode(await response.arrayBuffer()));
 }
 if(!state||state.schema_version!==STATE_SCHEMA)throw Error('invalid-bundle-state');const bundle={current:state.current?.dispersion,last_good:state.last_good?.dispersion};let chosen;try{chosen=await this.choose(bundle,'current');this.state='current'}catch(currentError){chosen=await this.choose(bundle,'last_good');this.state='stale-last-good'}this.selectedBuild=chosen.m.build_id;this.selectedAsOf=chosen.ref.as_of;this.expired=chosen.expired;this.manifest=chosen.m;this.calendar=chosen.m.date_index.slice();this.merge(chosen.b);this.lastError=null;return this}catch(e){this.state='unavailable';this.lastError=String(e);throw e}}
 merge(block){const next=new Map(this.rowMap);for(const r of block.rows)next.set(r.date,r);this.rowMap=next}
 fileFor(date){return this.manifest.files.find(f=>f.kind==='year'&&f.display_start<=date&&date<=f.display_end)}
 async ensureWindow(end){const g=++this.generation;this.currentTarget=end;const start=end-90;if(start<0)throw Error('window-before-history');const ds=this.calendar.slice(start,end+1);if(ds.length!==91)throw Error('window-size');const missing=ds.filter(d=>!this.rowMap.has(d));if(!missing.length)return this.view(end);const file=this.fileFor(this.calendar[end]);if(!file)throw Error('missing-year');try{const block=this.validBlock(await this.bytes('builds/'+this.selectedBuild+'/'+file.path,file.sha256),file,this.manifest);if(g!==this.generation)return null;const candidate=new Map(this.rowMap);for(const r of block.rows)candidate.set(r.date,r);if(ds.some(d=>!candidate.has(d)))throw Error('incomplete-window');this.rowMap=candidate;this.lastError=null;return this.view(end)}catch(e){if(g===this.generation)this.lastError=String(e);throw e}}
 view(end){const rows=this.calendar.slice(end-90,end+1).map(d=>this.rowMap.get(d));if(rows.length!==91||rows.some(x=>!x))throw Error('view-missing');const industries=rows[0].industries.map((_,i)=>({code:rows[0].industries[i].code,name:rows[0].industries[i].name,C:rows.map(x=>x.industries[i].C),O:rows.map(x=>x.industries[i].O),levels:rows.map(x=>x.industries[i].normalized)}));const indices=rows[0].indices.map((_,i)=>({code:rows[0].indices[i].code,name:rows[0].indices[i].name,levels:rows.map(x=>x.indices[i].normalized)}));return {dates:rows.map(x=>x.date),rows,industries,indices}}
 diagnostics(){return {selectedBuild:this.selectedBuild,selectedAsOf:this.selectedAsOf,expired:this.expired,calendarLength:this.calendar.length,loadedBlocks:[...this.cache.keys()].filter(x=>x.includes('/years/')),cacheKeys:[...this.cache.keys()],pendingCount:this.pending.size,requestLog:this.requestLog.slice(),currentTarget:this.currentTarget,lastError:this.lastError,state:this.state}}
}
return {DataStore,SCHEMA,STATE_SCHEMA,readBundle:startup};
});
