const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('notes',Object.freeze({
  status:()=>ipcRenderer.invoke('notes:status'),
  login:()=>ipcRenderer.invoke('notes:login'),
  logout:()=>ipcRenderer.invoke('notes:logout'),
  tools:()=>ipcRenderer.invoke('notes:tools'),
  call:(name,args)=>ipcRenderer.invoke('notes:call',name,args),
  image:url=>ipcRenderer.invoke('notes:image',url),
  onQuick:fn=>ipcRenderer.on('notes:quick',()=>fn())
}));
