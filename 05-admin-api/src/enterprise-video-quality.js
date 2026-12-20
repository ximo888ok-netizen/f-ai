import { createHash } from 'node:crypto';
import { imageSize } from 'image-size';
import { row, rows } from './db.js';
import { ApiError, notFound } from './http.js';
import { stableJson } from './tasks.js';
import { checkStoryboard, matrix } from './product-storyboard-contract.js';
import { checkAssets, deliveryStatus } from './product-storyboard-assets.js';
import { readBoard } from './product-storyboards.js';

export const digest = value => createHash('sha256').update(stableJson(value)).digest('hex');
const clean = value => value.normalize('NFKC').trim().toLowerCase();
const units = new Map([
  ['kg',['mass',1000]],['千克',['mass',1000]],['公斤',['mass',1000]],['g',['mass',1]],['克',['mass',1]],
  ['ml',['volume',1]],['毫升',['volume',1]],['l',['volume',1000]],['升',['volume',1000]],
  ['mm',['length',1]],['毫米',['length',1]],['cm',['length',10]],['厘米',['length',10]],
]);

function facts(text) {
  const normalized = clean(text);
  const claims = [];
  for (const hit of normalized.matchAll(/(?:[¥￥]\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:元|块钱))/gu)) {
    claims.push(['price', Number(hit[1] ?? hit[2])]);
  }
  for (const hit of normalized.matchAll(/(\d+(?:\.\d+)?)\s*(kg|千克|公斤|g|克|ml|毫升|l|升|mm|毫米|cm|厘米)(?![a-z])/gu)) {
    const [type, factor] = units.get(hit[2]);
    claims.push([type, Number(hit[1]) * factor]);
  }
  return claims;
}

function conflicts(allowed, text) {
  return facts(text).filter(([type,value]) => !allowed.some(([kind,v]) => type===kind && Math.abs(v-value)<0.000001));
}

// Text and source consistency are deterministic. Photos, human likenesses and
// the semantics of uploaded clips still need explicit human review.
export function storyboardIssues(board, record, dimensions, clipSources) {
  const issues = [];
  function report(code, shot=0, blocking=true) {
    if (!issues.some(issue => issue.code===code && issue.shot===shot)) issues.push({code,shot,blocking});
  }
  const {product,shots,brief} = board;
  const price = clean(product.price);
  const declared = facts([product.title,product.specs].join('\n')).filter(([type]) => type!=='price');
  const prices = facts(price).filter(([type]) => type==='price');
  if (/^\d+(\.\d+)?$/.test(price)) prices.push(['price',Number(price)]);
  const allowed = [...declared,...prices];
  if (record) {
    if (clean(record.name)!==clean(product.title)) report('PRODUCT_NAME_MISMATCH');
    const catalog = facts(record.description);
    if (declared.some(([type,value]) => {
      const values = catalog.filter(([kind]) => kind===type);
      return values.length===1 && Math.abs(values[0][1]-value)>0.000001;
    })) report('SKU_SPEC_MISMATCH');
  } else report('NO_CATALOG_LINK',0,false);
  if (shots.reduce((n,s) => n+s.dur,0)!==brief.dur) report('DURATION_MISMATCH');
  for (const check of checkStoryboard(board)) {
    if (!check.passed && check.id!=='duration') report(check.id,0,['voice-length','subtitle-length'].includes(check.id));
  }
  const checkClaims = (text,index) => {
    for (const [kind] of conflicts(allowed,text)) report(kind==='price'?'PRICE_MISMATCH':'SPEC_MISMATCH',index);
  };
  checkClaims([...product.points,product.cta].join('\n'),0);
  for (const [index,shot] of shots.entries()) {
    const position = index+1;
    checkClaims([shot.vo,shot.subtitle,shot.visual].join('\n'),position);
    if (!shot.subtitle.trim() && shot.vo.trim()) report('MISSING_CAPTION',position,false);
    if ([...shot.subtitle].length>shot.dur*7) report('FAST_CAPTION',position,false);
    if (shot.videoAssetId) {
      const inputs = clipSources.get(shot.videoAssetId);
      if (!inputs?.length) report('REVIEW_EXTERNAL_CLIP',position,false);
      else if (!inputs.includes(shot.assetId)) report('CLIP_REFERENCE_MISMATCH',position);
    }
    const size = dimensions.get(shot.assetId);
    if (!size?.width || !size.height || size.width*size.height>16_000_000) report('INVALID_IMAGE',position);
    else if (Math.min(size.width,size.height)<720) report('LOW_RESOLUTION',position,false);
  }
  return issues;
}

