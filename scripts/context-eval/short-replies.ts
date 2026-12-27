import type { SeedThread } from './seed';

// More threads and questions for `pnpm context:embeddings` (issue #214): short replies whose subject stands in the
// thread title or in the post they answer. Not part of the board of `pnpm context:eval`, whose numbers must stay
// comparable. Every text is made up; the threads, the questions and the expected posts were fixed before the first run.

export const SHORT_REPLY_THREADS: readonly SeedThread[] = [
  {
    key: 'log-days',
    board: 'dev',
    title: 'ログの保存期間を 30 日に延ばすか',
    firstHoursAgo: 410,
    stepHours: 9,
    posts: [
      { by: 'kiiro', body: 'どうしましょう。費用は少し増えます。' },
      { by: 'ao', body: '賛成。先月の調べものは、古いのが消えていて終わらなかった。' },
      { by: 'momo', body: '反対。見ないものを持っていても仕方ない。' },
      { by: 'kiiro', body: '>>2 それなら分かります。やりましょう。' },
      { by: 'kiiro', body: '入れました。今のところ何も起きていません。' },
    ],
  },
  {
    key: 'dark',
    board: 'dev',
    title: '管理画面を暗い配色にする',
    firstHoursAgo: 405,
    stepHours: 9,
    posts: [
      { by: 'momo', body: '夜に使う人が多いので。' },
      { by: 'ao', body: 'いいと思う。目が楽。' },
      { by: 'midori', body: '印刷すると困る人がいませんか。' },
      { by: 'momo', body: '>>3 そのときだけ白に戻せばいい。' },
      { by: 'momo', body: 'できました。見てください。' },
    ],
  },
  {
    key: 'names',
    board: 'rules',
    title: '板の名前を英語にそろえる案',
    firstHoursAgo: 400,
    stepHours: 9,
    posts: [
      { by: 'midori', body: 'みなさんの考えを聞かせてください。' },
      { by: 'momo', body: '今のままがいい。読めない人が出る。' },
      { by: 'kiiro', body: '>>2 同じ意見です。' },
      { by: 'midori', body: 'ではやめます。' },
    ],
  },
  {
    key: 'aircon',
    board: 'home',
    title: '居間のエアコンを買い替える',
    firstHoursAgo: 395,
    stepHours: 9,
    posts: [
      { by: 'ao', body: '音が大きくなってきました。' },
      { by: 'momo', body: '急がなくていいと思う。夏の前のほうが安い。' },
      { by: 'ao', body: '>>2 では四月まで待ちます。' },
      { by: 'kiiro', body: '店で聞いたら、工事は二週間待ちだそうです。' },
    ],
  },
  {
    key: 'smoke',
    board: 'vj',
    title: 'スモークマシンを借りるかどうか',
    firstHoursAgo: 390,
    stepHours: 9,
    posts: [
      { by: 'midori', body: '次の会場で使いたいです。' },
      { by: 'kiiro', body: 'やめたほうがいい。報知器が鳴った会場があった。' },
      { by: 'midori', body: '>>2 聞いてみたら、止めてもらえるそうです。' },
      { by: 'ao', body: 'なら二台お願いします。' },
    ],
  },
  {
    key: 'convert',
    board: 'dev',
    title: '画像の変換を外のサービスに任せる',
    firstHoursAgo: 385,
    stepHours: 9,
    posts: [
      { by: 'ao', body: '自前の処理が重いので相談です。' },
      { by: 'momo', body: '値段は？' },
      { by: 'ao', body: '>>2 一万枚で二百円くらい。' },
      { by: 'momo', body: '安いので移りましょう。' },
      { by: 'ao', body: '移しました。三日見て問題なし。' },
    ],
  },
  {
    key: 'dog',
    board: 'home',
    title: '犬を迎える相談',
    firstHoursAgo: 380,
    stepHours: 9,
    posts: [
      { by: 'midori', body: '前から考えていました。' },
      { by: 'kiiro', body: '留守が多いので、今は難しいと思う。' },
      { by: 'midori', body: '>>2 私が家で働く日を増やします。' },
      { by: 'kiiro', body: 'それなら大丈夫。来月見に行こう。' },
    ],
  },
  {
    key: 'weekly',
    board: 'rules',
    title: '週に一度の集まりを無くす',
    firstHoursAgo: 375,
    stepHours: 9,
    posts: [
      { by: 'ao', body: '書いたもので足りている気がします。' },
      { by: 'momo', body: '残したい。顔を見ないと分からないことがある。' },
      { by: 'midori', body: '月に一度でどうですか。' },
      { by: 'ao', body: '>>3 それで。' },
    ],
  },
];

