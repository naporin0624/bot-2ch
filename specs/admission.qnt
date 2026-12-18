// -*- mode: Bluespec; -*-
/**
 * Room DO admission (design spec §2.3, §6; apps/web/src/server/services/realtime/admission.ts and index.ts,
 * apps/web/src/realtime/room.ts).
 *
 * A client is a verified Access principal that can reach the edge from any address (an IPv6 client rotates freely
 * inside its /64 and beyond). The service decides the socket's key and sends it to the DO as a tag header on the
 * request it forwards; the DO counts ctx.getWebSockets(tag) and admits while that count and the room's count are
 * under their caps. The DO hibernates, so the count is always rebuilt from the open sockets (here: the set).
 *
 *   KEY_BY_PRINCIPAL  <-> rateLimitKey('ws', principal, environment) (false: a tag from CF-Connecting-IP, the old key)
 *   OVERWRITE_TAG     <-> the service replaces any client-sent tag header (false: a client picks its own bucket)
 *   action open       <-> RoomDO.fetch (upgrade): admit({ room, fromClient }) then acceptWebSocket(server, [tag])
 *   action close      <-> webSocketClose: the runtime drops the socket from ctx.getWebSockets()
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/admission.qnt
 *   mise exec -- quint run specs/admission.qnt --main=admissionCorrect --invariant=safety --max-samples 10000 --max-steps 30        # holds
 *   mise exec -- quint run specs/admission.qnt --main=admissionBugIP --invariant=perPrincipalCapped --max-samples 10000 --max-steps 30   # violated (bug instance)
 *   mise exec -- quint run specs/admission.qnt --main=admissionBugClientTag --invariant=perPrincipalCapped --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/admission.qnt --main=admissionCorrect --invariant=neverRefused --max-samples 10000 --max-steps 30  # violated by design (witness)
 */
module admission {
  /** false models keying the socket cap on the client's address (the old per-IP tag). */
  const KEY_BY_PRINCIPAL: bool
  /** false models a service that forwards a client-sent tag header to the DO instead of replacing it. */
  const OVERWRITE_TAG: bool

  pure val CLIENT_CAP = 2
  pure val ROOM_CAP = 5
  pure val PRINCIPALS = Set("p", "q")
  pure val ADDRESSES = Set("a1", "a2", "a3")
  /** What a client may put in the tag header itself; "" is no header. */
  pure val CLAIMED = Set("", "x1", "x2", "x3")

  type Socket = { id: int, principal: str, tag: str }

  var sockets: Set[Socket]
  var nextID: int
  var refused: int

  pure def keyOf(principal: str, address: str): str = if (KEY_BY_PRINCIPAL) principal else address
  pure def tagOf(principal: str, address: str, claimed: str): str =
    if (not(OVERWRITE_TAG) and claimed != "") claimed else keyOf(principal, address)

  def fromTag(tag: str): int = sockets.filter(s => s.tag == tag).size()
  def admitted(tag: str): bool = sockets.size() < ROOM_CAP and fromTag(tag) < CLIENT_CAP

  action init = all { sockets' = Set(), nextID' = 0, refused' = 0 }

  action open = {
    nondet principal = PRINCIPALS.oneOf()
    nondet address = ADDRESSES.oneOf()
    nondet claimed = CLAIMED.oneOf()
    val tag = tagOf(principal, address, claimed)
    if (admitted(tag)) all {
      sockets' = sockets.union(Set({ id: nextID, principal: principal, tag: tag })),
      nextID' = nextID + 1,
      refused' = refused,
    } else all {
      sockets' = sockets,
      nextID' = nextID,
      refused' = refused + 1,
    }
  }

  action close = all {
    sockets.size() > 0,
    nondet socket = sockets.oneOf()
    all { sockets' = sockets.exclude(Set(socket)), nextID' = nextID, refused' = refused },
  }

  action step = any { open, close }

  // --- invariants ---
  /** One principal never holds more than CLIENT_CAP sockets in the room, whatever addresses it uses. */
  val perPrincipalCapped = PRINCIPALS.forall(p => sockets.filter(s => s.principal == p).size() <= CLIENT_CAP)
  val roomCapped = sockets.size() <= ROOM_CAP
  val safety = perPrincipalCapped and roomCapped

  // --- reachability witness (violated by design) ---
  val neverRefused = refused == 0
}

module admissionCorrect {
  import admission(KEY_BY_PRINCIPAL = true, OVERWRITE_TAG = true).*
}

module admissionBugIP {
  import admission(KEY_BY_PRINCIPAL = false, OVERWRITE_TAG = true).*
}

module admissionBugClientTag {
  import admission(KEY_BY_PRINCIPAL = true, OVERWRITE_TAG = false).*
}
