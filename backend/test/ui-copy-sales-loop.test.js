import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmationButton, createStudioFixture } from '../test-support/ui-actions.js';

const copy='/v1/copywriting';
const cs='/v1/customer-service';

test('workbench buttons carry a buyer concern through an offline variant, draft and performance report',
  {skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:120000},async t=>{
    const {page,open,api,act,read}=await createStudioFixture(t,{credits:0});
    const product=await api('POST','/v1/studio/products',{name:'合成陶杯',sku:'UI-SALES-FIXTURE'});
    const form=name=>page.locator('[data-form="'+name+'"]');
    const button=(section,name)=>section.getByRole('button',{name,exact:true});
    try {await open('customer','#scene-customer-inbox-tab');}
    catch (error) {
      t.diagnostic(await page.locator('#main').innerText());
      throw error;
    }
    await act('打开新建客服会话',page.locator('.inbox-add'));
    const create=form('new-conversation');
    await create.locator('[name=subject]').fill('合成咖啡杯接待');
    await create.locator('[name=routingMode]').selectOption('scenes');
    await create.locator('[name=productId]').selectOption(product.id);
    const conversation=await (await act('创建场景客服会话',button(create,'创建会话'),
      {method:'POST',path:cs+'/conversations',status:201})).json();
    const thread=cs+'/conversations/'+conversation.id;
    const composer=page.locator('[data-chat-send]');
    await composer.locator('[name=content]').fill('杯子会掉色吗？');
    await act('首句提交给人工',button(composer,'发送客户消息'),{method:'POST',path:thread+'/messages',status:201});
    await page.getByText('转人工 · 首句人工',{exact:true}).waitFor();
    await act('恢复场景接待','[data-scene-resume]',{method:'POST',path:thread+'/scene-state'});
    await composer.locator('[name=content]').fill('几天到');
    await act('请求低风险场景自动回复',button(composer,'发送客户消息'),{method:'POST',path:thread+'/messages',status:201});
    const firstReply=page.locator('[data-scene-withdraw]');
    await firstReply.waitFor();
    const messageId=await firstReply.getAttribute('data-scene-withdraw');
    await act('撤回客服自动回复',firstReply,{method:'POST',path:thread+'/scene-decisions/'+messageId+'/feedback'});
    await page.getByText('这条自动回复已撤回。',{exact:true}).waitFor();

    await act('打开客服场景与质检','#scene-customer-scenes-tab');
    const voc=form('scene-voc');
    await voc.locator('[name=productId]').selectOption(product.id);
    await act('按商品查看顾客反馈',button(voc,'查询顾客反馈'),{method:'GET',path:cs+'/voc'});
    await page.locator('[data-scene-voc-result]').getByText('质量 · 掉色',{exact:true}).waitFor();

    await open('copy-review/sales',form('sales-copy'));
    await form('sales-copy').locator('[name=productId]').selectOption(product.id);
    await form('sales-copy').locator('[name=kind]').selectOption('detail');
    const batch=await (await act('生成吸收顾客疑虑的文案',button(form('sales-copy'),'生成多版本'),
      {method:'POST',path:copy+'/generate'})).json();
    assert.ok(batch.variants.length>=3);
    assert.deepEqual(batch.concerns,[{tag:'掉色',hits:1}]);
    const results=page.locator('[data-sales-results]');
    const ready=results.locator('.live-item').first();
    await ready.getByText(/针对「掉色」/).waitFor();
    const variant=batch.variants[0];
    await act('保存商品文案草稿',button(ready,'保存为草稿'),{method:'POST',path:copy+'/variants/'+variant.id+'/draft'});
    await ready.getByRole('link',{name:'打开已保存的文案',exact:true}).waitFor();
    assert.equal((await read(copy+'/drafts/'+variant.id)).content,variant.text);
    const confirm=await confirmationButton(page,button(ready,'登记已发布'),'确认已发布');
    await act('确认登记文案已发布',confirm,{method:'POST',path:copy+'/variants/'+variant.id+'/mark-published'});
    const report=page.locator('[data-sales-report]');
    await report.locator('details > summary').first().click();
    const feedback=form('sales-feedback-'+variant.id);
    await feedback.locator('..').locator('summary').click();
    await feedback.locator('[name=impressions]').fill('1000');
    await feedback.locator('[name=clicks]').fill('37');
    await feedback.locator('[name=orders]').fill('4');
    const outcome=await (await act('录入表现并归因',button(feedback,'保存表现'),{method:'POST',path:copy+'/feedback'})).json();
    assert.deepEqual(outcome,{ok:true,ctr:0.037,cvr:4/37,isWin:true});
  });
