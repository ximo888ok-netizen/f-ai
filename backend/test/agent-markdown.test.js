import assert from 'node:assert/strict';
import test from 'node:test';
import { renderAgentMarkdown, safeAgentRoute } from '../../前端设计审查/live-agent-markdown.js';

test('assistant markdown renders readable structure while treating unsafe HTML and links as text',()=>{
  const rendered=renderAgentMarkdown([
    '# 商品结果','**核对后**使用', '1. 已验证', '| 款式 | SKU |','| --- | --- |','| 陶杯 | T1 |',
    '<img src=x onerror=alert(1)>','[打开](#products/search/%E6%9D%AF)',
    '[危险](javascript:alert(1))','[外部](https://external.example/)',
    '[引号](#products/%22alert)', '\x60\x60\x60html','<b onclick="boom()">样例</b>','\x60\x60\x60',
  ].join('\n'));
  assert.match(rendered,/<h3>商品结果<\/h3>/u);
  assert.match(rendered,/<strong>核对后<\/strong>/u);
  assert.match(rendered,/<table>/);
  assert.match(rendered,/href="#products\/search\/%E6%9D%AF"/);
  assert.match(rendered,/&lt;img/);
  assert.match(rendered,/&lt;b onclick/);
  assert.doesNotMatch(rendered,/<img|<b onclick|href="(?:javascript|https):/i);
  for(const route of ['//evil.invalid','products/%2F','products/%2e%2e','home/%00','products/%ZZ'])assert.equal(safeAgentRoute(route),null);
});
