'use strict';
const $=id=>document.getElementById(id);
const state={signedIn:false,mode:'create',busy:false,loaded:null,tools:null};
const notice=(text,kind='')=>{$('notice').textContent=text;$('notice').className=kind;};
function refreshUI(){
  $('connection').textContent=state.signedIn?'已授權':'未登入';$('connection').classList.toggle('online',state.signedIn);
  $('login').hidden=state.signedIn;$('logout').hidden=!state.signedIn;
  for(const id of ['login','logout','workspaces','tools','fetch','db-query','row-create','row-update'])$(id).disabled=state.busy || (!state.signedIn&&!['login'].includes(id));
  $('search-form').querySelector('button').disabled=state.busy||!state.signedIn;
  $('save').disabled=state.busy||!state.signedIn||state.mode==='read'||(state.mode==='replace'&&(!state.loaded||state.loaded.id!==$('page').value.trim()||!Number.isInteger(state.loaded.version)||typeof state.loaded.markdown!=='string'));
  $('busy').textContent=state.busy?'處理中…':'';
}
function setMode(mode){
  state.mode=mode;
  $('heading').textContent={create:'新增筆記',read:'閱讀筆記',append:'附加筆記',replace:'覆蓋筆記'}[mode];
  $('location-row').hidden=mode!=='create';$('page-row').hidden=mode==='create';
  $('title-row').hidden=!['create','replace'].includes(mode);
  $('version-row').hidden=mode!=='replace';
  $('body').readOnly=mode==='read';$('save').hidden=mode==='read';
  $('save').textContent={create:'新增至 MCP 伺服器',append:'附加至 MCP 伺服器',replace:'確認覆蓋',read:''}[mode];
  $('mode-hint').textContent=mode==='replace'?'需要最新版本；不使用 force':mode==='append'?'僅新增內容，不修改原始筆記':'寫入前會要求確認';
  document.querySelectorAll('.tab').forEach(b=>b.classList.toggle('active',b.dataset.mode===mode));
  if(mode==='append')$('body').value='';
  if(mode==='create'){$('body').value='';$('title').value='';}
  if(['read','replace'].includes(mode)&&state.loaded){$('body').value=state.loaded.markdown??state.loaded.text;$('title').value=state.loaded.title??'';}
  refreshUI();
}
async function run(fn){
  if(state.busy)return;
  state.busy=true;refreshUI();
  try{await fn();}catch(e){notice(String(e.message||e).replace(/^Error invoking remote method '[^']+': Error: /,''),'error');}
  finally{state.busy=false;refreshUI();}
}
function raw(r){$('raw').textContent=r.text||JSON.stringify(r.data,null,2)||'（沒有內容）';}
async function call(name,args){
  if(!state.signedIn)throw new Error('請先登入');
  const r=await window.notes.call(name,args);raw(r);return r;
}
function clearItems(){ $('items').replaceChildren(); }
function item(title,id,type){
  const b=document.createElement('button');b.className='item';
  const t=document.createElement('span');t.textContent=title||id;
  const sub=document.createElement('small');sub.textContent=(type==='workspace'?'工作區 · ':'')+id;
  b.append(t,sub);
  b.addEventListener('click',()=>{
    if(type==='workspace'){if($('body').value&&state.mode!=='read'&&!confirm('切換工作區會清空目前草稿，繼續？'))return;setMode('create');$('target-type').value='spaceId';$('target').value=id;notice('已選擇工作區。');}
    else{if($('body').value&&state.mode!=='read'&&!confirm('切換頁面會清空尚未儲存的編輯內容，繼續？'))return;$('page').value=id;setMode('read');readPage();}
  });
  $('items').append(b);
}
function entities(r,workspaceMode=false){
  const seen=new Set();let count=0;
  function add(t,id,type){if(typeof id!=='string'||!id||seen.has(id)||count>=80)return;seen.add(id);count++;item(typeof t==='string'?t:id,id,type);}
  function visit(o,key=''){
    if(!o||typeof o!=='object')return;
    if(Array.isArray(o)){for(const v of o)visit(v,key);return;}
    const type=(key==='workspaces'||o.type==='workspace'||o.spaceId===o.id)?'workspace':'page';
    const id=o.id??o.url??o.noteId??o.spaceId;
    if(id&&((o.title||o.name||o.url)||type==='workspace'))add(o.title||o.name,id,type);
    for(const [k,v] of Object.entries(o))if(typeof v==='object')visit(v,k);
  }
  if(r.data)visit(r.data,workspaceMode&&Array.isArray(r.data)?'workspaces':'');
  // 無 schema 時只從文字擷取已確認的同網域頁面 URL，絕不猜測任意 UUID 的含義。
  if(count===0){const p=document.createElement('p');p.className='muted';p.textContent='未辨識到清單格式，請查看原始回應並手動貼上 ID。';$('items').append(p);$('raw-panel').open=true;}
}
function invalidate(){state.loaded=null;$('version').textContent='尚未讀取';refreshUI();}
function decodePage(r,id){
  const d=r.data;
  if(d && typeof d==='object'&&!Array.isArray(d)){
    const obj=d.page&&typeof d.page==='object'?d.page:d;
    const md=typeof obj.markdown==='string'?obj.markdown:typeof obj.content==='string'?obj.content:null;
    return {id,version:Number.isInteger(obj.version)?obj.version:null,markdown:md,title:typeof obj.title==='string'?obj.title:'',text:r.text};
  }
  return {id,version:null,markdown:null,title:'',text:r.text};
}
function readPage(){return run(async()=>{
  const id=$('page').value.trim();if(!id)throw new Error('請輸入頁面 ID 或 URL');
  invalidate();
  const r=await call('readNote',{id});
  state.loaded=decodePage(r,id);
  $('version').textContent=state.loaded.version??'無法辨識';
  if(state.mode==='append')$('body').value='';
  else {$('body').value=state.loaded.markdown??state.loaded.text;$('title').value=state.loaded.title;}
  notice('讀取成功。'+(state.loaded.version===null?' 無法辨識版本號，已停用覆蓋模式。':''),'ok');
});}
async function save(){
  await run(async()=>{
    const content=$('body').value;
    let args,name;
    if(state.mode==='create'){
      const target=$('target').value.trim(),title=$('title').value.trim();
      if(!target||!title)throw new Error('請填寫儲存位置與標題');
      name='createNote';args={[$('target-type').value]:target,pages:[{title,content}]};
    }else if(state.mode==='append'){
      const noteId=$('page').value.trim();if(!noteId||!content.trim())throw new Error('請輸入頁面與附加內容');
      name='editNote';args={noteId,mode:'append',content};
    }else if(state.mode==='replace'){
      const noteId=$('page').value.trim(),p=state.loaded;
      if(!p||p.id!==noteId||!Number.isInteger(p.version)||typeof p.markdown!=='string')throw new Error('請先讀取目前頁面及版本');
      name='editNote';args={noteId,mode:'replace',version:p.version,content};
      if($('title').value.trim())args.title=$('title').value.trim();
    }else return;
    const r=await call(name,args);
    notice('伺服器已回覆寫入成功。請檢查原始回應，或重新讀取確認。','ok');$('raw-panel').open=true;
    if(state.mode==='create') {clearItems();entities(r);$('body').value='';$('title').value='';}
    if(state.mode==='append')$('body').value='';
    invalidate();
  });
}
$('login').addEventListener('click',()=>run(async()=>{
  notice('正在開啟 OAuth 授權頁面，請於瀏覽器完成登入。');
  try{const r=await window.notes.login();state.signedIn=r.signedIn;state.tools=r.tools;notice('MCP 伺服器 MCP 已連線，共 '+r.tools.length+' 項工具。','ok');}
  catch(e){const s=await window.notes.status();state.signedIn=s.signedIn;throw e;}
}));
$('logout').addEventListener('click',()=>run(async()=>{
  if(!confirm('登出並嘗試撤銷此 App 的 MCP 伺服器 授權？'))return;
  const r=await window.notes.logout();state.signedIn=false;state.tools=null;invalidate();clearItems();
  for(const id of ['page','body','title','target','database','row-id','row-title','row-values','search'])$(id).value='';
  $('raw').textContent='已登出';notice(r.warning||'已登出。',r.warning?'error':'ok');
}));
$('workspaces').addEventListener('click',()=>run(async()=>{const r=await call('spaces',{});clearItems();entities(r,true);notice('已取得工作區回應。','ok');}));
$('search-form').addEventListener('submit',e=>{e.preventDefault();run(async()=>{const query=$('search').value.trim();if(!query)throw new Error('請輸入搜尋文字');const r=await call('findNotes',{query});clearItems();entities(r);notice('已取得搜尋結果。','ok');});});
$('tools').addEventListener('click',()=>run(async()=>{state.tools=await window.notes.tools();$('raw').textContent=JSON.stringify(state.tools,null,2);$('raw-panel').open=true;notice('已取得 '+state.tools.length+' 項工具。','ok');}));
$('new').addEventListener('click',()=>{if(!state.busy&&(!($('body').value&&state.mode!=='read')||confirm('新增筆記會清空目前草稿，繼續？')))setMode('create');});
$('fetch').addEventListener('click',readPage);
$('page').addEventListener('input',invalidate);
$('save').addEventListener('click',save);
document.querySelectorAll('.tab').forEach(b=>b.addEventListener('click',()=>{if(!state.busy&&b.dataset.mode!==state.mode){if($('body').value&&state.mode!=='read'&&!confirm('切換模式會清空目前草稿，繼續？'))return;setMode(b.dataset.mode);}}));
document.querySelectorAll('[data-insert]').forEach(b=>b.addEventListener('click',()=>{const area=$('body');if(area.readOnly||state.busy)return;area.setRangeText(b.dataset.insert,area.selectionStart,area.selectionEnd,'end');area.focus();}));
$('db-query').addEventListener('click',()=>run(async()=>{await call('tableRead',{tableId:$('database').value.trim(),limit:100});$('raw-panel').open=true;notice('資料庫查詢完成。','ok');}));
function values(){let s=$('row-values').value.trim();if(!s)return undefined;const v=JSON.parse(s);if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('欄位值必須是 JSON 物件');return v;}
for(const [id,name] of [['row-create','addRecord'],['row-update','editRecord']]){
  $(id).addEventListener('click',()=>run(async()=>{
    const args=name==='addRecord'?{tableId:$('database').value.trim(),title:$('row-title').value.trim()}:{recordId:$('row-id').value.trim()};
    if(name==='editRecord'&&$('row-title').value.trim())args.title=$('row-title').value.trim();
    const v=values();if(v!==undefined)args.values=v;
    if(name==='editRecord'&&Object.keys(args).length===1)throw new Error('請提供要更新的標題或欄位');
    await call(name,args);$('raw-panel').open=true;notice('伺服器已回覆寫入成功。','ok');
  }));
}
window.notes.onQuick(()=>{if(!state.busy){if($('body').value&&state.mode!=='read'&&!confirm('切換至快速筆記將清空目前草稿，繼續？'))return;setMode('create');$('title').focus();}});
window.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='s'){e.preventDefault();if(!$('save').disabled&&!$('save').hidden)save();}});
window.notes.status().then(s=>{state.signedIn=s.signedIn;notice(!s.configured?'尚未設定本機連線設定，請依 README 操作。':s.signedIn?'已取得本機授權，請載入工作區確認連線。':'請先登入 MCP 伺服器。'+(!s.persistent?' 本機無安全憑證儲存；登入只保留在記憶體。':''));refreshUI();}).catch(e=>notice(e.message,'error'));
refreshUI();
