<script setup lang="ts">
import { computed } from 'vue'
import type { LiveMatchState, Match } from '@pipod/shared'
import PlayerTag from './PlayerTag.vue'

// One knockout match as a card: both players with their legs, the winner highlighted.
const props = defineProps<{
  match: Match
  live: Map<string, LiveMatchState>
}>()

/**
 * Legs won, preferring the in-memory live mirror while the match is in play. The mirror's
 * last word on a match predates its deciding leg, so once it is over the result counts.
 */
const legs = computed(() => {
  const state = props.match.status === 'live' ? props.live.get(props.match.id) : undefined
  return { a: state?.legsA ?? props.match.legsA, b: state?.legsB ?? props.match.legsB }
})

const sides = computed(() => [
  { id: props.match.participantAId, legs: legs.value.a },
  { id: props.match.participantBId, legs: legs.value.b },
])
</script>

<template>
  <article class="match" :class="{ 'match--live': match.status === 'live' }">
    <div
      v-for="(side, i) in sides"
      :key="i"
      class="side"
      :class="{ win: !!match.winnerId && match.winnerId === side.id }"
    >
      <PlayerTag class="pname" :id="side.id" :size="20" />
      <span class="legs">{{ side.legs }}</span>
    </div>
  </article>
</template>

<style scoped>
.match {
  display: grid;
  gap: 1px;
  width: 100%;
  padding: var(--pd-space-2);
  border: 1px solid var(--pd-border);
  border-radius: var(--pd-radius-sm);
  background: var(--pd-surface);
}

.match--live {
  border-color: var(--pd-border-accent);
  background: var(--pd-surface-gradient);
}

.side {
  display: flex;
  justify-content: space-between;
  gap: var(--pd-space-2);
  min-width: 0;
  color: var(--pd-text-soft);
}

.side.win {
  color: var(--pd-success);
  font-weight: 700;
}

.pname {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.legs {
  flex: 0 0 auto;
  color: var(--pd-text-muted);
  font-variant-numeric: tabular-nums;
}

.side.win .legs {
  color: inherit;
}
</style>
