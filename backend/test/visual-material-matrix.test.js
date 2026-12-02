import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { createStudioFixture } from '../test-support/ui-actions.js';

const output = process.env.FAI_VISUAL_REPORT_DIR;
const sizes = [[1366,768],[1536,864],[1920,1080]];
const palettes = { white:['glass','light'], gray:['noir','dark'], dark:['glass','dark'] };
const skip = !process.env.FAI_TEST_PLAYWRIGHT_PATH;

function measurements() {
  const rect = el => {
    const {x,y,width,height} = el.getBoundingClientRect();
    return {x,y,width,height};
  };
  const text = {};
  for (const [name, selector] of Object.entries({
    heading:'[data-agent-heading-label]', scope:'[data-chat-scope]', nav:'#nav a[href="#library"]',
    starter:'.agent-starters button', suggestion:'.suggest-card span', account:'.account-name', role:'.account-sub',
  })) {
    const el=document.querySelector(selector);
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
    let node;
    while ((node=walker.nextNode()) && !node.textContent.trim()) { /* skip whitespace */ }
    if (!node) throw new Error('Missing visible text for '+name);
    const range=document.createRange();
    range.selectNodeContents(node);
    const style=getComputedStyle(node.parentElement);
    text[name]={...rect(range),color:style.color,font:style.fontSize};
  }
  const track=document.querySelector('.titlebar .dm-track'), slot=track.querySelector('.dm-slot-btn');
  return {text,track:rect(track),slotFont:getComputedStyle(slot).fontSize,send:rect(document.querySelector('.agent-send')),
    pageWidth:document.documentElement.scrollWidth,windowWidth:innerWidth,windowHeight:innerHeight};
}
function luminance(rgb) {
  const [r,g,b]=rgb.map(c=>c/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
  return .2126*r+.7152*g+.0722*b;
}
async function compositedContrasts(png, readings) {
  const image=await loadImage(png), canvas=createCanvas(image.width,image.height), g=canvas.getContext('2d');
  g.drawImage(image,0,0);
  const contrasts={};
  for (const [name, t] of Object.entries(readings)) {
    // Median glyph-box pixel is the actual backdrop, including glass, wallpaper and overlays.
    const pixels=g.getImageData(Math.floor(t.x),Math.floor(t.y),Math.max(1,Math.floor(t.width)),Math.max(1,Math.floor(t.height))).data;
    const colors=[];
    for(let i=0;i<pixels.length;i+=4) colors.push([pixels[i],pixels[i+1],pixels[i+2]]);
    colors.sort((a,b)=>(a[0]+a[1]+a[2])-(b[0]+b[1]+b[2]));
    const background=colors[Math.floor(colors.length/2)], bg=luminance(background);
    const parts=t.color.match(/[\d.]+/g).map(Number);
    const alpha=parts[3]??1;
    const fg=luminance(parts.slice(0,3).map((channel,i)=>channel*alpha+background[i]*(1-alpha)));
    contrasts[name]=Number(((Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05)).toFixed(2));
  }
  return contrasts;
}

test('home remains readable across three desktop sizes and all six actual appearance combinations',{skip,timeout:360000},async t=>{
  const {page,open}=await createStudioFixture(t);
  await open('chat/new','.agent-home');
  await page.locator('.agent-composer textarea').fill('给陶瓷咖啡杯做一张方形主图，浅灰背景，侧光突出釉面的质感。');
  await page.locator('.agent-composer textarea').blur();
  if(output) await mkdir(output,{recursive:true});
  const report=[],issues=[];
  for(const [width,height] of sizes){
    await page.setViewportSize({width,height});
    for(const style of ['glass','pro']) for(const [material,[palette,mode]] of Object.entries(palettes)){
      const key=[width,style,material].join('-');
      await page.evaluate(([style,palette,mode])=>{
        window.applyStudioStyle(style);window.applyStudioTheme(palette,mode);
      },[style,palette,mode]);
      await page.waitForFunction(([s,m])=>document.documentElement.dataset.style===s && document.documentElement.dataset.material===m,[style,material]);
      await page.evaluate(()=>document.fonts.ready);
      const png=await page.screenshot({path:output?join(output,key+'.png'):undefined,animations:'disabled'});
      const state=await page.evaluate(measurements);
      const contrast=await compositedContrasts(png,state.text);
      report.push({key,...state,contrast});
      if(state.pageWidth>width+1 || state.send.y+state.send.height>height || state.send.x+state.send.width>width)issues.push(key+' overflow');
      for(const [name,ratio] of Object.entries(contrast)) if(ratio<(name==='heading'?3:4.5))issues.push(key+' '+name+' '+ratio);
    }
  }
  if(output)await writeFile(join(output,'measurements.json'),JSON.stringify(report,null,2));
  assert.deepEqual(issues,[]);
});
