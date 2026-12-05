<script setup lang="ts">
import type { LiveMatchState, Match, Stage } from '@pipod/shared'
import { bestOfSummary, phaseLabel } from '../phases'
import type { GroupTable } from '../tables'
import BracketTree from './BracketTree.vue'
import PlayerTag from './PlayerTag.vue'
import StandingsTable from './StandingsTable.vue'

// One phase in the viewer: the bracket for a knockout, each group's table and matches for
// a group phase.
defineProps<{
  stage: Stage
  matches: Match[]
  live: Map<string, LiveMatchState>
  /** A knockout after a group phase is drawn from its table, which the empty text says. */
  afterGroups: boolean
  /** The group phase's tables; empty for a knockout and before the draw. */
  tables: GroupTable[]
  /** How many of each group go through to the knockout phase; 0 when nobody does. */
  qualifiers: number
}>()
</script>

<template>
  <section class="pd-panel stage-card">
    <div class="stage-card-heading">
      <div>
        <h3>{{ phaseLabel(stage.type) }}</h3>
        <p class="pd-muted">{{ bestOfSummary(stage) }} · {{ stage.startScore }}</p>
      </div>
      <span class="match-count">{{ matches.length }} Matches</span>
    </div>
    <BracketTree
      v-if="matches.length && stage.type === 'knockout'"
      :matches="matches"
      :live="live"
    />
    <div v-else-if="tables.length" class="group-list">
      <section v-for="g in tables" :key="g.id" class="group">
        <h4 class="group-name">{{ g.name }}</h4>
        <div class="group-body">
          <StandingsTable :standings="g.standings" :qualifiers="qualifiers" />
          <div class="match-list">
            <div v-for="m in g.matches" :key="m.id" class="match-row">
              <PlayerTag
                class="side"
                :class="{ win: m.winnerId === m.participantAId }"
                :id="m.participantAId"
                :size="20"
              />
              <strong class="score">{{ m.legsA }}–{{ m.legsB }}</strong>
              <PlayerTag
                class="side"
                :class="{ win: m.winnerId === m.participantBId }"
                :id="m.participantBId"
                :size="20"
              />
            </div>
          </div>
        </div>
      </section>
    </div>
    <p v-else class="pd-muted">
      {{
        stage.type === 'knockout' && afterGroups
          ? 'Wird nach der Gruppenphase aus der Tabelle ausgelost.'
          : 'Wird beim Turnierstart ausgelost.'
      }}
    </p>
  </section>
</template>

<style scoped>
.stage-card {
  min-width: 0;
}

.stage-card-heading {
  display: flex;
  align-items: start;
  justify-content: space-between;
  gap: var(--pd-space-4);
}

.stage-card-heading > div {
  display: grid;
  gap: var(--pd-space-1);
}

.match-count {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  padding: var(--pd-space-1) var(--pd-space-2);
  border: 1px solid var(--pd-border-strong);
  border-radius: var(--pd-radius-sm);
  color: var(--pd-text-muted);
  font-size: 0.72rem;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.match-list {
  display: grid;
  align-content: start;
}

.group-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 24rem), 1fr));
  gap: var(--pd-space-4);
}

.group {
  display: grid;
  align-content: start;
  gap: var(--pd-space-2);
  min-width: 0;
  padding: var(--pd-space-3);
  border: 1px solid var(--pd-border);
  border-radius: var(--pd-radius);
  background: var(--pd-surface-sunken);
}

/* Table and matches side by side once a group has the room, stacked otherwise. */
.group-body {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  gap: var(--pd-space-4);
  align-items: start;
}

.match-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  gap: var(--pd-space-2);
  padding: var(--pd-space-2) 0;
  border-bottom: 1px solid var(--pd-border);
}

.match-row .side:last-child {
  justify-self: end;
}

.score {
  color: var(--pd-text-muted);
  font-variant-numeric: tabular-nums;
}

.win {
  color: var(--pd-success);
  font-weight: 700;
}

@media (max-width: 40rem) {
  .stage-card-heading {
    flex-wrap: wrap;
  }
}
</style>
