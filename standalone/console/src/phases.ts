// Phase vocabulary shared by the admin console and the viewer. Phases have fixed names,
// derived from their type, and a fixed order: group phase first, knockout second.
import type { OutMode, Stage, StageType } from '@pipod/shared'

const PHASE_LABELS: Record<StageType, string> = {
  group: 'Gruppenphase',
  knockout: 'K.-o.-Phase',
}

export const phaseLabel = (type: StageType): string => PHASE_LABELS[type] ?? type

const OUT_MODE_LABELS: Record<OutMode, string> = {
  single: 'Single-Out',
  double: 'Double-Out',
}

export const outModeLabel = (mode: OutMode): string => OUT_MODE_LABELS[mode] ?? mode

/**
 * The server names groups in English ("Group A"); the console speaks German. Anything it
 * doesn't recognise is shown as is.
 */
export const groupLabel = (name: string): string => name.replace(/^Group\b/, 'Gruppe')

/** Match lengths the setup offers; odd, so a match can't end level. */
export const BEST_OF_OPTIONS = [1, 3, 5, 7, 9, 11]

/** A phase's match lengths, e.g. "Bo3 · HF Bo5 · Finale Bo7"; overrides only when set. */
export function bestOfSummary(stage: Stage): string {
  const parts = [`Bo${stage.bestOf}`]
  if (stage.type === 'knockout') {
    if (stage.semifinalBestOf !== null) parts.push(`HF Bo${stage.semifinalBestOf}`)
    if (stage.finalBestOf !== null) parts.push(`Finale Bo${stage.finalBestOf}`)
  }
  return parts.join(' · ')
}
