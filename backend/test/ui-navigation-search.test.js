import assert from 'node:assert/strict';
import test from 'node:test';
import { navigationMatches } from '../../前端设计审查/live-nav-index.js';
import { platformLabel } from '../../前端设计审查/desk-shops.js';

test('navigation search puts label prefixes before substring and alias matches', () => {
  const entries = [
    { label:'商品主图生成', href:'#desk/image' },
    { label:'图片工具', href:'#create/image', keywords:['主图'] },
    { label:'主图检查', href:'#create/image/check' },
  ];
  assert.deepEqual(navigationMatches(entries, '主图').map(item => item.href), [
    '#create/image/check', '#desk/image', '#create/image',
  ]);
});

test('navigation search finds simplified-Chinese labels by pinyin initials', () => {
  const entries = [{ label:'平台文案校验', href:'#copy-review' }, { label:'积分与额度', href:'#account' }];
  assert.deepEqual(navigationMatches(entries, 'jf').map(item => item.href), ['#account']);
  assert.deepEqual(navigationMatches(entries, 'ptwajy').map(item => item.href), ['#copy-review']);
});

test('platform labels use the selected enabled shop or a single unambiguous platform', () => {
  const shops = [{ id:'a', platform:'taobao', enabled:true }, { id:'b', platform:'doudian', enabled:true }];
  assert.equal(platformLabel('commerce', shops, 'b'), '抖店运营');
  assert.equal(platformLabel('drafts', shops), '平台草稿');
  assert.equal(platformLabel('commerce', [shops[0], { ...shops[1], enabled:false }]), '淘宝 / 天猫运营');
  assert.equal(platformLabel('drafts', []), '平台草稿');
});
