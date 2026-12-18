import { describe, expect, it } from 'vitest';
import { scanText } from './deployment-values';

// Fixtures are assembled from pieces so this file never trips the check it tests.
const AUTHOR = ['napo', 'chaan'].join('');
const hex32 = '0123456789abcdef'.repeat(2);
const uuid = ['01234567', '89ab', 'cdef', '0123', '456789abcdef'].join('-');
const at = '@';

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

  it('skips binary content', () => {
    expect(scanText('logo.png', `\u0000${hex32}`)).toEqual([]);
  });
});
