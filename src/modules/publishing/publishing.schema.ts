import { sql } from 'drizzle-orm';
import {
  customType,
  integer,
  boolean,
  bigint,
  pgTable,
  text,
  uuid,
  foreignKey,
  unique,
  uniqueIndex,
  timestamp,
  jsonb,
  index,
  check,
  type ExtraConfigColumn,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  brands,
  recordFields,
  scopeFields,
  socialAccounts,
} from '../workspaces/brands.schema.js';
import { agents, apiKeys } from '../identity/access.schema.js';
import { users } from '../identity/identity.schema.js';

const date = (name: string) =>
  timestamp(name, { withTimezone: true, precision: 3 });
const scope = () => ({ ...scopeFields(), brandId: uuid('brand_id').notNull() });
type Scoped = {
  workspaceId: AnyPgColumn;
  environment: AnyPgColumn;
  brandId: AnyPgColumn;
};
const key = (t: Scoped) => [t.workspaceId, t.environment, t.brandId] as const;
const scoped = (name: string, t: Scoped & { id: AnyPgColumn }) => [
  foreignKey({
    name: name + '_brand_fk',
    columns: [...key(t)],
    foreignColumns: [brands.workspaceId, brands.environment, brands.id],
  }),
  unique(name + '_scope_id').on(...key(t), t.id),
  check(
    name + '_environment',
    sql`environment in ('test','live') and version>0`,
  ),
];
const account = (name: string, t: Scoped & { accountId: AnyPgColumn }) =>
  foreignKey({
    name: name + '_account_fk',
    columns: [...key(t), t.accountId],
    foreignColumns: [...key(socialAccounts), socialAccounts.id],
  });
const owner = (name: string, t: Scoped & { agentId: AnyPgColumn }) =>
  foreignKey({
    name: name + '_agent_fk',
    columns: [t.environment, t.agentId],
    foreignColumns: [agents.environment, agents.id],
  });
const page = (
  name: string,
  t: Scoped & { id: ExtraConfigColumn; createdAt: ExtraConfigColumn },
) => index(name + '_page').on(...key(t), t.createdAt.desc(), t.id.desc());
const modes = sql`autonomy in ('draft_only','approval_required','direct')`;
export const policies = pgTable(
  'agent_brand_policies',
  {
    ...recordFields(),
    ...scope(),
    agentId: uuid('agent_id').notNull(),
    autonomy: text('autonomy').notNull(),
  },
  (t) => [
    ...scoped('policy', t),
    owner('policy', t),
    unique('policy_agent').on(...key(t), t.agentId),
    check('policy_level', modes),
  ],
);
export const exceptions = pgTable(
  'agent_account_overrides',
  {
    ...scope(),
    policyId: uuid('policy_id').notNull(),
    accountId: uuid('social_account_id').notNull(),
    autonomy: text('autonomy').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'override_policy_fk',
      columns: [...key(t), t.policyId],
      foreignColumns: [...key(policies), policies.id],
    }),
    account('override', t),
    unique('policy_override').on(t.policyId, t.accountId),
    check('override_level', modes),
  ],
);
const cursorOrder = (
  name: string,
  t: {
    brandId: AnyPgColumn;
    createdAt: ExtraConfigColumn;
    id: ExtraConfigColumn;
  },
) =>
  index(name + '_cursor').on(
    t.brandId,
    sql`date_trunc('milliseconds', ${t.createdAt} at time zone 'UTC')`,
    t.id,
  );
export const posts = pgTable(
  'posts',
  {
    ...recordFields(),
    ...scope(),
    content: jsonb('content').notNull(),
    overrides: jsonb('overrides').notNull(),
    archiveAfter90Days: boolean('archive_after_90_days')
      .notNull()
      .default(false),
    deletedAt: date('deleted_at'),
  },
  (t) => [
    ...scoped('post', t),
    page('post', t),
    cursorOrder('post', t),
    index('post_archive_candidates')
      .on(t.workspaceId, t.id)
      .where(sql`archive_after_90_days and deleted_at is null`),
  ],
);
const post = (name: string, t: Scoped & { postId: AnyPgColumn }) =>
  foreignKey({
    name: name + '_post_fk',
    columns: [...key(t), t.postId],
    foreignColumns: [...key(posts), posts.id],
  });
