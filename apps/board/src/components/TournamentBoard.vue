<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  legStarterSeat,
  type BoardGameSnapshot,
  type Match,
  type MatchSeats,
  type Seat,
  type TournamentOver,
} from '@pipod/shared'
import { vTapGuard } from '@pipod/ui'
import { updateTournamentParams } from '../appMode'
import ChampionScreen from './ChampionScreen.vue'
import GameScreen from './GameScreen.vue'
import MatchIntro from './MatchIntro.vue'
import StarterScreen from './StarterScreen.vue'
import TournamentBar from './TournamentBar.vue'
import { useDartGame, type Multiplier } from '../game/useDartGame'
import { useTournamentClient } from '../game/tournamentClient'

const {
  options,
  players,
  currentPlayerIndex,
  currentThrows,
  finishOrder,
  bannerIndex,
  lemonTurns,
  bigDarts,
  checkoutRoutes,
  isGameOver,
  canUndo,
  showBanner,
  standings,
  throwDart,
  continuePlaying: continuePlayingLocal,
  undo: undoLocal,
  startGame,
  backToSetup,
  exportSnapshot,
  restoreSnapshot,
} = useDartGame()

const tour = useTournamentClient()
const tournamentMode = ref(false)
const legIndex = ref(0)
// Server participant ids for the two seats, indexed like `players`.
const matchIds = ref<[string, string] | null>(null)
const legsWon = ref<[number, number]>([0, 0])
// Seat that throws first in leg 0 of the assigned match. Null while nobody has picked,
// which is what puts the starter screen in front of the game.
const firstLegStarter = ref<Seat | null>(null)
// The match whose "A vs B" intro the players confirmed. Keyed by match rather than a flag,
// so every newly assigned match gets its intro whichever way the board arrives at it (fresh,
// or restored from a snapshot the server seeded). Local only, like the starter choice: a
// board that reloads before a dart is thrown shows it again.
const introConfirmedFor = ref<string | null>(null)
// True while a leg report is in flight, so the button can't be tapped twice.
const reporting = ref(false)
// Why the last report was refused. Scoped to the report so an older connection
// message can never masquerade as a failed result.
const reportError = ref('')

function legsToWin(bestOf: number): number {
  return Math.floor(bestOf / 2) + 1
}

// A leg that already has darts in it predates the starter choice (an upgrade mid-match,
// or a snapshot the server seeded before anyone picked). Keep its original seat-0 throw
// rather than interrupting live play with the starter screen.
function starterOf(snapshot: BoardGameSnapshot): Seat | null {
  const stored = snapshot.tournament?.firstLegStarter ?? null
  if (stored !== null) return stored
  const untouched =
    snapshot.history.length === 0 &&
    snapshot.currentThrows.length === 0 &&
    snapshot.players.every((player) => player.score === snapshot.options.startScore)
  return untouched ? null : 0
}

// Start one leg of the current assigned match using the shared game engine.
function startLeg() {
  const a = tour.assignment.value
  const seats = tour.seats.value
  const starter = firstLegStarter.value
  if (!a || !seats || starter === null) return
  const m = a.match
  startGame({
    // Seat names in server order, so seat indices stay aligned with `matchIds`.
    names: [seats[0].name, seats[1].name],
    startScore: m.startScore,
    outMode: m.outMode,
    startIndex: legStarterSeat(starter, legIndex.value),
  })
  syncTournamentState()
}

function syncTournamentState() {
  const a = tour.assignment.value
  const ids = matchIds.value
  if (!a || !ids) return
  tour.saveSnapshot(
    exportSnapshot({
      activeMatchId: a.match.id,
      participantIds: ids,
      legIndex: legIndex.value,
      legsA: legsWon.value[0],
      legsB: legsWon.value[1],
      firstLegStarter: firstLegStarter.value,
    }),
  )
}

// Back to the lobby: the match is over, or the console took it back before the first dart.
function leaveMatch() {
  tournamentMode.value = false
  matchIds.value = null
  firstLegStarter.value = null
  introConfirmedFor.value = null
  backToSetup()
}

