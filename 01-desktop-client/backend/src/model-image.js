import { imageSize } from 'image-size';
import { mediaUrl, ProviderError, requestUpstream } from './model-http.js';
import { GeneratedFile } from './model-file.js';

export const supportsImageQuality = config => config.protocol === 'openai-images' &&
  /^(?:gpt-image-|chatgpt-image-latest$)/.test(config.model);

const imageSizes = { '1:1': '1024x1024', '4:3': '1280x960', '3:4': '960x1280', '16:9': '1280x720', '9:16': '720x1280' };
const imageRejections = {
  400: 'IMAGE_PROVIDER_INPUT_REJECTED', 422: 'IMAGE_PROVIDER_INPUT_REJECTED',
  401: 'IMAGE_PROVIDER_AUTH', 403: 'IMAGE_PROVIDER_AUTH', 404: 'IMAGE_PROVIDER_ENDPOINT',
  429: 'IMAGE_PROVIDER_THROTTLED',
};

export function qwenNativeImagePath(base, model) {
  if (!/^qwen-image-3\.0(?:-pro)?$/.test(model) || base.protocol !== 'https:' || base.port) return undefined;
  const legacy = /^dashscope(?:-intl|-us)?\.aliyuncs\.com$/.test(base.hostname);
  const regional = /^[a-z0-9-]+\.(?:cn-beijing|cn-hongkong|ap-southeast-1|ap-northeast-1|eu-central-1|us-east-1)\.maas\.aliyuncs\.com$/.test(base.hostname);
  if (legacy || regional) return '/api/v1/services/aigc/multimodal-generation/generation';
}

function nativeImageFailure(code) {
  if (/^(?:InvalidApiKey|AccessDenied|Model\.AccessDenied|Unauthorized)(?:\.|$)/i.test(code ?? '')) return 'IMAGE_PROVIDER_AUTH';
  if (/^(?:ModelNotFound|InvalidModel|UnsupportedModel|Model\.NotFound)(?:\.|$)/i.test(code ?? '')) return 'IMAGE_PROVIDER_ENDPOINT';
  if (/^(?:Throttling|RateLimit)(?:\.|$)/i.test(code ?? '')) return 'IMAGE_PROVIDER_THROTTLED';
}

function validateQwenReference(asset) {
  const bytes = Buffer.from(asset.dataBase64, 'base64');
  let dimensions;
  try { dimensions = imageSize(bytes); } catch { throw new ProviderError('IMAGE_REFERENCE_INVALID'); }
  const {width, height} = dimensions;
  if (bytes.length > 10_000_000 || !width || !height || Math.max(width, height) > 8000 ||
      Math.max(width / height, height / width) > 10) throw new ProviderError('IMAGE_REFERENCE_INVALID');
}

async function generateJsonImage(route, payload, call) {
  const { prompt, ratio, format } = payload.parameters;
  const images = payload.assets.map(asset => 'data:' + asset.mediaType + ';base64,' + asset.dataBase64);
  const body = { model: route.model, prompt, response_format: 'b64_json' };
  let path = 'images/generations';
  if (route.protocol === 'minimax-h3-image') {
    body.area = '1K';
    if (ratio) body.aspect_ratio = ratio;
    if (images.length) {
      path = 'images/edits';
      body.images = images.map(image_url => ({ image_url }));
    }
  } else {
    if (ratio) body.size = imageSizes[ratio];
    if (images.length) body.image = images.length === 1 ? images[0] : images;
  }
  if (route.protocol !== 'qwen-image') body.output_format = format === 'jpg' ? 'jpeg' : 'png';
  const data = await call(path, body);
  return GeneratedFile.image(data?.data?.[0]?.b64_json, format === 'jpg' ? 'image/jpeg' : 'image/png');
}

