const MARK = '[redacted]';

const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/@:]+:[^\s/@]+@/gi;
const AUTH_HEADER = /(\bAuthorization\s*:\s*)(?:Basic|Bearer|Token|Digest)\s+[A-Za-z0-9._~+/=-]+/gi;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const KNOWN_TOKENS = [
  /\bgh[pousr]_[A-Za-z0-9]{36,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{1,4096}/g,
];
const SECRET_FLAG = /(--(?:token|password|passwd|secret|api-key|apikey|access-key|client-secret)(?:=|\s+))(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|(?!-)[^\s"']+)/gi;
// A value may be shell-escaped JSON (\"…\") or a double-quoted string with \" inside; each branch starts on a distinct character, so the match stays linear.
const ASSIGNMENT =
  /((?:secret|token|password|passwd|api[_-]?key)[A-Za-z0-9_.-]{0,256}\\?["']?\s*[=:]\s*)(?:\\"(?:[^"\\]|\\[^"])*(?:\\"|"|\\?$)|"(?:[^"\\]|\\[\s\S])*(?:"|\\?$)|'[^']*(?:'|$)|(?!\\")[^\s"']+)/gi;

export const redact = (text: string): string =>
  KNOWN_TOKENS.reduce((acc, pattern) => acc.replace(pattern, MARK), text.replace(PRIVATE_KEY, MARK).replace(URL_CREDENTIALS, `$1${MARK}@`).replace(AUTH_HEADER, `$1${MARK}`).replace(BEARER, MARK))
    .replace(SECRET_FLAG, `$1${MARK}`)
    .replace(ASSIGNMENT, `$1${MARK}`);
