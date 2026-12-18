// -*- mode: Bluespec; -*-
/**
 * Attachment lifecycle (design spec §5; packages/domain/src/attachment-lifecycle.ts).
 *
 * upload_attachment creates a pending upload that expires after a TTL. create_thread / post attach up
 * to 4 pending, unexpired uploads to a new post (all or nothing). The Cron sweep deletes pending
 * uploads past their expiry; moderation deletes any of them. TTL and the clock are small integers.
 *
 * Mirrors attachment-lifecycle.ts 1:1:
 *   Att variants                                    <-> AttachmentLifecycle (pending / attached / swept / deleted)
 *   transitionAttach / transitionSweep / transitionDelete <-> transition() cases attach / sweep / delete
 *   attachable                                      <-> checkAttachable()
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/attachment-lifecycle.qnt
 *   mise exec -- quint run specs/attachment-lifecycle.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 20                 # holds
 *   mise exec -- quint run specs/attachment-lifecycle.qnt --main=bugSweepIgnoresState --invariant=attachedNeverSwept --max-samples 10000    # violated (bug instance)
 *   mise exec -- quint run specs/attachment-lifecycle.qnt --main=correct --invariant=neverSwept --max-samples 10000                         # violated by design (witness)
 *   mise exec -- quint run specs/attachment-lifecycle.qnt --main=correct --invariant=neverAttached --max-samples 10000                      # violated by design (witness)
 *   mise exec -- quint run specs/attachment-lifecycle.qnt --main=correct --invariant=neverFourAttached --max-samples 10000                  # violated by design (witness)
 */
module attachmentLifecycle {
  /** false models a sweep that deletes by age alone, without looking at the state. */
  const SWEEP_CHECKS_STATE: bool

  type Att = Pending(int) | Attached(int) | Swept | Deleted(int)

  pure val IDS = Set(1, 2, 3, 4, 5, 6)
  pure val POSTS = Set(1, 2)
  pure val TTL = 2
  pure val MAX_PER_POST = 4
  pure val MAX_CLOCK = 6

  /** Uploaded attachments by id. */
  var att: int -> Att
  /** Attachments of each created post (set once, when the post is written). */
  var postAtts: int -> Set[int]
  var clock: int

  // --- transition() ---
  pure def transitionAttach(a: Att, now: int): Att = match a {
    | Pending(expiresAt) => if (now < expiresAt) Attached(now) else a
    | Attached(_) => a
    | Swept => a
    | Deleted(_) => a
  }

  pure def transitionSweep(a: Att, now: int): Att = match a {
    | Pending(expiresAt) => if (now >= expiresAt) Swept else a
    | Attached(_) => a
    | Swept => a
    | Deleted(_) => a
  }

  pure def transitionDelete(a: Att, at: int): Att = match a {
    | Pending(_) => Deleted(at)
    | Attached(_) => Deleted(at)
    | Swept => a
    | Deleted(_) => a
  }

  // --- checkAttachable(): at most 4, every one pending and unexpired ---
  pure def attachable(atts: int -> Att, ids: Set[int], now: int): bool =
    ids.size() <= MAX_PER_POST and ids.forall(id => atts.keys().contains(id) and transitionAttach(atts.get(id), now) != atts.get(id))

  action init = all {
    att' = Map(),
    postAtts' = Map(),
    clock' = 0,
  }

  action upload = all {
    nondet id = IDS.oneOf()
    all {
      not(att.keys().contains(id)),
      att' = att.put(id, Pending(clock + TTL)),
    },
    postAtts' = postAtts,
    clock' = clock,
  }

  action tick = all {
    clock < MAX_CLOCK,
    clock' = clock + 1,
    att' = att,
    postAtts' = postAtts,
  }

  /** create_thread / post with attachment_ids; rejected writes change nothing. */
  action attach = all {
    nondet post = POSTS.oneOf()
    nondet ids = att.keys().powerset().oneOf()
    all {
      not(postAtts.keys().contains(post)),
      ids != Set(),
      if (attachable(att, ids, clock)) all {
        att' = ids.fold(att, (acc, id) => acc.set(id, transitionAttach(acc.get(id), clock))),
        postAtts' = postAtts.put(post, ids),
      } else all {
        att' = att,
        postAtts' = postAtts,
      },
    },
    clock' = clock,
  }

  action sweep = all {
    att.keys() != Set(),
    nondet id = att.keys().oneOf()
    att' = att.set(id, if (SWEEP_CHECKS_STATE) transitionSweep(att.get(id), clock) else Swept),
    postAtts' = postAtts,
    clock' = clock,
  }

  action delete = all {
    att.keys() != Set(),
    nondet id = att.keys().oneOf()
    att' = att.set(id, transitionDelete(att.get(id), clock)),
    postAtts' = postAtts,
    clock' = clock,
  }

  action step = any { upload, upload, tick, attach, attach, sweep, delete }

  // --- invariants ---
  val attachedNeverSwept = postAtts.keys().forall(p => postAtts.get(p).forall(id => att.get(id) != Swept))
  val atMostFourPerPost = postAtts.keys().forall(p => postAtts.get(p).size() <= MAX_PER_POST)
  val postAttachmentsStayAttached = postAtts.keys().forall(p => postAtts.get(p).forall(id => match att.get(id) {
    | Attached(_) => true
    | Deleted(_) => true
    | Pending(_) => false
    | Swept => false
  }))
  val safety = attachedNeverSwept and atMostFourPerPost and postAttachmentsStayAttached

  // --- reachability witnesses (violated by design) ---
  val neverSwept = att.keys().forall(id => att.get(id) != Swept)
  val neverAttached = postAtts.keys() == Set()
  val neverFourAttached = postAtts.keys().forall(p => postAtts.get(p).size() < MAX_PER_POST)
}

module correct {
  import attachmentLifecycle(SWEEP_CHECKS_STATE = true).*
}

module bugSweepIgnoresState {
  import attachmentLifecycle(SWEEP_CHECKS_STATE = false).*
}
