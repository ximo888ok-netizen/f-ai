import { uid } from './live-ui.js';
import { uploadMedia } from './live-files.js';
import { eligibleImage } from './live-product-video-assets.js';

const api = '/v1/media/product-storyboards';
const valid = asset => !asset.consentExpiresAt || Date.parse(asset.consentExpiresAt) > Date.now();

function validateDocument(board) {
  if (board?.schema !== 'storyboard/v1' || !board.product || !board.brief || !board.prompts ||
      !Array.isArray(board.product.assets) || !board.product.assets.length || board.product.assets.length > 20 ||
      !Array.isArray(board.shots) || !board.shots.length || board.shots.length > 24 ||
      board.product.assets.some(a => !a || typeof a.name !== 'string') ||
      board.shots.some(s => !s || typeof s.visual !== 'string')) {
    throw new Error('请选择含商品、素材清单、意图、提示词和镜头的 storyboard/v1 JSON 文件。');
  }
}

export async function importBoardDialog(ctx, library) {
  const dialog = document.createElement('dialog');
  dialog.className = 'ui-dialog';
  dialog.setAttribute('aria-label','导入商品视频分镜');
  dialog.innerHTML = '<h2>导入商品视频分镜</h2><label>选择 storyboard.json<input type="file" accept=".json,application/json"></label>' +
    '<div data-binding></div><p role="status"></p><footer><button type="button" data-close>取消</button> ' +
    '<button type="button" data-import disabled>确认素材并导入</button></footer>';
  document.body.append(dialog);
  const binding = dialog.querySelector('[data-binding]'), submit = dialog.querySelector('[data-import]');
  const status = dialog.querySelector('[role=status]'), picker = dialog.querySelector('input');
  const images = library.filter(eligibleImage);
  let imported, answer;
  function choice(label, options, selected) {
    const select = document.createElement('select');
    for (const [value,text] of options) select.add(new Option(text,value));
    select.value = selected ?? '';
    const node = document.createElement('label');
    node.textContent = label;
    node.append(select);
    binding.append(node);
    return select;
  }
  function bind(board) {
    binding.replaceChildren();
    const imageRows = board.product.assets.map(asset => {
      const known = images.some(file => file.id === asset.id);
      return choice(asset.name + ' · ' + asset.role, [['','选择本工作区的商品图'], ...images.map(a => [a.id,a.name])], known ? asset.id : '');
    });
    const byShot = board.shots.map((shot, index) => {
      const refs = board.product.assets;
      const matches = refs.map((a,i) => (shot.assetId ? a.id === shot.assetId : a.name === shot.asset) ? i : -1).filter(i => i >= 0);
      const assetIndex = matches.length === 1 ? () => matches[0] : (() => {
        const pick = choice('镜头 ' + (index+1) + ' 的图片', [['','请指定'], ...refs.map((a,i) => [String(i), (i+1) + ' · ' + a.name + ' · ' + a.role])], '');
        return () => pick.value === '' ? -1 : Number(pick.value);
      })();
      const replacements = [];
      for (const [key,types,fallback] of [['videoAssetId',['video/mp4'],'改用静图'],['audioAssetId',['audio/mpeg','audio/mp4','audio/webm'],'改用静音']]) {
        if (!shot[key] || library.some(a => a.id === shot[key] && types.includes(a.mediaType) && valid(a))) continue;
        const pick = choice('镜头 ' + (index+1) + ' 的' + (key === 'videoAssetId' ? '视频' : '配音') + '在当前工作区不可用',
          [['','请指定处理方式'],['none',fallback],...library.filter(a => valid(a) && types.includes(a.mediaType)).map(a => [a.id,a.name])], '');
        replacements.push([key,pick]);
      }
      return {assetIndex,replacements};
    });
    return () => {
      const result = structuredClone(board);
      result.product.assets = imageRows.map((row,i) => {
        const asset = images.find(a => a.id === row.value);
        if (!asset) throw new Error('请为每个素材选择当前工作区中可用的图片。');
        return { id:asset.id, name:asset.name, role:board.product.assets[i].role };
      });
      if (new Set(result.product.assets.map(a => a.id)).size !== imageRows.length) throw new Error('每个素材条目需要单独绑定一张图片。');
      for (const [i,{assetIndex,replacements}] of byShot.entries()) {
        const asset = result.product.assets[assetIndex()];
        if (!asset) throw new Error('请确认重名或缺失的镜头图片。');
        Object.assign(result.shots[i],{assetId:asset.id,asset:asset.name});
        for (const [key,pick] of replacements) {
          if (!pick.value) throw new Error('请确认不可用的视频或配音应如何处理。');
          if (pick.value === 'none') delete result.shots[i][key];
          else result.shots[i][key] = pick.value;
        }
      }
      return result;
    };
  }
  let read;
  picker.onchange = async () => {
    const file = picker.files[0]; read = null; binding.replaceChildren(); submit.disabled = true;
    try {
      if (!file || file.size > 1024*1024) throw new Error('请选择 1 MiB 以内的 JSON 文件。');
      const board = JSON.parse((await file.text()).replace(/^\uFEFF/,''));
      if (file !== picker.files[0]) return;
      validateDocument(board);
      read = bind(board); submit.disabled = false;
      status.textContent = '请确认素材对应关系。缺少的图片可先在素材库上传，再重新导入。';
    } catch (error) { status.textContent = error.message; }
  };
  submit.onclick = async () => {
    submit.disabled = true; picker.disabled = true;
    try {
      const board = read();
      const checked = await ctx.api(api + '/check',{method:'POST',body:{storyboard:board}});
      if (ctx.active() && dialog.open) { imported = checked.storyboard || board; dialog.close(); }
    } catch (error) { status.textContent = error.message; }
    finally { submit.disabled = false; picker.disabled = false; }
  };
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  const close = () => { if (dialog.open) dialog.close(); };
  ctx.signal.addEventListener('abort',close,{once:true});
  try {
    answer = new Promise(resolve => dialog.addEventListener('close', () => resolve(imported ?? null), {once:true}));
    dialog.showModal();
    return await answer;
  } finally { ctx.signal.removeEventListener('abort',close); dialog.remove(); }
}

