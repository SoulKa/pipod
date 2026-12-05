// Match lifecycle: claiming, reporting legs, deciding winners, and advancing them
// through a knockout bracket. DB-facing; the pure math lives in ../engine.
import { nanoid } from 'nanoid'
import { eq } from 'drizzle-orm'
import { exits, hasPlayStarted, type BracketSlot, type Match } from '@pipod/shared'
import { db } from '../db/client'
import { legs, matches } from '../db/schema'
import { log } from '../logger'
import { repo } from '../repo'
import { clearFloorSession, getFloorSession } from './floorSessions'
import { syncTournamentStatus } from './tournamentStatus'

/** Legs required to win a best-of-N match. */
export function legsToWin(bestOf: number): number {
  return Math.floor(bestOf / 2) + 1
}

/** Participant name for log lines — ids alone make a match log unreadable. */
function participantName(tournamentId: string, participantId: string | null): string {
  if (!participantId) return 'tbd'
  return (
    repo.listParticipants(tournamentId).find((p) => p.id === participantId)?.name ?? participantId
  )
}

/** `Ann vs Bob`, the way an operator reads a match. */
function pairing(match: Match): string {
  const a = participantName(match.tournamentId, match.participantAId)
  const b = participantName(match.tournamentId, match.participantBId)
  return `${a} vs ${b}`
}

/** Mark a ready match as live (a board has claimed it). */
export function claimMatch(matchId: string): Match {
  const match = repo.getMatch(matchId)
  if (!match) throw new Error('match not found')
  if (match.status === 'completed') throw new Error('match already completed')
  db.update(matches).set({ status: 'live' }).where(eq(matches.id, matchId)).run()
  log.info({ match: matchId, players: pairing(match) }, 'match claimed')
  return repo.getMatch(matchId)!
}

/** Write sequential queue positions (0-based) to the given matches, front to back. */
function writeQueueOrder(matchIds: string[]): void {
  matchIds.forEach((id, i) => {
    db.update(matches).set({ queueOrder: i }).where(eq(matches.id, id)).run()
  })
}

/** Renumber a floor's ready matches so their queue positions stay contiguous. */
function renumberFloorQueue(floorId: string): void {
  const ready = repo.listFloorQueue(floorId).filter((m) => m.status === 'ready')
  writeQueueOrder(ready.map((m) => m.id))
}

/**
 * Whether a live match has seen play: a reported leg, or a dart in its floor's board
 * session. A match is dispatched (and so live) well before that — its board still shows
 * the intro and the starter choice.
 */
export function hasMatchStarted(match: Match): boolean {
  if (match.legsA + match.legsB > 0) return true
  const session = match.floorId ? getFloorSession(match.floorId) : undefined
  return !!session?.snapshot && session.matchId === match.id && hasPlayStarted(session.snapshot)
}

/**
 * Attach a ready match to a floor at an optional queue position, or send it back to
 * the unassigned backlog when `floorId` is null. Dispatch changes it to live when the
 * floor's board is free. A live match moves too until its first dart: it goes back to
 * ready and its floor session is cleared — the caller tells that floor's board.
 */
