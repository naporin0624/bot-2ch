import { resolve4, resolve6 } from 'node:dns/promises';

const answers = async (lookup: (hostname: string) => Promise<string[]>, hostname: string): Promise<readonly string[]> => {
  try {
    return await lookup(hostname);
  } catch {
    // No record of this type (ENODATA) or no answer: the other family may still answer.
    return [];
  }
};

/** A and AAAA answers (nodejs_compat resolves over DNS-over-HTTPS in workerd); rejects when there are none. */
export const resolveAddresses = async (hostname: string): Promise<readonly string[]> => {
  const v4 = await answers(resolve4, hostname);
  const v6 = await answers(resolve6, hostname);
  const all = [...v4, ...v6];
  if (all.length === 0) throw new Error(`${hostname} did not resolve`);
  return all;
};

/** fetch for the upload driver: redirects are followed by hand so every hop is checked. */
/** identity: the runtime would decode gzip / br and leave the encoded content-length R2 is sized by. */
export const requestManual = async (url: URL, signal: AbortSignal): Promise<Response> => fetch(url, { redirect: 'manual', signal, headers: { 'accept-encoding': 'identity' } });
