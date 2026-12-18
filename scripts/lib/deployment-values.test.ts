import { describe, expect, it } from 'vitest';
import { scanText } from './deployment-values';

// Fixtures are assembled from pieces so this file never trips the check it tests.
const AUTHOR = ['napo', 'chaan'].join('');
const hex32 = '0123456789abcdef'.repeat(2);
const uuid = ['01234567', '89ab', 'cdef', '0123', '456789abcdef'].join('-');
const at = '@';
const ACCESS = ['cloudflare', 'access'].join('');
const WORKERS = ['workers', 'dev'].join('.');
const PATTERN = ['"pat', 'tern"'].join('');
const DOMAINS_VAR = ['BOT2CH_', 'DOMAINS'].join('');
const DOMAINS_KEY = ['dom', 'ains'].join('');
const R2_HOST = ['r2', 'cloudflarestorage', 'com'].join('.');
const R2_SECRET = ['R2_SECRET', 'ACCESS_KEY'].join('_');

describe('scanText', () => {
  it('finds nothing in generic text', () => {
    expect(scanText('README.md', 'Deploy to <your-host> with your own database_id.\nnamespace_id: "1001"')).toEqual([]);
  });

  it.each([
    [`bot-2ch.${AUTHOR}.dev`, `see https://bot-2ch.${AUTHOR}.dev/mcp`],
    [`${AUTHOR}.dev`, `apex ${AUTHOR}.dev here`],
    [`a.b.${AUTHOR.toUpperCase()}.COM`, `upper a.b.${AUTHOR.toUpperCase()}.COM`],
  ])("finds the author's host %s", (match, line) => {
    expect(scanText('x.md', line)).toEqual([{ file: 'x.md', line: 1, rule: 'author-host', match }]);
  });

  it("ignores the author's name outside a host", () => {
    expect(scanText('x.md', `/Users/${AUTHOR}/repo and ${AUTHOR}-mcp`)).toEqual([]);
  });

  it('finds a 32-hex id and reports its line', () => {
    expect(scanText('wrangler.jsonc', `{\n  "account_id": "${hex32}"\n}`)).toEqual([{ file: 'wrangler.jsonc', line: 2, rule: 'hex-id', match: hex32 }]);
    expect(scanText('x', `id ${hex32.toUpperCase()}`)).toEqual([{ file: 'x', line: 1, rule: 'hex-id', match: hex32.toUpperCase() }]);
  });

  it('ignores hex runs that are longer or shorter than 32', () => {
    expect(scanText('x', `sha256 ${hex32}${hex32}\nshort ${hex32.slice(1)}\nlong ${hex32}0`)).toEqual([]);
  });

  it.each([`"database_id": "${uuid}"`, `preview_database_id = "${uuid}"`, `CLOUDFLARE_ACCOUNT_ID=${uuid}`, `zone_id: '${uuid.toUpperCase()}'`])('finds a resource UUID in %s', (line) => {
    expect(scanText('x', line)).toEqual([{ file: 'x', line: 1, rule: 'resource-uuid', match: expect.stringMatching(/^[0-9a-f-]{36}$/i) }]);
  });

  it('ignores a UUID that is not a resource id (drizzle snapshot ids)', () => {
    expect(scanText('x', `"id": "${uuid}",\n"prevId": "${uuid}"`)).toEqual([]);
  });

  it.each([`alice${at}gmail.com`, `first.last+tag${at}mail.co.jp`, `noreplyx${at}example.dev`, `notnoreply${at}example.dev`])('finds the email %s', (email) => {
    expect(scanText('x', `contact ${email}.`)).toEqual([{ file: 'x', line: 1, rule: 'email', match: email }]);
  });

  it.each([
    `noreply${at}anthropic.com`,
    `no-reply${at}example.dev`,
    `NoReply${at}x.io`,
    `12345+someone${at}users.noreply.github.com`,
    `bot${at}example.com`,
    `a${at}example.org`,
    `a${at}example.net`,
    `bot${at}example.test`,
    `a${at}mail.example`,
    `a${at}host.invalid`,
    `a${at}box.localhost`,
    `a${at}sub.example.com`,
  ])('allows the placeholder or noreply address %s', (email) => {
    expect(scanText('x', email)).toEqual([]);
  });

  it('does not treat a domain that only ends like a reserved one as reserved', () => {
    expect(scanText('x', `a${at}notexample.com b${at}mytest`)).toEqual([{ file: 'x', line: 1, rule: 'email', match: `a${at}notexample.com` }]);
  });

  it('ignores package specifiers and scoped names', () => {
    expect(scanText('x', '"@mizchi/mutator": "0.5.5", react@19.2.3, wrangler@4.176.0')).toEqual([]);
  });

  it('reports every finding on a line, in order', () => {
    expect(scanText('x', `${hex32} and alice${at}gmail.com`).map((finding) => finding.rule)).toEqual(['hex-id', 'email']);
    expect(scanText('x', `alice${at}gmail.com ${hex32} x.${AUTHOR}.dev`).map((finding) => finding.rule)).toEqual(['email', 'hex-id', 'author-host']);
  });

  it.each([
    ['an id glued after an underscore', `acct_${hex32}`, hex32],
    ['an id glued before an underscore', `${hex32}_x`, hex32],
  ])('finds a 32-hex id: %s', (_name, line, match) => {
    expect(scanText('x', line)).toEqual([{ file: 'x', line: 1, rule: 'hex-id', match }]);
  });

  it('ignores a 32-hex run inside a longer word', () => {
    expect(scanText('x', `g${hex32} ${hex32}g`)).toEqual([]);
  });

  it.each([`ACCESS_AUD = ${hex32}${hex32}`, `ACCESS_AUD=${hex32}${hex32}`, `"ACCESS_AUD": "${hex32}${hex32}"`, `access_aud: '${hex32}${hex32}'`])('finds an Access AUD tag in %s', (line) => {
    expect(scanText('x', line)).toEqual([{ file: 'x', line: 1, rule: 'access-aud', match: `${hex32}${hex32}` }]);
  });

  it('ignores a placeholder AUD and a sha256 that is no AUD', () => {
    expect(
      scanText(
        'x',
        `ACCESS_AUD=<your-aud>
sha256 ${hex32}${hex32}`,
      ),
    ).toEqual([]);
  });

  it.each([
    ['access-team', `https://acme-corp.${ACCESS}.com/cdn-cgi`, `acme-corp.${ACCESS}.com`],
    ['workers-dev', `https://bot-2ch.acme.${WORKERS}/mcp`, `bot-2ch.acme.${WORKERS}`],
    ['route-host', `"routes": [{ ${PATTERN}: "bbs.acme.dev", "custom_domain": true }]`, 'bbs.acme.dev'],
    ['route-host', `{ ${PATTERN}: "*.acme.dev/*", "zone_name": "x" }`, '*.acme.dev/*'],
    ['route-host', `${PATTERN}:"bbs.acme.dev/api/*"`, 'bbs.acme.dev/api/*'],
    ['route-host', `${PATTERN} : "BBS.ACME.DEV"`, 'BBS.ACME.DEV'],
    ['access-team', `ACME.${ACCESS.toUpperCase()}.COM`, `ACME.${ACCESS.toUpperCase()}.COM`],
    ['workers-dev', `BOT.ACME.${WORKERS.toUpperCase()}`, `BOT.ACME.${WORKERS.toUpperCase()}`],
  ] as const)('finds a %s in %s', (rule, line, match) => {
    expect(scanText('x', line)).toEqual([{ file: 'x', line: 1, rule, match }]);
  });

  it.each([
    'https://<your-team>.cloudflareaccess.com',
    'https://example.cloudflareaccess.com',
    'https://test.cloudflareaccess.com',
    '<worker>.<your-subdomain>.workers.dev',
    'bot-2ch.<your-subdomain>.workers.dev',
    '"pattern": "<your-host>"',
    '"pattern": "^[a-z0-9-]{2,32}$"',
    '"pattern": "bbs.example.com"',
    '"pattern": "*.example.com/*"',
    '"pattern": "bbs.example.com/api/*"',
  ])('allows the placeholder %s', (line) => {
    expect(scanText('x', line)).toEqual([]);
  });

  it.each([`--database-id  ${uuid}`, `--database-id ${uuid}`, `"databaseId": "${uuid}"`, `DATABASE-ID=${uuid}`, `accountId: '${uuid}'`, `zoneid ${uuid}`])('finds a resource UUID in %s', (line) => {
    expect(scanText('x', line)).toEqual([{ file: 'x', line: 1, rule: 'resource-uuid', match: uuid }]);
  });

  // cloudflare.config.ts reads these from BOT2CH_* variables; a committed value would be a leak.
  it.each([`BOT2CH_D1_ID=${uuid}`, `export BOT2CH_D1_ID="${uuid}"`, `d1_id: '${uuid}'`, `d1ID: '${uuid}'`])('finds a D1 id in %s', (line) => {
    expect(scanText('x', line)).toEqual([{ file: 'x', line: 1, rule: 'resource-uuid', match: uuid }]);
  });

  it.each(['00000000-0000-4000-8000-000000000000', '00000000-0000-0000-0000-000000000000', '00000000-0000-4000-B000-000000000000'])('allows the placeholder D1 id %s', (placeholder) => {
    expect(scanText('x', `export const LOCAL_D1_ID = '${placeholder}';\nBOT2CH_D1_ID=${placeholder}`)).toEqual([]);
  });

  it.each([
    [`${DOMAINS_VAR}=bbs.acme.dev`, 'bbs.acme.dev'],
    [`export ${DOMAINS_VAR}="BBS.ACME.DEV,other.acme.dev"`, 'BBS.ACME.DEV'],
    [`${DOMAINS_KEY}: ['bbs.acme.dev'],`, 'bbs.acme.dev'],
    [`${DOMAINS_KEY}: [ "bbs.acme.dev", "x.acme.dev" ]`, 'bbs.acme.dev'],
    [`${DOMAINS_VAR} = bbs.acme.dev`, 'bbs.acme.dev'],
    [`${DOMAINS_KEY} : ['bbs.acme.dev']`, 'bbs.acme.dev'],
    [`${DOMAINS_KEY}:['bbs.acme.dev']`, 'bbs.acme.dev'],
  ])('finds a custom domain in %s', (line, match) => {
    expect(scanText('x', line)).toEqual([{ file: 'x', line: 1, rule: 'route-host', match }]);
  });

  it.each(['BOT2CH_DOMAINS=<your-host>', 'BOT2CH_DOMAINS=bbs.example.com', "domains: ['bbs.example.com']", 'domains: [...deployment.domains],', 'BOT2CH_DOMAINS=', "domains: ['localhost']"])(
    'allows the custom domain placeholder %s',
    (line) => {
      expect(scanText('x', line)).toEqual([]);
    },
  );

  it.each([
    [`https://acme-account.${R2_HOST}/files/x`, `acme-account.${R2_HOST}`],
    [`BUCKET.ACME.${R2_HOST.toUpperCase()}`, `BUCKET.ACME.${R2_HOST.toUpperCase()}`],
    [`https://notexample.${R2_HOST}`, `notexample.${R2_HOST}`],
    [`https://example.acme.${R2_HOST}`, `example.acme.${R2_HOST}`],
  ])('finds an R2 S3 endpoint in %s', (line, match) => {
    expect(scanText('x', line)).toEqual([{ file: 'x', line: 1, rule: 'r2-endpoint', match }]);
  });

  it.each([
    `https://<your-account-id>.${R2_HOST}`,
    `https://example-account.${R2_HOST}/b/k`,
    `https://example.${R2_HOST}`,
    `https://EXAMPLE-ACCOUNT.${R2_HOST}`,
    `https://\${'{accountID}'}.${R2_HOST}`,
  ])('allows the R2 endpoint placeholder %s', (line) => {
    expect(scanText('x', line)).toEqual([]);
  });

  it.each([
    [`${R2_SECRET}=${hex32}${hex32}`, `${hex32}${hex32}`],
    [`${R2_SECRET}: "${hex32}${hex32}"`, `${hex32}${hex32}`],
    [`export ${R2_SECRET}='${hex32}${hex32}'`, `${hex32}${hex32}`],
    [`"${R2_SECRET}": "${hex32}${hex32}"`, `${hex32}${hex32}`],
    [`${R2_SECRET} = ${hex32}${hex32}`, `${hex32}${hex32}`],
    [`${R2_SECRET.toLowerCase()}=${hex32.toUpperCase()}${hex32}`, `${hex32.toUpperCase()}${hex32}`],
  ])('finds an R2 secret access key in %s', (line, match) => {
    expect(scanText('x', line)).toEqual([{ file: 'x', line: 1, rule: 'r2-secret', match }]);
  });

  it('allows the R2 secret placeholder', () => {
    expect(scanText('x', `${R2_SECRET}=<your-r2-secret-access-key>`)).toEqual([]);
  });

  it('skips binary content', () => {
    expect(scanText('logo.png', `\u0000${hex32}`)).toEqual([]);
  });
});
