import { bindCaptcha, authError } from './studio-auth-challenges.js';
import { resolveApiUrl } from './studio-session.js';
import { h, date, path } from './live-ui.js';

const root = document.querySelector('main');
const login = root.querySelector('[data-login]');
const work = root.querySelector('[data-workspace]');
const form = login.querySelector('form');
const status = root.querySelector('[data-status]');
const content = work.querySelector('[data-content]');
const select = work.querySelector('select');
const tabs = {tasks:['任务','/v1/tasks'],groups:['分组','/v1/projects'],chats:['会话','/v1/agent/conversations'],assets:['产物','/v1/assets/generated']};
const states = {queued:'排队中',running:'运行中',succeeded:'已完成',failed:'失败',cancelled:'已取消'};
const size = 25;
let token = '';
let current = 'tasks', offset = 0, group = '';
let loading, captchaController, preview;

async function request(url,options={}) {
  const target = new URL(resolveApiUrl(url),location.href);
  if (target.protocol !== 'https:' && !['localhost','127.0.0.1','[::1]'].includes(target.hostname)) throw Error('移动连接需要使用 HTTPS 服务地址。');
  const headers = {};
  if (token) headers.authorization = 'Bearer '+token;
  if (options.workspace) headers['x-workspace-id'] = select.value;
  if (options.body) headers['content-type'] = 'application/json';
  const response = await fetch(target,{method:options.method ?? 'GET',headers,credentials:'omit',referrerPolicy:'no-referrer',
    redirect:'error',signal:options.signal,body:options.body && JSON.stringify(options.body)});
  if (!response.ok) {
    const failure = (await response.json().catch(()=>({}))).error ?? {};
    if (token && (response.status===401 || failure.code==='MOBILE_ACCESS_DISABLED')) reset();
    throw Object.assign(Error(failure.message ?? '请求失败，请重试。'),failure,{status:response.status});
  }
  return response.status===204?null:options.raw?response:response.json();
}

function clearPreview() {
  if(preview) URL.revokeObjectURL(preview);
  preview = null;
}

function reset() {
  loading?.abort();
  captchaController?.abort();
  clearPreview();
  token = ''; group = ''; current = 'tasks'; offset = 0;
  work.hidden = true; login.hidden = false; content.replaceChildren(); select.replaceChildren(); form.reset();
  captchaController = new AbortController();
  const captcha = bindCaptcha(form,request,captchaController.signal);
  form.onsubmit = async event => {
    event.preventDefault();
    if(form.dataset.pending || !captcha.id()) return;
    form.dataset.pending = 'true';
    const button = form.querySelector('[type=submit]');
    button.disabled = true; status.textContent = '正在连接…';
    try {
      const identity = await request('/v1/auth/login',{method:'POST',body:{identifier:form.elements.identifier.value.trim(),
        password:form.elements.password.value,captchaId:captcha.id(),captchaAnswer:form.elements.captchaAnswer.value,mobile:true}});
      if (!identity.token?.startsWith('mobile_') || !identity.workspaces.length) throw Error('无法建立只读移动会话。');
      token = identity.token; form.reset(); captchaController.abort();
      select.replaceChildren(...identity.workspaces.map(w=>new Option(w.name,w.id)));
      login.hidden = true; work.hidden = false; status.textContent = '';
      await show();
    } catch (error) {
      status.textContent = authError(error,'login');
      if (!token) await captcha.refresh();
    } finally {delete form.dataset.pending;}
  };
}

function button(label,key,value='') {
  return '<button type="button" data-'+key+'="'+h(value)+'">'+h(label)+'</button>';
}