async function generateQwenNative(route, payload, call) {
  const { prompt, ratio } = payload.parameters;
  const content = payload.assets.map(asset => ({image:'data:' + asset.mediaType + ';base64,' + asset.dataBase64}));
  content.push({text:prompt});
  const data = await call(route.nativeImagePath, {
    model:route.model,
    input:{messages:[{role:'user',content}]},
    parameters:{n:1,response_format:'b64_json',...(ratio ? {size:imageSizes[ratio].replace('x','*')} : {})},
  });
  if (data?.code) throw new ProviderError(nativeImageFailure(data.code) ?? 'IMAGE_PROVIDER_INPUT_REJECTED');
  const image = data?.output?.choices?.[0]?.message?.content?.find(part => typeof part.image === 'string')?.image;
  const embedded = /^data:(image\/(?:png|jpeg));base64,([a-zA-Z0-9+/=]+)$/.exec(image ?? '');
  if (embedded) return GeneratedFile.image(embedded[2], embedded[1]);

  const url = new URL(mediaUrl(image));
  if (url.port || !/^dashscope-result-[a-z0-9-]+\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(url.hostname)) {
    throw new ProviderError('INVALID_PROVIDER_IMAGE');
  }
  const bytes = await requestUpstream(url, {headers:{},repeatable:true,binary:true,maxBytes:10 * 1024 * 1024,timeout:30000});
  return new GeneratedFile(bytes,'image/png');
}

export function generateImage(route, payload, call) {
  if (route.protocol === 'qwen-image') payload.assets.forEach(validateQwenReference);
  const request = async (...args) => {
    try { return await call(...args); } catch (error) {
      const code = error instanceof ProviderError &&
        ((route.nativeImagePath && nativeImageFailure(error.providerCode)) ?? imageRejections[error.status]);
      if (code) throw new ProviderError(code, error.retryable, error.status);
      throw error;
    }
  };
  return generate(route, payload, request);
}

async function generate(route, payload, call) {
  const { prompt, ratio, format } = payload.parameters;
  const expected = format ? { png: 'image/png', jpg: 'image/jpeg' }[format] : undefined;

  if (route.nativeImagePath) return generateQwenNative(route,payload,call);
  if (['qwen-image', 'seedream-image', 'minimax-h3-image'].includes(route.protocol)) return generateJsonImage(route, payload, call);

  if (route.protocol === 'openai-images') {
    const body = { model: route.model, prompt, n: 1 };
    if (payload.imageQuality && supportsImageQuality(route)) body.quality = payload.imageQuality;
    if (ratio) body.size = '1024x1024';
    if (format) body.output_format = format === 'jpg' ? 'jpeg' : 'png';
    let data;
    if (payload.assets.length) {
      const form = new FormData();
      for (const [field, value] of Object.entries(body)) form.set(field, String(value));
      for (const [index, asset] of payload.assets.entries()) {
        const ext = asset.mediaType === 'image/png' ? 'png' : 'jpg';
        form.append(payload.assets.length === 1 ? 'image' : 'image[]', new Blob([Buffer.from(asset.dataBase64, 'base64')], { type: asset.mediaType }), 'input-' + index + '.' + ext);
      }
      data = await call('images/edits', form);
    } else {
      data = await call('images/generations', body);
    }
    const entry = data?.data?.[0];
    if (entry?.b64_json) return GeneratedFile.image(entry.b64_json, expected);
    return { type: 'image', url: mediaUrl(entry?.url), modelId: route.id };
  }

  const parts = [{ text: prompt }];
  for (const asset of payload.assets) parts.push({ inlineData: { mimeType: asset.mediaType, data: asset.dataBase64 } });
  const generationConfig = { responseModalities: ['TEXT', 'IMAGE'] };
  if (ratio) generationConfig.imageConfig = { aspectRatio: ratio };
  const data = await call('models/' + encodeURIComponent(route.model) + ':generateContent', {
    contents: [{ role: 'user', parts }], generationConfig,
  });
  const result = data?.candidates?.[0]?.content?.parts?.find(part => !part.thought && part.inlineData?.data)?.inlineData;
  if (expected && result?.mimeType !== expected) throw new ProviderError('MODEL_OUTPUT_FORMAT_MISMATCH');
  return GeneratedFile.image(result?.data, result?.mimeType);
}
