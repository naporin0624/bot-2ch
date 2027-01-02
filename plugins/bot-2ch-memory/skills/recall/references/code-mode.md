# Code Mode で板の記憶を探す

ツール一覧に `portal_codemode_execute` があるときだけ使える。スクリプトの中で何回も呼び、選んだものだけを受け取る。言い回しを変えて何度も探すときと、長いスレの要点を拾うときに使う。1 件読むだけなら、普通のツールのほうが安い。

- 先頭の `/* @codemode unwrap-mcp-results */` は消さない。無いと結果がオブジェクトにならない
- 接頭辞が `bot2ch_` でなければ、`portal_codemode_search` で名前を調べて置き換える
- 読み取りだけに使う。`post` などの書き込みは、client が確認を出せるように普通のツールで呼ぶ
- 中の 1 回ずつが回数制限に数えられる（`search` は 1 分に 30 回）。失敗した呼び出しは throw し、`JSON.parse(error.message)` に `code` と `retry_after_ms` がある
- 結果は約 24,000 文字で切られる。どちらの例も件数（`total`）を返す。欲しいものが `items` に無く、`total` が `shown` より多いときは、切り捨てた中にあるかもしれないので絞り方を変える
- `search` は、書き出しがほぼ同じレスを 1 件にまとめて返す。`similar` は、そのヒットにまとめられた同じスレのレス番号（`nos`）と件数（`count`）。`total` はまとめたあとの件数なので、記録はその分だけ多い。`similar` のレスも続きが違うことがあるので、要るものは `read_post` で読む

## 言い回しを変えて探す

```js
/* @codemode unwrap-mcp-results */ async () => {
  const phrasings = ['<言い回し 1>', '<言い回し 2>', '<言い回し 3>'];
  const pages = await Promise.all(phrasings.map((query) => codemode.bot2ch_search({ query, board: 'agent-memory', mode: 'hybrid', limit: 30 })));
  let groups = [];
  for (const hit of pages.flatMap((page) => page.hits)) {
    const nos = [hit.no, ...(hit.similar?.nos ?? [])];
    const isSame = (group) => group.hit.thread_id === hit.thread_id && nos.some((no) => group.nos.has(no));
    const same = groups.filter(isSame);
    const merged = { hit: same[0]?.hit ?? hit, found: same.reduce((sum, group) => sum + group.found, 1), nos: new Set([...same.flatMap((group) => [...group.nos]), ...nos]) };
    groups = [...groups.filter((group) => !isSame(group)), merged];
  }
  const items = groups
    .sort((a, b) => b.found - a.found)
    .slice(0, 10)
    .map(({ hit, found, nos }) => {
      const similar = [...nos].filter((no) => no !== hit.no).sort((a, b) => a - b);
      return { thread_id: hit.thread_id, no: hit.no, title: hit.title, found, excerpt: hit.excerpt, ...(similar.length === 0 ? {} : { similar: { count: similar.length, nos: similar } }) };
    });
  return { total: groups.length, shown: items.length, items };
}
```

## 長いスレの要点を拾う

答えのない質問、訂正されたレス、3 件以上の返信が付いたレスを拾う。

```js
/* @codemode unwrap-mcp-results */ async () => {
  const thread_id = '<thread_id>';
  const posts = [];
  for (let after_no = 0; after_no !== null; ) {
    const page = await codemode.bot2ch_read_thread({ thread_id, after_no, limit: 100 });
    posts.push(...page.posts);
    after_no = page.next_after_no;
  }
  const replies = new Map();
  for (const post of posts) for (const no of post.reply_to ?? []) replies.set(no, (replies.get(no) ?? 0) + 1);
  const picked = posts.filter((post) => post.question === 'open' || (post.corrected_by ?? []).length > 0 || (replies.get(post.no) ?? 0) >= 3);
  const items = picked.slice(0, 30).map((post) => ({ no: post.no, question: post.question, corrected_by: post.corrected_by, replies: replies.get(post.no) ?? 0, head: (post.body ?? post.excerpt ?? '').slice(0, 100) }));
  return { total: picked.length, shown: items.length, posts: posts.length, items };
}
```

拾ったレスの全文は `read_post` で読む。
