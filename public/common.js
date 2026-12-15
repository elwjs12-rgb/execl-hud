const HUD_KEY=(()=>{let k=sessionStorage.getItem('hud_key');if(!k){k=new URLSearchParams(location.search).get('key')||prompt('테스트 접속 코드');if(k)sessionStorage.setItem('hud_key',k)}return k||''})();
function connect(on){const u=new URLSearchParams();if(HUD_KEY)u.set('key',HUD_KEY);const ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws?'+u.toString());
  ws.onmessage=e=>on(JSON.parse(e.data));ws.onclose=()=>setTimeout(()=>connect(on),1500)}
const fmt=n=>Math.round(n).toLocaleString('ko-KR');
function countTo(el,from,to,ms=900){const t0=performance.now();cancelAnimationFrame(el._r);
  const f=t=>{const p=Math.min(1,(t-t0)/ms),e=1-Math.pow(1-p,4);el.textContent=fmt(from+(to-from)*e);if(p<1)el._r=requestAnimationFrame(f)};
  el._r=requestAnimationFrame(f)}
function applyTheme(s){const a=(s&&s.accent)||'#7c9cff',h=a.replace('#',''),
  n=parseInt(h.length===3?h.split('').map(c=>c+c).join(''):h,16),st=document.documentElement.style;
  st.setProperty('--accent',a);st.setProperty('--rgb',`${n>>16&255},${n>>8&255},${n&255}`);
  if(s&&s.sigSize)st.setProperty('--sig',s.sigSize+'px')}
