import { field, form, h, input, select, textarea } from './live-ui.js';
import { studioIcon } from './studio-icons.js';

export const CS_PLATFORM_LABELS = { pdd: '拼多多', douyin: '抖店', qianniu: '千牛' };
export const AUTH_LABELS = { logged_in: '已登录', expired: '已过期', logged_out: '未登录' };
export const RUN_LABELS = { running: '接管中', starting: '启动中', reconnecting: '重连中', 'login-required': '需重登', stopped: '已停止' };

export function csShopsPane() {
  return '<div class="shop-layout" data-cs-shops-root><section class="scene-sheet">' +
    '<header class="scene-panel-title">' + studioIcon('desk') + '<h2>三平台店铺管理（分平台隔离）</h2><small data-cs-shop-count></small></header>' +
    '<div class="cs-pills" data-cs-shop-filters>' +
    [['', '全部总览'], ['pdd', '拼多多'], ['douyin', '抖店'], ['qianniu', '千牛']]
      .map(([v, t]) => '<button type="button" class="cs-pill" data-cs-filter="' + v + '" aria-pressed="' + (v === '') + '">' + t + '</button>').join('') +
    '</div>' +
    '<div class="cs-toolbar-row">' +
    '<input type="search" class="cs-search-input" data-cs-shop-search placeholder="搜索店铺名 / 店铺 ID / 账号…" maxlength="80">' +
    '<div class="cs-actions" data-cs-bulk-actions>' +
    '<button type="button" class="cs-btn-sm" data-cs-bulk="start-pdd">全部客服上线</button>' +
    '<button type="button" class="cs-btn-sm" data-cs-bulk="stop-pdd">全部客服下线</button></div></div>' +
    '<div class="cs-shop-list" data-cs-shop-list></div><p class="scene-hint" role="status" data-cs-shop-msg></p></section>' +
    '<section class="scene-sheet"><header class="scene-panel-title">' + studioIcon('connections') + '<h2>三平台登录与接入</h2></header>' +
    form('cs-browser-login',
      '<div class="cs-grid-2">' +
      field('选择平台', select('platform', [['pdd', '拼多多商家版'], ['douyin', '抖店 / 飞鸽'], ['qianniu', '千牛 / 天猫淘宝']])) +
      '<div data-cs-role-wrap>' + field('账号角色（拼多多）', select('accountRole', [['cs', '客服账号（自动接待）'], ['ops', '运营账号（推广/活动）']])) + '</div></div>' +
      '<div data-cs-creds-row class="cs-grid-2">' +
      field('账号（选填）', input('username', 'maxlength="120" placeholder="手机号 / 商家账号 / 子账号"')) +
      field('密码（选填，加密保管）', input('password', 'type="password" maxlength="200"')) + '</div>' +
      '<div class="cs-actions" style="margin:6px 0">' +
      '<button type="button" class="cs-btn-sm" data-cs-pdd-qrcode>拼多多扫码登录</button>' +
      '<span class="scene-hint">自动为每家店铺分配独立浏览器与加密凭据，三平台互不串店。</span></div>',
      '打开登录浏览器') +
    '<div class="cs-login-box" data-cs-login-status hidden></div>' +
    '<details class="scene-fold" open><summary>粘贴 Cookie 导入店铺（支持 JSON 数组或 Header 字符串）</summary>' +
    form('cs-import-cookie',
      '<div class="cs-grid-2">' +
      field('所属平台', select('platform', [['pdd', '拼多多'], ['douyin', '抖店'], ['qianniu', '千牛']])) +
      '<div data-cs-import-role-wrap>' + field('账号角色（拼多多）', select('accountRole', [['cs', '客服账号'], ['ops', '运营账号']])) + '</div></div>' +
      field('店铺备注名（选填）', input('shopName', 'maxlength="120" placeholder="留空则自动识别平台店铺名"')) +
      field('Cookie 内容', textarea('cookieText', 'rows="3" required maxlength="32768" placeholder="PASS_ID=...; JSESSIONID=... 或浏览器导出的 Cookie JSON"')),
      '校验并导入') +
    '</details></section></div>';
}

