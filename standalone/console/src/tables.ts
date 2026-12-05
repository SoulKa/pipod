// League tables for the viewer, worked out from the matches it already follows, so every
// result shows up in its table the moment the match does.
import { computeStandings, type Match, type Standing, type TournamentDetail } from '@pipod/shared'
import { groupLabel } from './phases'

export interface GroupTable {
  id: string
  name: string
  memberIds: string[]
  standings: Standing[]
  matches: Match[]
}

/**
 * One table per group of the group phase — only places within a group decide who goes
 * through. Empty without a group phase, and until it is drawn.
 */
export function groupTables(detail: TournamentDetail): GroupTable[] {
  const stage = detail.stages.find((s) => s.type === 'group')
  return detail.groups
    .filter((g) => g.stageId === stage?.id)
    .map((g) => {
      const matches = detail.matches.filter((m) => m.groupId === g.id)
      return {
        id: g.id,
        name: groupLabel(g.name),
        memberIds: g.memberIds,
        standings: computeStandings(g.memberIds, matches),
        matches,
      }
    })
}

/**
 * A single table over everyone, for a tournament without a group phase. With one, the
 * groups carry the tables: ranking players who never meet would say nothing.
 */
export function overallTable(detail: TournamentDetail): Standing[] | null {
  if (detail.stages.some((s) => s.type === 'group')) return null
  return computeStandings(
    detail.participants.map((p) => p.id),
    detail.matches,
  )
}
