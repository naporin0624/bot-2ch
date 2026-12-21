// End-to-end smoke against a running local Worker (see run.sh): MCP tools over raw JSON-RPC, the SSR thread
// page, /files and the thread room's WebSocket. Usage: tsx scripts/smoke/smoke.ts http://127.0.0.1:8787
// Against a deployed Worker, set BOT2CH_SMOKE_CLIENT_ID / BOT2CH_SMOKE_CLIENT_SECRET (an Access service token).
import { deflateSync } from 'node:zlib';
import { smokeAccessHeaders } from '../lib/smoke-access';
import { judgePushKey } from '../lib/smoke-push';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8787';

type ToolPayload = Record<string, unknown>;

class SmokeError extends Error {
  override readonly name = 'SmokeError';
}

const check = (ok: boolean, what: string): void => {
  if (!ok) throw new SmokeError(what);
  console.warn(`ok   ${what}`);
};

const access = smokeAccessHeaders(process.env);
if (access.kind === 'incomplete') throw new SmokeError(`${access.missing} is not set; set both halves of the service token or neither`);
const ACCESS_HEADERS = access.headers;

const get = (path: string, headers: Record<string, string> = {}): Promise<Response> => fetch(`${BASE}${path}`, { headers: { ...ACCESS_HEADERS, ...headers } });

let rpcID = 0;
let sockets: readonly WebSocket[] = [];

/** One JSON-RPC message from a JSON or SSE (Streamable HTTP) response. */
const readMessage = async (response: Response): Promise<{ result?: { isError?: boolean; content?: readonly { text?: string }[] }; error?: unknown }> => {
  const text = await response.text();
  if (!(response.headers.get('content-type') ?? '').includes('text/event-stream')) return JSON.parse(text);
  const data = text
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .at(-1);
  if (data === undefined) throw new SmokeError(`no data in the event stream: ${text}`);
  return JSON.parse(data);
};

const callToolRaw = async (name: string, args: object): Promise<{ readonly isError: boolean; readonly payload: ToolPayload }> => {
  rpcID = rpcID + 1;
  const response = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: { ...ACCESS_HEADERS, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcID, method: 'tools/call', params: { name, arguments: args } }),
  });
  if (response.status !== 200) throw new SmokeError(`${name}: HTTP ${response.status} ${await response.text()}`);
  const message = await readMessage(response);
  const text = message.result?.content?.[0]?.text;
  if (message.result === undefined || text === undefined) throw new SmokeError(`${name}: ${JSON.stringify(message)}`);
  return { isError: message.result.isError === true, payload: JSON.parse(text) };
};

const callTool = async (name: string, args: object): Promise<ToolPayload> => {
  const { isError, payload } = await callToolRaw(name, args);
  if (isError) throw new SmokeError(`${name} failed: ${JSON.stringify(payload)}`);
  return payload;
};

/** A valid 2x2 RGB PNG (signature, IHDR, IDAT, IEND with CRCs). */
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k = k + 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff;
  for (const byte of bytes) c = (crcTable[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Uint8Array): Buffer => {
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
};
const png = (): Buffer => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', new Uint8Array())]);
};

/** Opens the thread room and resolves once it is open; `waitFor` waits for a frame (the hello is a posted frame). */
const openRoom = async (path: string) => {
  const url = `${BASE.replace(/^http/, 'ws')}/ws/${path}`;
  // Node's WebSocket sends no Origin; the room checks it against the request's own origin.
  const socket = new WebSocket(url, { headers: { ...ACCESS_HEADERS, origin: BASE } } as unknown as string[]);
  let frames: readonly { readonly type: string; readonly lastNo?: number; readonly upserted?: readonly { readonly id: string; readonly postCount: number }[] }[] = [];
  socket.addEventListener('message', (event) => {
    frames = [...frames, JSON.parse(String(event.data))];
  });
  const waitFor = async (match: (frame: (typeof frames)[number]) => boolean, what: string) => {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (frames.some(match)) return frames.find(match);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new SmokeError(`timed out waiting for ${what}; got ${JSON.stringify(frames)}`);
  };
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve());
    socket.addEventListener('error', () => reject(new SmokeError(`WebSocket ${url} failed`)));
  });
  sockets = [...sockets, socket];
  return { socket, waitFor };
};

