import { describe, expect, it } from 'vitest';
import {
  areaOf,
  esc,
  fetchListings,
  formatVnd,
  homePage,
  hubPage,
  type Listing,
  listingPage,
  renderDocument,
  renderSitemap,
  rentsByArea,
} from './seo-prerender';

const TEMPLATE = `<!DOCTYPE html>
<html lang="en">
  <head>
    <title>Hausto - Vibe check your next home</title>
    <meta name="description" content="old" />
    <meta property="og:title" content="old" />
    <meta property="og:url" content="https://www.hausto.com/" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/assets/index-abc.js"></script>
  </body>
</html>`;

function listing(over: Partial<Listing> = {}): Listing {
  return {
    id: '7b9c2a01-838a-54f2-90f8-d02d38d3a7a4',
    title: 'Modern 2BR in Thao Dien',
    location: 'Thao Dien, Thu Duc, Ho Chi Minh City',
    price_vnd: 15_000_000,
    price_usd: 612,
    rooms: '2',
    size: 70,
    style_tags: ['Modern', 'Cozy'],
    highlights: ['River view'],
    amenities: ['Pool'],
    description: 'Bright flat near the river.',
    images: ['https://img.example/1.jpg'],
    last_verified_at: '2026-12-10T03:00:00Z',
    ...over,
  };
}

