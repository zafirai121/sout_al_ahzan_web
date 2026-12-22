// /radio and /radio?ids=... — ensure every radio URL carries a single canonical
// pointing to https://web.soutalahzan.com/radio, and mark parameterized station
// URLs (?ids=...) as noindex, follow so Google does not accumulate duplicate
// station pages without canonical.
import { SITE_URL } from '../cloudflare/seo.js';

const CANONICAL = `${SITE_URL}/radio`;

export async function onRequestGet({ request, next }) {
  const response = await next();
  if (!response.headers.get('content-type')?.includes('text/html')) {
    return response;
  }

  const url = new URL(request.url);
  const hasIds = url.searchParams.has('ids') && url.searchParams.get('ids')?.trim() !== '';

  let headExtra = `<link rel="canonical" href="${CANONICAL}">`;
  if (hasIds) {
    headExtra += '<meta name="robots" content="noindex, follow">';
  }

  const remove = { element(el) { el.remove(); } };
  let rewriter = new HTMLRewriter().on('link[rel="canonical"]', remove);
  if (hasIds) {
    rewriter = rewriter.on('meta[name="robots"]', remove);
  }
  rewriter = rewriter.on('head', {
    element(el) {
      el.append(headExtra, { html: true });
    },
  });

  const transformed = rewriter.transform(response);
  if (!hasIds) {
    return transformed;
  }

  const headers = new Headers(transformed.headers);
  headers.set('X-Robots-Tag', 'noindex, follow');
  return new Response(transformed.body, {
    status: transformed.status,
    statusText: transformed.statusText,
    headers,
  });
}
