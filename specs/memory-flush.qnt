// -*- mode: Bluespec; -*-
/**
 * The memory plugin's flush (agent plugins design spec §8.4; plugins/bot-2ch-memory/scripts/flush-machine.ts).
 *
 * Hooks append turn events to a spool file per session. Each Stop spawns a detached flush process, so two flushes
 * can run at once. A flush claims by renaming a file to flushing-<batchID> (only one rename can win), in this order
 * (spool.ts claim): its own session's spool (a new batchID), else a parked batch (its batchID), else the spool of an
 * idle session (a new batchID). It resolves the memory thread and posts the batch with idempotency_key = "mem-" + batchID.
 * A flush that holds its batch for STALE_FLUSH_MS is taken to have crashed: reclaim parks that batch while its
 * holder may still be running (slow, not dead), so two processes can hold the same batchID and share one flushing
 * file; the holder's later discard or restore then removes or parks the shared entry. Time is abstracted: reclaim
 * may fire on any held batch and any non-empty other spool may count as idle, which covers every timing.
 * The board keeps one post per
 * (principal, key) and answers a resend on the same thread as a duplicate, even once the thread is full (the key
 * is looked up before the capacity, packages/domain decidePost); the same key on another thread is key-in-use,
 * which the driver reads as posted (the batch is already on the board).
 * A response can be lost after the post landed. THREAD_FULL rolls over to the next Part (create_thread with the
 * same key). Retries are bounded by MAX_ATTEMPTS; a failed flush restores its batch, keeping its batchID, so the
 * next Stop re-sends the same key.
 *
 *   CLAIM_BY_COPY     <-> false: claim is rename(spool, flushing-<id>); true: copy the spool, drop it after posting
 *   RESTORE_KEEPS_ID  <-> true: restore{batchID} parks the batch with its id; false: merges it back into the spool
 *   Proc variants     <-> FlushState (idle / claimed / posting / rollover / done{batchID} / empty / failed{batchID})
 *   Ev                <-> FlushEvent; flush(p, ev) <-> transition()
 *   claim / resolve / post / rollover / discard / restore <-> fx = claim / resolveThread / post / createNextPart / discard / restore
 *   reclaim           <-> parkStale in claim (a flushing file older than STALE_FLUSH_MS is renamed back to pending)
 *   contents          <-> the events read at claim time: a process posts from memory, not from the file
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/memory-flush.qnt
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=safety --max-samples 10000 --max-steps 30         # holds
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushBugCopy --invariant=noDuplicate --max-samples 10000 --max-steps 30    # violated (bug instance)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushBugNewID --invariant=noDuplicate --max-samples 10000 --max-steps 30   # violated (bug instance)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverLostResponse --max-samples 10000 --max-steps 30 # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverDedup --max-samples 10000 --max-steps 30        # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverReclaimed --max-samples 10000 --max-steps 30    # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverRolledOver --max-samples 10000 --max-steps 30   # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverStaleReclaimed --max-samples 10000 --max-steps 30 # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverSharedHold --max-samples 10000 --max-steps 30   # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverIdleTaken --max-samples 10000 --max-steps 30    # violated by design (witness)
 */
module memoryFlush {
  /** true models a claim that copies the spool and clears it only after posting, instead of renaming it. */
  const CLAIM_BY_COPY: bool
  /** false models a restore that merges the batch back into the spool, so the next claim mints a new batchID. */
  const RESTORE_KEEPS_ID: bool

  pure val PIDS = Set("A", "B")
  pure val SIDS = Set("S1", "S2")
  pure val MAX_EVENTS = 4
  pure val MAX_BATCHES = 6
  pure val MAX_ATTEMPTS = 3
  pure val PART_CAP = 2

  type Attempt = { batch: int, part: int, attempt: int }
  type Proc = Idle | Claimed(int) | Posting(Attempt) | Rollover(Attempt) | Done(int) | Empty | Failed(int)
  type Ev = EvResolved(int) | EvPosted | EvFull(int) | EvTransient | EvFatal
  /** What the network did with one call: answered, applied but lost the answer, or failed before the board. */
  type Net = Ok | Lost | Transient | Fatal
  type Reply = Applied | KeyInUse | Full
  type Post = { key: int, events: Set[int], part: int }

