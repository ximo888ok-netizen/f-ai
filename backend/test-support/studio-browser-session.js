export function setStudioCookie(context, origin, token) {
  return context.addCookies([{name:'fai_studio_session', value:token, domain:new URL(origin).hostname,
    path:'/v1',httpOnly:true,sameSite:'Lax'}]);
}

export async function seedStudioSession(context, origin, token, workspace) {
  await setStudioCookie(context, origin, token);
  await context.addInitScript(({origin,workspace}) => {
    if (location.origin !== origin || sessionStorage.getItem('action-fixture-initialized')) return;
    sessionStorage.setItem('fai.live.workspace',workspace);
    sessionStorage.setItem('action-fixture-initialized','1');
  }, {origin,workspace});
}
