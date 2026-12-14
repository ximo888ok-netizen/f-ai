export function sharedShopOperation(request) {
  const scope = request.routeOptions.config?.sharedShopAccess;
  if (scope === true) return true;
  const body = request.body;
  return scope === 'name' && typeof body?.shopName === 'string' &&
    body.aiEnabled === undefined && body.settings === undefined;
}
