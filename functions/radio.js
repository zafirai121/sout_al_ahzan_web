// /radio and /radio?ids=... — ensure every radio URL carries a single explicit
// canonical and og:url pointing to https://web.soutalahzan.com/radio (without
// noindex, avoiding conflicting canonical + noindex signals on station filters).
import { SITE_URL } from '../cloudflare/seo.js';

const CANONICAL = `${SITE_URL}/radio`;

export async function onRequestGet({ next }) {
  const response = await next();
  if (!response.headers.get('content-type')?.includes('text/html')) {
    return response;
  }

  const headExtra =
    `<link rel="canonical" href="${CANONICAL}">` +
    `<meta property="og:url" content="${CANONICAL}">`;

  const remove = { element(el) { el.remove(); } };
  return new HTMLRewriter()
    .on('link[rel="canonical"]', remove)
    .on('meta[property="og:url"]', remove)
    .on('meta[name="robots"]', remove)
    .on('head', {
      element(el) {
        el.append(headExtra, { html: true });
      },
    })
    .transform(response);
}