export function assignMatchFloor(
  matchId: string,
  floorId: string | null,
  position?: number,
): Match {
  const match = repo.getMatch(matchId)
  if (!match) throw new Error('match not found')
  const recalled = match.status === 'live' && !hasMatchStarted(match)
  if (match.status !== 'ready' && !recalled) {
    throw new Error('only matches that have not started can be moved')
  }
  const previousFloorId = match.floorId
  if (recalled) {
    db.update(matches).set({ status: 'ready' }).where(eq(matches.id, matchId)).run()
    const previousFloor = previousFloorId ? repo.getFloor(previousFloorId) : undefined
    if (previousFloor) clearFloorSession(previousFloor)
    log.info({ match: matchId, players: pairing(match) }, 'match taken back from its board')
  }

  if (floorId === null) {
    db.update(matches).set({ floorId: null, queueOrder: 0 }).where(eq(matches.id, matchId)).run()
    if (previousFloorId) renumberFloorQueue(previousFloorId)
    log.debug({ match: matchId, players: pairing(match) }, 'match returned to the backlog')
    return repo.getMatch(matchId)!
  }

  const floor = repo.getFloor(floorId)
  if (!floor || floor.tournamentId !== match.tournamentId) {
    throw new Error('floor does not belong to this tournament')
  }

  // Splice this match into the target floor's ready queue at the requested position.
  const queue = repo.listFloorQueue(floorId).filter((m) => m.status === 'ready' && m.id !== matchId)
  const index = Math.max(0, Math.min(position ?? queue.length, queue.length))
  const ordered = [...queue.slice(0, index), match, ...queue.slice(index)]

  db.update(matches).set({ floorId }).where(eq(matches.id, matchId)).run()
  writeQueueOrder(ordered.map((m) => m.id))
  if (previousFloorId && previousFloorId !== floorId) renumberFloorQueue(previousFloorId)
  log.debug(
    { match: matchId, players: pairing(match), floor: floor.name, position: index },
    'match queued on floor',
  )
  return repo.getMatch(matchId)!
}

/** Rewrite a floor's ready-match play order from a full, front-to-back id list. */
export function reorderFloorQueue(floorId: string, matchIds: string[]): void {
  const floor = repo.getFloor(floorId)
  if (!floor) throw new Error('floor not found')
  const onFloor = new Set(
    repo
      .listFloorQueue(floorId)
      .filter((m) => m.status === 'ready')
      .map((m) => m.id),
  )
  const ordered = matchIds.filter((id) => onFloor.has(id))
  writeQueueOrder(ordered)
  log.debug({ floor: floor.name, matches: ordered.length }, 'floor queue reordered')
}

/** Start a floor-assigned match only after dispatching it to that floor's board. */
export function dispatchMatch(matchId: string, floorId: string): Match {
  const match = repo.getMatch(matchId)
  if (!match) throw new Error('match not found')
  if (match.status !== 'ready' || match.floorId !== floorId) {
    throw new Error('match is not ready for this floor')
  }
  db.update(matches).set({ status: 'live' }).where(eq(matches.id, matchId)).run()
  return repo.getMatch(matchId)!
}

/** Seat a player in a downstream match's slot; it turns ready once both slots are filled. */
function fillSlot(nextId: string, slot: BracketSlot, participantId: string): Match | null {
  const next = repo.getMatch(nextId)
  if (!next) return null

  const patch = slot === 'a' ? { participantAId: participantId } : { participantBId: participantId }
  const bothSet =
    (slot === 'a' ? participantId : next.participantAId) &&
    (slot === 'b' ? participantId : next.participantBId)

  db.update(matches)
    .set({ ...patch, status: bothSet ? 'ready' : next.status })
    .where(eq(matches.id, next.id))
    .run()
  return repo.getMatch(next.id)!
}

/**
 * Send a completed match's players on through every exit it has. Returns the downstream
 * matches that changed (empty when there's nowhere to go).
 */
export function advanceFrom(match: Match): Match[] {
  const changed: Match[] = []
  for (const exit of exits(match)) {
    // A bye has no loser; it never feeds the third-place match (see THIRD_PLACE_MIN_SEEDS).
    if (!exit.playerId) continue
    const next = fillSlot(exit.to, exit.slot, exit.playerId)
    if (!next) continue
    changed.push(next)
    log.debug(
      {
        [exit.role]: participantName(match.tournamentId, exit.playerId),
        into: next.id,
        round: next.round,
        ready: next.status === 'ready',
      },
      'player advanced in the bracket',
    )
  }
  return changed
}

/**
 * Resolve byes: a match with exactly one participant and nothing left to fill the other
 * slot is auto-won by that participant and its winner advanced. Iterates so chained
 * byes settle. Returns every match that changed.
 */
