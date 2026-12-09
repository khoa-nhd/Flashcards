/**
 * The app's database interface, served by the real PostgreSQL test database
 * instead of a hosted project. Every statement runs as the given user, under
 * Row Level Security, against the migrations exactly as written.
 *
 * It stands in for the one file that needs a hosted project
 * (server/supabase/supabase-database.ts), performing the same reads and
 * calling the same database functions, so everything above that file — the
 * repository, the services, the HTTP API, the import — is tested for real.
 */
import { z } from 'zod';
import {
  DatabaseError,
  EXAMPLE_COLUMNS,
  FOREIGN_KEY_VIOLATION,
  LATEST_SCHEMA_VERSION,
  RELATION_COLUMNS,
  UNIQUE_VIOLATION,
  collectionItemRowSchema,
  collectionRowSchema,
  exampleRowSchema,
  relationRowSchema,
  reviewLogColumns,
  reviewLogRowSchema,
  cardColumns,
  cardStatRowSchema,
  confidenceStatRowSchema,
  dailyStatRowSchema,
  cardRowSchema,
  fsrsReviewRowSchema,
  fsrsUndoRowSchema,
  studyDayCountsRowSchema,
  gameAnswerRowSchema,
  gameBadgeRowSchema,
  COMPETITION_FUNCTIONS,
  gameEventRowSchema,
  notificationSettingsFromRow,
  notificationSettingsToRow,
  gameCommitRowSchema,
  gameFreezeRowSchema,
  gameLedgerRowSchema,
  gameMetricsRowSchema,
  gameQuestRowSchema,
  gameRewardRowSchema,
  gameStateRowSchema,
  practiceEvent,
  practiceOutcomeSchema,
  practiceStatRowSchema,
  reviewWriteResultSchema,
  sessionSummaryRowSchema,
  settingsColumns,
  settingsFromRow,
  toDatabaseError,
  undoResultSchema,
  weakWordDayRowSchema,
  type CardRow,
  type SettingsRow,
  type VocabularyDatabase,
  type AiConversationRow,
  type AiMessageRow,
  type RateLimitCheckRow,
  type VocabularyAnalysisRow,
} from '../../server/supabase/supabase-database.js';
import { isSchedulerId } from '../../shared/scheduler/active.js';
import type { Row, Session, TestDatabase } from './test-database.js';

/** Rows are read as JSON, which gives dates and timestamps the same text form the hosted API returns. */
const cardsQuery = (columns: string, where: string, order: string) =>
  `select to_jsonb(c) as card from (select ${columns} from public.vocabulary_cards where ${where} order by ${order}) c`;

