// -*- mode: Bluespec; -*-
/**
 * The memory plugin's flush (agent plugins design spec §8.4; plugins/bot-2ch-memory/scripts/flush-machine.ts).
 *
 * Hooks append turn events to a spool file per session. Each Stop spawns a detached flush process, so two flushes
 * can run at once. A flush claims by renaming a file to flushing-<batchID> (only one claim wins; module spoolClaim
 * below checks that at the level of the file system calls, where on Windows two renames can both succeed), in this order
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
 * A response can be lost after the post landed. THREAD_FULL and a gone thread (THREAD_NOT_FOUND / THREAD_ARCHIVED)
 * send the process back to resolving the thread (thread.ts ensureThread: list first, create the next Part only
 * when no open Part exists), bounded by MAX_RESOLVES. Other participants post too and roll over on their own,
 * so a process can hold a stale Part. Retries are bounded by MAX_ATTEMPTS; a failed flush restores its batch,
 * keeping its batchID, so the next Stop re-sends the same key. A batch whose record the board refuses for good leaves
 * the queue instead (setAside, a file of its own stage): it is claimed again only after the session's own spool and the
 * parked batches, so it holds up no other batch, and it is never dropped. That it is left alone for REFUSED_RETRY_MS
 * is abstracted (due), and so is a file error, which only moves the claim on to the next file.
 *
 *   CLAIM_BY_COPY     <-> false: claim is rename(spool, flushing-<id>); true: copy the spool, drop it after posting
 *   RESTORE_KEEPS_ID  <-> true: restore{batchID} parks the batch with its id; false: merges it back into the spool
 *   REFUSED_ASIDE     <-> true: a refused batch is set aside (refused-<id>); false: it is parked like a failed one (issue #256)
 *   Proc variants     <-> FlushState (idle / claimed{resolves} / posting{attempt, resolves} / done{batchID} / empty / failed{batchID} / refused{batchID})
 *   Ev                <-> FlushEvent (EvFull = threadFull, EvGone = threadGone, EvRefused = recordRefused; threadRefused (THREAD_RULES_NOT_MET) moves the same way, and resolve then always opens the next Part); flush(p, ev) <-> transition()
 *   claim / resolve / post / discard / restore / setAside <-> fx = claim / resolveThread / post / discard / restore / setAside
 *   parts             <-> the Parts on the board; resolve creates parts + 1 only when the newest is full
 *   MAX_RESOLVES      <-> flush-machine.ts MAX_RESOLVES (5 there, 3 here to keep the search small)
 *   others            <-> another participant's post, which also rolls over a full Part
 *   reclaim           <-> parkStale in claim (a flushing file older than STALE_FLUSH_MS is renamed back to pending)
 *   contents          <-> the events read at claim time: a process posts from memory, not from the file
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/memory-flush.qnt
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=safety --max-samples 10000 --max-steps 30         # holds
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushBugCopy --invariant=noDuplicate --max-samples 10000 --max-steps 30    # violated (bug instance)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushBugNewID --invariant=noDuplicate --max-samples 10000 --max-steps 30   # violated (bug instance)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushBugRefusedParked --invariant=refusedLeavesQueue --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverSetAside --max-samples 10000 --max-steps 30     # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverAsideRetried --max-samples 10000 --max-steps 30 # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverLostResponse --max-samples 10000 --max-steps 30 # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverDedup --max-samples 10000 --max-steps 30        # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverReclaimed --max-samples 10000 --max-steps 30    # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverRolledOver --max-samples 10000 --max-steps 30   # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverOthersRolledOver --max-samples 10000 --max-steps 30 # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverRejoined --max-samples 10000 --max-steps 30     # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverGone --max-samples 10000 --max-steps 30         # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverStaleReclaimed --max-samples 10000 --max-steps 30 # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverSharedHold --max-samples 10000 --max-steps 30   # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=flushCorrect --invariant=neverIdleTaken --max-samples 10000 --max-steps 30    # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=claimWindows --invariant=safety --max-samples 50000 --max-steps 20         # holds
 *   mise exec -- quint run specs/memory-flush.qnt --main=claimWindows --invariant=exclusiveClaim --max-samples 50000 --max-steps 20 # violated by design (witness: the residual after a broken lock)
 *   mise exec -- quint run specs/memory-flush.qnt --main=claimPOSIX --invariant=exclusiveClaim --max-samples 50000 --max-steps 20   # holds
 *   mise exec -- quint run specs/memory-flush.qnt --main=claimPOSIX --invariant=noLoss --max-samples 50000 --max-steps 20           # holds
 *   mise exec -- quint run specs/memory-flush.qnt --main=claimRenameOnlyPOSIX --invariant=exclusiveClaim --max-samples 50000 --max-steps 20 # holds
 *   mise exec -- quint run specs/memory-flush.qnt --main=claimBugRenameOnly --invariant=exclusiveUnlessBroken --max-samples 10000 --max-steps 20 # violated (bug instance)
 *   mise exec -- quint run specs/memory-flush.qnt --main=claimBugRenameOnly --invariant=noLoss --max-samples 50000 --max-steps 20   # holds
 *   mise exec -- quint run specs/memory-flush.qnt --main=claimWindows --invariant=neverGot --max-samples 10000 --max-steps 20       # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=claimWindows --invariant=neverBroken --max-samples 10000 --max-steps 20    # violated by design (witness)
 *   mise exec -- quint run specs/memory-flush.qnt --main=claimWindows --invariant=neverGotAfterBreak --max-samples 10000 --max-steps 20 # violated by design (witness)
 */
