const {app,BrowserWindow,ipcMain,shell,safeStorage,dialog,Menu,globalShortcut}=require('electron');
const {join}=require('node:path');
const fs=require('node:fs/promises');
const {MCP,oauthLogin,refresh,revoke,validate,verifyProfile,mapAction,unloadHandler}=require('./core.cjs');
const {parseText}=require('./text-format.cjs');
const {createImageLoader}=require('./images.cjs');
let profile;
let win,creds=null,mcp,images=null,queue=Promise.resolve(),loginPending=false;
const secretFile=()=>join(app.getPath('userData'),'session.enc');
function storageOK(){return safeStorage.isEncryptionAvailable() && (process.platform!=='linux'||safeStorage.getSelectedStorageBackend()!=='basic_text');}
async function persist(){
  if(!storageOK())return;
  await fs.writeFile(secretFile(),safeStorage.encryptString(JSON.stringify(creds)),{mode:0o600});
}
async function restore(){
  if(!storageOK()||!profile)return;
  try{creds=JSON.parse(safeStorage.decryptString(await fs.readFile(secretFile())));if(creds.server!==profile.server||creds.scope!==profile.scope)creds=null;}catch{creds=null;}
}
async function getToken(){
  if(!creds)throw new Error('請先登入 MCP 伺服器');
  if(creds.expiresAt!==null && creds.expiresAt<Date.now()+30000){creds=await refresh(creds,profile);await persist();}
  return creds.accessToken;
}
function newMCP(){return new MCP(profile?.server,getToken);}
function exclusive(fn){const result=queue.then(fn,fn);queue=result.catch(()=>{});return result;}
function trusted(event){if(!win||event.sender!==win.webContents||event.senderFrame?.url!==win.webContents.getURL())throw new Error('不允許的來源');}
function handle(ch,fn){ipcMain.handle(ch,async(event,...args)=>{trusted(event);return exclusive(()=>fn(...args));});}
async function start(){
  try{
    const file=process.env.MCP_NOTES_PROFILE||join(app.getPath('home'),'.config','mcp-notes','profile.local.json');
    profile=verifyProfile(JSON.parse(await fs.readFile(file,'utf8')));
  }catch{profile=null;}
  await restore();mcp=newMCP();
  // 只有呼叫工具那一步進 exclusive（token refresh 與 MCP session 不能併發）；下載預簽名連結不碰 token，留在佇列外，圖片才不會擋住讀寫。
  images=profile?createImageLoader({profile,callTool:(name,args)=>exclusive(()=>mcp.call(name,args))}):null;
  win=new BrowserWindow({width:1240,height:830,minWidth:900,minHeight:650,title:'MCP Notes',backgroundColor:'#f3f4f7',webPreferences:{preload:join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>e.preventDefault());
  win.webContents.on('will-prevent-unload',unloadHandler(options=>dialog.showMessageBoxSync(win,options)));
  handle('notes:status',()=>({signedIn:!!creds,persistent:storageOK(),configured:!!profile,origin:profile?new URL(profile.server).origin:null}));
  handle('notes:login',async()=>{
    if(!profile)throw Error('請先設定本機 profile.local.json，詳見 README');
    if(loginPending)throw new Error('登入進行中');
    loginPending=true;
    try{creds=await oauthLogin(profile,url=>shell.openExternal(url));await persist();mcp=newMCP();images?.clear();const tools=await mcp.tools();return {signedIn:true,tools:tools.map(t=>({name:t.name,description:t.description,inputSchema:t.inputSchema}))};}
    finally{loginPending=false;}
  });
  handle('notes:logout',async()=>{
    let warning='';
    try{await revoke(creds,profile);}catch{warning='遠端撤銷未成功；請到 MCP 伺服器 的應用程式連線手動撤銷。';}
    creds=null;mcp=newMCP();images?.clear();await fs.rm(secretFile(),{force:true});return {warning};
  });
  handle('notes:tools',()=>mcp.tools());
  // 圖片失敗只回原因讓頁面顯示佔位，不當成 IPC 錯誤；整個 handler 不進 exclusive，見 createImageLoader 的 callTool。
  ipcMain.handle('notes:image',async(event,url)=>{
    trusted(event);
    if(!images)return {error:'尚未設定 profile，無法顯示圖片'};
    try{return {src:await images.load(String(url))};}catch(e){return {error:String(e?.message||e).replace(/^工具執行失敗：/,'').slice(0,160)};}
  });
  handle('notes:call',async(name,args)=>{
    validate(name,args);
    if(['createNote','editNote','addRecord','editRecord'].includes(name)){
      const target=String(args.noteId||args.parentId||args.spaceId||args.recordId||args.tableId||'').slice(0,200);
      const response=await dialog.showMessageBox(win,{type:args.mode==='replace'?'warning':'question',buttons:['取消','確認寫入'],defaultId:0,cancelId:0,title:'確認 MCP 伺服器 寫入',message:args.mode==='replace'?'以指定版本覆蓋整頁 Markdown？':'將資料寫入設定的 MCP 伺服器？',detail:'工具：'+name+'\n目標：'+target+'\n'+(args.mode==='replace'?'不會使用 force。版本不符時由伺服器拒絕。':'操作將使用目前授權的帳號。')});
      if(response.response!==1)throw new Error('已取消寫入');
    }
    const mapped=mapAction(profile,name,args);const result=await mcp.call(mapped.name,mapped.args);
    if(result.data===null)result.data=parseText(name,result.text);
    return result;
  });
  await win.loadFile(join(__dirname,'..','renderer-dist','index.html'));
  Menu.setApplicationMenu(Menu.buildFromTemplate([{label:'MCP Notes',submenu:[{role:'about'},{type:'separator'},{role:'quit'}]},{label:'編輯',submenu:[{role:'undo'},{role:'redo'},{type:'separator'},{role:'cut'},{role:'copy'},{role:'paste'},{role:'selectAll'}]},{label:'視窗',submenu:[{role:'minimize'},{role:'close'}]}]));
  globalShortcut.register('Alt+Shift+N',()=>{if(!win||win.isDestroyed())return;win.show();win.focus();win.webContents.send('notes:quick');});
}
app.whenReady().then(start);
app.on('window-all-closed',()=>app.quit());
app.on('will-quit',()=>globalShortcut.unregisterAll());
