import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { describeKey, extractValues, fullKey, kindOfKey, parseNumber, singular } from '../src/values.js';

const keys = (text: string, opts = {}): string[] => extractValues(text, opts).map((v) => v.key);
const full = (text: string): string[] => extractValues(text).map(fullKey);

describe('parseNumber', () => {
  it.each([
    ['14', 14],
    ['1,200', 1200],
    ['99.9', 99.9],
    ['fourteen', 14],
    ['twenty-one', 21],
    ['thirty five', 35],
    ['a hundred', 100],
    ['two hundred and five', 205],
    ['an', 1],
  ])('%s -> %d', (raw, n) => expect(parseNumber(raw)).toBe(n));

  it.each(['twenty-ten', 'banana', 'ten-one', 'banana hundred'])('rejects %s', (raw) => expect(parseNumber(raw)).toBeNull());
});

describe('durations', () => {
  it.each([
    ['Refunds are available for 14 days.', 'dur:P14D'],
    ['Refunds are available for fourteen days.', 'dur:P14D'],
    ['You have 2 weeks to ask.', 'dur:P14D'],
    ['a 14-day window', 'dur:P14D'],
    ['within 14 calendar days', 'dur:P14D'],
    ['3 business days', 'dur:P3BD'],
    ['2 working weeks', 'dur:P10BD'],
    ['48 hours', 'dur:PT48H'],
    ['1.5 hours', 'dur:PT90M'],
    ['half a day? no: 0.5 days', 'dur:PT12H'],
    ['30 minutes', 'dur:PT30M'],
    ['12 months', 'dur:P12M'],
    ['1 year', 'dur:P1Y'],
    ['a week', 'dur:P7D'],
    ['an hour', 'dur:PT1H'],
    ['3-5 business days', 'dur:P3BD..P5BD'],
    ['between 3 and 5 days', 'dur:P3D..P5D'],
    ['3 to 5 days', 'dur:P3D..P5D'],
  ])('%s', (text, key) => expect(keys(text)).toContain(key));

  it('keeps qualifiers separate from the base key', () => {
    const [v] = extractValues('Refunds are available up to 30 days after purchase.');
    expect(v?.key).toBe('dur:P30D');
    expect(v?.qualifier).toBe('max');
    expect(fullKey(v!)).toBe('dur:P30D@max');
    expect(full('at least 7 days')).toEqual(['dur:P7D@min']);
    expect(full('30 days or more')).toEqual(['dur:P30D@min']);
    expect(full('about 2 hours')).toEqual(['dur:PT2H@approx']);
    expect(full('~2 hours')).toEqual(['dur:PT2H@approx']);
    expect(full('within 14 days')).toEqual(['dur:P14D@max']);
  });

  it('does not read number words inside other words', () => {
    expect(keys('We often days later reply')).toEqual([]);
  });
});

describe('money', () => {
  it.each([
    ['$49 per month', 'money:USD:49.00'],
    ['$49.00', 'money:USD:49.00'],
    ['USD 49', 'money:USD:49.00'],
    ['49 USD', 'money:USD:49.00'],
    ['forty-nine dollars', 'money:USD:49.00'],
    ['€20', 'money:EUR:20.00'],
    ['£10.50', 'money:GBP:10.50'],
    ['$1,200', 'money:USD:1200.00'],
    ['$1.2k', 'money:USD:1200.00'],
    ['A$15', 'money:AUD:15.00'],
  ])('%s', (text, key) => expect(keys(text)).toContain(key));

  it('honours the site dollar currency', () => {
    expect(keys('$15', { dollarCurrency: 'AUD' })).toEqual(['money:AUD:15.00']);
  });

  it('captures qualifiers', () => {
    expect(full('up to $500')).toEqual(['money:USD:500.00@max']);
  });
});

