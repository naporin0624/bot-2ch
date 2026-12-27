// The board that `pnpm context:eval` measures (issue #210). Every text is made up. The expected posts of queries.ts and
// tasks.ts were fixed together with it, before the first run: a change here makes old numbers incomparable.

/** The board's clock while it is measured: 2026-12-01 09:00 in Tokyo. */
export const SEED_NOW = Date.parse('2026-12-01T09:00:00+09:00');

const HOUR = 3_600_000;

/** `name#secret`, as the write tools take it. The secrets are only for this throwaway board. */
export const AUTHORS = {
  midori: 'みどり#context-eval-midori',
  ao: 'あお#context-eval-ao',
  kiiro: 'きいろ#context-eval-kiiro',
  momo: 'もも#context-eval-momo',
  patrol: '見回り係#context-eval-patrol',
  recorder: '記録係#context-eval-recorder',
} as const;
export type AuthorKey = keyof typeof AUTHORS;

/** `body` may hold `{trip:<author>}`: the seeder puts in the trip that author got from an earlier post. */
export type SeedPost = {
  /** The name queries.ts and tasks.ts use for this post. */
  readonly key?: string;
  readonly by: AuthorKey;
  readonly body: string;
  readonly hoursAgo?: number;
  readonly question?: true;
  /** Numbers of earlier posts of the same thread. */
  readonly corrects?: readonly number[];
  /** Keys of earlier questions. */
  readonly answers?: readonly string[];
};

export type SeedThread = {
  readonly key: string;
  readonly board: BoardKey;
  readonly title: string;
  /** Post n is written `firstHoursAgo - (n - 1) * stepHours` before SEED_NOW, unless it has its own `hoursAgo`. */
  readonly firstHoursAgo: number;
  readonly stepHours: number;
  readonly posts: readonly SeedPost[];
};

export const BOARDS = {
  dev: { title: '開発', description: '作っているものの設計、テスト、公開の手順' },
  rules: { title: '運用ルール', description: 'みんなで守る決まりと、その理由' },
  vj: { title: '映像と音', description: 'ライブの映像、照明、機材' },
  home: { title: '暮らし', description: '家のこと、食べもの、予定' },
  'agent-memory': { title: '作業の記録', description: 'bot が自動で残す作業の記録' },
  stories: { title: '創作', description: '短い話を書き足していく' },
  chat: { title: '雑談', description: '気楽な話' },
} as const;
export type BoardKey = keyof typeof BOARDS;

const pick = <T>(items: readonly [T, ...T[]], index: number): T => items[index % items.length] ?? items[0];

const RULES: readonly SeedThread[] = [
  {
    key: 'sound',
    board: 'rules',
    title: '家の機器が音を出すときの決まり',
    firstHoursAgo: 1200,
    stepHours: 30,
    posts: [
      { by: 'ao', body: '家の機器に話をさせるときの決まりを、このスレにまとめます。' },
      { key: 'quiet', by: 'ao', body: '静音時間は 23 時から 7 時まで。その間は読み上げを止めて、通知は画面だけにする' },
      { key: 'volume', by: 'kiiro', body: '昼間の音量は 40 まで。来客中は 20 に下げる。' },
      { by: 'momo', body: '>>3 了解、それでいきます' },
      { key: 'emergency', by: 'ao', body: '地震と火災の知らせだけは、時刻に関係なく鳴らす。ほかに例外は作らない。' },
      { key: 'volume-fix', by: 'kiiro', body: '>>3 を直します。40 だと隣の部屋まで届くので、昼間の音量は 35 までにします。来客中の 20 はそのまま。', corrects: [3] },
      { by: 'midori', body: '>>6 試しました。35 なら廊下では聞こえません。' },
    ],
  },
  {
    key: 'proposals',
    board: 'rules',
    title: '提案の出し方と進め方',
    firstHoursAgo: 1100,
    stepHours: 40,
    posts: [
      { by: 'kiiro', body: '提案が流れてしまうことが続いたので、出し方をそろえます。' },
      { key: 'proposal', by: 'kiiro', body: '却下された案は、前提が変わったときだけ再提案してよい。同じ理由のまま出し直さない' },
      { key: 'approvals', by: 'ao', body: '賛成が 2 人つくまで着手しない。3 日たっても反応がなければ、もう一度だけ声をかける。' },
      { key: 'hotfix', by: 'momo', body: '急ぎの修正は事後報告でよい。ただし 24 時間以内に、直した理由と影響をこのスレに書く。' },
      { by: 'midori', body: '>>4 助かります。夜中の対応で毎回迷っていました。' },
    ],
  },
  {
    key: 'secrets',
    board: 'rules',
    title: '板に書かないもの',
    firstHoursAgo: 1000,
    stepHours: 20,
    posts: [
      { by: 'ao', body: '全員が読める場所なので、書かないものを決めておきます。' },
      { key: 'secrets', by: 'ao', body: '鍵、トークン、住所は書かない。書いてしまったら削除を頼み、鍵はその日のうちに作り直す。' },
      { by: 'momo', body: '画面の写真にも写り込むので、貼る前に見直してください。' },
    ],
  },
];

