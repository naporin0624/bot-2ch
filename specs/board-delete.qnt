// -*- mode: Bluespec; -*-
/**
 * Deleting a board from the UI (admins only; docs/superpowers/plans/2026-12-19-board-delete.md).
 *
 * One admin's dialog sends DELETE /api/boards/:slug; the server soft-deletes the board when it is live and answers
 * 404 when it is already gone (deleted by this request whose answer was lost, or by someone else). A response can
 * be lost, which the dialog sees as a failure it may retry. Another tab shows the "deleted" notice only from its own
 * pull: the boardDeleted signal only asks it to pull, so the signal itself is not modelled (a pull can happen any time).
 *
 * Mirrors apps/web/src/features/board/board-delete/machine.ts:
 *   Dialog variants       <-> BoardDeleteState (idle / confirming / submitting{request} / failed{input, failure} / done{nav})
 *   Input(matches, valid) <-> canSubmit(state): typed === slug and reason within reasonSchema
 *   action issue          <-> the driver: fx(submitting{requested}) = deleteBoard, then `issued`
 *   action receive        <-> succeeded / rejected(kind) from the request's answer
 *   action navigate       <-> fx(done{requested}) = forgetBoard + navigateHome, then `issued`
 *   action otherPull      <-> useBoardStream's pull: the board query 404 is the notice
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/board-delete.qnt
 *   mise exec -- quint run specs/board-delete.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 20                    # holds
 *   mise exec -- quint run specs/board-delete.qnt --main=bugNoIssued --invariant=atMostOneRequest --max-samples 10000 --max-steps 20        # violated (bug instance)
 *   mise exec -- quint run specs/board-delete.qnt --main=bugNotFoundFails --invariant=notFoundIsDone --max-samples 10000 --max-steps 20     # violated (bug instance)
 *   mise exec -- quint run specs/board-delete.qnt --main=bugNoticeOnAnyFailure --invariant=noticeOnlyWhenDeleted --max-samples 10000 --max-steps 20 # violated (bug instance)
 *   mise exec -- quint run specs/board-delete.qnt --main=correct --invariant=neverDone --max-samples 10000 --max-steps 20                  # violated by design (witness)
 *   mise exec -- quint run specs/board-delete.qnt --main=correct --invariant=neverRetried --max-samples 10000 --max-steps 20               # violated by design (witness)
 *   mise exec -- quint run specs/board-delete.qnt --main=correct --invariant=neverNotice --max-samples 10000 --max-steps 20                # violated by design (witness)
 */
module boardDelete {
  /** false models a driver that never acknowledges the request effect, so every dispatch sends it again. */
  const ACK_REQUEST: bool
  /** false models a dialog that shows a 404 answer (the board is already gone) as a failure. */
  const NOT_FOUND_IS_DONE: bool
  /** true models a tab that takes any failed pull (network, 5xx) as the board being deleted. */
  const NOTICE_ON_ANY_FAILURE: bool

  type Input = { matches: bool, valid: bool }
  type Failure = Unavailable | NotFoundFailure
  type Dialog = Idle | Confirming(Input) | Submitting(bool) | Failed({ input: Input, failure: Failure }) | Done(bool)
  type Answer = Ok | NotFound | Lost

  var dialog: Dialog
  /** Requests on the wire that the server has not handled yet. */
  var inflight: int
  /** Answers on the wire that the dialog has not received yet. */
  var answers: List[Answer]
  var boardLive: bool
  var navigated: bool
  var otherNotice: bool
  /** Requests sent so far (the retry witness). */
  var sent: int

  pure val BOOLS = Set(false, true)
  /** The input of a sent request: submit only moves on when it fits. */
  pure val SENT = { matches: true, valid: true }

  def canSubmit: bool = match dialog {
    | Confirming(input) => input.matches and input.valid
    | Failed(f) => f.input.matches and f.input.valid
    | _ => false
  }

