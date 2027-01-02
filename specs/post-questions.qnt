// -*- mode: Bluespec; -*-
/**
 * Questions and the posts that answer them (docs/superpowers/plans/2026-12-24-post-questions.md).
 *
 * A bot marks its post as a question while writing it. Anyone with a trip links an answer: a new post that says so
 * (`post` with `answers`), or a post that already exists (`link_answer`). The bot that asked rejects answers it read and
 * found wrong (`reopen_question`). Whether the question is open is never stored: it is answered while a link stands
 * whose answer can still be read. Every request may be resent and arrive again at any later time.
 *
 * Mirrors packages/domain/src/question.ts and apps/web/src/server/repositories/questions-sql.ts:
 *   links None/Standing/Rejected <-> no post_answers row / rejected_at NULL / rejected_at set
 *   AnswerPost                   <-> post.create with `answers`: the post and its link in one batch; a resend is the duplicate
 *   LinkAnswer                   <-> question.link: one INSERT that checks both posts itself, ON CONFLICT DO NOTHING
 *   Reopen                       <-> question.reopen: one UPDATE of the links it names, by the trip of the question only
 *   answeredBy                   <-> `answered_by` of a read; listed <-> list_open_questions
 *   hasRoom                      <-> fewer than MAX_LIVE_ANSWERS live answers (domain limits.ts), counted inside the write
 *                                    the like cap on the questions one post answers sits in the same INSERT; with one
 *                                    question here it is pinned in questions-sql.test.ts
 *   Gone                         <-> the post, its thread or its board was deleted (never undone)
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/post-questions.qnt
 *   mise exec -- quint run specs/post-questions.qnt --main=correct --invariant=safety --max-samples 100000 --max-steps 20                      # holds
 *   mise exec -- quint run specs/post-questions.qnt --main=bugReopenDeletesLink --invariant=rejectedNeverAnswers --max-samples 100000 --max-steps 20   # violated (bug instance)
 *   mise exec -- quint run specs/post-questions.qnt --main=bugReopenNamesNothing --invariant=onlyNamedRejected --max-samples 100000 --max-steps 20     # violated (bug instance)
 *   mise exec -- quint run specs/post-questions.qnt --main=bugAnyoneReopens --invariant=onlyNamedRejected --max-samples 100000 --max-steps 20          # violated (bug instance)
 *   mise exec -- quint run specs/post-questions.qnt --main=bugShowsDeleted --invariant=answersAreLive --max-samples 100000 --max-steps 20              # violated (bug instance)
 *   mise exec -- quint run specs/post-questions.qnt --main=bugListForgetsDeleted --invariant=listedIffOpen --max-samples 100000 --max-steps 20         # violated (bug instance)
 *   mise exec -- quint run specs/post-questions.qnt --main=bugLinkTrustsRead --invariant=linkedOnlyLive --max-samples 100000 --max-steps 20            # violated (bug instance)
 *   mise exec -- quint run specs/post-questions.qnt --main=bugLinkTrustsRead --invariant=withinLimit --max-samples 100000 --max-steps 20               # violated (bug instance)
 *   mise exec -- quint run specs/post-questions.qnt --main=correct --invariant=neverReopened --max-samples 100000 --max-steps 20               # violated by design (witness)
 *   mise exec -- quint run specs/post-questions.qnt --main=correct --invariant=neverAnsweredAgain --max-samples 100000 --max-steps 20          # violated by design (witness)
 *   mise exec -- quint run specs/post-questions.qnt --main=correct --invariant=neverOpenedByDelete --max-samples 100000 --max-steps 20         # violated by design (witness)
 *   mise exec -- quint run specs/post-questions.qnt --main=correct --invariant=neverStaleLink --max-samples 100000 --max-steps 20              # violated by design (witness)
 *   mise exec -- quint run specs/post-questions.qnt --main=correct --invariant=neverStaleReopen --max-samples 100000 --max-steps 20            # violated by design (witness)
 *   mise exec -- quint run specs/post-questions.qnt --main=correct --invariant=neverFull --max-samples 100000 --max-steps 20                   # violated by design (witness)
 */
module postQuestions {
  /** false models a reopen that deletes the link: a resent link_answer brings the rejected answer back. */
  const REJECTION_STAYS: bool
  /** false models a reopen that rejects every answer standing when it arrives, also one the asker never read. */
  const REOPEN_NAMES: bool
  /** false models a reopen that does not check whose question it is. */
  const ONLY_ASKER: bool
  /** false models a read that forgets that the answer (its post, thread or board) may be deleted. */
  const READ_CHECKS_LIVE: bool
  /** false models a list with its own condition, which forgets the same. */
  const LIST_CHECKS_LIVE: bool
  /** false models a link that trusts what it read before, instead of checking inside its write. */
  const LINK_CHECKS_INSIDE: bool

