<script setup lang="ts">
import { computed, onUnmounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { isOpenTournament, type Tournament, type TournamentStatus } from '@pipod/shared'
import { PlayerAvatar } from '@pipod/ui'
import { api } from '../api'
import { useTournamentFeed } from '../feed'
import { usePhaseForm } from '../phaseForm'
import { BEST_OF_OPTIONS, bestOfSummary, outModeLabel, phaseLabel } from '../phases'
import PhaseCard from '../components/PhaseCard.vue'
import ScheduleBoard from '../components/ScheduleBoard.vue'
import ViewerQrButton from '../components/ViewerQrButton.vue'

type AdminTab = 'setup' | 'tournament'

const STATUS_LABELS: Record<TournamentStatus, string> = {
  setup: 'Einrichtung',
  active: 'Aktiv',
  completed: 'Abgeschlossen',
  cancelled: 'Abgebrochen',
}
const statusLabel = (status: TournamentStatus) => STATUS_LABELS[status] ?? status

/** The tournament open in the console comes from the URL, so reloads and links keep it. */
const props = defineProps<{ id?: string }>()

const router = useRouter()
const tournaments = ref<Tournament[]>([])
const feed = useTournamentFeed()
const { detail, live, nameOf } = feed
const selectedId = computed(() => props.id ?? null)
const activeTab = ref<AdminTab>('setup')
const error = ref('')
const confirming = ref<null | 'cancel' | 'delete'>(null)

const newTournamentName = ref('')
const newFloorName = ref('')
const newParticipant = reactive({ name: '', seed: '' })
const COUNT_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8]
const {
  form: phaseForm,
  input: phasesInput,
  setupError,
  startBlocker,
  locked: phasesLocked,
} = usePhaseForm(detail)

function defaultTab(status: TournamentStatus): AdminTab {
  return status === 'setup' ? 'setup' : 'tournament'
}

async function run(fn: () => Promise<unknown>) {
  error.value = ''
  try {
    await fn()
  } catch (e) {
    error.value = (e as Error).message
  }
}

async function loadTournaments() {
  tournaments.value = await api.listTournaments()
}
loadTournaments()

/**
 * The rail list is fetched once, but the feed is the live source of truth: a tournament
 * that finishes (or is cancelled) while it is open must not keep advertising its old
 * status in the sidebar.
 */
watch(
  () => detail.value?.tournament,
  (current) => {
    if (!current) return
    tournaments.value = tournaments.value.map((t) => (t.id === current.id ? { ...current } : t))
  },
  { deep: true },
)

function select(id: string): Promise<unknown> {
  return router.push({ name: 'admin', params: { id } })
}

// Any URL can name a tournament — a bookmark, a typo, one deleted in another tab — so a
// failed open says why and falls back to the list. Not through `run()`: that clears the
// error, and the fallback navigation re-runs this watcher.
watch(
  selectedId,
  async (id) => {
    feed.close()
    if (!id) {
      detail.value = null
      return
    }
    error.value = ''
    try {
      await feed.open(id)
    } catch (e) {
      // Already moved on to another tournament: this one's failure is no longer news.
      if (selectedId.value !== id) return
      error.value = (e as Error).message
      await router.replace({ name: 'admin' })
      return
    }
    if (selectedId.value !== id) return
    if (detail.value) activeTab.value = defaultTab(detail.value.tournament.status)
  },
  { immediate: true },
)

const floorNameOf = computed(() => {
  const map = new Map((detail.value?.floors ?? []).map((floor) => [floor.id, floor.name]))
  return (id: string | null) => (id ? (map.get(id) ?? '—') : 'Nicht zugewiesen')
})

const stagesWithMatches = computed(() =>
  (detail.value?.stages ?? []).map((stage) => {
    const matches = (detail.value?.matches ?? []).filter((match) => match.stageId === stage.id)
    return {
      stage,
      matches,
      completed: matches.filter((match) => match.status === 'completed').length,
      ready: matches.filter((match) => match.status === 'ready').length,
      live: matches.filter((match) => match.status === 'live').length,
    }
  }),
)
const readyMatches = computed(() =>
  (detail.value?.matches ?? []).filter((match) => match.status === 'ready'),
)
const liveMatches = computed(() =>
  (detail.value?.matches ?? []).filter((match) => match.status === 'live'),
)
const queuedMatches = computed(() =>
  (detail.value?.matches ?? []).filter((match) => match.status === 'pending'),
)
const assignedMatches = computed(() => readyMatches.value.filter((match) => match.floorId !== null))
const completedMatches = computed(() =>
  (detail.value?.matches ?? []).filter((match) => match.status === 'completed'),
)

