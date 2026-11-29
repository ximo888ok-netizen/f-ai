import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db.js';

const mode = { 'x-fai-studio-session':'cookie', 'content-type':'application/json' };
const trial = { identifier:'本机测试账号', password:'1' };
const loginPath = '/v1/auth/desktop-trial';
const fundingPath = '/v1/credits/test-funding';

test('only the local desktop test service accepts a password and permits test funding once per reference', async t => {
  const db = new PGlite();
  const stateDir = await mkdtemp(join(tmpdir(),'fai-trial-test-'));
  t.after(async () => {
    await db.close();
    await rm(stateDir,{recursive:true,force:true});
  });
  await migrate(db);
  const regular = await buildApp({db,stateDir,desktopTrial:true});
  try {
    for (const url of [loginPath,fundingPath]) {
      assert.equal((await regular.inject({method:'POST',url,headers:mode,payload:trial})).statusCode,404);
    }
  } finally {
    await regular.close();
  }

  const desktop = await buildApp({db,stateDir,loopbackOnly:true,desktopTrial:true});
  try {
    const origin = await desktop.listen({host:'127.0.0.1',port:0});
    const post = (path, body, headers = mode) => fetch(origin + path, {
      method:'POST', headers, ...(body ? {body:JSON.stringify(body)} : {}),
    });
    assert.equal((await post(loginPath,undefined,{ 'x-fai-studio-session':'cookie' })).status,400);
    assert.equal((await post(loginPath,{...trial,password:'2'})).status,401);
    assert.equal((await post(loginPath,trial,{...mode,origin:'https://other.example.test'})).status,403);
    const signedIn = await post(loginPath,trial);
    assert.equal(signedIn.status,200);
    const {account,workspaces,token} = await signedIn.json();
    assert.equal(token,null);
    assert.equal(workspaces.length,1);
    assert.equal((await (await post(loginPath,trial)).json()).account.id,account.id);
    const headers = {...mode,cookie:signedIn.headers.get('set-cookie').split(';')[0],
      'x-fai-studio-account':account.id,'x-workspace-id':workspaces[0].id};
    const wallet = await (await fetch(origin + '/v1/credits/wallet',{headers})).json();
    assert.equal(wallet.localTestFunding,true);
    const input = {amount:100,reference:randomUUID()};
    for (let i = 0; i < 2; i++) {
      const response = await post(fundingPath,input,headers);
      assert.equal(response.status,200);
      assert.equal((await response.json()).available,wallet.available + 100);
    }
  } finally {
    await desktop.close();
  }
});
