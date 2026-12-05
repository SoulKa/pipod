// Socket wiring for floor registration, durable board snapshots, and leg results.
import type { Socket } from 'socket.io'
import type {
  BoardGameSnapshot,
  BoardSnapshotResponse,
  ClientToServerEvents,
  Floor,
  Match,
  Seat,
  MatchSeats,
  SeatPlayer,
  ServerToClientEvents,
  SocketData,
  TournamentOver,
} from '@pipod/shared'
import { boardSnapshotPayloadSchema, isOpenTournament } from '@pipod/shared'
import { log, subscribeToLogs } from '../logger'
import { repo } from '../repo'
import { dispatchMatch, reportLeg } from '../services/matches'
import { maybeAutoAssign } from '../services/scheduler'
import { advancePhases, tournamentChampion } from '../services/tournaments'
import {
  clearFloorSession,
  ensureFloorSession,
  getFloorSession,
  initializeFloorSession,
  saveFloorSnapshot,
} from '../services/floorSessions'
import {
  broadcastLive,
  broadcastMatch,
  broadcastSnapshot,
  buildSnapshot,
  floorRoomFor,
  roomFor,
  setIo,
  TOURNAMENT_LIST_ROOM,
  type IoServer,
} from './hub'
import { createMatchSnapshot, deriveLiveMatchState } from './live'

type BoardSocket = Socket<ClientToServerEvents, ServerToClientEvents, never, SocketData>

let ioServer: IoServer | null = null

/** Room of clients watching the server log (the console's log terminal). */
const LOG_ROOM = 'logs'