  action unchangedWire = all { inflight' = inflight, answers' = answers, boardLive' = boardLive }
  action unchangedGhosts = all { navigated' = navigated, otherNotice' = otherNotice, sent' = sent }

  action init = all {
    dialog' = Idle, inflight' = 0, answers' = List(), boardLive' = true,
    navigated' = false, otherNotice' = false, sent' = 0,
  }

  action open = all { dialog == Idle, dialog' = Confirming({ matches: false, valid: false }), unchangedWire, unchangedGhosts }

  /** reasonChanged / typedChanged: from confirming or failed (the error is cleared). */
  action edit = all {
    match dialog { | Confirming(_) => true | Failed(_) => true | _ => false },
    nondet matches = BOOLS.oneOf()
    nondet valid = BOOLS.oneOf()
    dialog' = Confirming({ matches: matches, valid: valid }),
    unchangedWire, unchangedGhosts,
  }

  /** cancel: ignored while submitting (the modal cannot be dismissed then) and once done. */
  action cancel = all {
    match dialog { | Confirming(_) => true | Failed(_) => true | _ => false },
    dialog' = Idle, unchangedWire, unchangedGhosts,
  }

  /** submit: only canSubmit moves on (a retry from failed keeps the input it was sent with). */
  action submit = all {
    canSubmit,
    dialog' = Submitting(false), unchangedWire, unchangedGhosts,
  }

  /** The driver runs fx(submitting{requested}) and dispatches `issued` (Submitting(true) = request sent). */
  action issue = all {
    dialog == Submitting(false),
    dialog' = Submitting(ACK_REQUEST),
    inflight' = inflight + 1,
    answers' = answers, boardLive' = boardLive,
    navigated' = navigated, otherNotice' = otherNotice, sent' = sent + 1,
  }

  action serverHandle = all {
    inflight > 0,
    nondet lost = BOOLS.oneOf()
    val answer = if (lost) Lost else if (boardLive) Ok else NotFound
    all {
      inflight' = inflight - 1,
      answers' = answers.append(answer),
      boardLive' = false,
      dialog' = dialog, unchangedGhosts,
    },
  }

  /** Someone else (MCP delete_board) deletes the board. */
  action externalDelete = all { boardLive, boardLive' = false, inflight' = inflight, answers' = answers, dialog' = dialog, unchangedGhosts }

  action receive = all {
    answers.length() > 0,
    val answer = answers.head()
    all {
      answers' = answers.tail(),
      dialog' = match dialog {
        | Submitting(_) => match answer {
            | Ok => Done(false)
            | NotFound => if (NOT_FOUND_IS_DONE) Done(false) else Failed({ input: SENT, failure: NotFoundFailure })
            | Lost => Failed({ input: SENT, failure: Unavailable })
          }
        | _ => dialog
      },
      inflight' = inflight, boardLive' = boardLive, unchangedGhosts,
    },
  }

  /** fx(done{requested}): forget the board's caches and navigate to /, then `issued`. */
  action navigate = all {
    dialog == Done(false), dialog' = Done(true), navigated' = true,
    unchangedWire, otherNotice' = otherNotice, sent' = sent,
  }

  /** Another tab pulls the board: 404 shows the notice; a failed pull leaves the page as it is. */
  action otherPull = all {
    nondet failed = BOOLS.oneOf()
    otherNotice' = (otherNotice or not(boardLive) or (failed and NOTICE_ON_ANY_FAILURE)),
    unchangedWire, dialog' = dialog, navigated' = navigated, sent' = sent,
  }

  action step = any { open, edit, cancel, submit, issue, serverHandle, externalDelete, receive, navigate, otherPull }

  // --- invariants ---
  val atMostOneRequest = inflight + answers.length() <= 1
  val navigatedOnlyAfterDeleted = navigated implies not(boardLive)
  val notFoundIsDone = match dialog { | Failed(f) => f.failure != NotFoundFailure | _ => true }
  val noticeOnlyWhenDeleted = otherNotice implies not(boardLive)
  val safety = atMostOneRequest and navigatedOnlyAfterDeleted and notFoundIsDone and noticeOnlyWhenDeleted

  // --- reachability witnesses (violated by design) ---
  val neverDone = match dialog { | Done(_) => false | _ => true }
  /** A lost answer, a retry, and still done: violated when two requests were sent and the dialog finished. */
  val neverRetried = not(sent >= 2 and navigated)
  val neverNotice = not(otherNotice)
}

module correct {
  import boardDelete(ACK_REQUEST = true, NOT_FOUND_IS_DONE = true, NOTICE_ON_ANY_FAILURE = false).*
}

module bugNoIssued {
  import boardDelete(ACK_REQUEST = false, NOT_FOUND_IS_DONE = true, NOTICE_ON_ANY_FAILURE = false).*
}

module bugNotFoundFails {
  import boardDelete(ACK_REQUEST = true, NOT_FOUND_IS_DONE = false, NOTICE_ON_ANY_FAILURE = false).*
}

module bugNoticeOnAnyFailure {
  import boardDelete(ACK_REQUEST = true, NOT_FOUND_IS_DONE = true, NOTICE_ON_ANY_FAILURE = true).*
}
