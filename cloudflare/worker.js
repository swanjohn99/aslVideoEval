// Preserve the Python server's public page routes on Cloudflare.
// API migration is deliberately separate: never fake successful writes.
const routes = {
  '/admin': '/lms.html',
  '/teacher': '/lms.html',
  '/login': '/lms.html',
  '/setup': '/lms.html',
  '/student': '/index.html',
};
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return Response.json(
        {error: 'The shared LMS API has not been migrated to Cloudflare Workers/D1 yet.'},
        {status: 503, headers: {'Cache-Control': 'no-store'}}
      );
    }
    const assetPath = routes[url.pathname.replace(/\/$/, '')] || url.pathname;
    const assetUrl = new URL(request.url);
    assetUrl.pathname = assetPath;
    return env.ASSETS.fetch(new Request(assetUrl, request));
  },
};
