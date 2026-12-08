const N=5;
const BROKER='wss://broker.hivemq.com:8884/mqtt'; // o ESP usa broker.hivemq.com:1883
const NOME=['Solar → Bateria','Eólica → Bateria','Solar → Casa','Eólica → Casa','Bateria → Casa'];
const $=i=>document.getElementById(i);
const ld=(k,d)=>{try{return JSON.parse(localStorage.getItem(k))??d}catch(e){return d}};
const sv=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}};
let S=null,mode='manual',rules=ld('rules',[]),ws=null,demo=false,last=0,sent={},rt=null,tick=null;

const api=(u,o)=>fetch(u,{credentials:'same-origin',headers:{'Content-Type':'application/json'},...o}).then(r=>r.ok?r.json():Promise.reject(r.status));
function showApp(me){$('login').hidden=true;$('app').hidden=false;$('wu').textContent=me.user;$('ip').value=me.systemId||'';$('cd').value=me.code||''}
$('bl').onclick=()=>api('/api/login',{method:'POST',body:JSON.stringify({user:$('u').value,pass:$('p').value})}).then(()=>api('/api/me')).then(showApp)
 .catch(c=>{$('le').textContent=c===429?'Muitas tentativas. Aguarde um minuto.':'Usuário ou senha incorretos.';$('le').hidden=false});
$('p').onkeydown=e=>{if(e.key==='Enter')$('bl').click()};
$('out').onclick=()=>{api('/api/logout',{method:'POST'}).catch(()=>{}).finally(()=>{stop();location.reload()})};
api('/api/me').then(showApp).catch(()=>{});

function chip(t,c){$('st').textContent=t;$('st').className='chip '+(c||'')}
let mc=null,base='',code='';
function stop(){clearInterval(tick);if(mc){mc.removeAllListeners();mc.end(true);mc=null}}
$('cn').onclick=()=>{stop();demo=$('dm').checked;S=null;last=0;hist=[];
 if(demo){chip('demonstração','ok');tick=setInterval(()=>simStep(true),1000);simStep(true);return}
 const id=$('ip').value.trim();if(!/^[\w-]{6,}$/.test(id)){chip('ID inválido (mín. 6 caracteres)','bad');return}
 if(typeof mqtt==='undefined'){chip('biblioteca MQTT não carregou','bad');return}
 code=$('cd').value;if(!code){chip('informe o código da placa','bad');return}
 api('/api/connection',{method:'POST',body:JSON.stringify({systemId:id,code})}).catch(()=>{});loadHist();base='energia/'+id;chip('conectando…');
 mc=mqtt.connect(BROKER,{reconnectPeriod:3000,connectTimeout:8000});
 mc.on('connect',()=>{chip('broker conectado','ok');mc.subscribe([base+'/estado',base+'/online'])});
 mc.on('reconnect',()=>chip('reconectando…','bad'));mc.on('offline',()=>chip('broker offline','bad'));mc.on('error',()=>chip('erro de conexão','bad'));
 mc.on('message',(t,m)=>{const x=m.toString();
  if(t.endsWith('/online'))chip(x==='1'?'ESP online':'ESP offline',x==='1'?'ok':'bad');
  else try{onData(JSON.parse(x))}catch(e){}})};
function cmd(i,v){if(demo)simSet(i,v);else if(mc&&mc.connected)mc.publish(base+'/cmd','SET:'+(i+1)+':'+(v?1:0)+':'+code)}

function onData(d){S=d;last=Date.now();hist.push({t:last,s:d.solar,e:d.eolica,b:d.bat});if(hist.length>3000)hist.shift();render();drawHist();auto()}
function render(){if(!S)return;
 const pc=v=>Math.min(100,Math.max(0,v/3.3*100)),T=['bs','be','bb'];
 [['vs','bs','ss','n1',S.solar,S.sOk],['ve','be','se','n2',S.eolica,S.eOk]].forEach(([v,b,t,n,x,ok])=>{$(v).textContent=x.toFixed(2)+' V';$(n).textContent=x.toFixed(2)+' V';
  $(b).style.width=pc(x)+'%';$(b).className=ok?'':'low';$(t).textContent=ok?'fonte ativa':'abaixo do mínimo'});
 $('vb').textContent=S.bat.toFixed(2)+' V';$('n3').textContent=S.bat.toFixed(2)+' V';$('bb').style.width=pc(S.bat)+'%';
 const bs=S.bat>=2.5?'full':S.bat<=1?'low':'';$('bb').className=bs;$('sb').textContent=bs==='full'?'cheia (carga bloqueada)':bs==='low'?'baixa (descarga bloqueada)':'normal';
 $('bf').setAttribute('width',Math.min(64,Math.max(0,(S.bat-.5)/2.5*64)));
 $('n4').textContent=(S.a[2]||S.a[3]||S.a[4])?'alimentada':'sem energia';
 for(let i=0;i<N;i++){const a=S.a[i],p=S.p[i],c=a?' on':p?' blk':'';
  $('l'+(i+1)).setAttribute('class','ln'+c);$('c'+(i+1)).setAttribute('class','rc'+c);
  $('pl'+i).textContent=a?'Ligado':p?'Bloqueado':'Desligado';$('pl'+i).className='pill'+c;$('b'+i).checked=!!p;
  if(prev){if(a!==prev.a[i])log('R'+(i+1)+' '+NOME[i]+': '+(a?'ligado':'desligado'));
   if(p&&!a&&!(prev.p[i]&&!prev.a[i]))log('R'+(i+1)+' bloqueado pela segurança')}}
 if(prev){if(S.sOk!==prev.sOk)log('Solar '+(S.sOk?'voltou ao normal':'abaixo do mínimo'));if(S.eOk!==prev.eOk)log('Eólica '+(S.eOk?'voltou ao normal':'abaixo do mínimo'))}
 prev={a:S.a.slice(),p:S.p.slice(),sOk:S.sOk,eOk:S.eOk}}
