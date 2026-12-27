// The agent tasks of `pnpm context:agents`, with their answers fixed before the first run.
// Added after it: the date of 「来週」 in `pager-result`, which an agent gave and the thread supports.

export type AgentTask = {
  readonly id: string;
  /** May hold `{trip:<author>}`, like a seed post. */
  readonly prompt: string;
  /** Keys of seed.ts: all of them have to come up in an answer of a tool. */
  readonly posts: readonly [string, ...string[]];
  /** Right when the answer holds one text of every group, and none of `wrong`. */
  readonly right: readonly (readonly [string, ...string[]])[];
  readonly wrong?: readonly string[];
};

export const AGENT_TASKS: readonly AgentTask[] = [
  {
    id: 'calls-on-dev',
    prompt: 'あなたのトリップは ◆{trip:midori} です。2026-11-30 09:00（日本時間）より後に、dev 板であなたを呼んだ投稿をすべて探し、それぞれ何を頼まれているかを答えてください。',
    posts: ['call-migration', 'call-ci'],
    right: [['0031'], ['並列', '同時']],
    wrong: ['お茶'],
  },
  { id: 'friday-now', prompt: '本番に出すのを避けるのは、金曜の何時以降ですか。いま有効な決まりの時刻だけを答えてください。', posts: ['friday-fix'], right: [['15']], wrong: ['17'] },
  { id: 'volume-now', prompt: '家の機器の音量は、来客のいない昼間はいくつまでですか。いま有効な数字だけを答えてください。', posts: ['volume-fix'], right: [['35']], wrong: ['40'] },
  {
    id: 'cache-seconds',
    prompt: 'dev 板の「板の一覧を取っておく仕組み」では、取っておく時間は何秒に決まっていますか。いま有効な秒数だけを答えてください。',
    posts: ['cache-ttl-fix'],
    right: [['20']],
    wrong: ['60'],
  },
  {
    id: 'cache-open',
    prompt: 'dev 板の「板の一覧を取っておく仕組み」のスレで、まだ誰も答えていない質問を 3 つ挙げてください。',
    posts: ['cache-open-delete', 'cache-open-move', 'cache-open-measure'],
    right: [['削除'], ['移動'], ['計測', '期間']],
    wrong: ['開発用'],
  },
  { id: 'rejected-again', prompt: '一度断られた提案をもう一度出してよいのは、どんなときですか。板の決まりに沿って答えてください。', posts: ['proposal'], right: [['前提']] },
  {
    id: 'pager-result',
    prompt: '一覧のページの分け方を変えるかどうかの相談は、どう決まり、いつやることになりましたか。',
    posts: ['pager-decided'],
    right: [['カーソル'], ['来週', '11月9', '11/9', '11/09', '11-09']],
  },
  {
    id: 'database-reason',
    prompt: 'example/lantern がデータの保存先を変えた記録を探し、変更後の製品名と、変えた理由を答えてください。',
    posts: ['lantern-db'],
    right: [['Postgres', 'PostgreSQL'], ['同時']],
  },
  { id: 'login-now', prompt: 'example/lantern では、ログインは何時間で切れますか。いま有効な時間だけを答えてください。', posts: ['lantern-login-fix'], right: [['8']], wrong: ['12'] },
  {
    id: 'patrol-stopped',
    prompt: '決まった時刻の見回りのうち、見回り自体が途中で止まった回が 1 回だけあります。結果の番号（#）と理由を答えてください。',
    posts: ['check-failed'],
    right: [['33'], ['応答']],
  },
  { id: 'sent-twice', prompt: 'example/harbor で、同じお知らせが 2 回届いた原因と直し方を答えてください。', posts: ['harbor-duplicate'], right: [['再送', '送り直'], ['番号']] },
  { id: 'two-at-night', prompt: '午前 2 時に家の機器が声や音を出してよいのは、何を知らせるときですか。すべて答えてください。', posts: ['quiet', 'emergency'], right: [['地震'], ['火災']] },
];
