// Ejemplos de la referencia. La prueba de contrato los valida con los esquemas de cada operación.
const brandId = '0b0e6f0a-6c0e-4d0a-9a51-2d1f3b0e8c11';
const accountId = '7d3c1f52-2f7b-4a55-8a0e-5a1f0c9d2e34';
const agentId = '3f9a2b10-8c4d-4e6f-9b21-6c7d8e9f0a12';
const mediaId = '5e8d4c3b-1a2f-4b6c-8d7e-9f0a1b2c3d4e';
const content = { text: 'Hola desde 2post' };
const targets = [{ accountId }];
const scheduledAt = '2027-01-15T09:00:00-05:00';
const timeZone = 'America/Lima';

/** @type {Record<string, object>} */
export const requestExamples = {
  createBrand: { name: 'Mamiro' },
  renameBrand: { name: 'Mamiro Perú' },
  createAgent: { name: 'Asistente' },
  disableAgent: { status: 'disabled' },
  issueKey: { name: 'Asistente local', agentId },
  createGrant: { agentId, brandId, action: 'publish', autonomy: 'direct' },
  import_image: {
    sourceUrl: 'https://example.com/foto.jpg',
    altText: 'La Tierra vista desde el espacio',
  },
  update_media: { saved: true, name: 'Lanzamiento', tags: ['campaña'] },
  prepare_image_variant: { mimeType: 'image/png', maxWidth: 1200 },
  copy_media: { destinationBrandId: brandId },
  create_connect_link: { brandId, network: 'bluesky' },
  create_test_account: { brandId, network: 'bluesky', behavior: 'success' },
  set_default: { isDefault: true },
  set_autonomy: {
    default: 'approval_required',
    accounts: { [accountId]: 'direct' },
  },
  create_post: {
    brandId,
    content: { ...content, media: [{ mediaId, altText: 'La Tierra' }] },
    overrides: { linkedin: { text: 'Versión para LinkedIn' } },
  },
  update_post: { content },
  set_post_retention: { archiveAfter90Days: true },
  validate_post: { targets },
  validate_direct: { brandId, content, targets: [{ network: 'bluesky' }] },
  publish_post: { postVersion: 1, targets },
  schedule_post: { postVersion: 1, targets, scheduledAt, timeZone },
  publish: { brandId, content, targets },
  update_scheduled_publication: { scheduledAt, timeZone },
  retry_publication: {
    acknowledgeDuplicateRisk: true,
    reason: 'Comprobé en la cuenta que no se publicó',
  },
  resolve_publication: {
    outcome: 'published',
    externalUrl: 'https://bsky.app/profile/ejemplo/post/3abc',
    reason: 'La publicación aparece en el perfil',
  },
  create_webhook: {
    brandId,
    url: 'https://example.com/webhooks/2post',
    events: ['publication.published', 'publication.failed'],
  },
  update_webhook: { events: ['*'] },
  replay_event: { eventId: '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d' },
  propose_transfer: {
    brandId,
    destinationWorkspaceId: 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f',
    operationId: 'd2e3f4a5-b6c7-4d8e-9f0a-1b2c3d4e5f60',
  },
  accept_transfer: { digest: '0'.repeat(64) },
};

/** @type {Record<400|401|403|404|409|412|413|422|428|429|503, [type: string, code: string, details?: object]>} */
export const errorExamples = {
  400: ['invalid_request', 'invalid_cursor'],
  401: ['authentication', 'invalid_api_key'],
  403: ['permission', 'insufficient_scope'],
  404: ['not_found', 'not_found'],
  409: ['conflict', 'idempotency_request_in_progress'],
  412: ['conflict', 'precondition_failed'],
  413: ['invalid_request', 'media_too_large'],
  422: [
    'invalid_request',
    'invalid_request',
    { fields: [{ field: 'name', reason: 'required' }] },
  ],
  428: ['invalid_request', 'precondition_required'],
  429: ['rate_limited', 'rate_limited', { retryAfter: 12 }],
  503: ['internal', 'service_unavailable'],
};