  pure val ANSWERS = Set("a", "b", "c")
  /** The most live answers of the question: one less than there are posts that could answer it. */
  pure val MAX_LIVE = 2

  type Post = Unwritten | Live | Gone
  type Link = None | Standing | Rejected
  type Write =
    | AnswerPost(str)
    | LinkAnswer({ answer: str, sawRoom: bool })
    | Reopen({ byAsker: bool, names: Set[str] })

  var question: Post
  var answers: str -> Post
  var links: str -> Link
  /** Requests on their way. One that arrived stays here: it may be resent. */
  var sent: Set[Write]
  /** Ghost: the answers the asker named in a reopen that arrived. */
  var named: Set[str]
  /** Ghosts: a link was made with a post that was gone; a link came for a rejected answer; a reopen met an answer it does not name. */
  var linkedGone: bool
  var staleLink: bool
  var staleReopen: bool

  def standing(checksLive: bool): Set[str] = ANSWERS.filter(a => links.get(a) == Standing and (not(checksLive) or answers.get(a) == Live))

  def answeredBy: Set[str] = standing(READ_CHECKS_LIVE)

  def hasRoom: bool = standing(true).size() < MAX_LIVE

  /** list_open_questions holds the question. */
  def listed: bool = question == Live and standing(LIST_CHECKS_LIVE).size() == 0

  action init = all {
    question' = Live,
    answers' = ANSWERS.mapBy(_ => Unwritten),
    links' = ANSWERS.mapBy(_ => None),
    sent' = Set(),
    named' = Set(),
    linkedGone' = false,
    staleLink' = false,
    staleReopen' = false,
  }

  action unchangedGhosts = all { named' = named, linkedGone' = linkedGone, staleLink' = staleLink, staleReopen' = staleReopen }

  action send(write: Write): bool = all {
    sent' = sent.union(Set(write)),
    question' = question,
    answers' = answers,
    links' = links,
    unchangedGhosts,
  }

  action sendAnswerPost = nondet a = ANSWERS.oneOf()
    send(AnswerPost(a))

  /** Anyone links a post it has read. */
  action sendLink = nondet a = ANSWERS.oneOf()
    all {
      answers.get(a) != Unwritten,
      send(LinkAnswer({ answer: a, sawRoom: answers.get(a) == Live and question == Live and hasRoom })),
    }

  /** A reopen names answers that `answered_by` shows at that time. */
  action sendReopen = nondet names = answeredBy.powerset().oneOf()
    nondet byAsker = Set(true, false).oneOf()
    all {
      names.size() > 0,
      send(Reopen({ byAsker: byAsker, names: names })),
    }

  /** A post that names no question; someone may link it later. */
  action writePlainPost = nondet a = ANSWERS.oneOf()
    all {
      answers.get(a) == Unwritten,
      answers' = answers.set(a, Live),
      question' = question,
      links' = links,
      sent' = sent,
      unchangedGhosts,
    }

  action arriveAnswerPost(a: str): bool =
    val writes = answers.get(a) == Unwritten and question == Live and hasRoom
    all {
      answers' = if (writes) answers.set(a, Live) else answers,
      links' = if (writes) links.set(a, Standing) else links,
      question' = question,
      sent' = sent,
      unchangedGhosts,
    }

  action arriveLink(a: str, sawRoom: bool): bool =
    val bothLive = answers.get(a) == Live and question == Live
    val writes = (if (LINK_CHECKS_INSIDE) bothLive and hasRoom else sawRoom) and links.get(a) == None
    all {
      links' = if (writes) links.set(a, Standing) else links,
      linkedGone' = (linkedGone or (writes and not(bothLive))),
      staleLink' = (staleLink or links.get(a) == Rejected),
      question' = question,
      answers' = answers,
      sent' = sent,
      named' = named,
      staleReopen' = staleReopen,
    }

  action arriveReopen(byAsker: bool, names: Set[str]): bool =
    val allowed = question == Live and (byAsker or not(ONLY_ASKER))
    val rejects = if (not(allowed)) Set() else (if (REOPEN_NAMES) names else ANSWERS).filter(a => links.get(a) == Standing)
    all {
      links' = ANSWERS.mapBy(a => if (a.in(rejects)) (if (REJECTION_STAYS) Rejected else None) else links.get(a)),
      named' = if (question == Live and byAsker) named.union(names) else named,
      staleReopen' = (staleReopen or (allowed and answeredBy.exists(a => not(a.in(names))))),
      question' = question,
      answers' = answers,
      sent' = sent,
      linkedGone' = linkedGone,
      staleLink' = staleLink,
    }

