import { describe, expect, it } from 'vitest';
import { checkURL, isPublicAddress, parseIPv4, parseIPv6 } from './ip-guard';

describe('parseIPv4', () => {
  it.each([
    ['1.2.3.4', [1, 2, 3, 4]],
    ['255.255.255.255', [255, 255, 255, 255]],
    ['0.0.0.0', [0, 0, 0, 0]],
    ['256.1.1.1', undefined],
    ['01.2.3.4', undefined],
    ['1.2.3', undefined],
    ['1.2.3.4.5', undefined],
    ['1.2.3.x', undefined],
    ['1000.1.1.1', undefined],
  ])('%s', (text, octets) => {
    expect(parseIPv4(text)).toEqual(octets);
  });
});

describe('parseIPv6', () => {
  it.each([
    ['::1', [0, 0, 0, 0, 0, 0, 0, 1]],
    ['::', [0, 0, 0, 0, 0, 0, 0, 0]],
    ['2606:4700::1111', [0x2606, 0x4700, 0, 0, 0, 0, 0, 0x1111]],
    ['1:2:3:4:5:6:7:8', [1, 2, 3, 4, 5, 6, 7, 8]],
    ['FE80::1', [0xfe80, 0, 0, 0, 0, 0, 0, 1]],
    ['::ffff:127.0.0.1', [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]],
    ['1:2:3:4:5:6:7::', [1, 2, 3, 4, 5, 6, 7, 0]],
    ['1:2:3:4:5:6:7:8:9', undefined],
    ['1:2:3:4:5:6:7', undefined],
    ['1:2:3:4:5:6:7:8::', undefined],
    ['1::2::3', undefined],
    ['12345::', undefined],
    ['g::', undefined],
    ['1:zz::', undefined],
    ['::zz', undefined],
    ['::ffff:300.0.0.1', undefined],
  ])('%s', (text, groups) => {
    expect(parseIPv6(text)).toEqual(groups);
  });
});

describe('isPublicAddress', () => {
  it.each([
    '0.0.0.0',
    '0.255.255.255',
    '10.0.0.1',
    '10.255.255.255',
    '100.64.0.1',
    '100.127.255.255',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.8',
    '192.0.2.1',
    '192.88.99.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.19.255.255',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '239.255.255.255',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:10.1.2.3',
    '::ffff:7f00:1',
    '::127.0.0.1',
    '64:ff9b::a9fe:a9fe',
    'fc00::1',
    'fdff::1',
    'fe80::1',
    'febf::1',
    'fec0::1',
    'feff::1',
    'ff02::1',
    '2001:db8::1',
    '2001::1',
    '2002:7f00:1::',
    '2002:c0a8:101::',
    '::ffff:0:7f00:1',
    '::ffff:0:a00:1',
    '64:ff9b:1::a00:1',
    '64:ff9b:1::808:808',
    '100::1',
    '1::1',
    '1fff::1',
    '4000::1',
    'fbff::1',
    'fe7f::1',
    'fe00::1',
    'e000::1',
    'not-an-ip',
    '1.2.3',
  ])('rejects %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    '1.1.1.1',
    '8.8.8.8',
    '9.255.255.255',
    '11.0.0.0',
    '100.63.255.255',
    '100.128.0.0',
    '126.255.255.255',
    '128.0.0.0',
    '169.253.255.255',
    '169.255.0.0',
    '172.15.255.255',
    '172.32.0.0',
    '192.167.255.255',
    '192.169.0.0',
    '198.17.255.255',
    '198.20.0.0',
    '223.255.255.255',
    '2606:4700::1111',
    '::ffff:1.1.1.1',
    '64:ff9b::808:808',
    '2002:808:808::',
    '2001:1::1',
    '2002:c000:100::',
    '::ffff:0:808:808',
    '2000::1',
    '3fff:ffff::1',
  ])('accepts %s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});

describe('checkURL', () => {
  it.each([
    ['https://example.com/a.png', { kind: 'name', hostname: 'example.com' }],
    ['https://example.com:443/a.png', { kind: 'name', hostname: 'example.com' }],
    ['https://1.1.1.1/x', { kind: 'address', address: '1.1.1.1' }],
    ['https://[::1]/x', { kind: 'address', address: '::1' }],
    ['https://127.1/x', { kind: 'address', address: '127.0.0.1' }],
    ['http://example.com/x', { kind: 'unsafe' }],
    ['https://example.com:8443/x', { kind: 'unsafe' }],
    ['https://user@example.com/x', { kind: 'unsafe' }],
    ['https://:pw@example.com/x', { kind: 'unsafe' }],
    ['https://localhost/x', { kind: 'unsafe' }],
    ['https://a.localhost/x', { kind: 'unsafe' }],
    ['https://intranet/x', { kind: 'unsafe' }],
    ['ftp://example.com/x', { kind: 'unsafe' }],
  ])('%s', (raw, check) => {
    expect(checkURL(new URL(raw))).toEqual(check);
  });
});
