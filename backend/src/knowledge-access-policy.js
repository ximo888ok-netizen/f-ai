import { row } from './db.js';
import { invalid } from './http.js';

// Only use SQL aliases and parameter placeholders from the caller's static query.
// Local restrictions can narrow, but never expand, inherited source permissions.
// A null list is unrestricted. An empty source list denies everyone, including owners.
export function documentVisible(alias = 'd', account = '$2', external = false) {
  const principals = "(coalesce(ki.principals, '{}'::text[]) || ARRAY['user:' || km.account_id::text])";
  return `(${external ? alias + ".classification='public' AND " : ''}EXISTS (
    SELECT 1 FROM memberships km
    LEFT JOIN knowledge_identities ki ON ki.workspace_id=km.workspace_id AND ki.account_id=km.account_id
    WHERE km.workspace_id=${alias}.workspace_id AND km.account_id=${account} AND km.state='active'
      AND (km.role<>'member' OR EXISTS (SELECT 1 FROM knowledge_grants kg
        WHERE kg.workspace_id=km.workspace_id AND kg.base_id=${alias}.base_id AND kg.account_id=km.account_id))
      AND (${alias}.source_principals IS NULL OR ${alias}.source_principals && ${principals})
      AND (km.role='owner' OR (
        (${alias}.classification<>'confidential' OR ki.confidential)
        AND (${alias}.access_principals IS NULL OR ${alias}.access_principals && ${principals})
      ))
  ))`;
}

const tagPattern = /^(department|position|group):[^:\p{C}]{1,64}$/u;
const userPattern = /^user:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
export function normalizedPrincipals(values, groupOnly = false) {
  if (values === null && !groupOnly) return null;
  if (!Array.isArray(values) || values.length > 128) throw invalid('最多允许 128 个授权对象。');
  const result = values.map(value => {
    if (typeof value !== 'string') throw invalid('授权对象格式无效。');
    const tag = value.normalize('NFC').trim();
    if (!groupOnly && userPattern.test(tag)) return tag.toLowerCase();
    if (!tagPattern.test(tag) || tag.split(':')[1].trim() !== tag.split(':')[1])
      throw invalid('授权对象须为用户、部门、岗位或群组。');
    return tag;
  });
  return [...new Set(result)].sort();
}

export async function validateDocumentAccess(tx, workspaceId, body) {
  const classification = body.classification ?? 'public';
  if (!['public','internal','confidential'].includes(classification)) throw invalid('文档密级无效。');
  const local = normalizedPrincipals(body.principals ?? null);
  const source = normalizedPrincipals(body.sourceAccess ?? null);
  const ids = (local ?? []).filter(v=>v.startsWith('user:')).map(v=>v.slice(5));
  if (ids.length) {
    const active = await row(tx,`SELECT count(*)::int AS n FROM memberships WHERE workspace_id=$1
      AND account_id=ANY($2::uuid[]) AND state='active'`,[workspaceId,ids]);
    if (active.n !== ids.length) throw invalid('指定的文档用户必须是本工作区的有效成员。');
  }
  return { classification, local, source };
}
