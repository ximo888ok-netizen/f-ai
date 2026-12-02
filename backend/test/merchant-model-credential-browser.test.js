import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('credential dialog reconciles lost responses, clears secrets and permits only an explicit retry at the same revision',
  {skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:120000},async t => {
    const previous=process.env.FAI_MERCHANT_MODEL_KEY;
    process.env.FAI_MERCHANT_MODEL_KEY=randomBytes(32).toString('base64');
    t.after(()=>{ if (previous === undefined) delete process.env.FAI_MERCHANT_MODEL_KEY; else process.env.FAI_MERCHANT_MODEL_KEY=previous; });
    const {page,api,open}=await createStudioFixture(t);
    const newKey=randomBytes(24).toString('hex');
    const endpoint='/v1/merchant/models/writer/credentials';
    await api('POST','/v1/merchant/models',{id:'writer',name:'Fixture Writer',protocol:'chat-completions',model:'fixture',
      baseUrl:'https://example.test/v1',apiKey:'test-key'});
    await open('/merchant#models','.admin-shell');
    const model=page.getByRole('row').filter({hasText:'Fixture Writer'});
    await model.getByRole('button',{name:'轮换凭据'}).click({timeout:5000});
    const dialog=page.getByRole('dialog',{name:'轮换模型凭据'});
    await dialog.getByText(/请先停用/).waitFor();
    await dialog.getByRole('button',{name:'关闭'}).click();
    await model.getByRole('switch').click();
    await model.getByText('已断开',{exact:true}).waitFor();
    await model.getByRole('button',{name:'轮换凭据'}).click();
    const password=dialog.getByLabel('新 API 密钥'),save=dialog.getByRole('button',{name:'保存新凭据'});
    assert.equal(await password.getAttribute('type'),'password');
    let patches=0;
    await page.route('**'+endpoint,async route => {
      patches++;
      if (patches === 2) assert.equal((await route.fetch()).status(),200);
      await route.abort(); // First request never reaches the API; second commits, but loses its response.
    });
    await password.fill(newKey);
    await save.click();
    await dialog.getByRole('alert').filter({hasText:'版本未变'}).waitFor();
    assert.equal(await password.inputValue(),'');
    assert.equal(await save.isEnabled(),true);
    const directory='**/v1/merchant/connections';
    await page.route(directory,route=>route.abort());
    await password.fill(newKey);
    await save.click();
    await dialog.getByRole('alert').filter({hasText:'无法读取'}).waitFor();
    assert.equal(await save.isDisabled(),true);
    await page.unroute(directory);
    await dialog.getByRole('button',{name:'核对当前版本'}).click();
    await dialog.getByRole('alert').filter({hasText:'版本已变更'}).waitFor();
    assert.equal(await save.isDisabled(),true);
    assert.equal(patches,2);
    await dialog.getByRole('button',{name:'关闭'}).click();
    await model.getByRole('button',{name:'轮换凭据'}).click();
    await dialog.getByText(/当前凭据版本 2/).waitFor();
    await page.unroute('**'+endpoint);
    await password.fill(newKey+'third');
    await save.click();
    await dialog.waitFor({state:'hidden'});
    const current=(await api('GET','/v1/merchant/connections')).items.find(c=>c.id==='writer');
    assert.equal(current.credentialRevision,3);
    assert.equal(current.enabled,false);
    assert.equal(current.checkState,'unverified');
    assert.equal(await page.locator('input[name=apiKey]').count(),0);
    const storage=await page.evaluate(()=>JSON.stringify(localStorage)+JSON.stringify(sessionStorage)+document.body.innerText);
    assert.ok(!storage.includes(newKey));
  });
