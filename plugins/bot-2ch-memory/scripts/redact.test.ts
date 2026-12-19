import { describe, expect, it } from 'vitest';

import { redact } from './redact.ts';

const ghp = 'ghp_' + 'a'.repeat(36);
const dashes = '-'.repeat(5);
const pem = (kind: string, edge: 'BEGIN' | 'END'): string => `${dashes}${edge} ${kind}${dashes}`;
const jwt = ['eyJ' + 'hbGciOiJIUzI1NiJ9', 'eyJ' + 'zdWIiOiIxMjM0In0', 'abc' + '_DEF-123'].join('.');

describe('redact: known token shapes', () => {
  it.each([
    ['GitHub token', `token ${ghp} end`, 'token [redacted] end'],
    ['GitHub fine-grained token', `x github_pat_${'A1_'.repeat(10)} y`, 'x [redacted] y'],
    ['sk- key', `key sk-${'a1'.repeat(10)}.`, 'key [redacted].'],
    ['AWS access key', `id AKIA${'1A'.repeat(8)} ok`, 'id [redacted] ok'],
    ['Slack token', `${'xox' + 'b'}-${'1234567890-'.repeat(2)}abcdef`, '[redacted]'],
    ['JWT', `jwt ${jwt}!`, 'jwt [redacted]!'],
    ['bare Bearer', 'use Bearer abc.def-123 now', 'use [redacted] now'],
  ])('%s', (_name, input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  it('keeps short sk- strings', () => {
    expect(redact('sk-short and task-list')).toBe('sk-short and task-list');
  });

  it('keeps ghp_ strings that are too short', () => {
    expect(redact('ghp_' + 'a'.repeat(35))).toBe('ghp_' + 'a'.repeat(35));
  });
});

describe('redact: assignments', () => {
  it('keeps the key and hides the value', () => {
    expect(redact('password=hunter2')).toBe('password=[redacted]');
    expect(redact('API_KEY: abc')).toBe('API_KEY: [redacted]');
    expect(redact('db_password = "my pass"')).toBe('db_password = [redacted]');
    expect(redact('{"password": "hunter2", "n": 1}')).toBe('{"password": [redacted], "n": 1}');
    expect(redact("secret='x y' z")).toBe('secret=[redacted] z');
  });

  it('turns an exported token into KEY=[redacted]', () => {
    expect(redact(`export GITHUB_TOKEN=${ghp}`)).toBe('export GITHUB_TOKEN=[redacted]');
    expect(redact('export MY_API-KEY=abc123')).toBe('export MY_API-KEY=[redacted]');
  });

  it('is idempotent', () => {
    const once = redact(`export GITHUB_TOKEN=${ghp} password=x`);
    expect(redact(once)).toBe(once);
  });
});

describe('redact: headers, URLs and keys', () => {
  it('hides the Authorization header value', () => {
    expect(redact('curl -H "Authorization: Bearer abc123" https://example.com')).toBe('curl -H "Authorization: [redacted]" https://example.com');
    expect(redact('Authorization: Basic dXNlcjpwYXNz')).toBe('Authorization: [redacted]');
  });

  it('hides credentials in URLs', () => {
    expect(redact('git clone https://user:pass@example.com/o/r.git')).toBe('git clone https://[redacted]@example.com/o/r.git');
    expect(redact('https://example.com/a@b')).toBe('https://example.com/a@b');
  });

  it('hides a whole private key block', () => {
    const body = 'MIIEvQIBADANBgkq\nabc123==';
    const text = `before\n${pem('RSA PRIVATE KEY', 'BEGIN')}\n${body}\n${pem('RSA PRIVATE KEY', 'END')}\nafter`;
    expect(redact(text)).toBe('before\n[redacted]\nafter');
    expect(redact(`${pem('PRIVATE KEY', 'BEGIN')}\n${body}`)).toBe('[redacted]');
  });
});

describe('redact: ordinary text', () => {
  it.each(['fix the token parser', 'password reset flow', 'api_key handling', 'secret santa', 'ssh://git@example.com/r'])('leaves "%s" unchanged', (text) => {
    expect(redact(text)).toBe(text);
  });
});

describe('redact: secret-named flags', () => {
  it('hides the value after a space or =, keeping the flag', () => {
    expect(redact('gh auth login --token abc123')).toBe('gh auth login --token [redacted]');
    expect(redact('cli --api-key=abc --client-secret "a b" --password x')).toBe('cli --api-key=[redacted] --client-secret [redacted] --password [redacted]');
  });

  it('leaves similar flags alone', () => {
    expect(redact('cli --token-file path')).toBe('cli --token-file path');
    expect(redact('cli -p 8080 --tokens')).toBe('cli -p 8080 --tokens');
  });
});

describe('redact: linear time and case', () => {
  const elapsed = (f: () => unknown): number => {
    const start = performance.now();
    f();
    return performance.now() - start;
  };

  it.each([
    ['one long word', 'a'.repeat(100_000)],
    ['dotted words', 'a.'.repeat(50_000)],
    ['repeated keyword', 'token'.repeat(20_000)],
    ['repeated scheme', 'a:'.repeat(50_000)],
    ['repeated JWT head', 'eyJ'.repeat(30_000)],
    ['repeated BEGIN', 'BEGIN PRIVATE KEY '.repeat(5_000)],
  ])('finishes quickly on %s', (_name, text) => {
    expect(elapsed(() => redact(text))).toBeLessThan(200);
  });

  it('redacts a lowercase bearer token', () => {
    expect(redact('use bearer abc.def now')).toBe('use [redacted] now');
  });
});

describe('redact: long secret keys', () => {
  it('hides the value of a long env-style key', () => {
    expect(redact(`export MY_SERVICE_TOKEN_${'X'.repeat(60)}=value`)).toBe(`export MY_SERVICE_TOKEN_${'X'.repeat(60)}=[redacted]`);
  });
});

describe('redact: shell-escaped quotes', () => {
  it('hides a value in shell-escaped JSON', () => {
    expect(redact('curl -d "{\\"password\\":\\"hunter2secret\\"}" https://x')).toBe('curl -d "{\\"password\\":[redacted]}" https://x');
  });

  it('hides a double-quoted value that holds an escaped quote', () => {
    expect(redact('password="a\\"b secret" next')).toBe('password=[redacted] next');
  });

  it('hides an unterminated shell-escaped value to the end', () => {
    expect(redact('{\\"token\\":\\"abc def')).toBe('{\\"token\\":[redacted]');
  });

  it('hides a quoted value cut right after a backslash', () => {
    expect(redact('password="abc\\')).toBe('password=[redacted]');
    expect(redact('{\\"token\\":\\"abc\\')).toBe('{\\"token\\":[redacted]');
  });

  it('stays fast on long escaped values and repeated escaped openings', () => {
    const start = performance.now();
    redact('password=\\"' + 'a\\\\b '.repeat(25_000));
    redact('password="' + 'a\\"'.repeat(25_000));
    redact('\\"password\\":'.repeat(10_000));
    expect(performance.now() - start).toBeLessThan(200);
  });
});

describe('redact: unterminated quotes', () => {
  it('hides everything after an opening quote to the end', () => {
    expect(redact('token="a b c')).toBe('token=[redacted]');
    expect(redact("cli --secret 'x y")).toBe('cli --secret [redacted]');
  });

  it('stays fast on a long unterminated value and on repeated openings', () => {
    const start = performance.now();
    redact('password="' + 'a b '.repeat(25_000));
    redact('password="'.repeat(10_000));
    expect(performance.now() - start).toBeLessThan(200);
  });
});

describe('redact: every match, any case, full length', () => {
  const twice = (secret: string): string => `${secret} and ${secret}`;

  it.each([
    ['private keys', `${pem('PRIVATE KEY', 'BEGIN')}\nabc\n${pem('PRIVATE KEY', 'END')}`],
    ['URL credentials', 'https://u:p@example.com'],
    ['Authorization headers', 'Authorization: Basic abc'],
    ['Bearer tokens', 'Bearer abc'],
    ['fine-grained GitHub tokens', `github_pat_${'A1_'.repeat(10)}`],
    ['sk- keys', `sk-${'a1'.repeat(10)}`],
    ['AWS access keys', `AKIA${'1A'.repeat(8)}`],
    ['Slack tokens', `${'xox' + 'b'}-${'1234567890-'.repeat(2)}`],
    ['JWTs', jwt],
  ])('redacts both of two %s', (_name, secret) => {
    expect(redact(twice(secret))).not.toContain(secret);
  });

  it('redacts both of two secret flags and assignments, in any case', () => {
    expect(redact('--token a --TOKEN b')).toBe('--token [redacted] --TOKEN [redacted]');
    expect(redact('password=a PASSWORD=b')).toBe('password=[redacted] PASSWORD=[redacted]');
  });

  it('redacts URL credentials and Authorization headers in any case and at the start of the text', () => {
    expect(redact('https://u:p@example.com')).toBe('https://[redacted]@example.com');
    expect(redact('HTTPS://u:p@example.com')).toBe('HTTPS://[redacted]@example.com');
    expect(redact('authorization: basic abc')).toBe('authorization: [redacted]');
  });

  it('allows any spacing around the Authorization colon and scheme, and after Bearer', () => {
    expect(redact('Authorization : Basic abc')).toBe('Authorization : [redacted]');
    expect(redact('Authorization:Basic abc')).toBe('Authorization:[redacted]');
    expect(redact('Authorization: Basic  abc')).toBe('Authorization: [redacted]');
    expect(redact('use Bearer  abc now')).toBe('use [redacted] now');
    expect(redact('cli --token  abc')).toBe('cli --token  [redacted]');
  });

  it('redacts the whole of a token longer than its minimum', () => {
    expect(redact(`${ghp}bcdef end`)).toBe('[redacted] end');
    expect(redact(`sk-${'a1'.repeat(15)} end`)).toBe('[redacted] end');
  });

  it('reads apikey without a separator as a secret name', () => {
    expect(redact('apikey=abc')).toBe('apikey=[redacted]');
  });
});
