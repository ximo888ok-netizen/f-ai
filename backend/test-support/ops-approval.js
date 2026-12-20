import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { registrationPayload } from './identity-fixture.js';

export async function reviewer(app,db,headers) {
  const payload = await registrationPayload(app,{
    email:randomUUID()+'@example.test',password:'synthetic-reviewer-2026',
    type:'personal',displayName:'测试复核员',
  });
  const response = await app.inject({method:'POST',url:'/v1/auth/register',payload});
  assert.equal(response.statusCode,201,response.body);
  const {token,account}=response.json();
  await db.query("INSERT INTO memberships(workspace_id,account_id,role) VALUES($1,$2,'admin')",
    [headers['x-workspace-id'],account.id]);
  return {...headers,authorization:'Bearer '+token};
}

export async function approvedHeaders(app,headers,reviewerHeaders,url,payload) {
  const pending=await app.inject({method:'POST',url,headers,payload});
  assert.equal(pending.statusCode,409,pending.body);
  assert.equal(pending.json().error.code,'OPS_APPROVAL_REQUIRED');
  const id = pending.headers['x-ops-approval-id'];
  assert.ok(id);
  const reviewed = await app.inject({method:'POST',url:'/v1/ops/approvals/'+id+'/decision',
    headers:reviewerHeaders,payload:{decision:'approve'}});
  assert.equal(reviewed.statusCode,200,reviewed.body);
  return {...headers,'x-ops-approval-id':id};
}

export async function postApproved(app,headers,reviewerHeaders,url,payload) {
  const ready=await approvedHeaders(app,headers,reviewerHeaders,url,payload);
  const sent=await app.inject({method:'POST',url,headers:ready,payload});
  assert.equal(sent.statusCode,200,sent.body);
  return sent;
}
