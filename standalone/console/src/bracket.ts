// Pure shaping of a knockout stage's flat match list into the rows a bracket tree
// renders. No Vue dependency — the component only lays these out.
import { knockoutFinale, type Match } from '@pipod/shared'

export interface BracketRound {
  /** The stage's own 0-based round number. */
  round: number
  label: string
  matches: Match[]
}

/** Round names counted back from the final; anything deeper falls back to a number. */
const LABELS_FROM_FINAL = ['Finale', 'Halbfinale', 'Viertelfinale', 'Achtelfinale']

/**
 * Group a knockout stage's matches into rounds, earliest first, each round's matches
 * ordered by slot so they sit above the match their winners feed into. The third-place
 * match is left out: no winner feeds it, so it has no place in the tree.
 */
export function buildBracketRounds(matches: Match[]): BracketRound[] {
  const { thirdPlace } = knockoutFinale(matches)
  const byRound = new Map<number, Match[]>()
  for (const match of matches) {
    if (match === thirdPlace) continue
    const bucket = byRound.get(match.round)
    if (bucket) bucket.push(match)
    else byRound.set(match.round, [match])
  }

  const ordered = [...byRound.keys()].sort((a, b) => a - b)
  return ordered.map((round, index) => ({
    round,
    label: LABELS_FROM_FINAL[ordered.length - 1 - index] ?? `Runde ${index + 1}`,
    matches: byRound.get(round)!.sort((a, b) => a.slot - b.slot),
  }))
}

export const THIRD_PLACE_LABEL = 'Spiel um Platz 3'

/** How a schedule names each match of a knockout stage, by match id. */
export function knockoutRoundLabels(stageMatches: Match[]): Map<string, string> {
  const labels = new Map<string, string>()
  for (const round of buildBracketRounds(stageMatches)) {
    for (const m of round.matches) labels.set(m.id, round.label)
  }
  const { thirdPlace } = knockoutFinale(stageMatches)
  if (thirdPlace) labels.set(thirdPlace.id, THIRD_PLACE_LABEL)
  return labels
}

/** The tournament winner: whoever won the final. Null while it is undecided. */
export function championOf(stageMatches: Match[]): string | null {
  return knockoutFinale(stageMatches).final?.winnerId ?? null
}

/**
 * Index of the round currently in play — the earliest one still holding an unfinished
 * match. Null once everything is done, which callers read as "look at the final".
 */
export function activeRoundIndex(rounds: BracketRound[]): number | null {
  const index = rounds.findIndex((r) => r.matches.some((m) => m.status !== 'completed'))
  return index === -1 ? null : index
}
