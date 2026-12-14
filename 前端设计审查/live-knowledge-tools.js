import { confirmDialog } from './live-ui.js';
import { action, field, form, h, heading, input, item, link, list, notice, panel, path, result, select, textarea } from './live-ui.js';

export function customerScopeField(products, scope = null) {
  const prior = scope?.productId && !products.some(product => product.id === scope.productId)
    ? [[scope.productId, '原关联商品（已移除）']] : [];
  return field('适用商品 · 客服与创作', select('customerScope', [
    ['', '不供客服引用 · 按库用途供创作'], ['general', '通用 · 不限制商品'],
    ...prior, ...products.map(product => [product.id, product.sku + ' · ' + product.name]),
  ], scope?.general ? 'general' : scope?.productId ?? ''));
}

export function readCustomerScope(value) {
  return value === 'general' ? { general: true } : value ? { productId: value } : null;
}

export async function categoryPage(ctx, id, prefix = 'resources') {
  const endpoint = '/v1/knowledge/bases/' + path(id) + '/categories';
  const categories = await ctx.all(endpoint);
  ctx.html(heading('知识库分类') + link('返回知识库', prefix + '/' + path(id)) + panel('已有分类',
    list(categories, c => item(c.name, '', link('查看资料', prefix + '/' + path(id) + '/category/' + path(c.id)) +
      (ctx.manager ? action('删除空分类', 'remove-category', c.id) : '')))) +
    (ctx.manager ? panel('新增分类', form('add-category', field('分类名称', input('name','required maxlength="100"')), '新增')) +
      (categories.length ? panel('重命名分类', form('rename-category', field('分类', select('id', categories.map(c=>[c.id,c.name]))) +
        field('新名称', input('name','required maxlength="100"')), '更新分类和文档标签')) : '') : ''));
  if (!ctx.manager) return;
  ctx.submit('add-category', async data => { await ctx.api(endpoint, { method:'POST', body:{ name:data.get('name') } }); ctx.reload(); });
  ctx.submit('rename-category', async data => { await ctx.api(endpoint + '/' + path(data.get('id')), { method:'PATCH', body:{ name:data.get('name') } }); ctx.reload(); });
  ctx.click('remove-category', async value => {
    if (await confirmDialog('确认操作', '删除这个空分类？')) { await ctx.api(endpoint + '/' + path(value), { method:'DELETE' }); ctx.reload(); }
  });
}

export async function categoryDocs(ctx, id, categoryId, prefix = 'resources') {
  const base = '/v1/knowledge/bases/' + path(id);
  const category = (await ctx.all(base + '/categories')).find(c => c.id === categoryId);
  if (!category) throw new Error('这个分类已不存在。');
  const docs = await ctx.all(base + '/documents?category=' + path(category.name));
  ctx.html(heading(category.name) + link('返回分类', prefix + '/' + path(id) + '/categories') +
    panel('分类资料', list(docs, d => item(d.name, d.category, link('阅读', prefix + '/' + path(id) + '/' + d.id)), '此分类暂无文档。')));
}