function renderCard(s, st, { isCurrent, isPddOps }) {
  const online = s.settings?.platformOnline === true;
  const runBtn = isPddOps
    ? '<button type="button" class="cs-btn-sm ' + (online ? '' : 'primary') + '" data-cs-act="' + (online ? 'plat-offline' : 'plat-online') + '" data-id="' + h(s.id) + '">' + (online ? '平台下线' : '平台上线') + '</button>'
    : ((st.state === 'running' || st.state === 'starting' || st.state === 'reconnecting')
      ? '<button type="button" class="cs-btn-sm" data-cs-act="stop" data-id="' + h(s.id) + '">停止接管</button>'
      : '<button type="button" class="cs-btn-sm primary" data-cs-act="start" data-id="' + h(s.id) + '">启动接管</button>');

  return '<article class="cs-shop-card" data-cs-shop-id="' + h(s.id) + '" data-platform="' + h(s.platform) + '">' +
    '<div class="cs-row-head"><div>' +
    '<span class="cs-badge" data-platform="' + h(s.platform) + '">' + h(CS_PLATFORM_LABELS[s.platform] || s.platform) + '</span> ' +
    (s.platform === 'pdd' ? '<span class="cs-badge">' + (isPddOps ? '运营账号' : '客服账号') + '</span> ' : '') +
    (isCurrent ? '<span class="cs-badge" data-state="running">当前店铺</span> ' : '') +
    '<strong>' + h(s.shopName) + '</strong> <small class="tnum">ID: ' + h(s.platformShopId || '—') + (s.accountName ? ' · ' + h(s.accountName) : '') + '</small></div>' +
    '<div class="cs-status-pair"><span class="cs-dot ' + (st.state === 'running' ? 'ok pulse' : s.status === 'logged_in' ? 'ok' : 'idle') + '"></span>' +
    '<span class="cs-badge" data-state="' + h(s.status) + '">' + h(AUTH_LABELS[s.status] || s.status) + '</span> ' +
    (isPddOps ? '<span class="cs-badge" data-state="' + (online ? 'running' : 'stopped') + '">' + (online ? '平台在线' : '平台离线') + '</span>'
      : '<span class="cs-badge" data-state="' + h(st.state) + '">' + h(RUN_LABELS[st.state] || st.state) + '</span>') +
    '</div></div>' +
    (s.lastError || st.lastError ? '<p class="scene-hint cs-err-line">' + h(s.lastError || st.lastError) + '</p>' : '') +
    '<div class="cs-actions">' +
    (!isPddOps ? '<label class="cs-inline-switch"><input type="checkbox" data-cs-ai="' + h(s.id) + '"' + (s.aiEnabled ? ' checked' : '') + '> AI 自动回复</label>' : '') +
    runBtn +
    (!isCurrent ? '<button type="button" class="cs-btn-sm" data-cs-act="activate" data-id="' + h(s.id) + '" data-platform="' + h(s.platform) + '">设为当前店</button>' : '') +
    (!isPddOps ? '<button type="button" class="cs-btn-sm" data-cs-act="sync" data-id="' + h(s.id) + '">同步会话</button>' : '') +
    '<button type="button" class="cs-btn-sm" data-cs-act="verify" data-id="' + h(s.id) + '">校验登录</button>' +
    '<button type="button" class="cs-btn-sm" data-cs-act="relogin" data-id="' + h(s.id) + '" data-platform="' + h(s.platform) + '" data-role="' + h(s.accountRole || 'cs') + '">重登</button>' +
    (!isPddOps ? '<button type="button" class="cs-btn-sm" data-cs-act="settings" data-id="' + h(s.id) + '">客服设置</button>' : '') +
    '<button type="button" class="cs-btn-sm" data-cs-act="logout" data-id="' + h(s.id) + '">退出登录</button>' +
    '<button type="button" class="cs-btn-sm" data-cs-act="remove" data-id="' + h(s.id) + '">移除</button></div></article>';
}

export function renderIsolatedPlatforms(shops, { filter, keyword, statuses, activeByPlat }) {
  const q = String(keyword || '').trim().toLowerCase();
  const platforms = filter ? [filter] : ['pdd', 'douyin', 'qianniu'];
  const sections = platforms.map(plat => {
    const platShops = shops.filter(s => s.platform === plat && (!q || [s.shopName, s.platformShopId, s.accountName].some(v => String(v || '').toLowerCase().includes(q))));
    if (!platShops.length && !filter) return '';
    const activeId = activeByPlat[plat] || platShops[0]?.id || '';
    const body = platShops.length
      ? platShops.map(s => renderCard(s, statuses.get(s.id) || { state: 'stopped', lastError: '', activeHandoffs: 0 }, {
        isCurrent: s.id === activeId,
        isPddOps: plat === 'pdd' && s.accountRole === 'ops',
      })).join('')
      : '<p class="scene-hint">当前「' + h(CS_PLATFORM_LABELS[plat]) + '」隔离区暂无店铺，请从右侧完成登录或 Cookie 导入。</p>';
    return '<section class="cs-platform-section" data-plat-section="' + h(plat) + '">' +
      '<header class="cs-platform-head"><span class="cs-badge" data-platform="' + h(plat) + '">' + h(CS_PLATFORM_LABELS[plat]) + '独立工作区</span>' +
      '<small class="tnum">' + platShops.length + ' 个账号/店铺 · 数据与 Cookie 独立隔离</small></header>' +
      '<div class="cs-platform-cards">' + body + '</div></section>';
  }).filter(Boolean).join('');
  return sections || '<p class="scene-hint">暂无已接入店铺，请在右侧选择平台并完成扫码 / 浏览器 / Cookie 登录。</p>';
}
