import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {createCanvas} from '@napi-rs/canvas';
import {createStudioFixture} from '../test-support/ui-actions.js';

const api='/v1/media/product-storyboards';
test('product video workbench uploads authorized images, restores edits, exports and reopens its saved delivery',{
  skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:300000,
},async t=>{
  const {page,open,act,read,api:request}=await createStudioFixture(t);
  const desk=page.locator('[data-product-video]');
  const button=name=>desk.getByRole('button',{name,exact:true});
  const action=id=>desk.locator('[data-pv-action="'+id+'"]');
  const step=n=>desk.locator('[data-pv-step="'+n+'"]');
  const field=name=>desk.locator('[data-pv-stage] [name="'+name+'"]');
  const download=async (node,filename)=>{
    const [file]=await Promise.all([page.waitForEvent('download'),node.click()]);
    assert.equal(file.suggestedFilename(),filename);
    const filePath=await file.path();
    return readFile(filePath);
  };
  await open('desk/video',desk);
  assert.equal(await desk.locator('.pv-steps button').count(),5);
  assert.equal((await read('/v1/assets')).items.length,0);
  const canvas=createCanvas(80,100),g=canvas.getContext('2d');
  const files=['正面','侧面','包装'].map((name,i)=>{
    g.fillStyle=['#2b5154','#657c6c','#c9946e'][i];g.fillRect(0,0,80,100);
    return {name:name+'.png',mimeType:'image/png',buffer:canvas.toBuffer('image/png')};
  });
  await desk.locator('[data-pv-files]').setInputFiles(files);
  await field('sourceKind').selectOption('licensed');
  await field('grant').fill('合成验收凭证-03');
  await field('expires').fill('2099-12-31T23:59');
  await desk.locator('[data-pv-upload]').click();
  await desk.locator('[data-pv-role="2"]').waitFor();
  await desk.locator('[data-pv-role="2"]').selectOption('包装');
  const owned=(await read('/v1/assets')).items;
  assert.equal(owned.length,3);
  assert.ok(owned.every(a=>a.consentReference==='合成验收凭证-03'));
  await action('next').click();
  await field('title').fill('桌面收纳盒');
  await field('price').fill('59 元');
  await field('category').fill('桌面用品');
  await field('points').fill('带盖收纳\n正面标记区');
  await field('specs').fill('颜色：灰绿');
  await field('cta').fill('查看详情');
  await field('text').fill('用清晰的细节特写介绍盒盖与标签，结尾展示包装。');
  await field('audience').fill('桌面收纳用户');
  await field('dur').selectOption('10');
  await act('product.video.prepare',action('next'),{method:'POST',path:api+'/generate',status:200});
  await field('system').waitFor();
  assert.ok(await field('user').inputValue());
  await field('negative').fill('禁止主体变形与包装文字扭曲');
  await act('product.video.local-script',action('generate'),{method:'POST',path:api+'/generate',status:200});
  await field('visual').waitFor();
  const count=await desk.locator('[data-pv-shot]').count();
  assert.ok(count>=4);
  await action('add').click();
  await field('visual').fill('保留原图，用固定镜头展示包装。');
  await field('vo').fill('查看盒盖细节');
  await action('up').click();
  assert.equal(await field('visual').inputValue(),'保留原图，用固定镜头展示包装。');
  await action('remove').click();
  assert.equal(await desk.locator('[data-pv-shot]').count(),count);
  await field('subtitle').fill('盒盖细节');
  await field('dur').fill('3');
  await page.reload({waitUntil:'commit'});
  await field('subtitle').waitFor();
  assert.equal(await field('subtitle').inputValue(),'盒盖细节');
  assert.equal(await field('dur').inputValue(),'3');
  await act('product.video.check',action('next'),{method:'POST',path:api+'/check',status:200});
  await desk.locator('[data-pv-play]').waitFor();
  assert.equal(await desk.locator('.pv-checks li').count(),8);
  await button('播放').click();
  await page.waitForFunction(()=>Number(document.querySelector('[data-pv-seek]')?.value)>.15);
  await button('暂停').click();
  await desk.locator('[data-pv-segment="1"]').click();
  assert.equal(await desk.locator('[data-pv-segment="1"]').getAttribute('aria-pressed'),'true');
  const document=JSON.parse((await download(action('json'),'storyboard.json')).toString('utf8'));
  assert.equal(document.schema,'storyboard/v1');
  const spec=document.shots.findIndex(s=>s.beat==='spec');
  assert.ok(spec>=0);
  await desk.locator('[data-pv-segment="'+spec+'"]').click();
  const expectedCard='桌面收纳盒\n售价 59 元 · 品类 桌面用品\n颜色：灰绿';
  assert.equal(await desk.locator('[data-pv-card]').textContent(),expectedCard);
  assert.equal(document.shots[spec].cardText,expectedCard);
  assert.deepEqual(document.shots.map(s=>s.idx),document.shots.map((_,i)=>i+1));
  assert.equal(document.product.assets[2].role,'包装');
  assert.equal(document.prompts.negative,'禁止主体变形与包装文字扭曲');
  assert.ok((await download(action('txt'),'prompts.txt')).toString('utf8').includes(document.shots[0].visual));
  const saved=await act('product.video.save',action('save'),{method:'PUT',path:/^\/v1\/media\/product-storyboards\/[\da-f-]+$/,status:200});
  const {id}=await saved.json();
  if(process.env.FAI_TEST_FFMPEG_PATH && process.env.FAI_TEST_FFPROBE_PATH) {
    const response=await act('product.video.render',action('render'),{method:'POST',path:api+'/'+id+'/export',status:200});
    const {outputs}=await response.json();
    assert.deepEqual(outputs.map(o=>[o.ratio,o.width,o.height]),[['9:16',1080,1920],['1:1',1080,1080],['16:9',1920,1080]]);
    await desk.locator('[data-pv-watch="0"]').click();
    await page.waitForFunction(()=>document.querySelector('[data-pv-final-video]')?.videoWidth===1080);
    for(const [i,entry] of outputs.entries()){
      const bytes=await download(desk.locator('[data-pv-download="'+i+'"]'),'商品视频-'+entry.ratio.replace(':','x')+'.mp4');
      assert.equal(bytes.toString('ascii',4,8),'ftyp');
    }
    const meta=JSON.parse((await download(action('meta'),'meta.json')).toString('utf8'));
    assert.equal(meta.checks.length,6);
    assert.equal(meta.shots[spec].cardText,expectedCard);
  }
  await open('media/storyboards',page.getByRole('link',{name:'编辑商品视频'}));
  await page.getByRole('link',{name:'编辑商品视频'}).click();
  await desk.waitFor();
  await step(4).click();
  await field('subtitle').fill('分镜列表中修改的字幕');
  await open('desk/video',field('subtitle'));
  assert.equal(await field('subtitle').inputValue(),'分镜列表中修改的字幕');
  await open('media/storyboards',page.getByRole('link',{name:'新建视频分镜'}));
  await page.getByRole('link',{name:'新建视频分镜'}).click();
  await desk.locator('[data-pv-files]').waitFor();
  assert.equal(await desk.locator('.pv-assets li').count(),0);
  assert.match(await desk.locator('[data-pv-saved]').innerText(),/未命名商品视频.*尚未保存到工作区/);
  assert.equal((await read(api)).items.length,1);
  await open('desk/video/workbench/'+id,field('subtitle'));
  assert.equal(await field('subtitle').inputValue(),'分镜列表中修改的字幕');
  await step(2).click();
  await field('audience').fill('调整后的受众');
  await step(5).click();
  await desk.locator('[data-pv-stale]').waitFor();
  await action('json').click();
  assert.match(await desk.locator('[data-pv-status]').innerText(),/保留现有镜头/);
  await action('keep-shots').click();
  assert.equal(await desk.locator('[data-pv-stale]').isHidden(),true);
  await step(1).click();
  await action('import').click();
  const dialog=page.getByRole('dialog',{name:'导入商品视频分镜'});
  await dialog.locator('input[type=file]').setInputFiles({name:'storyboard.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify(document))});
  await dialog.getByRole('button',{name:'确认素材并导入'}).click();
  await field('visual').waitFor();
  assert.equal(await field('visual').inputValue(),document.shots[0].visual);
  assert.match(await desk.locator('[data-pv-saved]').innerText(),/尚未保存到工作区/);

  // A different device updates A while this device has an edited version. The first copy's
  // acknowledgement is lost after the insert, so the retry must target that same workspace UUID.
  const previous=await read(api+'/'+id);
  await request('PUT',api+'/'+id,{revision:previous.revision,storyboard:{...previous.storyboard,
    product:{...previous.storyboard.product,title:'其他设备编辑'}}});
  await open('desk/video/workbench/'+id,action('save'));
  await action('save').click();
  const confirm=page.getByRole('dialog',{name:'另存为新分镜'});
  const pattern='**/v1/media/product-storyboards/*';
  let inserted;
  await page.route(pattern,async route=>{
    if(!inserted && route.request().method()==='PUT'){
      const response=await route.fetch();
      assert.equal(response.status(),200);
      inserted=(await response.json()).id;
      return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'TEST_LOST_ACK',message:'模拟回执丢失'}})});
    }
    return route.continue();
  });
  await confirm.getByRole('button',{name:'另存',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('[data-product-video]')?.hasAttribute('aria-busy'));
  assert.ok(inserted);assert.notEqual(inserted,id);
  await page.unroute(pattern);
  await open('desk/video/workbench/'+id,action('save'));
  await act('product.video.retry-copy',action('save'),{method:'PUT',path:api+'/'+inserted,status:200});
  assert.equal((await read(api)).items.length,2);
});