export function resolveByes(stageId: string): Match[] {
  const changed: Match[] = []
  let progressed = true
  while (progressed) {
    progressed = false
    const stageMatches = repo.listStageMatches(stageId)
    for (const m of stageMatches) {
      if (m.status === 'completed') continue
      const hasA = !!m.participantAId
      const hasB = !!m.participantBId
      if (hasA === hasB) continue // both or neither present — not a bye
      // An empty slot a feeder match will still fill is waiting for that match, not a bye.
      const emptySlot = hasA ? 'b' : 'a'
      const waiting = stageMatches.some((f) =>
        exits(f).some((exit) => exit.to === m.id && exit.slot === emptySlot),
      )
      if (waiting) continue
      const winnerId = (m.participantAId ?? m.participantBId)!
      db.update(matches).set({ status: 'completed', winnerId }).where(eq(matches.id, m.id)).run()
      const completed = repo.getMatch(m.id)!
      log.debug(
        { match: m.id, round: m.round, winner: participantName(m.tournamentId, winnerId) },
        'bye resolved',
      )
      changed.push(completed, ...advanceFrom(completed))
      progressed = true
    }
  }
  return changed
}

/**
 * Record a completed leg's winner, update the match tally, and — when the match is
 * decided — mark it completed and advance the winner. Returns the match plus any
 * downstream matches that changed, so the caller can broadcast them.
 *
 * Idempotent per (match, legIndex): a board that never saw its acknowledgement may
 * re-send a leg, and counting it twice would silently corrupt the match score. The
 * repeat gets the same answer as the original instead — including for the deciding
 * leg, where the match is already completed.
 */
export function reportLeg(
  matchId: string,
  legIndex: number,
  winnerId: string,
): { match: Match; changed: Match[] } {
  const match = repo.getMatch(matchId)
  if (!match) throw new Error('match not found')

  const recorded = repo.getLeg(matchId, legIndex)
  if (recorded) {
    if (recorded.winnerId !== winnerId) {
      throw new Error(`leg ${legIndex} was already reported with a different winner`)
    }
    log.debug({ match: matchId, leg: legIndex }, 'leg replayed by the board, already recorded')
    return { match, changed: [] }
  }

  if (match.status === 'completed') throw new Error('match already completed')
  if (winnerId !== match.participantAId && winnerId !== match.participantBId) {
    throw new Error('winner is not a participant of this match')
  }

  db.insert(legs)
    .values({
      id: nanoid(),
      matchId,
      index: legIndex,
      startScore: match.startScore,
      outMode: match.outMode,
      winnerId,
    })
    .run()

  const legsA = match.legsA + (winnerId === match.participantAId ? 1 : 0)
  const legsB = match.legsB + (winnerId === match.participantBId ? 1 : 0)
  const need = legsToWin(match.bestOf)
  const decided = legsA >= need || legsB >= need
  const matchWinner =
    legsA >= need ? match.participantAId : legsB >= need ? match.participantBId : null

  db.update(matches)
    .set({
      legsA,
      legsB,
      status: decided ? 'completed' : 'live',
      winnerId: matchWinner,
    })
    .where(eq(matches.id, matchId))
    .run()

  const updated = repo.getMatch(matchId)!
  const changed: Match[] = [updated]
  const score = `${legsA}-${legsB}`
  log.info(
    {
      match: matchId,
      leg: legIndex,
      winner: participantName(match.tournamentId, winnerId),
      score,
    },
    'leg reported',
  )
  if (decided) {
    log.info(
      {
        match: matchId,
        players: pairing(match),
        winner: participantName(match.tournamentId, matchWinner),
        score,
      },
      'match completed',
    )
    changed.push(...advanceFrom(updated))
    // The deciding leg of the last match is what finishes a tournament; callers
    // already broadcast a snapshot afterwards, which carries the new status.
    syncTournamentStatus(updated.tournamentId)
  }
  return { match: updated, changed }
}
