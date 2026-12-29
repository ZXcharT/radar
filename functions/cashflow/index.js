export async function onRequest({ request, env, next }) {
  if (!['GET', 'HEAD'].includes(request.method)) return next();
  const url = new URL('/', request.url);
  const asset = await env.ASSETS.fetch(new Request(url, { method: request.method }));
  if (!asset.ok) return asset;
  const headers = new Headers(asset.headers);
  for (const name of ['ETag', 'Last-Modified', 'Content-Length']) headers.delete(name);
  headers.set('Cache-Control', 'no-store');
  const response = new Response(asset.body, { status: asset.status, headers });
  if (request.method === 'HEAD') return response;
  return new HTMLRewriter()
    .on('head', {
      element(head) { head.prepend('<base href="/">', { html: true }); },
    })
    .on('.site-links a[aria-current="page"]', {
      element(link) {
        if (link.getAttribute('href') === 'https://onechartlab.com/') link.setAttribute('href', '/cashflow/');
      },
    })
    .transform(response);
}
