import { h } from './live-ui.js';
import { studioIcon } from './studio-icons.js';

const groups=[
  ['设置',[
    ['general','通用','字号 存储 工作区 通知 隐私','settings'],
    ['profile','个人主页','昵称 账号 身份 关联 退出','user'],
    ['credits','套餐与积分','余额 额度 消耗 流水 明细','wallet'],
    ['appearance','外观','材质 主题 浅色 深色','palette'],
    ['shortcuts','快捷键','绑定 命令 键盘','keyboard'],
    ['personalization','个性化','称呼 风格 指令 推荐','sparkles'],
  ]],
  ['功能',[
    ['memory','记忆与进化','个人记忆 对话同步 技能','book'],
    ['agent','智能体','工具 权限 专家 模型','cpu'],
    ['models','模型','默认模型 提示词增强 生图 视频 对话','capabilities'],
    ['assistant','助理','连接 微信 飞书 会话','service'],
    ['devices','设备连接','远程 工作区 同步','device'],
    ['conversation','对话流','欢迎语 文件修改 排队 详细','lines'],
  ]],
  ['数据与安全',[
    ['import','数据导入','本地 文件 电脑 Markdown','import'],
    ['data','数据管理','文件 分享 应用 归档','database'],
    ['apps','应用管理','插件 第三方 连接器','apps'],
    ['security','安全中心','文件 诊断 目录 权限 审计','shield'],
  ]],
  ['帮助',[
    ['about','关于','版本 更新 帮助','info'],
    ['help','获取帮助','意见反馈 图片 日志 诊断','help'],
  ]],
];
const descriptions={
  general:'管理工作区通知、对话记录及阅读字号。',
  conversation:'选择助理接收新消息和展示执行过程的方式。',
  profile:'查看登录身份，管理昵称与工作区账户。',
  personalization:'为此工作区的对话设置称呼、回复风格与长期指令。',
  memory:'管理助理可保存的记忆和本地对话记录。',
  models:'选择当前工作区的默认生成模型和提示词增强模型。',
};
let focusTarget='';

export function settingsFrame(key,content,{isSuperAdmin=false}={}) {
  if(!document.querySelector('link[data-settings-style]')){
    const css=document.createElement('link');
    css.rel='stylesheet';css.href='/studio/live-settings.css';css.dataset.settingsStyle='';document.head.append(css);
  }
  const allowModels = Boolean(isSuperAdmin || window.__FAI_CLOUD_CATALOG__?.isSuperAdmin);
  const visibleGroups = groups.map(([group,pages])=>[group,pages.filter(([id])=>allowModels || id!=='models')]).filter(([,pages])=>pages.length);
  const activeGroup=groups.find(([,pages])=>pages.some(([id])=>id===key));
  const title=activeGroup?activeGroup[1].find(([id])=>id===key)[1]:'设置';
  const nav=visibleGroups.map(([group,pages],index)=>'<section class="settings-nav-group" aria-labelledby="settings-group-'+index+'">'+
    '<h3 id="settings-group-'+index+'">'+h(group)+'</h3>'+pages.map(([id,name,keywords,glyph])=>
      '<a href="#settings/'+id+'" data-keywords="'+h(group+' '+name+' '+keywords)+'"'+(id===key?' aria-current="page"':'')+'>'+
      studioIcon(glyph)+'<span>'+h(name)+'</span></a>').join('')+'</section>').join('');
  const leadingHeading='<section class="card live-panel"><h2>'+h(title)+'</h2>';
  const body=content.startsWith(leadingHeading)?'<section class="card live-panel">'+content.slice(leadingHeading.length):content;
  return '<div class="settings-shell"><aside class="settings-rail card"><div class="settings-rail-top"><h2>设置</h2>'+
    '<button class="smallbtn settings-directory-toggle" type="button" aria-expanded="false" aria-controls="settings-directory-body">'+
    studioIcon('lines')+'<span>设置目录</span></button></div><div id="settings-directory-body">'+
    '<div class="settings-search">'+studioIcon('search')+'<input type="search" data-settings-search aria-label="搜索设置" placeholder="搜索设置"></div>'+
    '<nav aria-label="设置目录">'+nav+'</nav><p data-settings-empty hidden role="status">没有匹配的设置</p></div></aside>'+
    '<section class="settings-detail" aria-labelledby="settings-page-title"><div class="settings-page-heading">'+
    '<h1 id="settings-page-title" tabindex="-1">'+h(title)+'</h1>'+
    (descriptions[key]?'<p>'+h(descriptions[key])+'</p>':'')+'</div>'+body+'</section></div>';
}

export const settingsScope = () => document.querySelector('#wbSettingsDialog[open]') ?? document;

export function bindDirectory() {
  const rail=document.querySelector('.settings-rail'), input=rail.querySelector('[data-settings-search]');
  const toggle=rail.querySelector('.settings-directory-toggle'), nav=rail.querySelector('nav');
  const entries=[...nav.querySelectorAll('a')],title=document.querySelector('#settings-page-title');
  const revealCurrent=()=>{
    const current=nav.querySelector('[aria-current=page]:not([hidden])');
    if(!current||!nav.isConnected||!nav.clientHeight)return;
    const delta=current.getBoundingClientRect().bottom-nav.getBoundingClientRect().bottom;
    if(delta>0)nav.scrollTop+=delta+6;
  };
  const setOpen=(open,focus=false)=>{
    rail.toggleAttribute('data-directory-open',open);
    toggle.setAttribute('aria-expanded',String(open));
    if(open)requestAnimationFrame(revealCurrent);
    if(focus)(open?input:toggle).focus();
  };
  const filter=()=>{
    const term=input.value.trim().toLowerCase();
    entries.forEach(a=>{a.hidden=!a.dataset.keywords.toLowerCase().includes(term);});
    nav.querySelectorAll('.settings-nav-group').forEach(group=>{group.hidden=!group.querySelector('a:not([hidden])');});
    rail.querySelector('[data-settings-empty]').hidden=entries.some(a=>!a.hidden);
    nav.scrollTop=0;
  };
  toggle.addEventListener('click',()=>setOpen(!rail.hasAttribute('data-directory-open'),true));
  input.addEventListener('input',filter);
  input.addEventListener('keydown',e=>{
    const first=entries.find(a=>!a.hidden);
    if(e.isComposing || !first)return;
    if(e.key==='Enter'){e.preventDefault();first.click();}
    if(e.key==='ArrowDown'){e.preventDefault();first.focus();}
  });
  rail.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||e.isComposing)return;
    if(input.value){input.value='';filter();input.focus();}
    else if(rail.hasAttribute('data-directory-open'))setOpen(false,true);
  });
  nav.addEventListener('click',e=>{
    const a=e.target.closest('a');
    if(!a||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    if(a.hash===location.hash){setOpen(false);title.focus();return;}
    focusTarget=a.hash;
  });
  requestAnimationFrame(revealCurrent);
  if(focusTarget===location.hash)title.focus({preventScroll:true});
  focusTarget='';
}
