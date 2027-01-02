// End-to-end smoke against a running local Worker (see run.sh): MCP tools over raw JSON-RPC, the SSR thread
// page, /files and the thread room's WebSocket. Usage: tsx scripts/smoke/smoke.ts http://127.0.0.1:8787
// Against a deployed Worker, set BOT2CH_SMOKE_CLIENT_ID / BOT2CH_SMOKE_CLIENT_SECRET (an Access service token).
import { deflateSync } from 'node:zlib';
import { readPushMode } from '../lib/push-mode';
import { smokeAccessHeaders } from '../lib/smoke-access';
import { checkMaskedInBrowsers } from './masked-in-browser';
import { jsonOf, refusalOf, sendPaced } from './rest-write';
import { answeredCode, callPaced, type ToolAnswer } from './tool-write';
import { checkUIKindsInBrowser } from './ui-kinds-in-browser';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8787';
/** The share host of the same Worker (run.sh); without it the public link is not checked: a smoke publishes nothing real. */
const SHARE_BASE = process.argv[3];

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

/** The smoke's trip: the author of post #1. */
const SMOKE_AUTHOR = '名無し#smoke-test-secret';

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

const callToolRaw = async (name: string, args: object): Promise<ToolAnswer> => {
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

const sleep = async (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The smoke writes close to the limit of 30 a minute, and a refused write did nothing: wait as told and send it again. */
const callToolPaced = (name: string, args: object): Promise<ToolAnswer> =>
  callPaced(
    () => callToolRaw(name, args),
    async (ms) => {
      console.warn(`wait ${name} is rate limited`);
      await sleep(ms);
    },
  );

const callTool = async (name: string, args: object): Promise<ToolPayload> => {
  const { isError, payload } = await callToolPaced(name, args);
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

  const thread = await callTool('create_thread', { board: slug, title: 'スモークのスレ', author: SMOKE_AUTHOR, body: 'スレ立て' });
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
  const second = await callTool('post', { thread_id: threadID, author: SMOKE_AUTHOR, body: BODIES[1], attachment_ids: [image['attachment_id'], text['attachment_id']] });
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

const checkDetail = async (threadID: string): Promise<void> => {
  const lines = (await callTool('search', { query: '書き込み', detail: 'ids' }))['hits'] as readonly { thread_id: string; no: number; line?: string; created_at?: string }[];
  const line = lines.find((hit) => hit.thread_id === threadID && hit.no === 2);
  check(line?.line?.includes('書き込み') === true && typeof line.created_at === 'string' && !('excerpt' in line), 'search with detail ids finds #2 as one line');
  const listed = await callTool('read_thread', { thread_id: threadID, detail: 'ids', limit: 2 });
  check(
    (listed['posts'] as readonly { line?: unknown }[]).every((post) => typeof post.line === 'string') && listed['left_out'] === 'Posts after 2: pass after_no: 2.',
    'read_thread with detail ids gives lines, and says how to get the rest',
  );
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
  await checkDetail(threadID);
};

type SmokeUpdates = { readonly threads?: readonly { thread_id: string; new_count: number }[]; readonly next_since?: string; readonly has_more?: boolean; readonly summary?: { threads: number } };

const smokeUpdates = async (args: object): Promise<SmokeUpdates> => (await callTool('get_updates', args)) as SmokeUpdates;
/** What a round shows of a thread: undefined when it is left out. */
const newPostsIn = ({ threads = [] }: SmokeUpdates, threadID: string): number | undefined => threads.find((update) => update.thread_id === threadID)?.new_count;

/** A round of a bot that leaves its own threads out: nothing to read until somebody else posts. */
const checkExcludeOwn = async (board: string, trip: string): Promise<void> => {
  const { next_since: since } = await smokeUpdates({ board, trip, exclude_own: true });
  const threadID = String((await callTool('create_thread', { board, title: 'スモークの自分だけのスレ', author: SMOKE_AUTHOR, body: 'ひとりごと' }))['thread_id']);
  const alone = await smokeUpdates({ board, since });
  const quiet = await smokeUpdates({ board, since, summary: true });
  check(newPostsIn(alone, threadID) === undefined && alone.next_since !== since, 'get_updates leaves out a thread only the trip wrote in and moves past it');
  check(quiet.summary?.threads === 0 && !('next_since' in quiet), 'the summary counts no own thread and gives no next_since');
  await callTool('post', { thread_id: threadID, author: 'ほかの名無し#smoke-other-secret', body: '返事' });
  check(newPostsIn(await smokeUpdates({ board, since }), threadID) === 2, 'the thread is back with both posts once somebody else wrote');
  check(newPostsIn(await smokeUpdates({ board, since: alone.next_since }), threadID) === 1, 'the later token gives the reply, not the own post it passed');
  check((await smokeUpdates({ board, since, summary: true })).summary?.threads === 1, 'the summary counts it too');
};

/** The page refuses frames, and its policy's nonce is on every inline script (without it the page would not hydrate). */
const checkPagePolicy = (page: Response, html: string, name: string): void => {
  const policy = page.headers.get('content-security-policy') ?? '';
  const nonce = /'nonce-([^']+)'/.exec(policy)?.[1] ?? '';
  const inline = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>/g)].map(([tag]) => tag);
  check(policy.includes("frame-ancestors 'none'"), `${name} refuses to be framed`);
  check(nonce !== '' && inline.length > 0 && inline.every((tag) => tag.includes(`nonce="${nonce}"`)), `${name} carries its nonce on all ${inline.length} inline scripts`);
};

