
const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)],clamp=v=>Math.max(0,Math.min(1,v)),still=matchMedia('(prefers-reduced-motion:reduce)').matches;
[35,52,44,68,58,80,64,92,75,100].forEach(h=>{const i=document.createElement('i');i.dataset.h=h;$('.bars').append(i)});
setTimeout(()=>{$('#load').classList.add('off');document.body.classList.add('go');$$('h1 span').forEach((s,i)=>s.style.transitionDelay=i*.09+'s');$$('.bars i').forEach((b,i)=>{b.style.transitionDelay=.5+i*.07+'s';b.style.height=b.dataset.h+'%'});
reels()},still?0:1200);
const cv=$('canvas'),x=cv.getContext('2d'),dots=[...Array(60)].map(()=>[Math.random(),Math.random(),Math.random()-.5,Math.random()-.5]);
(function draw(){const w=cv.width=cv.clientWidth,h=cv.height=cv.clientHeight;if(scrollY<h){dots.forEach((d,i)=>{d[0]=(d[0]+d[2]*.0006+1)%1;d[1]=(d[1]+d[3]*.0006+1)%1;x.fillStyle='#bae6fd88';x.fillRect(d[0]*w,d[1]*h,3,3);dots.slice(i+1).forEach(e=>{const l=Math.hypot((d[0]-e[0])*w,(d[1]-e[1])*h);if(l<130){x.strokeStyle=`rgba(186,230,253,${(1-l/130)*.3})`;x.beginPath();x.moveTo(d[0]*w,d[1]*h);x.lineTo(e[0]*w,e[1]*h);x.stroke()}})})}still||requestAnimationFrame(draw)})();
const st=$('#stage'),stages=['New','Contacted','Proposal','Won'],names=['Acme Traders','Blue Peak','Nova Foods','Kiran & Co','Zenith Ltd','Orbit Labs','Mehran Mills','Delta Tech','Sora Retail','Indus Cargo','Lotus Care','Peak Auto'];
const cards=names.map((n,i)=>{const d=document.createElement('div');d.className='c';d.textContent=n;const s=document.createElement('small');s.textContent='Rs '+(55+i*31)+'k';d.append(s);st.append(d);return d}),cols=stages.map(n=>{const d=document.createElement('div');d.className='col';d.textContent=n;st.append(d);return d});
const caps=[['Leads everywhere.','Sticky notes, inboxes, spreadsheets. Nobody knows what is next.'],['One pipeline.','Each lead lands in a stage, assigned to the right person.'],['Deals that close.','Follow-ups happen on time and wins are counted.']];
function scroll(){const W=st.clientWidth,H=st.clientHeight,r=$('#story').getBoundingClientRect(),p=clamp(-r.top/(r.height-H)),e=clamp((p-.1)/.6),k=e*e*(3-2*e),cw=Math.min(170,W*.215),gap=Math.min(30,W*.02),x0=(W-4*cw-3*gap)/2;
const c=caps[p<.3?0:p<.72?1:2];$('#cap h2').textContent=c[0];$('#cap p').textContent=c[1];
cards.forEach((d,i)=>{const rx=(i*.618)%1*(W-cw),ry=H*.34+(i*.377)%1*(H*.55),tx=x0+(i%4)*(cw+gap),ty=H*.45+Math.floor(i/4)*76;d.style.width=cw+'px';d.style.transform=`translate(${rx+(tx-rx)*k}px,${ry+(ty-ry)*k}px) rotate(${(i%5-2)*14*(1-k)}deg)`;d.classList.toggle('won',i%4==3&&p>.72)});
cols.forEach((d,i)=>{d.style.left=x0+i*(cw+gap)+'px';d.style.top=H*.45-32+'px';d.style.opacity=k});
if(!still)$('#dash').style.transform=`rotateX(${24*(1-clamp(scrollY/450))}deg) scale(${.94+.06*clamp(scrollY/450)})`}
addEventListener('scroll',scroll,{passive:true});addEventListener('resize',scroll);scroll();
const io=new IntersectionObserver(a=>a.forEach(v=>v.isIntersecting&&v.target.classList.remove('hide')));
$$('.t').forEach(t=>{io.observe(t);t.onpointermove=e=>{const r=t.getBoundingClientRect();t.style.setProperty('--x',e.clientX-r.left+'px');t.style.setProperty('--y',e.clientY-r.top+'px')}});

