import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  accepted,
  INDEXNOW_KEY,
  KEY_LOCATION,
  listingUrls,
  MAX_URLS_PER_REQUEST,
  payloads,
  windowStart,
} from './indexnow';

describe('the key file', () => {
  it('is served from public/ with exactly the key in it', () => {
    expect(INDEXNOW_KEY).toMatch(/^[a-zA-Z0-9-]{8,128}$/);
    expect(readFileSync(`public/${INDEXNOW_KEY}.txt`, 'utf8')).toBe(INDEXNOW_KEY);
    expect(KEY_LOCATION).toBe(`https://www.hausto.com/${INDEXNOW_KEY}.txt`);
  });
});

describe('listingUrls', () => {
  it('builds property URLs, deduplicated, and drops anything that is not an id', () => {
    expect(listingUrls(['7b9c2a01-838a-54f2-90f8-d02d38d3a7a4', '7b9c2a01-838a-54f2-90f8-d02d38d3a7a4', '../etc', ''])).toEqual([
      'https://www.hausto.com/property/7b9c2a01-838a-54f2-90f8-d02d38d3a7a4',
    ]);
  });
});

describe('windowStart', () => {
  const now = new Date('2026-12-13T21:37:00Z');

  it('starts at the last successful run, so runs leave no gap', () => {
    expect(windowStart('2026-12-12T21:37:00Z', now).toISOString()).toBe('2026-12-12T21:37:00.000Z');
  });

  it('looks back 25 hours with no run on record', () => {
    expect(windowStart(null, now).toISOString()).toBe('2026-12-12T20:37:00.000Z');
    expect(windowStart('not a date', now).toISOString()).toBe('2026-12-12T20:37:00.000Z');
  });

  it('never looks back more than a week, nor into the future', () => {
    expect(windowStart('2026-10-01T00:00:00Z', now).toISOString()).toBe('2026-12-06T21:37:00.000Z');
    expect(windowStart('2027-01-01T00:00:00Z', now).toISOString()).toBe(now.toISOString());
  });
});

describe('payloads', () => {
  it('sends only our own host, deduplicated, with the key and its location', () => {
    const [p, ...rest] = payloads(['https://www.hausto.com/', 'https://www.hausto.com/', 'https://evil.example/x', 'https://www.hausto.com.evil/x']);
    expect(rest).toHaveLength(0);
    expect(p).toEqual({ host: 'www.hausto.com', key: INDEXNOW_KEY, keyLocation: KEY_LOCATION, urlList: ['https://www.hausto.com/'] });
  });

  it('splits at the 10,000 URL limit and sends nothing for no URLs', () => {
    const urls = Array.from({ length: MAX_URLS_PER_REQUEST + 1 }, (_, i) => `https://www.hausto.com/property/${i}`);
    expect(payloads(urls).map((p) => p.urlList.length)).toEqual([MAX_URLS_PER_REQUEST, 1]);
    expect(payloads([])).toEqual([]);
  });
});

describe('accepted', () => {
  it('takes 200 and 202, nothing else', () => {
    expect([200, 202, 400, 403, 422, 429].map(accepted)).toEqual([true, true, false, false, false, false]);
  });
});
