import { createCanvas } from '@napi-rs/canvas';
import { taskAssets, validMedia } from './assets.js';
import { rows } from './db.js';
import { chatImages } from './model-chat.js';
import { ProviderError } from './model-http.js';
import { decodeImage } from './raster.js';

const maximumEdge = 1568;
const types = ['image/png', 'image/jpeg'];

async function prepareImage({ data, media_type: mediaType }) {
  const bytes = Buffer.from(data);
  try {
    if (!validMedia(bytes, mediaType)) throw new Error('Invalid media type');
    const image = await decodeImage(bytes);
    const scale = maximumEdge / Math.max(image.width, image.height);
    if (scale >= 1) return { mediaType, dataBase64: bytes.toString('base64') };
    const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    return { mediaType, dataBase64: (await canvas.encode(mediaType === 'image/png' ? 'png' : 'jpeg')).toString('base64') };
  } catch {
    throw new ProviderError('INVALID_ASSET_IMAGE');
  }
}

export async function resolveChatImages(db, context, messages, capability) {
  const references = chatImages(messages).map(id => id.toLowerCase());
  const ids = await taskAssets(db, context, references, capability);
  if (!ids.length) return messages;
  const assets = await rows(db, `SELECT id, media_type, data FROM assets WHERE workspace_id=$1 AND account_id=$2
    AND id=ANY($3::uuid[]) AND NOT rights_restricted AND media_type=ANY($4::text[])`,
  [context.workspaceId, context.accountId, ids, types]);
  if (assets.length !== ids.length) throw new ProviderError('ASSET_REMOVED');
  const prepared = new Map();
  for (const asset of assets) prepared.set(asset.id, await prepareImage(asset));
  const total = references.reduce((bytes, id) => bytes + prepared.get(id).dataBase64.length, 0);
  if (total > 28 * 1024 * 1024) throw new ProviderError('ASSET_LIMIT');
  return messages.map(message => !Array.isArray(message.content) ? message : {
    ...message,
    content: message.content.map(part => part.type === 'image'
      ? { type: 'image', ...prepared.get(part.assetId.toLowerCase()) }
      : part),
  });
}