export const EXTRA_GROUPS = ['short', 'short-answer', 'inside'] as const;
export type ExtraGroup = (typeof EXTRA_GROUPS)[number];

/** `wanted`: posts as `<thread key>#<number>`; one of them is enough. */
export type ExtraQuery = { readonly group: ExtraGroup; readonly query: string; readonly wanted: readonly [string, ...string[]] };

export const EXTRA_QUERIES: readonly ExtraQuery[] = [
  // The subject stands only in the thread title.
  { group: 'short', query: 'ログを長く残すのに賛成した理由', wanted: ['log-days#2'] },
  { group: 'short', query: '記録を長く持っておくことに反対した人の言い分', wanted: ['log-days#3'] },
  { group: 'short', query: 'ログの保存期間を延ばす作業は終わったか', wanted: ['log-days#5'] },
  { group: 'short', query: '黒っぽい画面のほうがよいと言った人', wanted: ['dark#2'] },
  { group: 'short', query: '管理画面を暗くする作業は終わったか', wanted: ['dark#5'] },
  { group: 'short', query: '板を英語の名前にするのに反対する理由', wanted: ['names#2'] },
  { group: 'short', query: '板の名前を変える話は結局どうなったか', wanted: ['names#4'] },
  { group: 'short', query: '冷房を新しくするのを急がない理由', wanted: ['aircon#2'] },
  { group: 'short', query: 'エアコンの取り付けはどれくらい待つか', wanted: ['aircon#4'] },
  { group: 'short', query: '煙を出す機械を使わないほうがよい理由', wanted: ['smoke#2'] },
  { group: 'short', query: '煙の機械は何台借りるか', wanted: ['smoke#4'] },
  { group: 'short', query: '画像の変換を外に出した後の様子', wanted: ['convert#5'] },
  { group: 'short', query: '犬を飼うのが難しいと言われた理由', wanted: ['dog#2'] },
  { group: 'short', query: '犬を飼うことになったか', wanted: ['dog#4'] },
  { group: 'short', query: '定例の集まりを続けたい理由', wanted: ['weekly#2'] },
  { group: 'short', query: '集まりの回数はどう変わるか', wanted: ['weekly#3', 'weekly#4'] },
  // The post it answers says what a reply is about.
  { group: 'short-answer', query: '暗い画面を紙に出すときはどうするか', wanted: ['dark#4'] },
  { group: 'short-answer', query: '板の名前を変えないほうがよいという意見に同意した人', wanted: ['names#3'] },
  { group: 'short-answer', query: '安くなるまで買い替えをいつまで待つか', wanted: ['aircon#3'] },
  { group: 'short-answer', query: '会場の火災報知器は止めてもらえるのか', wanted: ['smoke#3'] },
  { group: 'short-answer', query: '画像の変換にかかる値段', wanted: ['convert#3'] },
  { group: 'short-answer', query: '犬の留守番の心配にどう答えたか', wanted: ['dog#3'] },
  { group: 'short-answer', query: '調べものが終わらなかったと聞いて、ログを延ばすと決めた', wanted: ['log-days#4'] },
  { group: 'short-answer', query: '金曜の夕方に出さない案に賛成した人', wanted: ['deploy#5'] },
  { group: 'short-answer', query: '同時に走らせる数を増やすと落ちる機械', wanted: ['ci#3'] },
  { group: 'short-answer', query: '音量を下げて試した結果', wanted: ['sound#7'] },
  // One post among others on the same subject: a title in front of all of them could hide it.
  { group: 'inside', query: '一覧を取っておく時間を最初は何秒に決めたか', wanted: ['cache#8'] },
  { group: 'inside', query: '開発用の環境で時間を変えないほうがよい理由', wanted: ['cache#28'] },
  { group: 'inside', query: '投稿を消したら一覧からもすぐ消えるべきか', wanted: ['cache#31'] },
  { group: 'inside', query: 'スレを移したときに捨てる一覧はどれか', wanted: ['cache#34'] },
  { group: 'inside', query: '一覧の仕組みの効果はどの期間で比べるか', wanted: ['cache#37'] },
  { group: 'inside', query: 'ログインの時間を最初に延ばした作業', wanted: ['lantern#12'] },
  { group: 'inside', query: '色をずらして印刷がずれたように見せる', wanted: ['effects#3'] },
  { group: 'inside', query: '走査線を重ねて間を持たせる', wanted: ['effects#5'] },
  { group: 'inside', query: '延長コードが抜けたときに見分ける工夫', wanted: ['stage#5'] },
  { group: 'inside', query: '反応がない提案に声をかけるまでの日数', wanted: ['proposals#3'] },
  { group: 'inside', query: '画面の写真に写った鍵', wanted: ['secrets#3'] },
];
