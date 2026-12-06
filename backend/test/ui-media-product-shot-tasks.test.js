import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import { GeneratedFile } from '../src/model-file.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

const ffmpeg = process.env.FAI_TEST_FFMPEG_PATH;
const exec = promisify(execFile);
test('a studio user approves each model task, applies its archived result and saves both assets on the original shot', {
  skip: !(process.env.FAI_TEST_PLAYWRIGHT_PATH && ffmpeg), timeout: 150000,
}, async t => {
  const tracks = [
    { id:'fixture-frame', kind:'video', protocol:'ark-video', capability:'video.from-image', mime:'video/mp4',
      args:['-i','color=c=green:s=96x96','-t','0.5','-c:v','libx264','-movflags','frag_keyframe+empty_moov','-f','mp4'] },
    { id:'fixture-voice', kind:'speech', protocol:'openai-speech', capability:'model.speech', mime:'audio/mpeg',
      args:['-i','sine=frequency=440','-t','0.4','-c:a','libmp3lame','-f','mp3'] },
  ];
  const calls = [];
  const {page,open,read,act} = await createStudioFixture(t, { configureProviders(providers) {
    for (const track of tracks) providers.set('model:' + track.id,{
      signature:track.id,info:{id:track.id,model:track.id,kind:track.kind,protocol:track.protocol,streamText:false,capabilities:[track.capability]},
      supports:c => c.id === track.capability,
      async run(_task,payload) {
        calls.push(payload);
        const {stdout} = await exec(ffmpeg,['-nostdin','-v','error','-f','lavfi',...track.args,'pipe:1'],{encoding:'buffer',windowsHide:true});
        return new GeneratedFile(stdout,track.mime);
      },
    });
  }});
  await open('desk/video','[data-product-video]');
  await page.locator('[data-pv-action=example]').click();
  await page.getByRole('dialog').getByRole('button',{name:'上传并载入'}).click();
  await page.locator('[data-pv-step="4"]').click();
  const results = [];
  for (const [i,title] of ['镜头视频','镜头配音'].entries()) {
    const scope = page.locator('[data-pv-shot-models] fieldset').filter({has:page.locator('legend',{hasText:title})});
    if (i === 1) {
      await page.route('**/v1/tasks', route => route.fulfill({status:422,contentType:'application/json',
        body:JSON.stringify({error:{code:'INVALID_INPUT',message:'测试不支持的音色'}})}),{times:1});
      await scope.locator('[data-create]').click();
      await act('供应商配置校验拒绝',page.getByRole('dialog').getByRole('button',{name:'确认生成'}),
        {method:'POST',path:'/v1/tasks',status:422});
      await scope.locator('[data-voice]').fill('fixture-corrected');
    }
    try { await scope.locator('[data-create]').waitFor({timeout:10000}); }
    catch (error) { t.diagnostic(await page.locator('[data-product-video]').innerText()); throw error; }
    await scope.locator('[data-create]').click();
    const response = await act('确认' + title,page.getByRole('dialog').getByRole('button',{name:'确认生成'}),
      {method:'POST',path:'/v1/tasks',status:202});
    const {id} = await response.json();
    let task;
    for (let n=0;n<100;n++) {
      task = await read('/v1/tasks/' + id);
      if (!['queued','running'].includes(task.state)) break;
      await new Promise(resolve => setTimeout(resolve,200));
    }
    assert.equal(task.state,'succeeded',task.errorCode);
    const asset = await read('/v1/assets/' + task.result.assetId);
    assert.equal(asset.mediaType,tracks[i].mime); results.push(asset.id);
    await scope.locator('[data-status]').click();
    await scope.locator('[data-apply]').click();
  }
  const reply = await act('保存已应用模型结果的分镜',page.locator('[data-pv-action=save]'),
    {method:'PUT',path:/^\/v1\/media\/product-storyboards\/[^/]+$/,status:200});
  const board = (await reply.json()).storyboard;
  assert.equal(board.shots[0].videoAssetId,results[0]);
  assert.equal(board.shots[0].audioAssetId,results[1]);
  assert.equal(calls.length,2);
  assert.equal(calls[0].assets.length,1);
  assert.ok(calls[0].parameters.prompt.includes(board.shots[0].visual));
  assert.equal(calls[1].parameters.input,board.shots[0].vo);
});
