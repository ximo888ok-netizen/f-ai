import { storyboardSourcesAvailable } from './asset-provenance.js';
import { rows } from './db.js';
import { catalog } from './catalog.js';
import { choice, object, page, paginate, route } from './http.js';

// Task outputs also cover older files created before derived_ai was recorded.
// Read only metadata here. File previews use the existing owned-asset endpoints.
const generatedEntries = `
  WITH completed AS (
    SELECT id, capability_id, result, updated_at, left(input->'parameters'->>'prompt',120) AS brief
    FROM tasks WHERE workspace_id=$1 AND account_id=$2 AND state='succeeded' AND provider_id<>'local'
      AND (result ? 'assetId' OR result ? 'files' OR result->>'type' IN ('image','video'))
  ), origins AS (
    SELECT DISTINCT ON (file->>'assetId') file->>'assetId' AS asset_key, t.id, t.capability_id, t.brief
    FROM completed t CROSS JOIN LATERAL jsonb_array_elements(
      jsonb_build_array(t.result) || CASE WHEN jsonb_typeof(t.result->'files')='array'
        THEN t.result->'files' ELSE '[]'::jsonb END) AS file
    WHERE file->>'assetId' IS NOT NULL
    ORDER BY file->>'assetId', t.updated_at DESC, t.id
  ), entries AS (
    SELECT a.id AS "assetId", o.id AS "taskId", split_part(a.media_type,'/',1) AS kind,
      a.name, o.brief, COALESCE(o.capability_id,a.purpose) AS capability, a.created_at AS "createdAt", NULL::text AS url
    FROM assets a LEFT JOIN origins o ON o.asset_key=a.id::text
    WHERE a.workspace_id=$1 AND a.account_id=$2 AND NOT a.rights_restricted
      AND a.media_type IN ('image/png','image/jpeg','video/mp4') AND (a.derived_ai OR o.id IS NOT NULL)
    UNION ALL
    SELECT NULL::uuid,t.id,t.result->>'type',NULL::text,t.brief,t.capability_id,t.updated_at,t.result->>'url'
    FROM completed t WHERE t.result->>'type' IN ('image','video') AND t.result->>'url' ~* '^https://'
      AND t.result->>'assetId' IS NULL
      AND COALESCE(t.result->'files','[]'::jsonb)='[]'::jsonb
  )`;
export const generatedContent = generatedEntries + ` SELECT a.media_type,a.data FROM entries e JOIN assets a ON a.id=e."assetId" WHERE a.id=$3 AND ${storyboardSourcesAvailable('a')}`;
const works = generatedEntries + ` SELECT * FROM entries WHERE ($3::text IS NULL OR kind=$3)
  ORDER BY "createdAt" DESC, "assetId" NULLS LAST, "taskId" LIMIT $4 OFFSET $5`;

export function registerGeneratedAssets(app, db) {
  route(app,'GET','/v1/assets/generated',{
    tags:['Assets'], summary:'List generated images and videos belonging to the current workspace member',
    querystring:object({...page.properties,kind:choice('image','video')},[]),
  },async request => {
    const {workspaceId,accountId}=request.context;
    const entries=await rows(db,works,[workspaceId,accountId,request.query.kind ?? null,...paginate(request.query)]);
    return {items:entries.map(({brief,capability,...file}) => {
      const source=catalog.get(capability)?.name ?? (file.kind==='video'?'视频生成':'图片生成');
      const named=file.name && !/^[a-f0-9-]{36}\.(png|jpe?g|mp4)$/i.test(file.name);
      return {...file,source,title:named ? file.name : brief?.trim() || source};
    })};
  });
}