const target = () => ({
  ...scope(),
  accountId: uuid('social_account_id').notNull(),
  position: integer('position').notNull(),
});
export const prepared = pgTable(
  'post_targets',
  { ...target(), postId: uuid('post_id').notNull(), content: jsonb('content') },
  (t) => [
    post('target', t),
    account('target', t),
    unique().on(t.postId, t.accountId),
    unique().on(t.postId, t.position),
    check('target_position', sql`position>=0`),
  ],
);
const submission = () => ({
  ...recordFields(),
  ...scope(),
  postId: uuid('post_id').notNull(),
  postVersion: integer('post_version').notNull(),
  agentId: uuid('agent_id').notNull(),
  apiKeyId: uuid('api_key_id').notNull(),
  channel: text('channel').notNull(),
  status: text('status').notNull(),
});
const submitted = (name: string, t: ReturnTypeShape) => [
  ...scoped(name, t),
  page(name, t),
  cursorOrder(name, t),
  post(name, t),
  owner(name, t),
  foreignKey({
    name: name + '_credential_fk',
    columns: [t.environment, t.apiKeyId],
    foreignColumns: [apiKeys.environment, apiKeys.id],
  }),
  check(name + '_intent', sql`channel in ('rest','mcp') and post_version>0`),
];
type ReturnTypeShape = Scoped &
  Record<'id' | 'createdAt', ExtraConfigColumn> &
  Record<'agentId' | 'apiKeyId' | 'postId', AnyPgColumn>;
export const approvals = pgTable(
  'approval_requests',
  {
    ...submission(),
    publicationId: uuid('publication_id'),
    operation: text('operation').notNull(),
    intent: jsonb('intent').notNull(),
    hash: text('intent_hash').notNull(),
    expiresAt: date('expires_at').notNull(),
  },
  (t) => [
    ...submitted('approval', t),
    index('approval_pending')
      .on(t.expiresAt)
      .where(sql`status='pending'`),
    index('approval_publication').on(t.publicationId),
    index('approval_post').on(t.postId),
    check(
      'approval_status',
      sql`status in ('pending','approved','rejected','withdrawn','expired','invalidated')`,
    ),
  ],
);
const approval = (name: string, t: Scoped & { approvalId: AnyPgColumn }) =>
  foreignKey({
    name: name + '_approval_fk',
    columns: [...key(t), t.approvalId],
    foreignColumns: [...key(approvals), approvals.id],
  });
export const reviewTargets = pgTable(
  'approval_targets',
  {
    ...target(),
    approvalId: uuid('approval_id').notNull(),
    snapshot: jsonb('snapshot').notNull(),
  },
  (t) => [
    approval('review_target', t),
    account('review_target', t),
    unique().on(t.approvalId, t.accountId),
    unique().on(t.approvalId, t.position),
  ],
);
export const publications = pgTable(
  'publications',
  {
    ...submission(),
    accountId: uuid('social_account_id').notNull(),
    network: text('network').notNull(),
    generation: integer('submission_generation').notNull().default(1),
    contentVersion: integer('content_version').notNull().default(1),
    nextAttemptAt: date('next_attempt_at'),
    executionPhase: text('execution_phase'),
    externalId: text('external_id'),
    externalUrl: text('external_url'),
    errorCode: text('error_code'),
    errorAttribution: text('error_attribution'),
    firstOutcomeAt: date('first_outcome_at'),
    cancelReason: text('cancel_reason'),
    duplicateRiskAcknowledged: boolean('duplicate_risk_acknowledged')
      .notNull()
      .default(false),
    late: boolean('late').notNull().default(false),
    lateBySeconds: integer('late_by_seconds').notNull().default(0),
    sequence: integer('destination_sequence').notNull(),
    approvalId: uuid('approval_id'),
    scheduledAt: date('scheduled_at'),
    snapshot: jsonb('snapshot').notNull(),
    hash: text('content_hash').notNull(),
  },
  (t) => [
    ...submitted('publication', t),
    approval('publication', t),
    account('publication', t),
    unique('publication_account_scope').on(...key(t), t.id, t.accountId),
    index('publication_observation').on(t.environment, t.createdAt),
    index('publication_cohort').on(t.environment, t.firstOutcomeAt, t.network),
    check(
      'publication_attribution',
      sql`error_attribution in ('platform','provider','account','content')`,
    ),
    index('publication_due').on(t.status, t.nextAttemptAt, t.scheduledAt),
    check(
      'publication_versions',
      sql`submission_generation>0 and content_version>0 and late_by_seconds>=0`,
    ),
    unique('destination_sequence').on(t.postId, t.accountId, t.sequence),
    uniqueIndex('one_active_destination')
      .on(t.postId, t.accountId)
      .where(
        sql`status in ('queued','scheduled','publishing','retry_scheduled','unknown')`,
      ),
    check(
      'publication_state',
      sql`status in ('queued','scheduled','publishing','retry_scheduled','unknown','failed','missed','cancelled','published') and destination_sequence>0`,
    ),
  ],
);
const delivery = (name: string, t: Scoped & { publicationId: AnyPgColumn }) =>
  foreignKey({
    name: name + '_publication_fk',
    columns: [...key(t), t.publicationId],
    foreignColumns: [...key(publications), publications.id],
  });
