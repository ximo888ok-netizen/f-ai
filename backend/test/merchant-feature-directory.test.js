import assert from 'node:assert/strict';
import test from 'node:test';
import { studioFeatureDirectory,findStudioFeature } from '../../前端设计审查/studio-feature-directory.js';
import { merchantGroups,resolveMerchantRoute } from '../../前端设计审查/merchant-navigation.js';
import { merchantRoutes,studioRoutes } from '../test-support/studio-routes.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('feature ownership and merchant navigation cover real routes and keep private data private',()=>{
  const all=studioFeatureDirectory;
  assert.equal(new Set(all.map(r=>r.id)).size,all.length);
  assert.equal(new Set(all.map(r=>r.route)).size,all.length);
  for(const route of [...studioRoutes.filter(r=>r!=='admin'),'data','image-plans']) assert.equal(findStudioFeature(route)?.route,route);
  for(const route of ['admin','models-old','unknown'])assert.equal(findStudioFeature(route),null);
  for(const route of ['inbox','assets/id','library','copy-drafts','settings','resources/memory/personal']) {
    assert.equal(findStudioFeature(route).ownership,'personal',route);
    assert.equal(findStudioFeature(route).managementRoute,null,route);
  }
  for(const f of all)if(f.managementRoute)assert.ok(merchantRoutes.includes(f.managementRoute.split('/')[0]),f.route);
  assert.equal(findStudioFeature('team').managementRoute,'members');
  assert.equal(findStudioFeature('resources/memory/enterprise').managementRoute,null);
  assert.equal(findStudioFeature('resources/web').managementRoute,null);
  assert.equal(findStudioFeature('settings/feedback').ownership,'submitted');
  assert.equal(findStudioFeature('models/voice').route,'models/voice');
  assert.equal(merchantGroups.length,7);
  assert.deepEqual([...merchantGroups.flatMap(([,ids])=>ids),'workbench'].sort(),[...merchantRoutes].sort());
  assert.equal(resolveMerchantRoute('').page,'overview');
  assert.equal(resolveMerchantRoute('#unknown').known,false);
  assert.deepEqual(resolveMerchantRoute('#draft-reviews/saved'),{page:'draft-reviews',args:['saved'],known:true});
});

test('feature lookup distinguishes policy, provisioning, access, forbidden and failed authorized reads',{
  skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:150000
}, async t=>{
  const {page,open,origin}=await createStudioFixture(t);
  const root=page.locator('#merchantContent'),search=root.locator('[data-surface-search]');
  await open('/merchant#workbench',search);
  await search.fill('快速生图');
  const row=root.locator('.governance-feature');
  assert.equal(await row.count(),1);
  assert.equal(await row.getByRole('link',{name:'快速生图'}).getAttribute('href'),'/#desk/image');
  assert.equal(await row.getByRole('link',{name:'前往管理'}).getAttribute('href'),'#features/image');
  const labels=await row.locator('dt').allTextContents();
  assert.deepEqual(labels,['企业策略','服务配置','当前账号']);
  assert.deepEqual(await row.locator('dd').allTextContents(),['企业开启','组内服务未配置','该能力不可用']);
  await search.fill('个人记忆');
  assert.equal(await row.getByRole('link',{name:'前往管理'}).count(),0);
  assert.equal(await row.locator('dt').count(),0);
  for(const [url,status] of [['/v1/merchant/features',403],['/v1/plugins',503]])await page.route(origin+url,r=>r.fulfill({
    status,json:{error:{code:status===403?'FORBIDDEN':'SERVICE_UNAVAILABLE',message:'fixture'}}
  }),{times:1});
  await page.reload();await search.fill('快速生图');
  assert.deepEqual(await row.locator('dd').allTextContents(),['无权限读取','无权限读取','读取失败，可重新读取']);
  await root.locator('[data-dir-retry]').click();
  await root.getByText('企业开启',{exact:true}).first().waitFor();
  await search.fill('快速生图');await row.getByRole('link',{name:'前往管理'}).click();
  await root.locator('details[open] [data-form="feature-image"]').waitFor();
});