async function createTournament() {
  await run(async () => {
    const tournament = await api.createTournament(newTournamentName.value.trim())
    newTournamentName.value = ''
    await loadTournaments()
    await select(tournament.id)
  })
}

async function cancelTournament() {
  const id = selectedId.value
  if (!id) return
  await run(async () => {
    await api.cancelTournament(id)
    await feed.refresh()
    await loadTournaments()
  })
}

async function reactivateTournament() {
  const id = selectedId.value
  if (!id) return
  await run(async () => {
    const tournament = await api.reactivateTournament(id)
    await feed.refresh()
    await loadTournaments()
    activeTab.value = defaultTab(tournament.status)
  })
}

async function deleteTournament() {
  const id = selectedId.value
  if (!id) return
  await run(async () => {
    await api.deleteTournament(id)
    await router.push({ name: 'admin' })
    await loadTournaments()
  })
}

/** Run the action the confirm dialog was opened for, then close it. */
async function confirmProceed() {
  const kind = confirming.value
  confirming.value = null
  if (kind === 'cancel') await cancelTournament()
  else if (kind === 'delete') await deleteTournament()
}

async function addParticipant() {
  const tournamentId = selectedId.value
  if (!tournamentId) return
  await run(async () => {
    const seed = newParticipant.seed ? Number(newParticipant.seed) : null
    await api.addParticipant(tournamentId, { name: newParticipant.name.trim(), seed })
    newParticipant.name = ''
    newParticipant.seed = ''
  })
}

async function addFloor() {
  const tournamentId = selectedId.value
  if (!tournamentId) return
  await run(async () => {
    await api.createFloor(tournamentId, newFloorName.value.trim())
    newFloorName.value = ''
    await feed.refresh()
  })
}

async function removeFloor(id: string) {
  await run(async () => {
    await api.deleteFloor(id)
    await feed.refresh()
  })
}

async function removeParticipant(id: string) {
  await run(async () => {
    await api.deleteParticipant(id)
    await feed.refresh()
  })
}

/**
 * Players set their own pictures from the viewer; the admin can only take one down. The
 * refresh follows this view's convention of reloading after its own changes rather than
 * waiting for the broadcast.
 */
async function removeAvatar(id: string) {
  await run(async () => {
    await api.clearAvatar(id)
    await feed.refresh()
  })
}

async function savePhases() {
  const tournamentId = selectedId.value
  if (!tournamentId) return
  await run(async () => {
    await api.configurePhases(tournamentId, phasesInput.value)
    await feed.refresh()
  })
}

async function startTournament() {
  const tournamentId = selectedId.value
  if (!tournamentId) return
  await run(async () => {
    // Starts with what the form shows, saved in the same step.
    await api.startTournament(tournamentId, phasesInput.value)
    await feed.refresh()
    if (detail.value?.tournament.status === 'active') activeTab.value = 'tournament'
  })
}

onUnmounted(() => feed.close())
</script>