export const revisions = pgTable(
  'publication_revisions',
  {
    ...scope(),
    publicationId: uuid('publication_id').notNull(),
    version: integer('version').notNull(),
    snapshot: jsonb('snapshot').notNull(),
    hash: text('content_hash').notNull(),
    createdAt: date('created_at').defaultNow().notNull(),
  },
  (t) => [delivery('revision', t), unique().on(t.publicationId, t.version)],
);
export const outbox = pgTable(
  'outbox',
  {
    ...recordFields(),
    ...scope(),
    publicationId: uuid('publication_id').notNull(),
    sentAt: date('sent_at'),
    availableAt: date('available_at').notNull(),
    eventType: text('event_type').notNull(),
  },
  (t) => [
    delivery('outbox', t),
    unique().on(t.publicationId, t.version),
    index('outbox_due').on(t.availableAt),
  ],
);
export const receipts = pgTable(
  'idempotency_records',
  {
    ...recordFields(),
    ...scope(),
    // Nulo en operaciones de administración, que no pertenecen a una marca.
    brandId: uuid('brand_id'),
    digest: text('key_digest').notNull(),
    fingerprint: text('request_fingerprint').notNull(),
    operation: text('operation').notNull(),
    httpStatus: integer('http_status').notNull(),
    response: jsonb('response_json').notNull(),
    permissions: jsonb('permissions').notNull(),
    expiresAt: date('expires_at').notNull(),
  },
  (t) => [
    ...scoped('receipt', t),
    unique('receipt_key').on(t.workspaceId, t.environment, t.digest),
    index('receipt_ttl').on(t.expiresAt),
  ],
);
export const reviewers = pgTable(
  'brand_reviewers',
  {
    ...recordFields(),
    ...scope(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    enrollment: text('enrollment_digest').unique(),
    expiresAt: date('expires_at').notNull(),
    revokedAt: date('revoked_at'),
    credentialId: text('credential_id').unique(),
    publicKey: text('public_key'),
    counter: integer('counter').notNull().default(0),
  },
  (t) => [...scoped('reviewer', t)],
);
export const challenges = pgTable(
  'review_challenges',
  {
    ...recordFields(),
    ...scope(),
    reviewerId: uuid('reviewer_id'),
    approvalId: uuid('approval_id'),
    digest: text('digest').notNull().unique(),
    purpose: text('purpose').notNull(),
    binding: text('binding').notNull(),
    expiresAt: date('expires_at').notNull(),
  },
  (t) => [
    ...scoped('challenge', t),
    approval('challenge', t),
    foreignKey({
      name: 'challenge_reviewer_fk',
      columns: [...key(t), t.reviewerId],
      foreignColumns: [...key(reviewers), reviewers.id],
    }),
  ],
);
export const decisions = pgTable(
  'approval_decisions',
  {
    ...scope(),
    approvalId: uuid('approval_id').notNull().unique(),
    reviewerId: uuid('reviewer_id'),
    status: text('status').notNull(),
    hash: text('intent_hash').notNull(),
    reason: text('reason'),
    createdAt: date('created_at').notNull().defaultNow(),
  },
  (t) => [
    approval('decision', t),
    foreignKey({
      name: 'decision_reviewer_fk',
      columns: [...key(t), t.reviewerId],
      foreignColumns: [...key(reviewers), reviewers.id],
    }),
    check(
      'human_decision',
      sql`(status in ('approved','rejected'))=(reviewer_id is not null) and (status<>'rejected' or length(btrim(reason))>0)`,
    ),
  ],
);

const execution = () => ({
  ...scope(),
  publicationId: uuid('publication_id').notNull(),
  generation: integer('submission_generation').notNull(),
});
export const attempts = pgTable(
  'publication_attempts',
  {
    ...recordFields(),
    ...execution(),
    accountId: uuid('social_account_id').notNull(),
    contentVersion: integer('content_version').notNull(),
    token: uuid('claim_token').notNull().defaultRandom().unique(),
    claimedAt: date('claimed_at').notNull(),
    leaseUntil: date('lease_until').notNull(),
    scheduledFor: date('scheduled_for'),
    dispatchStartedAt: date('dispatch_started_at'),
    finishedAt: date('finished_at'),
    outcome: text('outcome'),
    reference: text('processing_reference'),
    pollUntil: date('poll_until'),
    errorCode: text('error_code'),
    externalId: text('external_id'),
    costMicros: integer('cost_micros').notNull().default(0),
    costClass: text('cost_class'),
    priceVersion: text('price_version'),
  },
  (t) => [
    foreignKey({
      name: 'attempt_destination',
      columns: [...key(t), t.publicationId, t.accountId],
      foreignColumns: [
        ...key(publications),
        publications.id,
        publications.accountId,
      ],
    }),
    foreignKey({
      name: 'attempt_revision',
      columns: [t.publicationId, t.contentVersion],
      foreignColumns: [revisions.publicationId, revisions.version],
    }),
    unique('attempt_generation').on(t.publicationId, t.generation, t.id),
    uniqueIndex('one_active_attempt')
      .on(t.accountId)
      .where(sql`finished_at is null`),
    index('attempt_recent_dispatch')
      .on(t.environment, t.dispatchStartedAt)
      .where(sql`dispatch_started_at is not null`),
    index('attempt_early')
      .on(t.environment, t.dispatchStartedAt)
      .where(sql`dispatch_started_at<scheduled_for`),
    index('attempt_recent_success')
      .on(t.environment, t.finishedAt)
      .where(sql`outcome='published'`),
    index('attempt_repair')
      .on(t.leaseUntil)
      .where(sql`finished_at is null`),
    check(
      'attempt_outcome',
      sql`version>0 and submission_generation>0 and (finished_at is null)=(outcome is null) and (outcome is null or outcome in ('abandoned','published','failed','unknown')) and (processing_reference is null or dispatch_started_at is not null)`,
    ),
  ],
);
export const executionEvents = pgTable(
  'publication_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ...execution(),
    attemptId: uuid('attempt_id'),
    createdAt: date('created_at').defaultNow().notNull(),
    eventType: text('event_type').notNull(),
    apiKeyId: uuid('api_key_id'),
    channel: text('channel').notNull(),
    details: jsonb('details').notNull(),
  },
  (t) => [
    delivery('execution_event', t),
    foreignKey({
      name: 'event_attempt',
      columns: [t.publicationId, t.generation, t.attemptId],
      foreignColumns: [
        attempts.publicationId,
        attempts.generation,
        attempts.id,
      ],
    }),
    foreignKey({
      name: 'event_actor',
      columns: [t.environment, t.apiKeyId],
      foreignColumns: [apiKeys.environment, apiKeys.id],
    }),
    index('execution_missed')
      .on(t.environment, t.createdAt)
      .where(sql`event_type='publication.missed'`),
    index('execution_history').on(t.publicationId, t.createdAt),
    index('execution_retention').on(t.createdAt),
    check(
      'event_channel',
      sql`channel in ('system','mcp','rest') and (channel='system')=(api_key_id is null)`,
    ),
  ],
);
export const buckets = pgTable(
  'rate_limit_buckets',
  {
    bucket: text('bucket').primaryKey(),
    window: date('window_start').notNull(),
    used: integer('used').notNull(),
    updatedAt: recordFields().updatedAt,
    version: recordFields().version,
  },
  () => [check('positive_rate', sql`used>=0 and version>0`)],
);
// Solo para pruebas de consumo. Ninguna FK apunta a un saldo comercial.
const amount = (name: string) =>
  bigint(name, { mode: 'number' }).notNull().default(0);
