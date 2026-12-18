---
paths:
  - 'apps/web/src/realtime/**/*.ts'
  - 'apps/web/src/server/**/*.ts'
---

# Durable Objects の呼び出しとリトライ

DO への `fetch` / RPC のリトライは、runtime の [Automatic retries](https://developers.cloudflare.com/durable-objects/best-practices/automatic-retries/) に任せる。**自前のリトライループを書かない**（runtime のリトライ最大 5 回と掛け算になる）。

## 呼び出す側

- stub は必ず namespace から作る: `env.ROOM.getByName(name, { retry: { maxRetries, timeoutMs } })`。RPC の引数・戻り値として受け取った stub は自動リトライの対象外。
- `retry` の値は呼び出しの性質で決める（`maxRetries` 0〜10・既定 4、`timeoutMs` 500〜60000・既定 10000）。リクエストの応答を待つ経路では `timeoutMs` を短くする。
- 引数は structured clone できる値だけにする。`ReadableStream` の body、stub、関数、`RpcTarget`、promise pipelining を使った呼び出しはリトライされない。
- リトライされるのは `.retryable === true` かつ DO に届いていない（または届いたか分からない）エラーだけ。DO のコードが投げたエラー、`.overloaded === true`、HTTP の 500 応答はリトライされない。これらは ResultAsync のエラーとして扱う（`wrapping-throwing-apis-in-results` skill）。

## DO 側

- DO に届いた後で接続が切れた場合、runtime は既定で再実行を拒否する。**冪等なメソッドだけ** `retryable()` でマークして再実行を許す:

```ts
import { DurableObject, retryable } from 'cloudflare:durable-objects';

export class RoomDO extends DurableObject<Env> {
  static {
    retryable(this.prototype.notify);
  }

  async notify(signal: PostedSignal): Promise<void> {
    // 冪等: lastNo は max で保存し、合図の重複は設計上許される（設計書 §2.3）
    // 状態は rules/state-machines.md のとおり transition / fx で扱う
  }
}
```

- `retryable()` を付ける前に、そのメソッドが何度実行されても結果が変わらないことを表テストで示す（同じ event を 2 回 `transition` に通しても state と `fx(state)` が変わらない）。
- override・bind したコピー・ラッパーは継承されないので、それぞれ `retryable()` に渡す。
- 冪等でない操作（採番など）は DO ではなく D1 の batch と `idempotency_key` で冪等にする。