// When the server assigns a match, enter tournament mode and start the first leg.
watch(
  () => tour.assignment.value,
  (a) => {
    if (!a) {
      leaveMatch()
      return
    }
    matchIds.value = [a.participants[0].id, a.participants[1].id]
    legsWon.value = [a.match.legsA, a.match.legsB]
    legIndex.value = a.match.legsA + a.match.legsB
    tournamentMode.value = true
    const restored = tour.session.value.snapshot
    if (restored?.tournament?.activeMatchId === a.match.id) {
      firstLegStarter.value = starterOf(restored)
      restoreSnapshot(restored)
    } else {
      // Nothing stored for this match yet — introduce it, then ask who throws first
      // before seeding a leg.
      firstLegStarter.value = null
    }
  },
)

// Lock in the choice and play the first leg. Nothing is uploaded until this point, so a
// board that reloads while the screen is up simply asks again.
function chooseStarter(seat: Seat) {
  if (firstLegStarter.value !== null) return
  firstLegStarter.value = seat
  startLeg()
}

type BoardScreen =
  | { kind: 'lobby' }
  | { kind: 'over'; over: TournamentOver }
  | { kind: 'intro' | 'starter' | 'game'; match: Match; seats: MatchSeats }

// Which screen the board shows. A match is introduced, then its starter picked, then played.
// Once the tournament is over its winner takes the lobby's place — after the final match,
// whose result still has to be reported.
const screen = computed<BoardScreen>(() => {
  const match = tour.assignment.value?.match
  const seats = tour.seats.value
  if (!tournamentMode.value || !match || !seats) {
    const over = tour.over.value
    return over ? { kind: 'over', over } : { kind: 'lobby' }
  }
  if (firstLegStarter.value !== null) return { kind: 'game', match, seats }
  return { kind: introConfirmedFor.value === match.id ? 'starter' : 'intro', match, seats }
})

// Remounts the screen wrapper, and so re-arms its tap guard, on every screen change, each
// new match and each new leg.
const screenKey = computed(() => {
  const current = screen.value
  return current.kind === 'lobby' || current.kind === 'over'
    ? current.kind
    : `${current.kind}:${current.match.id}:${legIndex.value}`
})

// Off to the tournament list; dropping the saved tournament keeps a reload from rejoining it.
function leaveTournament() {
  updateTournamentParams({ tournamentId: undefined, floorId: undefined })
  tour.leaveTournament()
}

function confirmIntro() {
  if (screen.value.kind === 'intro') introConfirmedFor.value = screen.value.match.id
}

const awaitingTournamentMatch = computed(() => !!tour.floorId.value && !tournamentMode.value)

// Record each dart, then mirror it to the server so overview screens update live.
function handleThrow(base: number, multiplier: Multiplier) {
  const ids = matchIds.value
  const throwerId = tournamentMode.value && ids ? ids[currentPlayerIndex.value] : null
  throwDart(base, multiplier)
  if (throwerId) tour.reportThrow(throwerId, base, multiplier)
  if (tournamentMode.value) syncTournamentState()
}

function undo() {
  undoLocal()
  if (tournamentMode.value) syncTournamentState()
}

function continuePlaying() {
  continuePlayingLocal()
  if (tournamentMode.value) syncTournamentState()
}

watch(
  () => tour.session.value.snapshot,
  (snapshot) => {
    if (!snapshot) return
    if (snapshot.tournament?.activeMatchId === tour.assignment.value?.match.id) {
      firstLegStarter.value = starterOf(snapshot)
    }
    restoreSnapshot(snapshot)
  },
)