/** Wire up all socket handlers. Returns a teardown for the log forwarding subscription. */
export function setupRealtime(io: IoServer): () => void {
  ioServer = io
  setIo(io)

  const stopLogForwarding = forwardLogsTo(io)

  io.on('connection', (socket: BoardSocket) => {
    log.debug({ socket: socket.id }, 'client connected')

    socket.on('logs:subscribe', () => {
      socket.join(LOG_ROOM)
    })

    socket.on('logs:unsubscribe', () => {
      socket.leave(LOG_ROOM)
    })

    socket.on('disconnect', (reason) => {
      const { boardId, floorId, tournamentId } = socket.data
      if (!boardId) {
        log.debug({ socket: socket.id, reason }, 'client disconnected')
        return
      }
      const floor = floorId ? repo.getFloor(floorId) : undefined
      // A board dropping off mid-tournament is the thing an operator needs to see:
      // that floor stops receiving matches until it comes back.
      log.warn(
        { board: boardId, floor: floor?.name ?? floorId, tournament: tournamentId, reason },
        'board disconnected',
      )
    })

    socket.on('board:register', ({ boardId, tournamentId, floorId }, reply) => {
      const checked = checkRegistration(io, socket, tournamentId, floorId)
      if ('refusal' in checked) {
        log.warn(
          { board: boardId, floor: checked.floor?.name ?? floorId, tournament: tournamentId },
          `board registration rejected: ${checked.refusal}`,
        )
        // A board that was offline for the final still gets to see who won.
        const over = tournamentOver(tournamentId)
        if (over) socket.emit('tournament:over', over)
        // Boards that predate the acknowledgement only ever saw the error message.
        if (typeof reply === 'function') reply({ ok: false, message: checked.refusal })
        else socket.emit('error:message', checked.refusal)
        return
      }
      const { floor, room: nextFloorRoom } = checked
      if (socket.data.tournamentId && socket.data.floorId) {
        socket.leave(floorRoomFor(socket.data.tournamentId, socket.data.floorId))
      }
      socket.data.boardId = boardId
      socket.data.tournamentId = tournamentId
      socket.data.floorId = floorId
      socket.join(roomFor(tournamentId))
      socket.join(nextFloorRoom)
      // Acknowledged before the session and any assignment, so the board has left its
      // floor picker by the time they arrive.
      if (typeof reply === 'function') reply({ ok: true })
      const session = ensureFloorSession(floor)
      const live = repo
        .listMatches(tournamentId)
        .find((match) => match.floorId === floorId && match.status === 'live')
      log.info(
        {
          board: boardId,
          floor: floor.name,
          tournament: tournamentId,
          // A resuming board picks its interrupted leg back up from the stored session.
          resuming: !!(live && session.matchId === live.id && session.snapshot),
        },
        'board registered',
      )
      if (live && session.matchId === live.id && session.snapshot) {
        socket.emit('board:session', toBoardSession(session))
        socket.emit('match:assigned', { match: live, participants: participantsFor(live) })
        const state = deriveLiveMatchState(session.snapshot)
        if (state) broadcastLive(tournamentId, state)
      } else {
        socket.emit('board:session', toBoardSession(session))
        maybeAutoAssign(tournamentId)
        dispatchQueuedFloorMatch(floorId)
      }
    })

    socket.on('tournaments:subscribe', () => {
      socket.join(TOURNAMENT_LIST_ROOM)
      socket.emit('tournaments:list', repo.listTournaments())
    })

    socket.on('tournament:subscribe', ({ tournamentId }) => {
      socket.data.tournamentId = tournamentId
      socket.join(roomFor(tournamentId))
      const snapshot = buildSnapshot(tournamentId)
      if (snapshot) socket.emit('tournament:state', snapshot)
      // Live scores are otherwise only pushed as they change; the console needs them up
      // front, e.g. to know which dispatched match has not started yet and can be moved.
      for (const match of snapshot?.matches ?? []) {
        if (match.status !== 'live' || !match.floorId) continue
        const session = getFloorSession(match.floorId)
        const state = session?.matchId === match.id && session.snapshot
        const live = state ? deriveLiveMatchState(state) : null
        if (live) socket.emit('match:live', live)
      }
      log.debug({ socket: socket.id, tournament: tournamentId }, 'client subscribed to tournament')
    })

    socket.on('board:snapshot', (payload, reply) => {
      let response: BoardSnapshotResponse
      try {
        response = storeBoardSnapshot(socket, payload)
      } catch (err) {
        log.error(
          { board: socket.data.boardId, floor: socket.data.floorId, reason: errorText(err) },
          'board snapshot failed',
        )
        // The details stay in the log: the board shows this message to the players.
        reply({ ok: false, message: 'snapshot could not be stored' })
        return
      }
      // The reply carries the stored session; the board needs no `board:session` for it.
      reply(response)
      const state = response.ok && response.session.snapshot
      const live = state ? deriveLiveMatchState(state) : null
      // A stored snapshot means a registered floor, so the tournament is known.
      if (live) broadcastLive(socket.data.tournamentId!, live)
    })

    socket.on('match:legResult', ({ matchId, legIndex, winnerId }, reply) => {
      try {
        const assignedMatch = repo.getMatch(matchId)
        if (!assignedMatch || !canControlMatch(socket, assignedMatch)) {
          reply?.({ ok: false, message: 'this board is not assigned to the match' })
          return
        }
        const { match, changed } = reportLeg(matchId, legIndex, winnerId)
        for (const m of changed) broadcastMatch(m)

        const floor = match.floorId ? repo.getFloor(match.floorId) : undefined
        if (floor) {
          if (match.status === 'completed') {
            const session = clearFloorSession(floor)
            io.to(floorRoomFor(match.tournamentId, floor.id)).emit(
              'board:session',
              toBoardSession(session),
            )
          } else {
            // Read the outgoing session before it is replaced: it holds the starter the
            // board picked for this match, which the next leg alternates from.
            const starter = getFloorSession(floor.id)?.snapshot?.tournament?.firstLegStarter ?? null
            const nextLeg = createAssignmentSnapshot(match, starter)
            const session = initializeFloorSession(floor, match, nextLeg)
            io.to(floorRoomFor(match.tournamentId, floor.id)).emit(
              'board:session',
              toBoardSession(session),
            )
            const state = deriveLiveMatchState(nextLeg)
            if (state) broadcastLive(match.tournamentId, state)
          }
        }
        if (match.status === 'completed') {
          advancePhases(match.tournamentId)
          maybeAutoAssign(match.tournamentId)
          dispatchReadyFloors(match.tournamentId)
          // Before the ack: the reporting board then leaves its match for the winner
          // screen rather than for the floor picker of a tournament that is over.
          announceTournamentOver(match.tournamentId)
        }
        broadcastSnapshot(match.tournamentId)
        reply?.({ ok: true, match })
      } catch (err) {
        log.warn(
          { match: matchId, leg: legIndex, board: socket.data.boardId, reason: errorText(err) },
          'leg result rejected',
        )
        socket.emit('error:message', errorText(err))
        reply?.({ ok: false, message: errorText(err) })
      }
    })
  })

  return stopLogForwarding
}