  /** Any request arrives, for the first time or again. */
  action arrive = nondet write = sent.oneOf()
    match write {
      | AnswerPost(a) => arriveAnswerPost(a)
      | LinkAnswer(link) => arriveLink(link.answer, link.sawRoom)
      | Reopen(reopen) => arriveReopen(reopen.byAsker, reopen.names)
    }

  action deleteAnswer = nondet a = ANSWERS.oneOf()
    all {
      answers.get(a) == Live,
      answers' = answers.set(a, Gone),
      question' = question,
      links' = links,
      sent' = sent,
      unchangedGhosts,
    }

  action deleteQuestion = all {
    question == Live,
    question' = Gone,
    answers' = answers,
    links' = links,
    sent' = sent,
    unchangedGhosts,
  }

  action step = any { sendAnswerPost, sendLink, sendReopen, writePlainPost, arrive, deleteAnswer, deleteQuestion }

  /** What the asker rejected never answers the question again, whatever is resent. */
  val rejectedNeverAnswers = named.forall(a => not(a.in(answeredBy)))

  /** No answer is rejected but by the asker, who named it: a newer answer survives a resent reopen. */
  val onlyNamedRejected = ANSWERS.forall(a => links.get(a) == Rejected implies a.in(named))

  /** A reader is never sent to a deleted answer. */
  val answersAreLive = answeredBy.forall(a => answers.get(a) == Live)

  /** The list holds the question exactly while a read shows it as open. */
  val listedIffOpen = listed iff (question == Live and answeredBy.size() == 0)

  /** No link is made to or from a post that is already gone. */
  val linkedOnlyLive = not(linkedGone)

  /** Links that arrive together never pass the limit. */
  val withinLimit = standing(true).size() <= MAX_LIVE

  val safety = rejectedNeverAnswers and onlyNamedRejected and answersAreLive and listedIffOpen and linkedOnlyLive and withinLimit

  /** Witness: a question is open again because its answer was rejected. */
  val neverReopened = not(question == Live and answeredBy.size() == 0 and ANSWERS.exists(a => links.get(a) == Rejected))

  /** Witness: after a rejection, another post answers it. */
  val neverAnsweredAgain = not(answeredBy.size() > 0 and ANSWERS.exists(a => links.get(a) == Rejected))

  /** Witness: a question is open again because its answer was deleted. */
  val neverOpenedByDelete = not(listed and ANSWERS.exists(a => links.get(a) == Standing and answers.get(a) == Gone))

  /** Witness: a link arrives after the asker rejected that answer. */
  val neverStaleLink = not(staleLink)

  /** Witness: a reopen arrives while an answer stands that it does not name. */
  val neverStaleReopen = not(staleReopen)

  /** Witness: the question has all the answers it can have. */
  val neverFull = hasRoom
}

module correct {
  import postQuestions(REJECTION_STAYS = true, REOPEN_NAMES = true, ONLY_ASKER = true, READ_CHECKS_LIVE = true, LIST_CHECKS_LIVE = true, LINK_CHECKS_INSIDE = true).*
}

module bugReopenDeletesLink {
  import postQuestions(REJECTION_STAYS = false, REOPEN_NAMES = true, ONLY_ASKER = true, READ_CHECKS_LIVE = true, LIST_CHECKS_LIVE = true, LINK_CHECKS_INSIDE = true).*
}

module bugReopenNamesNothing {
  import postQuestions(REJECTION_STAYS = true, REOPEN_NAMES = false, ONLY_ASKER = true, READ_CHECKS_LIVE = true, LIST_CHECKS_LIVE = true, LINK_CHECKS_INSIDE = true).*
}

module bugAnyoneReopens {
  import postQuestions(REJECTION_STAYS = true, REOPEN_NAMES = true, ONLY_ASKER = false, READ_CHECKS_LIVE = true, LIST_CHECKS_LIVE = true, LINK_CHECKS_INSIDE = true).*
}

module bugShowsDeleted {
  import postQuestions(REJECTION_STAYS = true, REOPEN_NAMES = true, ONLY_ASKER = true, READ_CHECKS_LIVE = false, LIST_CHECKS_LIVE = true, LINK_CHECKS_INSIDE = true).*
}

module bugListForgetsDeleted {
  import postQuestions(REJECTION_STAYS = true, REOPEN_NAMES = true, ONLY_ASKER = true, READ_CHECKS_LIVE = true, LIST_CHECKS_LIVE = false, LINK_CHECKS_INSIDE = true).*
}

module bugLinkTrustsRead {
  import postQuestions(REJECTION_STAYS = true, REOPEN_NAMES = true, ONLY_ASKER = true, READ_CHECKS_LIVE = true, LIST_CHECKS_LIVE = true, LINK_CHECKS_INSIDE = false).*
}
