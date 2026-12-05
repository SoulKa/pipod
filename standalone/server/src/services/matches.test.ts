import { beforeEach, describe, expect, it } from 'vitest'
import { knockoutFinale, type Match } from '@pipod/shared'
import { resetDb } from '../test/db'
import { knockoutOnly } from '../test/phases'
import { repo } from '../repo'
import { addParticipant, createFloor, createTournament, startTournament } from './tournaments'
import { createMatchSnapshot } from '../realtime/live'
import { getFloorSession, initializeFloorSession, saveFloorSnapshot } from './floorSessions'
import {
  assignMatchFloor,
  claimMatch,
  dispatchMatch,
  hasMatchStarted,
  legsToWin,
  reportLeg,
} from './matches'

describe('legsToWin', () => {
  it.each([
    [1, 1],
    [3, 2],
    [5, 3],
    [7, 4],
  ])('best-of-%i needs %i legs', (bestOf, expected) => {
    expect(legsToWin(bestOf)).toBe(expected)
  })
})

/** Create a knockout stage seeded 1..count and return its generated matches. */
function seedKnockout(count: number, bestOf: number) {
  const tournament = createTournament('T')
  const players = Array.from({ length: count }, (_, i) =>
    addParticipant(tournament.id, `P${i}`, i + 1),
  )
  const matches = startTournament(tournament.id, knockoutOnly({ bestOf }))
  return { tournament, players, matches }
}

const round0 = (matches: Match[]) => matches.filter((m) => m.round === 0)
const finalOf = (matches: Match[]) => knockoutFinale(matches).final!

describe('reportLeg', () => {
  beforeEach(resetDb)

  it('rejects a winner who is not in the match', () => {
    const { matches } = seedKnockout(4, 1)
    const match = round0(matches)[0]!
    expect(() => reportLeg(match.id, 0, 'nobody')).toThrow(/not a participant/)
  })

  it('accumulates legs and completes the match at best-of threshold', () => {
    const { matches } = seedKnockout(4, 3)
    const match = round0(matches)[0]!
    const winner = match.participantAId!

    const first = reportLeg(match.id, 0, winner)
    expect(first.match.status).toBe('live')
    expect(first.match.legsA).toBe(1)

    const second = reportLeg(match.id, 1, winner)
    expect(second.match.status).toBe('completed')
    expect(second.match.legsA).toBe(2)
    expect(second.match.winnerId).toBe(winner)
  })

  it('ignores a repeat of a leg it already recorded', () => {
    const { matches } = seedKnockout(4, 3)
    const match = round0(matches)[0]!
    const winner = match.participantAId!

    reportLeg(match.id, 0, winner)
    // A board whose acknowledgement timed out re-sends the same leg.
    const retry = reportLeg(match.id, 0, winner)

    expect(retry.match.legsA).toBe(1)
    expect(retry.changed).toEqual([])
    expect(repo.listLegs(match.id)).toHaveLength(1)
  })

  it('re-answers a retried deciding leg instead of failing on the completed match', () => {
    const { matches } = seedKnockout(4, 1)
    const match = round0(matches)[0]!
    const winner = match.participantAId!

    reportLeg(match.id, 0, winner)
    const retry = reportLeg(match.id, 0, winner)

    expect(retry.match.status).toBe('completed')
    expect(retry.match.winnerId).toBe(winner)
    expect(repo.listLegs(match.id)).toHaveLength(1)
  })

  it('rejects a conflicting winner for a leg already recorded', () => {
    const { matches } = seedKnockout(4, 3)
    const match = round0(matches)[0]!

    reportLeg(match.id, 0, match.participantAId!)
    expect(() => reportLeg(match.id, 0, match.participantBId!)).toThrow(/already reported/)
  })

  it('advances both winners into the final, flipping it to ready', () => {
    const { matches } = seedKnockout(4, 1)
    const [m0, m1] = round0(matches)
    const final = finalOf(matches)

    reportLeg(m0!.id, 0, m0!.participantAId!)
    // Only one side filled → final still waiting.
    expect(repo.getMatch(final.id)!.status).toBe('pending')

    reportLeg(m1!.id, 0, m1!.participantBId!)
    const filledFinal = repo.getMatch(final.id)!
    expect(filledFinal.status).toBe('ready')
    // m0 feeds slot a, m1 feeds slot b (bracket link order).
    expect(filledFinal.participantAId).toBe(m0!.participantAId)
    expect(filledFinal.participantBId).toBe(m1!.participantBId)
  })
})