<template>
  <div class="admin">
    <p v-if="error" class="error">{{ error }}</p>

    <div class="admin-shell">
      <aside class="tournament-rail pd-panel">
        <div class="rail-heading">
          <p class="eyebrow">Turnierverwaltung</p>
          <h1>Turniere</h1>
        </div>
        <div class="create-tournament">
          <input
            v-model="newTournamentName"
            aria-label="Name des neuen Turniers"
            placeholder="Name des neuen Turniers"
            @keyup.enter="createTournament"
          />
          <button
            class="pd-button--primary"
            :disabled="!newTournamentName.trim()"
            @click="createTournament"
          >
            Erstellen
          </button>
        </div>
        <div class="tournament-list" aria-label="Turnierauswahl">
          <button
            v-for="tournament in tournaments"
            :key="tournament.id"
            :class="{ 'tournament-button--active': tournament.id === selectedId }"
            @click="select(tournament.id)"
          >
            <span>{{ tournament.name }}</span>
            <small :class="`rail-status--${tournament.status}`">{{
              statusLabel(tournament.status)
            }}</small>
          </button>
          <p v-if="!tournaments.length" class="pd-muted rail-empty">
            Erstelle ein Turnier, um zu beginnen.
          </p>
        </div>
      </aside>

      <section v-if="detail" class="admin-workbench">
        <header class="workbench-heading">
          <div>
            <p class="eyebrow">
              {{ activeTab === 'setup' ? 'Turniervorbereitung' : 'Turnierbetrieb' }}
            </p>
            <div class="title-row">
              <h2>{{ detail.tournament.name }}</h2>
              <span class="status" :class="`status--${detail.tournament.status}`">
                {{ statusLabel(detail.tournament.status) }}
              </span>
            </div>
          </div>
          <div class="heading-actions">
            <RouterLink :to="`/view/${detail.tournament.id}`" target="_blank">
              Übersicht öffnen ↗
            </RouterLink>
            <ViewerQrButton :path="`/view/${detail.tournament.id}`" />
            <template v-if="detail.tournament.status === 'cancelled'">
              <button @click="reactivateTournament">Reaktivieren</button>
              <button class="pd-button--danger" @click="confirming = 'delete'">Löschen</button>
            </template>
            <button
              v-else-if="isOpenTournament(detail.tournament.status)"
              class="pd-button--danger"
              @click="confirming = 'cancel'"
            >
              Turnier abbrechen
            </button>
          </div>
        </header>

        <div class="admin-tabs" role="tablist" aria-label="Turnier-Arbeitsbereich">
          <button
            :class="{ 'admin-tab--active': activeTab === 'setup' }"
            role="tab"
            :aria-selected="activeTab === 'setup'"
            @click="activeTab = 'setup'"
          >
            Einrichtung
          </button>
          <button
            :class="{ 'admin-tab--active': activeTab === 'tournament' }"
            role="tab"
            :aria-selected="activeTab === 'tournament'"
            @click="activeTab = 'tournament'"
          >
            Turnier
          </button>
        </div>

        <section v-if="detail.tournament.status === 'cancelled'" class="cancelled-summary pd-panel">
          <div>
            <p class="eyebrow">Turnier abgebrochen</p>
            <h2>Boards erhalten keine neuen Matches.</h2>
          </div>
          <p class="pd-muted">
            Reaktivieren zum Fortsetzen oder löschen, um es dauerhaft zu entfernen.
          </p>
        </section>

        <section v-if="activeTab === 'setup'" class="setup-workflow">
          <header class="workflow-heading">
            <div>
              <p class="eyebrow">Geführte Vorbereitung</p>
              <h2>Spielreihenfolge aufbauen</h2>
            </div>
            <p class="pd-muted">
              Teilnehmer hinzufügen, Boards vorbereiten, Phasen wählen, dann das Turnier starten.
            </p>
          </header>

          <section class="pd-panel setup-step">
            <div class="step-heading">
              <span class="step-number">1</span>
              <div>
                <p class="eyebrow">Teilnehmer</p>
                <h3>
                  Spieler <span class="count">{{ detail.participants.length }}</span>
                </h3>
              </div>
            </div>
            <ul v-if="detail.participants.length" class="players">
              <li v-for="participant in detail.participants" :key="participant.id">
                <PlayerAvatar :participant="participant" :size="28" />
                <span class="player-name">{{ participant.name }}</span>
                <span v-if="participant.seed" class="pd-muted"
                  >Setzplatz {{ participant.seed }}</span
                >
                <button
                  v-if="participant.avatar"
                  class="remove-button"
                  title="Profilbild entfernen"
                  aria-label="Profilbild entfernen"
                  @click="removeAvatar(participant.id)"
                >
                  🚫
                </button>
                <!-- Players the drawn schedule references can't be removed (the server refuses). -->
                <button
                  v-if="!phasesLocked"
                  class="remove-button"
                  aria-label="Spieler entfernen"
                  @click="removeParticipant(participant.id)"
                >
                  ✕
                </button>
              </li>
            </ul>
            <p v-else class="pd-muted">
              Alle Spieler hinzufügen, bevor das Turnier gestartet wird.
            </p>
            <div class="player-create">
              <input
                v-model="newParticipant.name"
                placeholder="Spielername"
                @keyup.enter="addParticipant"
              />
              <input v-model="newParticipant.seed" aria-label="Setzplatz" placeholder="Setzplatz" />
              <button :disabled="!newParticipant.name.trim()" @click="addParticipant">
                Spieler hinzufügen
              </button>
            </div>
          </section>

          <section class="pd-panel setup-step">
            <div class="step-heading">
              <span class="step-number">2</span>
              <div>
                <p class="eyebrow">Boards</p>
                <h3>
                  Felder <span class="count">{{ detail.floors.length }}</span>
                </h3>
              </div>
            </div>
            <p class="pd-muted">Jedes Feld nimmt ein verbundenes Board auf.</p>
            <div v-if="detail.floors.length" class="floor-list">
              <span v-for="floor in detail.floors" :key="floor.id" class="floor-chip">
                {{ floor.name }}
                <button
                  class="remove-button"
                  aria-label="Feld entfernen"
                  @click="removeFloor(floor.id)"
                >
                  ✕
                </button>
              </span>
            </div>
            <div class="inline-create">
              <input v-model="newFloorName" placeholder="Feldname" @keyup.enter="addFloor" />
              <button :disabled="!newFloorName.trim()" @click="addFloor">Feld hinzufügen</button>
            </div>
          </section>

          <section class="pd-panel setup-step">
            <div class="step-heading">
              <span class="step-number">3</span>
              <div>
                <p class="eyebrow">Format</p>
                <h3>Phasen</h3>
              </div>
            </div>
            <p class="pd-muted">
              {{
                phasesLocked
                  ? 'Das Turnier läuft — die Phasen stehen fest.'
                  : 'Erst die Gruppenphase, dann die K.-o.-Phase. Mindestens eine muss aktiv sein.'
              }}
            </p>
            <div class="phase-list">
              <PhaseCard
                v-model:enabled="phaseForm.group.enabled"
                v-model:rules="phaseForm.group.rules"
                phase="group"
                description="Jeder gegen jeden"
                :disabled="phasesLocked"
              >
                <label>
                  <span>Gruppen</span>
                  <select
                    v-model.number="phaseForm.group.groupCount"
                    aria-label="Anzahl der Gruppen"
                    :disabled="phasesLocked"
                  >
                    <option v-for="n in COUNT_OPTIONS" :key="n" :value="n">{{ n }}</option>
                  </select>
                </label>
              </PhaseCard>
              <PhaseCard
                v-model:enabled="phaseForm.knockout.enabled"
                v-model:rules="phaseForm.knockout.rules"
                phase="knockout"
                :description="
                  phaseForm.group.enabled
                    ? 'Wird nach der Gruppenphase aus der Tabelle ausgelost'
                    : 'Einfaches Ausscheiden nach Setzliste'
                "
                :disabled="phasesLocked"
              >
                <label v-if="phaseForm.group.enabled">
                  <span>Weiter / Gruppe</span>
                  <select
                    v-model.number="phaseForm.knockout.qualifiersPerGroup"
                    aria-label="Qualifikanten pro Gruppe"
                    :disabled="phasesLocked"
                  >
                    <option v-for="n in COUNT_OPTIONS" :key="n" :value="n">{{ n }}</option>
                  </select>
                </label>
                <label title="Gilt auch für das Spiel um Platz 3">
                  <span>Halbfinale</span>
                  <select
                    v-model="phaseForm.knockout.semifinalBestOf"
                    aria-label="Halbfinale: Best of"
                    :disabled="phasesLocked"
                  >
                    <option :value="null">
                      wie Phase (Bo{{ phaseForm.knockout.rules.bestOf }})
                    </option>
                    <option v-for="n in BEST_OF_OPTIONS" :key="n" :value="n">
                      Best of {{ n }}
                    </option>
                  </select>
                </label>
                <label>
                  <span>Finale</span>
                  <select
                    v-model="phaseForm.knockout.finalBestOf"
                    aria-label="Finale: Best of"
                    :disabled="phasesLocked"
                  >
                    <option :value="null">
                      wie Phase (Bo{{ phaseForm.knockout.rules.bestOf }})
                    </option>
                    <option v-for="n in BEST_OF_OPTIONS" :key="n" :value="n">
                      Best of {{ n }}
                    </option>
                  </select>
                </label>
              </PhaseCard>
            </div>
            <p v-if="!phasesLocked && setupError" class="pd-muted">{{ setupError }}</p>
            <div v-if="!phasesLocked" class="phase-actions">
              <button :disabled="!!setupError" @click="savePhases">Phasen speichern</button>
            </div>
          </section>

          <section class="pd-panel setup-step">
            <div class="step-heading">
              <span class="step-number">4</span>
              <div>
                <p class="eyebrow">Zeitplan</p>
                <h3>Turnier starten</h3>
              </div>
            </div>
            <p class="pd-muted">
              {{
                startBlocker ??
                (phaseForm.group.enabled
                  ? 'Lost die Gruppen aus; die K.-o.-Phase folgt automatisch.'
                  : 'Lost den K.-o.-Baum nach Setzliste aus.')
              }}
            </p>
            <div class="phase-actions">
              <button
                class="pd-button--primary"
                :disabled="!!startBlocker"
                @click="startTournament"
              >
                Turnier starten
              </button>
            </div>
          </section>
        </section>

        <section v-else class="tournament-workspace">
          <section
            v-if="detail.tournament.status === 'completed'"
            class="completed-summary pd-panel"
          >
            <div>
              <p class="eyebrow">Turnier abgeschlossen</p>
              <h2>Alle geplanten Matches sind abgeschlossen.</h2>
            </div>
            <strong>{{ completedMatches.length }} Matches gespielt</strong>
          </section>

          <ScheduleBoard
            :detail="detail"
            :live="live"
            @refresh="feed.refresh()"
            @error="error = $event"
          />

          <section class="secondary-status">
            <article class="pd-panel pd-panel--compact status-panel">
              <div class="status-panel-heading">
                <div>
                  <p class="eyebrow">Aktive Boards</p>
                  <h3>{{ liveMatches.length ? `${liveMatches.length} im Spiel` : 'Warten' }}</h3>
                </div>
              </div>
              <div v-if="liveMatches.length" class="live-match-list">
                <div v-for="match in liveMatches" :key="match.id" class="live-match-row">
                  <span
                    >{{ nameOf(match.participantAId) }} vs {{ nameOf(match.participantBId) }}</span
                  >
                  <strong
                    >{{ live.get(match.id)?.legsA ?? match.legsA }}–{{
                      live.get(match.id)?.legsB ?? match.legsB
                    }}</strong
                  >
                  <small>{{ floorNameOf(match.floorId) }}</small>
                </div>
              </div>
              <p v-else class="pd-muted">Gerade wertet kein Board ein Match aus.</p>
            </article>

            <article class="pd-panel pd-panel--compact status-panel">
              <p class="eyebrow">Match-Warteschlange</p>
              <div class="queue-counts">
                <div>
                  <strong>{{ assignedMatches.length }}</strong>
                  <span>zugewiesen</span>
                </div>
                <div>
                  <strong>{{ queuedMatches.length }}</strong>
                  <span>in Warteschlange</span>
                </div>
                <div>
                  <strong>{{ completedMatches.length }}</strong>
                  <span>abgeschlossen</span>
                </div>
              </div>
              <p class="pd-muted">
                Zugewiesene Matches bleiben auf „Spielbereit“, bis ihr Board sie übernimmt.
              </p>
            </article>
          </section>

          <section class="stage-progress">
            <div class="operations-heading">
              <div>
                <p class="eyebrow">Turnierfortschritt</p>
                <h2>Phasen</h2>
              </div>
              <span class="pd-muted"
                >{{ completedMatches.length }} / {{ detail.matches.length }} abgeschlossen</span
              >
            </div>
            <div v-if="stagesWithMatches.length" class="stage-progress-list">
              <article
                v-for="{ stage, matches, completed, ready, live: liveCount } in stagesWithMatches"
                :key="stage.id"
                class="pd-panel pd-panel--compact progress-card"
              >
                <div class="progress-card-heading">
                  <div>
                    <h3>{{ phaseLabel(stage.type) }}</h3>
                    <p class="pd-muted">
                      {{ bestOfSummary(stage) }} · {{ stage.startScore }} ·
                      {{ outModeLabel(stage.outMode) }}
                    </p>
                  </div>
                  <span>{{ completed }}/{{ matches.length || '—' }}</span>
                </div>
                <div v-if="matches.length" class="progress-track" aria-hidden="true">
                  <span :style="{ width: `${(completed / matches.length) * 100}%` }"></span>
                </div>
                <p class="pd-muted">
                  {{
                    matches.length
                      ? `${ready} bereit · ${liveCount} live · ${completed} abgeschlossen`
                      : stage.type === 'knockout'
                        ? 'Wird nach der Gruppenphase ausgelost'
                        : 'Wartet auf den Turnierstart'
                  }}
                </p>
              </article>
            </div>
            <div v-else class="pd-panel pd-panel--compact empty-stages">
              <p class="pd-muted">
                Es wurden noch keine Phasen gewählt. Wechsle zu „Einrichtung“, um die Auslosung
                vorzubereiten.
              </p>
            </div>
          </section>
        </section>
      </section>

      <section v-else class="empty-workbench pd-panel">
        <p class="eyebrow">Turnier-Arbeitsbereich</p>
        <h2>Turnier auswählen</h2>
        <p class="pd-muted">
          Wähle links ein Turnier aus oder erstelle ein neues, um es zu konfigurieren.
        </p>
      </section>
    </div>

    <div v-if="confirming" class="pd-overlay" @click.self="confirming = null">
      <div class="pd-modal confirm-modal" role="dialog" aria-modal="true">
        <h2>
          {{ confirming === 'cancel' ? 'Dieses Turnier abbrechen?' : 'Dieses Turnier löschen?' }}
        </h2>
        <p class="pd-muted">
          {{
            confirming === 'cancel'
              ? 'Boards erhalten keine neuen Matches mehr. Du kannst es später reaktivieren.'
              : 'Alle Spieler, Phasen, Matches und Ergebnisse werden dauerhaft entfernt. Dies kann nicht rückgängig gemacht werden.'
          }}
        </p>
        <div class="modal-actions">
          <button @click="confirming = null">Behalten</button>
          <button class="pd-button--danger" @click="confirmProceed">
            {{ confirming === 'cancel' ? 'Turnier abbrechen' : 'Turnier löschen' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.admin,
.admin-workbench,
.setup-workflow,
.tournament-workspace,
.operations-surface,
.stage-progress {
  display: grid;
  gap: var(--pd-space-5);
}

.error {
  margin: 0;
  padding: var(--pd-space-3) var(--pd-space-4);
  border: 1px solid var(--pd-danger);
  border-radius: var(--pd-radius);
  background: var(--pd-danger-soft);
  color: var(--pd-danger);
}

.admin-shell {
  display: grid;
  gap: var(--pd-space-5);
  align-items: start;
}

.tournament-rail {
  gap: var(--pd-space-4);
}

.rail-heading,
.workbench-heading > div,
.workflow-heading > div,
.step-heading > div,
.operations-heading > div,
.status-panel-heading > div,
.progress-card-heading > div {
  display: grid;
  gap: var(--pd-space-1);
}

.eyebrow {
  color: var(--pd-accent);
  font-size: 0.72rem;
  font-weight: 800;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.create-tournament,
.inline-create,
.player-create {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: var(--pd-space-2);
}

.tournament-list {
  display: grid;
  gap: var(--pd-space-2);
}

.tournament-list button {
  display: flex;
  width: 100%;
  min-height: 2.75rem;
  align-items: center;
  justify-content: space-between;
  gap: var(--pd-space-2);
  text-align: left;
}

.tournament-list span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tournament-list small {
  color: var(--pd-text-dim);
  font-size: 0.64rem;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.tournament-button--active {
  border-color: var(--pd-border-accent);
  background: var(--pd-accent-soft);
  color: var(--pd-accent);
}

.rail-empty {
  margin: var(--pd-space-2) 0;
}

.admin-workbench {
  min-width: 0;
}

.workbench-heading,
.workflow-heading,
.operations-heading,
.progress-card-heading,
.completed-summary,
.cancelled-summary,
.stage-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--pd-space-4);
}

.heading-actions {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--pd-space-2);
}

.title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--pd-space-2);
}

