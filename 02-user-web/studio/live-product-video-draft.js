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

const scope = ctx => 'studio.product-storyboard.v1.' + ctx.account.id + '.' + ctx.workspace.id + '.';
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
const validDraft = (s,id) => s?.id === id && uuid.test(id) && s.board?.schema === 'storyboard/v1' &&
  Array.isArray(s.board.shots) && Array.isArray(s.board.product?.assets) && s.board.brief && s.board.prompts;

// Older builds wrote a second full draft under ".new". Choose the per-ID edit when both copies exist.
function migrate(prefix) {
  const previous=read(prefix+'new');
  if(!previous || !validDraft(previous,previous.id))return;
  try {
    const canonical=read(prefix+previous.id);
    const usePrevious=!validDraft(canonical,previous.id) || previous.revision>canonical.revision ||
      (previous.revision===canonical.revision && previous.dirty && !canonical.dirty);
    const preferred=usePrevious?previous:canonical,other=usePrevious?canonical:previous;
    if(validDraft(other,previous.id) && other.dirty && JSON.stringify(other.board)!==JSON.stringify(preferred.board)){
      const copy={...other,id:uid(),revision:0,delivery:null,conflict:false,recovery:true,attempt:null};
      localStorage.setItem(prefix+copy.id,JSON.stringify(copy));
    }
    if(usePrevious)localStorage.setItem(prefix+previous.id,JSON.stringify(previous));
    if(!read(prefix+'active')) localStorage.setItem(prefix+'active',JSON.stringify(previous.id));
    localStorage.removeItem(prefix+'new');
  } catch { /* Leave the legacy copy intact if migration could not complete. */ }
}

export function localProductDrafts(ctx) {
  const prefix=scope(ctx), drafts=[];
  migrate(prefix);
  try {
    for(let i=0;i<localStorage.length;i++){
      const key=localStorage.key(i);
      if(!key?.startsWith(prefix))continue;
      const id=key.slice(prefix.length);if(!uuid.test(id))continue;
      const s=read(key);
      if(validDraft(s,id) && !s.revision && s.dirty) drafts.push({id,title:s.board.product.title||'未命名商品视频',
        recovery:s.recovery,updatedAt:s.updatedAt||s.board.created});
    }
  } catch { /* Workspace documents remain available if local storage is disabled. */ }
  return drafts.sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt));
}

export function openProductDraft(ctx, id, remote, {fresh=false}={}) {
  const prefix=scope(ctx);
  migrate(prefix);
  const selected=id || remote?.id || (!fresh && read(prefix+'active'));
  const local=uuid.test(selected)?read(prefix+selected):null;
  const valid=validDraft(local,selected);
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
  return {state, message, restored:Boolean(valid),
    write() {
      try {
        state.updatedAt=new Date().toISOString();
        localStorage.setItem(prefix+state.id,JSON.stringify(state));
        localStorage.setItem(prefix+'active',JSON.stringify(state.id));
        return true;
      } catch { return false; }
    },
    forget() { try { localStorage.removeItem(prefix+state.id); } catch { /* Storage can be unavailable. */ } },
  };
}

export function promptText(board) {
  const {system,user,negative} = board.prompts;
  return ['系统提示词',system,'','用户提示词',user,'','负向提示词',negative,'',
    ...board.shots.flatMap((s,i) => ['镜头 ' + (i+1) + ' · ' + s.dur + ' 秒 · ' + s.motion,
      '素材：' + s.asset, '画面：' + s.visual, '负向：' + s.negative, '口播：' + s.vo, '字幕：' + s.subtitle, ''])].join('\n');
}