describe('percent, size, quantity', () => {
  it.each([
    ['20% off', 'pct:20'],
    ['99.9 percent uptime', 'pct:99.9'],
    ['ten per cent', 'pct:10'],
    ['100 GB storage', 'size:MB:100000'],
    ['1 TB', 'size:MB:1000000'],
    ['500 megabytes', 'size:MB:500'],
    ['5 users', 'qty:user:5'],
    ['up to 10 active users', 'qty:user:10'],
    ['3 projects', 'qty:project:3'],
    ['50 API calls', 'qty:api:50'],
    ['two replies', 'qty:reply:2'],
    ['10k requests', 'qty:request:10000'],
  ])('%s', (text, key) => expect(keys(text)).toContain(key));

  it('reads table cells rendered as "Label: value"', () => {
    expect(keys('Plan: Standard | Users: 5')).toEqual(['tier:standard', 'qty:user:5']);
  });

  it('keeps "or more" as a qualifier rather than a unit', () => {
    expect(full('5 users or more')).toEqual(['qty:user:5@min']);
  });

  it('ignores numbers followed by non-unit words', () => {
    expect(keys('Step 3 and 4')).toEqual([]);
  });

  it('singularises', () => {
    expect(singular('licenses')).toBe('license');
    expect(singular('policies')).toBe('policy');
    expect(singular('boxes')).toBe('box');
    expect(singular('status')).toBe('status');
    expect(singular('gb')).toBe('gb');
  });
});

describe('dates, times, days', () => {
  it.each([
    ['2026-11-12', 'date:2026-11-12'],
    ['12 November 2026', 'date:2026-11-12'],
    ['12th of Nov', 'date:--11-12'],
    ['November 12, 2026', 'date:2026-11-12'],
    ['Nov. 12', 'date:--11-12'],
    ['November 2026', 'date:2026-11'],
    ['11/12/2026', 'date:2026-11-12'],
    ['25/12/2026', 'date:2026-12-25'],
    ['9am', 'time:09:00'],
    ['5:30 pm', 'time:17:30'],
    ['12am', 'time:00:00'],
    ['12 p.m.', 'time:12:00'],
    ['17:00', 'time:17:00'],
    ['noon', 'time:12:00'],
    ['Monday to Friday', 'days:MON-FRI'],
    ['Mon-Fri', 'days:MON-FRI'],
    ['weekdays', 'days:MON-FRI'],
    ['weekends', 'days:SAT-SUN'],
    ['24/7', 'days:24x7'],
    ['on Saturdays', 'days:SAT'],
  ])('%s', (text, key) => expect(keys(text)).toContain(key));

  it('reads numeric dates in DMY when configured', () => {
    expect(keys('03/04/2026', { dateOrder: 'DMY' })).toEqual(['date:2026-04-03']);
    expect(keys('03/04/2026')).toEqual(['date:2026-03-04']);
  });

  it('rejects impossible dates and times', () => {
    expect(keys('2026-13-01')).not.toContain('date:2026-13-01');
    expect(keys('13pm')).toEqual([]);
  });

  it('reads support hours', () => {
    expect(keys('Support is available 9am-5pm ET, Monday to Friday.')).toEqual(['time:09:00', 'time:17:00', 'days:MON-FRI']);
  });
});

describe('versions, tiers, contact values', () => {
  it.each([
    ['v2.3', 'ver:2.3'],
    ['version 2', 'ver:2'],
    ['2.3.1', 'ver:2.3.1'],
    ['the Premium plan', 'tier:premium'],
    ['the free plan', 'tier:free'],
    ['https://Example.com/wiki/spaces/KB/pages/123/', 'url:example.com/wiki/spaces/KB/pages/123'],
    ['Mail Support@Example.com.', 'email:support@example.com'],
    ['call +1 (555) 123-4567', 'phone:+15551234567'],
    ['call 555-123-4567', 'phone:5551234567'],
  ])('%s', (text, key) => expect(keys(text)).toContain(key));

  it('treats a sentence-initial adjective as a word, not a plan', () => {
    expect(keys('Free returns are offered.')).toEqual([]);
    expect(keys('Standard support is offered.')).toEqual([]);
    expect(keys('SSO is available on Standard.')).toEqual(['tier:standard']);
  });

  it('uses the site vocabulary', () => {
    expect(keys('SSO is on Galaxy', { tierVocabulary: ['Galaxy', 'Nebula'] })).toEqual(['tier:galaxy']);
    expect(keys('SSO is on Premium', { tierVocabulary: [] })).toEqual([]);
  });

  it('strips trailing punctuation from URLs', () => {
    expect(keys('See https://x.io/a/b).')).toEqual(['url:x.io/a/b']);
  });
});

