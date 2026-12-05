<script setup lang="ts">
import type { Standing } from '@pipod/shared'
import PlayerTag from './PlayerTag.vue'

withDefaults(
  defineProps<{
    standings: Standing[]
    /** Rows from the top that go through to the next phase, marked as such. */
    qualifiers?: number
  }>(),
  { qualifiers: 0 },
)
</script>

<template>
  <div class="standings-table-wrap">
    <table>
      <thead>
        <tr>
          <th>Spieler</th>
          <th>Sp</th>
          <th>S</th>
          <th>+/-</th>
          <th>Pkt</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="(s, rank) in standings"
          :key="s.participantId"
          :class="{ qualifies: rank < qualifiers }"
        >
          <td><PlayerTag :id="s.participantId" /></td>
          <td>{{ s.played }}</td>
          <td>{{ s.wins }}</td>
          <td>{{ s.legDiff }}</td>
          <td class="points">{{ s.points }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.standings-table-wrap {
  overflow-x: auto;
}

/* A bar down the left edge, like the cut line on any league table. */
.qualifies td:first-child {
  box-shadow: inset 3px 0 0 var(--pd-success);
}

.points {
  color: var(--pd-accent);
  font-weight: 800;
}
</style>