.status,
.ready-count {
  display: inline-flex;
  width: fit-content;
  align-items: center;
  padding: var(--pd-space-1) var(--pd-space-2);
  border: 1px solid var(--pd-border-strong);
  border-radius: var(--pd-radius-sm);
  color: var(--pd-text-muted);
  font-size: 0.72rem;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

/* Only the terminal states are coloured; setup and active stay the neutral default.
   The header badge is a bordered chip, the rail entry is bare text — so it takes the
   colour alone. */
.status--completed {
  border-color: var(--pd-success);
  background: var(--pd-success-soft);
}

.status--cancelled {
  border-color: var(--pd-danger);
  background: var(--pd-danger-soft);
}

.status--completed,
.rail-status--completed {
  color: var(--pd-success);
}

.status--cancelled,
.rail-status--cancelled {
  color: var(--pd-danger);
}

.admin-tabs {
  display: inline-flex;
  width: fit-content;
  max-width: 100%;
  padding: var(--pd-space-1);
  border: 1px solid var(--pd-border);
  border-radius: var(--pd-radius);
  background: var(--pd-surface-sunken);
}

.admin-tabs button {
  min-width: 8rem;
  border-color: transparent;
  background: transparent;
  color: var(--pd-text-muted);
}

.admin-tabs .admin-tab--active {
  border-color: var(--pd-border-accent);
  background: var(--pd-accent-soft);
  color: var(--pd-accent);
}

.workflow-heading {
  align-items: end;
}

.workflow-heading > .pd-muted {
  max-width: 30rem;
  margin: 0;
  text-align: right;
}

.setup-step {
  display: grid;
  gap: var(--pd-space-3);
}

.step-heading {
  display: flex;
  align-items: center;
  gap: var(--pd-space-3);
}

.step-number {
  display: grid;
  width: 2.5rem;
  height: 2.5rem;
  flex: 0 0 auto;
  place-items: center;
  border: 1px solid var(--pd-border-accent);
  border-radius: var(--pd-radius-lg);
  background: var(--pd-accent-soft);
  color: var(--pd-accent);
  font-weight: 850;
}

.floor-list,
.players {
  display: flex;
  flex-wrap: wrap;
  gap: var(--pd-space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.floor-chip,
.players li {
  display: inline-flex;
  min-width: 0;
  align-items: center;
  gap: var(--pd-space-2);
  padding: var(--pd-space-1) var(--pd-space-2);
  border: 1px solid var(--pd-border);
  border-radius: var(--pd-radius-sm);
  background: var(--pd-surface-sunken);
}

.player-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.count {
  color: var(--pd-text-muted);
  font-size: 0.88em;
}

.player-create {
  grid-template-columns: minmax(0, 1fr) 9rem auto;
}

.remove-button {
  width: 2.75rem;
  min-width: 2.75rem;
  min-height: 2.75rem;
  padding: var(--pd-space-1);
  border: 0;
  background: transparent;
  color: var(--pd-text-muted);
  font-size: 1rem;
}

.remove-button:hover:not(:disabled) {
  background: var(--pd-danger-soft);
  color: var(--pd-danger);
}

.phase-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr));
  gap: var(--pd-space-3);
}

