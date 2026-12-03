import { uid } from './live-ui.js';

export const productBoards = '/v1/media/product-storyboards';
export const steps = ['上传素材', '商品与意图', '提示词工程', '分镜脚本', '预览与导出'];
export const totalSeconds = shots => shots.reduce((seconds, shot) => seconds + (Number(shot.dur) || 0), 0);

function blank() {
  return {
    id:uid(), revision:0, step:1, selectedShot:0, mode:'local', modelId:'', dirty:false,
    board:{ schema:'storyboard/v1', created:new Date().toISOString(),
      product:{title:'',price:'',category:'',points:[],specs:'',cta:'',assets:[]},
      brief:{text:'',dur:15,ratio:'9:16',style:'清爽科技感',audience:'',emphasis:'',tone:'朋友推荐式',shotPref:'特写为主'},
      prompts:{system:'',user:'',negative:''}, shots:[] },
    checks:[], generation:null, attempt:null, delivery:null,
  };
}

export function openProductDraft(ctx, id, remote) {
  const prefix = 'studio.product-storyboard.v1.' + ctx.account.id + '.' + ctx.workspace.id + '.';
  const key = prefix + (id || 'new');
  let local;
  try { local = JSON.parse(localStorage.getItem(key)); } catch { /* Storage can be unavailable. */ }
  const valid = local?.board?.schema === 'storyboard/v1' && Array.isArray(local.board.shots) &&
    Array.isArray(local.board.product?.assets) && local.board.brief && local.board.prompts && (!id || local.id === id);
  const state = blank();
  let message = '';
  if (remote) Object.assign(state, {id:remote.id, revision:remote.revision, board:remote.storyboard,
    checks:remote.checks || [], delivery:remote.delivery, step:4});
  if (valid && (!remote || local.revision === remote.revision || local.dirty)) {
    Object.assign(state,local);
    state.step = Math.max(1, Math.min(5, Number(state.step) || 1));
    state.selectedShot = Math.max(0, Math.min(state.board.shots.length-1, Number(state.selectedShot) || 0));
    message = '已恢复本机草稿。';
    if (remote && state.revision !== remote.revision) {
      message = '工作区已有新版。当前显示本机改动，可以另存为新分镜。';
      state.conflict = true;
    } else if (remote && !state.dirty) state.delivery = remote.delivery;
  }
  return {state, message,
    write() {
      try {
        const value = JSON.stringify(state);
        localStorage.setItem(key,value);
        if (state.revision && key !== prefix + state.id) localStorage.setItem(prefix + state.id,value);
        return true;
      } catch { return false; }
    },
    forget() { try { localStorage.removeItem(key); } catch { /* Storage can be unavailable. */ } },
  };
}

export function promptText(board) {
  const {system,user,negative} = board.prompts;
  return ['系统提示词',system,'','用户提示词',user,'','负向提示词',negative,'',
    ...board.shots.flatMap((s,i) => ['镜头 ' + (i+1) + ' · ' + s.dur + ' 秒 · ' + s.motion,
      '素材：' + s.asset, '画面：' + s.visual, '负向：' + s.negative, '口播：' + s.vo, '字幕：' + s.subtitle, ''])].join('\n');
}