export const testLimits = pgTable(
  'simulation_limits',
  {
    ...recordFields(),
    ...scopeFields(),
    cycle: uuid('cycle_id').notNull().defaultRandom(),
    units: integer('units').notNull(),
    xLimit: integer('x_limit').notNull(),
    bonus: amount('bonus_micros'),
    purchased: amount('purchased_micros'),
    expiresAt: date('expires_at').notNull(),
    paused: boolean('paused').notNull().default(false),
  },
  (t) => [
    unique().on(t.workspaceId, t.environment),
    check(
      'simulation_only',
      sql`environment='test' and units>=0 and x_limit>=0 and bonus_micros>=0 and purchased_micros>=0 and version>0`,
    ),
  ],
);
export const testBudget = pgTable(
  'simulation_provider_budget',
  {
    ...recordFields(),
    app: text('app').notNull().unique(),
    funded: amount('funded_micros'),
    ceiling: amount('ceiling_micros'),
  },
  () => [
    check(
      'budget_only',
      sql`app='test:x' and funded_micros>=0 and ceiling_micros>=0 and version>0`,
    ),
  ],
);
export const movements = pgTable(
  'simulation_ledger',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ...execution(),
    createdAt: date('created_at').defaultNow().notNull(),
    cycle: uuid('cycle_id').notNull(),
    kind: text('kind').notNull(),
    dedupe: text('dedupe').notNull().unique(),
    units: integer('units').notNull().default(0),
    xSlots: integer('x_slots').notNull().default(0),
    bonus: amount('bonus_micros'),
    purchased: amount('purchased_micros'),
    provider: amount('provider_micros'),
  },
  (t) => [
    delivery('simulation_usage', t),
    index('simulation_usage_cycle').on(t.workspaceId, t.cycle),
    index('simulation_usage_history').on(t.publicationId, t.generation),
    check(
      'simulation_ledger_test',
      sql`environment='test' and submission_generation>0 and kind in ('reserve','release','capture','dispatch','adjustment') and (units=0 or (x_slots=0 and purchased_micros=0 and bonus_micros=0 and provider_micros=0))`,
    ),
  ],
);

