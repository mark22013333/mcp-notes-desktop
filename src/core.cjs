const crypto = require('node:crypto');
const http = require('node:http');
const PROTOCOL = '2025-06-18';
const b64 = bytes => Buffer.from(bytes).toString('base64url');
const random = () => b64(crypto.randomBytes(32));
const challenge = verifier => b64(crypto.createHash('sha256').update(verifier).digest());
const form = obj => new URLSearchParams(obj);
function verifyProfile(p) {
  const u = new URL(p.server);
  if(u.protocol!=='https:' || u.username || u.password || u.hash || u.search) throw Error('伺服器必須是 HTTPS URL，不可含憑證或查詢參數');
  if(typeof p.scope!=='string' || !p.scope.trim() || !p.actions || typeof p.actions!=='object') throw Error('本機設定格式不符');
  return {...p,server:u.href,origin:u.origin};
}
function sameOrigin(url,origin) { const u=new URL(url); if(u.origin!==origin || u.protocol!=='https:' || u.username || u.password || u.hash) throw Error('OAuth 端點不屬於已設定的伺服器'); return u.href; }
function mapAction(profile,name,args){
  const def=profile.actions[name];
  if(!def || typeof def.tool!=='string' || !def.tool)throw Error('本機設定未對應此操作');
  const out=Object.create(null);
  for(const [key,value] of Object.entries(args)){
    const dest=def.keys?.[key]??key;
    if(typeof dest!=='string'||['__proto__','constructor','prototype'].includes(dest)||Object.hasOwn(out,dest))throw Error('本機參數對應不合法');
    out[dest]=value;
  }
  return {name:def.tool,args:out};
}
async function jsonRequest(url, init = {}, fetcher = fetch) {
  const response = await fetcher(url, {redirect:'error', signal:AbortSignal.timeout(30000), ...init});
  if (!response.ok) throw new Error('HTTP '+response.status+'：'+new URL(url).pathname);
  return response.json();
}
function verifyMetadata(auth, resource, profile) {
  if(auth.issuer!==profile.origin || resource.resource!==profile.server || !resource.authorization_servers?.includes(profile.origin) || !auth.code_challenge_methods_supported?.includes('S256')) throw Error('OAuth 中繼資料不符');
  for(const key of ['authorization_endpoint','token_endpoint','registration_endpoint','revocation_endpoint']) sameOrigin(auth[key],profile.origin);
}
async function oauthLogin(profile,openBrowser, fetcher = fetch) {
  const origin=profile.origin, serverUrl=profile.server;
  const [auth,resource] = await Promise.all([
    jsonRequest(origin+'/.well-known/oauth-authorization-server',{},fetcher),
    jsonRequest(origin+'/.well-known/oauth-protected-resource'+new URL(serverUrl).pathname,{},fetcher)
  ]);
  verifyMetadata(auth,resource,profile);
  const state=random(), verifier=random();
  let complete, fail;
  const callback = new Promise((resolve,reject)=>{complete=resolve;fail=reject;});
  callback.catch(()=>{});
  const server=http.createServer((req,res)=>{
    res.setHeader('Content-Type','text/plain; charset=utf-8');
    res.setHeader('Cache-Control','no-store');
    try {
      const u=new URL(req.url,'http://127.0.0.1');
      if(req.method!=='GET'||u.pathname!=='/callback'||u.searchParams.get('state')!==state) {
        res.statusCode=400;return res.end('無效的授權回呼');
      }
      const iss=u.searchParams.get('iss');
      if((iss!==null && iss!==origin) || (auth.authorization_response_iss_parameter_supported && iss!==origin) || u.searchParams.has('error') || !u.searchParams.get('code')) {
        res.statusCode=400;res.end('授權未完成，請回到 App');fail(new Error('OAuth 授權未完成或 issuer 不符'));return;
      }
      res.end('授權回呼已收到，請回到 MCP Notes。');complete(u.searchParams.get('code'));
    } catch {res.statusCode=400;res.end('無效的請求');}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const callbackUri='http://127.0.0.1:'+server.address().port+'/callback';
  let timer;
  try {
    const reg=await jsonRequest(auth.registration_endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      client_name:'MCP Notes Desktop', redirect_uris:[callbackUri], grant_types:['authorization_code','refresh_token'],
      response_types:['code'],token_endpoint_auth_method:'none',scope:profile.scope
    })},fetcher);
    if(typeof reg.client_id!=='string'||!reg.client_id) throw new Error('MCP 伺服器 未回傳 client_id');
    const u=new URL(auth.authorization_endpoint);
    u.search=form({response_type:'code',client_id:reg.client_id,redirect_uri:callbackUri,scope:profile.scope,state,code_challenge:challenge(verifier),code_challenge_method:'S256',resource:serverUrl}).toString();
    timer=setTimeout(()=>fail(new Error('授權已逾時，請重新登入')),180000);
    await openBrowser(u.toString());
    const code=await callback;
    const tokens=await tokenRequest(auth.token_endpoint,{grant_type:'authorization_code',client_id:reg.client_id,code,redirect_uri:callbackUri,code_verifier:verifier,resource:serverUrl},fetcher);
    return {...normalizeTokens(tokens,reg.client_id),server:serverUrl,scope:profile.scope,tokenEndpoint:auth.token_endpoint,revokeEndpoint:auth.revocation_endpoint};
  } finally {clearTimeout(timer);server.close();}
}
async function tokenRequest(url,params,fetcher=fetch) {
  return jsonRequest(url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:form(params)},fetcher);
}
function normalizeTokens(t,clientId,previousRefresh) {
  if(!t.access_token || typeof t.access_token!=='string' || (t.token_type && t.token_type.toLowerCase()!=='bearer')) throw new Error('無效的 Access Token 回應');
  return {clientId,accessToken:t.access_token,refreshToken:t.refresh_token||previousRefresh||null,expiresAt:Number.isFinite(Number(t.expires_in))?Date.now()+Number(t.expires_in)*1000:null};
}
async function refresh(credentials,profile,fetcher=fetch) {
  if(!credentials.refreshToken) throw new Error('登入已過期，請重新授權');
  const t=await tokenRequest(sameOrigin(credentials.tokenEndpoint,profile.origin),{grant_type:'refresh_token',client_id:credentials.clientId,refresh_token:credentials.refreshToken,resource:profile.server},fetcher);
  return {...credentials,...normalizeTokens(t,credentials.clientId,credentials.refreshToken)};
}
async function revoke(credentials,profile,fetcher=fetch) {
  if(!credentials)return;
  const tokens=[credentials.refreshToken,credentials.accessToken].filter(Boolean);
  for(const token of tokens) {
    const r=await fetcher(sameOrigin(credentials.revokeEndpoint,profile.origin),{redirect:'error',signal:AbortSignal.timeout(15000),method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:form({client_id:credentials.clientId,token})});
    if(!r.ok)throw new Error('撤銷授權失敗 HTTP '+r.status);
  }
}
function decodeSSE(chunk) {
  const data=chunk.split(/\r?\n/).filter(x=>x.startsWith('data:')).map(x=>x.slice(5).replace(/^ /,'')).join('\n');
  if(!data)return null;
  try{return JSON.parse(data);}catch{return null;}
}
async function rpcResult(response,id) {
  if(response.status===202 || response.status===204) return null;
  if(!(response.headers.get('content-type')||'').includes('text/event-stream')) return response.json();
  const reader=response.body.getReader(), decoder=new TextDecoder(); let buffer='';
  try {
    while(true) {
      const {value,done}=await reader.read();
      buffer+=decoder.decode(value||new Uint8Array(),{stream:!done});
      const parts=buffer.split(/\r?\n\r?\n/);buffer=parts.pop();
      if(done && buffer)parts.push(buffer);
      for(const part of parts){const evt=decodeSSE(part);if(evt&&evt.id===id)return evt;}
      if(done)break;
    }
    throw new Error('未收到 MCP 回應');
  }finally{await reader.cancel().catch(()=>{});}
}
class MCP {
  constructor(server,getToken,fetcher=fetch){this.server=server;this.getToken=getToken;this.fetcher=fetcher;this.session=null;this.protocol=PROTOCOL;this.initialized=false;this.nextId=1;}
  async rpc(method,params,notification=false){
    const id=notification?undefined:this.nextId++;
    const headers={'Content-Type':'application/json','Accept':'application/json, text/event-stream','Authorization':'Bearer '+await this.getToken(),'MCP-Protocol-Version':this.protocol};
    if(this.session)headers['Mcp-Session-Id']=this.session;
    const response=await this.fetcher(this.server,{method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(60000),body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
    if(!response.ok){
      if(response.status===404||response.status===401){this.session=null;this.initialized=false;}
      const err=new Error('MCP HTTP '+response.status+(response.status===401?'，請重新登入':''));err.status=response.status;throw err;
    }
    const session=response.headers.get('mcp-session-id');if(session)this.session=session;
    const result=await rpcResult(response,id);
    if(notification)return;
    if(!result || result.id!==id)throw new Error('MCP 回應識別碼不符');
    if(result.error)throw new Error('MCP 錯誤：'+String(result.error.message||'未知錯誤'));
    if(!Object.hasOwn(result,'result'))throw new Error('MCP 未回傳 result');
    return result.result;
  }
  async init(){
    if(this.initialized)return;
    const result=await this.rpc('initialize',{protocolVersion:PROTOCOL,capabilities:{},clientInfo:{name:'MCP Notes Desktop',version:'0.1.0'}});
    if(!['2025-06-18','2025-03-26','2025-11-25'].includes(result.protocolVersion))throw new Error('不支援的 MCP 版本：'+result.protocolVersion);
    this.protocol=result.protocolVersion;
    await this.rpc('notifications/initialized',{},true);this.initialized=true;
  }
  async tools(){await this.init();const all=[];let cursor;do{const r=await this.rpc('tools/list',cursor?{cursor}:{});all.push(...(r.tools||[]));cursor=r.nextCursor;}while(cursor);return all;}
  async call(name,args){await this.init();const result=await this.rpc('tools/call',{name,arguments:args});if(result.isError)throw new Error('工具執行失敗：'+extract(result).text);return extract(result);}
}
function extract(result){
  const texts=(result.content||[]).filter(c=>c.type==='text'&&typeof c.text==='string').map(c=>c.text);
  let data=result.structuredContent??null;
  if(data===null && texts.length===1){try{data=JSON.parse(texts[0]);}catch{}}
  return {data,text:texts.join('\n\n') || (data!==null?JSON.stringify(data,null,2):'')};
}
function validate(name,a){
  const keys={'findNotes':['query'],'spaces':[],'readNote':['id'],'tableRead':['tableId','limit','where'],'downloadAttachment':['file'],'createNote':['pages','parentId','spaceId'],'addRecord':['tableId','title','values'],'editNote':['noteId','title','content','mode','version'],'editRecord':['recordId','title','values']};
  if(!Object.hasOwn(keys,name)||!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).some(k=>!keys[name].includes(k)))throw new Error('不支援的工具或參數');
  const required={'findNotes':['query'],'readNote':['id'],'tableRead':['tableId'],'downloadAttachment':['file'],'createNote':['pages'],'addRecord':['tableId','title'],'editNote':['noteId'],'editRecord':['recordId']}[name]||[];
  for(const k of required)if(a[k]===undefined || (typeof a[k]==='string'&&!a[k].trim()))throw new Error('缺少 '+k);
  if(name==='findNotes'&&(typeof a.query!=='string'||a.query.length>100))throw new Error('搜尋文字最多 100 字');
  if(name==='createNote'){
    if((!!a.parentId+!!a.spaceId)!==1)throw new Error('必須選定一個工作區或父頁面');
    if(!Array.isArray(a.pages)||a.pages.length!==1||typeof a.pages[0].title!=='string'||!a.pages[0].title.trim()||a.pages[0].title.length>500||Object.keys(a.pages[0]).some(k=>!['title','content'].includes(k)))throw new Error('頁面標題不合法');
  }
  if(name==='editNote'&&a.content!==undefined){
    if(typeof a.content!=='string'||!['append','replace'].includes(a.mode))throw new Error('內容更新模式不合法');
    if(a.mode==='replace'&&!Number.isInteger(a.version))throw new Error('覆蓋必須有讀取時的版本號');
  }
  return a;
}
// renderer 的 beforeunload 擋下關閉時 Electron 只發 will-prevent-unload，不會提示；由主程序問使用者，選捨棄才放行。
function unloadHandler(ask){return event=>{if(ask({type:'warning',buttons:['取消','捨棄變更並關閉'],defaultId:0,cancelId:0,title:'尚未儲存',message:'這一頁有尚未儲存的變更，確定要關閉？'})===1)event.preventDefault();};}
module.exports={MCP,oauthLogin,refresh,revoke,extract,validate,challenge,verifyMetadata,verifyProfile,mapAction,unloadHandler};
