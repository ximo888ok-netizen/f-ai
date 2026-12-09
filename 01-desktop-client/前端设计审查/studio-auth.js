import { uid as newFlowId } from './studio-crypto.js';
import { bindLoginScene } from './studio-login-scene.js?v=entry-20261209';
import { studioEntry } from './studio-entry.js?v=entry-20261209';
import { authError, bindCaptcha, bindVerification } from './studio-auth-challenges.js';

const finalLabel = { login: '登录', register: '注册并登录', upgrade: '绑定并登录' };
const pendingLabel = { login: '正在登录…', register: '正在创建账号…', upgrade: '正在绑定…' };

const validUsername = value => /^[\p{L}\p{N}._-]{3,32}$/u.test(value);
const validPhone = value => /^(1[3-9]\d{9}|\+[1-9]\d{7,14})$/.test(value);
const oldEmailHint = '原邮箱账号请点“绑定旧账号”，使用原邮箱和密码完成绑定。';

function identifierError(value,merchant) {
  const id = value.trim();
  if (id.includes('@')) return merchant ? oldEmailHint : '请使用用户名或手机号登录。原邮箱账号请联系管理员协助。';
  if (validPhone(id) || validUsername(id.normalize('NFKC').toLowerCase())) return '';
  return '请输入注册时的用户名或手机号。';
}

function detailValues(form) {
  const values = Object.fromEntries(new FormData(form));
  values.username = values.username.normalize('NFKC').trim();
  values.phone = values.phone.trim();
  values.email = values.email.trim();
  if (values.type === 'enterprise') values.workspaceName = values.workspaceName.trim();
  else delete values.workspaceName;
  const errors = {
    username: validUsername(values.username.toLowerCase()) ? '' : '用户名须为 3–32 个字符，至少含一个字母或汉字，可使用数字、点、下划线和连字符。',
    phone: validPhone(values.phone) ? '' : '请输入 11 位大陆手机号，或以 + 和国家码开头的国际号码。',
    email: /@[^@]+\.[^@.]+$/.test(values.email) ? '' : '请填写完整邮箱地址，包括邮箱域名。',
    workspaceName: values.type === 'enterprise' && !values.workspaceName ? '请填写企业工作区名称。' : '',
  };
  for (const [name, message] of Object.entries(errors)) {
    if (!message) continue;
    form.elements[name].setCustomValidity(message);
    form.elements[name].reportValidity();
    return;
  }
  return values;
}