export const connections = pgTable(
  'connect_sessions',
  {
    ...recordFields(),
    ...scope(),
    network: text('network').notNull(),
    apiKeyId: uuid('api_key_id').notNull(),
    linkDigest: text('link_digest').notNull().unique(),
    browserDigest: text('browser_digest'),
    stateDigest: text('state_digest').unique(),
    status: text('status').notNull().default('pending'),
    expiresAt: date('expires_at').notNull(),
    sealedAttempt: text('sealed_attempt'),
    accountId: uuid('social_account_id'),
    requestedId: uuid('requested_id'),
    error: text('error'),
  },
  (t) => [
    ...scoped('connect', t),
    account('connected', t),
    foreignKey({
      name: 'reconnect_account',
      columns: [...key(t), t.requestedId],
      foreignColumns: [...key(socialAccounts), socialAccounts.id],
    }),
    foreignKey({
      name: 'connect_actor',
      columns: [t.environment, t.apiKeyId],
      foreignColumns: [apiKeys.environment, apiKeys.id],
    }),
    check(
      'connect_state',
      sql`status in ('pending','starting','authorizing','exchanging','completed','failed','expired') and (status='completed')=(social_account_id is not null) and (environment='test' or network in ('x','bluesky','linkedin'))`,
    ),
    index('connect_expiry').on(t.expiresAt),
  ],
);
export const credentials = pgTable(
  'social_credentials',
  {
    ...recordFields(),
    ...scope(),
    accountId: uuid('social_account_id').notNull().unique(),
    sealed: text('sealed_session').notNull(),
    canUpload: boolean('can_upload_images'),
    // Fin previsto del consentimiento. Nulo si la red permite renovarlo sin límite conocido.
    accessEndsAt: date('access_ends_at'),
    warnedAt: date('expiry_warned_at'),
    lease: uuid('refresh_token_id'),
    leaseUntil: date('refresh_until'),
  },
  (t) => [
    account('credential', t),
    check(
      'credential_live',
      sql`environment='live' and version>0 and (refresh_token_id is null)=(refresh_until is null)`,
    ),
  ],
);
export const usage = pgTable(
  'publication_usage',
  {
    ...recordFields(),
    ...execution(),
    cycle: date('cycle_start').notNull(),
    status: text('status').notNull(),
  },
  (t) => [
    delivery('live_usage', t),
    unique('usage_generation').on(t.publicationId, t.generation),
    uniqueIndex('one_publication_unit')
      .on(t.publicationId)
      .where(sql`status in ('reserved','used')`),
    check(
      'usage_live',
      sql`environment='live' and version>0 and status in ('reserved','used','released')`,
    ),
  ],
);

