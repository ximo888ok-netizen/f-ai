
import { readFile } from 'node:fs/promises';
import { notFound } from './http.js';

const styles = ['live-product-video.css', 'studio-menus.css', 'studio-design-tokens.css', 'studio-business-surfaces.css', 'studio-light-home.css', 'studio-workbench-styles.css', 'studio-pro.css', 'studio-pro-shell.css',
  'studio-pro-content.css', 'studio-ui-foundation.css', 'studio-shell-feedback.css', 'native-glass-design.css', 'studio-optics.css', 'studio-admin.css', 'library-directory.css', 'knowledge-center.css', 'studio.css', 'creation.css', 'glass.css', 'themes.css', 'theme-palettes.css', 'components.css', 'live.css', 'merchant.css', 'live-depth.css', 'live-spatial.css', 'live-light.css', 'live-agent.css', 'liquid-glass.css', 'liquid-layout.css', 'studio-wallpaper.css', 'workbench-layout.css', 'image-generation/style.css', 'live-video-prompt.css', 'live-video-quick.css', 'live-video-director.css', 'studio-foundation.css', 'studio-entry.css', 'studio-workflows.css', 'dot-matrix-switch.css'];
const scripts = ['studio-config.js', 'live-product-shot-models.js', 'live-product-video-assets.js', 'live-product-video-draft.js', 'live-product-video-exchange.js',
  'live-product-video.js', 'live-product-video-view.js', 'live-product-video-preview.js', 'merchant-credential-dialog.js', 'merchant-member-picker.js','merchant-navigation.js','studio-feature-directory.js','live-header.js', 'live-api.js', 'studio-sections.js', 'studio-desktop.js', 'live-sample-display.js', 'studio-notifications.js', 'studio-connection.js', 'studio-drafts.js',
  'studio-nav-labels.js', 'studio-menus.js', 'studio-page-actions.js', 'live-nav-index.js', 'live-task-create.js', 'live-task-details.js', 'live-task-records.js',
  ...['palette', 'matrix', 'audio', 'instance', 'interaction', 'shader', 'track', 'thumb', 'leds', 'mount'].map(name => 'dot-matrix/' + name + '.js'), 'studio-admin.js', 'admin-workspace.js', 'admin-views.js', 'admin-forms.js', 'admin-layout.js', 'admin-data.js', 'studio-login-scene.js', 'library-directory.js', 'library-collections.js', 'knowledge-center.js', 'knowledge-forms.js', 'live-agent-integrations.js', 'live-commerce-sdk.js', 'studio-icons.js', 'studio-entry.js', 'studio-auth.js', 'studio-auth-challenges.js', 'studio-workflows.js', 'live-spatial.js', 'live-navigation.js', 'live-home.js', 'live-agent-home.js', 'live-agent-dialogue.js', 'live-agent-tools.js', 'live-agent-model.js', 'live-asset-preview.js', 'live-task-fields.js', 'live-catalog.js', 'studio-session.js', 'studio-appearance.js', 'studio-errors.js', 'live-ui.js', 'merchant.js', 'merchant-ui.js', 'merchant-team.js', 'merchant-projects.js', 'merchant-settings.js', 'themes.js', 'glass.js', 'theme-motion.js', 'live.js', 'live-workspace.js', 'live-tasks.js', 'live-customer.js', 'live-products.js', 'live-drafts.js', 'live-operations.js', 'operations-file.js', 'live-psd.js', 'live-connectors.js',
  'live-popover.js', 'live-account-menu.js', 'live-capability-center.js', 'live-agent-controls.js',
  'live-agent-sources.js', 'live-agent-picker.js',
  'live-agent-stream.js', 'live-agent-markdown.js', 'live-agent-thinking.js', 'vendor-thinking-orbs.js',
  'live-agent-media.js', 'live-agent-media-picker.js',
  'live-agent-loop.js', 'live-agent-actions.js', 'live-agent-store.js', 'live-agent-render.js', 'live-agent-file.js', 'live-agent-tool-ui.js',
  'merchant-workspace.js', 'merchant-model-dialog.js', 'task-model-picker.js', 'merchant-activity.js', 'merchant-workbench.js', 'merchant-knowledge.js',
  'merchant-library.js', 'library-forms.js', 'knowledge-management.js', 'workspace-updates.js', 'merchant-feedback.js',
  'merchant-schedules.js', 'merchant-draft-review.js', 'live-draft-review.js',
  'image-generation/index.js', 'image-generation/files.js', 'image-generation/options.js',
  'image-generation/results.js', 'image-generation/jobs.js', 'image-generation/prompt-favorites.js', 'image-generation/agent.js', 'image-generation/product-plans.js',
  'live-video-prompt.js', 'live-video-prompt-view.js', 'live-video-prompt-options.js', 'live-video-prompt-media.js',
  'production-guide.js', 'live-video-settings.js',
  'live-video-quick.js', 'live-video-quick-view.js', 'live-video-quick-media.js',
  'live-video-workflow.js', 'live-video-director.js', 'live-video-director-view.js', 'live-video-director-plan.js',
  'live-rights.js', 'live-skills.js', 'live-copy-review.js', 'live-copy-drafts.js', 'live-files.js', 'live-media.js', 'live-media-controls.js', 'live-image-presets.js',
  'live-image-studio.js', 'live-storyboards.js', 'live-task-stream.js', 'live-knowledge-tools.js', 'live-experts.js', 'merchant-credit-limit.js', 'merchant-readiness.js', 'live-copy-suggestions.js', 'live-record-tools.js', 'live-task-intake.js', 'live-task-edit.js', 'live-onboarding.js', 'live-text-delivery.js', 'live-nav-search.js', 'live-commerce-report.js', 'live-settings.js', 'live-model-settings.js', 'live-task-trace.js', 'live-voice.js', 'liquid-glass.js', 'studio-wallpaper.js', 'dot-matrix-switch.js'];