async function imageDimensions(db, key, shots) {
  const ids = [...new Set(shots.map(shot=>shot.assetId))];
  const inputs = await rows(db,`SELECT id,substring(data FROM 1 FOR 65536) AS header,octet_length(data) AS size
    FROM assets WHERE workspace_id=$1 AND account_id=$2 AND id=ANY($3::uuid[])`,[...key.slice(0,2),ids]);
  const result = new Map();
  const read = bytes => {
    try {
      const info = imageSize(bytes);
      return ['png','jpg'].includes(info.type) ? info : null;
    } catch { return null; }
  };
  for (const item of inputs) {
    let info = read(item.header);
    if (!info && item.size>65536) {
      // Some JPEG files have long metadata headers before their frame dimensions.
      const full = await row(db,'SELECT data FROM assets WHERE workspace_id=$1 AND account_id=$2 AND id=$3',
        [...key.slice(0,2),item.id]);
      if (full) info = read(full.data);
    }
    result.set(item.id,info);
  }
  return result;
}

async function clipOrigins(db, key, shots) {
  const clips = shots.map(shot=>shot.videoAssetId).filter(Boolean);
  if (!clips.length) return new Map();
  const jobs = await rows(db,`SELECT result->>'assetId' AS id,input->'parameters'->'assetIds' AS refs
    FROM tasks WHERE workspace_id=$1 AND account_id=$2 AND state='succeeded' AND plugin_id='video'
    AND result->>'assetId'=ANY($3::text[])`,[...key.slice(0,2),clips]);
  return new Map(jobs.map(job=>[job.id,Array.isArray(job.refs) ? job.refs.map(id=>String(id).toLowerCase()) : []]));
}

export async function catalogDigest(db, workspace, item, lock=false) {
  if (!item.productId) return {record:null,hash:digest(null)};
  const record = await row(db,`SELECT id,sku,name,description,category_id FROM studio_products
    WHERE workspace_id=$1 AND id=$2 AND sku=$3${lock?' FOR SHARE':''}`,[workspace,item.productId,item.sku]);
  if (!record) throw notFound('对应 SKU 的商品档案');
  return {record,hash:digest(record)};
}

export async function reviewStoryboard(db, owner, item) {
  const key = [...owner,item.storyboardId];
  const saved = await readBoard(db,key);
  if (saved.revision!==item.revision) throw new ApiError(409,'STORYBOARD_CHANGED','分镜有改动，请重新预检。');
  const {product,shots} = saved.storyboard;
  await checkAssets(db,key,product,shots);
  const status = saved.delivery && await deliveryStatus(db,key,saved.delivery);
  if (status?.blocked) throw notFound('可用的交付素材');
  const catalog = await catalogDigest(db,owner[0],item);
  const dimensions = await imageDimensions(db,key,shots);
  const origins = await clipOrigins(db,key,shots);
  const issues = storyboardIssues(saved.storyboard,catalog.record,dimensions,origins);
  const hash = digest({owner,item,catalog:catalog.hash,storyboard:saved.storyboard,issues});
  return {saved,hash,catalogHash:catalog.hash,ready:Boolean(status?.ready),report:{
    storyboardId:saved.id,revision:saved.revision,passed:!issues.some(i=>i.blocking),issues,
  }};
}

export function verifyBatchDelivery(meta, storyboard) {
  const duration = storyboard.shots.reduce((ms,s) => ms+s.dur*1000,0);
  if (meta?.durationMs!==duration || meta.fps!==25 || meta.ai_disclosure?.explicit!==true ||
      meta.ai_disclosure?.implicit_metadata!==true || meta.shots?.length!==storyboard.shots.length ||
      !Array.isArray(meta.formats) || !matrix.every(m=>meta.formats.some(f=>f.ratio===m.ratio && f.width===m.w && f.height===m.h)) ||
      storyboard.shots.some((shot,index) => {
        const manifest = meta.shots[index];
        return manifest?.imageAssetId!==shot.assetId || manifest.videoAssetId!==shot.videoAssetId ||
          manifest.audioAssetId!==shot.audioAssetId || manifest.durationMs!==shot.dur*1000;
      })) {
    throw new ApiError(502,'VIDEO_QUALITY_FAILED','成片的时长、规格、镜头来源或 AI 标识与预检不符。');
  }
}
