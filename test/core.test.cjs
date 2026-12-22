const test=require('node:test');
const assert=require('node:assert/strict');
const {MCP,validate,extract,challenge,verifyMetadata,verifyProfile,mapAction,unloadHandler}=require('../src/core.cjs');
const ORIGIN='https://notes.example.invalid',RESOURCE=ORIGIN+'/mcp';
const PROFILE=verifyProfile({server:RESOURCE,scope:'notes:access',actions:{findNotes:{tool:'demo_lookup',keys:{query:'text'}}}});
test('PKCE RFC 7636 known vector',()=>assert.equal(challenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'));
test('OAuth metadata rejects an altered origin',()=>{
  const auth={issuer:ORIGIN,authorization_endpoint:ORIGIN+'/demo/consent',token_endpoint:ORIGIN+'/demo/token',registration_endpoint:ORIGIN+'/demo/register',revocation_endpoint:ORIGIN+'/demo/revoke',code_challenge_methods_supported:['S256']};
  const resource={resource:RESOURCE,authorization_servers:[ORIGIN]};
  assert.doesNotThrow(()=>verifyMetadata(auth,resource,PROFILE));assert.throws(()=>verifyMetadata({...auth,token_endpoint:'https://example.org/token'},resource,PROFILE));
});
test('create page requires one explicit parent',()=>{
  assert.throws(()=>validate('createNote',{pages:[{title:'a'}]}));
  assert.throws(()=>validate('createNote',{pages:[{title:'a'}],spaceId:'w',parentId:'p'}));
  assert.doesNotThrow(()=>validate('createNote',{pages:[{title:'a',content:'hello'}],spaceId:'w'}));
});
test('replace requires version; force is rejected',()=>{
  assert.throws(()=>validate('editNote',{noteId:'p',mode:'replace',content:'x'}));
  assert.throws(()=>validate('editNote',{noteId:'p',mode:'replace',content:'x',version:2,force:true}));
  assert.doesNotThrow(()=>validate('editNote',{noteId:'p',mode:'replace',content:'x',version:2}));
  assert.doesNotThrow(()=>validate('editNote',{noteId:'p',mode:'append',content:'x'}));
});
test('MCP unknown output schema is preserved',()=>{
  assert.deepEqual(extract({content:[{type:'text',text:'{"id":"p"}'}]}),{data:{id:'p'},text:'{"id":"p"}'});
  assert.deepEqual(extract({content:[{type:'text',text:'# Markdown'}]}),{data:null,text:'# Markdown'});
});
test('MCP initialize, notification, session headers and tool calls',async()=>{
  const calls=[];
  const mock=async(url,init)=>{
    assert.equal(url,RESOURCE);assert.equal(init.headers.Authorization,'Bearer sample-token');
    const body=JSON.parse(init.body);calls.push(body);
    if(body.method!=='initialize')assert.equal(init.headers['Mcp-Session-Id'],'test-session');
    if(body.method==='notifications/initialized')return new Response(null,{status:202});
    const result=body.method==='initialize'?{protocolVersion:'2025-06-18'}:body.method==='tools/list'?{tools:[{name:'findNotes'}]}:{content:[{type:'text',text:'{"id":"p"}'}]};
    return new Response(JSON.stringify({jsonrpc:'2.0',id:body.id,result}),{headers:{'Content-Type':'application/json','Mcp-Session-Id':'test-session'}});
  };
  const m=new MCP(RESOURCE,async()=> 'sample-token',mock);
  assert.deepEqual(await m.tools(),[{name:'findNotes'}]);assert.deepEqual(await m.call('findNotes',{query:'Java'}),{data:{id:'p'},text:'{"id":"p"}'});
  assert.deepEqual(calls.map(x=>x.method),['initialize','notifications/initialized','tools/list','tools/call']);
  assert.deepEqual(calls[3].params,{name:'findNotes',arguments:{query:'Java'}});
});
test('MCP SSE response',async()=>{
  const m=new MCP(RESOURCE,async()=> 'test',async(url,init)=>{
    const body=JSON.parse(init.body);
    if(body.method==='notifications/initialized')return new Response(null,{status:202});
    const result=body.method==='initialize'?{protocolVersion:'2025-06-18'}:{content:[{type:'text',text:'ok'}]};
    return new Response('event: message\ndata: '+JSON.stringify({jsonrpc:'2.0',id:body.id,result})+'\n\n',{headers:{'Content-Type':'text/event-stream'}});
  });
  assert.equal((await m.call('readNote',{id:'p'})).text,'ok');
});

test('map a local action to server tool without hardcoding',()=>{const mapped=mapAction(PROFILE,'findNotes',{query:'hello'});assert.equal(mapped.name,'demo_lookup');assert.equal(mapped.args.text,'hello');assert.throws(()=>mapAction(PROFILE,'unknown',{}));});
test('server URL cannot contain credentials or be insecure',()=>{assert.throws(()=>verifyProfile({...PROFILE,server:'http://example.invalid'}));assert.throws(()=>verifyProfile({...PROFILE,server:'https://user:pass@example.invalid/mcp'}));});
test('unload handler asks before discarding unsaved changes',()=>{
  const asked=[];const event=()=>({prevented:false,preventDefault(){this.prevented=true;}});
  const keep=event(),discard=event();
  unloadHandler(o=>{asked.push(o);return 0;})(keep);unloadHandler(()=>1)(discard);
  assert.equal(keep.prevented,false);assert.equal(discard.prevented,true);assert.match(asked[0].message,/未儲存/);
});