function reels(){$$('[data-n]').forEach(b=>{const t=(+b.dataset.n).toLocaleString('en-US');b.textContent='';b.setAttribute('aria-label',t);let k=0;[...t].forEach(ch=>{if(ch===','){b.append(',');return}const col=document.createElement('i');for(let n=0;n<40;n++){const s=document.createElement('span');s.textContent=n%10;col.append(s)}b.append(col);col.style.transitionDuration=(still?0:2+k++*.5)+'s';col.dataset.to=30+ +ch});});
new IntersectionObserver(a=>a.forEach(v=>v.target.querySelectorAll('i').forEach(c=>{const d=c.style.transitionDuration;if(v.isIntersecting){c.style.transitionDuration=d;c.style.transform=`translateY(${-c.dataset.to*1.3}em)`}})),{threshold:.6}).observe($('.k'));
const k=$('.k');new IntersectionObserver(a=>{if(!a[0].isIntersecting)k.querySelectorAll('i').forEach(c=>{const d=c.style.transitionDuration;c.style.transitionDuration='0s';c.style.transform='';c.offsetHeight;c.style.transitionDuration=d})}).observe(k)}
$('.mq div').innerHTML=['Leads','Pipeline','Follow-ups','Invoices','Complaints','Surveys'].map(t=>'<span>'+t+'</span>').join('').repeat(4);
addEventListener('pointermove',e=>$('#glow').style.transform=`translate(${e.clientX}px,${e.clientY}px)`);

{const q=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)];
const o=all('.otp input');o.forEach((e,i)=>e.oninput=()=>{e.value=e.value.replace(/\D/g,'');if(e.value&&o[i+1])o[i+1].focus();if(o.every(v=>v.value)){const c=q('.otp');c.classList.add('ok');e.blur();setTimeout(()=>{c.classList.remove('ok');o.forEach(v=>v.value='')},2200)}});
all('.tabs button').forEach((b,i)=>b.onclick=()=>q('.tabs i').style.transform=`translateX(${i*84}px)`);
all('.dock span').forEach(e=>e.onclick=()=>{e.classList.remove('pop');e.offsetWidth;e.classList.add('pop')});
const f=q('.face');f.onclick=()=>{f.classList.add('scan');q('#fs').textContent='Scanning…';setTimeout(()=>{f.classList.remove('scan');f.textContent='🔓';q('#fs').textContent='Unlocked';setTimeout(()=>{f.textContent='🙂';q('#fs').textContent='Tap to unlock'},1800)},1500)};
all('.liq span').forEach((e,i)=>e.onclick=()=>q('.liq i').style.width=(i+1)*20+'%');
const del=q('#del'),no=q('#no'),yes=q('#yes'),sp=v=>{del.hidden=v;no.hidden=yes.hidden=!v};del.onclick=()=>sp(true);no.onclick=()=>sp(false);yes.onclick=()=>{sp(false);del.textContent='Deleted ✓';setTimeout(()=>del.textContent='Delete lead',1500)};
const dl=q('#dl');let busy;dl.onclick=()=>{if(busy)return;let p=0;busy=setInterval(()=>{p+=4;dl.style.setProperty('--p',p+'%');dl.textContent=p<100?p+'%':'Done ✓';if(p>=100){clearInterval(busy);setTimeout(()=>{busy=0;dl.style.setProperty('--p','0%');dl.textContent='Download report'},1500)}},80)};
const m=q('#mag'),box=m.parentNode;box.onpointermove=e=>{const r=box.getBoundingClientRect();m.style.transform=`translate(${(e.clientX-r.left-r.width/2)*.4}px,${(e.clientY-r.top-r.height/2)*.4}px)`};box.onpointerleave=()=>m.style.transform='';m.onclick=()=>{m.textContent='Saved ✓';setTimeout(()=>m.textContent='Save changes',1500)};
const is=q('.isle'),[a,x]=is.querySelectorAll('button'),n=is.querySelector('span');is.onclick=()=>is.classList.add('on');a.onclick=()=>n.textContent='🟢 Connected';x.onclick=e=>{e.stopPropagation();is.classList.remove('on');n.textContent='📞 Client'}}