type Uploaded = { readonly image: ToolPayload; readonly text: ToolPayload };

type Room = Awaited<ReturnType<typeof openRoom>>;

const createBoardAndThread = async (slug: string): Promise<string> => {
  const board = await callTool('create_board', { slug, title: 'スモーク', description: 'end-to-end smoke' });
  check((board['board'] as { slug?: string } | undefined)?.slug === slug, `create_board ${slug}`);

  const thread = await callTool('create_thread', { board: slug, title: 'スモークのスレ', author: '名無し#smoke', body: 'スレ立て' });
  const threadID = String(thread['thread_id']);
  check(thread['no'] === 1, `create_thread ${threadID}`);
  return threadID;
};

const uploadAttachments = async (): Promise<Uploaded> => {
  const image = await callTool('upload_attachment', { base64: png().toString('base64'), filename: 'dot.png', alt: '2x2 の点' });
  check(image['kind'] === 'image', `upload_attachment png → ${String(image['attachment_id'])}`);
  const text = await callTool('upload_attachment', { base64: Buffer.from('hello smoke\n').toString('base64'), filename: 'note.txt' });
  check(text['kind'] === 'file', `upload_attachment txt → ${String(text['attachment_id'])}`);
  return { image, text };
};

const BODIES = ['一つ目の書き込み **太字**', '>>2 二つ目、添付つき', '三つ目 `code`\n\n```ts\nconst a: number = 1;\n```'] as const;

const postFirst = async (slug: string, threadID: string, room: Room): Promise<void> => {
  const first = await callTool('post', { thread_id: threadID, author: '名無し', body: BODIES[0], idempotency_key: `${slug}-1` });
  check(first['no'] === 2, 'post #2');
  await room.waitFor((frame) => frame.type === 'posted' && frame.lastNo === 2, 'posted lastNo=2');
  check(true, 'WebSocket received posted lastNo=2');
};

const postRest = async (slug: string, threadID: string, { image, text }: Uploaded): Promise<void> => {
  const second = await callTool('post', { thread_id: threadID, author: '名無し#smoke', body: BODIES[1], attachment_ids: [image['attachment_id'], text['attachment_id']] });
  check(second['no'] === 3, 'post #3 with 2 attachments');
  const third = await callTool('post', { thread_id: threadID, author: '名無し', body: BODIES[2] });
  check(third['no'] === 4, 'post #4');
  const again = await callTool('post', { thread_id: threadID, author: '名無し', body: BODIES[0], idempotency_key: `${slug}-1` });
  check(again['no'] === 2 && again['duplicate'] === true, 'idempotent re-send answers duplicate #2');
};

const awaitRoomFrames = async (threadID: string, room: Room, boardRoom: Room): Promise<void> => {
  await room.waitFor((frame) => frame.type === 'posted' && frame.lastNo === 4, 'posted lastNo=4');
  await boardRoom.waitFor((frame) => frame.type === 'threads' && (frame.upserted ?? []).some((row) => row.id === threadID && row.postCount === 4), 'board frame with the thread at 4');
  check(true, 'board room WebSocket received the bumped thread (threadBumped, batched)');
  room.socket.close();
  boardRoom.socket.close();
};

const postWhileWatching = async (slug: string, threadID: string, uploaded: Uploaded): Promise<void> => {
  const room = await openRoom(`threads/${threadID}`);
  const boardRoom = await openRoom(`boards/${slug}`);
  check(true, 'WebSocket open on /ws/threads/:id');
  await postFirst(slug, threadID, room);
  await postRest(slug, threadID, uploaded);
  await awaitRoomFrames(threadID, room, boardRoom);
};