  type World = {
    /** session-<key>-<session>.jsonl files. */
    spools: str -> Set[int],
    /** the events each batchID was minted with; they never change. */
    contents: int -> Set[int],
    appended: int,
    batches: int,
    /** flushing-<batchID> files: claimed and not yet posted or restored. */
    flushing: int -> Set[int],
    /** restored batches waiting for the next claim, keyed by their batchID. */
    parked: int -> Set[int],
    board: List[Post],
    procs: str -> Proc,
    lost: int,
    /** calls the board answered from an earlier post with the same key (a resend after a lost response). */
    dedups: int,
    /** claims of a parked batch. */
    reclaims: int,
    rollovers: int,
    staleReclaims: int,
    idleTakes: int,
  }

  var w: World

  pure def without(m: int -> Set[int], k: int): int -> Set[int] = m.keys().exclude(Set(k)).mapBy(x => m.get(x))
  pure def heldIn(m: int -> Set[int], e: int): bool = m.keys().exists(k => m.get(k).contains(e))
  pure def onBoard(board: List[Post], e: int): bool = board.indices().exists(i => board[i].events.contains(e))
  pure def latestPart(board: List[Post]): int = board.foldl(1, (acc, p) => if (p.part > acc) p.part else acc)
  pure def postsIn(board: List[Post], part: int): int = board.select(p => p.part == part).length()

  /** flush-machine.ts transition(): an event that does not apply leaves the state as it is. */
  pure def flush(p: Proc, ev: Ev): Proc = match p {
    | Claimed(b) => match ev {
        | EvResolved(part) => Posting({ batch: b, part: part, attempt: 1 })
        | EvTransient => Failed(b)
        | EvFatal => Failed(b)
        | _ => p
      }
    | Posting(s) => match ev {
        | EvPosted => Done(s.batch)
        | EvFull(part) => Rollover({ batch: s.batch, part: part, attempt: 1 })
        | EvTransient => if (s.attempt < MAX_ATTEMPTS) Posting({ ...s, attempt: s.attempt + 1 }) else Failed(s.batch)
        | EvFatal => Failed(s.batch)
        | _ => p
      }
    | Rollover(s) => match ev {
        | EvPosted => Done(s.batch)
        | EvTransient => if (s.attempt < MAX_ATTEMPTS) Rollover({ ...s, attempt: s.attempt + 1 }) else Failed(s.batch)
        | EvFatal => Failed(s.batch)
        | _ => p
      }
    | _ => p
  }

  /** The board's answer to post / create_thread with key = batch: duplicate on the same part, key-in-use elsewhere. */
  pure def serve(board: List[Post], post: Post, create: bool): { board: List[Post], reply: Reply, dedup: bool } =
    val earlier = board.select(p => p.key == post.key)
    if (earlier.length() > 0)
      { board: board, reply: if (earlier[0].part == post.part) Applied else KeyInUse, dedup: true }
    else if (not(create) and postsIn(board, post.part) >= PART_CAP)
      { board: board, reply: Full, dedup: false }
    else
      { board: board.append(post), reply: Applied, dedup: false }

  pure def answer(reply: Reply, part: int): Ev = match reply {
    | Applied => EvPosted
    | KeyInUse => EvPosted
    | Full => EvFull(part + 1)
  }

  pure def settle(st: World, pid: str, after: Proc): World = { ...st, procs: st.procs.set(pid, after) }

  pure def call(st: World, pid: str, s: Attempt, create: bool, net: Net): World =
    val served = serve(st.board, { key: s.batch, events: st.contents.get(s.batch), part: s.part }, create)
    val proc = st.procs.get(pid)
    val dedups = if (served.dedup) st.dedups + 1 else st.dedups
    match net {
      | Ok => settle({ ...st, board: served.board, dedups: dedups }, pid, flush(proc, answer(served.reply, s.part)))
      | Lost => settle({ ...st, board: served.board, dedups: dedups, lost: st.lost + 1 }, pid, flush(proc, EvTransient))
      | Transient => settle(st, pid, flush(proc, EvTransient))
      | Fatal => settle(st, pid, flush(proc, EvFatal))
    }

