import { describe, expect, it } from 'vitest';
import { fetchPublicProperty, publicPropertyUrl } from './publicProperty';

describe('fetchPublicProperty', () => {
  it('asks with a plain GET and no headers, so no preflight and no POST', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ source: 'external', property: { id: 'a' } }));
    }) as unknown as typeof fetch;

    const data = await fetchPublicProperty('a b/c', fake);
    expect(data?.source).toBe('external');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(publicPropertyUrl('a b/c'));
    expect(calls[0].url).toMatch(/get-public-property\?id=a%20b%2Fc$/);
    expect(calls[0].init).toBeUndefined();
  });

  it('uses the request index.html started for the same listing, once', async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      return new Response(JSON.stringify({ source: 'external', property: { id: 'late' } }));
    }) as unknown as typeof fetch;
    const w: { __haustoListing?: { id: string; data: Promise<Record<string, unknown> | null> } } = {
      __haustoListing: { id: 'a', data: Promise.resolve({ source: 'external', property: { id: 'early' } }) },
    };

    expect((await fetchPublicProperty('a', fake, w))?.property.id).toBe('early');
    expect(calls).toBe(0);
    expect(w.__haustoListing).toBeUndefined();
    expect((await fetchPublicProperty('a', fake, w))?.property.id).toBe('late');
    expect(calls).toBe(1);
  });

  it('ignores an early request for another listing, and retries one that failed', async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      return new Response(JSON.stringify({ source: 'external', property: { id: 'fresh' } }));
    }) as unknown as typeof fetch;

    const other = { __haustoListing: { id: 'b', data: Promise.resolve({ source: 'external', property: { id: 'b' } }) } };
    expect((await fetchPublicProperty('a', fake, other))?.property.id).toBe('fresh');
    expect(other.__haustoListing).toBeDefined();

    const failed = { __haustoListing: { id: 'a', data: Promise.resolve(null) } };
    expect((await fetchPublicProperty('a', fake, failed))?.property.id).toBe('fresh');
    expect(calls).toBe(2);
  });

  it('gives null for a missing listing, an error body or a failed call', async () => {
    const answer = (body: string, status = 200) =>
      (async () => new Response(body, { status })) as unknown as typeof fetch;
    expect(await fetchPublicProperty('x', answer(JSON.stringify({ error: 'not_found' }), 404))).toBeNull();
    expect(await fetchPublicProperty('x', answer(JSON.stringify({ error: 'boom' })))).toBeNull();
    expect(await fetchPublicProperty('x', answer('not json'))).toBeNull();
    const down = (async () => { throw new TypeError('network'); }) as unknown as typeof fetch;
    expect(await fetchPublicProperty('x', down)).toBeNull();
  });
});