const privateBytes = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
// Cargo de X por generación. Dos generaciones inciertas pueden cobrarse por separado.
export const xCharges = pgTable(
  'publication_x_charges',
  {
    ...recordFields(),
    ...execution(),
    contentVersion: integer('content_version').notNull(),
    cycle: date('cycle_start').notNull(),
    status: text('status').notNull(),
    priceVersion: text('price_version').notNull(),
    bonus: amount('bonus_micros'),
    purchased: amount('purchased_micros'),
    held: amount('held_provider_micros'),
  },
  (t) => [
    delivery('live_x_charge', t),
    index('x_charge_history').on(t.publicationId, t.generation),
    uniqueIndex('one_x_charge')
      .on(t.publicationId, t.generation)
      .where(sql`status in ('reserved','captured')`),
    check(
      'x_charge_valid',
      sql`environment='live' and version>0 and submission_generation>0 and status in ('reserved','captured','released') and bonus_micros>=0 and purchased_micros>=0 and bonus_micros+purchased_micros>0 and held_provider_micros>=0 and (status='reserved' or held_provider_micros=0)`,
    ),
  ],
);
export const images = pgTable(
  'media_assets',
  {
    ...recordFields(),
    ...scope(),
    status: text('status').notNull(),
    mimeType: text('mime_type').notNull(),
    bytes: integer('bytes').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    sha256: text('sha256').notNull(),
    altText: text('alt_text'),
    // Solo el dominio y la huella. La URL completa puede estar firmada.
    sourceHost: text('source_host'),
    sourceSha256: text('source_sha256'),
    // Presente solo mientras la imagen está guardada en la biblioteca.
    savedAt: date('saved_at'),
    name: text('name'),
    tags: text('tags').array().notNull().default([]),
    // Solo en variantes. El origen es siempre una imagen que no es variante.
    sourceMediaId: uuid('source_media_id'),
    transform: jsonb('transform'),
    payload: privateBytes('payload'),
    originalWidth: integer('original_width'),
    originalHeight: integer('original_height'),
    reducedPayload: privateBytes('reduced_payload'),
    reducedBytes: integer('reduced_bytes'),
    reducedWidth: integer('reduced_width'),
    reducedHeight: integer('reduced_height'),
    reducedSha256: text('reduced_sha256'),
    expiresAt: date('expires_at').notNull(),
  },
  (t) => [
    ...scoped('media', t),
    index('media_collection')
      .on(t.environment, t.expiresAt)
      .where(sql`status<>'deleted'`),
    index('media_cursor')
      .on(
        t.brandId,
        sql`date_trunc('milliseconds', ${t.createdAt} at time zone 'UTC')`,
        t.id,
      )
      .where(sql`status='ready'`),
    foreignKey({
      name: 'media_variant_source',
      columns: [...key(t), t.sourceMediaId],
      foreignColumns: [...key(t), t.id],
    }),
    index('media_variants')
      .on(t.sourceMediaId)
      .where(sql`source_media_id is not null and status<>'deleted'`),
    check(
      'media_variant',
      sql`num_nonnulls(source_media_id,transform) in (0,2) and source_media_id is distinct from id`,
    ),
    check(
      'media_type',
      sql`mime_type in ('image/jpeg','image/png','image/webp') and bytes between 1 and 5242880 and width>0 and height>0 and width::bigint*height<=40000000 and (alt_text is null or length(alt_text)<=1000)`,
    ),
    check(
      'media_integrity',
      sql`sha256 ~ '^[a-f0-9]{64}$' and ((status='ready' and payload is not null and octet_length(payload)=bytes and encode(sha256(payload),'hex')=sha256) or (status in ('reserved','deleted') and payload is null))`,
    ),
    check(
      'media_source',
      sql`num_nonnulls(source_host,source_sha256) in (0,2) and (source_host is null or (length(source_host) between 1 and 255 and source_sha256 ~ '^[a-f0-9]{64}$'))`,
    ),
    check(
      'media_library',
      sql`(name is null or length(name) between 1 and 120) and cardinality(tags)<=20 and (status='ready' or (saved_at is null and name is null and tags='{}'))`,
    ),
    check(
      'media_original',
      sql`num_nonnulls(original_width,original_height) in (0,2) and (original_width is null or (original_width>=width and original_height>=height))`,
    ),
    check(
      'media_reduced',
      sql`num_nonnulls(reduced_payload,reduced_bytes,reduced_width,reduced_height,reduced_sha256)=0 or (num_nonnulls(reduced_payload,reduced_bytes,reduced_width,reduced_height,reduced_sha256)=5 and status='ready' and reduced_bytes>0 and reduced_bytes<bytes and octet_length(reduced_payload)=reduced_bytes and reduced_width between 1 and width and reduced_height between 1 and height and encode(sha256(reduced_payload),'hex')=reduced_sha256)`,
    ),
  ],
);
export const imageUses = pgTable(
  'media_uses',
  {
    ...recordFields(),
    ...scope(),
    mediaId: uuid('media_id').notNull(),
    postId: uuid('post_id'),
    publicationId: uuid('publication_id'),
    approvalId: uuid('approval_id'),
  },
  (t) => [
    ...scoped('media_use', t),
    foreignKey({
      name: 'use_asset_fk',
      columns: [...key(t), t.mediaId],
      foreignColumns: [...key(images), images.id],
    }),
    foreignKey({
      name: 'use_post_fk',
      columns: [...key(t), t.postId],
      foreignColumns: [...key(posts), posts.id],
    }),
    foreignKey({
      name: 'use_delivery_fk',
      columns: [...key(t), t.publicationId],
      foreignColumns: [...key(publications), publications.id],
    }),
    foreignKey({
      name: 'use_approval_fk',
      columns: [...key(t), t.approvalId],
      foreignColumns: [...key(approvals), approvals.id],
    }),
    check(
      'use_one_owner',
      sql`num_nonnulls(post_id,publication_id,approval_id)=1`,
    ),
    index('uses_asset').on(t.mediaId),
    unique('uses_post').on(t.postId, t.mediaId),
    unique('uses_delivery').on(t.publicationId, t.mediaId),
    unique('uses_approval').on(t.approvalId, t.mediaId),
  ],
);

