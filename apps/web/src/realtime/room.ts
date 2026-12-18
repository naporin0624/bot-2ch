import { retryable } from 'cloudflare:durable-objects';
import type { ThreadID } from '@bot-2ch/domain/model';
import { DurableObject } from 'cloudflare:workers';
import { classifyFrame, fx as roomFx, restoreRoom, transition as roomTransition } from '@bot-2ch/domain/room';
import type { RoomEffect, RoomEvent } from '@bot-2ch/domain/room';
import { ADMISSION_RETRY_AFTER_MS, admit, ROOM_TAG_HEADER, roomTag } from '../server/services/realtime/admission';
import { fx as batchFx, restoreBoardBatch, transition as batchTransition } from '../server/services/realtime/board-batch';
import type { BoardBatch, BoardBatchEffect, BoardBatchEvent } from '../server/services/realtime/board-batch';
import { isWebSocketUpgrade } from '../server/services/realtime/origin';
import type { RoomCall } from '../server/services/realtime/route-signal';
import { encodeBoardBatch, encodeBoardDeleted, encodeRoomSignal } from '../server/services/realtime/wire';

// Signal room for one thread ("thread:{id}") or board ("board:{slug}") (design spec §2.3). A thin driver over
// two automata: the thread room (packages/domain/src/room.ts) for sockets and `posted`, and the board batch
// (services/realtime/board-batch.ts) for board changes. It hibernates, so it keeps no fields: every event
// rebuilds the state from ctx.storage, runs one transition, and runs fx only when the state changed.

const LAST_NO_KEY = 'lastNo';
const PENDING_KEY = 'pending';
const DELETED_KEY = 'deleted';

/** send / close throw on a socket that is already closing; the client recovers by its periodic pull. */
const sendQuietly = (ws: WebSocket, data: string): void => {
  try {
    ws.send(data);
  } catch (error) {
    console.warn('[RoomDO] send failed', error);
  }
};

const closeQuietly = (ws: WebSocket, code: number, reason: string): void => {
  try {
    ws.close(code, reason);
  } catch (error) {
    console.warn('[RoomDO] close failed', error);
  }
};

export class RoomDO extends DurableObject<Env> {
  static {
    // oxlint-disable-next-line typescript/unbound-method -- retryable() marks the prototype function itself
    retryable(this.prototype.notify);
  }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Heartbeats are answered by the runtime without waking the DO.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  override async fetch(request: Request): Promise<Response> {
    if (!isWebSocketUpgrade(request)) return new Response('expected a WebSocket upgrade', { status: 426 });
    // The service set the tag from the verified principal; the count is rebuilt from the hibernated sockets.
    const tag = roomTag(request.headers.get(ROOM_TAG_HEADER));
    switch (admit({ room: this.ctx.getWebSockets().length, fromClient: this.ctx.getWebSockets(tag).length })) {
      case 'tooMany':
        return new Response('too many connections', { status: 429, headers: { 'retry-after': String(ADMISSION_RETRY_AFTER_MS / 1000) } });
      case 'accept':
        return this.#accept(tag);
    }
  }

  /** Idempotent (lastNo is kept as the max; a deletion is only relayed; a board change merges by postCount), so marked retryable. */
  async notify(call: RoomCall): Promise<void> {
    switch (call.kind) {
      case 'posted':
        await this.#room({ kind: 'notify', lastNo: call.lastNo });
        return;
      case 'deleted':
        await this.#room({ kind: 'notifyDeleted', no: call.no });
        return;
      case 'board':
        await this.#board({ kind: 'notify', change: call.change });
        return;
      case 'boardDeleted':
        // Not batched or stored: it only asks the open pages to pull the board, and a retry sends it again.
        this.#broadcast(encodeBoardDeleted());
        return;
    }
  }

  override async alarm(): Promise<void> {
    await this.#board({ kind: 'alarm' });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.#room({ kind: 'message', socket: ws, frame: classifyFrame(message) });
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    await this.#room({ kind: 'closed', socket: ws, code, reason });
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.#room({ kind: 'errored', socket: ws });
  }

  async #accept(tag: string): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [tag]);
    await this.#room({ kind: 'accept', socket: server });
    return new Response(null, { status: 101, webSocket: client });
  }

  async #room(event: RoomEvent<WebSocket>): Promise<void> {
    const state = restoreRoom(await this.ctx.storage.get<number>(LAST_NO_KEY));
    const next = roomTransition(state, event);
    if (next === state) return;
    for (const effect of roomFx(next)) await this.#runRoom(effect);
  }

  async #runRoom(effect: RoomEffect<WebSocket>): Promise<void> {
    switch (effect.kind) {
      case 'send':
        sendQuietly(effect.socket, encodeRoomSignal(effect.signal));
        return;
      case 'broadcast':
        this.#broadcast(encodeRoomSignal(effect.signal));
        return;
      case 'storeLastNo':
        await this.ctx.storage.put(LAST_NO_KEY, effect.lastNo);
        return;
      case 'closeSocket':
        closeQuietly(effect.socket, effect.code, effect.reason);
        return;
    }
  }

  async #board(event: BoardBatchEvent): Promise<void> {
    const alarm = (await this.ctx.storage.getAlarm()) === null ? 'unset' : 'set';
    const state = restoreBoardBatch(await this.ctx.storage.get<BoardBatch>(PENDING_KEY), alarm, await this.ctx.storage.get<readonly ThreadID[]>(DELETED_KEY));
    const next = batchTransition(state, event);
    if (next === state) return;
    for (const effect of batchFx(next)) await this.#runBoard(effect);
  }

  async #runBoard(effect: BoardBatchEffect): Promise<void> {
    switch (effect.kind) {
      case 'storePending':
        await this.ctx.storage.put(PENDING_KEY, effect.pending);
        return;
      case 'storeDeleted':
        await this.ctx.storage.put(DELETED_KEY, effect.deleted);
        return;
      case 'setAlarm':
        await this.ctx.storage.setAlarm(Date.now() + effect.delayMs);
        return;
      case 'clearPending':
        await this.ctx.storage.delete(PENDING_KEY);
        return;
      case 'broadcast':
        this.#broadcast(encodeBoardBatch(effect.batch));
        return;
    }
  }

  #broadcast(data: string): void {
    for (const ws of this.ctx.getWebSockets()) sendQuietly(ws, data);
  }
}