describe('resolveByes (via startTournament)', () => {
  beforeEach(resetDb)

  it('auto-completes a single-participant match and advances the winner', () => {
    // Three seeds pad to a size-4 bracket; the top seed (seed 1) draws a bye.
    const { players, matches } = seedKnockout(3, 1)
    const topSeed = players[0]! // seed 1

    const bye = round0(matches).find((m) => m.participantBId === null)!
    expect(bye).toMatchObject({ status: 'completed', winnerId: topSeed.id })

    const final = finalOf(matches)
    expect(final.participantAId).toBe(topSeed.id)
  })

  it('keeps the final open until the other semifinal is played', () => {
    // The top seed's bye fills one final slot at once; the other still waits for 2 v 3.
    const { players, matches } = seedKnockout(3, 1)
    const semi = round0(matches).find((m) => m.participantBId !== null)!

    expect(finalOf(matches)).toMatchObject({ status: 'pending', winnerId: null })

    reportLeg(semi.id, 0, semi.participantAId!)
    expect(repo.getMatch(finalOf(matches).id)).toMatchObject({
      status: 'ready',
      participantAId: players[0]!.id,
      participantBId: semi.participantAId,
      winnerId: null,
    })
  })
})

describe('match lifecycle guards', () => {
  beforeEach(resetDb)

  it('claims a ready match, then refuses to re-claim a completed one', () => {
    const { matches } = seedKnockout(4, 1)
    const match = round0(matches)[0]!

    expect(claimMatch(match.id).status).toBe('live')

    reportLeg(match.id, 0, match.participantAId!)
    expect(() => claimMatch(match.id)).toThrow(/already completed/)
  })

  it('assigns a floor only to a ready match in the same tournament', () => {
    const { tournament, matches } = seedKnockout(4, 1)
    const match = round0(matches)[0]!
    const floor = createFloor(tournament.id, 'Floor 1')

    const other = createTournament('Other')
    const otherFloor = createFloor(other.id, 'Elsewhere')
    expect(() => assignMatchFloor(match.id, otherFloor.id)).toThrow(/does not belong/)

    expect(assignMatchFloor(match.id, floor.id).floorId).toBe(floor.id)
  })

  it('dispatches a match to its assigned floor', () => {
    const { tournament, matches } = seedKnockout(4, 1)
    const match = round0(matches)[0]!
    const floor = createFloor(tournament.id, 'Floor 1')
    assignMatchFloor(match.id, floor.id)

    expect(() => dispatchMatch(match.id, 'wrong-floor')).toThrow(/not ready for this floor/)
    expect(dispatchMatch(match.id, floor.id).status).toBe('live')
  })
})

describe('moving a dispatched match', () => {
  beforeEach(resetDb)

  /** A best-of-3 semifinal dispatched to Floor 1, its board seeded like a real dispatch. */
  function dispatched() {
    const { tournament, matches } = seedKnockout(4, 3)
    const first = createFloor(tournament.id, 'Floor 1')
    const second = createFloor(tournament.id, 'Floor 2')
    const match = round0(matches)[0]!
    assignMatchFloor(match.id, first.id)
    const live = dispatchMatch(match.id, first.id)
    const players = repo.listParticipants(tournament.id)
    const session = initializeFloorSession(first, live, createMatchSnapshot(live, players))
    return { first, second, match: live, session }
  }

  it('takes back a match nobody has thrown at yet', () => {
    const { first, second, match } = dispatched()
    expect(hasMatchStarted(match)).toBe(false)

    const moved = assignMatchFloor(match.id, second.id)

    expect(moved).toMatchObject({ status: 'ready', floorId: second.id })
    expect(getFloorSession(first.id)).toMatchObject({ matchId: null, snapshot: null })
  })

  it('returns a match nobody has thrown at yet to the backlog', () => {
    const { match } = dispatched()

    expect(assignMatchFloor(match.id, null)).toMatchObject({ status: 'ready', floorId: null })
  })

  it('keeps a match on its floor after the first dart', () => {
    const { first, second, match, session } = dispatched()
    const snapshot = session.snapshot!
    const dart = { base: 20, multiplier: 1 as const, points: 20 }
    saveFloorSnapshot(
      first,
      {
        ...snapshot,
        players: snapshot.players.map((p, i) => (i === 0 ? { ...p, score: p.score - 20 } : p)),
        currentThrows: [dart],
      },
      match.id,
      session.revision,
    )

    expect(hasMatchStarted(match)).toBe(true)
    expect(() => assignMatchFloor(match.id, second.id)).toThrow(/have not started/)
    expect(repo.getMatch(match.id)).toMatchObject({ status: 'live', floorId: first.id })
  })

  it('keeps a match on its floor once a leg is reported', () => {
    const { second, match } = dispatched()
    reportLeg(match.id, 0, match.participantAId!)

    expect(() => assignMatchFloor(match.id, second.id)).toThrow(/have not started/)
  })
})
