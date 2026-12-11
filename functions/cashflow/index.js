async function bootstrapManifest(assets, url) {
  const controller = new AbortController();
  let timer;
  try {
    const read = assets.fetch(new Request(new URL('/radar_manifest.json', url), { signal: controller.signal }))
      .then(response => response.ok ? response.json() : null);
    const limit = new Promise(resolve => { timer = setTimeout(() => { resolve(null); controller.abort(); }, 120); });
    const manifest = await Promise.race([read, limit]);
    const date = manifest?.LATEST_DATE;
    const shard = manifest?.files?.dates?.[date];
    if (manifest?.schema_version !== 1 || !Array.isArray(manifest.AVAILABLE_DATES) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') ||
        !/^radar_data\/dates\/\d{4}-\d{2}-\d{2}\.[a-f0-9]{12}\.json$/.test(shard ?? '') ||
        !shard.startsWith('radar_data/dates/' + date + '.')) return '';
    const safeJson = JSON.stringify(manifest).replaceAll('<', '\\u003c');
    if (safeJson.length > 65_536) return '';
    return '<script type="application/json" id="cashflow-manifest">' + safeJson + '</script>';
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

export async function onRequest({ request, env, next }) {
  if (!['GET', 'HEAD'].includes(request.method)) return next();
  const url = new URL('/', request.url);
  const [asset, manifest] = await Promise.all([
    env.ASSETS.fetch(new Request(url, { method: request.method })),
    request.method === 'GET' ? bootstrapManifest(env.ASSETS, url) : '',
  ]);
  if (!asset.ok) return asset;
  const headers = new Headers(asset.headers);
  for (const name of ['ETag', 'Last-Modified', 'Content-Length']) headers.delete(name);
  headers.set('Cache-Control', 'no-store');
  const response = new Response(asset.body, { status: asset.status, headers });
  if (request.method === 'HEAD') return response;
  return new HTMLRewriter()
    .on('head', {
      element(head) { head.prepend('<base href="/">' + manifest, { html: true }); },
    })
    .on('.site-links a[aria-current="page"]', {
      element(link) {
        if (link.getAttribute('href') === 'https://onechartlab.com/') link.setAttribute('href', '/cashflow/');
      },
    })
    .transform(response);
}
