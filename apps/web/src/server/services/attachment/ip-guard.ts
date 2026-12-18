// SSRF guard for upload_attachment({ url }) (design spec §5): only https on the default port, no credentials,
// and a host whose every address is public. Addresses that are not public: unspecified, loopback, private,
// carrier-grade NAT, link-local, multicast, reserved, documentation and benchmarking ranges, and the IPv6
// forms that embed an IPv4 address (mapped, NAT64) are judged by that address.

type V4Range = readonly [prefix: readonly number[], bits: number];

const BLOCKED_V4: readonly V4Range[] = [
  [[0], 8],
  [[10], 8],
  [[100, 64], 10],
  [[127], 8],
  [[169, 254], 16],
  [[172, 16], 12],
  [[192, 0, 0], 24],
  [[192, 0, 2], 24],
  [[192, 88, 99], 24],
  [[192, 168], 16],
  [[198, 18], 15],
  [[198, 51, 100], 24],
  [[203, 0, 113], 24],
  [[224], 4],
  [[240], 4],
];

const V4_PART = /^(0|[1-9][0-9]{0,2})$/;

/** Dotted-quad IPv4 (canonical decimal parts only), or undefined. */
export const parseIPv4 = (text: string): readonly number[] | undefined => {
  const parts = text.split('.');
  if (parts.length !== 4 || !parts.every((part) => V4_PART.test(part))) return undefined;
  const octets = parts.map(Number);
  return octets.every((octet) => octet <= 255) ? octets : undefined;
};

const toV4Number = (octets: readonly number[]): number => octets.reduce((acc, octet) => acc * 256 + octet, 0);

const inV4Range = (address: number, [prefix, bits]: V4Range): boolean => {
  const base = toV4Number([...prefix, 0, 0, 0, 0].slice(0, 4));
  const size = 2 ** (32 - bits);
  return address >= base && address < base + size;
};

const isPublicV4 = (octets: readonly number[]): boolean => {
  const address = toV4Number(octets);
  return !BLOCKED_V4.some((range) => inV4Range(address, range));
};

const HEXTET = /^[0-9a-f]{1,4}$/;

const parseHextets = (text: string): readonly number[] | undefined =>
  text === '' ? [] : text.split(':').every((part) => HEXTET.test(part)) ? text.split(':').map((part) => Number.parseInt(part, 16)) : undefined;

/** A trailing dotted quad becomes two hextets (`::ffff:1.2.3.4`). */
const expandTail = (text: string): string | undefined => {
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (!tail.includes('.')) return text;
  const octets = parseIPv4(tail);
  if (octets === undefined) return undefined;
  const [a = 0, b = 0, c = 0, d = 0] = octets;
  return `${text.slice(0, lastColon + 1)}${(a * 256 + b).toString(16)}:${(c * 256 + d).toString(16)}`;
};

/** Eight 16-bit groups of an IPv6 address (with at most one `::`), or undefined. */
export const parseIPv6 = (raw: string): readonly number[] | undefined => {
  const text = expandTail(raw.toLowerCase());
  if (text === undefined) return undefined;
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const [head = '', tail] = halves;
  const left = parseHextets(head);
  const right = tail === undefined ? [] : parseHextets(tail);
  if (left === undefined || right === undefined) return undefined;
  const missing = 8 - left.length - right.length;
  if (tail === undefined ? missing !== 0 : missing < 1) return undefined;
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
};

const startsWith = (groups: readonly number[], prefix: readonly number[]): boolean => prefix.every((group, index) => groups[index] === group);

const embeddedV4 = (groups: readonly number[]): readonly number[] => {
  const [high = 0, low = 0] = groups.slice(6);
  return [high >> 8, high & 0xff, low >> 8, low & 0xff];
};

/** First-group masks of non-public IPv6 blocks: fc00::/7 unique local, fe80::/10 link-local, fec0::/10 site-local, ff00::/8 multicast. */
const BLOCKED_V6_FIRST: readonly (readonly [mask: number, value: number])[] = [
  [0xfe00, 0xfc00],
  [0xffc0, 0xfe80],
  [0xffc0, 0xfec0],
  [0xff00, 0xff00],
];

/** ::ffff:a.b.c.d (mapped), ::a.b.c.d (compatible) and 64:ff9b::/96 (NAT64) carry an IPv4 in the last 32 bits. */
const embedsV4 = (groups: readonly number[]): boolean => startsWith(groups, [0, 0, 0, 0, 0, 0xffff]) || startsWith(groups, [0, 0, 0, 0, 0, 0]) || startsWith(groups, [0x64, 0xff9b, 0, 0, 0, 0]);

/** 2002::/16 (6to4) carries an IPv4 in groups 1 and 2. */
const sixToFourV4 = (groups: readonly number[]): readonly number[] => [groups[1] ?? 0, groups[2] ?? 0].flatMap((group) => [group >> 8, group & 0xff]);

const isPublicV6 = (groups: readonly number[]): boolean => {
  if (embedsV4(groups)) return isPublicV4(embeddedV4(groups));
  if (startsWith(groups, [0x2002])) return isPublicV4(sixToFourV4(groups));
  const first = groups[0] ?? 0;
  if (BLOCKED_V6_FIRST.some(([mask, value]) => (first & mask) === value)) return false;
  // 2001:db8::/32 documentation; 2001::/32 Teredo hides the peer.
  return !startsWith(groups, [0x2001, 0x0db8]) && !startsWith(groups, [0x2001, 0]);
};

/** `true` only for a well-formed public IPv4 or IPv6 address. */
export const isPublicAddress = (address: string): boolean => {
  const v4 = parseIPv4(address);
  if (v4 !== undefined) return isPublicV4(v4);
  const v6 = parseIPv6(address);
  return v6 !== undefined && isPublicV6(v6);
};

export type HostCheck = { readonly kind: 'unsafe' } | { readonly kind: 'address'; readonly address: string } | { readonly kind: 'name'; readonly hostname: string };

/** What the URL alone says: unsafe, an IP literal to judge, or a name to resolve. */
export const checkURL = (url: URL): HostCheck => {
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') return { kind: 'unsafe' };
  const host = url.hostname;
  if (host.startsWith('[')) return { kind: 'address', address: host.slice(1, -1) };
  if (parseIPv4(host) !== undefined) return { kind: 'address', address: host };
  // A single label (`localhost`, `intranet`) is never a public name.
  if (host.endsWith('.localhost') || !host.includes('.')) return { kind: 'unsafe' };
  return { kind: 'name', hostname: host };
};