function record(item) {
  const title = item.title || item.name || item.capabilityId || '未命名会话';
  let controls = '';
  if(current==='assets') {
    if(item.assetId) controls = button('查看产物','file',item.assetId);
    else if (/^https:\/\//i.test(item.url ?? '')) controls = '<a href="'+h(item.url)+'" target="_blank" rel="noopener noreferrer">查看供应商产物</a>';
  } else controls = button(current==='groups'?'查看组内任务':'查看详情','detail',item.id);
  return '<article><strong>'+h(title)+'</strong><small>'+h([states[item.state],date(item.updatedAt ?? item.createdAt)].filter(Boolean).join(' · '))+
    '</small>'+controls+'</article>';
}

async function render(fn) {
  loading?.abort(); clearPreview();
  loading = new AbortController();
  const {signal} = loading;
  content.textContent = '正在读取…'; status.textContent = '';
  try {
    const html = await fn((url,opts={})=>request(url,{...opts,workspace:true,signal}));
    if (!signal.aborted) content.innerHTML = html;
  } catch (error) {
    if (error.name==='AbortError') return;
    if (!signal.aborted) content.innerHTML = button('重新读取','refresh');
    if (!signal.aborted || !token) status.textContent = error.message;
  }
}

function show() {
  work.querySelector('nav').innerHTML = Object.entries(tabs).map(([key,[label]])=>'<button type="button" data-tab="'+key+
    '" aria-pressed="'+(key===current)+'">'+label+'</button>').join('');
  const query = new URLSearchParams({limit:size+1,offset});
  if (current==='tasks' && group) query.set('groupProjectId',group);
  return render(async get=>{
    const {items} = await get(tabs[current][1]+'?'+query);
    return (group?button('退出分组筛选','ungroup'):'')+(items.slice(0,size).map(record).join('')||'<p>暂无'+tabs[current][0]+'。</p>')+
      '<div class="mobile-tools">'+(offset?button('上一页','prev'):'')+
      (offset+size<=1000000&&items.length>size?button('下一页','next'):'')+button('刷新','refresh')+'</div>';
  });
}

function detail(id,before) {
  if (current==='groups') {group=id; offset=0; current='tasks'; return show();}
  return render(async get=>{
    const data = await get(tabs[current][1]+'/'+path(id)+(before?'?before='+path(before):''));
    const text = value => typeof value==='string'?value:JSON.stringify(value,null,2);
    if (current==='chats') return button('返回会话','refresh')+'<h2>'+h(data.conversation.title||'未命名会话')+'</h2>'+
      (data.items[0]?.sequence>1?button('更早消息','before',id+'/'+data.items[0].sequence):'')+
      (data.items.map(m=>'<article><strong>'+h(({user:'我',assistant:'助理',tool:'工具'})[m.role])+'</strong><pre>'+
        h(text(m.content.text ?? m.content.content ?? m.content))+'</pre></article>').join('')||'<p>暂无消息。</p>');
    return button('返回任务','refresh')+'<h2>'+h(data.title||data.capabilityId)+'</h2><p>'+h(states[data.state])+' · '+h(date(data.updatedAt))+'</p>'+
      (data.errorCode?'<p>'+h(data.errorCode)+'</p>':'')+(data.result?'<pre>'+h(text(data.result))+'</pre>':'');
  });
}

work.onclick = async event => {
  const el = event.target.closest('button');
  if (!el || !work.contains(el)) return;
  const d = el.dataset;
  if ('disconnect' in d) {
    el.disabled = true;
    try {await request('/v1/auth/logout',{method:'POST'});reset();status.textContent='连接已断开。';}
    catch(error){status.textContent=error.message;} finally {el.disabled=false;}
  } else if ('tab' in d) {current=d.tab;offset=0;group='';await show();}
  else if ('detail' in d) await detail(d.detail);
  else if ('before' in d) await detail(...d.before.split('/'));
  else if ('file' in d) await render(async get=>{
    const response=await get('/v1/assets/'+path(d.file)+'/content',{raw:true});
    const blob=await response.blob();
    if (!['image/png','image/jpeg','video/mp4'].includes(blob.type)) throw Error('此产物无法预览。');
    preview=URL.createObjectURL(blob);
    return button('返回产物','refresh')+(blob.type==='video/mp4'?'<video controls playsinline src="'+h(preview)+'"></video>':'<img alt="生成的产物" src="'+h(preview)+'">');
  });
  else {
    if ('prev' in d) offset=Math.max(0,offset-size);
    if ('next' in d) offset+=size;
    if ('ungroup' in d) {group='';offset=0;}
    await show();
  }
};
select.onchange=()=>{offset=0;group='';void show();};
reset();
