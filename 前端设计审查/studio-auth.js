import { bindLoginScene } from './studio-login-scene.js';
import { studioEntry } from './studio-entry.js';
import { authError, bindCaptcha, bindVerification } from './studio-auth-challenges.js';

const finalLabel = { login: '登录', register: '注册并登录', upgrade: '绑定并登录', reset: '重置密码' };
const pendingLabel = { login: '正在登录…', register: '正在创建账号…', upgrade: '正在绑定…', reset: '正在重置密码…' };

function newFlowId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

const validUsername = value => /^[\p{L}\p{N}._-]{3,32}$/u.test(value) && /\p{L}/u.test(value);
const validPhone = value => /^(1[3-9]\d{9}|\+[1-9]\d{7,14})$/.test(value);
const oldEmailHint = '原邮箱账号请点“绑定旧账号”，使用原邮箱和密码完成绑定。';

function identifierError(value) {
  const id = value.trim();
  if (id.includes('@')) return oldEmailHint;
  if (validPhone(id) || validUsername(id.normalize('NFKC').toLowerCase())) return '';
  return '请输入注册时的用户名或手机号。国际号码须以 + 和国家码开头。';
}

function detailValues(form, showError) {
  const values = Object.fromEntries(new FormData(form));
  if (values.username !== undefined) values.username = values.username.normalize('NFKC').trim();
  values.phone = values.phone.trim();
  values.email = values.email.trim();
  if (values.type === 'enterprise') values.workspaceName = values.workspaceName.trim();
  else delete values.workspaceName;
  const errors = {
    username: values.username === undefined || validUsername(values.username.toLowerCase()) ? '' :
      '用户名须为 3–32 个字符，至少含一个字母或汉字，可使用数字、点、下划线和连字符。',
    phone: validPhone(values.phone) ? '' : '请输入 11 位大陆手机号，或以 + 和国家码开头的国际号码。',
    email: /@[^@]+\.[^@.]+$/.test(values.email) ? '' : '请填写完整邮箱地址，包括邮箱域名。',
    workspaceName: values.type === 'enterprise' && !values.workspaceName ? '请填写企业工作区名称。' : '',
  };
  for (const [name, message] of Object.entries(errors)) {
    if (!message) continue;
    showError(form.elements[name], message);
    return;
  }
  return values;
}

function showPolicies(region, { termsUrl, privacyUrl }) {
  if (!region) return;
  for (const [label, href] of [['用户协议', termsUrl], ['隐私政策', privacyUrl]]) {
    const element = document.createElement(href?.startsWith('https://') ? 'a' : 'span');
    element.textContent = element.tagName === 'A' ? label : label + '待发布';
    if (element.tagName === 'A') {
      element.href = href;
      element.target = '_blank';
      element.rel = 'noopener noreferrer';
    }
    region.append(element);
  }
}