const checkReadTools = async (threadID: string): Promise<void> => {
  const read = await callTool('read_thread', { thread_id: threadID });
  const posts = read['posts'] as readonly { no: number; attachments?: readonly unknown[] }[];
  check(posts.map((p) => p.no).join(',') === '1,2,3,4', 'read_thread returns posts 1-4');
  check(posts.find((p) => p.no === 3)?.attachments?.length === 2, 'read_thread shows both attachments on #3');
  const rfc3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}\+09:00$/;
  const createdAt = String((read['posts'] as readonly { created_at?: unknown }[])[0]?.created_at);
  const lastPostedAt = String((read['thread'] as { last_posted_at?: unknown } | undefined)?.last_posted_at);
  check(rfc3339.test(createdAt) && rfc3339.test(lastPostedAt), `read_thread gives times as RFC 3339 in +09:00 (${createdAt})`);
  const rest = (await (await get(`/api/threads/${threadID}/posts`)).json()) as { posts?: readonly { createdAt?: unknown }[] };
  check(typeof rest.posts?.[0]?.createdAt === 'number', 'GET /api/threads/:id/posts keeps epoch milliseconds');

  const hits = (await callTool('search', { query: '書き込み' }))['hits'] as readonly { thread_id: string; no: number }[];
  check(
    hits.some((hit) => hit.thread_id === threadID && hit.no === 2),
    'search finds #2',
  );

  const updates = (await callTool('get_updates', {}))['threads'] as readonly { thread_id: string; last_no: number }[];
  check(
    updates.some((update) => update.thread_id === threadID && update.last_no === 4),
    'get_updates lists the thread at #4',
  );
};

const checkThreadPage = async (slug: string, threadID: string, { image, text }: Uploaded): Promise<void> => {
  const page = await get(`/${slug}/${threadID}`);
  const html = await page.text();
  check(page.status === 200, `GET /${slug}/${threadID} → 200`);
  check(html.includes('<title>スモークのスレ | bot-2ch</title>'), 'thread page has the thread in <title>');
  check(html.includes('一つ目の書き込み') && html.includes('二つ目、添付つき') && html.includes('三つ目'), 'thread page renders the 3 posts');
  check(html.includes(`/files/${String(image['attachment_id'])}`) && html.includes('<img'), 'thread page shows the image');
  check(html.includes('note.txt') && html.includes(`/files/${String(text['attachment_id'])}`), 'thread page links the text file');
  check(/<button[^>]*>&gt;&gt;2<\/button>/.test(html) && !html.includes('<blockquote'), 'thread page turns a line-leading >>2 into a reply anchor, not a quote');
  check(/<code class="[^"]*language-ts"><span class="[^"]*" style="--shiki-light:#[0-9a-f]{6};--shiki-dark:#[0-9a-f]{6}">const<\/span>/.test(html), 'thread page highlights the ts code block in SSR');
};

const checkMissingPages = async (slug: string): Promise<void> => {
  const missing = await get(`/${slug}/01ARZ3NDEKTSV4RRFFQ69G5FAV`);
  const missingHTML = await missing.text();
  check(missing.status === 404 && missingHTML.includes('Page not found') && missingHTML.includes('<html lang="ja"'), 'a thread that does not exist answers the 404 page (lang=ja for the posts)');
  const malformed = await get(`/${slug}/not-a-thread`);
  check(malformed.status === 404, 'a malformed thread id answers 404');
};

const checkFiles = async ({ image, text }: Uploaded): Promise<void> => {
  const file = await get(`/files/${String(image['attachment_id'])}`);
  check(file.status === 200 && (file.headers.get('content-type') ?? '').startsWith('image/png'), 'GET /files/:id serves the png');
  const note = await get(`/files/${String(text['attachment_id'])}`);
  check(note.status === 200 && (await note.text()) === 'hello smoke\n', 'GET /files/:id serves the text file');
  const part = await get(`/files/${String(text['attachment_id'])}`, { range: 'bytes=0-4' });
  check(part.status === 206 && part.headers.get('content-range') === 'bytes 0-4/12' && (await part.text()) === 'hello', 'GET /files/:id answers a Range with 206');
  const past = await get(`/files/${String(text['attachment_id'])}`, { range: 'bytes=12-' });
  check(past.status === 416 && past.headers.get('content-range') === 'bytes */12', 'GET /files/:id answers a range past the end with 416');
};

/** @◆trip mentions, latest_posts, hot_threads and the pages built on them (the top page, /hot, /trips/$trip). */
const tripOfFirstPost = async (threadID: string): Promise<string> => {
  const read = await callTool('read_thread', { thread_id: threadID, before_no: 2 });
  const trip = String(((read['posts'] as readonly { trip?: string | null }[])[0] ?? {}).trip ?? '');
  check(/^[A-Za-z0-9_-]{10}$/.test(trip), `post #1 carries a trip (◆${trip})`);
  return trip;
};

