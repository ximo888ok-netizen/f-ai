import { createCanvas, loadImage } from '@napi-rs/canvas';

const luminance = rgb => rgb.map(byte => {
  const channel = byte / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}).reduce((sum, channel, i) => sum + [0.2126, 0.7152, 0.0722][i] * channel, 0);

function contrast(color, backdrop) {
  const alpha = color[3] / 255;
  const foreground = backdrop.map((channel, i) => alpha * color[i] + (1 - alpha) * channel);
  const [lo, hi] = [luminance(foreground), luminance(backdrop)].sort((a, b) => a - b);
  return (hi + 0.05) / (lo + 0.05);
}

export async function navigationControlContrast(page, summary, icon) {
  const ring = await summary.evaluate(el => {
    const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
    const offset = parseFloat(style.outlineOffset), width = parseFloat(style.outlineWidth);
    return {x:Math.floor(rect.x+rect.width/2),y:Math.floor(rect.top-offset-width/2),width,style:style.outlineStyle};
  });
  const glyph = await icon.evaluate(el => {
    const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
    const canvas = document.createElement('canvas').getContext('2d');
    canvas.fillStyle = style.color;
    canvas.fillRect(0,0,1,1);
    return {x:Math.floor(rect.x+rect.width/2),y:Math.floor(rect.y+rect.height/2),color:[...canvas.getImageData(0,0,1,1).data]};
  });
  async function pixels() {
    const image=await loadImage(await page.screenshot({scale:'css',animations:'disabled'}));
    const ctx=createCanvas(image.width,image.height).getContext('2d');
    ctx.drawImage(image,0,0);
    const sample=({x,y})=>[...ctx.getImageData(x,y,1,1).data];
    return {ring:sample(ring),icon:sample(glyph)};
  }
  const painted=await pixels();
  const background=await page.addStyleTag({content:
    '.merchant-domain summary:focus-visible { outline-color:transparent !important } #merchantFind svg {visibility:hidden !important}'});
  try {
    const backdrop=await pixels();
    return {ringWidth:ring.width,ringStyle:ring.style,ring:contrast(painted.ring,backdrop.ring.slice(0,3)),
      icon:contrast(glyph.color,backdrop.icon.slice(0,3))};
  } finally { await background.evaluate(node=>node.remove()); }
}

export async function settleAppearance(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const transitions = document.getAnimations().filter(animation => {
      const end = animation.effect?.getComputedTiming().endTime;
      return end > 0 && end <= 2000 && animation.playState === 'running';
    });
    await Promise.allSettled(transitions.map(animation => animation.finished));
  });
}

export async function renderedContrast(page, selector) {
  const nodes = await page.locator(selector).evaluateAll(elements => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    return elements.flatMap(element => {
      if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return [];
      const placeholder = element.matches('input:placeholder-shown, textarea:placeholder-shown');
      const text = placeholder ? element.placeholder : element.textContent.trim();
      if (!text) return [];
      const style = getComputedStyle(element, placeholder ? '::placeholder' : null);
      const boxes = [];
      if (placeholder) {
        const box = element.getBoundingClientRect(), field = getComputedStyle(element);
        const x = box.left + parseFloat(field.borderLeftWidth) + parseFloat(field.paddingLeft);
        const width = box.right - x - parseFloat(field.paddingRight);
        context.font = style.fontSize + ' ' + style.fontFamily;
        const height = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
        const y = element.tagName === 'INPUT' ? box.top + (box.height - height) / 2 :
          box.top + parseFloat(field.borderTopWidth) + parseFloat(field.paddingTop);
        boxes.push(new DOMRect(x, y, Math.min(width, context.measureText(text).width), height));
      } else {
        const range = document.createRange();
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          if (!walker.currentNode.textContent.trim()) continue;
          range.selectNodeContents(walker.currentNode);
          boxes.push(...range.getClientRects());
        }
      }
      const lines = boxes.filter(rect =>
        rect.width > 0 && rect.height > 0 && rect.x >= 0 && rect.right <= innerWidth && rect.y >= 0 && rect.bottom <= innerHeight
      ).filter(rect => {
        const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return top && (element.contains(top) || top.contains(element));
      }).map(rect => ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }));
      if (!lines.length) return [];
      const { color, fontSize } = style;
      let opacity = placeholder ? Number(style.opacity) : 1;
      for (let parent = element; parent; parent = parent.parentElement) opacity *= Number(getComputedStyle(parent).opacity);
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      element.setAttribute('data-contrast-audit', '');
      return [{
        text: text.slice(0, 36),
        color: Array.from(context.getImageData(0, 0, 1, 1).data, (v, i) => i === 3 ? v * opacity : v),
        fontSize: parseFloat(fontSize), lines,
      }];
    });
  });
  const hidden = await page.addStyleTag({ content: '[data-contrast-audit], [data-contrast-audit]::placeholder { -webkit-text-fill-color: transparent !important; text-shadow: none !important; }' });
  let image;
  try { image = await loadImage(await page.screenshot({ scale: 'css', animations: 'disabled' })); }
  finally {
    await hidden.evaluate(node => node.remove());
    await page.locator('[data-contrast-audit]').evaluateAll(elements => {
      for (const element of elements) element.removeAttribute('data-contrast-audit');
    });
  }
  const context = createCanvas(image.width, image.height).getContext('2d');
  context.drawImage(image, 0, 0);
  const [width, height] = await page.evaluate(() => [innerWidth, innerHeight]);
  const scaleX = image.width / width, scaleY = image.height / height;
  return nodes.map(({ text, color, fontSize, lines }) => {
    const ratios = lines.flatMap(({ x, y, width, height }) => [0.2, 0.5, 0.8].map(fraction => {
      const pixel = context.getImageData(Math.floor((x + width * fraction) * scaleX), Math.floor((y + height / 2) * scaleY), 1, 1);
      const background = Array.from(pixel.data).slice(0, 3);
      return { ratio: contrast(color, background), background };
    }));
    return { text, fontSize, foreground: color, ...ratios.reduce((lowest, sample) => sample.ratio < lowest.ratio ? sample : lowest) };
  });
}