export function mountStudioAuth(ctx, root, merchant, signedIn) {
  let view;
  function show(mode, focus = true) {
    view?.abort();
    view = new AbortController();
    const signal = AbortSignal.any([ctx.signal, view.signal]);
    const api = (url, options) => ctx.api(url, { ...options, auth: false, signal });
    ctx.html(studioEntry(mode, merchant));
    const form = root.querySelector('form[data-auth-mode]');
    form.noValidate = true;
    const errorBox = form.querySelector('[data-auth-error]');
    const submit = form.querySelector('[type=submit]');
    const back = form.querySelector('[data-auth-back]');
    const login = mode === 'login';
    const reset = mode === 'reset';
    const showError = (field, message) => {
      field.setAttribute('aria-invalid', 'true');
      errorBox.textContent = message;
      field.focus();
    };
    if (login) {
      bindLoginScene(root.querySelector('[data-entry-scene]'), signal);
      const reveal = form.querySelector('[data-entry-password]');
      reveal.addEventListener('click', () => {
        const password = form.elements.password;
        const visible = password.type === 'password';
        password.type = visible ? 'text' : 'password';
        reveal.setAttribute('aria-pressed', String(visible));
      }, {signal});
    }
    const flowId = login ? null : newFlowId();
    const captcha = bindCaptcha(form, api, signal, { login });
    const verification = login ? null : bindVerification(form, api, signal, flowId, captcha, reset ? 'recovery' : 'signup');
    const policies = root.querySelector('[data-auth-policies]');
    const availability = verification ? document.createElement('p') : null;
    if (availability) {
      availability.className = 'entry-feedback';
      availability.setAttribute('role', 'status');
      form.prepend(availability);
    }
    if (policies || availability) void api('/v1/auth/verification-availability').then(status => {
      if (signal.aborted) return;
      showPolicies(policies, status);
      if (availability && (!status.sms || !status.email)) {
        const missing = [!status.sms && '短信', !status.email && '邮件'].filter(Boolean).join('和');
        availability.textContent = missing + '验证通道尚未配置。请联系管理员。首次部署可在服务器创建首个管理员账号。';
      }
    }).catch(() => {});
    let details;
    function showStep(checkCodes) {
      form.dataset.authStep = checkCodes ? 'verification' : 'details';
      for (const [selector, hidden] of [['[data-details]', checkCodes], ['[data-verification]', !checkCodes]]) {
        const group = form.querySelector(selector);
        group.hidden = group.disabled = hidden;
      }
      const stages = root.querySelectorAll('.entry-steps li');
      stages[checkCodes ? 0 : 1].removeAttribute('aria-current');
      stages[checkCodes ? 1 : 0].setAttribute('aria-current', 'step');
      submit.textContent = checkCodes ? finalLabel[mode] : '下一步';
      back.hidden = !checkCodes;
      errorBox.textContent = '';
      if (checkCodes) {
        if (!captcha.id()) void captcha.refresh();
        captcha.focus();
      } else form.querySelector('[data-details] input').focus();
    }
    const type = form.elements.namedItem('type');
    if (type) {
      const enterprise = form.elements.workspaceName;
      const toggle = () => {
        enterprise.closest('.entry-enterprise').hidden = enterprise.disabled = type.value !== 'enterprise';
        enterprise.required = !enterprise.disabled;
      };
      type.addEventListener('change', toggle);
      toggle();
    }
    root.querySelectorAll('[data-auth-view]').forEach(button => {
      button.addEventListener('click', () => { if (!form.dataset.submitting) show(button.dataset.authView); });
    });
    back?.addEventListener('click', () => { if (!verification?.busy()) showStep(false); });
    form.addEventListener('input', event => {
      event.target.setCustomValidity('');
      event.target.removeAttribute('aria-invalid');
      errorBox.textContent = '';
      if (event.target.name === 'identifier') {
        form.querySelector('#entry-identifier-hint').textContent = event.target.value.includes('@') ? oldEmailHint : '';
      }
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (form.dataset.submitting || verification?.busy()) return;
      const invalid = [...form.elements].find(field =>
        (login || field.name !== 'captchaAnswer') && field.willValidate && !field.validity.valid);
      if (invalid) {
        const label = invalid.labels?.[0]?.textContent || '该字段';
        let message = invalid.validationMessage;
        if (invalid.validity.valueMissing) message = '请填写' + label + '。';
        if (invalid.validity.typeMismatch) message = '请填写有效的邮箱地址。';
        if (invalid.validity.tooShort) message = label + '至少需要 ' + invalid.minLength + ' 个字符。';
        if (invalid.validity.patternMismatch) message = label + '应为 ' + (invalid.name === 'captchaAnswer' ? 5 : 6) + ' 位数字。';
        showError(invalid, message);
        return;
      }
      if (!login && form.dataset.authStep === 'details') {
        details = detailValues(form, showError);
        if (details) {
          verification.setTargets(details);
          showStep(true);
        }
        return;
      }
      if (login && !captcha.id()) return;
      const values = Object.fromEntries(new FormData(form));
      if (login) {
        const hint = identifierError(values.identifier);
        if (hint) {
          showError(form.elements.identifier, hint);
          return;
        }
      } else {
        delete values.captchaAnswer;
      }
      const body = login ? { ...values, identifier: values.identifier.trim(), captchaId: captcha.id() } :
        { ...details, ...values, flowId };
      form.dataset.submitting = 'true';
      form.setAttribute('aria-busy', 'true');
      submit.disabled = true;
      submit.textContent = pendingLabel[mode];
      errorBox.textContent = '';
      verification?.update();
      const otherButtons = [...root.querySelectorAll('[data-auth-view],[data-auth-back],[data-refresh-captcha]')];
      otherButtons.forEach(button => { button.disabled = true; });
      try {
        const session = await api('/v1/auth/' + (reset ? 'reset-password' : mode), { method: 'POST', body });
        if (signal.aborted) return;
        if (reset) {
          show('login');
          root.querySelector('[data-auth-error]').textContent = '密码已重置，请用新密码登录。';
          return;
        }
        if (!session?.account?.id || !Array.isArray(session.workspaces)) throw new Error('服务端未返回会话，请重试。');
        signedIn(session);
      } catch (error) {
        if (!signal.aborted) errorBox.textContent = authError(error, mode);
      } finally {
        if (!signal.aborted) {
          delete form.dataset.submitting;
          form.removeAttribute('aria-busy');
          submit.textContent = finalLabel[mode];
          otherButtons.forEach(button => { button.disabled = false; });
          submit.disabled = false;
          verification?.update();
          if (login) await captcha.refresh();
        }
      }
    });
    if (focus) form.querySelector('input').focus();
  }
  show('login', false);
}
