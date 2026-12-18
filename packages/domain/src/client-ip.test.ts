import { describe, expect, it } from 'vitest';
import { clientNetwork } from './client-ip';

describe('clientNetwork: the network one client holds (an IPv6 /64, an IPv4 address)', () => {
  it.each([
    ['an IPv4 address as it is', '203.0.113.7', '203.0.113.7'],
    ['an IPv6 address to its /64', '2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['another address of the same /64 to the same key', '2001:db8:1:2:ffff:ffff:ffff:ffff', '2001:db8:1:2::/64'],
    ['a :: in the interface id', '2001:db8::1', '2001:db8:0:0::/64'],
    ['a :: in the prefix', '2001:db8::5:6:7:8', '2001:db8:0:0::/64'],
    ['a :: at the start', '::1', '0:0:0:0::/64'],
    ['a :: at the end', '2001:db8:1:2::', '2001:db8:1:2::/64'],
    ['leading zeros and upper case', '2001:0DB8:00A0:0000:1:2:3:4', '2001:db8:a0:0::/64'],
    ['a zone id dropped', 'fe80::1%eth0', 'fe80:0:0:0::/64'],
    ['an IPv4-mapped address to its IPv4', '::ffff:203.0.113.7', '203.0.113.7'],
    ['an IPv4-mapped address in hex to its IPv4', '::ffff:cb00:7107', '203.0.113.7'],
    ['a :: standing for one group', '1:2:3::5:6:7:8', '1:2:3:0::/64'],
    ['an IPv4-mapped address with multi-digit octets', '::ffff:203.10.113.70', '203.10.113.70'],
    ['the highest octet', '::ffff:1.2.3.255', '1.2.3.255'],
    ['an IPv4 tail in a non-mapped address to its /64', '1::ffff:1.2.3.4', '1:0:0:0::/64'],
    ['an embedded IPv4 in another prefix to its /64', '64:ff9b::203.0.113.7', '64:ff9b:0:0::/64'],
    ['an unparseable value as it is: too many groups', '1:2:3:4:5:6:7:8:9', '1:2:3:4:5:6:7:8:9'],
    ['an unparseable value as it is: two ::', '1::2::3', '1::2::3'],
    ['an unparseable value as it is: a bad group', '2001:db8::xyz', '2001:db8::xyz'],
    ['an unparseable value as it is: too few groups', '1:2:3', '1:2:3'],
    ['an unparseable value as it is: a group too long', '12345::1', '12345::1'],
    ['an unparseable value as it is: a bad embedded IPv4', '::ffff:1.2.3', '::ffff:1.2.3'],
    ['an unparseable value as it is: an octet past 255', '::ffff:1.2.3.256', '::ffff:1.2.3.256'],
    ['an unparseable value as it is: text before the IPv4', '::ffff:x1.2.3.4', '::ffff:x1.2.3.4'],
    ['an unparseable value as it is: text after the IPv4', '::ffff:1.2.3.4x', '::ffff:1.2.3.4x'],
    ['an unparseable value as it is: :: standing for no group', '1:2:3:4::5:6:7:8', '1:2:3:4::5:6:7:8'],
  ])('%s', (_name, ip, expected) => {
    expect(clientNetwork(ip)).toBe(expected);
  });
});