const types = new Map([
  ...['live-agent-conversation-dock.js','live-agent-search.js','live-agent-export.js','live-agent-panel.js',
    'live-agent-panel-browser.js','live-agent-panel-project.js','live-agent-panel-terminal.js',
    'vendor-terminal/xterm.js','vendor-terminal/addon-fit.js'].map(name => [name,'text/javascript; charset=utf-8']),
  ...['live-agent-dock.css','live-agent-panel-project.css','vendor-terminal/xterm.css'].map(name => [name,'text/css; charset=utf-8']),
  ...['vendor-terminal/xterm-LICENSE.txt','vendor-terminal/addon-fit-LICENSE.txt'].map(name => [name,'text/plain; charset=utf-8']),
  ...['live-settings-general.js','studio-general-device.js','live-desktop-notifications.js','live-settings-controls.js',
    'live-settings-memory.js','studio-local-memory.js','live-settings-runtime.js','live-agent-policy.js','agent-file-policy.js',
    'live-settings-account.js','mobile-companion.js','live-agent-companions.js'].map(name => [name,'text/javascript; charset=utf-8']),
  ['live-settings-account.css','text/css; charset=utf-8'],['mobile-companion.html','text/html; charset=utf-8'],
  ...['resource-directory.js','resource-detail.js','live-harness-plugins.js','capability-catalog.js','capability-owned.js',
    'live-agent-session-ui.js','live-agent-queue.js','live-agent-execution.js','live-agent-history.js',
    'live-settings-directory.js','live-settings-sections.js','live-settings-feedback.js','live-settings-tools.js','live-settings-shortcuts.js',
    'live-schedule-list.js','live-schedule-editor.js','live-task-management.js','live-project-rail.js',
    'live-rail-menu.js','live-rail-conversations.js','live-project-menu.js',
    'live-project-folders.js','live-project-management.js','live-skill-markets.js'].map(name => [name,'text/javascript; charset=utf-8']),
  ...['live-record-controls.css','live-settings.css','live-agent-assistant.css','studio-mist.css','live-more-tools.css','live-shell-workbuddy.css','live-workbuddy-polish.css'].map(name => [name,'text/css; charset=utf-8']),
  ...['live-more-tools.js','live-more-tools-meta.js','live-inspirations-data.js','live-inspirations.js','capability-workbenches.js','live-menubar.js','live-settings-modal.js','live-inbox-modal.js','live-sidebar-resize.js'].map(name => [name,'text/javascript; charset=utf-8']),
  ...['inter','plus-jakarta-sans','jetbrains-mono','noto-sans-sc'].map(name => ['fonts/' + name + '.woff2', 'font/woff2']),
  ['fonts/OFL.txt', 'text/plain; charset=utf-8'],
  ...[...styles, 'scene-desk.css','media-skills.css','cs-workbench.css','ops-workbench.css'].map(name => [name, 'text/css; charset=utf-8']),
  ...[...scripts, 'desk-shops.js', 'desk-inbox.js', 'desk-channel.js','cs-qr-svg.js','cs-shop-login-modals.js','cs-shop-render.js','cs-shops-panel.js','cs-live-inspector.js','cs-live-panel.js','cs-ops-panel.js','ops-deck-panel.js','ops-enroll-panel.js','ops-kol-panel.js','ops-reviews-panel.js','ops-ads-panel.js','ops-invites-panel.js','ops-listing-panel.js','live-ai-assets.js','media-skill-call.js','media-skill-desk.js','media-skill-assets.js','media-skill-output.js'].map(name => [name, 'text/javascript; charset=utf-8']),
]);
const workbenchPage = 'ai.html';
const merchantPage = '商家管理后台.html';
const platformPage = 'platform.html';
types.set('platform.css', 'text/css; charset=utf-8');
for (const script of ['platform-console.js','platform-views.js','platform-customers.js','platform-activity.js','platform-accounts.js']) {
  types.set(script, 'text/javascript; charset=utf-8');
}
const artwork = ['login-cup-raw-large.webp','login-cup-refined-large.webp','login-cup-raw-compact.webp','login-cup-refined-compact.webp', 'library-scenes.webp', 'optic-wave.webp', 'leather.webp', 'citrus.webp', 'audio.webp'];
export const studioPublicFiles = [workbenchPage, merchantPage, platformPage, ...types.keys(), ...artwork.map(name => 'assets/' + name)];
export const userWebPublicFiles = [
  workbenchPage,
  ...[...types.keys()].filter(name => name !== 'platform.css' && name !== 'merchant.css' && name !== 'merchant.js' && !/^merchant-.*\.js$/.test(name) && !/^platform-.*\.js$/.test(name)),
  ...artwork.map(name => 'assets/' + name),
];
export const adminWebPublicFiles = [
  merchantPage, platformPage,
  ...[...types.keys()],
  ...artwork.map(name => 'assets/' + name),
];
const baselinePolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