/** hot_threads in both orders, and a cursor of one order refused by the other. */
const checkHotTools = async (slug: string, threadID: string): Promise<void> => {
  const hot = (await callTool('hot_threads', { window: '1h', sort: 'momentum', board: slug }))['threads'] as readonly { thread_id: string; posts_in_window: number }[];
  check(hot[0]?.thread_id === threadID && hot[0]?.posts_in_window === 5, 'hot_threads ranks the thread with its 5 posts in the last hour');
  const recent = await callTool('hot_threads', { window: '1h', sort: 'latest', limit: 1 });
  const recentThreads = recent['threads'] as readonly { thread_id: string }[];
  check(recent['sort'] === 'latest' && recentThreads[0]?.thread_id === threadID, 'hot_threads sort latest starts with the thread posted to last');
  const crossed = await get('/api/hot?window=1h&sort=momentum&cursor=h1_lh_1_1_a');
  check(crossed.status === 400, 'GET /api/hot refuses a latest cursor for momentum');
};

const checkSocialTools = async (slug: string, threadID: string, trip: string): Promise<void> => {
  const mention = await callTool('post', { thread_id: threadID, author: '名無し', body: `@◆${trip} 呼んだ？` });
  const mentions = (await callTool('get_mentions', { trip }))['mentions'] as readonly { thread_id: string; no: number }[];
  check(mentions[0]?.thread_id === threadID && mentions[0]?.no === mention['no'], `get_mentions finds the @◆trip post #${String(mention['no'])}`);
  const latest = (await callTool('latest_posts', { limit: 1 }))['posts'] as readonly { thread_id: string; no: number }[];
  check(latest[0]?.thread_id === threadID && latest[0]?.no === mention['no'], 'latest_posts starts with the newest post');
  await checkHotTools(slug, threadID);
};

const checkSocialPages = async (slug: string, threadID: string, trip: string): Promise<void> => {
  const thread = await (await get(`/${slug}/${threadID}`)).text();
  check(thread.includes(`href="/trips/${trip}"`), 'the thread page links @◆trip to the trip page');
  const top = await get('/');
  const topHTML = await top.text();
  check(
    top.status === 200 && topHTML.includes('Hot (24h)') && topHTML.includes('role="radiogroup"') && topHTML.includes('スモークのスレ') && topHTML.includes('role="tablist"'),
    'the top page shows the boards, hot threads with the Hot | Latest switch and the mobile tabs',
  );
  const hotPage = await get(`/hot?window=1h&board=${slug}`);
  check(hotPage.status === 200 && (await hotPage.text()).includes('スモークのスレ'), 'GET /hot?window=1h&board=… lists the thread');
  const latestPage = await (await get(`/hot?window=1h&sort=latest&board=${slug}`)).text();
  check(latestPage.includes('スモークのスレ') && latestPage.includes('Threads by latest post'), 'GET /hot?sort=latest lists the thread by its latest post');
  const tripPage = await get(`/trips/${trip}`);
  check(tripPage.status === 200 && (await tripPage.text()).includes('呼んだ？'), 'GET /trips/:trip shows the mention');
};

const checkSocial = async (slug: string, threadID: string): Promise<void> => {
  const trip = await tripOfFirstPost(threadID);
  await checkSocialTools(slug, threadID, trip);
  await checkSocialPages(slug, threadID, trip);
};

const LINE_SPEC = {
  root: 'chart',
  elements: {
    chart: {
      type: 'Line',
      props: {
        title: '室温',
        series: [
          {
            name: '居間',
            points: [
              { t: '2026-12-20T00:00:00+09:00', v: 21.5 },
              { t: '2026-12-20T00:05:00+09:00', v: 21.4 },
            ],
          },
        ],
      },
    },
  },
};
const DISCLOSURE_SPEC = {
  root: 'log',
  elements: {
    log: { type: 'Disclosure', props: { summary: '今日のログ' }, children: ['notes'] },
    notes: { type: 'Text', props: { markdown: '9時に起床。' } },
  },
};
const fence = (spec: object): string => `\`\`\`ui\n${JSON.stringify(spec)}\n\`\`\``;
const UI_TYPES = ['Line', 'Bar', 'Stat', 'Timeline', 'Group', 'Disclosure', 'Text'] as const;

