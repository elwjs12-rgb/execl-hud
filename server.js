const express=require('express');
const http=require('http');
const path=require('path');
const fs=require('fs');
const crypto=require('crypto');
const {WebSocketServer}=require('ws');
const app=express(), server=http.createServer(app), wss=new WebSocketServer({noServer:true});
const PORT=process.env.PORT||3000, KEY=process.env.HUD_KEY||'';
const DATA=path.join(__dirname,'data.json'), UP=path.join(__dirname,'uploads');
fs.mkdirSync(UP,{recursive:true});
const id=()=>crypto.randomBytes(6).toString('hex');
const initial=()=>({settings:{title:'엑셀 방송 순위',accent:'#f5bd55',unit:'점',duration:7,maxRows:15,sortMode:'amount'},bjs:[],teams:[],alerts:[],sigs:[]});
let state=initial();
try{const old=JSON.parse(fs.readFileSync(DATA,'utf8'));state={...state,...old,settings:{...state.settings,...old.settings},bjs:Array.isArray(old.bjs)?old.bjs:[],teams:Array.isArray(old.teams)?old.teams:[],alerts:Array.isArray(old.alerts)?old.alerts:[],sigs:Array.isArray(old.sigs)?old.sigs:[]};}catch{}
let lastAlert=null;
const persist=()=>{const tmp=DATA+'.tmp';fs.writeFile(DATA,JSON.stringify(state),e=>{if(!e)fs.rename(tmp,DATA,()=>{});});};
const send=(ws,obj)=>{if(ws.readyState===1)ws.send(JSON.stringify(obj));};
const broadcast=obj=>wss.clients.forEach(ws=>send(ws,obj));
const push=()=>{persist();broadcast({type:'state',state});};
const authorized=req=>!KEY||req.get('x-hud-key')===KEY;
app.use(express.json({limit:'2mb'}));
app.use('/uploads',express.static(UP));
app.use(express.static(path.join(__dirname,'public')));
app.get('/health',(req,res)=>res.json({ok:true}));
app.get('/api/state',(req,res)=>authorized(req)?res.json(state):res.status(401).json({error:'인증 코드가 올바르지 않습니다.'}));
app.use('/api',(req,res,next)=>authorized(req)?next():res.status(401).json({error:'인증 코드가 올바르지 않습니다.'}));
app.put('/api/state',(req,res)=>{
 const b=req.body||{};
 if(b.settings)state.settings={...state.settings,...b.settings};
 if(Array.isArray(b.bjs))state.bjs=b.bjs.slice(0,100).map(x=>({id:String(x.id||id()),name:String(x.name||'').slice(0,30),team:String(x.team||'').slice(0,30),grade:String(x.grade||'').slice(0,20),amount:Math.max(0,Number(x.amount)||0),avatar:String(x.avatar||'').startsWith('/uploads/')?x.avatar:''}));
 if(Array.isArray(b.teams))state.teams=[...new Set(b.teams.map(x=>String(x).trim().slice(0,30)).filter(Boolean))].slice(0,30);
 push();res.json({ok:true,state});
});
app.post('/api/donation',(req,res)=>{
 const b=req.body||{},amount=Math.max(0,Number(b.amount)||0),name=String(b.name||'').trim().slice(0,30);
 const ev={id:id(),name:name||'익명',amount,message:String(b.message||'').slice(0,180),sig:String(b.sig||'').startsWith('/uploads/')?b.sig:'',sigName:String(b.sigName||'').slice(0,24),at:Date.now()};
 lastAlert=ev;state.alerts.unshift(ev);state.alerts=state.alerts.slice(0,100);
 if(b.addToBoard&&b.bjId){const bj=state.bjs.find(x=>x.id===b.bjId);if(bj)bj.amount+=amount;}
 push();broadcast({type:'alert',event:ev});res.json({ok:true,event:ev});
});
app.post('/api/replay',(req,res)=>{if(lastAlert)broadcast({type:'alert',event:lastAlert});res.json({ok:true,hasAlert:!!lastAlert});});
app.post('/api/alert/stop',(req,res)=>{broadcast({type:'alertstop'});res.json({ok:true});});
const raw=express.raw({type:()=>true,limit:'12mb'});
app.post('/api/upload',raw,(req,res)=>{
 const type=(req.get('content-type')||'').split(';')[0].toLowerCase();
 const ext={'image/gif':'gif','image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[type];
 if(!ext||!req.body||!req.body.length)return res.status(400).json({error:'GIF, PNG, JPG, WEBP 파일만 지원합니다.'});
 const filename=id()+'.'+ext;fs.writeFileSync(path.join(UP,filename),req.body);res.json({ok:true,url:'/uploads/'+filename});
});
app.post('/api/sig',(req,res)=>{
 const b=req.body||{},url=String(b.url||'');
 const name=String(b.name||'시그').trim().slice(0,24),price=Math.max(1,Number(b.price)||0);
 if(!url.startsWith('/uploads/'))return res.status(400).json({error:'업로드 파일 주소가 필요합니다.'});
 if(!price)return res.status(400).json({error:'시그 가격을 입력하세요.'});
 const sig={id:id(),name,url,price};state.sigs.push(sig);push();res.json({ok:true,sig,state});
});
app.delete('/api/sig/:id',(req,res)=>{
 const i=state.sigs.findIndex(x=>x.id===req.params.id);
 if(i>=0){const [s]=state.sigs.splice(i,1);try{fs.unlinkSync(path.join(UP,path.basename(s.url)));}catch{}push();}
 res.json({ok:true,state});
});
server.on('upgrade',(req,socket,head)=>{const u=new URL(req.url,'http://localhost');if(u.pathname!='/ws'||(KEY&&u.searchParams.get('key')!==KEY)){socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');socket.destroy();return;}wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws));});
wss.on('connection',ws=>send(ws,{type:'state',state}));
server.listen(PORT,()=>console.log('Excel HUD listening on '+PORT));
