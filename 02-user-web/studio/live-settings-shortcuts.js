import { action, field, h, input } from './live-ui.js';
import { settingsScope } from './live-settings-directory.js';

const commands=[['find','查找功能','Ctrl / ⌘ + K'],['settings','打开设置','Ctrl / ⌘ + ,']];
function storageKey(ctx){return 'fai.shortcuts:'+ctx?.account?.id+':'+ctx?.workspace?.id;}
function removed(ctx) {
  try {const keys=JSON.parse(localStorage.getItem(storageKey(ctx)));return Array.isArray(keys)?keys:[];}catch{return [];}
}
export function shortcutEnabled(ctx,id){return !removed(ctx).includes(id);}
export function shortcutPanel(){
  return '<div class="settings-shortcut-tools">'+field('搜索快捷键',input('shortcutQuery','type="search" placeholder="命令或组合键"'))+
    '<div class="live-row">'+action('清除搜索','shortcut-clear')+action('全部恢复','shortcut-restore')+
    '</div></div><div data-shortcut-list></div>';
}
export function bindShortcuts(ctx){
  const scope=settingsScope();
  const query=scope.querySelector('[name=shortcutQuery]'),host=scope.querySelector('[data-shortcut-list]');
  const draw=()=>{
    const filtered=commands.filter(([,label,keys])=>(label+' '+keys).toLowerCase().includes(query.value.trim().toLowerCase()));
    host.innerHTML=filtered.length?'<table class="settings-table"><thead><tr><th>命令</th><th>按键绑定</th><th>操作</th></tr></thead><tbody>'+
      filtered.map(([id,label,keys])=>'<tr><td>'+label+'</td><td>'+(shortcutEnabled(ctx,id)?'<kbd>'+h(keys)+'</kbd>':'未绑定')+'</td><td>'+
        action(shortcutEnabled(ctx,id)?'移除绑定':'恢复绑定','shortcut-toggle',id)+'</td></tr>').join('')+'</tbody></table>':'<p role="status">没有匹配的快捷键</p>';
  };
  query.addEventListener('input',draw);
  host.addEventListener('click',e=>{
    const key=e.target.closest('[data-shortcut-toggle]')?.dataset.shortcutToggle;
    if(!key)return;
    const current=removed(ctx),next=current.includes(key)?current.filter(k=>k!==key):[...current,key];
    try {localStorage.setItem(storageKey(ctx),JSON.stringify(next));draw();}catch{ctx.notify('本设备无法保存快捷键。','error');}
  });
  ctx.click('shortcut-clear',()=>{query.value='';draw();query.focus();});
  ctx.click('shortcut-restore',()=>{localStorage.removeItem(storageKey(ctx));draw();});
  draw();
}