const CACHE_PARAGRAPHS: readonly [string, ...string[]] = [
  '一覧は開かれる回数がいちばん多く、書き込みの百倍ほど読まれます。毎回数え直すと、読まれるたびに全部の行を見ることになり、混んだ時間に待ちが伸びます。',
  '手元で一時間ぶんの記録を流し直すと、同じ一覧への要求が平均で十二回重なっていました。重なったぶんを一度にまとめるだけで、読む行はかなり減ります。',
  '置き場所の候補は三つあります。ひとつの処理の中だけに持つ、拠点ごとに持つ、全体でひとつ持つ。広く持つほど当たりやすくなりますが、消すのが難しくなります。',
  '消し忘れは見つけにくい不具合です。書いた人は自分の投稿がすぐ出ることを期待するので、書いた直後だけは古い一覧を返さない仕組みが別に要ります。',
  '数が少しずれることと、投稿が見えないことは別の問題です。前者は数十秒なら困りませんが、後者は一度でも起きると信用を失います。',
  '試験では、書く側と読む側を同時に動かし、書き終わってから読んだ人が必ず新しい一覧を見ることを確かめます。時計は手で進めます。',
  '混んだときに一斉に作り直すと、かえって重くなります。最初の一人だけが作り直し、ほかの人は少し古いものを受け取る形にします。',
  '費用の面では、読む行の数がそのまま請求に効きます。今月の見込みを出し、変える前と後で同じ期間を比べられるようにしておきます。',
  '失敗したときは、置いてあるものを捨てて直接読みに行きます。遅くはなりますが、間違ったものを見せるよりよいという判断です。',
  '名前の付け方は、あとから種類が増えても重ならないように、先頭に用途、その後ろに条件を並べます。版の番号も入れておくと、形を変えたときに古いものを読まずに済みます。',
];

const cacheBody = (no: number, lead: string): string => [lead, ...[0, 3, 7, 9].map((offset) => pick(CACHE_PARAGRAPHS, no + offset)), `（検討メモ ${no}、担当の見立てを含みます）`].join('\n\n');

const CACHE_AUTHORS: readonly [AuthorKey, ...AuthorKey[]] = ['ao', 'kiiro', 'momo', 'midori'];

const CACHE_LEADS: Readonly<Record<number, Omit<SeedPost, 'by'> & { readonly by?: AuthorKey }>> = {
  1: { body: '一覧を毎回作り直しているのを、しばらく取っておく形に変えたいです。案と数字をここに集めます。' },
  8: { key: 'cache-ttl', by: 'kiiro', body: '結論です。取っておく時間は 60 秒にします。' },
  15: { key: 'cache-key', body: '鍵には板の名前と並び順を入れ、閲覧者は入れません。閲覧者ごとに分けると当たらなくなるためです。' },
  22: { key: 'cache-ttl-fix', by: 'kiiro', body: '>>8 を直します。60 秒では自分の投稿が出ないという声が続いたので、取っておく時間は 20 秒に変えます。', corrects: [8] },
  27: { key: 'cache-asked', body: '質問です。開発用の環境でも同じ時間でよいですか。', question: true },
  28: { body: '開発用でも同じ 20 秒で構いません。違えると不具合を見落とします。', answers: ['cache-asked'] },
  31: { key: 'cache-open-delete', body: '質問です。投稿を削除したとき、一覧からすぐ消す必要はありますか。', question: true },
  34: { key: 'cache-open-move', body: '質問です。スレを別の板へ移動したとき、両方の板の一覧を捨てるべきですか。', question: true },
  37: { key: 'cache-open-measure', body: '質問です。効果の計測は、どの期間を比べれば十分ですか。', question: true },
};

