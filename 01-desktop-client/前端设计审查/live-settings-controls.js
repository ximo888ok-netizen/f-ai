import { h, input } from './live-ui.js';

export function settingRow(name,title,control,description='',wide=false) {
  const id='setting-'+name;
  const attrs=' id="'+id+'"'+(description?' aria-describedby="'+id+'-help"':'');
  return '<div class="settings-row'+(wide?' settings-row-wide':'')+'"><div class="settings-row-copy"><label for="'+id+'">'+h(title)+'</label>'+
    (description?'<p id="'+id+'-help">'+h(description)+'</p>':'')+'</div>'+
    control.replace(' name=',attrs+' name=')+'</div>';
}
export const checkbox=(name,title,value,description='')=>settingRow(name,title,
  input(name,'type="checkbox" '+(value?'checked':'')),description);
export function group(title,rows){
  return '<section class="settings-group card live-panel"><h2>'+h(title)+'</h2>'+rows+'</section>';
}
export const statusRow=(title,detail,control='')=>'<div class="settings-row"><div class="settings-row-copy"><strong>'+h(title)+'</strong><p>'+h(detail)+'</p></div>'+control+'</div>';
export function actionPanel(title,control,description='',body=''){
  return '<section class="card live-panel"><div class="settings-panel-head"><div><h2>'+h(title)+'</h2>'+
    (description?'<p class="live-muted">'+h(description)+'</p>':'')+'</div>'+control+'</div>'+body+'</section>';
}
export function bindImmediatePreferences(ctx,names) {
  for(const name of names)ctx.on('[name="'+name+'"]','change',async control=>{
    const toggle=control.type==='checkbox';
    const value=toggle?control.checked:control.value.trim();
    control.disabled=true;
    try {
      await ctx.api('/v1/settings',{method:'PATCH',body:{[name]:value}});
      if(toggle)control.defaultChecked=value;
      else if(control.tagName==='SELECT')for(const option of control.options)option.defaultSelected=option.value===value;
      else control.value=control.defaultValue=value;
      if(ctx.active())ctx.notify('已保存。');
    }catch(error){
      if(toggle)control.checked=control.defaultChecked;
      else if(control.tagName==='SELECT')control.value=[...control.options].find(o=>o.defaultSelected)?.value??control.options[0].value;
      else control.value=control.defaultValue;
      throw error;
    }finally{control.disabled=false;}
  });
}
