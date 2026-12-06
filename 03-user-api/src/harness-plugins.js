import { ApiError, bool, object, route, text } from './http.js';
export { createHarnessPlugins } from './harness-runtime.js';

const endpoint = '/v1/harness/plugins';
const options = { database: 'control', tags: ['Harness plugins'] };

export function registerHarnessPlugins(app, runtime) {
  async function available(request) {
    return request.context.kind === 'personal' && request.context.role === 'owner' && await runtime?.available() === true;
  }
  route(app, 'GET', endpoint, options, async request => {
    const enabled = await available(request);
    return { available: enabled, items: enabled ? await runtime.list(request.context.workspaceId) : [] };
  });
  function mutation(suffix, schema, operation) {
    route(app, 'POST', endpoint + suffix, { ...options, body: schema, manager: true }, async request => {
      if (!await available(request)) {
        throw new ApiError(503, 'HARNESS_UNAVAILABLE', '本地个人工作区尚未配置 Harness 扩展运行时。');
      }
      return { items: await operation(request.context.workspaceId, request.body) };
    });
  }
  mutation('', object({ source: text(1024), registry: text(400) }, ['source']),
    (id, body) => runtime.install(id, body.source, body.registry));
  mutation('/state', object({ name: text(214), enabled: bool }),
    (id, body) => runtime.setEnabled(id, body.name, body.enabled));
  mutation('/remove', object({ name: text(214) }), (id, body) => runtime.remove(id, body.name));
}