export function drawExampleCanvas(canvas, i=0) {
  canvas.width = 680; canvas.height = 680;
  const g = canvas.getContext('2d');
  g.fillStyle = ['#e4e9e6','#ded5c9','#e4e7ea'][i]; g.fillRect(0,0,680,680);
  g.save();
  g.translate(340,345);
  g.scale(i === 1 ? 1.48 : .9,i === 1 ? 1.48 : .9);
  g.rotate(i === 2 ? -.09 : .04);
  g.fillStyle = '#516966'; g.fillRect(-184,-127,368,244);
  g.fillStyle = '#81948b'; g.fillRect(-199,-139,398,36);
  g.fillStyle = '#dfc8a8'; g.fillRect(-76,-8,152,48);
  g.fillStyle = '#283c37'; g.font = '21px sans-serif'; g.textAlign = 'center'; g.fillText('SAMPLE',0,24);
  g.restore();
}

async function exampleFile(name, i) {
  const canvas = document.createElement('canvas');
  drawExampleCanvas(canvas,i);
  const blob = await new Promise(resolve => canvas.toBlob(resolve,'image/png'));
  if (!blob) throw new Error('示例图绘制失败。');
  return new File([blob],name,{type:'image/png'});
}

export async function loadExampleBoard(ctx) {
  const source = '商品分镜工作台内置示例 v1', roles = ['主图','细节','场景'];
  const library = await ctx.all('/v1/assets'), assets = [];
  for (const [i,role] of roles.entries()) {
    const name = '示例收纳盒-' + role + '.png';
    let asset = library.find(a => a.source === source && a.name === name && eligibleImage(a));
    if (!asset) {
      const data = new FormData();
      data.set('file',await exampleFile(name,i)); data.set('source',source); data.set('purpose','五步工作流示范');
      asset = await uploadMedia(ctx,data);
    }
    assets.push(asset);
  }
  const { storyboard:board } = await ctx.api(api + '/generate',{method:'POST',body:{
    idempotencyKey:uid(),mode:'local',
    product:{title:'示例 · 桌面收纳盒',category:'收纳用品',points:['带盖收纳','正面标记区','桌面使用'],specs:'颜色：灰绿',cta:'查看商品详情',
      assets:assets.map(({id,name},i) => ({id,name,role:roles[i]}))},
    brief:{text:'用实物示意图展示盒盖、正面标签和桌面摆放。',dur:20,ratio:'9:16',style:'日系极简',audience:'桌面收纳用户'},
  }});
  return {board,assets};
}