export async function knowledgeDocument(ctx, id, documentId, prefix = 'resources') {
  const url = '/v1/knowledge/bases/' + path(id) + '/documents/' + path(documentId);
  const [doc,products,bases]=await Promise.all([ctx.api(url),ctx.manager?ctx.all('/v1/studio/products'):[],ctx.manager?ctx.all('/v1/knowledge/bases'):[]]);
  const review=bases.find(b=>b.id===id)?.reviewRequired;
  const status={pending:'待审核',draft:'草稿',published:'已发布',archived:'已归档'};
  const expiry=doc.expiresAt?new Date(doc.expiresAt):null;
  const local=expiry?new Date(+expiry-expiry.getTimezoneOffset()*60000).toISOString().slice(0,16):'';
  const controls=ctx.manager?panel('版本与发布',
    notice('草稿、待审核和归档文档暂停引用。企业送审稿由另一位管理员审核。')+
    '<div class="live-row">'+(doc.publication!=='published'&&(!review||doc.publication==='pending')?action(doc.publication==='pending'?'审核通过并发布':'发布','publish-doc','published'):'')+
    (doc.publication==='draft'?action('提交审核','publish-doc','pending'):'')+
    (doc.publication==='pending'?action('退回草稿','publish-doc','draft'):'')+
    (doc.publication!=='archived'?action('归档','publish-doc','archived'):'')+
    action('历史版本','versions-doc')+'</div><div data-versions></div>'):'';
  ctx.html(heading(doc.name,[doc.category,'v'+doc.revision,expiry&&+expiry<=Date.now()?'已过期':status[doc.publication],expiry?'有效期至 '+expiry.toLocaleString():'长期有效',doc.reviewedBy?'已审核':''].filter(Boolean).join(' · ')) + link('返回知识库', prefix + '/' + path(id)) + panel('文档内容', result(doc.content)) + controls +
    (ctx.manager ? '<details class="card live-panel live-fold"><summary>编辑文档</summary>' +
      form('edit-document', field('名称', input('name', 'required maxlength="200" value="' + h(doc.name) + '"')) +
        field('分类', input('category', 'maxlength="100" value="' + h(doc.category) + '"')) +
        customerScopeField(products, doc.customerScope) + field('到期时间',input('expiry','type="datetime-local" value="'+h(local)+'"'))+
        field('保存方式',select('publication',[['draft','保存为草稿 · 暂停引用'],['pending','提交审核'],...(review?[]:[['published','直接发布']])],review?'pending':doc.publication==='published'&&!doc.reviewedBy?'published':'draft'))+
        field('正文', textarea('content','required maxlength="200000"',doc.content)), '保存并更新检索内容') + '</details>' : ''));
  if(!ctx.manager)return;
  const revise=async body=>{
    try{await ctx.api(url,{method:'PATCH',body:{...body,revision:doc.revision}});}
    catch(error){if(error.code==='KNOWLEDGE_STALE')throw new Error('已有人更新此文档，请复制当前改动并刷新后再编辑。');throw error;}
    ctx.reload();
  };
  ctx.click('publish-doc',publication=>revise({publication}));
  ctx.click('versions-doc',async()=>{
    const versions=await ctx.all(url+'/versions');
    if(!ctx.active())return;
    const box=document.querySelector('[data-versions]');
    box.innerHTML=list(versions,v=>item('v'+v.revision+' · '+v.name,status[v.publication]+' · '+new Date(v.updatedAt).toLocaleString(),action('查看','inspect-document',v.revision)),'还没有历史版本。')+'<div data-previous></div>';
    ctx.click('inspect-document',async n=>{
      const old=(await ctx.api(url+'/versions?revision='+Number(n))).items[0];
      if(!old||!ctx.active())return;
      box.querySelector('[data-previous]').innerHTML=panel('版本 '+n,result(old.content)+action('恢复为草稿','restore-doc',n));
      ctx.click('restore-doc',async id=>{if(await confirmDialog('恢复历史版本','当前内容会存入历史版本，恢复稿需重新发布。'))await revise({restoreRevision:Number(id)});});
    });
  });
  ctx.submit('edit-document', async data => {
    const body = Object.fromEntries(data);
    const currentScope = doc.customerScope?.general ? 'general' : doc.customerScope?.productId ?? '';
    if (body.customerScope === currentScope) delete body.customerScope;
    else body.customerScope = readCustomerScope(body.customerScope);
    body.expiresAt=body.expiry?new Date(body.expiry).toISOString():null;
    delete body.expiry;
    await revise(body);
  });
}

export async function webSearch(ctx) {
  const url = '/v1/search/web';
  const { available } = await ctx.api(url);
  ctx.html(heading('联网检索') + link('返回知识库', 'resources') + panel('搜索公开网页', available
    ? form('web-search', field('关键词', input('query', 'required maxlength="400"')), '搜索') + '<div data-web-results aria-live="polite"></div>'
    : notice('当前环境未接入搜索服务。可返回知识库检索工作区文档。')));
  if (!available) return;
  ctx.submit('web-search', async data => {
    const target = document.querySelector('[data-web-results]');
    target.textContent = '正在检索…';
    try {
      const {items} = await ctx.api(url, { method:'POST', body:{ query:data.get('query'), limit:8 } });
      if (ctx.active()) target.innerHTML = list(items, r => item(r.title, r.excerpt,
        '<a class="smallbtn" rel="noopener noreferrer" target="_blank" href="' + h(r.url) + '">打开来源</a>'), '没有找到结果。');
    } catch (error) { if (ctx.active()) target.textContent = '搜索未完成，可以重新搜索。'; throw error; }
  });
}