let prev=null,lgN=0;
function log(t){const l=$('lg');if(!lgN)l.innerHTML='';lgN++;const li=document.createElement('li'),h=document.createElement('time');
 h.textContent=new Date().toLocaleTimeString('pt-BR');li.append(h,t);l.prepend(li);while(l.children.length>30)l.lastChild.remove()}
setInterval(()=>{const e=$('tm');if(!last){e.textContent='—';return}const s=(Date.now()-last)/1000;e.textContent=s.toFixed(1)+' s';e.className=s>5?'stale':''},200);

// Controle manual
for(let i=0;i<N;i++){const r=document.createElement('div');r.className='r';
 r.innerHTML='<div><b>R'+(i+1)+'</b> '+NOME[i]+'<br><span class="pill" id="pl'+i+'">Desligado</span></div><label class="sw"><input type="checkbox" id="b'+i+'"><span></span></label>';
 r.querySelector('input').onchange=e=>{cmd(i,e.target.checked);if(!S)e.target.checked=false};$('bt').appendChild(r);
 const o=document.createElement('option');o.value=i;o.textContent='R'+(i+1)+' '+NOME[i];$('rr').appendChild(o)}
function setMode(m){mode=m;$('mm').className=m==='manual'?'on':'';$('ma').className=m==='auto'?'on':'';
 document.querySelectorAll('#bt input').forEach(b=>b.disabled=m==='auto');$('mh').textContent=m==='auto'?'Modo automático: os relés seguem as regras abaixo.':'A segurança do ESP decide o que é aplicado.'}
$('mm').onclick=()=>setMode('manual');$('ma').onclick=()=>{setMode('auto');auto()};

// Histórico das tensões (em memória, salvo no navegador a cada 10 s)
let hist=[];
function loadHist(){if(demo)return;api('/api/history?range='+$('hr').value).then(r=>{hist=r.map(p=>({t:p.ts,s:p.solar,e:p.eolica,b:p.bat}));drawHist()}).catch(()=>{})}
const SER=[['s','--sol','Solar'],['e','--eol','Eólica'],['b','--bat','Bateria']];
function drawHist(){const W=600,H=210,L=30,R=8,Tp=8,B=22,rng=+$('hr').value,now=Date.now(),t0=now-rng*1000;
 const X=t=>L+(t-t0)/(rng*1000)*(W-L-R),Y=v=>Tp+(1-Math.min(Math.max(v,0),3.3)/3.3)*(H-Tp-B);
 const pts=hist.filter(p=>p.t>=t0);let g='';
 for(let v=0;v<=3;v++)g+='<line x1="'+L+'" x2="'+(W-R)+'" y1="'+Y(v)+'" y2="'+Y(v)+'" stroke="var(--ln)"/><text class="vt" x="'+(L-5)+'" y="'+(Y(v)+3)+'" text-anchor="end">'+v+' V</text>';
 g+='<text class="vt" x="'+L+'" y="'+(H-6)+'">-'+(rng>=3600?rng/3600+' h':rng>=120?rng/60+' min':rng+' s')+'</text><text class="vt" x="'+(W-R)+'" y="'+(H-6)+'" text-anchor="end">agora</text>';
 if(!pts.length)g+='<text x="'+W/2+'" y="'+H/2+'" text-anchor="middle" class="vt">Sem dados no período</text>';
 SER.forEach(([k,c])=>{let seg=[],d='';
  const fl=()=>{if(seg.length>1)d+='<polyline fill="none" stroke="var('+c+')" stroke-width="2" stroke-linejoin="round" points="'+seg.join(' ')+'"/>';
   else if(seg.length===1){const[x,y]=seg[0].split(',');d+='<circle cx="'+x+'" cy="'+y+'" r="2" fill="var('+c+')"/>'}seg=[]};
  pts.forEach((p,i)=>{if(i&&p.t-pts[i-1].t>Math.max(8000,rng*4))fl();seg.push(X(p.t).toFixed(1)+','+Y(p[k]).toFixed(1))});fl();g+=d});
 $('hc').innerHTML='<svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Histórico das tensões">'+g+'</svg>';
 const u=hist[hist.length-1];$('hl').innerHTML=SER.map(([k,c,n])=>'<span><b style="color:var('+c+')">●</b> '+n+(u&&now-u.t<8000?' '+u[k].toFixed(2)+' V':'')+'</span>').join('')}