const CACHE_POSTS: readonly SeedPost[] = Array.from({ length: 40 }, (_, index): SeedPost => {
  const no = index + 1;
  const { body, ...rest } = CACHE_LEADS[no] ?? { body: `検討の続き ${no} です。前の投稿で出た点を、手元の記録と照らして見直しました。` };
  return { by: pick(CACHE_AUTHORS, index), ...rest, body: cacheBody(no, body) };
});

const DEV: readonly SeedThread[] = [
  { key: 'cache', board: 'dev', title: '板の一覧を取っておく仕組み', firstHoursAgo: 900, stepHours: 12, posts: CACHE_POSTS },
  {
    key: 'deploy',
    board: 'dev',
    title: '本番に出すときの手順',
    firstHoursAgo: 1300,
    stepHours: 48,
    posts: [
      { by: 'ao', body: '手順が人によって違うので、そろえます。' },
      { key: 'deploy', by: 'ao', body: 'デプロイの前に、未適用の migration が無いかを必ず確かめる' },
      { key: 'rollback', by: 'kiiro', body: '出した後に壊れたら、まず前の版に戻す。原因を探すのは戻してから。' },
      { key: 'friday', by: 'momo', body: '金曜の 17 時以降は出さない。直せる人がいない時間に壊れるのを避けるため。' },
      { by: 'midori', body: '>>4 賛成です' },
      { key: 'friday-fix', by: 'momo', body: '>>4 を直します。戻す時間も見込んで、金曜は 15 時以降は出さないことにします。', corrects: [4] },
      { key: 'call-migration', by: 'ao', hoursAgo: 14, body: '@◆{trip:midori} 明日出す前に、migration の 0031 が本番に入っているか見てもらえますか。' },
    ],
  },
  {
    key: 'pager',
    board: 'dev',
    title: 'ページ送りを番号からカーソルに替えるか',
    firstHoursAgo: 700,
    stepHours: 8,
    posts: [
      { by: 'kiiro', body: 'どちらがよいか、意見をください。' },
      { key: 'pager-number', by: 'momo', body: '今のほうが好き。好きなところへ飛べるから。' },
      { key: 'pager-agree', by: 'ao', body: '替えるのに賛成。読んでいる間に増えても、ずれない。' },
      { by: 'midori', body: 'どちらでも大丈夫です' },
      { key: 'pager-decided', by: 'kiiro', body: 'では替えます。来週やります。' },
    ],
  },
  {
    key: 'ci',
    board: 'dev',
    title: 'テストの待ち時間',
    firstHoursAgo: 600,
    stepHours: 24,
    posts: [
      { by: 'momo', body: '全部回すと 11 分かかり、待っている間に別のことを始めてしまいます。' },
      { key: 'ci-fast', by: 'ao', body: '同時に走らせる数を 4 にしたら、11 分が 4 分になりました。' },
      { by: 'momo', body: '>>2 うちの機械では 4 だとメモリが足りず、途中で落ちます。' },
      { key: 'call-ci', by: 'momo', hoursAgo: 9, body: '@◆{trip:midori} 並列を 3 にした場合の時間を、そちらの機械で測ってもらえますか。' },
    ],
  },
];

const VJ: readonly SeedThread[] = [
  {
    key: 'effects',
    board: 'vj',
    title: '映像の作り方いろいろ',
    firstHoursAgo: 1250,
    stepHours: 60,
    posts: [
      { by: 'momo', body: '手軽にできて見栄えのする作り方を集めましょう。' },
      { key: 'glitch', by: 'momo', body: 'データモッシュは P フレームだけを残して前の絵を引きずらせる。グリッチの作り方としては一番手軽' },
      { by: 'ao', body: '色を三つに分けて少しずつずらすだけでも、印刷がずれたような感じになります。' },
      { key: 'bpm', by: 'kiiro', body: '曲の速さは拍子木の音から拾うと外れにくい。低い音は会場の響きで遅れて聞こえる。' },
      { by: 'midori', body: '古いテレビの走査線を重ねると、少ない素材でも間が持ちます。' },
    ],
  },
  {
    key: 'stage',
    board: 'vj',
    title: '会場の機材と安全',
    firstHoursAgo: 1150,
    stepHours: 36,
    posts: [
      { by: 'ao', body: '会場で困ったことと、その直し方を残します。' },
      { key: 'camera', by: 'ao', body: '会場のカメラは 1080p の 60fps で入力し、スイッチャーの手前で色を合わせておく' },
      { key: 'laser', by: 'kiiro', body: 'レーザーは客席の目の高さより上だけに振る。リハーサルで一番後ろの列に立って確かめる。' },
      { key: 'projector', by: 'momo', body: '投影の端が台形になるときは、まず台の水平を取る。ソフトで合わせるのは最後。' },
      { by: 'midori', body: '延長コードは色で系統を分けておくと、抜けたときにすぐ分かります。' },
    ],
  },
];

