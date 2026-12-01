import {fileURLToPath,pathToFileURL} from 'node:url';
import {dirname,resolve} from 'node:path';
import {mkdirSync} from 'node:fs';
import {database,createLocalServer} from './local.mjs';
const root=dirname(fileURLToPath(import.meta.url));
export function productionConfig(env=process.env){
 const port=Number(env.PORT||10000);if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid PORT');
 const verifier=env.RALLY_ACCESS_CONFIG;if(!verifier)throw Error('RALLY_ACCESS_CONFIG is required; refusing to start without host password protection');
 let value;try{value=JSON.parse(verifier)}catch{throw Error('Invalid password verifier configuration')}
 if(!/^[a-f0-9]{32}$/.test(value.salt||'')||!/^[a-f0-9]{64}$/.test(value.hash||''))throw Error('Invalid password verifier configuration');
 const external=env.RENDER_EXTERNAL_URL||env.RALLY_PUBLIC_ORIGIN;if(!external)throw Error('Public HTTPS URL is required');const u=new URL(external);
 if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw Error('Expected a public HTTPS origin');
 return {port,host:'0.0.0.0',cert:'',key:'',publicOrigin:u.origin,accessVerifier:verifier};
}
export function productionServer(config,DB){
 const server=createLocalServer(config,DB);const original=server.listeners('request')[0];server.removeListener('request',original);
 server.on('request',(req,res)=>{if(req.url==='/healthz'){res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end('{"status":"ok"}');return}return original(req,res)});return server;
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 try{const config=productionConfig();const file=resolve(process.env.SQLITE_PATH||resolve(root,'data/race.sqlite'));mkdirSync(dirname(file),{recursive:true});const DB=database(file),server=productionServer(config,DB);
  server.on('error',e=>{console.error('Service start failed:',e.message);DB.close();process.exitCode=1});
  server.listen(config.port,config.host,()=>console.log('Game service ready on port '+config.port+'; host password enabled; player access public'));
  const stop=()=>{server.close(()=>{DB.close();process.exit(0)});setTimeout(()=>process.exit(0),10000).unref()};process.on('SIGTERM',stop);process.on('SIGINT',stop);
 }catch(e){console.error('Service configuration error:',e.message);process.exitCode=1}
}