  pure def isIdle(p: Proc): bool = match p { | Idle => true | _ => false }
  pure def isClaimed(p: Proc): bool = match p { | Claimed(_) => true | _ => false }
  pure def isPosting(p: Proc): bool = match p { | Posting(_) => true | _ => false }
  pure def isRollover(p: Proc): bool = match p { | Rollover(_) => true | _ => false }
  /** The attempt a posting / rollover process carries (a placeholder for the others, which are guarded out). */
  pure def attemptOf(p: Proc): Attempt = match p { | Posting(s) => s | Rollover(s) => s | _ => { batch: -1, part: 0, attempt: 0 } }
  /** The batch a failed process holds, or -1. */
  pure def failedBatch(p: Proc): int = match p { | Failed(b) => b | _ => -1 }
  /** The batch a done process posted, or -1. */
  pure def doneBatch(p: Proc): int = match p { | Done(b) => b | _ => -1 }
  /** The batch a process holds, or -1. */
  pure def heldBatch(p: Proc): int = match p { | Claimed(b) => b | Posting(s) => s.batch | Rollover(s) => s.batch | Done(b) => b | Failed(b) => b | _ => -1 }
  pure def anySpool(st: World, e: int): bool = SIDS.exists(sid => st.spools.get(sid).contains(e))

  /** A spool becomes a new batch (renamed away, or copied under CLAIM_BY_COPY). */
  pure def mint(st: World, pid: str, sid: str, idle: bool): World = {
    ...st,
    flushing: st.flushing.put(st.batches, st.spools.get(sid)),
    contents: st.contents.put(st.batches, st.spools.get(sid)),
    spools: if (CLAIM_BY_COPY) st.spools else st.spools.set(sid, Set()),
    batches: st.batches + 1,
    procs: st.procs.set(pid, Claimed(st.batches)),
    idleTakes: if (idle) st.idleTakes + 1 else st.idleTakes,
  }

