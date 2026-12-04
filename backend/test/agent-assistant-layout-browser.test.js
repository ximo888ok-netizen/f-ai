import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {createStudioFixture} from '../test-support/ui-actions.js';

test('assistant places its tools above messages and keeps the composer visible across conversation states',
  {skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:160000},async t=>{
    const {page,open}=await createStudioFixture(t);
    const output=process.env.FAI_ASSISTANT_SCREENSHOTS;
    const sizes={desktop:{width:1440,height:900},mobile:{width:390,height:844}};
    async function capture(name){
      await page.evaluate(()=>document.fonts.ready);
      if(!output)return;
      await mkdir(output,{recursive:true});
      await page.screenshot({path:join(output,'assistant-'+name+'.png'),animations:'disabled',caret:'hide'});
    }
    async function geometry(){
      return page.locator('#chatStage').evaluate(view=>{
        const rect=node=>{const r=node.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,bottom:r.bottom,right:r.right};};
        return {stage:rect(view),header:rect(view.querySelector('.agent-heading')),log:rect(view.querySelector('.agent-log')),
          title:rect(view.querySelector('#agent-title')),channels:rect(view.querySelector('.agent-connections')),
          tools:rect(view.querySelector('.agent-thread-tools')),composer:rect(view.querySelector('form')),
          send:rect(view.querySelector('.agent-send')),model:rect(view.querySelector('.composer-model')),
          pageWidth:document.documentElement.scrollWidth,viewport:innerWidth,height:innerHeight,
          scroll: getComputedStyle(view.querySelector('.agent-log')).overflowY};
      });
    }
    await page.setViewportSize(sizes.desktop);
    await open('home','#workbenchSearch');await capture('protected-home');
    await open('chat/new','#chatInput');await capture('protected-new-chat');
    assert.equal(await page.locator('.agent-assistant').count(),0);
    await page.getByRole('link',{name:'工作区助理',exact:true}).click();
    await page.waitForFunction(()=>{const el=document.querySelector('.agent-connections');return el && !el.textContent.includes('正在读取');});
    const measurements=[];
    for(const [label,size] of Object.entries(sizes)){
      await page.setViewportSize(size);await capture('empty-'+label);measurements.push([label,await geometry()]);
    }
    await page.setViewportSize(sizes.desktop);
    const input=page.getByRole('textbox',{name:'给工作台助手发消息'});
    await input.fill('请查看当前工作区的积分余额');await input.press('Enter');
    await page.locator('.agent-message-body').getByText(/^可用积分/).waitFor();
    await page.getByRole('button',{name:'重新生成',exact:true}).waitFor();
    for(const [label,size] of Object.entries(sizes)){
      await page.setViewportSize(size);await capture('conversation-'+label);measurements.push([label,await geometry()]);
    }
    await page.getByRole('button',{name:'历史提问',exact:true}).focus();await page.keyboard.press('Enter');
    await page.getByRole('dialog',{name:'历史提问'}).waitFor();await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('button',{name:'历史提问',exact:true}).evaluate(el=>el===document.activeElement),true);
    await input.fill('查询可用积分');
    const send=page.getByRole('button',{name:'发送消息',exact:true});
    assert.equal(await send.evaluate(btn=>{
      const r=btn.getBoundingClientRect();return btn.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    }),true,'mobile send button is visible and clickable without scrolling');
    await send.click();await page.locator('.agent-message-body').getByText(/^可用积分/).nth(1).waitFor();
    for(const count of [3,4]){
      await input.fill('查看积分');await input.press('Enter');
      await page.locator('.agent-message-body').getByText(/^可用积分/).nth(count-1).waitFor();
    }
    const docked=await page.locator('.agent-log').evaluate(log=>{
      const composer=document.querySelector('.agent-composer'),head=document.querySelector('.agent-heading');
      const top=head.getBoundingClientRect().top,bottom=composer.getBoundingClientRect().bottom;
      log.scrollTop=0;log.scrollTop=log.scrollHeight;
      return log.scrollTop>0 && top===head.getBoundingClientRect().top && bottom===composer.getBoundingClientRect().bottom;
    });
    assert.equal(docked,true,'scrolling long history preserves both header and composer');
    await page.setViewportSize(sizes.desktop);await page.getByRole('link',{name:'普通对话',exact:true}).click();
    await page.locator('.agent-home:not(.agent-assistant) #chatInput').waitFor();
    assert.equal(await page.locator('link[href$="live-agent-assistant.css"]').count(),0);
    await capture('return-new-chat');
    await open('home','#workbenchSearch');await capture('return-home');
    for(const [label,m] of measurements){
      t.diagnostic(label+' header '+Math.round(m.header.h)+' px, message area '+Math.round(m.log.h)+' px, composer bottom '+Math.round(m.composer.bottom)+' px');
      assert.ok(m.header.h<=(label==='desktop'?78:126),label+' compact header');
      assert.ok(m.channels.y>=m.header.y && m.channels.bottom<=m.header.bottom+1,label+' channel status inside header');
      assert.ok(m.log.y>=m.header.bottom-1 && m.log.bottom<=m.composer.y+2,label+' message region');
      assert.ok(['auto','scroll'].includes(m.scroll),label+' scrollable log');
      assert.ok(m.composer.bottom<=m.height && m.composer.bottom>=m.height-84,label+' visible bottom composer');
      assert.ok(m.send.right<=m.viewport && m.model.right<=m.viewport,label+' sending controls fit');
      assert.ok(m.composer.right<=m.viewport+1 && m.pageWidth<=m.viewport+1,label+' horizontal bounds');
    }
  });
