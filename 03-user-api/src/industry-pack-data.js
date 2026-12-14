import { readFileSync } from 'node:fs';
import { validatePackDefinition } from './industry-pack-schema.js';

export const ecommercePackId = '97d42af0-0000-4000-8000-000000000001';
// Keep published IDs stable and increment the content revision when shipping a changed definition.
const releases = [
  {key:'builtin-ecommerce',id:ecommercePackId,revision:1},
  {key:'builtin-training',id:'97d42af0-0000-4000-8000-000000000002',revision:1},
  {key:'builtin-foreign-trade',id:'97d42af0-0000-4000-8000-000000000003',revision:1},
];
let data;

export function builtinData() {
  if (!data) {
    const packs = releases.map(({key,id,revision}) => {
      const definition = JSON.parse(readFileSync(new URL('./industry-packs/'+key+'.json',import.meta.url),'utf8'));
      if (definition.packKey!==key) throw new Error('Built-in pack key does not match its filename');
      return {id,revision,definition};
    });
    const catalog = new Map(packs.flatMap(p=>p.definition.templates.map(t=>[t.templateId,t.route])));
    for (const pack of packs) validatePackDefinition(pack.definition,catalog);
    data = {packs,catalog};
  }
  return data;
}

export async function seedBuiltinPacks(db,packs=builtinData().packs) {
  for (const {id,revision,definition} of packs) {
    const saved = await db.query(`INSERT INTO industry_packs(id,pack_key,name,description,locale,source,revision,definition)
      VALUES($1,$2,$3,$4,$5,'builtin',$6,$7) ON CONFLICT(id) DO UPDATE SET name=excluded.name,
      description=excluded.description,locale=excluded.locale,revision=excluded.revision,definition=excluded.definition,updated_at=now()
      WHERE industry_packs.source='builtin' AND industry_packs.pack_key=excluded.pack_key AND industry_packs.revision<excluded.revision
      RETURNING id`,[id,definition.packKey,definition.name,definition.description ?? '',
      definition.locale ?? 'zh-CN',revision,definition]);
    if (saved.rows.length) {
      await db.query('INSERT INTO industry_pack_revisions(pack_id,revision,definition) VALUES($1,$2,$3)',[id,revision,definition]);
    } else {
      const existing = await db.query(`SELECT 1 FROM industry_packs p WHERE p.id=$1 AND p.source='builtin' AND p.pack_key=$2
        AND (p.revision>$3 OR (p.revision=$3 AND p.definition=$4::jsonb))`,[id,definition.packKey,revision,definition]);
      if (!existing.rows.length) throw new Error('Changed built-in industry pack needs a new revision: '+definition.packKey);
    }
  }
}
