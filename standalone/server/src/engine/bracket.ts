// Pure single-elimination bracket generation. Produces matches with LOCAL ids and
// links (nextLocalId/nextSlot, plus loserNextLocalId/loserNextSlot into the third-place
// match); the service maps local ids to real db ids. Byes are left as null slots for the
// caller to resolve.
import type { BracketSlot } from '@pipod/shared'

export interface BracketMatch {
  localId: string
  round: number
  slot: number
  aId: string | null
  bId: string | null
  nextLocalId: string | null
  nextSlot: BracketSlot | null
  /** Where the loser plays on: set only on the semi-finals, pointing at the third-place match. */
  loserNextLocalId: string | null
  loserNextSlot: BracketSlot | null
  /**
   * Stage of the bracket the match is played at, counted back from the final (0) — what
   * its match length follows. The third-place match is a play-off between semi-finalists,
   * so it counts as a semi-final (1) even though it shares the final's round.
   */
  roundsFromEnd: number
}

/**
 * Fewest seeds that draw a third-place match. Below four, a semi-final is a bye with no
 * loser to send, so third place is simply whoever lost the other semi-final. From four on,
 * every semi-final is a real match: byes only ever pair a seed with an empty slot, so each
 * earlier match sends a player on.
 */
export const THIRD_PLACE_MIN_SEEDS = 4

/** Fields every new bracket match starts with; nothing is linked yet. */
const unlinked = {
  aId: null,
  bId: null,
  nextLocalId: null,
  nextSlot: null,
  loserNextLocalId: null,
  loserNextSlot: null,
} as const

/** Smallest power of two >= n (minimum 1). */
export function nextPowerOfTwo(n: number): number {
  let size = 1
  while (size < n) size *= 2
  return size
}

/**
 * Standard bracket seeding order for a bracket of `size` (a power of two).
 * Returns 0-based positions so seed 1 meets the lowest seed, seed 2 is placed in
 * the opposite half, etc. e.g. size 4 -> [0, 3, 1, 2].
 */
export function seedOrder(size: number): number[] {
  let arr = [1, 2]
  while (arr.length < size) {
    const total = arr.length * 2 + 1
    const next: number[] = []
    for (const x of arr) {
      next.push(x)
      next.push(total - x)
    }
    arr = next
  }
  return arr.map((x) => x - 1)
}

/**
 * Build a single-elimination bracket from seeds (index 0 = top seed). Fewer than a
 * power-of-two seeds are padded with null "bye" slots, positioned so top seeds get
 * the byes. Round 0 holds the first-round matches; later rounds have empty slots
 * that winners advance into. From four seeds on, the semi-final losers play for third
 * place in the final's round — slot 0, ahead of the final in slot 1, since everything
 * plays a round in slot order and the final is the finale.
 *
 * Seeds are real players only: the third-place cut counts them (see THIRD_PLACE_MIN_SEEDS).
 */
export function generateSingleElimination(seeds: string[]): BracketMatch[] {
  if (seeds.length < 2) return []

  const size = nextPowerOfTwo(seeds.length)
  const padded: (string | null)[] = [...seeds]
  while (padded.length < size) padded.push(null)

  const order = seedOrder(size)
  const ordered = order.map((pos) => padded[pos] ?? null)
  const totalRounds = Math.log2(size)
  const finalRound = totalRounds - 1
  // The third-place match takes the final round's first slot, pushing the final to the next.
  const thirdPlace: BracketMatch | null =
    seeds.length >= THIRD_PLACE_MIN_SEEDS
      ? { ...unlinked, localId: 'P3', round: finalRound, slot: 0, roundsFromEnd: 1 }
      : null

  const byRound: BracketMatch[][] = []
  for (let round = 0; round < totalRounds; round++) {
    const count = size / 2 ** (round + 1)
    const offset = round === finalRound && thirdPlace ? 1 : 0
    const roundMatches: BracketMatch[] = []
    for (let i = 0; i < count; i++) {
      const slot = i + offset
      roundMatches.push({
        ...unlinked,
        localId: `R${round}M${slot}`,
        round,
        slot,
        aId: round === 0 ? (ordered[i * 2] ?? null) : null,
        bId: round === 0 ? (ordered[i * 2 + 1] ?? null) : null,
        roundsFromEnd: finalRound - round,
      })
    }
    byRound.push(roundMatches)
  }

  // Link each match to its parent in the next round.
  for (let round = 0; round < totalRounds - 1; round++) {
    byRound[round]!.forEach((match, idx) => {
      const parent = byRound[round + 1]![Math.floor(idx / 2)]!
      match.nextLocalId = parent.localId
      match.nextSlot = idx % 2 === 0 ? 'a' : 'b'
    })
  }

  if (thirdPlace) {
    byRound[finalRound - 1]!.forEach((semi, idx) => {
      semi.loserNextLocalId = thirdPlace.localId
      semi.loserNextSlot = idx % 2 === 0 ? 'a' : 'b'
    })
    byRound[finalRound]!.unshift(thirdPlace)
  }
  return byRound.flat()
}