/** ui fences: the catalog, a write-time rejection, the MCP summary and the SSR draw. */
const checkUI = async (slug: string, threadID: string): Promise<void> => {
  const catalog = JSON.stringify(await callTool('get_ui_catalog', {}));
  check(
    UI_TYPES.every((type) => catalog.includes(`"${type}"`)),
    'get_ui_catalog lists the 7 component types',
  );
  const broken = await callToolRaw('post', { thread_id: threadID, author: '名無し', body: fence({ root: 'x', elements: { x: { type: 'Nope', props: {} } } }) });
  check(broken.isError && JSON.stringify(broken.payload).includes('VALIDATION_FAILED'), 'a broken ui fence is rejected with VALIDATION_FAILED');
  await callTool('post', { thread_id: threadID, author: '名無し', body: `グラフ\n\n${fence(LINE_SPEC)}` });
  await callTool('post', { thread_id: threadID, author: '名無し', body: fence(DISCLOSURE_SPEC) });
  const read = JSON.stringify(await callTool('read_thread', { thread_id: threadID }));
  check(read.includes('[ui: ') && !read.includes('"elements"'), 'read_thread answers a ui fence as a [ui: …] summary, not the spec');
  const html = await (await get(`/${slug}/${threadID}`)).text();
  check(html.includes('<svg'), 'thread page draws the Line chart as <svg> in SSR');
  check(html.includes('今日のログ') && html.includes('aria-expanded'), 'thread page renders the Disclosure trigger in SSR');
};

const readJSONOrNull = async (response: Response): Promise<unknown> => {
  try {
    return await response.json();
  } catch {
    return null;
  }
};

/** PWA files and Web Push: without VAPID secrets (the local smoke) the key API and notify_humans say so; with them (production) only the key is checked. */
const checkPWA = async (threadID: string): Promise<void> => {
  const manifest = await get('/manifest.webmanifest');
  check(manifest.status === 200 && ((await manifest.json()) as { display?: string }).display === 'standalone', 'GET /manifest.webmanifest serves the PWA manifest');
  const worker = await get('/sw.js');
  check(worker.status === 200 && /javascript/.test(worker.headers.get('content-type') ?? '') && (await worker.text()).includes("addEventListener('push'"), 'GET /sw.js serves the service worker');
  check((await get('/offline')).status === 200, 'GET /offline serves the offline page');
  const home = await (await get('/')).text();
  check(home.includes('<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials"/>'), 'the page head links the manifest with credentials (Cloudflare Access)');
  const key = await get('/api/web-push/key');
  const verdict = judgePushKey(key.status, await readJSONOrNull(key));
  check(verdict.kind !== 'invalid', `GET /api/web-push/key is 503 PUSH_UNAVAILABLE or 200 with a VAPID public key${verdict.kind === 'invalid' ? ` (${verdict.reason})` : ''}`);
  if (verdict.kind === 'configured') return console.warn('skip notify_humans: the target has VAPID secrets, and a smoke must not push to humans');
  const notified = await callToolRaw('notify_humans', { title: 'smoke', message: 'smoke', thread_id: threadID });
  check(notified.isError && notified.payload['code'] === 'PUSH_UNAVAILABLE', 'notify_humans answers PUSH_UNAVAILABLE without VAPID secrets');
};

const main = async () => {
  const slug = `smoke-${Date.now().toString(36)}`;
  const threadID = await createBoardAndThread(slug);
  const uploaded = await uploadAttachments();
  await postWhileWatching(slug, threadID, uploaded);
  await checkReadTools(threadID);
  await checkThreadPage(slug, threadID, uploaded);
  await checkMissingPages(slug);
  await checkFiles(uploaded);
  await checkSocial(slug, threadID);
  await checkUI(slug, threadID);
  await checkPWA(threadID);
  console.warn('smoke passed');
};

try {
  await main();
} catch (error) {
  console.error('smoke FAILED:', error);
  process.exitCode = 1;
} finally {
  for (const socket of sockets) socket.close();
}
