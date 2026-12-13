// IndexNow: telling Bing (and Yandex, Seznam, Naver - they share submissions)
// which pages changed, so a new listing is crawled within hours rather than
// whenever Bing next reads the sitemap. Bing's index also feeds ChatGPT search.
//
// The key is public by design: it proves we own the host because the same
// value is served at KEY_LOCATION (public/<key>.txt in the renter SPA). It is
// not a secret and changing it means changing that file too.
//
// Used by the indexnow-submit function; kept here so the rules are tested.

export const SITE = 'https://www.hausto.com';
export const HOST = 'www.hausto.com';
export const INDEXNOW_KEY = 'f31a0e79092a400db45f2a9126ae43c2';
export const KEY_LOCATION = `${SITE}/${INDEXNOW_KEY}.txt`;
export const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';

/** IndexNow takes at most 10,000 URLs per request. */
export const MAX_URLS_PER_REQUEST = 10_000;
/** With no successful run on record, look back a day and an hour. */
export const DEFAULT_LOOKBACK_MS = 25 * 3600_000;
/** Never look back further than this, however long the job was down. */
export const MAX_LOOKBACK_MS = 7 * 24 * 3600_000;

/** Pages that are always worth submitting on a full run. */
export const STATIC_ROUTES = ['/', '/hub'] as const;

const UUIDISH = /^[0-9a-f-]{8,64}$/i;

export function listingUrl(id: string): string {
  return `${SITE}/property/${id}`;
}

/** Listing URLs, deduplicated, skipping anything that is not an id. */
export function listingUrls(ids: string[]): string[] {
  return [...new Set(ids.filter((id) => UUIDISH.test(id)))].map(listingUrl);
}

/**
 * Where this run's window starts: the last successful run's start, so runs
 * leave no gap, but never older than MAX_LOOKBACK_MS.
 */
export function windowStart(lastOkRunAt: string | null | undefined, now: Date): Date {
  const floor = now.getTime() - MAX_LOOKBACK_MS;
  const last = lastOkRunAt ? Date.parse(lastOkRunAt) : NaN;
  const start = Number.isFinite(last) ? last : now.getTime() - DEFAULT_LOOKBACK_MS;
  return new Date(Math.min(Math.max(start, floor), now.getTime()));
}

export interface IndexNowPayload {
  host: string;
  key: string;
  keyLocation: string;
  urlList: string[];
}

/** One request body per MAX_URLS_PER_REQUEST URLs. Only our own host's URLs. */
export function payloads(urls: string[]): IndexNowPayload[] {
  const ours = [...new Set(urls)].filter((u) => u === SITE || u.startsWith(`${SITE}/`));
  const out: IndexNowPayload[] = [];
  for (let i = 0; i < ours.length; i += MAX_URLS_PER_REQUEST) {
    out.push({ host: HOST, key: INDEXNOW_KEY, keyLocation: KEY_LOCATION, urlList: ours.slice(i, i + MAX_URLS_PER_REQUEST) });
  }
  return out;
}

/** 200 and 202 both mean accepted (202: the key is still being checked). */
export function accepted(status: number): boolean {
  return status === 200 || status === 202;
}