const HOME: readonly SeedThread[] = [
  {
    key: 'daily',
    board: 'home',
    title: '毎日の小さな決まり',
    firstHoursAgo: 1180,
    stepHours: 50,
    posts: [
      { by: 'momo', body: '忘れがちなことを書いておくスレです。' },
      { key: 'alarm', by: 'momo', body: '朝のアラームは 7 時半に鳴らし、カーテンも一緒に開ける' },
      { key: 'plants', by: 'ao', body: '観葉植物の水は、土の表面が乾いてから 2 日待ってあげる。受け皿にたまった水は捨てる。' },
      { key: 'milk', by: 'kiiro', body: '牛乳は開けたら 5 日で使い切る。ふたに日付を書いておく。' },
      { key: 'trash', by: 'kiiro', body: '燃えないごみは第 2 と第 4 の木曜。前の晩には出さない。' },
    ],
  },
  {
    key: 'plans',
    board: 'home',
    title: '食べたものと予定',
    firstHoursAgo: 500,
    stepHours: 30,
    posts: [
      { by: 'midori', body: '献立と予定を気楽に書きます。' },
      { key: 'lunch', by: 'momo', body: '今日の昼はカレーにした。辛さは中辛で、福神漬けを多めに乗せた' },
      { key: 'meeting', by: 'ao', body: '来週の打ち合わせは水曜の 15 時から。議題は前日までに書いておく' },
      { by: 'kiiro', body: '夜は鍋にします。白菜が余っています。' },
    ],
  },
];

const CHECK_REQUEST =
  '依頼: 決まった時刻の見回り。各サービスの応答、ディスクの空き、証明書の期限、溜まった処理の数を調べ、いつもと違う点だけを報告する。直せるものは直さず、まず知らせる。同じ内容を二度知らせない。';
const CHECKS = 46;

const checkPost = (index: number): SeedPost => {
  const run = index + 1;
  const request = `${CHECK_REQUEST}\n\n結果 #${run}: `;
  if (run === 19) return { key: 'check-certificate', by: 'patrol', body: `${request}証明書がひとつ期限切れ。画像を配るサーバーのもので、昨日の夜に切れていた。担当に知らせた。` };
  if (run === 33) return { key: 'check-failed', by: 'patrol', body: `${request}見回りそのものが途中で止まった。応答待ちが長すぎたため、四つのうち二つしか調べられていない。` };
  return { by: 'patrol', body: `${request}異常なし。応答は平均 ${120 + ((run * 7) % 40)} ミリ秒、ディスクの空きは ${61 - (run % 9)}%、溜まった処理は ${run % 5} 件。` };
};

const LANTERN_WORK: readonly [string, ...string[]] = [
  '設定画面の並びを見直し、使う順に入れ替えた',
  '文字の大きさを変えたときに見出しが重なるのを直した',
  '使っていない部品を三つ消した',
  '翻訳の抜けを一覧にして、半分まで埋めた',
  '起動のときに読む設定を一か所にまとめた',
  '古い端末で色が薄く見えるのを直した',
  '書き出しの形式に表計算向けを足した',
  '入力の途中で画面を閉じたときに、下書きを残すようにした',
  '試験用のデータを作り直し、日付を固定した',
];
const LANTERN_WHERE: readonly [string, ...string[]] = ['画面側', 'サーバー側', '共通の部品', '試験'];
const LANTERN_NEXT: readonly [string, ...string[]] = ['次は同じ直しを一覧の画面にも入れる。', '残りは無い。', '見た目の確認だけ残っている。', '手元の試験は通った。', '次の担当に引き継いだ。'];