function studioConnectionPolicy(...originLists) {
  const allowed = originLists.filter(Boolean).join(',').split(',').map(x => x.trim()).filter(Boolean).map(value => {
    const url = new URL(value);
    if (value !== url.origin || (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) {
      throw Error('STUDIO_ADMIN_CONNECT_ORIGINS / STUDIO_API_CONNECT_ORIGINS requires HTTPS origins or HTTP loopback origins.');
    }
    return url.origin;
  });
  return allowed.length ? baselinePolicy.replace("connect-src 'self'", "connect-src 'self' " + [...new Set(allowed)].join(' ')) : baselinePolicy;
}

export function registerStudio(app, packaged = false, desktop = false, { uiScope = 'all', dynamicConfig = null } = {}) {
  if (uiScope === 'none') return;
  const userFiles = uiScope === 'user' ? new Set(userWebPublicFiles) : null;
  const cfgOrigins = [dynamicConfig?.apiBaseUrl, dynamicConfig?.adminApiBaseUrl].filter(Boolean).join(',');
  const connectPolicy = studioConnectionPolicy(process.env.STUDIO_ADMIN_CONNECT_ORIGINS, process.env.STUDIO_API_CONNECT_ORIGINS, cfgOrigins);
  const directory = new URL(packaged?'../public/':'../../前端设计审查/',import.meta.url);
  const schema = { hide: true };
  const textResource = { schema, compress: desktop ? false : { threshold: 1024 } };
  const staticFiles={...textResource,config:{rateLimit:{groupId:'studio-files',max:6000,timeWindow:'1 minute'}}};
  const page = (file, portableName) => async (_request, reply) => reply
    .header('content-security-policy', connectPolicy).header('referrer-policy', 'no-referrer')
    .type('text/html; charset=utf-8').send(await readFile(new URL(packaged && portableName ? portableName + '.html' : file, directory)));
  if (uiScope === 'all' || uiScope === 'user') {
    app.get('/', textResource, page(workbenchPage));
    app.get('/ai.html', textResource, page(workbenchPage));
  }
  if (uiScope === 'all' || uiScope === 'admin') {
    app.get('/merchant', textResource, page(merchantPage, 'merchant'));
    app.get('/platform', textResource, page(platformPage));
  }
  if (dynamicConfig) {
    app.get('/studio/studio-config.js', staticFiles, async (_req, reply) => reply
      .header('cache-control', 'no-store').type('text/javascript; charset=utf-8')
      .send('globalThis.__FAI_CONFIG__ = Object.assign(' + JSON.stringify(dynamicConfig) + ', globalThis.__FAI_CONFIG__ || {});\n'));
  }
  app.get('/studio/assets/:name', staticFiles, async (request, reply) => {
    const { name } = request.params;
    if (!artwork.includes(name)) throw notFound('Studio artwork');
    const bytes = await readFile(new URL('assets/' + name, directory));
    return reply.header('cache-control', 'public, max-age=86400').type('image/webp').send(bytes);
  });
  const resource = (prefix, fixedName) => async (request, reply) => {
    const name = fixedName ?? prefix + request.params.name;
    const type = types.get(name);
    if (!type || (userFiles && !userFiles.has(name))) throw notFound('Studio resource');
    const bytes = await readFile(new URL(name, directory));
    return reply.header('cache-control', 'public, max-age=300').type(type).send(bytes);
  };
  app.get('/native-glass-design.css', staticFiles, resource('', 'native-glass-design.css'));
  if (desktop) app.get('/studio/desktop-styles.css', staticFiles, async (_request, reply) =>
    reply.header('cache-control', 'public, max-age=300').type('text/css; charset=utf-8')
      .send(await readFile(new URL('desktop-styles.css', directory))));
  app.get('/studio/:name', staticFiles, resource(''));
  app.get('/studio/fonts/:name', staticFiles, resource('fonts/'));
  app.get('/studio/dot-matrix/:name', staticFiles, resource('dot-matrix/'));
  app.get('/studio/image-generation/:name', staticFiles, resource('image-generation/'));
  app.get('/studio/vendor-terminal/:name', staticFiles, resource('vendor-terminal/'));
}
