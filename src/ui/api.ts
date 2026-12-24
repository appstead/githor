// The page's only way to the server: typed by the shared contract, with the session token from the page's URL.
import type { Method, Methods, Reply } from '../shared/api';

const params = new URLSearchParams(location.search);
// githor opens the page with the token in the fragment, which no request carries; Claudestrator's frame has it in the query.
const fragment = new URLSearchParams(location.hash.slice(1));
const given = fragment.get('token') ?? params.get('token');
const token = given ?? sessionStorage.getItem('githor-token') ?? '';
if (given !== null) {
  // Kept for reloads, and out of the address bar, history and screenshots.
  sessionStorage.setItem('githor-token', token);
  params.delete('token');
  history.replaceState(null, '', `${location.pathname}${params.size ? `?${params}` : ''}`);
}

export const embedded = params.get('embed') === '1';
export const startPage = params.get('page') === 'checkouts' ? 'checkouts' : 'pulls';
/** Claudestrator draws the header over the page: its tabs, and what the page names (`host.ts`). */
export const hostHeader = embedded && params.get('bar') === '1';
/** What the page is opened at: a pull request (`owner/repo#7`) or an agent's run (`run:<id>`). */
export const startItem = params.get('item') ?? '';

export class ApiFailure extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export async function call<M extends Method>(method: M, args: Methods[M]['params']): Promise<Methods[M]['result']> {
  let res: Response;
  try {
    res = await fetch(`/api/${method}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-githor-token': token }, body: JSON.stringify(args) });
  } catch {
    throw new ApiFailure('offline', 'githor is not running: start it again');
  }
  if (res.status === 403) throw new ApiFailure('no_token', 'this page lost its session: open githor again from its link');
  const reply = (await res.json()) as Reply<M>;
  if (!reply.ok) throw new ApiFailure(reply.code, reply.message);
  return reply.result;
}

/** Inside Claudestrator a link opens through the host (a webview opens no windows itself); on its own, in a tab. */
export function openLink(url: string): void {
  if (embedded) window.parent.postMessage({ type: 'claudestrator:open-url', url }, '*');
  else window.open(url, '_blank', 'noopener,noreferrer');
}