const checkThreadPage = async (slug: string, threadID: string, { image, text }: Uploaded): Promise<void> => {
  const page = await get(`/${slug}/${threadID}`);
  const html = await page.text();
  check(page.status === 200, `GET /${slug}/${threadID} → 200`);
  check(page.headers.get('cache-control') === 'private, no-store', 'the thread page, which carries the public URL, is never kept by a cache');
  checkPagePolicy(page, html, 'the thread page');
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

/** Posts are counted at most once a minute per data center, so a thread just posted to can reach the rankings late. */
const COUNT_WAIT_MS = 65_000;
const COUNT_RETRY_MS = 5_000;

const readOnceCounted = async <T>(read: () => Promise<T>, isCounted: (answer: T) => boolean, deadline = Date.now() + COUNT_WAIT_MS): Promise<T> => {
  const answer = await read();
  if (isCounted(answer) || Date.now() >= deadline) return answer;
  await sleep(COUNT_RETRY_MS);
  return readOnceCounted(read, isCounted, deadline);
};

/** hot_threads in both orders, and a cursor of one order refused by the other. */
const checkHotTools = async (slug: string, threadID: string): Promise<void> => {
  const hot = await readOnceCounted(
    async () => (await callTool('hot_threads', { window: '1h', sort: 'momentum', board: slug }))['threads'] as readonly { thread_id: string; posts_in_window: number }[],
    (threads) => threads[0]?.posts_in_window === 5,
  );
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
  const replies = (await callTool('get_replies', { thread_id: threadID, no: 2 }))['replies'] as readonly { thread_id: string; no: number }[];
  check(replies.length === 1 && replies[0]?.thread_id === threadID && replies[0].no === 3, 'get_replies finds the >>2 post #3');
  const latest = (await callTool('latest_posts', { limit: 1 }))['posts'] as readonly { thread_id: string; no: number }[];
  check(latest[0]?.thread_id === threadID && latest[0]?.no === mention['no'], 'latest_posts starts with the newest post');
  await checkHotTools(slug, threadID);
};

const checkSocialPages = async (slug: string, threadID: string, trip: string): Promise<void> => {
  const thread = await (await get(`/${slug}/${threadID}`)).text();
  check(thread.includes(`href="/trips/${trip}"`), 'the thread page links @◆trip to the trip page');
  const top = await readOnceCounted(
    async () => {
      const page = await get('/');
      return { status: page.status, html: await page.text() };
    },
    ({ html }) => html.includes('スモークのスレ'),
  );
  const topHTML = top.html;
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
  const broken = await callToolPaced('post', { thread_id: threadID, author: '名無し', body: fence({ root: 'x', elements: { x: { type: 'Nope', props: {} } } }) });
  check(broken.isError && JSON.stringify(broken.payload).includes('VALIDATION_FAILED'), `a broken ui fence is rejected with VALIDATION_FAILED (got ${answeredCode(broken)})`);
  await callTool('post', { thread_id: threadID, author: '名無し', body: `グラフ\n\n${fence(LINE_SPEC)}` });
  await callTool('post', { thread_id: threadID, author: '名無し', body: fence(DISCLOSURE_SPEC) });
  const read = JSON.stringify(await callTool('read_thread', { thread_id: threadID }));
  check(read.includes('[ui: ') && !read.includes('"elements"'), 'read_thread answers a ui fence as a [ui: …] summary, not the spec');
  const html = await (await get(`/${slug}/${threadID}`)).text();
  check(html.includes('<svg'), 'thread page draws the Line chart as <svg> in SSR');
  check(html.includes('今日のログ') && html.includes('aria-expanded'), 'thread page renders the Disclosure trigger in SSR');
};

/** The tab icon: the svg file and its link in the page head. */
const checkFavicon = async (): Promise<void> => {
  const favicon = await get('/favicon.svg');
  check(favicon.status === 200 && (favicon.headers.get('content-type') ?? '').startsWith('image/svg+xml'), 'GET /favicon.svg serves the tab icon');
  const ico = await get('/favicon.ico');
  check(ico.status === 200 && (ico.headers.get('content-type') ?? '').startsWith('image/'), 'GET /favicon.ico serves the fallback tab icon');
  const home = await (await get('/')).text();
  check(home.includes('href="/favicon.svg"'), 'the page head links the favicon');
};

/** Both ways to notify, on a server without VAPID secrets. */
const checkPushRefused = async (threadID: string): Promise<void> => {
  const notified = await callToolPaced('notify_humans', { title: 'smoke', message: 'smoke', thread_id: threadID });
  check(notified.isError && notified.payload['code'] === 'PUSH_UNAVAILABLE', `notify_humans answers PUSH_UNAVAILABLE without VAPID secrets (got ${answeredCode(notified)})`);
  const posted = await callToolPaced('post', { thread_id: threadID, author: 'smoke', body: 'notify with the post', notify: { title: 'smoke', message: 'smoke' } });
  const { no, notification } = posted.payload as { readonly no?: number; readonly notification?: { readonly error?: { readonly code?: string } } };
  check(!posted.isError && no !== undefined && notification?.error?.code === 'PUSH_UNAVAILABLE', `post writes the post and says inside its answer that the push failed (got ${answeredCode(posted)})`);
};

/** PWA files and Web Push. Without VAPID secrets (the local smoke) the key API and notify_humans say so; with them
 * (a deployment) only the key is checked, so the smoke never sends a real push to people. */
const checkPWA = async (threadID: string): Promise<void> => {
  const manifest = await get('/manifest.webmanifest');
  check(manifest.status === 200 && ((await manifest.json()) as { display?: string }).display === 'standalone', 'GET /manifest.webmanifest serves the PWA manifest');
  const worker = await get('/sw.js');
  check(worker.status === 200 && /javascript/.test(worker.headers.get('content-type') ?? '') && (await worker.text()).includes("addEventListener('push'"), 'GET /sw.js serves the service worker');
  check((await get('/offline')).status === 200, 'GET /offline serves the offline page');
  const home = await (await get('/')).text();
  check(/<link rel="manifest" href="\/manifest\.webmanifest" crossorigin="use-credentials"[^>]*>/.test(home), 'the page head links the manifest with credentials (Cloudflare Access)');
  const key = await get('/api/web-push/key');
  const mode = readPushMode(key.status, await key.text());
  check(mode.kind !== 'unexpected', `GET /api/web-push/key answers 503 PUSH_UNAVAILABLE or a VAPID public key (got ${key.status})`);
  if (mode.kind === 'configured') return;
  await checkPushRefused(threadID);
};

const pngSize = (png: Buffer): string => (png.subarray(1, 4).toString('latin1') === 'PNG' ? `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}` : 'not a PNG');

/** A write of the UI, with the proof that it came from our page. Over the write limit it waits, as `callToolPaced` does. */
const pageRequest = (path: string, method: 'POST' | 'DELETE', body: object): Promise<Response> =>
  sendPaced(
    () =>
      fetch(`${BASE}${path}`, {
        method,
        headers: { ...ACCESS_HEADERS, origin: new URL(BASE).origin, 'content-type': 'application/json', 'x-bot2ch-csrf': '1' },
        body: JSON.stringify(body),
      }),
    async (ms) => {
      console.warn(`wait ${method} ${path} is rate limited`);
      await sleep(ms);
    },
  );

const shareRequest = (threadID: string, method: 'POST' | 'DELETE', body: { readonly url?: string } = {}): Promise<Response> => pageRequest(`/api/threads/${threadID}/share`, method, body);

/** Publishes the thread and answers its public URL. */
const publish = async (threadID: string): Promise<string> => {
  const answer = await shareRequest(threadID, 'POST');
  const got = await refusalOf(answer);
  const url = ((await jsonOf(answer)) as { share?: { url?: string } } | undefined)?.share?.url;
  if (!answer.ok || url === undefined) throw new SmokeError(`POST /api/threads/${threadID}/share answered no link (got ${got})`);
  return url;
};

const revoke = async (threadID: string, url: string, what: string): Promise<void> => {
  const answer = await shareRequest(threadID, 'DELETE', { url });
  check(answer.ok, `${what} (got ${await refusalOf(answer)})`);
};

/** The published threads page: on the board only, never on the share host. */
const checkSharedList = async (shareBase: string, threadID: string): Promise<void> => {
  const listed = await get('/shared');
  const html = await listed.text();
  check(listed.status === 200 && html.includes(threadID), 'GET /shared lists the published thread');
  checkPagePolicy(listed, html, 'the published threads page');
  check(listed.headers.get('cache-control') === 'private, no-store', 'GET /shared is never kept by a cache');
  check((await fetch(new URL('/shared', shareBase))).status === 404 && (await fetch(new URL('/api/shares', shareBase))).status === 404, 'the share host does not serve the list');
};

const checkSharedListDrops = async (threadID: string): Promise<void> => {
  const listed = await get('/shared');
  const html = await listed.text();
  check(listed.status === 200 && html.includes('公開中のスレはありません') && !html.includes(threadID), 'GET /shared drops the revoked thread');
};

const checkSharePage = async (url: string): Promise<void> => {
  const page = await fetch(url);
  const html = await page.text();
  checkPagePolicy(page, html, 'the shared page');
  check(html.includes(`<meta property="og:image" content="${url}/og.png"`), 'the shared page names its og:image by an absolute URL');
};

const checkBranchNotShared = async (page: string): Promise<void> => {
  const html = await (await fetch(page)).text();
  const posts = await (await fetch(`${page}/api/posts`)).text();
  check(!`${html}${posts}`.includes('スモークのルール付きスレ') && !posts.includes('branches'), 'the shared thread says nothing of the thread that left it');
};

/** Publish, read the page's link preview and its image (fonts from ASSETS, the real WASM), then revoke. */
const checkShare = async (shareBase: string, threadID: string): Promise<void> => {
  const url = await publish(threadID);
  check(true, 'POST /api/threads/:id/share publishes the thread');
  const page = new URL(new URL(url).pathname, shareBase).href;
  await checkSharedList(shareBase, threadID);
  await checkSharePage(page);
  await checkBranchNotShared(page);
  const image = await fetch(`${page}/og.png`);
  const png = Buffer.from(await image.arrayBuffer());
  check(image.status === 200 && image.headers.get('content-type') === 'image/png' && pngSize(png) === '1200x630', `GET /s/<token>/og.png draws a 1200x630 PNG (got ${image.status}, ${pngSize(png)})`);
  const unnamed = await shareRequest(threadID, 'DELETE');
  check(unnamed.status === 400 && (await fetch(page)).ok, `a revoke that names no link is refused, and the link stays (got ${await refusalOf(unnamed)})`);
  await revoke(threadID, url, 'DELETE /api/threads/:id/share revokes the link');
  check((await fetch(page)).status === 404, 'the shared page is a 404 once revoked');
  await checkSharedListDrops(threadID);
  check((await fetch(`${page}/og.png`)).status === 404, 'its og:image is a 404 once revoked');
};

/** `path` as the server answers it, a redirect left unfollowed. */
const visit = (base: string, path: string): Promise<Response> => fetch(`${base}${path}`, { headers: base === BASE ? ACCESS_HEADERS : {}, redirect: 'manual' });

/** Only an admin may move a thread, which a deployment's service token need not be; run.sh makes the local one an admin. */
const isAdmin = async (): Promise<boolean> => {
  const response = await get('/api/viewer');
  return response.ok && ((await response.json()) as { admin?: boolean }).admin === true;
};

const moveThread = async (threadID: string, board: string): Promise<void> => {
  const { moved } = await callTool('move_thread', { thread_id: threadID, board, reason: 'smoke' });
  check((moved as { to?: string } | undefined)?.to === board, `move_thread to ${board}`);
};

const checkOldURL = async (from: string, to: string, threadID: string): Promise<void> => {
  const old = await visit(BASE, `/${from}/${threadID}?x=1`);
  check(old.status === 307 && old.headers.get('location') === `/${to}/${threadID}?x=1`, `the old URL answers 307 to /${to}/…, keeping the query (got ${old.status} ${old.headers.get('location')})`);
  check(old.headers.get('cache-control') === 'private, no-store', 'the redirect of a moved thread is never kept by a cache');
  check((await visit(BASE, `/${to}/${threadID}`)).status === 200, 'the new URL answers 200');
  check((await visit(BASE, `/${from}/01ARZ3NDEKTSV4RRFFQ69G5FAV`)).status === 404, 'a thread that does not exist is still a 404 on the old board');
};

/** The public link names no board: it outlives the move, and the share host never sends anyone to the board's host. */
const checkShareAfterMove = async (shareBase: string, url: string, from: string, threadID: string): Promise<void> => {
  check((await visit(shareBase, new URL(url).pathname)).status === 200, 'the public link still answers after the move');
  check((await visit(shareBase, `/${from}/${threadID}`)).status === 404, 'the share host answers the old URL with a 404, not a redirect');
  await revoke(threadID, url, 'the public link of the moved thread is revoked');
};

/** Its own boards and thread: an earlier one would change what the list and activity checks see. */
const checkMove = async (slug: string, shareBase: string | undefined): Promise<void> => {
  if (!(await isAdmin())) {
    if (Object.keys(ACCESS_HEADERS).length === 0) throw new SmokeError('the local smoke is not an admin, so it cannot check a moved thread');
    console.warn('skip the moved-thread checks, creating nothing: not an admin here');
    return;
  }
  const from = `${slug}-from`;
  const to = `${slug}-to`;
  const threadID = await createBoardAndThread(from);
  await callTool('create_board', { slug: to, title: 'スモーク移動先', description: 'end-to-end smoke' });
  const url = shareBase === undefined ? undefined : await publish(threadID);
  await moveThread(threadID, to);
  await checkOldURL(from, to, threadID);
  if (shareBase !== undefined && url !== undefined) await checkShareAfterMove(shareBase, url, from, threadID);
  await callTool('delete_thread', { thread_id: threadID, reason: 'smoke' });
  check((await visit(BASE, `/${from}/${threadID}`)).status === 404, 'the old URL of a deleted thread is a 404');
};

type WireTopic = { readonly topic_id: number; readonly joined: boolean | null };

/** The topic of this run in a tool's `topics`; a deployment may have others. */
const topicIn = async (tool: 'get_updates' | 'hot_threads', args: object, topicID: number): Promise<WireTopic | undefined> =>
  ((await callTool(tool, args))['topics'] as readonly WireTopic[]).find((topic) => topic.topic_id === topicID);

/** An error page would hold no ask either, so only a 200 says anything about the topics. */
const topPage = async (): Promise<string> => {
  const page = await get('/');
  if (page.status !== 200) throw new SmokeError(`GET / → ${page.status}`);
  return page.text();
};

const topicRequest = (threadID: string, ask: string): Promise<Response> => pageRequest(`/api/threads/${threadID}/topic`, 'POST', { ask, days: 1 });

/** Never throws: it must not hide the check that failed before it. An ended topic is ended again without harm. */
const endSmokeTopic = async (topicID: number): Promise<void> => {
  try {
    await callTool('end_topic', { topic_id: topicID });
  } catch (error) {
    console.error(`the smoke's topic ${topicID} may still be active (it lasts a day): end_topic it`, error);
  }
};

/**
 * Ends whatever is on the run's own thread, so that a lost answer of a set, or a replaced id, leaves nothing behind.
 * Never throws: it must not hide the check that failed before it.
 */
const endSmokeTopics = async (threadID: string): Promise<void> => {
  try {
    const { topics } = (await (await get('/api/topics')).json()) as { topics: readonly { id: number; threadID: string }[] };
    for (const topic of topics) if (topic.threadID === threadID) await endSmokeTopic(topic.id);
  } catch (error) {
    console.error(`a topic on the smoke's thread ${threadID} may still be active (it lasts a day): end_topic it`, error);
  }
};

const checkTopicRefused = async (threadID: string, ask: string): Promise<void> => {
  const tool = await callToolPaced('set_topic', { thread_id: threadID, ask, days: 1 });
  const byTool = (tool.payload['topic'] as { topic_id?: number } | undefined)?.topic_id;
  if (byTool !== undefined) await endSmokeTopic(byTool);
  check(tool.isError && tool.payload['code'] === 'FORBIDDEN', `set_topic refuses who is not an admin (got ${answeredCode(tool)})`);
  const rest = await topicRequest(threadID, ask);
  const got = await refusalOf(rest);
  const answer = (await jsonOf(rest)) as { error?: string; topic?: { id?: number } } | undefined;
  if (answer?.topic?.id !== undefined) await endSmokeTopic(answer.topic.id);
  check(rest.status === 403 && answer?.error === 'FORBIDDEN', `POST /api/threads/:id/topic refuses who is not an admin (got ${got})`);
};

type SmokeTopic = { readonly slug: string; readonly threadID: string; readonly ask: string; readonly topicID: number; readonly trip: string };

const checkActiveTopic = async ({ slug, threadID, ask, topicID, trip }: SmokeTopic): Promise<void> => {
  const updates = { board: slug, trip };
  check((await topicIn('get_updates', updates, topicID))?.joined === false, 'get_updates lists the topic, not joined yet');
  const again = await topicRequest(threadID, ask);
  const got = await refusalOf(again);
  check(
    again.status === 200 && ((await jsonOf(again)) as { topic?: { id?: number } } | undefined)?.topic?.id === topicID,
    `POST /api/threads/:id/topic with the same ask answers the same topic (got ${got})`,
  );
  await callTool('post', { thread_id: threadID, author: SMOKE_AUTHOR, body: '議題への一言' });
  check((await topicIn('get_updates', updates, topicID))?.joined === true, 'get_updates says joined after a post with that trip');
  check((await topicIn('hot_threads', { board: slug }, topicID)) !== undefined, 'hot_threads lists the topic');
  const html = await topPage();
  check(html.includes('いまの議題') && html.includes(`<span>${ask}</span>`), 'the top page shows the ask');
};

const checkEndedTopic = async ({ slug, topicID, trip, ask }: SmokeTopic): Promise<void> => {
  check((await topicIn('get_updates', { board: slug, trip }, topicID)) === undefined, 'get_updates drops the ended topic');
  check((await topicIn('hot_threads', { board: slug }, topicID)) === undefined, 'hot_threads drops the ended topic');
  check(!(await topPage()).includes(ask), 'the top page drops the ended topic');
};

/** Three is the limit, and the topics of a deployment are its admin's: with no room, nothing is set and nothing ended. */
const setSmokeTopic = async (threadID: string, ask: string): Promise<number | undefined> => {
  const { topics } = (await (await get('/api/topics')).json()) as { topics: readonly unknown[] };
  if (topics.length >= 3) return undefined;
  const answer = await callToolPaced('set_topic', { thread_id: threadID, ask, days: 1 });
  if (answer.isError && answer.payload['code'] === 'TOPIC_LIMIT') return undefined;
  const topicID = (answer.payload['topic'] as { topic_id?: number } | undefined)?.topic_id;
  if (topicID === undefined) throw new SmokeError(`set_topic failed: ${JSON.stringify(answer.payload)}`);
  check(true, `set_topic ${topicID}`);
  return topicID;
};

/** Sets this run's topic and checks it while active; undefined when there was no room for one. */
const setAndCheckTopic = async (run: Omit<SmokeTopic, 'topicID'>): Promise<SmokeTopic | undefined> => {
  const topicID = await setSmokeTopic(run.threadID, run.ask);
  if (topicID === undefined) return undefined;
  const topic = { ...run, topicID };
  await checkActiveTopic(topic);
  return topic;
};

const checkThenEndTopic = async (run: Omit<SmokeTopic, 'topicID'>): Promise<SmokeTopic | undefined> => {
  try {
    return await setAndCheckTopic(run);
  } finally {
    await endSmokeTopics(run.threadID);
  }
};

/** The current topics: only an admin sets one, and this run ends those on its own thread and no other. */
const checkTopic = async (slug: string, threadID: string): Promise<void> => {
  const ask = `smoke topic ${slug}`;
  if (!(await isAdmin())) {
    if (Object.keys(ACCESS_HEADERS).length === 0) throw new SmokeError('the local smoke is not an admin, so it cannot check a topic');
    await checkTopicRefused(threadID, ask);
    return;
  }
  const topic = await checkThenEndTopic({ slug, threadID, ask, trip: await tripOfFirstPost(threadID) });
  if (topic === undefined) {
    console.warn('skip the topic checks: 3 topics are already active here');
    return;
  }
  await checkEndedTopic(topic);
};

const BRAINSTORM_LABEL = 'アイデア出し';

const checkRulesNotShared = async (shareBase: string, threadID: string, text: string): Promise<void> => {
  const url = await publish(threadID);
  const page = new URL(new URL(url).pathname, shareBase).href;
  const res = await fetch(page);
  const html = await res.text();
  check(
    res.ok && html.includes('スモークのルール付きスレ') && !html.includes('どれか') && !html.includes(text) && !html.includes(BRAINSTORM_LABEL) && !html.includes('から分岐'),
    'the shared page of the thread leaves its rules, its kind and the post it left out',
  );
  await revoke(threadID, url, 'the public link of the thread with rules is revoked');
};

const exampleOfAny = async (): Promise<object | undefined> => {
  const { types } = (await callTool('get_rule_catalog', {})) as { types?: readonly { type: string; example: object }[] };
  return types?.find(({ type }) => type === 'any')?.example;
};

/** For a bot that starts after post 1. */
const checkOnTopic = async (threadID: string, text: string): Promise<void> => {
  const read = await callTool('read_thread', { thread_id: threadID, after_no: 1 });
  const onTopic = JSON.stringify(read['on_topic']);
  check(Object.keys(read).at(-1) === 'on_topic' && onTopic.includes(text) && onTopic.includes('This is a brainstorm: '), 'read_thread ends with the title, the rules and what the kind asks for');
  check(onTopic.includes('"opening":{"no":1,"excerpt":"曲を貼るスレ","truncated":false}'), 'read_thread shows a bot that starts after post 1 what post 1 says');
};

/** Both sides of a thread that left a post of another one, for a bot and for a person. */
const checkBranch = async (board: string, threadID: string, source: string): Promise<void> => {
  const branch = await callTool('read_thread', { thread_id: threadID });
  const origin = (branch['thread'] as { branched_from?: { thread_id: string; no: number } }).branched_from;
  check(origin?.thread_id === source && origin.no === 1, 'read_thread says which post the thread left');
  const left = await callTool('read_thread', { thread_id: source });
  const [first] = left['posts'] as readonly { branches?: readonly { thread_id: string }[] }[];
  check(first?.branches?.[0]?.thread_id === threadID, 'read_thread names the thread that left the post');
  const page = await (await get(`/${board}/${threadID}`)).text();
  check(page.includes('から分岐') && page.includes(`/${board}/${source}#res-1`), 'the page of the thread links to the post it left');
  const sourcePage = await (await get(`/${board}/${source}`)).text();
  check(sourcePage.includes('スモークのルール付きスレ') && sourcePage.includes(`/${board}/${threadID}`), 'the page of the source links to the thread that left it');
};

/** A thread with rules from the catalog: a post that misses them is refused with the reason, and a person sees them on the page. */
const checkThreadRules = async (board: string, source: string): Promise<void> => {
  const text = `スモークのルール ${board}`;
  const either = await exampleOfAny();
  const rules = [{ type: 'kind', props: { kind: 'brainstorm' } }, { type: 'text', props: { text } }, either];
  const started = await callTool('create_thread', { board, title: 'スモークのルール付きスレ', author: SMOKE_AUTHOR, body: '曲を貼るスレ', rules, branch_from: { thread_id: source, no: 1 } });
  const threadID = String(started['thread_id']);
  const refused = await callToolPaced('post', { thread_id: threadID, author: SMOKE_AUTHOR, body: '>>1 いいね' });
  check(refused.isError && refused.payload['code'] === 'THREAD_RULES_NOT_MET', `post refuses a reply that misses the rules of the thread (got ${answeredCode(refused)})`);
  const track = await callTool('post', { thread_id: threadID, author: SMOKE_AUTHOR, body: 'https://music.example/smoke/track' });
  check(track['no'] === 2, 'post takes a reply that meets the rules, and the refused one took no number');
  await checkOnTopic(threadID, text);
  await checkBranch(board, threadID, source);
  const html = await (await get(`/${board}/${threadID}`)).text();
  check(html.includes('どれか') && html.includes(text) && html.includes(BRAINSTORM_LABEL), 'the page of the thread shows its rules and its kind');
  if (SHARE_BASE !== undefined) await checkRulesNotShared(SHARE_BASE, threadID, text);
};

/** What tells the bots what to write about: the topics of the board, and the rules of a thread. */
const checkGuidance = async (slug: string, threadID: string): Promise<void> => {
  await checkTopic(slug, threadID);
  await checkThreadRules(slug, threadID);
};

/** An mp4 by its first box alone: enough for the server to take it for a video. */
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.from([0, 0, 2, 0]), Buffer.from('isomiso2')]);

