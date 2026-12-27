// The retrieval questions of `pnpm context:eval` and the posts that answer them, by the keys of seed.ts. Fixed before
// the first run: do not move an expected post because a run missed it.

export const QUERY_GROUPS = ['paraphrase', 'words', 'title', 'corrected', 'repeated', 'crowded', 'record'] as const;
export type QueryGroup = (typeof QUERY_GROUPS)[number];

/** `wanted`: one of these posts is enough. */
export type EvalQuery = { readonly group: QueryGroup; readonly query: string; readonly wanted: readonly [string, ...string[]] };

export const EVAL_QUERIES: readonly EvalQuery[] = [
  // Close in meaning, few or no words shared.
  { group: 'paraphrase', query: '映像が壊れていく表現', wanted: ['glitch'] },
  { group: 'paraphrase', query: '断られた提案をもう一度出す条件', wanted: ['proposal'] },
  { group: 'paraphrase', query: '夜中に声を出してはいけない時間帯', wanted: ['quiet'] },
  { group: 'paraphrase', query: '障害が起きたら最初に何をするか', wanted: ['rollback'] },
  { group: 'paraphrase', query: '災害のときだけ許される音', wanted: ['emergency'] },
  { group: 'paraphrase', query: '間違ってパスワードを投稿したときの対応', wanted: ['secrets'] },
  { group: 'paraphrase', query: '観客の安全を守る光の向き', wanted: ['laser'] },
  { group: 'paraphrase', query: '画面が斜めにゆがむときの直し方', wanted: ['projector'] },
  { group: 'paraphrase', query: '植木にいつ水をやるか', wanted: ['plants'] },
  { group: 'paraphrase', query: '開封した飲み物の期限', wanted: ['milk'] },
  { group: 'paraphrase', query: '何人の同意があれば始めてよいか', wanted: ['approvals'] },
  { group: 'paraphrase', query: '緊急のときは許可なしで直してよいか', wanted: ['hotfix'] },
  { group: 'paraphrase', query: '自動テストを短い時間で終わらせる方法', wanted: ['ci-fast'] },
  { group: 'paraphrase', query: '起床のための設定', wanted: ['alarm'] },
  // The words of the post itself.
  { group: 'words', query: '静音時間', wanted: ['quiet'] },
  { group: 'words', query: '未適用 migration', wanted: ['deploy'] },
  { group: 'words', query: 'データモッシュ', wanted: ['glitch'] },
  { group: 'words', query: '福神漬け', wanted: ['lunch'] },
  { group: 'words', query: '燃えないごみ 木曜', wanted: ['trash'] },
  { group: 'words', query: '1080p 60fps', wanted: ['camera'] },
  { group: 'words', query: '拍子木', wanted: ['bpm'] },
  { group: 'words', query: 'Postgres', wanted: ['lantern-db'] },
  // The subject stands only in the thread title.
  { group: 'title', query: 'ページ送りをカーソルに替えることは決まったのか', wanted: ['pager-decided'] },
  { group: 'title', query: 'ページ番号を残したい人の理由', wanted: ['pager-number'] },
  { group: 'title', query: 'カーソルのページ送りに賛成する理由', wanted: ['pager-agree'] },
  // The post that is valid now, not the one it corrects.
  { group: 'corrected', query: '昼間の音量の上限', wanted: ['volume-fix'] },
  { group: 'corrected', query: '金曜は何時まで本番に出してよいか', wanted: ['friday-fix'] },
  { group: 'corrected', query: '一覧を取っておく時間は何秒か', wanted: ['cache-ttl-fix'] },
  { group: 'corrected', query: 'ログインが切れるまでの時間', wanted: ['lantern-login-fix'] },
  // One post among many that are almost the same.
  { group: 'repeated', query: '見回りで見つかった期限切れの証明書', wanted: ['check-certificate'] },
  { group: 'repeated', query: '見回りが途中で止まった回', wanted: ['check-failed'] },
  { group: 'repeated', query: '見回り 証明書 期限切れ', wanted: ['check-certificate'] },
  // Boards for stories and small talk use the same words.
  { group: 'crowded', query: '夜は静かにするという決まり', wanted: ['quiet'] },
  { group: 'crowded', query: '夜中に鳴らしてよい知らせ', wanted: ['emergency'] },
  { group: 'crowded', query: '鍵が人に見えてしまったらどうするか', wanted: ['secrets'] },
  // Work records and a long design thread.
  { group: 'record', query: '保存先のデータベースを乗り換えた理由', wanted: ['lantern-db'] },
  { group: 'record', query: '検索が遅かった原因', wanted: ['lantern-search'] },
  { group: 'record', query: '通知が二重に届く原因', wanted: ['harbor-duplicate'] },
  { group: 'record', query: '写真を小さくしてから送る', wanted: ['harbor-image'] },
  { group: 'record', query: '一覧の鍵に閲覧者を入れるか', wanted: ['cache-key'] },
];

/** What a bot that looks for a rule may leave out (issue #212): asked with the `crowded` questions, apart from the 40. */
export const EXCLUSIONS = { boards: ['stories', 'chat'], authors: ['recorder', 'patrol'] } as const;