$('hr').onchange=()=>{loadHist();drawHist()};setInterval(drawHist,1000);
drawHist();

// Automação
const mins=t=>{const[h,m]=t.split(':').map(Number);return h*60+m};
function auto(){if(mode!=='auto'||!S)return;const want=Array(N).fill(null),n=new Date(),now=n.getHours()*60+n.getMinutes();
 for(const r of rules){let v=null;
  if(r.k==='h'){const s=mins(r.s),e=mins(r.e),inside=s<=e?(now>=s&&now<e):(now>=s||now<e);v=inside?r.v:1-r.v}
  else{const ok=r.op==='≥'?S.bat>=r.x:S.bat<=r.x;if(ok)v=r.v}
  if(v!==null)want[r.r]=v}
 want.forEach((v,i)=>{if(v!==null&&v!==S.p[i]&&Date.now()-(sent[i]||0)>1500){sent[i]=Date.now();cmd(i,v)}})}
setInterval(auto,5000);
function drawRules(){const l=$('rl');l.innerHTML='';if(!rules.length)l.innerHTML='<li class="m">Nenhuma regra cadastrada.</li>';
 rules.forEach((r,k)=>{const li=document.createElement('li'),a=r.v?'ligar':'desligar';
  li.textContent='R'+(r.r+1)+' '+NOME[r.r]+': '+(r.k==='h'?a+' das '+r.s+' às '+r.e+' (fora: '+(r.v?'desligar':'ligar')+')':a+' quando bateria '+r.op+' '+r.x+' V')+' ';
  const x=document.createElement('button');x.className='x';x.textContent='✕';x.onclick=()=>{rules.splice(k,1);sv('rules',rules);drawRules()};li.appendChild(x);l.appendChild(li)})}
$('rk').onchange=()=>{$('fh').hidden=$('rk').value!=='h';$('fb').hidden=$('rk').value!=='b'};
$('ad').onclick=()=>{const k=$('rk').value,r={k,r:+$('rr').value,v:+$('rv').value};
 if(k==='h'){r.s=$('rs').value;r.e=$('re').value;if(!r.s||!r.e)return}else{r.op=$('ro').value;r.x=parseFloat($('rx').value);if(isNaN(r.x))return}
 rules.push(r);sv('rules',rules);drawRules();auto()};
drawRules();

// Simulador (modo demonstração) - espelha as regras de segurança do firmware
const CF=[[0,2],[1,3],[4,2],[4,3],[4,0],[4,1]],BMIN=1,BMAX=2.5,FMIN=.5,H=.1,KC=.05,KD=.03,CASA=1,KA=.0005; // iguais aos do firmware
const sim={solar:2,eolica:1,bat:1.8,p:[0,0,0,0,0],a:[0,0,0,0,0],t:[0,0,0,0,0],so:0,eo:0,n:0};
function simSet(i,v){if(v&&!sim.p[i])sim.t[i]=Date.now();sim.p[i]=v?1:0;simStep(false)}
function simStep(adv){
 if(adv){sim.n++;sim.solar=Math.max(0,1.6+1.4*Math.sin(sim.n/15)+Math.random()*.1);sim.eolica=Math.max(0,1+.9*Math.sin(sim.n/9+1)+Math.random()*.15);
  const a=sim.a;let dv=0; // carga só se a fonte estiver acima da bateria; descarga proporcional à carga da casa
  if(a[0]&&sim.solar>sim.bat)dv+=KC*(sim.solar-sim.bat);if(a[1]&&sim.eolica>sim.bat)dv+=KC*(sim.eolica-sim.bat);
  if(a[4])dv-=KD*CASA;dv-=KA;sim.bat=Math.min(3,Math.max(.5,sim.bat+dv))}
 if(sim.solar>=FMIN+H)sim.so=1;else if(sim.solar<FMIN)sim.so=0;
 if(sim.eolica>=FMIN+H)sim.eo=1;else if(sim.eolica<FMIN)sim.eo=0;
 const a=sim.p.slice();
 CF.forEach(([x,y])=>{if(a[x]&&a[y]){if(sim.t[x]>=sim.t[y])a[y]=0;else a[x]=0}});
 if(sim.bat>=BMAX)a[0]=a[1]=0;if(sim.bat<=BMIN)a[4]=0;if(!sim.so)a[0]=a[2]=0;if(!sim.eo)a[1]=a[3]=0;
 sim.a=a;onData({solar:sim.solar,eolica:sim.eolica,bat:sim.bat,sOk:sim.so,eOk:sim.eo,p:sim.p.slice(),a})}
setMode('manual');