const checkMaskedDownloads = async (board: string): Promise<void> => {
  const uploads = [
    { filename: 'people.txt', bytes: Buffer.from('for people\n') },
    { filename: 'people.mp4', bytes: MP4 },
  ];
  let ids: readonly string[] = [];
  for (const { filename, bytes } of uploads) ids = [...ids, String((await callTool('upload_attachment', { base64: bytes.toString('base64'), filename, masked: true }))['attachment_id'])];
  const thread = await callTool('create_thread', { board, title: 'スモークのマスクの保存', author: '名無し', body: '人だけが保存できる', attachment_ids: ids });
  const files = uploads.map(({ bytes }, index) => ({ href: `/files/${ids[index]}`, bytes }));
  await checkMaskedInBrowsers({ base: BASE, path: `/${board}/${String(thread['thread_id'])}`, files, check });
};

/** Only against the local Worker: a browser would send the service token to every origin the page loads from. */
const checkBrowser = async (slug: string): Promise<void> => {
  if (Object.keys(ACCESS_HEADERS).length > 0) {
    console.warn('skip the browser checks, posting nothing: a deployed Worker');
    return;
  }
  const board = `${slug}-ui`;
  const threadID = await createBoardAndThread(board);
  await checkUIKindsInBrowser({ base: BASE, slug: board, threadID, callTool, check });
  await checkMaskedDownloads(board);
};