export const publicEvents = pgTable(
  'public_events',
  {
    ...recordFields(),
    ...scope(),
    position: bigint('position', {
      mode: 'number',
    }).generatedAlwaysAsIdentity(),
    type: text('event_type').notNull(),
    resourceId: uuid('resource_id').notNull(),
    resourceVersion: bigint('resource_version', { mode: 'number' }).notNull(),
    accountId: uuid('social_account_id'),
    body: text('body').notNull(),
  },
  (t) => [
    ...scoped('public_event', t),
    unique().on(t.brandId, t.resourceId, t.resourceVersion, t.type),
    index('event_feed').on(t.workspaceId, t.environment, t.position),
    index('event_retention').on(t.createdAt),
    check('event_version', sql`resource_version>0 and version=1`),
  ],
);
export const hooks = pgTable(
  'webhook_endpoints',
  {
    ...recordFields(),
    ...scope(),
    apiKeyId: uuid('api_key_id')
      .notNull()
      .references(() => apiKeys.id),
    grantId: uuid('grant_id').notNull(),
    url: text('url').notNull(),
    events: text('event_types').array().notNull(),
    status: text('status').notNull().default('active'),
    sealed: text('secret_ciphertext'),
    previous: text('previous_ciphertext'),
    overlapUntil: date('overlap_until'),
    failedSince: date('failed_since'),
  },
  (t) => [
    ...scoped('hook', t),
    foreignKey({
      name: 'hook_authority',
      columns: [t.environment, t.apiKeyId],
      foreignColumns: [apiKeys.environment, apiKeys.id],
    }),
    page('hook', t),
    check(
      'hook_valid',
      sql`status in ('active','paused','disabled','revoked') and (status='revoked')=(secret_ciphertext is null) and cardinality(event_types)>0 and (previous_ciphertext is null)=(overlap_until is null)`,
    ),
  ],
);
export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    ...recordFields(),
    ...scope(),
    endpointId: uuid('endpoint_id').notNull(),
    eventId: uuid('event_id').notNull(),
    replay: integer('replay_number').notNull().default(0),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempt_count').notNull().default(0),
    nextAt: date('next_attempt_at').notNull().defaultNow(),
    deliveredAt: date('delivered_at'),
  },
  (t) => [
    ...scoped('hook_delivery', t),
    foreignKey({
      name: 'delivery_hook',
      columns: [...key(t), t.endpointId],
      foreignColumns: [...key(hooks), hooks.id],
    }),
    foreignKey({
      name: 'delivery_event',
      columns: [...key(t), t.eventId],
      foreignColumns: [...key(publicEvents), publicEvents.id],
    }),
    unique().on(t.eventId, t.endpointId, t.replay),
    index('hook_due')
      .on(t.nextAt)
      .where(sql`status in ('pending','delivering','retry')`),
    index('hook_history').on(t.endpointId, t.createdAt, t.id),
    index('delivery_retention')
      .on(t.createdAt)
      .where(sql`status in ('delivered','dead','cancelled')`),
    index('delivery_cursor').on(
      t.endpointId,
      sql`date_trunc('milliseconds', ${t.createdAt} at time zone 'UTC')`,
      t.id,
    ),
    check(
      'hook_delivery_valid',
      sql`status in ('pending','delivering','retry','delivered','dead','cancelled') and attempt_count between 0 and 8 and replay_number>=0 and (status='delivered')=(delivered_at is not null)`,
    ),
  ],
);
export const hookAttempts = pgTable(
  'webhook_delivery_attempts',
  {
    ...recordFields(),
    deliveryId: uuid('delivery_id')
      .notNull()
      .references(() => webhookDeliveries.id),
    ordinal: integer('ordinal').notNull(),
    result: text('result').notNull().default('started'),
    httpStatus: integer('http_status'),
    finishedAt: date('finished_at'),
  },
  (t) => [
    unique().on(t.deliveryId, t.ordinal),
    check(
      'hook_attempt_valid',
      sql`ordinal between 1 and 8 and version>0 and (result='started')=(finished_at is null)`,
    ),
  ],
);
export const transfers = pgTable(
  'brand_transfers',
  {
    ...recordFields(),
    ...scope(),
    destinationWorkspaceId: uuid('destination_workspace_id').notNull(),
    destinationId: uuid('destination_id').notNull(),
    sourceOwner: uuid('source_owner')
      .notNull()
      .references(() => users.id),
    targetOwner: uuid('target_owner')
      .notNull()
      .references(() => users.id),
    sourceKey: uuid('source_key')
      .notNull()
      .references(() => apiKeys.id),
    targetKey: uuid('target_key').references(() => apiKeys.id),
    manifest: jsonb('manifest').notNull(),
    stagedDigest: text('staged_digest'),
    digest: text('digest').notNull(),
    status: text('status').notNull().default('proposed'),
  },
  (t) => [
    ...scoped('transfer', t),
    unique('transfer_target_key').on(
      t.destinationWorkspaceId,
      t.environment,
      t.destinationId,
      t.id,
    ),
    check(
      'transfer_staged',
      sql`status not in ('staged','completed') or staged_digest is not null`,
    ),
    foreignKey({
      name: 'transfer_destination',
      columns: [t.destinationWorkspaceId, t.environment, t.destinationId],
      foreignColumns: [brands.workspaceId, brands.environment, brands.id],
    }),
    uniqueIndex('transfer_open')
      .on(t.brandId)
      .where(sql`status not in ('completed','aborted')`),
    check(
      'transfer_valid',
      sql`workspace_id<>destination_workspace_id and status in ('proposed','accepted','staged','completed','aborted') and (status in ('proposed','aborted') or target_key is not null)`,
    ),
  ],
);
export const brandHistory = pgTable(
  'brand_history',
  {
    ...recordFields(),
    ...scope(),
    transferId: uuid('transfer_id')
      .notNull()
      .references(() => transfers.id),
    originId: uuid('origin_id').notNull(),
    kind: text('kind').notNull(),
    data: jsonb('data').notNull(),
  },
  (t) => [
    ...scoped('import', t),
    foreignKey({
      name: 'history_destination',
      columns: [...key(t), t.transferId],
      foreignColumns: [
        transfers.destinationWorkspaceId,
        transfers.environment,
        transfers.destinationId,
        transfers.id,
      ],
    }),
    unique().on(t.transferId, t.kind, t.originId),
    page('import', t),
    cursorOrder('history', t),
  ],
);