export function createPgVocabularyDatabase(
  db: TestDatabase,
  userId: string,
  /** What the database has, as the real gateway is told; decides which columns are read. */
  schemaVersion: number = LATEST_SCHEMA_VERSION,
): VocabularyDatabase {
  const columns = cardColumns(schemaVersion);
  const run = async <T>(work: (session: Session) => Promise<T>): Promise<T> => {
    try {
      return await db.as(userId, work);
    } catch (error) {
      if (error instanceof DatabaseError) throw error;
      throw toDatabaseError({ code: (error as { code?: string }).code });
    }
  };

  /** Runs a statement that the database may refuse with `code`; answers `null` for that refusal and nothing else. */
  const attempt = async (code: string, work: (session: Session) => Promise<Row[]>): Promise<Row[] | null> => {
    try {
      return await db.as(userId, work);
    } catch (error) {
      const failure = error as { code?: string };
      if (failure.code === code) return null;
      throw error instanceof DatabaseError ? error : toDatabaseError({ code: failure.code });
    }
  };

  const cards = async (where: string, order: string, params: unknown[] = []): Promise<CardRow[]> => {
    const rows = await run((session) => session.query<{ card: unknown }>(cardsQuery(columns, where, order), params));
    return z.array(cardRowSchema).parse(rows.map((row) => row.card));
  };

  const database: VocabularyDatabase = {
    listCards: () => cards('deleted_at is null', 'created_at, id'),

    listTrashedCards: () => cards('deleted_at is not null', 'deleted_at desc, id'),

    listDueCards: (today, retiredAt) =>
      cards(
        'deleted_at is null and mastery < $2 and (review_date is null or review_date <= $1::date)',
        'review_date asc nulls last, created_at, id',
        [today, retiredAt],
      ),

    async getCard(id) {
      return (await cards('id = $1::uuid', 'id', [id]))[0] ?? null;
    },

    findCardsByWordKey: (wordKey) => cards('deleted_at is null and word_key = $1', 'created_at, id', [wordKey]),

    async findCardByRequestId(requestId) {
      const found = await run((session) =>
        session.query<{ id: string }>('select id from public.vocabulary where request_id = $1::uuid', [requestId]),
      );
      return found[0] === undefined ? null : database.getCard(found[0].id);
    },

    async listImported(source) {
      const rows = await run((session) =>
        session.query<{ id: string; external_id: string }>(
          'select id, external_id from public.vocabulary where external_source = $1 order by id',
          [source],
        ),
      );
      return rows.map((row) => ({ id: row.id, externalId: row.external_id }));
    },

    async countCards(options = {}) {
      const rows = await run((session) =>
        session.query<{ count: number }>(
          `select count(*)::int as count from public.vocabulary_cards
            where deleted_at is null and ($1::int is null or mastery < $1::int)`,
          [options.masteryBelow ?? null],
        ),
      );
      return rows[0]?.count ?? 0;
    },

    async createCard(card) {
      const rows = await run((session) =>
        session.query<{ id: string; created: boolean }>(
          `select * from public.create_vocabulary(
             p_word => $1, p_word_key => $2, p_mastery => $3::smallint, p_meaning => $4, p_definition => $5,
             p_example => $6, p_date_added => $7::date, p_review_date => $8::date, p_request_id => $9::uuid,
             p_external_source => $10, p_external_id => $11, p_created_at => $12::timestamptz)`,
          [
            card.word,
            card.wordKey,
            card.mastery,
            card.meaning,
            card.definition,
            card.example,
            card.dateAdded,
            card.reviewDate,
            card.requestId,
            card.external?.source ?? null,
            card.external?.id ?? null,
            card.external?.createdAt ?? null,
          ],
        ),
      );
      if (rows[0] === undefined) throw new DatabaseError('unavailable', 'The database did not confirm the new word.');
      return rows[0];
    },

    async updateCard(id, patch) {
      const rows = await run((session) =>
        session.query<{ updated: boolean }>('select public.update_vocabulary($1::uuid, $2::jsonb) as updated', [
          id,
          JSON.stringify(patch),
        ]),
      );
      return rows[0]?.updated === true;
    },

    async setCardTrashed(id, trashed) {
      const rows = await run((session) =>
        session.query<Row>(
          `update public.vocabulary
              set deleted_at = case when $2::boolean then now() else null end
            where id = $1::uuid and (deleted_at is null) = $2::boolean
          returning id`,
          [id, trashed],
        ),
      );
      return rows.length > 0;
    },

    async applyReview(args) {
      const rows = await run((session) =>
        session.query<Row>(
          `select outcome, mastery, review_date::text as review_date
             from public.apply_review(
               p_vocabulary_id => $1::uuid, p_request_id => $2::uuid, p_action => $3,
               p_expected_mastery => $4::smallint, p_expected_review_date => $5::date,
               p_new_mastery => $6::smallint, p_new_review_date => $7::date,
               p_reviewed_on => $8::date, p_duration_ms => $9::integer)`,
          [
            args.id,
            args.requestId,
            args.action,
            args.expectedMastery,
            args.expectedReviewDate,
            args.newMastery,
            args.newReviewDate,
            args.reviewedOn,
            args.durationMs,
          ],
        ),
      );
      return reviewWriteResultSchema.parse(rows[0]);
    },

    async findReviewByRequestId(requestId) {
      const rows = await run((session) =>
        session.query<{ mastery_after: number; review_date_after: string | null }>(
          `select mastery_after, review_date_after::text as review_date_after
             from public.review_logs where request_id = $1::uuid`,
          [requestId],
        ),
      );
      return rows[0] === undefined ? null : { mastery: rows[0].mastery_after, reviewDate: rows[0].review_date_after };
    },

    async schemaVersion() {
      try {
        const rows = await db.as(userId, (session) =>
          session.query<{ version: number }>('select public.app_schema_version() as version'),
        );
        return rows[0]?.version ?? 1;
      } catch (error) {
        // No such function: only the first migration has been applied.
        if ((error as { code?: string }).code === '42883') return 1;
        throw error;
      }
    },

    async recordReview(args) {
      const rows = await run((session) =>
        session.query<Row>(
          `select outcome, mastery, review_date::text as review_date from public.record_review($1::jsonb)`,
          [
            JSON.stringify({
              vocabulary_id: args.id,
              request_id: args.requestId,
              session_id: args.sessionId,
              action: args.action,
              expected_mastery: args.expectedMastery,
              expected_review_date: args.expectedReviewDate,
              new_mastery: args.newMastery,
              new_review_date: args.newReviewDate,
              reviewed_on: args.reviewedOn,
              duration_ms: args.durationMs,
              ...(args.fsrs == null ? {} : { fsrs: args.fsrs }),
              ...(args.confidence == null ? {} : { confidence: args.confidence }),
            }),
          ],
        ),
      );
      return reviewWriteResultSchema.parse(rows[0]);
    },

    async undoReview(args) {
      const rows = await run((session) =>
        session.query<Row>(
          `select outcome, vocabulary_id, mastery, review_date::text as review_date
             from public.undo_review($1::uuid, $2::uuid)`,
          [args.reviewRequestId, args.requestId],
        ),
      );
      return undoResultSchema.parse(rows[0]);
    },

    async recordFsrsReview(args) {
      const rows = await run((session) =>
        session.query<Row>(
          `select outcome, revision, due_on::text as due_on, fsrs from public.record_fsrs_review($1::jsonb)`,
          [
            JSON.stringify({
              vocabulary_id: args.id,
              request_id: args.requestId,
              session_id: args.sessionId,
              action: args.action,
              expected_revision: args.expectedRevision,
              counts_toward_schedule: args.countsTowardSchedule,
              reviewed_on: args.reviewedOn,
              duration_ms: args.durationMs,
              ...(args.reviewedAt === null ? {} : { reviewed_at: args.reviewedAt }),
              ...(args.rating === null ? {} : { rating: args.rating }),
              ...(args.version === null ? {} : { version: args.version }),
              ...(args.after === null ? {} : { after: args.after }),
              ...(args.confidence === null ? {} : { confidence: args.confidence }),
            }),
          ],
        ),
      );
      return fsrsReviewRowSchema.parse(rows[0]);
    },

    async undoFsrsReview(args) {
      const rows = await run((session) =>
        session.query<Row>(
          `select outcome, vocabulary_id, revision, due_on::text as due_on, fsrs
             from public.undo_fsrs_review($1::uuid, $2::uuid)`,
          [args.reviewRequestId, args.requestId],
        ),
      );
      return fsrsUndoRowSchema.parse(rows[0]);
    },

    async setCardsSuspended(ids, suspended) {
      const changed = await run((session) =>
        session.query<{ vocabulary_id: string }>(
          `select vocabulary_id from public.set_cards_suspended($1::uuid[], $2)`,
          [[...ids], suspended],
        ),
      );
      if (changed.length === 0) return [];
      return cards('id = any($1::uuid[])', 'id', [changed.map((row) => row.vocabulary_id)]);
    },

    async sessionSummary(sessionId) {
      const rows = await run((session) =>
        session.query<{ summary: unknown }>(
          `select to_jsonb(s) as summary from public.session_summary($1::uuid) s`,
          [sessionId],
        ),
      );
      return rows[0] === undefined ? null : sessionSummaryRowSchema.parse(rows[0].summary);
    },

    async reviewDailyStats(from, to) {
      const rows = await run((session) =>
        session.query<{ stat: unknown }>(
          'select to_jsonb(s) as stat from public.review_daily_stats($1::date, $2::date) s',
          [from, to],
        ),
      );
      return z.array(dailyStatRowSchema).parse(rows.map((row) => row.stat));
    },

    async cardReviewStats(since) {
      const rows = await run((session) =>
        session.query<{ stat: unknown }>('select to_jsonb(s) as stat from public.card_review_stats($1::date) s', [since]),
      );
      return z.array(cardStatRowSchema).parse(rows.map((row) => row.stat));
    },

    async weakWordDays() {
      const rows = await run((session) =>
        session.query<{ stat: unknown }>('select to_jsonb(s) as stat from public.weak_word_days() s'),
      );
      return z.array(weakWordDayRowSchema).parse(rows.map((row) => row.stat));
    },

    async listReviewLogs() {
      // Read as JSON, which gives dates and timestamps the same text form the hosted API returns.
      const rows = await run((session) =>
        session.query<{ log: unknown }>(
          `select to_jsonb(l) as log from (select ${reviewLogColumns(schemaVersion)} from public.review_logs
             order by reviewed_at, id) l`,
        ),
      );
      return z.array(reviewLogRowSchema).parse(rows.map((row) => row.log));
    },

    async listCollections() {
      const rows = await run((session) => session.query('select id, name from public.collections order by name_key, id'));
      return z.array(collectionRowSchema).parse(rows);
    },

    async listCollectionItems() {
      const rows = await run((session) =>
        session.query('select collection_id, vocabulary_id from public.collection_items order by collection_id, vocabulary_id'),
      );
      return z.array(collectionItemRowSchema).parse(rows);
    },

    async insertCollection(name, nameKey) {
      const rows = await attempt(UNIQUE_VIOLATION, (session) =>
        session.query('insert into public.collections (name, name_key) values ($1, $2) returning id, name', [name, nameKey]),
      );
      return rows === null ? 'duplicate' : collectionRowSchema.parse(rows[0]);
    },

    async renameCollection(id, name, nameKey) {
      const rows = await attempt(UNIQUE_VIOLATION, (session) =>
        session.query('update public.collections set name = $2, name_key = $3 where id = $1::uuid returning id, name', [
          id,
          name,
          nameKey,
        ]),
      );
      if (rows === null) return 'duplicate';
      return rows[0] === undefined ? null : collectionRowSchema.parse(rows[0]);
    },

    async deleteCollection(id) {
      const rows = await run((session) => session.query('delete from public.collections where id = $1::uuid returning id', [id]));
      return rows.length > 0;
    },

    async addCollectionItem(collectionId, vocabularyId) {
      const rows = await attempt(FOREIGN_KEY_VIOLATION, (session) =>
        session.query(
          `insert into public.collection_items (collection_id, vocabulary_id) values ($1::uuid, $2::uuid)
           on conflict (collection_id, vocabulary_id) do nothing`,
          [collectionId, vocabularyId],
        ),
      );
      return rows !== null;
    },

    async removeCollectionItem(collectionId, vocabularyId) {
      return run(async (session) => {
        const owned = await session.query('select id from public.collections where id = $1::uuid', [collectionId]);
        if (owned.length === 0) return false;
        await session.query('delete from public.collection_items where collection_id = $1::uuid and vocabulary_id = $2::uuid', [
          collectionId,
          vocabularyId,
        ]);
        return true;
      });
    },

    async listExamples() {
      const rows = await run((session) =>
        session.query(`select ${EXAMPLE_COLUMNS} from public.vocabulary_examples order by vocabulary_id, created_at, id`),
      );
      return z.array(exampleRowSchema).parse(rows);
    },

    async getExample(id) {
      const rows = await run((session) =>
        session.query(`select ${EXAMPLE_COLUMNS} from public.vocabulary_examples where id = $1::uuid`, [id]),
      );
      return rows[0] === undefined ? null : exampleRowSchema.parse(rows[0]);
    },

    async insertExample(vocabularyId, sentence, source) {
      const rows = await attempt(FOREIGN_KEY_VIOLATION, (session) =>
        session.query(
          `insert into public.vocabulary_examples (vocabulary_id, sentence, source) values ($1::uuid, $2, $3)
           returning ${EXAMPLE_COLUMNS}`,
          [vocabularyId, sentence, source],
        ),
      );
      return rows === null ? null : exampleRowSchema.parse(rows[0]);
    },

    async updateExample(id, changes) {
      const rows = await run((session) =>
        session.query(
          `update public.vocabulary_examples
              set sentence = case when $2::boolean then $3 else sentence end,
                  source = case when $4::boolean then $5 else source end
            where id = $1::uuid
          returning ${EXAMPLE_COLUMNS}`,
          [id, changes.sentence !== undefined, changes.sentence ?? null, changes.source !== undefined, changes.source ?? null],
        ),
      );
      return rows[0] === undefined ? null : exampleRowSchema.parse(rows[0]);
    },

    async setPreferredExample(id, preferred) {
      const rows = await run((session) =>
        session.query<{ done: boolean }>('select public.set_preferred_example($1::uuid, $2::boolean) as done', [id, preferred]),
      );
      return rows[0]?.done === true;
    },

    async deleteExample(id) {
      const rows = await run((session) =>
        session.query('delete from public.vocabulary_examples where id = $1::uuid returning id', [id]),
      );
      return rows.length > 0;
    },

    async listRelations() {
      const rows = await run((session) =>
        session.query(`select ${RELATION_COLUMNS} from public.vocabulary_relations order by low_id, high_id, kind`),
      );
      return z.array(relationRowSchema).parse(rows);
    },

    async insertRelation(lowId, highId, kind) {
      const found = (session: Session) =>
        session.query(
          `select ${RELATION_COLUMNS} from public.vocabulary_relations where low_id = $1::uuid and high_id = $2::uuid and kind = $3`,
          [lowId, highId, kind],
        );
      const existing = await run(found);
      if (existing[0] !== undefined) return relationRowSchema.parse(existing[0]);
      const rows = await attempt(FOREIGN_KEY_VIOLATION, (session) =>
        session.query(
          `insert into public.vocabulary_relations (low_id, high_id, kind) values ($1::uuid, $2::uuid, $3)
           returning ${RELATION_COLUMNS}`,
          [lowId, highId, kind],
        ),
      );
      return rows === null ? null : relationRowSchema.parse(rows[0]);
    },

    async deleteRelation(id) {
      const rows = await run((session) =>
        session.query('delete from public.vocabulary_relations where id = $1::uuid returning id', [id]),
      );
      return rows.length > 0;
    },

    async recordPractice(args) {
      const rows = await run((session) =>
        session.query<{ outcome: string }>('select outcome from public.record_practice($1::jsonb)', [
          JSON.stringify(practiceEvent(args)),
        ]),
      );
      return practiceOutcomeSchema.parse(rows[0]?.outcome);
    },

    async practiceDailyStats(from, to) {
      const rows = await run((session) =>
        session.query<{ stat: unknown }>(
          'select to_jsonb(s) as stat from public.practice_daily_stats($1::date, $2::date) s',
          [from, to],
        ),
      );
      return z.array(practiceStatRowSchema).parse(rows.map((row) => row.stat));
    },

    async practiceHistory(since) {
      const rows = await run((session) =>
        session.query<{ stat: unknown }>(
          'select to_jsonb(s) as stat from public.practice_history($1::date) s',
          [since],
        ),
      );
      return rows.map((row) => row.stat) as {
        vocabulary_id: string;
        review_mode: string;
        answer_correct: boolean;
        grading: string;
        submitted_answer: string | null;
        reviewed_on: string;
        reviewed_at: string;
        duration_ms: number | null;
        confidence: number | null;
        session_id: string | null;
      }[];
    },

    async listCorrectPracticeModes(vocabularyId) {
      const rows = await run((session) =>
        session.query<{ review_mode: string }>(
          `select review_mode from public.review_logs
            where vocabulary_id = $1::uuid and kind = 'practice' and answer_correct
            order by id`,
          [vocabularyId],
        ),
      );
      return rows.map((row) => row.review_mode);
    },

    async confidenceStats(since) {
      const rows = await run((session) =>
        session.query<{ stat: unknown }>('select to_jsonb(s) as stat from public.confidence_stats($1::date) s', [since]),
      );
      return z.array(confidenceStatRowSchema).parse(rows.map((row) => row.stat));
    },

    async getSettings() {
      // The same columns the real gateway asks for at this version, read as JSON like the hosted API returns them.
      const wanted = settingsColumns(schemaVersion);
      const rows = await run((session) =>
        session.query<{ settings: SettingsRow }>(
          `select to_jsonb(s) as settings from (select ${wanted} from public.user_settings) s`,
        ),
      );
      return rows[0] === undefined ? null : settingsFromRow(rows[0].settings, schemaVersion);
    },

    async saveDailyGoal(goal) {
      const rows = await run((session) =>
        session.query<{ reviews: number | null; minutes: number | null }>(
          `insert into public.user_settings (daily_goal_reviews, daily_goal_minutes) values ($1, $2)
           on conflict (user_id) do update
             set daily_goal_reviews = excluded.daily_goal_reviews, daily_goal_minutes = excluded.daily_goal_minutes
           returning daily_goal_reviews as reviews, daily_goal_minutes as minutes`,
          [goal.reviews, goal.minutes],
        ),
      );
      return rows[0] ?? goal;
    },

    async saveFsrsRetention(value) {
      const rows = await run((session) =>
        session.query<{ retention: number }>(
          `insert into public.user_settings (fsrs_request_retention) values ($1)
           on conflict (user_id) do update set fsrs_request_retention = excluded.fsrs_request_retention
           returning fsrs_request_retention::float8 as retention`,
          [value],
        ),
      );
      return rows[0]?.retention ?? value;
    },

    async saveScheduler(value) {
      const rows = await run((session) =>
        session.query<{ scheduler: string }>(
          `insert into public.user_settings (scheduler) values ($1)
           on conflict (user_id) do update set scheduler = excluded.scheduler
           returning scheduler`,
          [value],
        ),
      );
      return isSchedulerId(rows[0]?.scheduler) ? rows[0].scheduler : value;
    },

    async saveCountReviewsTowardMastery(value) {
      const rows = await run((session) =>
        session.query<{ count: boolean }>(
          `insert into public.user_settings (count_reviews_toward_mastery) values ($1)
           on conflict (user_id) do update set count_reviews_toward_mastery = excluded.count_reviews_toward_mastery
           returning count_reviews_toward_mastery as count`,
          [value],
        ),
      );
      return rows[0]?.count ?? value;
    },

    async saveStudyGoals(goal) {
      const rows = await run((session) =>
        session.query<{ new_words: number; reviews: number; practice: number; maintenance: boolean }>(
          `insert into public.user_settings (study_goal_new_words, study_goal_reviews, study_goal_practice, maintenance_mode) values ($1, $2, $3, $4)
           on conflict (user_id) do update set study_goal_new_words = excluded.study_goal_new_words,
             study_goal_reviews = excluded.study_goal_reviews, study_goal_practice = excluded.study_goal_practice, maintenance_mode = excluded.maintenance_mode
           returning study_goal_new_words as new_words, study_goal_reviews as reviews, study_goal_practice as practice, maintenance_mode as maintenance`,
          [goal.newWords, goal.reviews, goal.practice, goal.maintenanceMode],
        ),
      );
      const saved = rows[0];
      return saved === undefined ? goal : { newWords: saved.new_words, reviews: saved.reviews, practice: saved.practice, maintenanceMode: saved.maintenance };
    },

    async studyDayCounts(day) {
      const rows = await run((session) =>
        session.query<Row>(`select new_words, reviews, practice from public.study_day_counts($1::date)`, [day]),
      );
      return studyDayCountsRowSchema.parse(rows[0] ?? { new_words: 0, reviews: 0, practice: 0 });
    },

    async recordStudyDay(row) {
      const rows = await run((session) =>
        session.query<{ met: boolean }>(`select public.record_study_day($1::date, $2, $3, $4, $5, $6, $7, $8) as met`, [
          row.day,
          row.newWords,
          row.reviews,
          row.practice ?? 0,
          row.newGoal,
          row.reviewGoal,
          row.practiceGoal ?? 0,
          row.met,
        ]),
      );
      return rows[0]?.met === true;
    },

    async listMetStudyDays() {
      const rows = await run((session) =>
        session.query<{ day: string }>(`select day::text as day from public.study_days where met order by day`),
      );
      return rows.map((row) => row.day);
    },

    // Read as JSON, so timestamps and dates have the text form the hosted API gives.
    async gameSnapshot(today, weekStart) {
      const json = (sql: string, params: unknown[] = []) =>
        run((session) => session.query<{ row: unknown }>(`select to_jsonb(t) as row from (${sql}) t`, params)).then((rows) =>
          rows.map((each) => each.row),
        );
      const [state] = await json(schemaVersion >= 19 ? 'select version, total_xp, state, stardust from public.game_state' : 'select version, total_xp, state from public.game_state');
      return {
        state: state === undefined ? null : gameStateRowSchema.parse(state),
        quests: (
          await json(
            `select period, period_start, slot, kind, target, reward, progress, completed_at from public.game_quests
              where (period = 'day' and period_start = $1::date) or (period = 'week' and period_start = $2::date) order by period, slot`,
            [today, weekStart],
          )
        ).map((row) => gameQuestRowSchema.parse(row)),
        badges: (await json('select badge, tier, earned_at from public.game_badges order by earned_at')).map((row) =>
          gameBadgeRowSchema.parse(row),
        ),
        freezes: (await json('select id, granted_on, used_on from public.game_freezes order by granted_on')).map((row) =>
          gameFreezeRowSchema.parse(row),
        ),
        rewards: (
          await json('select id, kind, payload, created_at from public.game_rewards where claimed_at is null order by created_at limit 200')
        ).map((row) => gameRewardRowSchema.parse(row)),
        inventory:
          schemaVersion >= 19
            ? (await json('select item_id from public.inventory order by acquired_at, item_id')).map((row) => (row as { item_id: string }).item_id)
            : [],
      };
    },

    async pvpRows(table, filter) {
      const where: string[] = [];
      const params: unknown[] = [];
      if (filter.id !== undefined) where.push(`id = $${params.push(filter.id)}`);
      if (filter.matchId !== undefined) where.push(`match_id = $${params.push(filter.matchId)}`);
      if (filter.unfinished === true) where.push('finished_at is null');
      const order = table === 'pvp_matches' ? 'order by created_at desc' : table === 'pvp_questions' ? 'order by idx' : '';
      const rows = await run((session) =>
        session.query<{ row: unknown }>(
          `select to_jsonb(t) as row from (select * from public.${table} ${where.length > 0 ? `where ${where.join(' and ')}` : ''} ${order} limit ${filter.limit ?? 100}) t`,
          params,
        ),
      );
      return rows.map((each) => each.row);
    },

    async notificationSettings() {
      const rows = await run((session) =>
        session.query<Row>(
          `select streak, league, reminder, social, reminder_at::text, quiet_from::text, quiet_until::text, dense from public.notification_settings`,
        ),
      );
      return rows[0] === undefined ? null : notificationSettingsFromRow(rows[0]);
    },

    async saveNotificationSettings(settings) {
      const row = notificationSettingsToRow(settings, { dense: true });
      await run((session) =>
        session.query(
          `insert into public.notification_settings (streak, league, reminder, social, reminder_at, quiet_from, quiet_until, dense)
           values ($1, $2, $3, $4, $5::time, $6::time, $7::time, $8)
           on conflict (user_id) do update set streak = excluded.streak, league = excluded.league, reminder = excluded.reminder,
             social = excluded.social, reminder_at = excluded.reminder_at, quiet_from = excluded.quiet_from, quiet_until = excluded.quiet_until,
             dense = excluded.dense`,
          [row.streak, row.league, row.reminder, row.social, row.reminder_at, row.quiet_from, row.quiet_until, row.dense],
        ),
      );
    },

    async pushDevices() {
      return run((session) =>
        session.query<{ endpoint: string; p256dh: string; auth: string }>('select endpoint, p256dh, auth from public.push_subscriptions order by created_at'),
      );
    },

    async addPushDevice(device) {
      await run((session) => session.query('select public.push_take_device($1, $2, $3)', [device.endpoint, device.p256dh, device.auth]));
    },

    async removePushDevice(endpoint) {
      await run((session) => session.query('delete from public.push_subscriptions where endpoint = $1', [endpoint]));
    },

    async gameEvents() {
      const rows = await run((session) => session.query<{ event: string; enabled: boolean }>('select event, enabled from public.game_events'));
      return rows.map((row) => gameEventRowSchema.parse(row));
    },

    async gamePendingAnswers(limit) {
      const rows = await run((session) =>
        session.query<{ row: unknown }>('select to_jsonb(a) as row from public.game_pending_answers($1) a', [limit]),
      );
      return rows.map((each) => gameAnswerRowSchema.parse(each.row));
    },

    async gameLedger(answerIds) {
      if (answerIds.length === 0) return [];
      const rows = await run((session) =>
        session.query<{ row: unknown }>(
          `select to_jsonb(x) as row from (select source_id, amount, reason, earned_on from public.xp_ledger
            where source = 'answer' and source_id = any($1::text[])) x`,
          [answerIds],
        ),
      );
      return rows.map((each) => gameLedgerRowSchema.parse(each.row));
    },

    async gameBadgeMetrics() {
      const rows = await run((session) => session.query<Row>('select * from public.game_badge_metrics()'));
      return gameMetricsRowSchema.parse(rows[0]);
    },

    async competitionCall(fn, args) {
      if (!COMPETITION_FUNCTIONS.includes(fn)) throw new Error(`not a competition function: ${fn}`);
      const names = Object.keys(args);
      const call = names.map((name, at) => `${name} => $${at + 1}`).join(', ');
      const rows = await run((session) =>
        session.query<{ row: unknown }>(`select to_jsonb(t) as row from public.${fn}(${call}) t`, names.map((name) => args[name])),
      );
      return rows.map((each) => each.row);
    },

    async gameCommit(payload, signature) {
      const rows = await run((session) => session.query<Row>('select * from public.game_commit($1, $2)', [payload, signature]));
      return gameCommitRowSchema.parse(rows[0]);
    },

    async saveMaxReviewsPerDay(value) {
      const rows = await run((session) =>
        session.query<{ daily_limit: number | null }>(
          `insert into public.user_settings (max_reviews_per_day) values ($1)
           on conflict (user_id) do update set max_reviews_per_day = excluded.max_reviews_per_day
           returning max_reviews_per_day as daily_limit`,
          [value],
        ),
      );
      return rows[0]?.daily_limit ?? null;
    },

    async saveUiLanguage(value) {
      const rows = await run((session) =>
        session.query<{ language: string | null }>(
          `insert into public.user_settings (ui_language) values ($1)
           on conflict (user_id) do update set ui_language = excluded.ui_language
           returning ui_language as language`,
          [value],
        ),
      );
      const saved = rows[0]?.language ?? null;
      return saved === 'en' || saved === 'vi' ? saved : null;
    },

    async getTimeZone() {
      const rows = await run((session) => session.query<{ time_zone: string }>('select time_zone from public.user_settings'));
      return rows[0]?.time_zone ?? null;
    },

    async ensureTimeZone(timeZone) {
      await run((session) =>
        session.query('insert into public.user_settings (time_zone) values ($1) on conflict (user_id) do nothing', [
          timeZone,
        ]),
      );
      return (await database.getTimeZone()) ?? timeZone;
    },

    async saveTimeZone(timeZone) {
      const rows = await run((session) =>
        session.query<{ time_zone: string }>(
          `insert into public.user_settings (time_zone) values ($1)
           on conflict (user_id) do update set time_zone = excluded.time_zone
           returning time_zone`,
          [timeZone],
        ),
      );
      return rows[0]?.time_zone ?? timeZone;
    },

    // ---- AI Conversations (schema version 10) ----

    async listAiConversations(limit = 50, offset = 0) {
      const rows = await run((session) =>
        session.query<{ conv: unknown }>(
          `select to_jsonb(c) as conv from public.list_ai_conversations($1, $2) c`,
          [limit, offset],
        ),
      );
      return rows.map((row) => row.conv) as AiConversationRow[];
    },

    async createAiConversation(mode: 'general' | 'vocabulary_expert', title?: string) {
      const rows = await run((session) =>
        session.query<{ conv: unknown }>(
          `select to_jsonb(c) as conv from public.create_ai_conversation($1, $2) c`,
          [mode, title ?? 'New conversation'],
        ),
      );
      return rows[0]?.conv as AiConversationRow;
    },

    async getAiConversation(id: string) {
      const rows = await run((session) =>
        session.query<{ conv: unknown }>(
          `select to_jsonb(c) as conv from public.get_ai_conversation($1::uuid) c`,
          [id],
        ),
      );
      return rows[0]?.conv as AiConversationRow ?? null;
    },

    async updateAiConversationTitle(id: string, title: string) {
      const rows = await run((session) =>
        session.query<{ done: boolean }>(
          `select public.update_ai_conversation_title($1::uuid, $2) as done`,
          [id, title],
        ),
      );
      return rows[0]?.done === true;
    },

    async deleteAiConversation(id: string) {
      const rows = await run((session) =>
        session.query<{ done: boolean }>(
          `select public.delete_ai_conversation($1::uuid) as done`,
          [id],
        ),
      );
      return rows[0]?.done === true;
    },

    async listAiMessages(conversationId: string, limit = 200, offset = 0) {
      const rows = await run((session) =>
        session.query<{ msg: unknown }>(
          `select to_jsonb(m) as msg from public.list_ai_messages($1::uuid, $2, $3) m`,
          [conversationId, limit, offset],
        ),
      );
      return rows.map((row) => row.msg) as AiMessageRow[];
    },

    async insertAiMessage(conversationId: string, role: 'user' | 'assistant' | 'system', content: string, metadata?: Record<string, unknown>) {
      const rows = await run((session) =>
        session.query<{ msg: unknown }>(
          `select to_jsonb(m) as msg from public.insert_ai_message($1::uuid, $2, $3, $4::jsonb) m`,
          [conversationId, role, content, JSON.stringify(metadata ?? {})],
        ),
      );
      return rows[0]?.msg as AiMessageRow;
    },

    async markAiMessageSaved(conversationId: string, messageId: string, vocabularyId: string) {
      const rows = await run((session) =>
        session.query<{ done: boolean }>(
          `select public.mark_ai_message_saved($1::uuid, $2::uuid, $3::uuid) as done`,
          [conversationId, messageId, vocabularyId],
        ),
      );
      return rows[0]?.done === true;
    },

    async checkAiRateLimit(mode: 'general' | 'vocabulary_expert', window: 'minute' | 'day', limit: number) {
      const rows = await run((session) =>
        session.query<{ check: unknown }>(
          `select to_jsonb(c) as check from public.check_ai_rate_limit($1, $2, $3) c`,
          [mode, window, limit],
        ),
      );
      return rows[0]?.check as RateLimitCheckRow;
    },

    // ---- Vocabulary Analysis (schema version 11) ----

    async upsertVocabularyAnalysis(args: {
      vocabularyId: string;
      pronunciation?: string | null;
      partOfSpeech?: string | null;
      cefrLevel?: string | null;
      confidence?: number | null;
      englishDefinition?: string | null;
      vietnameseMeaning?: string | null;
      senses?: Record<string, unknown>[];
      examples?: Record<string, unknown>[];
      wordFamily?: Record<string, unknown>[];
      collocations?: Record<string, unknown>[];
      synonyms?: Record<string, unknown>[];
      antonyms?: Record<string, unknown>[];
      usageNotes?: string | null;
      commonMistakes?: string | null;
      revisionSummary?: string | null;
      model?: string | null;
    }) {
      const rows = await run((session) =>
        session.query<{ analysis: unknown }>(
          `select to_jsonb(a) as analysis from public.upsert_vocabulary_analysis(
            $1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17
          ) a`,
          [
            args.vocabularyId,
            args.pronunciation ?? null,
            args.partOfSpeech ?? null,
            args.cefrLevel ?? null,
            args.confidence ?? null,
            args.englishDefinition ?? null,
            args.vietnameseMeaning ?? null,
            JSON.stringify(args.senses ?? []),
            JSON.stringify(args.examples ?? []),
            JSON.stringify(args.wordFamily ?? []),
            JSON.stringify(args.collocations ?? []),
            JSON.stringify(args.synonyms ?? []),
            JSON.stringify(args.antonyms ?? []),
            args.usageNotes ?? null,
            args.commonMistakes ?? null,
            args.revisionSummary ?? null,
            args.model ?? 'vocabulary_expert',
          ],
        ),
      );
      return rows[0]?.analysis as VocabularyAnalysisRow;
    },

    async getVocabularyAnalysis(vocabularyId: string) {
      const rows = await run((session) =>
        session.query<{ analysis: unknown }>(
          `select to_jsonb(a) as analysis from public.get_vocabulary_analysis($1::uuid) a`,
          [vocabularyId],
        ),
      );
      return rows[0]?.analysis as VocabularyAnalysisRow ?? null;
    },

    async deleteVocabularyAnalysis(vocabularyId: string) {
      const rows = await run((session) =>
        session.query<{ deleted: boolean }>(
          `select public.delete_vocabulary_analysis($1::uuid) as deleted`,
          [vocabularyId],
        ),
      );
      return rows[0]?.deleted === true;
    },
  };

  return database;
}
