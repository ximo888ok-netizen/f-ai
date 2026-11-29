import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { restoreDatabases } from '../src/database-archive.js';
import { migrationFiles } from '../src/db.js';

test('restore accepts the merged and pre-merge migration baselines', async t => {
  const folder = await mkdtemp(join(tmpdir(),'fai-database-archive-'));
  t.after(() => rm(folder,{recursive:true,force:true}));
  const settings = {databaseUrl:'postgresql://localhost/restore_test',dedicatedDatabases:new Map()};
  const known = await migrationFiles();
  const auditIndexes = '022_audit_indexes.sql';
  const local = known.filter(name=>name<='034_merchant_draft_reviews.sql' && name!==auditIndexes);
  const remote = [...known.slice(0,known.indexOf('020_realtime_voice_sessions.sql')),'021_desk_shops.sql',auditIndexes];

  // A corrupt dump tests manifest validation before pg_restore or any database connection.
  const dump = 'test archive';
  await writeFile(join(folder,'control.dump'),dump);
  const cases = [
    ['merged',known,true],
    ['pre-merge local',local,true],
    ['pre-merge remote',remote,true],
    ['pre-merge remote before audit indexes',remote.slice(0,-1),true],
    ['migration gap',known.filter(name=>name!=='021_desk_shops.sql'),false],
    ['unknown migration',[...known,'999_unknown.sql'],false],
    ['mixed pre-merge histories',[...remote,'023_video_source_review.sql'],false],
  ];
  for (const [label,migrations,compatible] of cases) {
    await t.test(label,async () => {
      const archives = [{name:'control',file:'control.dump',size:Buffer.byteLength(dump),sha256:'0'.repeat(64),migrations}];
      await writeFile(join(folder,'manifest.json'),JSON.stringify({version:1,archives}));
      await assert.rejects(restoreDatabases(settings,folder,folder),compatible
        ? {message:'Archive integrity check failed'}
        : {message:'Archive database alias or migration baseline does not match this application'});
    });
  }
});