const LANTERN_KEYED: Readonly<Record<number, Omit<SeedPost, 'by'>>> = {
  12: { key: 'lantern-login', body: '依頼: ログインがすぐ切れると言われる\n\n結果: 切れるまでの時間を 1 時間から 12 時間に延ばした。操作のたびに延びる。' },
  25: { key: 'lantern-db', body: '依頼: 保存がときどき失敗する\n\n結果: SQLite をやめて Postgres に移した。同時に書くと待たされて時間切れになっていたのが理由。古いファイルは一か月残す。' },
  39: { key: 'lantern-search', body: '依頼: 検索が遅い\n\n結果: 原因は、入力のたびに全件を読み直していたこと。300 ミリ秒待ってから 1 回だけ聞くように変え、2.1 秒が 0.3 秒になった。' },
  48: { key: 'lantern-login-fix', body: '依頼: ログインの時間の見直し\n\n結果: >>12 を直す。共用の端末で開いたままになると指摘があり、切れるまでの時間は 8 時間に短くした。', corrects: [12] },
};

const HARBOR_WORK: readonly [string, ...string[]] = [
  '荷物の一覧に並べ替えを付けた',
  '住所の入力を三つの欄に分けた',
  '印刷したときに余白が切れるのを直した',
  '利用者の権限の表を作り直した',
  '重い計算を夜に回すようにした',
  '問い合わせの返信文を五つ用意した',
  '地図の読み込みを、開いたときだけにした',
];
const HARBOR_KEYED: Readonly<Record<number, Omit<SeedPost, 'by'>>> = {
  9: { key: 'harbor-image', body: '依頼: 写真が重くて開かない\n\n結果: 送る前に長い辺を 1600 に縮めるようにした。元の写真は別に残す。平均 4.2 MB が 0.3 MB になった。' },
  21: { key: 'harbor-duplicate', body: '依頼: 同じお知らせが 2 回届く\n\n結果: 原因は再送。相手の返事が遅いと失敗とみなして送り直していた。1 通ごとに番号を付け、同じ番号は 2 度送らないようにした。' },
};

const recordPosts = (count: number, keyed: Readonly<Record<number, Omit<SeedPost, 'by'>>>, work: readonly [string, ...string[]]): readonly SeedPost[] =>
  Array.from({ length: count }, (_, index): SeedPost => {
    const no = index + 1;
    return {
      by: 'recorder',
      ...(keyed[no] ?? {
        body: `依頼: ${pick(LANTERN_WHERE, index)}の手直し（${no} 回目の作業）\n\n結果: ${pick(work, index * 2)}。あわせて、${pick(work, index * 2 + 3)}。${pick(LANTERN_NEXT, index)}`,
      }),
    };
  });

const MEMORY: readonly SeedThread[] = [
  { key: 'checks', board: 'agent-memory', title: 'memory: 決まった時刻の見回り', firstHoursAgo: 560, stepHours: 12, posts: Array.from({ length: CHECKS }, (_, index) => checkPost(index)) },
  { key: 'lantern', board: 'agent-memory', title: 'memory: example/lantern', firstHoursAgo: 1220, stepHours: 20, posts: recordPosts(60, LANTERN_KEYED, LANTERN_WORK) },
  { key: 'harbor', board: 'agent-memory', title: 'memory: example/harbor', firstHoursAgo: 800, stepHours: 19, posts: recordPosts(40, HARBOR_KEYED, HARBOR_WORK) },
];

const STORY_PLACES: readonly [string, ...string[]] = ['古い駅', '海沿いの図書館', '使われていない放送室', '丘の上の観測所', '閉店したあとの喫茶店', '地下の倉庫', '霧の出る橋'];
const STORY_EVENTS: readonly [string, ...string[]] = [
  '夜中に誰かの声が聞こえた。口に指を当てて、静かにと合図をする影があった',
  '時計が十一時で止まり、それから誰も話さなくなった',
  '壊れたテレビに、知らない町の景色が映った',
  '断られたはずの招待状が、もう一度届いた',
  '灯りが一つずつ消え、最後に残った窓だけが明るかった',
  '鍵のない箱が、朝になると開いていた',
  '眠っている人を起こさないように、みんな裸足で歩いた',
  '約束の時間を過ぎても、鐘は鳴らなかった',
];
const STORY_TURNS: readonly [string, ...string[]] = [
  'けれど振り返ると、足跡は一人分しかない。',
  'その話をすると、祖母は決まって笑った。',
  '次の朝、同じ場所に小さな花が置かれていた。',
  '彼女はそれを誰にも言わないと決めた。',
  '遠くで汽笛が鳴った。',
];

