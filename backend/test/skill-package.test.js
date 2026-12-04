import assert from 'node:assert/strict';
import test from 'node:test';
import { strToU8, Zip, ZipDeflate, zipSync } from 'fflate';
import { readSkillPackage } from '../src/skill-package.js';

const markdown=name=>strToU8('---\nname: '+name+'\ndescription: 说明\n---\n整理输入。');
const read=data=>readSkillPackage({format:'zip',dataBase64:Buffer.from(data).toString('base64')});
const rejected=fn=>assert.throws(fn,error=>error.statusCode===400 && error.code==='INVALID_INPUT');

test('reads stored and deflated ZIPs with comments, UTF-8 paths and ordinary auxiliary files',()=>{
  const files={'资料/SKILL.md':markdown('技能甲'),'资料/README.md':strToU8('notes'),'__MACOSX/资料/SKILL.md':strToU8('metadata')};
  for(const level of [0,6]){
    const [saved]=read(zipSync(files,{level,comment:'small workspace package'}));
    assert.equal(saved.name,'技能甲');
    assert.equal(saved.description,'说明');
  }
  const chunks=[];
  const zip=new Zip((error,data)=>{if(error)throw error;chunks.push(Buffer.from(data));});
  const file=new ZipDeflate('streamed/SKILL.md');
  zip.add(file);file.push(markdown('流式压缩'),true);zip.end();
  assert.equal(read(Buffer.concat(chunks))[0].name,'流式压缩');
});

test('rejects incomplete, damaged, unsupported ZIPs and duplicate skill paths',()=>{
  const stored=Buffer.from(zipSync({'SKILL.md':markdown('技能甲')},{level:0}));
  rejected(()=>read(stored.subarray(0,stored.length-1)));
  const damaged=Buffer.from(stored);
  damaged[damaged.indexOf(Buffer.from('name:'))]='N'.charCodeAt(0);
  rejected(()=>read(damaged));
  rejected(()=>read(zipSync({'README.md':strToU8('notes')})));
  // An ordinary one-file ZIP produced by Python zipfile.open(..., force_zip64=True).
  const zip64='UEsDBC0AAAAIAAAAIQB1alQf//////////8IABQAU0tJTEwubWQBABAAOQAAAAAAAAA6AAAAAAAAANPV1eXKS8xNtVJIrUjMLchJ5UpJLU4uyiwoyczPs1JIzkhNzubSBSoKL8osSVVIVCguzc1NLKrUAwBQSwECLQAtAAAACAAAACEAdWpUHzoAAAA5AAAACAAAAAAAAAAAAAAAgAEAAAAAU0tJTEwubWRQSwUGAAAAAAEAAQA2AAAAdAAAAAAA';
  rejected(()=>read(Buffer.from(zip64,'base64')));
  const chunks=[];
  const zip=new Zip((error,data)=>{if(error)throw error;chunks.push(Buffer.from(data));});
  for(const name of ['第一项','第二项']){
    const file=new ZipDeflate('SKILL.md');zip.add(file);file.push(markdown(name),true);
  }
  zip.end();
  rejected(()=>read(Buffer.concat(chunks)));
});

test('enforces directory, selection, individual size and archive size limits',()=>{
  const skills=Object.fromEntries(Array.from({length:16},(_,i)=>[i+'/SKILL.md',markdown('技能'+i)]));
  assert.equal(read(zipSync(skills)).length,16);
  rejected(()=>read(zipSync({...skills,'extra/SKILL.md':markdown('超出数量')})));
  const files=Object.fromEntries(Array.from({length:255},(_,i)=>[i+'.txt',strToU8('note')]));
  files['SKILL.md']=markdown('普通套件');
  assert.equal(read(zipSync(files))[0].name,'普通套件');
  rejected(()=>read(zipSync({...files,'extra.txt':strToU8('note')})));
  const atLimit=Buffer.alloc(16384,0x20);
  atLimit.set(markdown('正好达到上限'));
  assert.equal(read(zipSync({'SKILL.md':atLimit}))[0].name,'正好达到上限');
  rejected(()=>read(zipSync({'SKILL.md':Buffer.concat([atLimit,Buffer.from(' ')])})));
  rejected(()=>read(new Uint8Array(256*1024+1)));
});
