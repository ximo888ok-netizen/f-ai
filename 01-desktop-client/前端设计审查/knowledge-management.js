import { action, confirmDialog, field, form, grid, h, heading, input, item, link, list, panel, path, select } from './live-ui.js';
import { uploadDocumentForm, saveKnowledgeDocument } from './knowledge-forms.js';

export async function manageKnowledgeBase(ctx, id, prefix = 'resources') {
  const root = '/v1/knowledge/bases';
  const endpoint = root + '/' + path(id);
  const documents = endpoint + '/documents';
  const route = prefix + '/' + path(id);
  const grantsAllowed = ctx.manager && ctx.enterprise;
  const [bases, docs, members, grants, products] = await Promise.all([
    ctx.all(root), ctx.all(documents), grantsAllowed ? ctx.all('/v1/members') : [],
    grantsAllowed ? ctx.all(endpoint + '/grants') : [], ctx.manager ? ctx.all('/v1/studio/products') : [],
  ]);
  const base = bases.find(record => record.id === id);
  if (!base) throw new Error('当前工作区无法访问这个知识库。');
  const qaUrl=endpoint+'/acceptance';
  const questions=ctx.manager?(await ctx.api(qaUrl)).items:[];
  const names=new Map(docs.map(d=>[d.id,d.name]));
  const policy=base.reviewRequired?'双人审核已开启':'允许管理员直接发布';
  const reviewControls=ctx.enterprise?'<div class="live-row"><strong>'+h(policy)+'</strong>'+
    (ctx.workspace.role==='owner'?action(base.reviewRequired?'关闭双人审核':'启用双人审核','kb-policy'):'')+'</div>':'';
  const benchmark=ctx.manager?panel('检索验收',reviewControls+
    '<p class="live-muted">保存脱敏的真实问法与预期结果。每库最多 30 题，仅管理员可见。复测不扣积分，不计入业务检索统计。</p>'+
    '<form class="live-form" data-form="qa-add">'+grid(...[
      field('验收问题',input('question','required maxlength="160" placeholder="例如　收到的苹果磕坏了怎么办"')),
      field('适用商品',select('productId',[['','全部商品'],...products.map(p=>[p.id,p.sku+' · '+p.name])])),
      field('预期结果',select('target',[['empty','应当无结果'],['conflict','应当提醒规则冲突'],...docs.map(d=>[d.id,'前三条命中 · '+d.name])]))
    ].map(control=>'<div>'+control+'</div>'))+
    '<div class="live-row"><button class="primary" type="submit">保存验收题</button>'+
    (questions.length?action('运行复测 · '+questions.length+' 题','qa-run'):'')+
    '<strong data-qa-score aria-live="polite"></strong></div></form>'+
    list(questions,q=>{
      const scope=q.productId?(products.find(p=>p.id===q.productId)?.sku||'已移除商品')+' · ':'';
      const expected=q.expectation==='match'?'前三条命中《'+(names.get(q.documentId)||'已删除文档')+'》':
        q.expectation==='empty'?'应当无结果':'应当提醒冲突';
      return '<article class="live-item"><div class="live-row"><strong>'+h(q.question)+'</strong>'+
        '<span class="live-muted">'+h(scope+expected)+'</span>'+action('移除','qa-remove',q.id)+'</div>'+
        '<div class="live-row" data-qa-id="'+h(q.id)+'"><small>尚未复测</small></div></article>';
    },'可从常见售后问题开始，先保存一道题。')):'';
  if(!ctx.active())return;
  const roster = new Map(members.map(member => [member.id, member]));
  const granted = new Set(grants.map(grant => grant.accountId));
  const eligible = members.filter(member => member.role === 'member' && member.state === 'active' && !granted.has(member.id));
  const index = prefix === 'resources' ? 'resources/manage' : prefix;

  ctx.html(heading(base.name) + '<div class="live-row">' + link('返回知识库清单', index) +
    (prefix === 'resources' ? link('返回知识库', route) : '') + link('文档分类', route + '/categories') + '</div>' +
    benchmark+panel('已上传文档', list(docs, doc => item(doc.name, doc.category,
      link('阅读', route + '/' + path(doc.id)) + (ctx.manager ? action('删除', 'delete-document', doc.id) : '')))) +
    (ctx.manager ? grid(panel('添加文档', uploadDocumentForm(products,base.reviewRequired)),
      panel('库设置', form('rename-base', field('知识库名称', input('name', 'required maxlength="120" value="' + h(base.name) + '"')),
        '保存名称') + form('base-purpose', field('用途', select('purpose', [['customer','客服'],['creation','创作'],['general','通用']],base.purpose??'customer')), '更新用途') + action('删除知识库', 'delete-base')),
      ...(grantsAllowed ? [panel('文档访问授权', list(grants, grant => {
        const member = roster.get(grant.accountId);
        return item(member?.displayName ?? grant.accountId, member?.state === 'suspended' ? '成员已停用' : '已授权',
          action('撤销访问', 'remove-grant', grant.accountId));
      }, '暂无单独授权的成员。') + (eligible.length ? form('grant', field('成员', select('memberId',
        eligible.map(member => [member.id, member.displayName + ' · ' + member.email]), undefined, 'required')), '授予访问') : ''))] : [])) : ''));
  if (!ctx.manager) return;
  ctx.click('kb-policy',async()=>{
    if(!await confirmDialog('更改发布流程',base.reviewRequired?'关闭后管理员可以直接发布新内容。':'开启后由另一名管理员审核发布。请确认有第二位管理员可操作。'))return;
    await ctx.api(endpoint,{method:'PATCH',body:{reviewRequired:!base.reviewRequired}});ctx.reload();
  });
  ctx.submit('qa-add',async data=>{
    const selected=data.get('target'),matching=!['empty','conflict'].includes(selected);
    await ctx.api(qaUrl,{method:'POST',body:{question:data.get('question'),expectation:matching?'match':selected,
      ...(matching?{documentId:selected}:{}),...(data.get('productId')?{productId:data.get('productId')}:{})}});
    ctx.reload();
  });
  ctx.click('qa-remove',async id=>{
    if(!await confirmDialog('移除验收题','仅移除这条测试，不影响知识库内容。'))return;
    await ctx.api(qaUrl+'/'+path(id),{method:'DELETE'});ctx.reload();
  });
  ctx.click('qa-run',async()=>{
    const score=document.querySelector('[data-qa-score]');
    // ctx.click already locks the button until this promise settles.
    if(!score || !ctx.active())return;
    document.querySelectorAll('[data-qa-id]').forEach(el=>{el.textContent='等待结果';});
    score.textContent='正在核对本库有效文档…';
    try{
      const run=await ctx.api(qaUrl+'/run',{method:'POST',body:{}});
      if(!ctx.active())return;
      score.textContent='通过 '+run.passed+' / '+run.total+'　·　待核对 '+(run.total-run.passed);
      for(const answer of run.items){
        const box=document.querySelector('[data-qa-id="'+answer.id+'"]');
        if(!box)continue;
        box.innerHTML='<strong>'+h(answer.pass?'通过':'待核对')+'</strong> · '+h(answer.conflict?'存在冲突':answer.rank?'命中第 '+answer.rank+' 条':answer.ids.length?'已找到资料':'无命中')+
          ' · '+h(answer.method==='hybrid'?'混合检索':'关键词检索')+answer.ids.map(id=>link(names.get(id)||'查看原文',route+'/'+path(id))).join('');
      }
    }catch(e){score.textContent='本次复测未完成，请稍后重试。';
      if(ctx.active())document.querySelectorAll('[data-qa-id]').forEach(el=>{el.textContent='未完成';});
      throw e;
    }
  });
  ctx.submit('base-purpose', async data => {
    if (!await confirmDialog('更改知识库用途','更改会影响关联会话和之后生成时可使用的资料。','保存')) return;
    await ctx.api(endpoint,{method:'PATCH',body:{purpose:data.get('purpose')}}); ctx.reload();
  });
  ctx.submit('add-doc', async data => { if(await saveKnowledgeDocument(ctx, documents, data))ctx.reload(); });
  ctx.submit('rename-base', async data => {
    await ctx.api(endpoint, { method:'PATCH', body:{name:data.get('name')} });
    ctx.reload();
  });
  ctx.submit('grant', async data => {
    await ctx.api(endpoint + '/grants/' + path(data.get('memberId')), {method:'PUT'});
    ctx.reload();
  });
  ctx.click('remove-grant', async member => {
    if (!await confirmDialog('确认操作', '撤销该成员对「' + base.name + '」的访问？')) return;
    await ctx.api(endpoint + '/grants/' + path(member), {method:'DELETE'});
    ctx.reload();
  });
  ctx.click('delete-document', async doc => {
    if (!await confirmDialog('确认操作', '删除该文档及检索索引？')) return;
    await ctx.api(documents + '/' + path(doc), {method:'DELETE'});
    ctx.reload();
  });
  ctx.click('delete-base', async () => {
    if (!await confirmDialog('确认操作', '删除「' + base.name + '」及其中全部文档？')) return;
    await ctx.api(endpoint, {method:'DELETE'});
    ctx.go(prefix);
  });
}
