/** What's never a page: the API's paths, and the dashboard's own files. */
const NOT_A_PAGE = /^\/(api|photos|health|_app)(\/|$)/;

/**
 * The staff dashboard for a path without a file, such as /reports: one page that works out from the
 * address what to show. Null if the path isn't a page, or there's no dashboard, as in `pnpm dev`.
 *
 * Cloudflare could do this by itself, but then a file of an older version of the dashboard would be
 * the page too, and browsers would keep it for a year under the file's name (see apps/web/static/_headers).
 */
export async function dashboardPage(request: Request, files: Pick<Fetcher, 'fetch'>) {
  const url = new URL(request.url);
  if (!['GET', 'HEAD'].includes(request.method) || NOT_A_PAGE.test(url.pathname)) return null;
  const page = await files.fetch(new Request(new URL('/', url), request));
  return page.status === 404 ? null : page;
}