.phase-actions {
  display: flex;
  justify-content: flex-end;
}

.stage-progress-list {
  display: grid;
  gap: var(--pd-space-3);
}

.completed-summary p,
.progress-card p,
.status-panel p {
  margin: 0;
}

.empty-stages,
.empty-workbench,
.operations-empty {
  min-height: 8rem;
  justify-content: center;
}

.tournament-workspace {
  gap: var(--pd-space-6);
}

.completed-summary {
  border-color: var(--pd-success);
  background: var(--pd-success-soft);
}

.completed-summary strong {
  color: var(--pd-success);
  font-variant-numeric: tabular-nums;
}

.cancelled-summary {
  border-color: var(--pd-danger);
  background: var(--pd-danger-soft);
}

.confirm-modal {
  display: grid;
  gap: var(--pd-space-3);
}

.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--pd-space-2);
  margin-top: var(--pd-space-2);
}

.operations-surface {
  width: min(100%, 90rem);
  margin: 0 auto;
}

.ready-count {
  border-color: var(--pd-border-accent);
  background: var(--pd-accent-soft);
  color: var(--pd-accent);
}

.ready-match-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr));
  gap: var(--pd-space-4);
}

.ready-match {
  display: grid;
  min-height: 17rem;
  align-content: space-between;
  gap: var(--pd-space-3);
  border-color: var(--pd-border-accent);
  background: var(--pd-surface-gradient);
}

