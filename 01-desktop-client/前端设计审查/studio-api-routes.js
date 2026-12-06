// Used by the browser and the generated Nginx config. A draft stays on the user
// API while its review lives on the admin API. Task events live with the worker.
const adminNamespaces = ['auth', 'platform', 'merchant', 'admin', 'workspaces', 'invitations',
  'workspace/database', 'members', 'projects', 'agency', 'feedback'];
export const adminApiPattern = '^/v1/(' + [
  '(' + adminNamespaces.join('|') + ')(/|$)',
  'diagnostics($|/(queue|alerts)$)',
  'studio/pinduoduo-drafts/[^/]+/reviews$',
].join('|') + ')';
export const adminApiPath = new RegExp(adminApiPattern);
