import { HTML } from './page.mjs';
import { accessGuard, needsHostAccess } from './access.mjs';
const uuid=()=>crypto.randomUUID().replaceAll('-','');
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status})};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}});
export default {async fetch(req,env){try{
 const gate=await accessGuard(req,env);if(gate)return gate;
 const u=new URL(req.url),now=Date.now();
 const page=env.RALLY_ACCESS_CONFIG&&needsHostAccess(u)?HTML.replace('<head>','<head><meta name="password-protected" content="true">'):HTML;
 if(!u.pathname.startsWith('/api/')) return new Response(page,{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'same-origin','permissions-policy':'accelerometer=(self), gyroscope=(self)','content-security-policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"}});
 const db=env.DB;if(!db)fail('比赛数据库尚未配置',503);
 if(req.method==='POST'&&req.headers.get('origin')&&req.headers.get('origin')!==u.origin)fail('请求来源无效',403);
 if(Number(req.headers.get('content-length')||0)>45000)fail('头像文件过大',413);
 let b={};if(req.method==='POST'){const raw=await req.text();if(raw.length>45000)fail('数据过大',413);try{b=JSON.parse(raw)}catch{fail('请求格式无效')}}
 if(u.pathname==='/api/create'&&req.method==='POST'){
  const id=uuid().slice(0,8).toUpperCase(),host=uuid();
  const game=b.game==='envelope'?'envelope':'race';
  await db.prepare('INSERT INTO rooms (id,host,phase,round,start,duration,created,game) VALUES (?,?,?,1,0,30,?,?)').bind(id,host,'lobby',now,game).run();return json({id,host});
 }
 const id=(u.searchParams.get('room')||b.room||'').toUpperCase();
 const room=await db.prepare('SELECT * FROM rooms WHERE id=?').bind(id).first();
 if(!room)fail('房间不存在，请检查房间码',404);
 if(now-room.created>7*86400000)fail('房间已过期，请主持人创建新房间',410);
 if(room.phase==='running'&&now>=room.start+room.duration*1000){await db.prepare("UPDATE rooms SET phase='done' WHERE id=? AND round=? AND phase='running'").bind(id,room.round).run();room.phase='done'}
 if(u.pathname==='/api/state'&&req.method==='GET'){
  const roster=u.searchParams.get('roster')==='1';
  const {results}=await db.prepare('SELECT id,name,'+(roster?'avatar,':'')+'joined,score,seq FROM players WHERE room=? ORDER BY score DESC, joined ASC, id ASC').bind(id).all();
  const {host,...safe}=room;return json({...safe,now,players:results});
 }
 if(u.pathname==='/api/join'&&req.method==='POST'){
  if(room.phase!=='lobby')fail('本轮报名已结束，请等待下一轮',409);
  const name=Array.from(String(b.name||'').trim()).slice(0,20).join('');if(!name)fail('请填写昵称');
  const avatar=String(b.avatar||'');if(!/^(🐼|🦊|🐯|🐨|🐸|🐱|🐶|🐰|🦁|🐷|🐵|🐻|🐧|🦄|🐙|🐹)$/.test(avatar)&&!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]{1,35000}$/.test(avatar))fail('请选择头像或重新上传');
  const player=uuid(),secret=uuid();
  const r=await db.prepare("INSERT INTO players (room,id,secret,name,avatar,joined,score,last,seq,finish) SELECT ?,?,?,?,?,?,0,0,0,0 WHERE (SELECT COUNT(*) FROM players WHERE room=?)<100 AND EXISTS(SELECT 1 FROM rooms WHERE id=? AND phase='lobby' AND round=?)").bind(id,player,secret,name,avatar,now,id,id,room.round).run();
  if(!r.meta.changes)fail('报名人数已满或比赛已经开始',409);return json({id:player,secret});
 }
 if((u.pathname==='/api/input'||u.pathname==='/api/shake')&&req.method==='POST'){
  if(room.phase!=='running'||now<room.start||b.round!==room.round)return json({accepted:false,seq:b.seq});
  if((u.pathname==='/api/shake'?'race':b.game)!==room.game)return json({accepted:false,seq:b.seq});
  const seq=Number(b.seq),count=Number(b.count);if(!Number.isSafeInteger(seq)||seq<1||!Number.isInteger(count)||count<0||count>20)fail('比赛数据无效');
  const p=await db.prepare('SELECT * FROM players WHERE room=? AND id=? AND secret=?').bind(id,b.id,b.secret).first();if(!p)fail('参赛凭证无效',403);
  if(seq<=p.seq)return json({accepted:true,seq:p.seq});
  const rate=room.game==='envelope'?0.01:0.006;
  const base=Math.max(p.last,room.start,now-1500),credit=Math.min(count,Math.max(0,Math.floor((now-base)*rate+0.00001)));
  const last=base+credit/rate,score=p.score+credit;
  await db.prepare("UPDATE players SET score=?,last=?,seq=?,finish=0 WHERE room=? AND id=? AND seq=? AND EXISTS(SELECT 1 FROM rooms WHERE id=? AND round=? AND game=? AND phase='running' AND start+duration*1000>?)").bind(score,last,seq,id,b.id,p.seq,id,room.round,room.game,now).run();return json({accepted:true,seq});
 }
 if(u.pathname==='/api/host'&&req.method==='POST'){
  if(b.host!==room.host)fail('主持人凭证无效，请从原设备打开控制台',403);
  if(b.action==='configure'){
   if(room.phase!=='lobby')fail('请在准备阶段选择游戏和时长',409);
   const game=['race','envelope'].includes(b.game)?b.game:room.game;
   const duration=[15,30,45,60,90].includes(Number(b.duration))?Number(b.duration):30;
   await db.batch([db.prepare('UPDATE players SET score=0,last=0,seq=0,finish=0 WHERE room=?').bind(id),db.prepare("UPDATE rooms SET game=?,duration=?,round=round+? WHERE id=? AND phase='lobby'").bind(game,duration,game!==room.game?1:0,id)]);
  }else if(b.action==='start'){
   const n=await db.prepare('SELECT COUNT(*) AS n FROM players WHERE room=?').bind(id).first();if(!n.n)fail('至少一人报名后才能开始');
   if(room.phase!=='lobby')fail('请先准备下一轮',409);
   if(b.game&&b.game!==room.game)fail('游戏已变更，请刷新控制台后再开始',409);
   const duration=[15,30,45,60,90].includes(Number(b.duration))?Number(b.duration):30;
   await db.batch([db.prepare('UPDATE players SET score=0,last=0,seq=0,finish=0 WHERE room=?').bind(id),db.prepare("UPDATE rooms SET phase='running', start=?, duration=? WHERE id=? AND phase='lobby'").bind(now+5000,duration,id)]);
  }else if(b.action==='end'){await db.prepare("UPDATE rooms SET phase='done' WHERE id=?").bind(id).run()}
  else if(b.action==='reset'){
   if(room.phase==='running')fail('请先结束本轮',409);
   await db.batch([db.prepare('UPDATE players SET score=0,last=0,seq=0,finish=0 WHERE room=?').bind(id),db.prepare("UPDATE rooms SET phase='lobby',start=0,round=round+1 WHERE id=?").bind(id)]);
  }else if(b.action==='clear'){
   if(room.phase==='running')fail('请先结束本轮',409);
   await db.batch([db.prepare('DELETE FROM players WHERE room=?').bind(id),db.prepare("UPDATE rooms SET phase='lobby',start=0,round=round+1 WHERE id=?").bind(id)]);
  }else fail('未知操作');return json({ok:true});
 }
 fail('接口不存在',404);
 }catch(e){return json({error:e.status?e.message:'服务暂时不可用，请稍后重试'},e.status||500)}}};