.ready-match-meta {
  display: flex;
  justify-content: space-between;
  gap: var(--pd-space-2);
  color: var(--pd-text-muted);
  font-size: 0.76rem;
  font-weight: 750;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}

.ready-matchup {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  align-items: center;
  gap: var(--pd-space-2);
}

.ready-matchup strong {
  overflow: hidden;
  font-size: clamp(1.25rem, 2vw, 1.8rem);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ready-matchup strong:last-child {
  text-align: right;
}

.ready-matchup span {
  color: var(--pd-accent);
  font-size: 0.78rem;
  font-weight: 850;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.floor-select {
  justify-content: space-between;
  padding-top: var(--pd-space-2);
  border-top: 1px solid var(--pd-border);
  font-weight: 750;
}

.floor-select select {
  min-width: 9rem;
}

.secondary-status {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--pd-space-4);
}

.status-panel {
  min-width: 0;
  gap: var(--pd-space-3);
}

.live-match-list {
  display: grid;
}

.live-match-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: var(--pd-space-3);
  padding: var(--pd-space-2) 0;
  border-top: 1px solid var(--pd-border);
}

.live-match-row span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.live-match-row strong {
  color: var(--pd-accent);
  font-variant-numeric: tabular-nums;
}

.live-match-row small {
  color: var(--pd-text-muted);
}