// On a finished leg, report the winner; advance to the next leg or end the match.
// The local tally only moves once the server has acknowledged the leg, so a rejected
// report leaves the board on the result screen and the button available for a retry.
async function reportLegAndContinue() {
  const ids = matchIds.value
  const winnerSeat = finishOrder.value[0]
  const match = tour.assignment.value?.match
  if (!ids || !match || (winnerSeat !== 0 && winnerSeat !== 1) || reporting.value) return

  const reportedLeg = legIndex.value
  const tally: [number, number] = [...legsWon.value]
  tally[winnerSeat] += 1

  reporting.value = true
  reportError.value = ''
  const result = await tour.reportLegResult(reportedLeg, ids[winnerSeat])
  reporting.value = false
  if (!result.ok) {
    reportError.value = `${result.message} Bitte erneut senden.`
    return
  }
  // Completing a match frees the floor, so the server can assign the next one while we
  // wait for the ack. From that point the assignment watcher owns the board state.
  if (tour.assignment.value?.match.id !== match.id) return

  legsWon.value = tally

  const need = legsToWin(match.bestOf)
  if (tally[0] >= need || tally[1] >= need) {
    leaveMatch()
    tour.clearAssignment()
  } else {
    legIndex.value += 1
    startLeg()
  }
}
</script>

<template>
  <!-- Whatever tap brought a screen up (or a bounce of it) must not land on it — including
       the launcher tile tap that opened the board — so the screen wrapper is keyed per screen
       and tap-guarded each time it mounts. -->
  <div :key="screenKey" v-tap-guard class="screen">
    <template v-if="screen.kind === 'lobby'">
      <TournamentBar />
      <section v-if="awaitingTournamentMatch" class="tournament-waiting">
        <div class="waiting-mark">🎯</div>
        <h1>Board verbunden</h1>
        <p>Dieses Board ist bereit für sein zugewiesenes Turniermatch.</p>
        <p class="waiting-sub">Match und Feld in der Turnier-Konsole auswählen.</p>
      </section>
    </template>

    <ChampionScreen
      v-else-if="screen.kind === 'over'"
      :champion="screen.over.champion"
      :server-url="tour.serverUrl.value"
      @done="leaveTournament"
    />

    <MatchIntro
      v-else-if="screen.kind === 'intro'"
      :players="screen.seats"
      :server-url="tour.serverUrl.value"
      :match="screen.match"
      @confirm="confirmIntro"
      @start="chooseStarter"
    />

    <StarterScreen
      v-else-if="screen.kind === 'starter'"
      :players="screen.seats"
      @select="chooseStarter"
    />

    <GameScreen
      v-else
      :options="options"
      :players="players"
      :current-player-index="currentPlayerIndex"
      :current-throws="currentThrows"
      :finish-order="finishOrder"
      :is-game-over="isGameOver"
      :show-banner="showBanner"
      :can-undo="canUndo"
      :checkout-routes="checkoutRoutes"
      :standings="standings"
      :banner-index="bannerIndex"
      :lemon-turns="lemonTurns"
      :big-darts="bigDarts"
      :allow-new-game="false"
      @throw="handleThrow"
      @undo="undo"
      @continue="continuePlaying"
    >
      <template #result-actions>
        <button
          v-if="isGameOver"
          class="primary"
          :disabled="reporting"
          @click="reportLegAndContinue"
        >
          {{ reporting ? 'Wird gesendet…' : 'Ergebnis an Server melden →︎' }}
        </button>
        <p v-if="isGameOver && reportError" class="report-error">{{ reportError }}</p>
      </template>
    </GameScreen>
  </div>
</template>

<style scoped>
.screen {
  height: 100%;
}

.report-error {
  max-width: 520px;
  color: #f87171;
  font-size: 20px;
  font-weight: 700;
  text-align: center;
}

.tournament-waiting {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 18px;
  padding: 48px;
  text-align: center;
}

.waiting-mark {
  font-size: 92px;
}

.tournament-waiting h1 {
  font-size: 42px;
  color: #f1f5f9;
}

.tournament-waiting p {
  font-size: 24px;
  font-weight: 700;
  color: #cbd5e1;
}

.tournament-waiting .waiting-sub {
  color: #94a3b8;
  font-size: 20px;
}
</style>
