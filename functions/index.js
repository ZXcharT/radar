export async function onRequest({ request, env, next }) {
  if (env.MARKET_DASHBOARD_HOME !== '1' || !env.MARKET_DATA_ORIGIN || !['GET', 'HEAD'].includes(request.method)) return next();
  const url = new URL('/market/', request.url);
  try {
    const asset = await env.ASSETS.fetch(new Request(url, { method: request.method }));
    if (asset.ok) {
      const headers = new Headers(asset.headers);
      headers.set('Cache-Control', 'no-store');
      return new Response(asset.body, { status: asset.status, headers });
    }
  } catch {
    // The original static homepage is the fallback when the dashboard asset is unavailable.
  }
  return next();
}