.queue-counts {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: var(--pd-space-2);
}

.queue-counts div {
  display: grid;
  gap: var(--pd-space-1);
  padding: var(--pd-space-2);
  border: 1px solid var(--pd-border);
  border-radius: var(--pd-radius-sm);
  background: var(--pd-surface-sunken);
}

.queue-counts strong {
  color: var(--pd-accent);
  font-size: 1.35rem;
  font-variant-numeric: tabular-nums;
}

.queue-counts span {
  color: var(--pd-text-muted);
  font-size: 0.7rem;
  font-weight: 750;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.stage-progress {
  width: min(100%, 90rem);
  margin: 0 auto;
}

.stage-progress-list {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
}

.progress-card {
  min-width: 0;
  gap: var(--pd-space-3);
}

.progress-card-heading {
  align-items: start;
}

.progress-card-heading > span {
  color: var(--pd-accent);
  font-size: 0.84rem;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

.progress-track {
  height: 0.5rem;
  overflow: hidden;
  border-radius: var(--pd-radius-lg);
  background: var(--pd-surface-sunken);
}

.progress-track span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--pd-accent);
}

.empty-workbench {
  gap: var(--pd-space-2);
}

@media (min-width: 75rem) {
  .admin-shell {
    grid-template-columns: minmax(18rem, 24rem) minmax(0, 1fr);
  }

  .tournament-rail {
    position: sticky;
    top: calc(4.5rem + var(--pd-space-4));
    max-height: calc(100vh - 6.5rem);
    overflow-y: auto;
  }
}

@media (max-width: 74.99rem) {
  .tournament-list {
    display: flex;
    overflow-x: auto;
    padding-bottom: var(--pd-space-1);
  }

  .tournament-list button {
    width: auto;
    flex: 0 0 auto;
  }
}

@media (max-width: 40rem) {
  .workbench-heading,
  .workflow-heading,
  .operations-heading,
  .completed-summary {
    align-items: flex-start;
    flex-direction: column;
  }

  .workflow-heading > .pd-muted {
    text-align: left;
  }

  .secondary-status {
    grid-template-columns: 1fr;
  }

  .player-create {
    grid-template-columns: minmax(0, 1fr) 7rem;
  }

  .player-create input:first-child {
    grid-column: 1 / -1;
  }

  .admin-tabs {
    width: 100%;
  }

  .admin-tabs button {
    flex: 1;
    min-width: 0;
  }

  .ready-match {
    min-height: 15rem;
  }

  .live-match-row {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  .live-match-row small {
    grid-column: 1 / -1;
  }
}
</style>
