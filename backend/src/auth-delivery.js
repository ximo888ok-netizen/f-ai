import { randomUUID } from 'node:crypto';
import { isUuid } from './config.js';
import { createTencentTemplateSender } from './tencent-sms.js';

function policyUrl(value, name) {
  if (!value?.trim()) return;
  const invalid = () => new Error(name + ' must be an HTTPS URL without credentials or a query string');
  let url;
  try { url = new URL(value.trim()); }
  catch { throw invalid(); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.href.length > 2048) throw invalid();
  return url.href;
}

export function createAuthDelivery(env = process.env, request = fetch) {
  const delivery = {
    termsUrl: policyUrl(env.AUTH_TERMS_URL, 'AUTH_TERMS_URL'),
    privacyUrl: policyUrl(env.AUTH_PRIVACY_URL, 'AUTH_PRIVACY_URL'),
  };
  const apiKey = env.AUTH_EMAIL_RESEND_API_KEY?.trim();
  const from = env.AUTH_EMAIL_FROM?.trim();
  if (apiKey && from) {
    delivery.email = async (recipient, code) => {
      const response = await request('https://api.resend.com/emails', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({ from, to: [recipient], subject: '寰球 AI 账号验证码',
          text: '您的账号验证码为 ' + code + '，5 分钟内有效。如非本人操作，请忽略此邮件。' }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw Error('Email delivery rejected');
      }
      if (!isUuid((await response.json())?.id)) throw Error('Email delivery unconfirmed');
    };
  }
  const secretId = env.AUTH_SMS_SECRET_ID?.trim(), secretKey = env.AUTH_SMS_SECRET_KEY?.trim();
  const appId = env.AUTH_SMS_APP_ID?.trim(), signName = env.AUTH_SMS_SIGN_NAME?.trim();
  const templateId = env.AUTH_SMS_TEMPLATE_ID?.trim(), region = env.AUTH_SMS_REGION?.trim() || 'ap-guangzhou';
  if (secretId && secretKey && /^\d{1,20}$/.test(appId) && signName && signName.length <= 100 &&
      /^[1-9]\d{0,19}$/.test(templateId) && /^[a-z]{2}-[a-z0-9-]{1,32}$/.test(region)) {
    const send = createTencentTemplateSender({ secretId, secretKey, appId, signName, templateId, region }, request);
    delivery.sms = async (recipient, code) => {
      const response = await send(randomUUID(), { recipient, values: [code] });
      if (response.state !== 'accepted') throw Error('SMS delivery unconfirmed');
    };
  }
  return delivery;
}
