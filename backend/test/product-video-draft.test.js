import assert from 'node:assert/strict';
import test from 'node:test';
import {localProductDrafts,openProductDraft} from '../../前端设计审查/live-product-video-draft.js';

test('product video routes share one draft per UUID and migrate unsaved duplicate edits', t=>{
  const entries=new Map();
  const storage={get length(){return entries.size;},key:i=>[...entries.keys()][i],
    getItem:k=>entries.get(k)??null,setItem:(k,v)=>entries.set(k,v),removeItem:k=>entries.delete(k)};
  const prior=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{value:storage,configurable:true});
  t.after(()=>prior?Object.defineProperty(globalThis,'localStorage',prior):delete globalThis.localStorage);
  const ctx={account:{id:'owner'},workspace:{id:'shop'}},prefix='studio.product-storyboard.v1.owner.shop.';
  const initial=openProductDraft(ctx),a=initial.state;
  a.board.product.title='A';a.revision=1;initial.write();
  const detail=openProductDraft(ctx,a.id,{id:a.id,revision:1,storyboard:a.board,checks:[],delivery:null});
  detail.state.board.product.cta='从列表编辑';detail.state.dirty=true;detail.write();
  assert.equal(openProductDraft(ctx).state.board.product.cta,'从列表编辑');
  const second=openProductDraft(ctx,undefined,null,{fresh:true});
  assert.notEqual(second.state.id,a.id);assert.equal(second.state.revision,0);
  second.state.board.product.title='B';second.state.dirty=true;second.write();
  assert.equal(openProductDraft(ctx).state.id,second.state.id);
  assert.equal(openProductDraft(ctx,a.id).state.board.product.cta,'从列表编辑');
  assert.deepEqual(localProductDrafts(ctx).map(x=>x.title),['B']);
  assert.equal(openProductDraft({...ctx,account:{id:'other'}}).state.board.product.title,'');
  storage.removeItem(prefix+'active');
  const legacy={...a,dirty:true,board:structuredClone(a.board)};legacy.board.product.cta='另一个旧版编辑';
  storage.setItem(prefix+'new',JSON.stringify(legacy));
  const migrated=openProductDraft(ctx);
  assert.equal(migrated.state.id,a.id);assert.equal(migrated.state.board.product.cta,'从列表编辑');
  const recovered=localProductDrafts(ctx).find(s=>s.recovery);
  assert.notEqual(recovered.id,a.id);assert.equal(openProductDraft(ctx,recovered.id).state.board.product.cta,'另一个旧版编辑');
  assert.equal(storage.getItem(prefix+'new'),null);
  assert.equal(localProductDrafts(ctx).filter(s=>s.recovery).length,1);
  const conflict=openProductDraft(ctx,a.id,{id:a.id,revision:2,storyboard:a.board,checks:[],delivery:null});
  assert.equal(conflict.state.conflict,true);assert.equal(conflict.state.board.product.cta,'从列表编辑');
});