  action init = all {
    w' = {
      spools: SIDS.mapBy(_ => Set()),
      contents: Map(),
      appended: 0,
      batches: 0,
      flushing: Map(),
      parked: Map(),
      board: List(),
      procs: PIDS.mapBy(_ => Idle),
      lost: 0,
      dedups: 0,
      reclaims: 0,
      rollovers: 0,
      staleReclaims: 0,
      idleTakes: 0,
    },
  }

  /** A hook records one event in its session's spool. */
  action record = {
    nondet sid = SIDS.oneOf()
    all {
      w.appended < MAX_EVENTS,
      w' = { ...w, spools: w.spools.set(sid, w.spools.get(sid).union(Set(w.appended))), appended: w.appended + 1 },
    }
  }

  /** fx(idle) = claim for session sid: its own spool, else a parked batch (keeping its id), else an idle session's spool. */
  action claim = {
    nondet pid = PIDS.oneOf()
    nondet sid = SIDS.oneOf()
    nondet other = SIDS.oneOf()
    nondet idle = Set(true, false).oneOf()
    all {
      isIdle(w.procs.get(pid)),
      if (w.spools.get(sid).size() > 0) {
        if (w.batches < MAX_BATCHES) w' = mint(w, pid, sid, false) else w' = { ...w, procs: w.procs.set(pid, Empty) }
      } else if (w.parked.keys().size() > 0) {
        nondet b = w.parked.keys().oneOf()
        w' = {
          ...w,
          flushing: w.flushing.put(b, w.parked.get(b)),
          parked: without(w.parked, b),
          procs: w.procs.set(pid, Claimed(b)),
          reclaims: w.reclaims + 1,
        }
      } else if (idle and other != sid and w.spools.get(other).size() > 0 and w.batches < MAX_BATCHES) {
        w' = mint(w, pid, other, true)
      } else {
        w' = { ...w, procs: w.procs.set(pid, Empty) }
      },
    }
  }

  /** parkStale: a held batch is taken for a crashed flush and parked under its id; its holder keeps running. */
  action reclaim = all {
    w.flushing.keys().size() > 0,
    {
      nondet b = w.flushing.keys().oneOf()
      w' = { ...w, flushing: without(w.flushing, b), parked: w.parked.put(b, w.flushing.get(b)), staleReclaims: w.staleReclaims + 1 }
    },
  }

  /** fx(claimed) = resolveThread: the latest Part, or a failure. */
  action resolve = {
    nondet pid = PIDS.oneOf()
    nondet net = Set(Ok, Transient, Fatal).oneOf()
    val ev = match net { | Ok => EvResolved(latestPart(w.board)) | Fatal => EvFatal | _ => EvTransient }
    all { isClaimed(w.procs.get(pid)), w' = { ...w, procs: w.procs.set(pid, flush(w.procs.get(pid), ev)) } }
  }

  /** fx(posting) = post{threadID, body, idempotencyKey}. */
  action post = {
    nondet pid = PIDS.oneOf()
    nondet net = Set(Ok, Lost, Transient, Fatal).oneOf()
    all { isPosting(w.procs.get(pid)), w' = call(w, pid, attemptOf(w.procs.get(pid)), false, net) }
  }

  /** fx(rollover) = createNextPart{part, body, idempotencyKey}. */
  action rollover = {
    nondet pid = PIDS.oneOf()
    nondet net = Set(Ok, Lost, Transient, Fatal).oneOf()
    all { isRollover(w.procs.get(pid)), w' = call({ ...w, rollovers: w.rollovers + 1 }, pid, attemptOf(w.procs.get(pid)), true, net) }
  }

  /** fx(failed) = restore{batchID}: rename the (possibly shared) flushing file to pending; gone (reclaimed) is a no-op. */
  action restore = {
    nondet pid = PIDS.oneOf()
    val b = failedBatch(w.procs.get(pid))
    val held = w.flushing.keys().contains(b)
    all {
      b >= 0,
      w' = {
        ...w,
        flushing: without(w.flushing, b),
        parked: if (RESTORE_KEEPS_ID and held) w.parked.put(b, w.flushing.get(b)) else w.parked,
        spools: if (not(RESTORE_KEEPS_ID) and held) w.spools.set("S1", w.spools.get("S1").union(w.flushing.get(b))) else w.spools,
        procs: w.procs.set(pid, Idle),
      },
    }
  }

  /** fx(done) = discard{batchID}: delete the (possibly shared) flushing-<id> (copying: drop those events from the spools). */
  action discard = {
    nondet pid = PIDS.oneOf()
    val b = doneBatch(w.procs.get(pid))
    all {
      b >= 0,
      w' = {
        ...w,
        flushing: without(w.flushing, b),
        spools: if (CLAIM_BY_COPY) SIDS.mapBy(sid => w.spools.get(sid).exclude(w.contents.get(b))) else w.spools,
        procs: w.procs.set(pid, Idle),
      },
    }
  }

  /** fx(empty) = none: nothing was claimed; the next Stop spawns a new flush. */
  action finish = {
    nondet pid = PIDS.oneOf()
    all { w.procs.get(pid) == Empty, w' = { ...w, procs: w.procs.set(pid, Idle) } }
  }

  action step = any { record, claim, reclaim, resolve, post, rollover, discard, restore, finish }

  // --- invariants ---
  /** Every appended event is in a spool, in a flushing or parked batch, or on the board. */
  val noLoss = 0.to(w.appended - 1).forall(e => anySpool(w, e) or heldIn(w.flushing, e) or heldIn(w.parked, e) or onBoard(w.board, e))
  /** No event appears in two posts on the board. */
  val noDuplicate = w.board.indices().forall(i => w.board.indices().forall(j => i == j or w.board[i].events.intersect(w.board[j].events) == Set()))
  val safety = noLoss and noDuplicate

  // --- reachability witnesses (violated by design) ---
  val neverLostResponse = w.lost == 0
  val neverDedup = w.dedups == 0
  val neverReclaimed = w.reclaims == 0
  val neverRolledOver = w.rollovers == 0
  val neverStaleReclaimed = w.staleReclaims == 0
  /** Two processes hold the same batch at once (a slow holder and the flush that reclaimed its batch). */
  val neverSharedHold = not(PIDS.exists(p => PIDS.exists(q => p != q and heldBatch(w.procs.get(p)) >= 0 and heldBatch(w.procs.get(p)) == heldBatch(w.procs.get(q)))))
  val neverIdleTaken = w.idleTakes == 0
}

module flushCorrect {
  import memoryFlush(CLAIM_BY_COPY = false, RESTORE_KEEPS_ID = true).*
}

module flushBugCopy {
  import memoryFlush(CLAIM_BY_COPY = true, RESTORE_KEEPS_ID = true).*
}

module flushBugNewID {
  import memoryFlush(CLAIM_BY_COPY = false, RESTORE_KEEPS_ID = false).*
}