export const recoveries = pgTable(
  'restore_sessions',
  {
    ...recordFields(),
    environment: text('environment', { enum: ['test', 'live'] }).notNull(),
    recoveryPoint: date('recovery_point').notNull(),
    stoppedAt: date('stopped_at').notNull(),
    quarantined: integer('quarantined').notNull(),
    releasedAt: date('released_at'),
    reviewId: uuid('review_id'),
  },
  (t) => [
    uniqueIndex('restore_open')
      .on(t.environment)
      .where(sql`released_at is null`),
    check(
      'restore_state',
      sql`environment in ('test','live') and version>0 and quarantined>=0 and recovery_point<=stopped_at and (released_at is null)=(review_id is null)`,
    ),
  ],
);
// Sin claves foráneas ni contenido: demuestra qué se borró y cuándo.
export const erasures = pgTable(
  'erasures',
  {
    ...recordFields(),
    scope: text('scope').notNull(),
    resourceId: uuid('resource_id').notNull(),
    workspaceId: uuid('workspace_id').notNull(),
    // Número de la solicitud del titular. No admite datos personales.
    reference: text('reference').notNull(),
    status: text('status').notNull(),
    summary: jsonb('summary').notNull(),
    completedAt: date('completed_at'),
  },
  (t) => [
    unique('erasure_target').on(t.scope, t.resourceId),
    check(
      'erasure_state',
      sql`scope in ('workspace','post','media','account') and status in ('waiting_outcome','completed') and (status='completed')=(completed_at is not null) and reference ~ '^[A-Za-z0-9._-]{1,64}$' and version>0`,
    ),
  ],
);