/** Store a board's snapshot of its floor; returns the board's answer. */
function storeBoardSnapshot(socket: BoardSocket, payload: unknown): BoardSnapshotResponse {
  const parsed = boardSnapshotPayloadSchema.safeParse(payload)
  if (!parsed.success) {
    return rejectSnapshot(socket, 'invalid board snapshot')
  }
  const floor = registeredFloor(socket)
  if (!floor) {
    return rejectSnapshot(socket, 'register a floor before saving a snapshot')
  }

  const current = getFloorSession(floor.id) ?? ensureFloorSession(floor)
  const matchId = authorizeSnapshot(socket, floor.id, parsed.data.snapshot, current.matchId)
  if (matchId === undefined) {
    log.warn(
      { floor: floor.name, board: socket.data.boardId, match: current.matchId },
      'board snapshot rejected: not authorized for this match',
    )
    return { ok: false, message: 'snapshot is not authorized' }
  }

  const saved = saveFloorSnapshot(
    floor,
    parsed.data.snapshot,
    matchId,
    parsed.data.expectedRevision,
  )
  if (!saved) {
    const latest = getFloorSession(floor.id)
    // Two boards (or a reconnected one) racing on the same floor — the board reloads
    // the returned session, but the operator should know it happened.
    log.warn(
      {
        floor: floor.name,
        board: socket.data.boardId,
        expected: parsed.data.expectedRevision,
        current: latest?.revision,
      },
      'board snapshot rejected: revision conflict',
    )
    return {
      ok: false,
      message: 'snapshot revision conflict',
      ...(latest ? { session: toBoardSession(latest) } : {}),
    }
  }

  return { ok: true, session: toBoardSession(saved) }
}

/**
 * Stream log records to everyone in the log room. Nothing is buffered — a console sees
 * what the server logs while it is watching, and nothing from before that.
 */
function forwardLogsTo(io: IoServer): () => void {
  let seq = 0
  return subscribeToLogs((record) => {
    // Skip the payload work (and the socket.io fan-out) while nobody is watching.
    if (!io.sockets.adapter.rooms.get(LOG_ROOM)?.size) return
    io.to(LOG_ROOM).emit('log:line', { seq: ++seq, ...record })
  })
}

/** Dispatch a match immediately when its assigned floor has a connected board. */
export function dispatchFloorMatch(match: Match): Match | null {
  if (!ioServer || !match.floorId) return null
  const room = floorRoomFor(match.tournamentId, match.floorId)
  if ((ioServer.sockets.adapter.rooms.get(room)?.size ?? 0) !== 1) return null
  // Everything the board needs is gathered before the match goes live: a match marked
  // live without a board would hold its floor as busy for good.
  const floor = repo.getFloor(match.floorId)
  if (!floor) return null
  const participants = participantsFor(match)
  const liveMatch = dispatchMatch(match.id, floor.id)
  const snapshot = createMatchSnapshot(liveMatch, participants)
  const session = initializeFloorSession(floor, liveMatch, snapshot)
  // Session first: a board starts its leg as soon as it is assigned and stamps that
  // first upload with the revision it knows, so it has to hold the new one by then.
  ioServer.to(room).emit('board:session', toBoardSession(session))
  ioServer.to(room).emit('match:assigned', { match: liveMatch, participants })
  const state = deriveLiveMatchState(snapshot)
  if (state) broadcastLive(liveMatch.tournamentId, state)
  broadcastMatch(liveMatch)
  broadcastSnapshot(liveMatch.tournamentId)
  log.info(
    {
      match: liveMatch.id,
      floor: floor.name,
      players: participants.map((p) => p.name).join(' vs '),
      bestOf: liveMatch.bestOf,
    },
    'match started on floor',
  )
  return liveMatch
}

/**
 * Tell a floor's board its dispatched match was taken back (see `assignMatchFloor`),
 * hand it the cleared session, and start the floor's next queued match.
 */
export function recallFloorMatch(match: Match, floorId: string): void {
  if (ioServer) {
    const room = floorRoomFor(match.tournamentId, floorId)
    ioServer.to(room).emit('match:withdrawn', { matchId: match.id })
    const session = getFloorSession(floorId)
    if (session) ioServer.to(room).emit('board:session', toBoardSession(session))
  }
  dispatchQueuedFloorMatch(floorId)
}

/** Floors of a tournament with a board connected right now. */
export function occupiedFloorIds(tournamentId: string): string[] {
  const rooms = ioServer?.sockets.adapter.rooms
  if (!rooms) return []
  return repo
    .listFloors(tournamentId)
    .filter((floor) => rooms.get(floorRoomFor(tournamentId, floor.id))?.size)
    .map((floor) => floor.id)
}

/** The winner announcement, or null while the tournament is not completed. */
function tournamentOver(tournamentId: string): TournamentOver | null {
  if (repo.getTournament(tournamentId)?.status !== 'completed') return null
  const champion = tournamentChampion(tournamentId)
  return {
    tournamentId,
    champion: champion && { id: champion.id, name: champion.name, avatar: champion.avatar },
  }
}

/** Show every board of a completed tournament its winner. No-op while it is still open. */
export function announceTournamentOver(tournamentId: string): void {
  const over = tournamentOver(tournamentId)
  if (!over || !ioServer) return
  ioServer.to(roomFor(tournamentId)).emit('tournament:over', over)
  log.info({ tournament: tournamentId, champion: over.champion?.name }, 'tournament over')
}