describe('offsets and describeKey', () => {
  it('returns exact offsets', () => {
    const text = 'Refunds within 30 days of purchase.';
    const [v] = extractValues(text);
    expect(text.slice(v!.start, v!.end)).toBe(v!.raw);
    expect(v!.raw).toBe('within 30 days');
  });

  it.each([
    ['dur:P14D', '14 days'],
    ['dur:P1D', '1 day'],
    ['dur:P3BD..P5BD', '3 business days to 5 business days'],
    ['dur:PT48H', '48 hours'],
    ['dur:PT30M', '30 minutes'],
    ['dur:P12M', '12 months'],
    ['dur:P2Y', '2 years'],
    ['money:USD:49.00', '$49'],
    ['money:EUR:10.50', '10.50 EUR'],
    ['pct:20', '20%'],
    ['qty:user:5', '5 users'],
    ['qty:user:1', '1 user'],
    ['qty:reply:2', '2 replies'],
    ['qty:box:2', '2 boxes'],
    ['size:MB:100000', '100 GB'],
    ['size:MB:500', '500 MB'],
    ['tier:premium', 'Premium'],
    ['time:09:00', '09:00'],
    ['days:MON-FRI', 'Monday to Friday'],
    ['days:24x7', '24/7'],
    ['ver:2.3', 'v2.3'],
    ['email:a@b.co', 'a@b.co'],
    ['dur:weird', 'weird'],
  ])('%s -> %s', (key, text) => expect(describeKey(key)).toBe(text));

  it('maps key prefixes to kinds', () => {
    expect(kindOfKey('dur:P1D')).toBe('duration');
    expect(kindOfKey('zzz:1')).toBeNull();
  });
});

describe('property: equivalent phrasings share a key', () => {
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
    'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  const toWords = (n: number): string => (n < 20 ? words[n]! : tens[Math.floor(n / 10)]! + (n % 10 ? `-${words[n % 10]}` : ''));

  it('digits, words and hyphenated adjectives agree for days', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 99 }), (n) => {
        const a = keys(`for ${n} days`);
        const b = keys(`for ${toWords(n)} days`);
        const c = keys(`a ${n}-day window`);
        return a[0] === `dur:P${n}D` && b[0] === a[0] && c[0] === a[0];
      }),
    );
  });

  it('weeks equal seven times as many days', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 52 }), (w) => keys(`${w} weeks`)[0] === keys(`${w * 7} days`)[0]));
  });

  it('money formats agree', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 99999 }), (n) => {
        const k = `money:USD:${n.toFixed(2)}`;
        return keys(`$${n}`)[0] === k && keys(`${n} USD`)[0] === k && keys(`$${n.toLocaleString('en-US')}.00`)[0] === k;
      }),
    );
  });

  it('describeKey round-trips through extractValues for durations, money, quantities and percents', () => {
    const arb = fc.oneof(
      fc.integer({ min: 2, max: 400 }).map((n) => `dur:P${n}D`),
      fc.integer({ min: 2, max: 9999 }).map((n) => `money:USD:${n}.00`),
      fc.integer({ min: 2, max: 500 }).map((n) => `qty:seat:${n}`),
      fc.integer({ min: 1, max: 100 }).map((n) => `pct:${n}`),
    );
    fc.assert(fc.property(arb, (key) => keys(describeKey(key))[0] === key));
  });
});