describe('formatting', () => {
  it('formats dong the house way', () => {
    expect(formatVnd(15_000_000)).toBe('15.000.000 ₫');
    expect(formatVnd(950)).toBe('950 ₫');
  });

  it('escapes HTML', () => {
    expect(esc('<a href="x">&\'')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
  });

  it('reads the district off a free-text location, however it is written', () => {
    expect(areaOf('Thao Dien, Thu Duc, Ho Chi Minh City')).toBe('Thu Duc');
    expect(areaOf('12 Le Loi, Quận 1, TP. HCM, Vietnam')).toBe('District 1');
    expect(areaOf('346 Ben Van Don, ward 1, district 4, Ho Chi Minh City')).toBe('District 4');
    expect(areaOf('117 Nguyen Dinh Chieu District 3, Ho Chi Minh City')).toBe('District 3');
    expect(areaOf('Binh Thanh, HCMC')).toBe('Binh Thanh');
    expect(areaOf('Sunwah Pearl, Nguyen Huu Canh, Binh Thanh District, Ho Chi Minh City')).toBe('Binh Thanh');
    expect(areaOf('Vinhomes Central Park, Ward 22, District Binh Thanh, Ho Chi Minh City')).toBe('Binh Thanh');
    expect(areaOf('Pho Quang, Ward 9, District Phu Nhuan, Ho Chi Minh City')).toBe('Phu Nhuan');
    expect(areaOf('Celesta Rise, Duong Nguyen Huu Tho, Commune Nha Be, Ho Chi Minh City')).toBe('Nha Be');
    expect(areaOf('Nguyen Van Linh street, Tan Phu ward, district 7, Ho Chi Minh City')).toBe('District 7');
    expect(areaOf('Nguyen Luong Bang, Tan Phu Ward, Ho Chi Minh City')).toBeNull();
    expect(areaOf('Vinhomes Golden River Ba Son, Pho Ton Duc Thang, Ward Sai Gon, Ho Chi Minh City')).toBe('District 1');
    expect(areaOf('Duong Ben Van Don, Ward Vinh Hoi, Ho Chi Minh City')).toBe('District 4');
    expect(areaOf('Ho Chi Minh City')).toBeNull();
    expect(areaOf(null)).toBeNull();
  });

  it('takes median rents only for areas with enough listings', () => {
    const ls = [10, 20, 30].map((m) => listing({ price_vnd: m * 1_000_000 }));
    ls.push(listing({ location: 'District 7, HCMC', price_vnd: 9_000_000 }));
    ls.push(listing({ price_vnd: null }));
    expect(rentsByArea(ls)).toEqual([{ area: 'Thu Duc', count: 3, medianVnd: 20_000_000 }]);
  });
});

describe('renderDocument', () => {
  const doc = renderDocument(TEMPLATE, listingPage(listing(), '2026-12-13'));

  it('puts readable content in #root and keeps the app script', () => {
    expect(doc).toContain('<div id="root"><div data-prerender>');
    expect(doc).toContain('<h1>Modern 2BR in Thao Dien</h1>');
    expect(doc).toContain('15.000.000 ₫ a month');
    expect(doc).toContain('<script type="module" src="/assets/index-abc.js"></script>');
  });

  it('sets the page-specific head', () => {
    expect(doc).toContain('<title>Modern 2BR in Thao Dien - Hausto</title>');
    expect(doc).not.toContain('content="old"');
    expect(doc).toContain('<link rel="canonical" href="https://www.hausto.com/property/7b9c2a01-838a-54f2-90f8-d02d38d3a7a4" />');
    expect(doc).toContain('"@type":"RealEstateListing"');
    expect(doc.match(/<title>/g)).toHaveLength(1);
  });

  it('hides the crawler copy from people once scripts run', () => {
    expect(doc).toContain('.hausto-js [data-prerender]{display:none}');
  });

  it('cannot be broken out of by listing text', () => {
    const evil = renderDocument(
      TEMPLATE,
      listingPage(listing({ title: '</script><script>alert(1)</script>', description: '<img onerror=x>' }), '2026-12-13'),
    );
    expect(evil).not.toContain('<script>alert(1)</script>');
    expect(evil).not.toContain('<img onerror');
  });

  it('names no canonical on the home page, whose file is every route fallback', () => {
    const home = renderDocument(TEMPLATE.replace('<meta property="og:url" content="https://www.hausto.com/" />', ''), homePage([], null, 'd'));
    expect(home).not.toContain('rel="canonical"');
    expect(home).not.toContain('og:url');
    const withCanonical = TEMPLATE.replace('</head>', '<link rel="canonical" href="https://www.hausto.com/" /></head>');
    expect(renderDocument(withCanonical, homePage([], null, 'd'))).not.toContain('rel="canonical"');
  });

  it('hides any phone number in listing text, head and JSON-LD included', () => {
    const leaky = renderDocument(
      TEMPLATE,
      listingPage(
        listing({
          title: 'Studio LH 0901 234 567',
          description: 'Call +84 90 123 4567 or Zalo 090.123.4567, UK +44 7700 900123. Rent 15.000.000.',
          highlights: ['Hotline 0987654321'],
          location: 'Thao Dien, 0912345678, Ho Chi Minh City',
        }),
        'd',
      ),
    );
    expect(leaky).not.toMatch(/0901 234 567|123 4567|090\.123\.4567|7700 900123|0987654321|0912345678/);
    expect(leaky).toContain('[number hidden]');
    expect(leaky).toContain('Rent 15.000.000.');
  });

  it('refuses a template with no empty root', () => {
    expect(() => renderDocument('<html><head></head><body></body></html>', homePage([], null, 'x'))).toThrow();
  });
});

describe('pages', () => {
  it('home page carries the FAQ and the rents table', () => {
    const ls = [10, 20, 30].map((m, i) => listing({ id: `id-0000000${i}`, price_vnd: m * 1_000_000 }));
    const page = homePage(ls, { total_active_listings: 812, verified_last_7_days: 300 }, '2026-12-13');
    expect(page.body).toContain('812 active listings');
    expect(page.body).toContain('<td>Thu Duc</td><td>3</td><td>20.000.000 ₫</td>');
    expect(JSON.stringify(page.jsonLd)).toContain('FAQPage');
  });

  it('home and hub still render with no listings', () => {
    expect(homePage([], null, '2026-12-13').body).toContain('<h1>');
    expect(hubPage([], '2026-12-13').jsonLd).toBeUndefined();
  });

  it('uses no em dash and no booking vocabulary in what people read', () => {
    const all = [homePage([listing()], null, 'd'), hubPage([listing()], 'd'), listingPage(listing({ title: 'A — B' }), 'd')];
    for (const p of all) {
      expect(p.body + p.title + p.description).not.toMatch(/—/);
      expect(p.body).not.toMatch(/\bbook(ing|ed)?\b/i);
    }
  });
});

describe('fetchListings', () => {
  it('pages through the API and drops duplicates and bad ids', async () => {
    const calls: string[] = [];
    const pageOf = (n: number, from: number) => Array.from({ length: n }, (_, i) => listing({ id: `listing-${from + i}` }));
    const fake = (async (url: string) => {
      calls.push(url);
      const offset = Number(new URL(url).searchParams.get('offset'));
      const results =
        offset === 0 ? [...pageOf(50, 0)] : [listing({ id: 'listing-3' }), listing({ id: '../etc' }), ...pageOf(5, 100)];
      return new Response(JSON.stringify({ results, total: 57, stats: { total_active_listings: 57 } }));
    }) as unknown as typeof fetch;

    const { listings, stats } = await fetchListings(1500, () => {}, fake);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('city=hcmc');
    expect(listings).toHaveLength(55);
    expect(listings.some((l) => l.id === '../etc')).toBe(false);
    expect(stats?.total_active_listings).toBe(57);
  });

  it('throws on an error status so the caller falls back', async () => {
    const fake = (async () => new Response('no', { status: 503 })) as unknown as typeof fetch;
    await expect(fetchListings(100, () => {}, fake)).rejects.toThrow('503');
  });
});

describe('renderSitemap', () => {
  it('lists every route with an absolute URL', () => {
    const xml = renderSitemap([
      { route: '/', changefreq: 'daily', priority: 1, lastmod: '2026-12-13' },
      { route: '/property/abc', changefreq: 'daily', priority: 0.7 },
    ]);
    expect(xml).toContain('<loc>https://www.hausto.com/</loc>');
    expect(xml).toContain('<loc>https://www.hausto.com/property/abc</loc>');
    expect(xml).toContain('<priority>1.0</priority>');
  });
});
