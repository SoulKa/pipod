<script setup lang="ts">
import { computed } from 'vue'
import type { Participant } from '@pipod/shared'
import type { GroupTable } from '../tables'
import PlayerGrid from './PlayerGrid.vue'

// Everyone in the tournament, split by group when `groups` are given.
const props = defineProps<{
  participants: Participant[]
  /** Groups to split the players by; empty lists them as one. */
  groups: GroupTable[]
}>()

const byGroup = computed(() => {
  const byId = new Map(props.participants.map((p) => [p.id, p]))
  return props.groups.map((g) => ({
    id: g.id,
    name: g.name,
    participants: g.memberIds
      .map((id) => byId.get(id))
      .filter((p): p is Participant => p !== undefined),
  }))
})
</script>

<template>
  <template v-if="byGroup.length">
    <section v-for="g in byGroup" :key="g.id" class="player-group">
      <h3 class="group-name">{{ g.name }}</h3>
      <PlayerGrid :participants="g.participants" />
    </section>
  </template>
  <PlayerGrid v-else :participants="participants" />
</template>

<style scoped>
.player-group {
  display: grid;
  gap: var(--pd-space-2);
}
</style>