/** Dispatch a floor's next ready match (queue order), unless a match is already live on it. */
export function dispatchQueuedFloorMatch(floorId: string): void {
  const queue = repo.listFloorQueue(floorId)
  if (queue.some((match) => match.status === 'live')) return // floor is busy playing
  const next = queue.find((match) => match.status === 'ready')
  if (next) dispatchFloorMatch(next)
}

/** Fill every idle, connected floor in a tournament with its next ready match. */
export function dispatchReadyFloors(tournamentId: string): void {
  for (const floor of repo.listFloors(tournamentId)) dispatchQueuedFloorMatch(floor.id)
}

/** The match's two players in seat order; throws for a match a board can't be handed. */
function participantsFor(match: Match): MatchSeats {
  const byId = new Map(repo.listParticipants(match.tournamentId).map((p) => [p.id, p]))
  const seat = (id: string | null): SeatPlayer => {
    const participant = id ? byId.get(id) : undefined
    if (!participant) throw new Error(`match ${match.id} is missing a player`)
    return { id: participant.id, name: participant.name, avatar: participant.avatar }
  }
  return [seat(match.participantAId), seat(match.participantBId)]
}

function createAssignmentSnapshot(match: Match, firstLegStarter: Seat | null): BoardGameSnapshot {
  return createMatchSnapshot(match, participantsFor(match), firstLegStarter)
}

function toBoardSession(session: { snapshot: BoardGameSnapshot | null; revision: number }): {
  snapshot: BoardGameSnapshot | null
  revision: number
} {
  return { snapshot: session.snapshot, revision: session.revision }
}

/**
 * The floor (and its room) a board may register on, or why it may not — the reason is
 * sent to the board. A refusal carries the floor when it is one of this tournament's, so
 * the log can name it.
 */
function checkRegistration(
  io: IoServer,
  socket: BoardSocket,
  tournamentId: string,
  floorId: string,
): { floor: Floor; room: string } | { refusal: string; floor?: Floor } {
  const floor = repo.getFloor(floorId)
  if (!floor || floor.tournamentId !== tournamentId) {
    return { refusal: 'selected floor does not belong to this tournament' }
  }
  const tournament = repo.getTournament(tournamentId)
  if (!tournament || !isOpenTournament(tournament.status)) {
    return { refusal: 'this tournament is over', floor }
  }
  const room = floorRoomFor(tournamentId, floorId)
  const occupants = io.sockets.adapter.rooms.get(room)
  if (occupants && !(occupants.size === 1 && socket.rooms.has(room))) {
    return { refusal: 'another board is already connected to this floor', floor }
  }
  return { floor, room }
}

function registeredFloor(socket: BoardSocket) {
  if (!socket.data.floorId || !socket.data.tournamentId) return undefined
  const floor = repo.getFloor(socket.data.floorId)
  return floor?.tournamentId === socket.data.tournamentId ? floor : undefined
}

/**
 * Tournament snapshots may only update the active match assigned to this exact floor.
 * A null tournament field is valid for a board's local calculator, but cannot erase a
 * live match session.
 */
function authorizeSnapshot(
  socket: BoardSocket,
  floorId: string,
  snapshot: BoardGameSnapshot,
  currentMatchId: string | null,
): string | null | undefined {
  const tournament = snapshot.tournament
  if (!tournament) {
    if (currentMatchId) {
      const current = repo.getMatch(currentMatchId)
      if (current?.status === 'live') {
        socket.emit('error:message', 'an active match requires a tournament snapshot')
        return undefined
      }
    }
    return null
  }

  const match = repo.getMatch(tournament.activeMatchId)
  if (!match || !canControlMatch(socket, match) || match.floorId !== floorId) return undefined
  const participantIds = [match.participantAId, match.participantBId]
  if (
    participantIds.some((id) => !id) ||
    participantIds[0] !== tournament.participantIds[0] ||
    participantIds[1] !== tournament.participantIds[1] ||
    snapshot.phase !== 'playing' ||
    snapshot.players.length !== participantIds.length ||
    tournament.legIndex !== match.legsA + match.legsB ||
    tournament.legsA !== match.legsA ||
    tournament.legsB !== match.legsB
  ) {
    socket.emit('error:message', 'snapshot does not match the assigned match')
    return undefined
  }
  return match.id
}

function rejectSnapshot(socket: BoardSocket, message: string): BoardSnapshotResponse {
  log.warn(
    { board: socket.data.boardId, floor: socket.data.floorId, reason: message },
    'board snapshot rejected',
  )
  socket.emit('error:message', message)
  return { ok: false, message }
}

function canControlMatch(socket: BoardSocket, match: Match | undefined): boolean {
  if (
    !match ||
    match.status !== 'live' ||
    !match.floorId ||
    match.tournamentId !== socket.data.tournamentId ||
    match.floorId !== socket.data.floorId
  ) {
    socket.emit('error:message', 'this board is not assigned to the match')
    return false
  }
  return true
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : 'unexpected error'
}