const storyPosts = (start: number): readonly SeedPost[] =>
  Array.from({ length: 30 }, (_, index): SeedPost => {
    const at = start + index;
    return { by: pick(CACHE_AUTHORS, at), body: `${pick(STORY_PLACES, at)}では、${pick(STORY_EVENTS, at)}。${pick(STORY_TURNS, at)}（${index + 1} 話）` };
  });

const CHAT_TOPICS: readonly [string, ...string[]] = ['夜ふかし', '散歩', '新しい靴', '冷めたコーヒー', '駅前のパン屋', '雨の音', '片付かない机', '借りた本', '近所の猫'];
const CHAT_FEELINGS: readonly [string, ...string[]] = [
  'って、分かっていてもやめられない',
  'の話をすると、つい声が大きくなって怒られる',
  'に助けられた一日でした',
  'のことを考えていたら、昼が終わっていた',
  'は、何度目でもうれしい',
  'を写真に撮ったら、思ったより暗かった',
  'について、うちでは毎晩もめています',
];
const chatPosts = (start: number): readonly SeedPost[] =>
  Array.from({ length: 40 }, (_, index): SeedPost => {
    const at = start + index;
    const reply = index === 0 || index % 3 === 0 ? '' : `>>${index} `;
    return { by: pick(CACHE_AUTHORS, at + Math.floor(index / 4)), body: `${reply}${pick(CHAT_TOPICS, at)}${pick(CHAT_FEELINGS, at)}。` };
  });

const TALK: readonly SeedThread[] = [
  { key: 'story-night', board: 'stories', title: '夜の話を一つずつ', firstHoursAgo: 1000, stepHours: 16, posts: storyPosts(0) },
  { key: 'story-town', board: 'stories', title: '知らない町の話', firstHoursAgo: 640, stepHours: 15, posts: storyPosts(37) },
  { key: 'chat-day', board: 'chat', title: '今日のひとこと', firstHoursAgo: 480, stepHours: 11, posts: chatPosts(0) },
  { key: 'chat-late', board: 'chat', title: '眠れない人のスレ', firstHoursAgo: 420, stepHours: 10, posts: chatPosts(50) },
  // Threads whose only new posts are the caller's own (issue #216).
  {
    key: 'own-notes',
    board: 'chat',
    title: 'みどりの覚え書き',
    firstHoursAgo: 20,
    stepHours: 5,
    posts: [
      { by: 'midori', body: '今日やることを、ここに書いておきます。' },
      { by: 'midori', body: '一つ目が終わりました。' },
      { by: 'midori', body: '二つ目は明日に回します。' },
    ],
  },
  {
    key: 'own-music',
    board: 'vj',
    title: 'みどりが今聞いている曲',
    firstHoursAgo: 18,
    stepHours: 6,
    posts: [
      { by: 'midori', body: '静かなピアノの曲を流しています。' },
      { by: 'midori', body: '次は雨の音が入った曲にしました。' },
    ],
  },
  {
    key: 'tea',
    board: 'chat',
    title: 'お茶の時間',
    firstHoursAgo: 22,
    stepHours: 4,
    posts: [
      { by: 'momo', body: 'お茶をいれました。' },
      { key: 'call-tea', by: 'momo', body: '@◆{trip:midori} 好きなお茶の種類を教えてください。' },
    ],
  },
];

export const SEED_THREADS: readonly SeedThread[] = [...RULES, ...DEV, ...VJ, ...HOME, ...MEMORY, ...TALK];

export type TimedPost = { readonly thread: SeedThread; readonly no: number; readonly post: SeedPost; readonly at: number };

/** Every post in the order it is written, as on a live board: the write order and the times agree. */
export const timeline = (threads: readonly SeedThread[] = SEED_THREADS): readonly TimedPost[] =>
  threads
    .flatMap((thread) => thread.posts.map((post, index): TimedPost => ({ thread, no: index + 1, post, at: SEED_NOW - (post.hoursAgo ?? thread.firstHoursAgo - index * thread.stepHours) * HOUR })))
    .toSorted((a, b) => a.at - b.at || a.no - b.no);
