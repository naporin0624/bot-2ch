// Per-client limits (search, WebSocket connections) key on the network a client holds, not its address: an IPv6
// client usually gets a /64 or more and can use a fresh address per request. An IPv4-mapped IPv6 address is its
// IPv4. A value that is not an IP address is kept as it is.

const GROUP = /^[0-9a-f]{1,4}$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** The two 16-bit groups of a dotted IPv4 tail; none when it is not one. */
const ipv4Groups = (tail: string): readonly number[] | undefined => {
  const octets = IPV4.exec(tail)?.slice(1).map(Number);
  if (octets === undefined || octets.some((octet) => octet > 255)) return undefined;
  const [a = 0, b = 0, c = 0, d = 0] = octets;
  return [a * 256 + b, c * 256 + d];
};

/** The groups of one side of a `::` (an IPv4 tail allowed last); none when one is malformed. */
const sideGroups = (side: string): readonly number[] | undefined => {
  if (side === '') return [];
  const parts = side.split(':');
  const last = parts.at(-1) ?? '';
  const tail = last.includes('.') ? ipv4Groups(last) : [];
  const heads = last.includes('.') ? parts.slice(0, -1) : parts;
  if (tail === undefined || heads.some((part) => !GROUP.test(part))) return undefined;
  return [...heads.map((part) => Number.parseInt(part, 16)), ...tail];
};

/** The 8 groups of an IPv6 address (lower case, no zone); none when it is not one. */
const ipv6Groups = (ip: string): readonly number[] | undefined => {
  const sides = ip.split('::');
  if (sides.length > 2) return undefined;
  const [left = '', right] = sides;
  const head = sideGroups(left);
  const tail = right === undefined ? [] : sideGroups(right);
  if (head === undefined || tail === undefined) return undefined;
  const missing = 8 - head.length - tail.length;
  if (right === undefined ? missing !== 0 : missing < 1) return undefined;
  return [...head, ...Array.from({ length: right === undefined ? 0 : missing }, () => 0), ...tail];
};

const isMappedIPv4 = (groups: readonly number[]): boolean => groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;

const dotted = (high: number, low: number): string => [high >> 8, high & 255, low >> 8, low & 255].join('.');

/** The network of a client IP: an IPv6 address's /64, an IPv4 address (mapped or not) itself. */
export const clientNetwork = (ip: string): string => {
  const groups = ipv6Groups(ip.toLowerCase().replace(/%.*$/, ''));
  if (groups === undefined) return ip;
  if (isMappedIPv4(groups)) return dotted(groups[6] ?? 0, groups[7] ?? 0);
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(':')}::/64`;
};
