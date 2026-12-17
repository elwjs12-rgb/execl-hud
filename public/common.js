/* Excel HUD shared client */
(() => {
  const $ = (s, r=document) => r.querySelector(s);
  const $$ = (s, r=document) => [...r.querySelectorAll(s)];
  const displayPages = new Set(["rank.html", "alert.html", "current.html", "next.html", "sig-hunter.html", "supporter-rank.html"]);
  const urlKey = () => new URLSearchParams(location.search).get("key") || "";
  const key = () => urlKey() || sessionStorage.getItem("HUD_KEY") || "";

  // OBS/display pages require a key by default. Supplying ?key=... authenticates automatically.
  // A manually entered key is kept only for this browser tab/session.
  if (displayPages.has(location.pathname.split("/").pop()) && !key()) {
    const entered = prompt("HUD_KEY를 입력하세요. OBS 주소에 ?key=키값을 붙이면 자동 인증됩니다.");
    if (entered && entered.trim()) sessionStorage.setItem("HUD_KEY", entered.trim());
  }
  const api = async (url, options={}) => {
    const headers = {...(options.headers||{}), "x-hud-key": key()};
    if (options.body && !(options.body instanceof Blob)) headers["Content-Type"] = "application/json";
    const res = await fetch(url, {...options, headers});
    const data = await res.json().catch(()=>({}));
    if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`);
    return data;
  };
  const saveState = state => api("/api/state", {method:"PUT", body:JSON.stringify(state)});
  const money = n => new Intl.NumberFormat("ko-KR").format(Number(n)||0);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const toast = (msg, bad=false) => {
    let el=$("#toast");
    if(!el){el=document.createElement("div");el.id="toast";document.body.append(el);}
    el.textContent=msg; el.className=bad?"show bad":"show";
    clearTimeout(window.__toastTimer); window.__toastTimer=setTimeout(()=>el.className="",2600);
  };
  const askKey = () => {
    const current=key();
    if(current) return current;
    const v=prompt("HUD_KEY를 설정했다면 입력하세요. 설정하지 않았다면 비워두세요.");
    if(v!==null) sessionStorage.setItem("HUD_KEY",v.trim());
    return key();
  };
  const connect = (onState, onAlert, onStatus) => {
    let ws, retry=1200, closed=false;
    const open=()=>{
      const proto=location.protocol==="https:"?"wss:":"ws:";
      const k=key();
      ws=new WebSocket(`${proto}//${location.host}/ws${k?"?key="+encodeURIComponent(k):""}`);
      ws.onopen=()=>{retry=1200;onStatus?.(true);};
      ws.onmessage=e=>{try{const m=JSON.parse(e.data);if(m.type==="state")onState?.(m.state);if(m.type==="alert")onAlert?.(m.event);if(m.type==="alertstop")onAlert?.(null);}catch{}};
      ws.onclose=()=>{onStatus?.(false);if(!closed){setTimeout(open,retry);retry=Math.min(retry*1.7,10000);}};
      ws.onerror=()=>ws.close();
    };
    open();
    return ()=>{closed=true;ws?.close();};
  };
  const upload = async file => {
    if(!file) return "";
    if(!(/^image\/(gif|png|jpeg|webp)$/.test(file.type)||file.type==="audio/mpeg"||file.type==="audio/mp3")) throw new Error("GIF/PNG/JPG/WEBP 이미지 또는 MP3만 업로드할 수 있어요.");
    const res=await fetch("/api/upload",{method:"POST",headers:{"Content-Type":file.type,"x-hud-key":key()},body:file});
    const data=await res.json(); if(!res.ok)throw new Error(data.error||"업로드 실패"); return data.url;
  };
  window.HUD={ $, $$, api, saveState, money, esc, toast, askKey, connect, upload };
})();