export function mountStudioAuth(ctx, root, merchant, signedIn, desktopTestLogin = false) {
  let view;
  function show(mode, focus = true, useTestLogin = desktopTestLogin) {
    view?.abort();
    view = new AbortController();
    const signal = AbortSignal.any([ctx.signal, view.signal]);
    const api = (url, options) => ctx.api(url, { ...options, auth: false, signal });
    const localLogin = useTestLogin && mode === 'login';
    ctx.html(studioEntry(mode, merchant, localLogin, !merchant));
    const form = root.querySelector('form[data-auth-mode]');
    const errorBox = form.querySelector('[data-auth-error]');
    if (desktopTestLogin && mode === 'login') {
      const switchLogin = document.createElement('button');
      switchLogin.type = 'button';
      switchLogin.className = 'smallbtn';
      switchLogin.textContent = localLogin ? '登录已有账号' : '使用本机测试账号';
      errorBox.before(switchLogin);
      switchLogin.addEventListener('click', () => {
        if (!form.dataset.submitting) show('login', true, !localLogin);
      }, {signal});
    }
    const submit = form.querySelector('[type=submit]');
    const back = form.querySelector('[data-auth-back]');
    const login = mode === 'login';
    if (login) {
      bindLoginScene(root.querySelector('[data-entry-scene]'), signal);
      const reveal = form.querySelector('[data-entry-password]');
      reveal.addEventListener('click', () => {
        const password = form.elements.password;
        const visible = password.type === 'password';
        password.type = visible ? 'text' : 'password';
        reveal.textContent = visible ? '隐藏' : '显示';
        reveal.setAttribute('aria-label', visible ? '隐藏密码' : '显示密码');
      }, {signal});
    }
    const inviteRegister = mode === 'register';
    const flowId = (login || inviteRegister) ? null : newFlowId();
    const captcha = (login && !localLogin) || inviteRegister ? bindCaptcha(form, api, signal) : null;
    const verification = (login || inviteRegister) ? null : bindVerification(form, api, signal, flowId);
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
      form.elements[checkCodes ? 'phoneCode' : 'username'].focus();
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
    back?.addEventListener('click', () => showStep(false));
    form.addEventListener('input', event => {
      event.target.setCustomValidity('');
      event.target.removeAttribute('aria-invalid');
      errorBox.textContent = '';
      if (!localLogin && event.target.name === 'identifier') {
        form.querySelector('#entry-identifier-hint').textContent = event.target.value.includes('@') ? oldEmailHint : '';
      }
    });
    form.addEventListener('invalid', event => {
      const field = event.target;
      field.setAttribute('aria-invalid', 'true');
      const label = field.labels[0]?.textContent || '该字段';
      if (field.validity.valueMissing) errorBox.textContent = '请填写' + label + '。';
      else if (field.validity.customError) errorBox.textContent = field.validationMessage;
      else if (field.validity.typeMismatch) errorBox.textContent = '请填写有效的邮箱地址。';
      else if (field.validity.tooShort) errorBox.textContent = label + '至少需要 ' + field.minLength + ' 个字符。';
      else if (field.validity.patternMismatch) errorBox.textContent = label + '应为 6 位数字。';
    }, true);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (form.dataset.submitting) return;
      if (!login && !inviteRegister && form.dataset.authStep === 'details') {
        details = detailValues(form);
        if (details) {
          verification.setTargets(details);
          showStep(true);
        }
        return;
      }
      if (captcha && !captcha.id()) {
        errorBox.textContent = '图形验证码正在刷新，请获取新验证码后再继续。';
        await captcha.refresh();
        return;
      }
      const values = Object.fromEntries(new FormData(form));
      if (login && !localLogin) {
        const hint = identifierError(values.identifier,merchant);
        if (hint) {
          form.elements.identifier.setCustomValidity(hint);
          form.elements.identifier.reportValidity();
          return;
        }
      }
      const body = login
        ? { ...values, identifier: values.identifier.trim(), ...(captcha ? { captchaId: captcha.id() } : {}) }
        : inviteRegister
          ? { username: values.username.trim(), password: values.password, inviteCode: values.inviteCode.trim().toUpperCase(), captchaId: captcha.id(), captchaAnswer: values.captchaAnswer.trim() }
          : { ...details, ...values, flowId };
      const endpoint = localLogin ? '/v1/auth/desktop-trial' : inviteRegister ? '/v1/auth/invite-register' : ('/v1/auth/' + mode);
      form.dataset.submitting = 'true';
      form.setAttribute('aria-busy', 'true');
      submit.disabled = true;
      submit.textContent = pendingLabel[mode];
      errorBox.textContent = '';
      verification?.update();
      const otherButtons = [...root.querySelectorAll('[data-auth-view],[data-auth-back],[data-refresh-captcha]')];
      otherButtons.forEach(button => { button.disabled = true; });
      try {
        const established = await api(endpoint, { method: 'POST', body });
        if (localLogin) {
          if (!established?.account?.id || !Array.isArray(established.workspaces) || !established.workspaces.length) {
            throw new Error('无法打开原工作区，请重新登录。');
          }
          if (!signal.aborted) signedIn(established);
          return;
        }
        const session = await api('/v1/auth/me').catch(error => {
          if (error.status === 401) throw new Error('浏览器会话未建立，请确认允许此站点使用 Cookie 后重试。');
          throw error;
        });
        if (!session?.account?.id || session.account.id !== established?.account?.id || !Array.isArray(session.workspaces)) {
          throw new Error('无法确认当前登录账号，请重试。');
        }
        if (!signal.aborted) signedIn(session);
      } catch (error) {
        if (localLogin && error.code === 'EXISTING_ACCOUNTS') {
          errorBox.textContent = '这台电脑已有账号，请点击「登录已有账号」。';
          return;
        }
        if (!signal.aborted) errorBox.textContent = authError(error, mode);
      } finally {
        if (!signal.aborted) {
          delete form.dataset.submitting;
          form.removeAttribute('aria-busy');
          submit.textContent = finalLabel[mode];
          otherButtons.forEach(button => { button.disabled = false; });
          submit.disabled = false;
          verification?.update();
          if (captcha) await captcha.refresh();
        }
      }
    });
    if (localLogin) form.elements.password.focus();
    else if (focus) form.querySelector('input').focus();
  }
  show('login', false);
}
