// Drizzle table definitions are the source of truth for generated migrations.
import { blob, index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import type {
  BracketSlot,
  MatchStatus,
  OutMode,
  ParticipantAvatar,
  StageType,
  StartScore,
  TournamentStatus,
} from '@pipod/shared'

export const tournaments = sqliteTable('tournaments', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  status: text('status').$type<TournamentStatus>().notNull().default('setup'),
  autoAssign: integer('auto_assign', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
})

export const participants = sqliteTable(
  'participants',
  {
    id: text('id').primaryKey(),
    tournamentId: text('tournament_id').notNull(),
    name: text('name').notNull(),
    seed: integer('seed'),
    // One JSON value rather than a column per kind, so a participant can never hold both.
    avatar: text('avatar', { mode: 'json' }).$type<ParticipantAvatar>(),
  },
  (table) => [index('idx_participants_tournament').on(table.tournamentId)],
)

// Photo bytes live apart from `participants`, so listing participants for every
// snapshot never drags images along. The schema's first foreign key: a photo goes with
// its participant, whichever path deletes them.
export const participantPhotos = sqliteTable('participant_photos', {
  participantId: text('participant_id')
    .primaryKey()
    .references(() => participants.id, { onDelete: 'cascade' }),
  data: blob('data', { mode: 'buffer' }).notNull(),
})

export const floors = sqliteTable(
  'floors',
  {
    id: text('id').primaryKey(),
    tournamentId: text('tournament_id').notNull(),
    name: text('name').notNull(),
  },
  (table) => [index('idx_floors_tournament').on(table.tournamentId)],
)

/** One durable board state per physical floor. Snapshot JSON is validated at the socket boundary. */
export const floorSessions = sqliteTable(
  'floor_sessions',
  {
    floorId: text('floor_id').primaryKey(),
    tournamentId: text('tournament_id').notNull(),
    matchId: text('match_id'),
    snapshot: text('snapshot'),
    revision: integer('revision').notNull().default(0),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_floor_sessions_tournament').on(table.tournamentId),
    index('idx_floor_sessions_match').on(table.matchId),
  ],
)

export const stages = sqliteTable(
  'stages',
  {
    id: text('id').primaryKey(),
    tournamentId: text('tournament_id').notNull(),
    type: text('type').$type<StageType>().notNull(),
    bestOf: integer('best_of').notNull(),
    startScore: integer('start_score').$type<StartScore>().notNull(),
    outMode: text('out_mode').$type<OutMode>().notNull(),
    groupCount: integer('group_count'),
    qualifiersPerGroup: integer('qualifiers_per_group'),
    semifinalBestOf: integer('semifinal_best_of'),
    finalBestOf: integer('final_best_of'),
  },
  // A tournament has at most one phase of each type.
  (table) => [uniqueIndex('uq_stages_tournament_type').on(table.tournamentId, table.type)],
)

export const groups = sqliteTable('groups', {
  id: text('id').primaryKey(),
  stageId: text('stage_id').notNull(),
  name: text('name').notNull(),
})

export const groupMembers = sqliteTable('group_members', {
  groupId: text('group_id').notNull(),
  participantId: text('participant_id').notNull(),
})

export const matches = sqliteTable(
  'matches',
  {
    id: text('id').primaryKey(),
    tournamentId: text('tournament_id').notNull(),
    stageId: text('stage_id').notNull(),
    groupId: text('group_id'),
    round: integer('round').notNull(),
    slot: integer('slot').notNull(),
    participantAId: text('participant_a_id'),
    participantBId: text('participant_b_id'),
    bestOf: integer('best_of').notNull(),
    startScore: integer('start_score').notNull(),
    outMode: text('out_mode').$type<OutMode>().notNull(),
    floorId: text('floor_id'),
    queueOrder: integer('queue_order').notNull().default(0),
    status: text('status').$type<MatchStatus>().notNull().default('pending'),
    legsA: integer('legs_a').notNull().default(0),
    legsB: integer('legs_b').notNull().default(0),
    winnerId: text('winner_id'),
    nextMatchId: text('next_match_id'),
    nextSlot: text('next_slot').$type<BracketSlot>(),
    loserNextMatchId: text('loser_next_match_id'),
    loserNextSlot: text('loser_next_slot').$type<BracketSlot>(),
  },
  (table) => [
    index('idx_matches_tournament').on(table.tournamentId),
    index('idx_matches_stage').on(table.stageId),
    index('idx_matches_floor').on(table.floorId),
  ],
)

export const legs = sqliteTable(
  'legs',
  {
    id: text('id').primaryKey(),
    matchId: text('match_id').notNull(),
    index: integer('index').notNull(),
    startScore: integer('start_score').notNull(),
    outMode: text('out_mode').$type<OutMode>().notNull(),
    winnerId: text('winner_id'),
  },
  // A leg number belongs to exactly one result — the backstop for retried reports.
  (table) => [
    index('idx_legs_match').on(table.matchId),
    uniqueIndex('uq_legs_match_index').on(table.matchId, table.index),
  ],
)

export const throws = sqliteTable(
  'throws',
  {
    id: text('id').primaryKey(),
    legId: text('leg_id').notNull(),
    participantId: text('participant_id').notNull(),
    dartIndex: integer('dart_index').notNull(),
    base: integer('base').notNull(),
    multiplier: integer('multiplier').notNull(),
    points: integer('points').notNull(),
  },
  (table) => [index('idx_throws_leg').on(table.legId)],
)