module memoryFlush {
  /** true models a claim that copies the spool and clears it only after posting, instead of renaming it. */
  const CLAIM_BY_COPY: bool
  /** false models a restore that merges the batch back into the spool, so the next claim mints a new batchID. */
  const RESTORE_KEEPS_ID: bool
  /** false models a refused batch parked like a failed one, so it is claimed ahead of the batches behind it again. */
  const REFUSED_ASIDE: bool

  pure val PIDS = Set("A", "B")
  pure val SIDS = Set("S1", "S2")
  pure val MAX_EVENTS = 4
  pure val MAX_BATCHES = 6
  pure val MAX_ATTEMPTS = 3
  pure val MAX_RESOLVES = 3
  pure val PART_CAP = 2
  pure val MAX_OTHERS = 3

  type Resolving = { batch: int, resolves: int }
  type Attempt = { batch: int, part: int, attempt: int, resolves: int }
  type Proc = Idle | Claimed(Resolving) | Posting(Attempt) | Done(int) | Empty | Failed(int) | Refused(int)
  type Ev = EvResolved(int) | EvPosted | EvFull | EvGone | EvRefused | EvTransient | EvFatal
  /** What the network did with one call: answered, applied but lost the answer, failed before the board, met a deleted thread, or had its record refused. */
  type Net = Ok | Lost | Transient | Fatal | Gone | Refuse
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
    /** refused-<batchID> files: batches whose record the board refused. */
    aside: int -> Set[int],
    /** batches put away after a refusal and not claimed since. */
    refusedLast: Set[int],
    board: List[Post],
    /** the newest Part on the board (Part1 exists from the start). */
    parts: int,
    procs: str -> Proc,
    lost: int,
    /** calls the board answered from an earlier post with the same key (a resend after a lost response). */
    dedups: int,
    /** claims of a parked batch. */
    reclaims: int,
    rollovers: int,
    staleReclaims: int,
    idleTakes: int,
    others: int,
    othersRollovers: int,
    /** resolves after THREAD_FULL that found a Part someone else had already opened. */
    rejoins: int,
    gones: int,
    asideRetries: int,
  }

  var w: World

  pure def without(m: int -> Set[int], k: int): int -> Set[int] = m.keys().exclude(Set(k)).mapBy(x => m.get(x))
  pure def heldIn(m: int -> Set[int], e: int): bool = m.keys().exists(k => m.get(k).contains(e))
  pure def onBoard(board: List[Post], e: int): bool = board.indices().exists(i => board[i].events.contains(e))
  pure def postsIn(board: List[Post], part: int): int = board.select(p => p.part == part).length()

  /** Back to resolving the thread while resolves remain; the batch fails once MAX_RESOLVES resolutions are used. */
  pure def reresolve(s: Attempt): Proc = if (s.resolves < MAX_RESOLVES) Claimed({ batch: s.batch, resolves: s.resolves + 1 }) else Failed(s.batch)

  /** flush-machine.ts transition(): an event that does not apply leaves the state as it is. */
  pure def flush(p: Proc, ev: Ev): Proc = match p {
    | Claimed(c) => match ev {
        | EvResolved(part) => Posting({ batch: c.batch, part: part, attempt: 1, resolves: c.resolves })
        | EvTransient => Failed(c.batch)
        | EvFatal => Failed(c.batch)
        | _ => p
      }
    | Posting(s) => match ev {
        | EvPosted => Done(s.batch)
        | EvFull => reresolve(s)
        | EvGone => reresolve(s)
        | EvTransient => if (s.attempt < MAX_ATTEMPTS) Posting({ ...s, attempt: s.attempt + 1 }) else Failed(s.batch)
        | EvFatal => Failed(s.batch)
        | EvRefused => Refused(s.batch)
        | _ => p
      }
    | _ => p
  }

  /** The board's answer to post with key = batch: duplicate on the same part, key-in-use elsewhere, else full or applied. */
  pure def serve(board: List[Post], post: Post): { board: List[Post], reply: Reply, dedup: bool } =
    val earlier = board.select(p => p.key == post.key)
    if (earlier.length() > 0)
      { board: board, reply: if (earlier[0].part == post.part) Applied else KeyInUse, dedup: true }
    else if (postsIn(board, post.part) >= PART_CAP)
      { board: board, reply: Full, dedup: false }
    else
      { board: board.append(post), reply: Applied, dedup: false }

  pure def answer(reply: Reply): Ev = match reply {
    | Applied => EvPosted
    | KeyInUse => EvPosted
    | Full => EvFull
  }

  pure def settle(st: World, pid: str, after: Proc): World = { ...st, procs: st.procs.set(pid, after) }

  pure def call(st: World, pid: str, s: Attempt, net: Net): World =
    val served = serve(st.board, { key: s.batch, events: st.contents.get(s.batch), part: s.part })
    val proc = st.procs.get(pid)
    val dedups = if (served.dedup) st.dedups + 1 else st.dedups
    match net {
      | Ok => settle({ ...st, board: served.board, dedups: dedups }, pid, flush(proc, answer(served.reply)))
      | Lost => settle({ ...st, board: served.board, dedups: dedups, lost: st.lost + 1 }, pid, flush(proc, EvTransient))
      | Transient => settle(st, pid, flush(proc, EvTransient))
      | Fatal => settle(st, pid, flush(proc, EvFatal))
      | Gone => settle({ ...st, gones: st.gones + 1 }, pid, flush(proc, EvGone))
      | Refuse => settle(st, pid, flush(proc, EvRefused))
    }

  pure def isIdle(p: Proc): bool = match p { | Idle => true | _ => false }
  pure def isClaimed(p: Proc): bool = match p { | Claimed(_) => true | _ => false }
  pure def isPosting(p: Proc): bool = match p { | Posting(_) => true | _ => false }
  /** The attempt a posting process carries (a placeholder for the others, which are guarded out). */
  pure def attemptOf(p: Proc): Attempt = match p { | Posting(s) => s | _ => { batch: -1, part: 0, attempt: 0, resolves: 0 } }
  /** How many resolutions a claimed process has used (a placeholder for the others, which are guarded out). */
  pure def resolvesOf(p: Proc): int = match p { | Claimed(c) => c.resolves | _ => 0 }
  /** The batch a failed process holds, or -1. */
  pure def failedBatch(p: Proc): int = match p { | Failed(b) => b | _ => -1 }
  /** The batch a process holds whose record was refused, or -1. */
  pure def refusedBatch(p: Proc): int = match p { | Refused(b) => b | _ => -1 }
  /** The batch a done process posted, or -1. */
  pure def doneBatch(p: Proc): int = match p { | Done(b) => b | _ => -1 }
  /** The batch a process holds, or -1. */
  pure def heldBatch(p: Proc): int = match p { | Claimed(c) => c.batch | Posting(s) => s.batch | Done(b) => b | Failed(b) => b | Refused(b) => b | _ => -1 }
  pure def anySpool(st: World, e: int): bool = SIDS.exists(sid => st.spools.get(sid).contains(e))

  /** A spool becomes a new batch (renamed away, or copied under CLAIM_BY_COPY). */
  pure def mint(st: World, pid: str, sid: str, idle: bool): World = {
    ...st,
    flushing: st.flushing.put(st.batches, st.spools.get(sid)),
    contents: st.contents.put(st.batches, st.spools.get(sid)),
    spools: if (CLAIM_BY_COPY) st.spools else st.spools.set(sid, Set()),
    batches: st.batches + 1,
    procs: st.procs.set(pid, Claimed({ batch: st.batches, resolves: 1 })),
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
      aside: Map(),
      refusedLast: Set(),
      board: List(),
      parts: 1,
      procs: PIDS.mapBy(_ => Idle),
      lost: 0,
      dedups: 0,
      reclaims: 0,
      rollovers: 0,
      staleReclaims: 0,
      idleTakes: 0,
      others: 0,
      othersRollovers: 0,
      rejoins: 0,
      gones: 0,
      asideRetries: 0,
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

  /** fx(idle) = claim for session sid: its own spool, else a parked batch (keeping its id), else an idle session's spool, else a refused batch that is due (keeping its id). */
  action claim = {
    nondet pid = PIDS.oneOf()
    nondet sid = SIDS.oneOf()
    nondet other = SIDS.oneOf()
    nondet idle = Set(true, false).oneOf()
    nondet due = Set(true, false).oneOf()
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
          procs: w.procs.set(pid, Claimed({ batch: b, resolves: 1 })),
          reclaims: w.reclaims + 1,
          refusedLast: w.refusedLast.exclude(Set(b)),
        }
      } else if (idle and other != sid and w.spools.get(other).size() > 0 and w.batches < MAX_BATCHES) {
        w' = mint(w, pid, other, true)
      } else if (due and w.aside.keys().size() > 0) {
        nondet b = w.aside.keys().oneOf()
        w' = {
          ...w,
          flushing: w.flushing.put(b, w.aside.get(b)),
          aside: without(w.aside, b),
          procs: w.procs.set(pid, Claimed({ batch: b, resolves: 1 })),
          refusedLast: w.refusedLast.exclude(Set(b)),
          asideRetries: w.asideRetries + 1,
        }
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

  /**
   * Fatal also stands for a listing left incomplete without the exact title: nothing is opened, the batch is parked.
   * fx(claimed) = resolveThread: list first; use the newest Part when it is open, else create the next one
   * (create_thread is keyed by the Part, so two of our processes open the same one). Or a failure.
   */
  action resolve = {
    nondet pid = PIDS.oneOf()
    nondet net = Set(Ok, Transient, Fatal).oneOf()
    val full = postsIn(w.board, w.parts) >= PART_CAP
    val part = if (full) w.parts + 1 else w.parts
    val ev = match net { | Ok => EvResolved(part) | Fatal => EvFatal | _ => EvTransient }
    val opened = net == Ok and full
    val rejoined = net == Ok and not(full) and resolvesOf(w.procs.get(pid)) > 1
    all {
      isClaimed(w.procs.get(pid)),
      w' = {
        ...w,
        parts: part,
        rollovers: if (opened) w.rollovers + 1 else w.rollovers,
        rejoins: if (rejoined) w.rejoins + 1 else w.rejoins,
        procs: w.procs.set(pid, flush(w.procs.get(pid), ev)),
      },
    }
  }

  /** fx(posting) = post{threadID, body, idempotencyKey}. */
  action post = {
    nondet pid = PIDS.oneOf()
    nondet net = Set(Ok, Lost, Transient, Fatal, Gone, Refuse).oneOf()
    all { isPosting(w.procs.get(pid)), w' = call(w, pid, attemptOf(w.procs.get(pid)), net) }
  }

  /** Another participant posts to the newest Part, opening the next one first when it is full. Its keys are its own. */
  action othersPost = {
    val full = postsIn(w.board, w.parts) >= PART_CAP
    val part = if (full) w.parts + 1 else w.parts
    all {
      w.others < MAX_OTHERS,
      w' = {
        ...w,
        board: w.board.append({ key: -1 - w.others, events: Set(), part: part }),
        parts: part,
        others: w.others + 1,
        othersRollovers: if (full) w.othersRollovers + 1 else w.othersRollovers,
      },
    }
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

  /** fx(refused) = setAside{batchID}: rename the (possibly shared) flushing file to refused; gone (reclaimed) is a no-op. */
  action setAside = {
    nondet pid = PIDS.oneOf()
    val b = refusedBatch(w.procs.get(pid))
    val held = w.flushing.keys().contains(b)
    all {
      b >= 0,
      w' = {
        ...w,
        flushing: without(w.flushing, b),
        aside: if (REFUSED_ASIDE and held) w.aside.put(b, w.flushing.get(b)) else w.aside,
        parked: if (not(REFUSED_ASIDE) and held) w.parked.put(b, w.flushing.get(b)) else w.parked,
        refusedLast: if (held) w.refusedLast.union(Set(b)) else w.refusedLast,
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

  action step = any { record, claim, reclaim, resolve, post, othersPost, discard, restore, setAside, finish }

  // --- invariants ---
  /** Every appended event is in a spool, in a flushing, parked or refused batch, or on the board. */
  val noLoss = 0.to(w.appended - 1).forall(e => anySpool(w, e) or heldIn(w.flushing, e) or heldIn(w.parked, e) or heldIn(w.aside, e) or onBoard(w.board, e))
  /** No event appears in two posts on the board. */
  val noDuplicate = w.board.indices().forall(i => w.board.indices().forall(j => i == j or w.board[i].events.intersect(w.board[j].events) == Set()))
  /** A batch put away after a refusal does not wait in the queue, where it would be claimed ahead of the others again. */
  val refusedLeavesQueue = w.refusedLast.intersect(w.parked.keys()) == Set()
  val safety = noLoss and noDuplicate and refusedLeavesQueue

  // --- reachability witnesses (violated by design) ---
  val neverLostResponse = w.lost == 0
  val neverDedup = w.dedups == 0
  val neverReclaimed = w.reclaims == 0
  val neverRolledOver = w.rollovers == 0
  val neverStaleReclaimed = w.staleReclaims == 0
  /** Two processes hold the same batch at once (a slow holder and the flush that reclaimed its batch). */
  val neverSharedHold = not(PIDS.exists(p => PIDS.exists(q => p != q and heldBatch(w.procs.get(p)) >= 0 and heldBatch(w.procs.get(p)) == heldBatch(w.procs.get(q)))))
  val neverIdleTaken = w.idleTakes == 0
  val neverOthersRolledOver = w.othersRollovers == 0
  /** A process that met THREAD_FULL on a stale Part joined the Part another participant had opened. */
  val neverRejoined = w.rejoins == 0
  val neverGone = w.gones == 0
  val neverSetAside = w.aside.keys() == Set()
  /** A refused batch is claimed again once the own spool and the parked batches are gone. */
  val neverAsideRetried = w.asideRetries == 0
}

module flushCorrect {
  import memoryFlush(CLAIM_BY_COPY = false, RESTORE_KEEPS_ID = true, REFUSED_ASIDE = true).*
}

module flushBugCopy {
  import memoryFlush(CLAIM_BY_COPY = true, RESTORE_KEEPS_ID = true, REFUSED_ASIDE = true).*
}

module flushBugNewID {
  import memoryFlush(CLAIM_BY_COPY = false, RESTORE_KEEPS_ID = false, REFUSED_ASIDE = true).*
}

module flushBugRefusedParked {
  import memoryFlush(CLAIM_BY_COPY = false, RESTORE_KEEPS_ID = true, REFUSED_ASIDE = false).*
}

/**
 * The claim of one spool file by concurrent claimers (spool.ts claimFile), at the level of the file system calls.
 * With WINDOWS_RENAME a rename opens the source when it starts and moves that file, wherever it is by then, when it
 * ends (MoveFileExW): two renames of one source can both succeed, the later one moving the file the earlier one took
 * (issue #55). So it resolves (resolve) and moves (move) in two steps; without it, rename is one step. A claimer owns
 * the batch when its read finds the file at its own target. With LOCKED, a claimer first creates `<source>.lock`
 * exclusively, renames only after that, and removes the lock path before it reads. A lock is stale when it is older
 * than STALE_FLUSH_MS, whether its holder crashed or is only suspended (a laptop asleep mid-rename): time is
 * abstracted, so any held lock may be found stale. The claimer that finds it removes whatever lock is there then,
 * and takes nothing.
 *
 * Residual (Windows only): when a lock is broken while its holder is still inside its rename, the holder's late move
 * and the next claimer's rename can both succeed, and both read the batch: the turn is posted twice, never lost.
 * exclusiveUnlessBroken states that bound; exclusiveClaim itself holds without WINDOWS_RENAME.
 *
 *   LOCKED          <-> true: PlatformFS.createExclusive is there (the Node platform); false: the rename-only claim
 *   WINDOWS_RENAME  <-> rename as MoveFileExW does it (two steps); false: POSIX rename(2), one step
 *   Claimer         <-> claimFile's steps: lock / rename (resolve + move) / release / read
 *   Got             <-> claimFile answered the batch; Skipped <-> it answered null (no source, or the lock is busy)
 */
module spoolClaim {
  const LOCKED: bool
  const WINDOWS_RENAME: bool

  pure val CLAIMERS = Set("a", "b", "c")

  type Claimer = Start | Locked | Resolved | Moved | Released | Breaking | Got | Missed | Skipped | Crashed
  /** Where the one spool file is: still at the source, or at the target of the claimer whose rename moved it last. */
  type Loc = AtSource | AtTarget(str)

  var loc: Loc
  /** The claimer whose create made the `<source>.lock` there now, "" when there is none. */
  var lock: str
  var claimers: str -> Claimer
  var breaks: int

  action init = all { loc' = AtSource, lock' = "", claimers' = CLAIMERS.mapBy(_ => Start), breaks' = 0 }

  def at(c: str): Claimer = claimers.get(c)
  /** fs.remove(lockPath) removes whatever lock is at the path, not only the caller's own. */
  val unlocked: str = if (LOCKED) "" else lock

  /** createExclusive(`<source>.lock`): one creator wins; EEXIST is busy, or stale when the lock is old (any held lock may be). */
  action takeLock(c: str): bool = all {
    at(c) == Start,
    if (not(LOCKED)) all { claimers' = claimers.set(c, Locked), lock' = lock }
    else if (lock == "") all { claimers' = claimers.set(c, Locked), lock' = c }
    else nondet old = Set(true, false).oneOf()
    all { claimers' = claimers.set(c, if (old) Breaking else Skipped), lock' = lock },
    loc' = loc,
    breaks' = breaks,
  }

  /** A stale lock is removed (stat, then remove: whatever lock is there by then), and this claim takes nothing. */
  action breakLock(c: str): bool = all {
    at(c) == Breaking,
    claimers' = claimers.set(c, Skipped),
    lock' = "",
    loc' = loc,
    breaks' = breaks + 1,
  }

  /** rename starts: it finds the source (and, with one-step rename, moves it), or fails ENOENT (released, nothing to claim). */
  action resolve(c: str): bool = all {
    at(c) == Locked,
    if (loc != AtSource) all { claimers' = claimers.set(c, Skipped), lock' = unlocked, loc' = loc }
    else if (WINDOWS_RENAME) all { claimers' = claimers.set(c, Resolved), lock' = lock, loc' = loc }
    else all { claimers' = claimers.set(c, Moved), lock' = lock, loc' = AtTarget(c) },
    breaks' = breaks,
  }

  /** A two-step rename ends: the file it found moves to this claimer's target, from wherever it is now. */
  action move(c: str): bool = all {
    at(c) == Resolved,
    loc' = AtTarget(c),
    claimers' = claimers.set(c, Moved),
    lock' = lock,
    breaks' = breaks,
  }

  action release(c: str): bool = all {
    at(c) == Moved,
    claimers' = claimers.set(c, Released),
    lock' = unlocked,
    loc' = loc,
    breaks' = breaks,
  }

  action read(c: str): bool = all {
    at(c) == Released,
    claimers' = claimers.set(c, if (loc == AtTarget(c)) Got else Missed),
    lock' = lock,
    loc' = loc,
    breaks' = breaks,
  }

  /** A claimer dies inside the claim, leaving its lock behind. */
  action crash(c: str): bool = all {
    Set(Locked, Resolved, Moved).contains(at(c)),
    claimers' = claimers.set(c, Crashed),
    lock' = lock,
    loc' = loc,
    breaks' = breaks,
  }

  action step = nondet c = CLAIMERS.oneOf() any { takeLock(c), breakLock(c), resolve(c), move(c), release(c), read(c), crash(c) }

  /** Two concurrent claims never both get the same lines. */
  val exclusiveClaim = CLAIMERS.forall(p => CLAIMERS.forall(q => p == q or not(at(p) == Got and at(q) == Got)))
  /** With the lock, two claims get the same lines only after a lock was broken: the residual, a duplicate post. */
  val exclusiveUnlessBroken = exclusiveClaim or breaks > 0
  /** The batch is never lost: it is at the source, or at the target of a claimer that got it, crashed, or has yet to read. */
  val noLoss = match loc {
    | AtSource => true
    | AtTarget(c) => not(Set(Missed, Skipped).contains(at(c)))
  }
  val safety = exclusiveUnlessBroken and noLoss

  // --- reachability witnesses (violated by design) ---
  val neverGot = CLAIMERS.forall(c => at(c) != Got)
  val neverBroken = breaks == 0
  /** A lock was broken and the batch was still claimed afterwards. */
  val neverGotAfterBreak = not(breaks > 0 and CLAIMERS.exists(c => at(c) == Got))
}

/** The Node platform on Windows: the lock, and the residual after a broken lock. */
module claimWindows {
  import spoolClaim(LOCKED = true, WINDOWS_RENAME = true).*
}

/** The Node platform on POSIX: a broken lock is harmless, since a rename that finds its source also moves it. */
module claimPOSIX {
  import spoolClaim(LOCKED = true, WINDOWS_RENAME = false).*
}

/** The old claim on Windows (and the mod's today, across processes): rename is the only lock. */
module claimBugRenameOnly {
  import spoolClaim(LOCKED = false, WINDOWS_RENAME = true).*
}

/** The old claim on POSIX, which was right there. */
module claimRenameOnlyPOSIX {
  import spoolClaim(LOCKED = false, WINDOWS_RENAME = false).*
}
