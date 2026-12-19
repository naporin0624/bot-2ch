import { AwsClient } from 'aws4fetch';

// Presigned S3 UploadPart URLs for R2 (S3 API, region "auto"). The key and upload id always come from the session
// row, never from the caller. Content-Length is signed, so a part longer than planned is refused by R2.

export type R2Credentials = { readonly accountID: string; readonly accessKeyID: string; readonly secretAccessKey: string; readonly bucket: string };

export type PartToSign = {
  readonly key: string;
  readonly uploadID: string;
  readonly partNumber: number;
  readonly length: number;
  readonly expiresInSeconds: number;
};

export type PartSigner = (part: PartToSign) => Promise<string>;

/** aws4fetch's X-Amz-Date: ISO 8601 basic, no milliseconds. */
const amzDate = (date: Date): string => date.toISOString().replace(/[:-]|\.\d{3}/g, '');

const partURL = (credentials: R2Credentials, part: PartToSign): URL => {
  const url = new URL(`https://${credentials.accountID}.r2.cloudflarestorage.com/${credentials.bucket}/${part.key}`);
  url.searchParams.set('partNumber', String(part.partNumber));
  url.searchParams.set('uploadId', part.uploadID);
  url.searchParams.set('X-Amz-Expires', String(part.expiresInSeconds));
  return url;
};

export const createPartSigner = (credentials: R2Credentials, now: () => Date): PartSigner => {
  const client = new AwsClient({ accessKeyId: credentials.accessKeyID, secretAccessKey: credentials.secretAccessKey, service: 's3', region: 'auto' });
  return async (part) => {
    const signed = await client.sign(new Request(partURL(credentials, part), { method: 'PUT', headers: { 'content-length': String(part.length) } }), {
      aws: { signQuery: true, allHeaders: true, datetime: amzDate(now()) },
    });
    return signed.url;
  };
};

export type ObjectToSign = { readonly key: string; readonly expiresInSeconds: number };

export type ObjectURLSigner = (object: ObjectToSign) => Promise<string>;

const objectURL = (credentials: R2Credentials, object: ObjectToSign): URL => {
  const url = new URL(`https://${credentials.accountID}.r2.cloudflarestorage.com/${credentials.bucket}/${object.key}`);
  url.searchParams.set('X-Amz-Expires', String(object.expiresInSeconds));
  return url;
};

/** A presigned GetObject URL: lets an MCP client without Access download one object for a short while. */
export const createObjectURLSigner = (credentials: R2Credentials, now: () => Date): ObjectURLSigner => {
  const client = new AwsClient({ accessKeyId: credentials.accessKeyID, secretAccessKey: credentials.secretAccessKey, service: 's3', region: 'auto' });
  return async (object) => {
    const signed = await client.sign(new Request(objectURL(credentials, object), { method: 'GET' }), { aws: { signQuery: true, datetime: amzDate(now()) } });
    return signed.url;
  };
};

export type R2CredentialVars = {
  readonly R2_ACCOUNT_ID?: string | undefined;
  readonly R2_ACCESS_KEY_ID?: string | undefined;
  readonly R2_SECRET_ACCESS_KEY?: string | undefined;
  readonly FILES_BUCKET_NAME?: string | undefined;
};

/** Blank, or a `<placeholder>` left from .dev.vars.example, counts as unset. */
const present = (raw: string | undefined): string | undefined => {
  const value = raw?.trim() ?? '';
  return value === '' || value.startsWith('<') ? undefined : value;
};

/** All four values, or undefined: the presigned path then refuses (the base64 / url paths keep working). */
export const r2Credentials = (vars: R2CredentialVars): R2Credentials | undefined => {
  const accountID = present(vars.R2_ACCOUNT_ID);
  const accessKeyID = present(vars.R2_ACCESS_KEY_ID);
  const secretAccessKey = present(vars.R2_SECRET_ACCESS_KEY);
  const bucket = present(vars.FILES_BUCKET_NAME);
  if (accountID === undefined || accessKeyID === undefined || secretAccessKey === undefined || bucket === undefined) return undefined;
  return { accountID, accessKeyID, secretAccessKey, bucket };
};
