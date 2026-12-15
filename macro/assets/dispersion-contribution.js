/* public V31 adapter: verified sparse calendar data; no private loader or paths. */
(async()=>{const host=document.getElementById('dispersion-module'),scope=document.getElementById('dispersion-scope'),status=document.getElementById('dispersion-state'),fallback=document.getElementById('dispersion-fallback');const setState=(s,m='')=>{host.dataset.state=s;status.textContent=m};const showUnavailable=m=>{scope.hidden=true;fallback.hidden=false;fallback.textContent=m;setState('unavailable','')};let state='current',message='';try{const store=new window.DispersionDataStore.DataStore();await store.boot();state=store.state;message=state==='stale-last-good'?`当前构建不可用，使用最近有效构建${store.expired?'（已超过30日）':''}。`:'';const latest=[...store.rowMap.values()].sort((a,b)=>a.date.localeCompare(b.date)),first=latest[0];const DATA={dates:store.calendar.slice(),codes:first.industries.map(x=>x.code),names:first.industries.map(x=>x.name),values:first.industries.map(()=>Array(store.calendar.length).fill(null)),oriented:first.industries.map(()=>Array(store.calendar.length).fill(null)),levels:first.industries.map(()=>Array(store.calendar.length).fill(null)),exact:Array(store.calendar.length).fill(null),smoothed:Array(store.calendar.length).fill(null)};function mergeRows(rows){for(const r of rows){const j=store.calendar.indexOf(r.date);if(j<0)throw Error('calendar-row');DATA.exact[j]=r.D;DATA.smoothed[j]=r.MA3;r.industries.forEach((x,i)=>{DATA.values[i][j]=x.C;DATA.oriented[i][j]=x.O;DATA.levels[i][j]=x.normalized})}}mergeRows(latest);window.__dispersionPublic=store.diagnostics();
// Only the current renderer owns the initial selection and SVG.
const N=DATA.dates.length;
let period='1',endIndex=N-1,selected=null,hovered=null;const svg=document.getElementById('plot'),rankList=document.getElementById('rank-list'),meta=document.getElementById('meta'),summary=document.getElementById('summary'),scopeName=document.getElementById('scope-name'),scopeNote=document.getElementById('scope-note'),slider=document.getElementById('time-slider'),band=document.getElementById('window-band'),caption=document.getElementById('window-caption');slider.min=90;slider.max=N-1;slider.value=endIndex;document.getElementById('history-start').textContent=DATA.dates[90].slice(0,4)+'-'+DATA.dates[90].slice(4,6);document.getElementById('history-end').textContent=DATA.dates[N-1].slice(0,4)+'-'+DATA.dates[N-1].slice(4,6);
function esc(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function dt(s){return s.slice(2,4)+'-'+s.slice(4,6)+'-'+s.slice(6,8)}
function updateTimeline(){const start=endIndex-90,left=start/(N-1)*100,width=90/(N-1)*100;band.style.left=left+'%';band.style.width=width+'%';caption.textContent=dt(DATA.dates[start])+' → '+dt(DATA.dates[endIndex])}
let pool,updateRows,renderList,drawChart;
(()=>{
const O18=DATA.oriented,HQ25=DATA.exact/* original SDR series; lazy year merges update published D in place */,LOCK_KEY='onechart.v20.locked-sectors';
let brush=null,dragging=false,pointerMoved=false,downX=0,downCode=null,dragA=0,dragB=0,locks18=[],search18='',geo=null,inspect18=null,barScale18='absolute',overlayHQL25=false,hoverFrame28=null;
try{const saved=JSON.parse(sessionStorage.getItem(LOCK_KEY)||'[]');locks18=Array.isArray(saved)?saved.filter(code=>DATA.codes.includes(code)).slice(-2):[]}catch(e){locks18=[]}
window.setBarScale23=mode=>{barScale18=mode==='adaptive'?'adaptive':'absolute';drawChart()};window.toggleHQL25=()=>{overlayHQL25=!overlayHQL25;drawChart()};
function persist18(){try{sessionStorage.setItem(LOCK_KEY,JSON.stringify(locks18))}catch(e){}}
const LOCK_COLORS29=['#ad8959','#3b9eb3'];function isLocked18(code){return locks18.includes(code)}function lockColor29(code){const index=locks18.indexOf(code);return index>=0?LOCK_COLORS29[index%LOCK_COLORS29.length]:LOCK_COLORS29[0]}
function bounds18(){if(brush){const ws=endIndex-90;return{start:ws+brush[0],end:ws+brush[1],count:brush[1]-brush[0],custom:true}}const n=Number(period);return{start:endIndex-n,end:endIndex,count:n,custom:false}}
function oBetween(i,a,b){return DATA.oriented[i].slice(a+1,b+1).reduce((z,v)=>z+(Number.isFinite(v)?v:0),0)}
function cBetween(i,a,b){return DATA.values[i].slice(a+1,b+1).reduce((z,v)=>z+(Number.isFinite(v)?v:0),0)}
function oval18(i){const b=bounds18();return oBetween(i,b.start,b.end)}
function cval18(i){const b=bounds18();return cBetween(i,b.start,b.end)}
function return18(i){const b=bounds18(),start=DATA.levels[i][b.start],end=DATA.levels[i][b.end];return start>0?end/start-1:0}
function effect18(v){return(v>=0?'扩 ':'敛 ')+Math.abs(v).toFixed(3)}
function state18(i){const o=oval18(i),c=cval18(i);if(o>=0&&c>=0)return'进攻';if(o<0&&c>=0)return'走弱';if(o<0&&c<0)return'回落';return'修复'}
function allValues18(){return DATA.codes.map((code,i)=>({i,code,name:DATA.names[i],value:oval18(i),structure:cval18(i),change:return18(i)}))}
function base18(){const vals=allValues18();if(search18){const q=search18.toLowerCase(),matches=vals.filter(x=>x.name.toLowerCase().includes(q)||x.code.toLowerCase().includes(q)).sort((a,b)=>Math.abs(b.value)-Math.abs(a.value)||a.name.localeCompare(b.name,'zh-CN'));return matches.slice(0,20)}const pos=vals.filter(x=>x.value>1e-12).sort((a,b)=>b.value-a.value||a.code.localeCompare(b.code)).slice(0,10),neg=vals.filter(x=>x.value<-1e-12).sort((a,b)=>a.value-b.value||a.code.localeCompare(b.code)).slice(0,10);return pos.concat(neg).sort((a,b)=>b.value-a.value||a.code.localeCompare(b.code))}
function lockedItems18(){return locks18.map(code=>{const i=DATA.codes.indexOf(code);return i<0?null:{i,code,name:DATA.names[i],value:oval18(i),structure:cval18(i),change:return18(i),pinned:true}}).filter(Boolean)}
pool=function(){const p=base18();lockedItems18().forEach(item=>{if(!p.some(x=>x.code===item.code))p.push(item)});return p.sort((a,b)=>b.value-a.value||a.code.localeCompare(b.code))};
updateRows=function(){rankList.querySelectorAll('.rank-row').forEach(r=>{const code=r.dataset.code;r.classList.toggle('hovered',code===hovered);r.classList.toggle('selected',code===selected);r.classList.toggle('locked',isLocked18(code));const hint=r.querySelector('.lock-hint');if(hint)hint.textContent=isLocked18(code)?'双击解锁':code===selected?'双击锁定':''})};
function rangeTitle18(){const b=bounds18();return b.custom?`框选 ${dt(DATA.dates[b.start])} → ${dt(DATA.dates[b.end])}`:`${period}日`}
function updateSearchExit25(name=''){const exit=document.getElementById('search-exit25');if(!exit)return;exit.hidden=!search18;exit.textContent=name?`已选：${name} · × 返回贡献榜（Esc）`:'× 退出搜索，返回贡献榜（Esc）'}
function clearSearch25(){const input=document.getElementById('industry-search18');if(input)input.value='';search18='';hovered=null;updateSearchExit25();renderList();if(pool().length)drawChart()}
function ensureSearch18(){let input=document.getElementById('industry-search18');if(input)return input;input=document.createElement('input');input.id='industry-search18';input.className='industry-search';input.type='search';input.placeholder='搜索板块名';input.autocomplete='off';scopeName.parentElement.insertAdjacentElement('beforebegin',input);const exit=document.createElement('button');exit.id='search-exit25';exit.className='search-exit25';exit.type='button';exit.hidden=true;exit.onclick=clearSearch25;input.insertAdjacentElement('afterend',exit);input.oninput=()=>{search18=input.value.trim();hovered=null;updateSearchExit25();renderList();if(pool().length)drawChart()};return input}
renderList=function(){ensureSearch18();const p=pool(),b=bounds18();scopeName.textContent=search18?`搜索结果 ${p.filter(x=>!x.pinned||x.name.includes(search18)).length} 个`:b.custom?`${rangeTitle18()}贡献榜`:`${period}日贡献榜`;scopeNote.textContent=search18?'按名称检索全部124个行业。':b.custom?'按框选区间贡献正负各取10个行业；点击主图清除框选。':'按贡献正负各取10个行业。';rankList.previousElementSibling.innerHTML=`<span>行业</span><span style="text-align:center">${b.custom?'区间':period+'日'}状态</span><span style="text-align:right">贡献</span><span style="text-align:right">涨跌幅</span>`;if(!p.length){rankList.innerHTML='<div class="search-empty">没有匹配板块</div>';return}if(!selected||!p.some(s=>s.code===selected))selected=locks18.find(code=>p.some(s=>s.code===code))||p[0].code;rankList.innerHTML=p.map(s=>{const up=s.value>=0,rise=s.change>=0;return`<div class="rank-row" data-code="${s.code}"><span class="name-wrap"><span class="name">${esc(s.name)}</span><small class="lock-hint"></small></span><span class="state">${state18(s.i)}</span><span class="direction-value ${up?'positive':'negative'}">${s.value>=0?'+':''}${s.value.toFixed(3)}</span><span class="return-value ${rise?'positive':'negative'}">${rise?'+':''}${(s.change*100).toFixed(1)}%</span></div>`}).join('');rankList.querySelectorAll('.rank-row').forEach(r=>{r.onmouseenter=()=>{hovered=r.dataset.code;drawChart();updateRows()};r.onmouseleave=()=>{hovered=null;drawChart();updateRows()};r.onclick=()=>{selected=r.dataset.code;hovered=null;if(search18)updateSearchExit25(DATA.names[DATA.codes.indexOf(selected)]);drawChart();updateRows()};r.ondblclick=()=>{selected=r.dataset.code;if(search18)updateSearchExit25(DATA.names[DATA.codes.indexOf(selected)]);const code=r.dataset.code,pos=locks18.indexOf(code);if(pos>=0)locks18.splice(pos,1);else{if(locks18.length>=2)locks18.shift();locks18.push(code)}persist18();renderList();drawChart()}});updateRows()};
function curve18(item){const start=endIndex-90,raw=[0],points=[{date:DATA.dates[start],raw:0,ma5:0,dailyO:0,dailyC:0}];let total=0;for(let p=start+1;p<=endIndex;p++){total+=O18[item.i][p];raw.push(total);points.push({date:DATA.dates[p],raw:total,ma5:raw.slice(-5).reduce((z,x)=>z+x,0)/Math.min(5,raw.length),dailyO:O18[item.i][p],dailyC:DATA.values[item.i][p]})}return points}
function svgPoint18(e){const pt=svg.createSVGPoint();pt.x=e.clientX;pt.y=e.clientY;return pt.matrixTransform(svg.getScreenCTM().inverse())}
function svgIndex18(e){if(!geo)return 0;const q=svgPoint18(e);return Math.max(0,Math.min(90,Math.round((q.x-geo.L)/geo.inner*90)))}
function brushMarkup18(a,b,preview=false){if(!geo)return'';let lo=Math.min(a,b),hi=Math.max(a,b);if(hi===lo)hi=Math.min(90,lo+1);const x1=geo.x(lo),x2=geo.x(hi),ws=endIndex-90,d1=dt(DATA.dates[ws+lo]),d2=dt(DATA.dates[ws+hi]),labelY=geo.T+geo.H+5,textY=labelY+13;return`<rect x="${x1}" y="${geo.T}" width="${Math.max(2,x2-x1)}" height="${geo.H}" fill="#557da8" opacity="${preview?.08:.12}"/><line x1="${x1}" y1="${geo.T}" x2="${x1}" y2="${geo.T+geo.H}" stroke="#557da8" stroke-width="1.3" stroke-dasharray="0 5" stroke-linecap="round"/><line x1="${x2}" y1="${geo.T}" x2="${x2}" y2="${geo.T+geo.H}" stroke="#557da8" stroke-width="1.3" stroke-dasharray="0 5" stroke-linecap="round"/><rect x="${x1+3}" y="${labelY}" width="62" height="18" rx="4" fill="#315f8a" opacity=".92"/><text x="${x1+8}" y="${textY}" fill="#fff" font-size="11">${d1}</text><rect x="${Math.max(x1+68,x2-65)}" y="${labelY}" width="62" height="18" rx="4" fill="#315f8a" opacity=".92"/><text x="${Math.max(x1+73,x2-60)}" y="${textY}" fill="#fff" font-size="11">${d2}</text>`}
function preview18(){const g=svg.querySelector('#brush-preview18');if(g)g.innerHTML=brushMarkup18(dragA,dragB,true)}
drawChart=function(){const p=pool(),active=hovered||selected||locks18[0]||p[0].code,all=p.map(x=>({...x,points:curve18(x)})),focus=all.find(x=>x.code===active),raw=all.flatMap(s=>s.points.flatMap(q=>[Math.abs(q.raw),Math.abs(q.ma5)])).filter(v=>v>1e-10).sort((a,b)=>a-b),c=raw[Math.floor(raw.length*.5)]||.01,tf=v=>Math.asinh(v/c),maxT=Math.max(.01,...raw.map(tf))*1.08,W=Math.round(svg.clientWidth||1000),plotStyle=getComputedStyle(svg),L=parseFloat(plotStyle.getPropertyValue('--sdr-plot-left'))||44,R=parseFloat(plotStyle.getPropertyValue('--sdr-plot-right'))||40,T=45,H=450,inner=W-L-R,x=i=>L+i/90*inner,y=v=>T+H/2-tf(v)/maxT*(H/2-18),zero=y(0),distance=s=>Math.sqrt(s.points.reduce((z,q,i)=>z+(tf(q.raw)-tf(focus.points[i].raw))**2,0)/91),maxDist=Math.max(.001,...all.map(distance)),b=bounds18(),ov=oval18(focus.i),cv=cval18(focus.i),focusColor=isLocked18(focus.code)?lockColor29(focus.code):'#557da8',ws=endIndex-90,startOff=b.start-ws,endOff=b.end-ws;geo={L,inner,T,H,x};meta.textContent=`固定90日窗口 ｜ ${b.custom?rangeTitle18():'按 '+period+' 日贡献排序'} ｜ 左键横向拖拽框选`;let out=`<rect id="contribution-surface" x="${L}" y="${T}" width="${inner}" height="${H+188}" fill="var(--plot-surface)"/><line id="contribution-zero-line" x1="${L}" y1="${zero}" x2="${W-R}" y2="${zero}" stroke="#8e9caa" stroke-width="1.3"/><text x="${L}" y="25" fill="#475569" font-size="13" font-weight="700">${b.custom?'固定90日窗口 ｜ '+rangeTitle18():'固定90日窗口 ｜ 按 '+period+' 日贡献排序'}</text><text x="${W-R}" y="${zero-7}" text-anchor="end" fill="#7c8997" font-size="11">阶段强弱分界线</text><text x="${L+8}" y="${T+18}" fill="#a34f4b" font-size="11">累计相对向上迁移</text><text x="${L+8}" y="${T+H-8}" fill="#477c75" font-size="11">累计相对向下迁移</text>`;out+=`<g id="hql-toggle25" transform="translate(${W-R-96},7)" onclick="toggleHQL25()" style="cursor:pointer"><text x="44" y="15" fill="#64748b" font-size="12" font-weight="700">离散指数</text><rect x="0" y="2" width="34" height="18" rx="9" fill="${overlayHQL25?'#d64b45':'#cbd5df'}"/><circle cx="${overlayHQL25?25:9}" cy="11" r="7" fill="#fff"/></g>`;if(overlayHQL25){const hseries=HQ25.slice(ws,endIndex+1),hv=hseries.filter(v=>v!==null),hmin=Math.min(...hv),hmax=Math.max(...hv),hpad=Math.max(.01,(hmax-hmin)*.08),hlo=hmin-hpad,hhi=hmax+hpad,hy=v=>T+H-(v-hlo)/(hhi-hlo)*H,hmaxIndex=hseries.indexOf(hmax),hminIndex=hseries.indexOf(hmin),labelX=i=>Math.max(L+22,Math.min(W-R-22,x(i)));let hstarted=false;const hpath=hseries.map((v,i)=>{if(v===null)return'';const command=hstarted?'L':'M';hstarted=true;return`${command} ${x(i)} ${hy(v)}`}).join(' ');out+=`<path id="hql-curve25" d="${hpath}" fill="none" stroke="#d64b45" stroke-width="2.1" opacity=".82" stroke-linejoin="round"><title>离散指数（原始值）</title></path><circle cx="${x(hmaxIndex)}" cy="${hy(hmax)}" r="2.6" fill="#d64b45"/><text x="${labelX(hmaxIndex)}" y="${hy(hmax)-8}" text-anchor="middle" fill="#b64f4a" font-size="11" font-weight="800">${hmax.toFixed(1)}</text><circle cx="${x(hminIndex)}" cy="${hy(hmin)}" r="2.6" fill="#d64b45"/><text x="${labelX(hminIndex)}" y="${hy(hmin)+14}" text-anchor="middle" fill="#b64f4a" font-size="11" font-weight="800">${hmin.toFixed(1)}</text>`}function dpath(s,key){return s.points.map((q,i)=>(i?'L':'M')+' '+x(i)+' '+y(q[key])).join(' ')}all.filter(s=>s.code!==active).forEach(s=>{const near=1-distance(s)/maxDist,opacity=.08+.48*near*near,width=.8+1.1*near,isLock=isLocked18(s.code),up=s.value>=0,color=isLock?lockColor29(s.code):up?'#d64b45':'#5f8b84';out+=`<path data-code="${s.code}" d="${dpath(s,'raw')}" fill="none" stroke="${color}" stroke-width="${isLock?2.8:width}" opacity="${isLock?.96:opacity}" stroke-linejoin="round"><title>${esc(s.name)}｜方向性 ${s.value>=0?'+':''}${s.value.toFixed(3)}｜结构 ${effect18(s.structure)}</title></path>`});out+=`<path d="${dpath(focus,'ma5')}" fill="none" stroke="#8797a7" stroke-width="1.4" stroke-dasharray="5 4" opacity=".7"/><path data-code="${focus.code}" d="${dpath(focus,'raw')}" fill="none" stroke="${focusColor}" stroke-width="4.2" stroke-linejoin="round"><title>${esc(focus.name)}</title></path>`;const point=focus.points[endOff];out+=`<circle cx="${x(startOff)}" cy="${y(focus.points[startOff].raw)}" r="4" fill="#fff" stroke="${focusColor}" stroke-width="1.6"/><circle cx="${x(endOff)}" cy="${y(point.raw)}" r="5.25" fill="${focusColor}"/><text x="${x(endOff)-5}" y="${y(point.raw)-12}" text-anchor="end" fill="${focusColor}" font-size="15" font-weight="900">${esc(focus.name)} ${ov>=0?'+':''}${ov.toFixed(3)}</text><text x="${L}" y="530" fill="#7c8997" font-size="11">${dt(focus.points[0].date)}</text><text x="${(L+W-R)/2}" y="530" text-anchor="middle" fill="#64748b" font-size="11" font-weight="650">90日窗口累计离散贡献（虚线为MA5）</text><text x="${W-R}" y="530" text-anchor="end" fill="#7c8997" font-size="11">${dt(focus.points[90].date)}</text>`;const base=625,maxBarH=54,bw=Math.max(2,inner/91*.68),dayIndex=inspect18===null?90:inspect18,day=focus.points[dayIndex],adaptiveDaily=Math.max(.001,...focus.points.map(q=>Math.abs(q.dailyC))),scaleMax=barScale18==='adaptive'?adaptiveDaily:2.50,dayValue=`${day.dailyO>=0?'+':''}${day.dailyO.toFixed(3)}`;out+=`<line x1="${L}" y1="${base}" x2="${W-R}" y2="${base}" stroke="#aebac6"/><text x="${L}" y="558" fill="#64748b" font-size="11" font-weight="700">当日离散度贡献：${dayValue}｜橙色＝扩大分化，蓝色＝缩小分化</text>`;focus.points.forEach((q,i)=>{const hh=Math.min(maxBarH,Math.abs(q.dailyC)/scaleMax*maxBarH),color=q.dailyC>=0?'#d58a3a':'#4d7fa8',up=q.dailyO>=0,effect=q.dailyC>=0?'扩大分化':'缩小分化',move=up?'贡献向上':'贡献向下',opacity=.55+.35*Math.min(1,Math.abs(q.dailyC)/scaleMax),value=`${q.dailyO>=0?'+':''}${q.dailyO.toFixed(6)}`,structure=`${q.dailyC>=0?'+':''}${q.dailyC.toFixed(6)}`,activeDay=inspect18===i;out+=`<rect class="daily-bar23" x="${Math.max(L+1,Math.min(W-R-bw-1,x(i)-bw/2))}" y="${up?base-Math.max(1,hh):base}" width="${bw}" height="${Math.max(1,hh)}" fill="${color}" opacity="${opacity}" stroke="${activeDay?'#334155':'none'}" stroke-width="${activeDay?1.4:0}"><title>${dt(q.date)}｜${move}｜${effect}｜贡献 ${value}｜精确结构 ${structure}</title></rect>`});if(inspect18!==null){const probe=focus.points[inspect18],px=x(inspect18),rows=[{name:focus.name,value:probe.raw,color:focusColor,digits:3}],lockedSeries=all.filter(s=>isLocked18(s.code)&&s.code!==focus.code);out+=`<line id="date-probe23" x1="${px}" y1="${T}" x2="${px}" y2="${base+maxBarH+3}" stroke="#6f8092" stroke-width="1" stroke-dasharray="4 5" pointer-events="none"/><circle cx="${px}" cy="${y(probe.raw)}" r="3" fill="#fff" stroke="${focusColor}" stroke-width="1.5" pointer-events="none"/>`;lockedSeries.forEach(s=>{const value=s.points[inspect18].raw,lockColor=lockColor29(s.code);rows.push({name:s.name,value,color:lockColor,digits:3});out+=`<circle cx="${px}" cy="${y(value)}" r="2.7" fill="#fff" stroke="${lockColor}" stroke-width="1.4" pointer-events="none"/>`});const hqValue=overlayHQL25?HQ25[ws+inspect18]:null;if(hqValue!==null)rows.push({name:'离散指数',value:hqValue,color:'#d64b45',digits:1});const boxW=188,boxH=24+rows.length*17,preferred=px>W-R-boxW-18?px-boxW-10:px+10,boxX=Math.max(L+4,Math.min(W-R-boxW-4,preferred)),boxY=T+10;out+=`<g id="probe-values28" pointer-events="none" style="filter:drop-shadow(0 4px 10px rgba(15,23,42,.10))"><rect x="${boxX}" y="${boxY}" width="${boxW}" height="${boxH}" rx="7" fill="#fff" opacity=".60" stroke="#d7e0ea"/><text x="${boxX+9}" y="${boxY+15}" fill="#64748b" font-size="12" font-weight="700">${dt(probe.date)}</text>${rows.map((row,j)=>`<circle cx="${boxX+10}" cy="${boxY+29+j*17}" r="3" fill="${row.color}"/><text x="${boxX+18}" y="${boxY+32+j*17}" fill="#475569" font-size="12" font-weight="700">${esc(row.name)}</text><text x="${boxX+boxW-8}" y="${boxY+32+j*17}" text-anchor="end" fill="${row.color}" font-size="12" font-weight="800">${row.value>=0?'+':''}${row.value.toFixed(row.digits)}</text>`).join('')}</g>`}const toggleX=W-R-146,toggleY=540,activeX=barScale18==='adaptive'?2:72;out+=`<g id="bar-scale23" transform="translate(${toggleX},${toggleY})" font-size="12" font-weight="750"><rect width="144" height="26" rx="8" fill="#e8edf3"/><rect x="${activeX}" y="2" width="70" height="22" rx="6" fill="#557da8"/><g data-bar-scale23="adaptive" onclick="setBarScale23('adaptive')" style="cursor:pointer"><rect width="72" height="26" fill="transparent"/><text x="36" y="17" text-anchor="middle" fill="${barScale18==='adaptive'?'#fff':'#64748b'}">自适应</text></g><g data-bar-scale23="absolute" onclick="setBarScale23('absolute')" style="cursor:pointer"><rect x="72" width="72" height="26" fill="transparent"/><text x="108" y="17" text-anchor="middle" fill="${barScale18==='absolute'?'#fff':'#64748b'}">绝对</text></g></g>`;if(brush)out+=`<g id="brush-active18">${brushMarkup18(brush[0],brush[1])}</g>`;out+=`<g id="brush-preview18"></g>`;svg.innerHTML=out;summary.textContent=`${focus.name}｜${rangeTitle18()}方向性 ${ov>=0?'+':''}${ov.toFixed(3)}｜结构 ${effect18(cv)}｜状态 ${state18(focus.i)}｜最新1日贡献 ${oBetween(focus.i,endIndex-1,endIndex)>=0?'+':''}${oBetween(focus.i,endIndex-1,endIndex).toFixed(3)}${isLocked18(focus.code)?'｜已锁定':''}。`;svg.onpointerdown=e=>{const q=svgPoint18(e);if(q.x<L||q.x>W-R||q.y<T||q.y>T+H)return;e.preventDefault();dragging=true;pointerMoved=false;downX=e.clientX;downCode=e.target?.dataset?.code||null;dragA=dragB=svgIndex18(e);try{svg.setPointerCapture(e.pointerId)}catch(_){}};svg.onpointermove=e=>{if(!dragging){const q=svgPoint18(e);if(q.x<L||q.x>W-R||q.y<T||q.y>T+H)return;const next=svgIndex18(e);if(next===inspect18)return;if(hoverFrame28)cancelAnimationFrame(hoverFrame28);hoverFrame28=requestAnimationFrame(()=>{inspect18=next;hoverFrame28=null;drawChart()});return}if(Math.abs(e.clientX-downX)>4)pointerMoved=true;if(!pointerMoved)return;dragB=svgIndex18(e);preview18()};svg.onpointerup=e=>{if(!dragging)return;dragging=false;dragB=svgIndex18(e);try{svg.releasePointerCapture(e.pointerId)}catch(_){}if(pointerMoved&&Math.abs(dragB-dragA)>=1){brush=[Math.min(dragA,dragB),Math.max(dragA,dragB)];inspect18=null;document.querySelectorAll('[data-period]').forEach(x=>x.classList.remove('active'));renderList();drawChart();return}const hadBrush=Boolean(brush);if(hadBrush){brush=null;document.querySelectorAll('[data-period]').forEach(x=>x.classList.toggle('active',x.dataset.period===period))}if(downCode){selected=downCode;hovered=null}renderList();drawChart()};svg.onpointerleave=()=>{if(!dragging&&inspect18!==null){inspect18=null;drawChart()}};svg.ondblclick=e=>{const q=svgPoint18(e);if(q.x<L||q.x>W-R||q.y<T||q.y>T+H)return;e.preventDefault();brush=null;inspect18=null;document.querySelector(`[data-period="${period}"]`).classList.add('active');renderList();drawChart()};updateTimeline();updateRows()};
document.querySelectorAll('[data-period]').forEach(btn=>btn.onclick=()=>{brush=null;inspect18=null;period=btn.dataset.period;hovered=null;document.querySelectorAll('[data-period]').forEach(x=>x.classList.toggle('active',x===btn));renderList();if(pool().length)drawChart()});
slider.oninput=()=>{brush=null;inspect18=null;endIndex=Number(slider.value);hovered=null;renderList();if(pool().length)drawChart()};
function restorePeriod25(){document.querySelectorAll('[data-period]').forEach(x=>x.classList.toggle('active',x.dataset.period===period))}
document.addEventListener('keydown',e=>{const key=e.key,target=e.target,typing=target&&(['INPUT','TEXTAREA','SELECT','BUTTON'].includes(target.tagName)||target.isContentEditable);if(key==='Escape'&&search18){e.preventDefault();clearSearch25();if(target?.blur)target.blur();return}if(typing)return;if(key==='Escape'){if(brush||inspect18!==null){e.preventDefault();brush=null;inspect18=null;restorePeriod25();renderList();drawChart()}return}if(key!=='ArrowLeft'&&key!=='ArrowRight')return;const delta=key==='ArrowLeft'?-1:1;if(brush){const length=brush[1]-brush[0],start=Math.max(0,Math.min(90-length,brush[0]+delta));if(start===brush[0])return;e.preventDefault();brush=[start,start+length];renderList();drawChart();return}if(inspect18!==null){const next=Math.max(0,Math.min(90,inspect18+delta));if(next===inspect18)return;e.preventDefault();inspect18=next;drawChart()}});
renderList();drawChart();
})();
(()=>{
const card=document.querySelector('.card'),h1=card?.querySelector(':scope>h1'),note=card?.querySelector(':scope>.note'),privacy=card?.querySelector(':scope>.privacy'),legend=card?.querySelector(':scope>.legend'),metaNode=card?.querySelector(':scope>.meta'),layout=card?.querySelector(':scope>.layout');
if(card&&h1&&note&&privacy&&legend&&metaNode&&layout){const header=document.createElement('div'),title=document.createElement('div'),info=document.createElement('div');header.className='prototype-header';title.className='prototype-title';info.className='prototype-info';title.append(h1,note);header.append(title,privacy);info.append(legend,metaNode);card.insertBefore(header,layout);card.insertBefore(info,layout)}
window.addEventListener('keydown',e=>{if(e.key==='Escape'){const plot=document.getElementById('plot');if(plot?.ondblclick){const r=plot.getBoundingClientRect();plot.ondblclick({clientX:r.left+r.width/2,clientY:r.top+r.height*.35,preventDefault(){}})}}});
})();
(()=>{
const title=document.querySelector('.timeline-title'),caption=document.getElementById('window-caption'),plot=document.getElementById('plot');
if(title&&caption){const label=title.querySelector('b');if(label)label.textContent='90日窗口';caption.hidden=true;const controls=document.createElement('div');controls.className='date-controls';controls.innerHTML='<button id="date-prev20" type="button" aria-label="前一交易日">‹</button><strong id="date-display20" class="date-display"></strong><button id="date-next20" type="button" aria-label="后一交易日">›</button>';title.appendChild(controls);const interval=document.createElement('div');interval.className='timeline-interval';interval.innerHTML='<time id="date-start20"></time><span aria-hidden="true">→</span>';const display=document.getElementById('date-display20');interval.append(display);title.insertBefore(interval,controls);const startDisplay=document.getElementById('date-start20'),prev=document.getElementById('date-prev20'),next=document.getElementById('date-next20'),iso=s=>`${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}`;function sync(){startDisplay.textContent=iso(DATA.dates[endIndex-90]);startDisplay.dateTime=iso(DATA.dates[endIndex-90]);display.textContent=iso(DATA.dates[endIndex]);prev.disabled=endIndex<=90;next.disabled=endIndex>=DATA.dates.length-1}function move(index){const target=Math.max(90,Math.min(DATA.dates.length-1,index));slider.value=target;slider.dispatchEvent(new Event('input',{bubbles:true}));sync()}function bindHold(button,delta){let delay=null,repeat=null;const step=()=>move(endIndex+delta),stop=()=>{if(delay)clearTimeout(delay);if(repeat)clearInterval(repeat);delay=repeat=null};button.onpointerdown=e=>{e.preventDefault();stop();step();try{button.setPointerCapture(e.pointerId)}catch(_){}delay=setTimeout(()=>{repeat=setInterval(step,75)},360)};button.onpointerup=stop;button.onpointercancel=stop;button.onpointerleave=stop;button.onclick=e=>e.preventDefault();button.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();step()}}}bindHold(prev,-1);bindHold(next,1);new MutationObserver(sync).observe(caption,{childList:true,subtree:true,characterData:true});sync();const historyEnd=document.getElementById('history-end');if(historyEnd)historyEnd.textContent='最新'}
if(plot){const thin=()=>plot.querySelectorAll('path[stroke-width="4.2"]').forEach(path=>path.setAttribute('stroke-width','2.25'));new MutationObserver(thin).observe(plot,{childList:true,subtree:true});thin()}
})();
(()=>{
const tabs=document.querySelector('.period-tabs'),buttons=tabs?[...tabs.querySelectorAll('[data-period]')]:[];function syncTabs(){if(!tabs)return;const index=buttons.findIndex(button=>button.classList.contains('active'));tabs.classList.toggle('custom-range',index<0);if(index>=0)tabs.style.setProperty('--period-index',String(index))}if(tabs){new MutationObserver(syncTabs).observe(tabs,{subtree:true,attributes:true,attributeFilter:['class']});buttons.forEach(button=>button.addEventListener('click',()=>requestAnimationFrame(syncTabs)));syncTabs()}
const legend=document.querySelector('.prototype-info .legend');if(legend)legend.remove();
const plot=document.getElementById('plot');function semanticLayer(){if(!plot)return;[...plot.querySelectorAll('text')].forEach(node=>{if(node.textContent==='累计相对向上迁移'||node.textContent==='累计相对向下迁移')node.remove()})}if(plot){new MutationObserver(semanticLayer).observe(plot,{childList:true});semanticLayer()}
})();
   
(()=>{
 const svg=document.getElementById('plot'),pane=svg?.closest('.chart-pane');
 if(!svg||!pane)return;
 const tip=document.createElement('div');
 tip.className='contribution-html-tooltip';tip.hidden=true;tip.setAttribute('role','tooltip');
 pane.appendChild(tip);
 let pointer=null,frame=0;
 const escapeHTML=value=>String(value??'').replace(/[&<>\"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[ch]));
 function place(){
   if(!pointer||tip.hidden)return;
   const rect=pane.getBoundingClientRect(),gap=12,edge=8,w=tip.offsetWidth,h=tip.offsetHeight;
   let x=pointer.x-rect.left+gap,y=pointer.y-rect.top+gap;
   if(x+w>rect.width-edge)x=pointer.x-rect.left-w-gap;
   if(y+h>rect.height-edge)y=pointer.y-rect.top-h-gap;
   tip.style.left=Math.max(edge,Math.min(rect.width-w-edge,x))+'px';
   tip.style.top=Math.max(edge,Math.min(rect.height-h-edge,y))+'px';
 }
 function sync(){
   frame=0;
   const probe=svg.querySelector('#probe-values28');
   if(!pointer||!probe){tip.hidden=true;return;}
   const texts=[...probe.querySelectorAll('text')].map(node=>node.textContent||'');
   if(!texts.length){tip.hidden=true;return;}
   const dots=[...probe.querySelectorAll('circle')].map(node=>node.getAttribute('fill')||'#64748b');
   const rows=[];
   for(let i=1,row=0;i+1<texts.length;i+=2,row++)rows.push(`<div class="contribution-tooltip-row"><span class="contribution-tooltip-dot" style="background:${escapeHTML(dots[row]||'#64748b')}"></span><span>${escapeHTML(texts[i])}</span><span class="contribution-tooltip-value">${escapeHTML(texts[i+1])}</span></div>`);
   tip.innerHTML=`<div class="contribution-tooltip-date">${escapeHTML(texts[0])}</div>${rows.join('')}`;
   tip.hidden=false;place();
 }
 function schedule(){if(!frame)frame=requestAnimationFrame(sync)}
 svg.addEventListener('pointermove',event=>{pointer={x:event.clientX,y:event.clientY};schedule()});
 svg.addEventListener('pointerleave',()=>{pointer=null;tip.hidden=true});
 new MutationObserver(schedule).observe(svg,{childList:true,subtree:true});
 window.addEventListener('resize',place);
})();


const v31MarkerBinding=()=>{const overlay=svg.querySelector('#hql-curve25');if(overlay)overlay.setAttribute('data-v31-overlay','hql-overlay26');rankList.querySelectorAll('.rank-row.locked').forEach((node,i)=>node.setAttribute('data-v31-lock-slot','lock-slot-'+i))};new MutationObserver(v31MarkerBinding).observe(svg,{childList:true,subtree:true});new MutationObserver(v31MarkerBinding).observe(rankList,{childList:true,subtree:true});v31MarkerBinding();
let publicGeneration=0;const publicSlider=slider;publicSlider.oninput=async()=>{const target=Number(publicSlider.value),g=++publicGeneration;try{const next=await store.ensureWindow(target);if(g!==publicGeneration||!next)return;mergeRows(next.rows);endIndex=target;brush=null;inspect18=null;hovered=null;renderList();drawChart();window.__dispersionPublic=store.diagnostics()}catch(e){publicSlider.value=endIndex;status.textContent='历史块加载失败，保留当前窗口。';window.__dispersionPublic=store.diagnostics()}};window.addEventListener('onechart-theme-change',()=>{if(!scope.hidden)drawChart()});fallback.hidden=true;scope.hidden=false;setState(state,message);
}catch(error){showUnavailable('离散度贡献暂不可用，高切低指标保持正常。');console.error('dispersion module',error)}})();
/* Lazy public constituent detail; no raw membership or moneyflow is fetched. */
(()=>{
const list=document.getElementById('rank-list');if(!list)return;
let drawer=null,scrim=null,requestToken=0,isOpen=false,opener=null,motionEpoch=0,drawerMotion=null,scrimMotion=null;const documents=new Map();
const currentDate=()=>((document.getElementById('date-display20')?.textContent)||'').replaceAll('-','');
const activePeriod=()=>document.querySelector('[data-period].active')?.dataset.period||null;
function animateDrawer(next){
 const epoch=++motionEpoch,style=getComputedStyle(drawer),shade=getComputedStyle(scrim),from=drawer.hidden?{opacity:0,transform:'translateX(14px)'}:{opacity:Number(style.opacity),transform:style.transform},shadeFrom=scrim.hidden?0:Number(shade.opacity);
 drawerMotion?.cancel();scrimMotion?.cancel();drawerMotion=scrimMotion=null;
 drawer.hidden=scrim.hidden=false;drawer.inert=!next;drawer.setAttribute('aria-hidden',String(!next));scrim.style.pointerEvents=next?'auto':'none';
 if(matchMedia('(prefers-reduced-motion: reduce)').matches||!drawer.animate){drawer.hidden=scrim.hidden=!next;return;}
 const duration=(next?180:120)*Math.max(.25,Math.abs((next?1:0)-from.opacity)),easing=next?'cubic-bezier(.2,.75,.25,1)':'cubic-bezier(.4,0,1,1)';
 drawerMotion=drawer.animate([from,{opacity:next?1:0,transform:next?'translateX(0)':'translateX(14px)'}],{duration,easing,fill:'both'});
 scrimMotion=scrim.animate([{opacity:shadeFrom},{opacity:next?1:0}],{duration,easing,fill:'both'});
 Promise.all([drawerMotion.finished,scrimMotion.finished]).then(()=>{if(epoch!==motionEpoch)return;drawer.hidden=scrim.hidden=!isOpen;drawerMotion?.cancel();scrimMotion?.cancel();drawerMotion=scrimMotion=null;},()=>{});
}
function close(){requestToken+=1;if(!drawer||!isOpen)return;const returnFocus=drawer.contains(document.activeElement);isOpen=false;animateDrawer(false);if(returnFocus&&opener?.isConnected)opener.focus({preventScroll:true})}
function showDrawer(trigger){opener=trigger;isOpen=true;animateDrawer(true)}
function setup(){
 if(drawer)return;
 scrim=document.createElement('div');scrim.className='stock-detail-scrim';scrim.hidden=true;
 drawer=document.createElement('aside');drawer.className='stock-detail-drawer';drawer.hidden=true;drawer.setAttribute('aria-label','行业个股排行');
 drawer.innerHTML='<header><div><small>行业个股排行</small><b data-title>成分强弱</b><span data-meta></span></div><button class="stock-detail-close" type="button" aria-label="关闭个股排行"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></header><div class="stock-detail-tabs" role="group" aria-label="个股排行指标"><button type="button" data-metric="pct_change">涨跌幅</button><button type="button" data-metric="main_net_amount">主力净额</button><button type="button" data-metric="active_buy_net_amount">主买净额</button></div><div class="stock-detail-body"></div>';
 document.body.append(scrim,drawer);scrim.onclick=close;drawer.querySelector('.stock-detail-close').onclick=close;
 drawer.querySelector('.stock-detail-tabs').onclick=e=>{const button=e.target.closest('[data-metric]');if(button&&drawer._context){drawer._context.metric=button.dataset.metric;render()}};
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&isOpen){e.preventDefault();e.stopPropagation();close()}},true);
}
function status(message){const body=drawer.querySelector('.stock-detail-body');body.className='stock-detail-body is-status';body.textContent=message}
function render(){
 const context=drawer._context;if(!context||!context.slot)return;
 const metric=context.slot.metrics?.[context.metric],limited=metric?.status==='available_limited_sample';
 drawer.querySelectorAll('[data-metric]').forEach(button=>{const active=button.dataset.metric===context.metric;button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active))});
 const coverage=metric?.coverage;
 if(!metric||!['available','available_limited_sample'].includes(metric.status)){
  status(coverage?.state==='partial'?'当前指标暂缺可核实的样本，数据待补。':'当前指标没有有效样本。');return;
 }
 const body=drawer.querySelector('.stock-detail-body');body.className='stock-detail-body';body.replaceChildren();
 if(coverage?.state==='partial'){
  const note=document.createElement('p');note.className='stock-detail-note';
  note.textContent='部分样本 · 有效股票 '+coverage.available+(Number.isInteger(coverage.expected)?' / '+coverage.expected:'');
  body.append(note);
 }
 if(limited){const note=document.createElement('p');note.className='stock-detail-note';note.textContent='有效样本 '+metric.sample_size+' 个，以下展示全部标的，不形成前 5 / 后 5 排名。';body.append(note);}
 const groups=limited?[['top','全部有效样本']]:[['top','前5'],['bottom','后5']];
 for(const [direction,label] of groups){
  const group=document.createElement('section');group.className='stock-detail-group';group.dataset.list=direction;
  const title=document.createElement('h3');title.textContent=label;group.append(title);
  (metric[direction]||[]).forEach((row,index)=>{
   const item=document.createElement('div');item.className='stock-detail-row';
   const rank=document.createElement('span');rank.className='stock-detail-rank';rank.textContent=String(index+1);
   const stock=document.createElement('span');stock.className='stock-detail-stock';
   const name=document.createElement('strong');name.textContent=row.stock_name||'—';const code=document.createElement('small');code.textContent=row.stock_code;stock.append(name,code);
   const value=document.createElement('b');value.className='stock-detail-value';value.textContent=(row.value>=0?'+':'')+Number(row.value).toFixed(2)+(context.metric==='pct_change'?'%':' 亿');
   item.append(rank,stock,value);group.append(item);
  });body.append(group);
 }
}
async function open(row){
 setup();
 const code=row.dataset.code;
 const name=row.querySelector('.stock-detail-link-label,.name')?.textContent?.trim()||code;
 const date=currentDate(),windowValue=activePeriod();
 showDrawer(row.querySelector('.stock-detail-link'));
 drawer.querySelector('[data-title]').textContent=name;
 drawer.querySelector('[data-meta]').textContent=date.replace(/^(\d{4})(\d{2})(\d{2})$/,'$1.$2.$3')+(windowValue?' · '+windowValue+' 日':'');
 drawer._context={code,metric:'pct_change',slot:null};
 drawer.querySelectorAll('[data-metric]').forEach(button=>{
  const active=button.dataset.metric==='pct_change';
  button.classList.toggle('active',active);
  button.setAttribute('aria-pressed',String(active));
 });
 drawer.querySelector('.stock-detail-close').focus({preventScroll:true});
 if(!windowValue){
  status('自定义框选区间不支持个股详情，请先选择 1 / 3 / 5 / 10 / 90 日窗口。');
  return;
 }
 status('正在读取该行业的个股排行…');
 const token=++requestToken;
 try{
  const response=await fetch('../sector_rankings/manifest.json',{cache:'no-store'});
  if(!response.ok)throw new Error('manifest');
  const manifest=await response.json();
  if(token!==requestToken||!isOpen)return;
  const current=manifest.systems?.macro?.current;
  const dated=manifest.schema_version==='onechart_sector_stock_rankings_v2';
  const ref=dated?current?.date_files?.[date]:current?.sectors?.[code];
  if(!ref?.path){status('该日期未提供个股排行。');return;}
  let detail=documents.get(ref.path);
  if(!detail){
   const payload=await fetch('../'+ref.path);
   if(!payload.ok)throw new Error('detail');
   detail=await payload.json();
   if(detail.system!=='macro'||(dated
    ? detail.schema_version!=='onechart_sector_stock_rankings_date_v2'||detail.date!==date||!detail.sectors
    : detail.sector_code!==code||!detail.entries))throw new Error('detail-identity');
   documents.set(ref.path,detail);
  }
  if(token!==requestToken||!isOpen)return;
  const slot=dated?detail.sectors[code]?.[String(windowValue)]:detail.entries[date]?.[String(windowValue)];
  if(!slot){status('该日期或窗口的个股排行暂不可用。');return;}
  drawer._context.slot=slot;
  render();
 }catch(_){
  if(token===requestToken&&isOpen)status('个股排行加载失败，宏观主数据不受影响。');
 }
}
function attach(){list.querySelectorAll('.rank-row:not([data-stock-detail])').forEach(row=>{row.dataset.stockDetail='1';const name=row.querySelector('.name');if(!name)return;const label=document.createElement('span');label.className='stock-detail-link-label';label.textContent=name.textContent.trim();const link=document.createElement('button');link.className='stock-detail-link';link.type='button';link.append(label);link.setAttribute('aria-label','查看'+label.textContent+'个股排行');link.onclick=e=>{e.stopPropagation();row.click();open(row)};link.ondblclick=e=>e.stopPropagation();name.replaceWith(link)})}
new MutationObserver(attach).observe(list,{childList:true});attach();
})();
