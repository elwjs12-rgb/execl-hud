const express=require('express'),http=require('http'),path=require('path'),fs=require('fs');
const {WebSocketServer}=require('ws');
const PORT=process.env.PORT||3000;
const HUD_KEY=process.env.HUD_KEY||'';
const UP=path.join(__dirname,'uploads'),FILE=path.join(__dirname,'data.json');
fs.mkdirSync(UP,{recursive:true});
const uid=()=>Math.random().toString(36).slice(2,9);
const defaults=()=>({
  settings:{accent:'#7c9cff',unit:'원',duration:7,sigSize:132},
  board:{title:'엑셀 방송 순위',show:true,showAmount:true,maxRows:10,rows:[
    {id:uid(),grade:'회장',name:'이름1',amount:0},{id:uid(),grade:'사장',name:'이름2',amount:0},
    {id:uid(),grade:'부장',name:'이름3',amount:0},{id:uid(),grade:'과장',name:'이름4',amount:0},
    {id:uid(),grade:'사원',name:'이름5',amount:0}]},
  sigs:[]
});
let state=defaults();
try{const s=JSON.parse(fs.readFileSync(FILE,'utf8'));
  state={settings:{...state.settings,...s.settings},board:{...state.board,...s.board},sigs:s.sigs||[]}}catch(e){}
let lastAlert=null;
const save=()=>fs.writeFile(FILE,JSON.stringify(state),()=>{});

const app=express();app.use(express.json({limit:'1mb'}));
app.use('/api',(req,res,next)=>{if(HUD_KEY && req.get('x-hud-key')!==HUD_KEY)return res.status(401).json({error:'unauthorized'});next()});
app.get('/health',(req,res)=>res.json({ok:true}));
app.use('/uploads',express.static(UP));
app.use(express.static(path.join(__dirname,'public')));
const server=http.createServer(app);
const wss=new WebSocketServer({noServer:true});
server.on('upgrade',(req,socket,head)=>{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname!=='/ws'){socket.destroy();return;}
  if(HUD_KEY && url.searchParams.get('key')!==HUD_KEY){socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');socket.destroy();return;}
  wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req));
});
const send=(ws,o)=>ws.readyState===1&&ws.send(JSON.stringify(o));
const broadcast=o=>wss.clients.forEach(c=>send(c,o));
const push=()=>{save();broadcast({type:'state',state})};
wss.on('connection',ws=>send(ws,{type:'state',state}));

app.get('/api/state',(q,r)=>r.json(state));

app.post('/api/board',(q,r)=>{const b=q.body||{};
  state.board={title:String(b.title??'').slice(0,40),show:!!b.show,showAmount:!!b.showAmount,
    maxRows:Math.min(20,Math.max(1,+b.maxRows||10)),
    rows:(Array.isArray(b.rows)?b.rows:[]).slice(0,50).map(x=>({id:String(x.id||uid()),
      grade:String(x.grade||'').slice(0,12),name:String(x.name||'').slice(0,20),amount:Math.max(0,Number(x.amount)||0)}))};
  push();r.json({ok:1})});

app.post('/api/settings',(q,r)=>{const b=q.body||{},s=state.settings;
  if(/^#[0-9a-f]{3,6}$/i.test(b.accent))s.accent=b.accent;
  if(typeof b.unit==='string')s.unit=b.unit.slice(0,6);
  if(b.duration)s.duration=Math.min(30,Math.max(2,+b.duration));
  if(b.sigSize)s.sigSize=Math.min(300,Math.max(60,+b.sigSize));
  push();r.json({ok:1})});

const EXT={'image/gif':'gif','image/png':'png','image/jpeg':'jpg','image/webp':'webp'};
app.post('/api/sig',express.raw({type:()=>true,limit:'30mb'}),(q,r)=>{
  const ext=EXT[(q.headers['content-type']||'').split(';')[0]];
  if(!ext||!q.body||!q.body.length)return r.status(400).json({error:'image only'});
  const id=uid();fs.writeFileSync(path.join(UP,id+'.'+ext),q.body);
  state.sigs.push({id,name:String(q.query.name||'시그').slice(0,20),url:`/uploads/${id}.${ext}`});
  push();r.json({ok:1})});
app.delete('/api/sig/:id',(q,r)=>{const i=state.sigs.findIndex(s=>s.id===q.params.id);
  if(i>=0){const [s]=state.sigs.splice(i,1);fs.unlink(path.join(UP,path.basename(s.url)),()=>{});push()}r.json({ok:1})});

app.post('/api/alert',(q,r)=>{const b=q.body||{};
  const ev={sig:String(b.sig||'').startsWith('/uploads/')?b.sig:'',name:String(b.name||'').slice(0,30),
    amount:Math.max(0,Number(b.amount)||0),message:String(b.message||'').slice(0,200),at:Date.now()};
  lastAlert=ev;broadcast({type:'alert',ev});
  let matched=false;
  if(b.addToBoard&&ev.name.trim()){const row=state.board.rows.find(x=>x.name.trim()===ev.name.trim());
    if(row){row.amount+=ev.amount;matched=true;setTimeout(push,1300)}}
  r.json({ok:1,matched})});
app.post('/api/replay',(q,r)=>{if(lastAlert)broadcast({type:'alert',ev:lastAlert});r.json({ok:1})});
app.post('/api/alert/stop',(q,r)=>{broadcast({type:'alertstop'});r.json({ok:1})});

server.listen(PORT,()=>console.log(`\n✅ HUD 실행 중\n리모컨: http://localhost:${PORT}/remote.html\n순위표: http://localhost:${PORT}/rank.html\n알림:   http://localhost:${PORT}/alert.html\n`));
