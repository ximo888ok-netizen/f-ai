import { h } from './live-ui.js';

export const categories=[
  ['general','通用','字号 存储 工作区 通知 隐私'],
  ['profile','个人主页','昵称 账号 身份 关联 退出'],
  ['credits','套餐与积分','余额 额度 消耗 流水 明细'],
  ['appearance','外观','材质 主题 浅色 深色'],
  ['shortcuts','快捷键','绑定 命令 键盘'],
  ['personalization','个性化','称呼 风格 指令 推荐'],
  ['memory','记忆与进化','个人记忆 对话同步 技能'],
  ['agent','智能体','工具 权限 专家 模型'],
  ['models','模型','API 供应商 密钥 测试'],
  ['assistant','助理','连接 微信 飞书 会话'],
  ['devices','设备连接','远程 工作区 同步'],
  ['conversation','对话流','欢迎语 文件修改 排队 详细'],
  ['import','数据导入','本地 文件 电脑 Markdown'],
  ['data','数据管理','文件 分享 应用 归档'],
  ['apps','应用管理','插件 第三方 连接器'],
  ['security','安全中心','文件 诊断 目录 权限 审计'],
  ['about','关于','版本 更新 帮助'],
  ['help','获取帮助','意见反馈 图片 日志 诊断'],
];

export function settingsFrame(key,content) {
  if(!document.querySelector('link[data-settings-style]')){
    const css=document.createElement('link');
    css.rel='stylesheet';css.href='/studio/live-settings.css';css.dataset.settingsStyle='';document.head.append(css);
  }
  return '<div class="settings-shell"><aside class="settings-rail card"><h1>设置</h1>'+
    '<input type="search" data-settings-search aria-label="搜索设置" placeholder="搜索设置">'+
    '<nav aria-label="设置目录">'+categories.map(([id,title,keywords])=>'<a href="#settings/'+id+'" data-keywords="'+h(title+' '+keywords)+'"'+
      (id===key?' aria-current="page"':'')+'>'+h(title)+'</a>').join('')+'</nav><p data-settings-empty hidden role="status">没有匹配的设置</p></aside>'+
    '<section class="settings-detail" aria-label="'+h(categories.find(([id])=>id===key)?.[1]??'设置详情')+'">'+content+'</section></div>';
}

export function bindDirectory() {
  const input=document.querySelector('[data-settings-search]');
  const entries=[...input.parentElement.querySelectorAll('nav a')];
  input.addEventListener('input',()=>{
    const term=input.value.trim().toLowerCase();
    entries.forEach(a=>{a.hidden=!a.dataset.keywords.toLowerCase().includes(term);});
    input.parentElement.querySelector('[data-settings-empty]').hidden=entries.some(a=>!a.hidden);
  });
  input.addEventListener('keydown',event=>{
    if(event.key==='Enter'&&!event.isComposing)entries.find(a=>!a.hidden)?.click();
  });
}
