const enc=new TextEncoder();
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const bytes=s=>new Uint8Array(s.match(/../g).map(v=>parseInt(v,16)));
const equal=(a,b)=>{if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;let x=0;for(let i=0;i<a.length;i++)x|=a.charCodeAt(i)^b.charCodeAt(i);return x===0};
const htmlEscape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function derive(password,salt){const key=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveBits']);return hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:bytes(salt),iterations:100000},key,256))}
export async function hashPassword(password){const salt=hex(crypto.getRandomValues(new Uint8Array(16)));return JSON.stringify({salt,hash:await derive(password,salt)})}
export function needsHostAccess(u){
 const publicApi=['/api/state','/api/join','/api/input','/api/shake'];
 if(publicApi.includes(u.pathname))return false;
 return !(/^[A-Fa-f0-9]{8}$/.test(u.searchParams.get('room')||'')&&['phone','screen'].includes(u.searchParams.get('view'))&&!u.pathname.startsWith('/api/')&&!u.pathname.startsWith('/access'));
}
async function sign(value,config){const key=await crypto.subtle.importKey('raw',bytes(config.hash),{name:'HMAC',hash:'SHA-256'},false,['sign']);return hex(await crypto.subtle.sign('HMAC',key,enc.encode(value)))}
const accessJson=(error,status)=>new Response(JSON.stringify({error,password_required:true}),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
function safeNext(path,origin){try{const u=new URL(path,origin);return u.origin===origin&&u.pathname!=='/access'?u.pathname+u.search:'/'}catch{return '/'}}
function passwordPage(next,error=''){
 return new Response('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#101719"><title>主持人登录 · 摇力全开</title><style>body{margin:0;background:#101719;color:#f5f6ef;font:16px/1.7 "Microsoft YaHei",sans-serif;min-height:100dvh;display:grid;place-items:center}main{box-sizing:border-box;width:min(420px,90vw);padding:32px;background:#1a2326;border:1px solid #334044;border-radius:20px}p{color:#a7b8bc}h1{font-size:30px;margin:12px 0}.brand{color:#ff784f;letter-spacing:3px;font-size:14px;font-weight:800}input,button{box-sizing:border-box;width:100%;font:inherit;border-radius:12px;padding:14px;margin-top:12px}input{color:white;background:#101719;border:1px solid #536368}input:focus{outline:2px solid #d7fb75}button{border:0;background:#d7fb75;color:#162315;font-weight:800;cursor:pointer}.error{color:#ffb69d;min-height:28px}small{color:#a7b8bc}</style></head><body><main><div class="brand">摇力全开 · PARTY GAMES</div><h1>主持人登录</h1><p>创建和管理房间需要主持人密码。<br>扫码参赛者无需密码，可直接参加。</p><form action="/access?next='+encodeURIComponent(next)+'" method="post"><label for="password">主持人密码</label><input id="password" name="password" type="password" required maxlength="128" autocomplete="current-password" autofocus><div class="error" role="alert">'+htmlEscape(error)+'</div><button type="submit">进入主持人控制台</button></form><p><small>验证通过后保留当前浏览器会话，最长 2 小时。退出可使用页面顶部“退出主持登录”。</small></p></main></body></html>',{status:error?401:200,headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'same-origin','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"}});
}
export async function accessGuard(req,env){
 if(!env.RALLY_ACCESS_CONFIG)return null;
 const u=new URL(req.url);if(!needsHostAccess(u))return null;
 let config;try{config=JSON.parse(env.RALLY_ACCESS_CONFIG);if(!/^[a-f0-9]{32}$/.test(config.salt)||!/^[a-f0-9]{64}$/.test(config.hash))throw Error()}catch{return accessJson('网站密码配置异常，请联系发起者',503)}
 const now=Date.now(),next=safeNext(u.searchParams.get('next')||u.pathname+u.search,u.origin),cookieName='rally_host_access',cookie=(req.headers.get('cookie')||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1)||'';
 const cookieFlags='; HttpOnly; SameSite=Lax; Path=/'+(u.protocol==='https:'?'; Secure':'');
 if(u.pathname==='/access/logout'){
  if(req.method!=='POST'||req.headers.get('origin')!==u.origin)return accessJson('请求来源无效',403);
  return new Response(null,{status:303,headers:{location:'/', 'set-cookie':cookieName+'=; Max-Age=0'+cookieFlags,'cache-control':'no-store'}});
 }
 if(u.pathname==='/access'&&req.method==='POST'){
  if(req.headers.get('origin')!==u.origin)return accessJson('请求来源无效',403);
  if(Number(req.headers.get('content-length')||0)>2048)return passwordPage(next,'提交内容过长');
  const raw=await req.text();if(raw.length>2048)return passwordPage(next,'提交内容过长');const password=new URLSearchParams(raw).get('password')||'';
  const ip=req.headers.get('cf-connecting-ip')||'local';const attemptKey=hex(await crypto.subtle.digest('SHA-256',enc.encode(config.salt+ip)));
  const db=env.DB;const attempt=db?await db.prepare('SELECT * FROM access_attempts WHERE id=?').bind(attemptKey).first():null;
  if(attempt&&attempt.blocked>now)return passwordPage(next,'尝试次数过多，请稍后再试');
  if(attempt?.blocked>now)return passwordPage(next,'尝试次数过多，请 1 分钟后再试');
  if(password.length>128||!equal(await derive(password,config.salt),config.hash)){
   if(db){const recent=attempt&&now-attempt.window<600000,hits=recent?attempt.hits+1:1;await db.prepare('INSERT INTO access_attempts (id,hits,window,blocked) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET hits=excluded.hits,window=excluded.window,blocked=excluded.blocked').bind(attemptKey,hits,recent?attempt.window:now,hits>=8?now+60000:0).run()}
   return passwordPage(next,'密码不正确，请重新输入');
  }
  if(db)await db.prepare('DELETE FROM access_attempts WHERE id=?').bind(attemptKey).run();
  const payload=(now+7200000)+'.'+hex(crypto.getRandomValues(new Uint8Array(16)));const value=payload+'.'+await sign(payload,config);
  return new Response(null,{status:303,headers:{location:next,'set-cookie':cookieName+'='+value+cookieFlags,'cache-control':'no-store'}});
 }
 const parts=cookie.split('.');
 if(parts.length===3&&/^\d{13}$/.test(parts[0])&&Number(parts[0])>now&&Number(parts[0])<=now+7200000&&/^[a-f0-9]{32}$/.test(parts[1])&&equal(await sign(parts[0]+'.'+parts[1],config),parts[2]))return null;
 return u.pathname.startsWith('/api/')?accessJson('请先输入主持人密码',401):passwordPage(next);
}
