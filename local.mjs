import http from 'node:http';
import https from 'node:https';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {networkInterfaces} from 'node:os';
import {gzipSync} from 'node:zlib';
import worker from './worker.mjs';
import {migrations} from './migrations.mjs';
const root=dirname(fileURLToPath(import.meta.url));
export function database(file=':memory:'){
 const sql=new DatabaseSync(file);sql.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY)');
 for(const [f,migration] of migrations){
  if(!sql.prepare('SELECT name FROM local_migrations WHERE name=?').get(f)){
   sql.exec('BEGIN');try{sql.exec(migration);sql.prepare('INSERT INTO local_migrations VALUES (?)').run(f);sql.exec('COMMIT')}catch(e){sql.exec('ROLLBACK');throw e}
  }
 }
 const wrap=(query,args=[])=>({bind(...v){return wrap(query,v)},first(){return sql.prepare(query).get(...args)||null},all(){return {results:sql.prepare(query).all(...args)}},run(){const r=sql.prepare(query).run(...args);return {meta:{changes:Number(r.changes)}}}});
 return {prepare:wrap,batch(items){sql.exec('BEGIN');try{const r=items.map(i=>i.run());sql.exec('COMMIT');return r}catch(e){sql.exec('ROLLBACK');throw e}},close(){sql.close()}};
}
export function readConfig(env=process.env){
 const filename=resolve(root,'local-config.json');const config=existsSync(filename)?JSON.parse(readFileSync(filename,'utf8')):{};
 const port=Number(env.RALLY_PORT||config.port||5188),host=env.RALLY_HOST||config.host||'127.0.0.1',cert=env.RALLY_TLS_CERT||config.cert||'',key=env.RALLY_TLS_KEY||config.key||'',publicOrigin=env.RALLY_PUBLIC_ORIGIN||config.publicOrigin||'';
 if(!Number.isInteger(port)||port<1||port>65535)throw Error('端口必须在 1–65535 之间');
 if(Boolean(cert)!==Boolean(key))throw Error('HTTPS 必须同时配置 cert 和 key');
 if(publicOrigin){const u=new URL(publicOrigin);if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw Error('publicOrigin 应为完整网站根地址，例如 https://race.example.com');}
 return {port,host,cert,key,accessVerifier:env.RALLY_ACCESS_CONFIG||config.accessVerifier||'',publicOrigin:publicOrigin?new URL(publicOrigin).origin:''};
}
export function createLocalServer(config,DB){
 const tls=Boolean(config.cert&&config.key);const publicTLS=tls||config.publicOrigin.startsWith('https://');
 const handler=async(req,res)=>{try{
  const parts=[];let size=0;for await(const c of req){size+=c.length;if(size>45000){res.writeHead(413);res.end('Request too large');return}parts.push(c)}
  const origin=config.publicOrigin||(tls?'https://':'http://')+req.headers.host;
  const headers={...req.headers};delete headers['content-length'];
  const request=new Request(new URL(req.url,origin),{method:req.method,headers,...(['GET','HEAD'].includes(req.method)?{}:{body:Buffer.concat(parts)})});
  const response=await worker.fetch(request,{DB,RALLY_ACCESS_CONFIG:config.accessVerifier||''});const responseHeaders=Object.fromEntries(response.headers);
  let body=Buffer.from(await response.arrayBuffer());
  if(responseHeaders['content-type']?.includes('text/html')){
   const warning=publicTLS?'': '<div role="status" style="padding:14px 22px;background:#593b1a;color:#fff3cc;font:16px/1.7 sans-serif">局域网 HTTP 联机测试：扫码报名可测试，手机摇动尚需配置可信 HTTPS。请使用终端显示的局域网地址打开大屏；127.0.0.1 不能作为手机扫码地址。</div>';
   const originMeta=config.publicOrigin?'<meta name="rally-origin" content="'+config.publicOrigin.replaceAll('&','&amp;').replaceAll('"','&quot;')+'">':'';
   body=Buffer.from(body.toString().replace('<head>','<head>'+originMeta).replace('<body>','<body>'+warning));
  }
  if(body.length>512&&/\bgzip\b/.test(req.headers['accept-encoding']||'')){body=gzipSync(body);responseHeaders['content-encoding']='gzip';responseHeaders.vary='Accept-Encoding'}
  res.writeHead(response.status,responseHeaders);res.end(req.method==='HEAD'?undefined:body);
 }catch(e){console.error('请求处理失败：',e.message);if(!res.headersSent)res.writeHead(500,{'content-type':'application/json; charset=utf-8'});res.end(JSON.stringify({error:'本地服务处理失败，请查看电脑终端'}))}};
 const server=tls?https.createServer({cert:readFileSync(resolve(root,config.cert)),key:readFileSync(resolve(root,config.key))},handler):http.createServer(handler);
 server.requestTimeout=15000;server.headersTimeout=10000;server.maxConnections=500;return server;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 try{const config=readConfig(),DB=database(resolve(root,'race.sqlite')),server=createLocalServer(config,DB);server.on('error',e=>{console.error('启动失败：'+e.message);DB.close();process.exitCode=1});
 server.listen(config.port,config.host,()=>{
  const protocol=config.cert?'https':'http';console.log('\n摇力全开 · 本地部署\n数据保存在本目录 race.sqlite，不依赖在线站点。');
  if(config.publicOrigin)console.log('大屏与手机统一入口：'+config.publicOrigin);
  else if(['127.0.0.1','localhost','::1'].includes(config.host))console.log('电脑预览：'+protocol+'://127.0.0.1:'+config.port+'\n若手机需要连接，请使用“启动局域网测试.cmd”。');
  else {console.log('请用下面同一 Wi-Fi 对应的地址打开电脑大屏，再扫码：');for(const list of Object.values(networkInterfaces()))for(const i of list||[])if(i.family==='IPv4'&&!i.internal)console.log('  '+protocol+'://'+i.address+':'+config.port)}
  console.log(config.cert||config.publicOrigin.startsWith('https://')?'请确认手机信任 HTTPS 证书，再测试摇动。':'当前是 HTTP：可测试报名和联机，正式摇动需要可信 HTTPS。');console.log('保持窗口开启，按 Ctrl+C 停止。\n');
 });process.on('SIGINT',()=>{server.close(()=>{DB.close();process.exit(0)});setTimeout(()=>process.exit(0),2000).unref()});
 }catch(e){console.error('启动失败：'+e.message);process.exitCode=1}
}
