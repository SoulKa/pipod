import { describe, expect, it } from 'vitest'
import { nextTick, ref } from 'vue'
import type { Stage, TournamentDetail } from '@pipod/shared'
import { usePhaseForm } from './phaseForm'

const knockoutWithOverrides: Stage = {
  id: 'ko-a',
  tournamentId: 'a',
  type: 'knockout',
  bestOf: 3,
  startScore: 501,
  outMode: 'double',
  qualifiersPerGroup: null,
  semifinalBestOf: 5,
  finalBestOf: 7,
}

const detailOf = (id: string, stages: Stage[]) =>
  ({ tournament: { id }, stages, matches: [], participants: [] }) as unknown as TournamentDetail

describe('usePhaseForm', () => {
  it('loads the saved semi-final and final lengths', () => {
    const { input } = usePhaseForm(ref(detailOf('a', [knockoutWithOverrides])))
    expect(input.value.knockout).toMatchObject({ semifinalBestOf: 5, finalBestOf: 7 })
  })

  it('does not carry them over to a tournament without a setup', async () => {
    const detail = ref<TournamentDetail | null>(detailOf('a', [knockoutWithOverrides]))
    const { input } = usePhaseForm(detail)

    detail.value = detailOf('b', [])
    await nextTick()

    expect(input.value.knockout).toMatchObject({ semifinalBestOf: null, finalBestOf: null })
  })
})