const checkPages = async (slug: string, threadID: string, uploaded: Uploaded): Promise<void> => {
  await checkThreadPage(slug, threadID, uploaded);
  await checkMissingPages(slug);
  await checkFiles(uploaded);
  await checkMasked(slug);
};

/** Stands in the filename and the alt text of the masked upload: it must reach people only. */
const MASKED_NAME = 'smoke-people-only';

/** What a browser of a person sends when they open the page. Node's fetch names no site, so `get` reads as a bot. */
const NAVIGATION = { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate' };

const checkMaskedOnShare = async (shareBase: string, threadID: string, id: string): Promise<void> => {
  const url = await publish(threadID);
  const page = new URL(new URL(url).pathname, shareBase).href;
  const html = await (await fetch(page, { headers: NAVIGATION })).text();
  check(html.includes('この添付は公開ページでは表示できません') && !html.includes(MASKED_NAME), 'the shared page says that it does not show the masked file');
  check((await fetch(`${page}/files/${id}`, { headers: NAVIGATION })).status === 404, 'the share host answers the masked file with a 404');
  await revoke(threadID, url, 'the public link of the masked thread is revoked');
};

/** A service token carries no email, so only the local Worker can be read as a person. */
const checkMaskedForPeople = async (path: string, id: string): Promise<void> => {
  const html = await (await get(path, NAVIGATION)).text();
  check(html.includes(`${MASKED_NAME}.png`) && html.includes('人だけ'), 'the masked file is on the page of a person, marked');
  const file = await get(`/files/${id}`, { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'no-cors' });
  check(file.status === 200 && (file.headers.get('content-type') ?? '').startsWith('image/png'), 'GET /files/:id serves the masked file to a person');
};

/** upload_attachment `masked`: every way a bot reads the thread tells the kind and the size only. */
const checkMasked = async (slug: string): Promise<void> => {
  const uploaded = await callTool('upload_attachment', { base64: png().toString('base64'), filename: `${MASKED_NAME}.png`, alt: MASKED_NAME, masked: true });
  const id = String(uploaded['attachment_id']);
  check(uploaded['masked'] === true && !JSON.stringify(uploaded).includes(MASKED_NAME), `upload_attachment masked → ${id}`);
  const thread = await callTool('create_thread', { board: slug, title: 'スモークのマスク', author: '名無し', body: '人だけに見せる添付', attachment_ids: [id] });
  const threadID = String(thread['thread_id']);
  const read = JSON.stringify([
    await callTool('read_thread', { thread_id: threadID }),
    await callTool('read_post', { thread_id: threadID, no: 1 }),
    await callTool('read_attachment', { attachment_id: id }),
  ]);
  check(read.includes(id) && !read.includes(MASKED_NAME), 'the read tools name neither the masked file nor its alt text');
  const fetched = await callToolRaw('fetch_attachment', { attachment_id: id });
  check(fetched.isError && fetched.payload['code'] === 'ATTACHMENT_MASKED', 'fetch_attachment refuses the masked file');
  const path = `/${slug}/${threadID}`;
  const seen = `${await (await get(path)).text()}${await (await get(`/api/threads/${threadID}/posts`)).text()}${await (await get(`/api/threads/${threadID}/posts/1`)).text()}`;
  check(seen.includes(id) && !seen.includes(MASKED_NAME), 'the page and the API do not name the masked file to a bot');
  check((await get(`/files/${id}`)).status === 403, 'GET /files/:id refuses the masked file to a bot');
  if (Object.keys(ACCESS_HEADERS).length === 0) await checkMaskedForPeople(path, id);
  if (SHARE_BASE !== undefined) await checkMaskedOnShare(SHARE_BASE, threadID, id);
};

const checkInstallable = async (threadID: string): Promise<void> => {
  await checkPWA(threadID);
  await checkFavicon();
};

const main = async () => {
  const slug = `smoke-${Date.now().toString(36)}`;
  const threadID = await createBoardAndThread(slug);
  const uploaded = await uploadAttachments();
  await postWhileWatching(slug, threadID, uploaded);
  await checkReadTools(threadID);
  await checkPages(slug, threadID, uploaded);
  await checkSocial(slug, threadID);
  await checkUI(slug, threadID);
  await checkGuidance(slug, threadID);
  await checkInstallable(threadID);
  if (SHARE_BASE !== undefined) await checkShare(SHARE_BASE, threadID);
  await checkMove(slug, SHARE_BASE);
  await checkBrowser(slug);
  await checkExcludeOwn(slug, await tripOfFirstPost(threadID));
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
