// Textos públicos por código. El código es estable; el texto puede cambiar.
export const errorMessages: Record<string, string> = {
  // Acceso
  invalid_api_key:
    'Falta la clave o no es válida. Envía Authorization: Bearer con una clave vigente.',
  api_key_expired: 'La clave ha caducado. Emite una nueva.',
  insufficient_scope:
    'La clave no tiene el permiso indicado en scope para este recurso.',
  account_not_allowed_for_key: 'La clave no puede usar esta cuenta.',
  administrative_rest_required:
    'Esta operación requiere una clave administrativa por REST.',
  agent_required:
    'Esta operación requiere la clave de un agente, no una administrativa.',
  last_admin_key: 'No se puede revocar la última clave administrativa vigente.',
  invalid_origin: 'El origen de la petición no está permitido.',
  draft_only: 'El agente solo puede preparar borradores en esta cuenta.',
  // Petición
  invalid_request:
    'La petición no es válida. Revisa el cuerpo, los parámetros y las cabeceras.',
  invalid_json: 'El cuerpo no es un JSON válido.',
  payload_too_large: 'El cuerpo supera el tamaño máximo permitido.',
  unsupported_media_type:
    'El tipo de contenido no está admitido. Usa application/json.',
  not_found: 'El recurso no existe o la clave no tiene acceso a él.',
  route_not_found: 'La ruta no existe. Comprueba el método y la dirección.',
  invalid_cursor:
    'El cursor no es válido para esta consulta. Reinicia el listado sin cursor.',
  workspace_required:
    'La clave accede a varios espacios. Indica cuál con X-Workspace-Id o workspaceId.',
  brand_required: 'Indica brandId.',
  brand_mismatch: 'La cuenta o el recurso pertenece a otra marca.',
  // Idempotencia y versiones
  idempotency_key_required:
    'Falta la clave de idempotencia. Envía Idempotency-Key en REST o idempotencyKey en MCP.',
  idempotency_key_invalid:
    'La clave de idempotencia debe tener entre 16 y 128 caracteres válidos.',
  idempotency_key_reused:
    'La clave de idempotencia ya se usó con otra petición. Usa una nueva para otra intención.',
  idempotency_request_in_progress:
    'Una petición con la misma clave sigue en curso. Repítela en unos segundos con la misma clave.',
  precondition_required:
    'Falta la versión que editas. Envía If-Match en REST o expectedVersion en MCP.',
  precondition_failed:
    'El recurso ha cambiado. Léelo de nuevo y repite la edición con su versión actual.',
  post_version_conflict:
    'La versión del borrador no es la actual. Recupéralo y revisa el cambio antes de enviar.',
  // Contenido y destinos
  content_required: 'El destino necesita texto o una imagen.',
  content_invalid_for_network:
    'El contenido no cumple los límites de una red. Consulta details.targets.',
  duplicate_target: 'La misma cuenta aparece más de una vez en los destinos.',
  account_selection_required:
    'No hay una cuenta predeterminada disponible para esa red. Indica accountId.',
  account_not_active: 'La cuenta no está activa. Reconéctala o elige otra.',
  account_unavailable: 'La cuenta no está disponible para esta marca.',
  account_mismatch: 'La cuenta autorizada no es la que se quería reconectar.',
  account_limit: 'El espacio no tiene plazas de cuenta disponibles.',
  account_type_unavailable:
    'Este tipo de cuenta todavía no se puede conectar. Usa personal.',
  network_unavailable: 'La red no está disponible en este entorno.',
  scheduled_at_invalid:
    'La hora no es válida. Usa RFC 3339 con offset, por ejemplo 2027-01-15T09:00:00-05:00.',
  scheduled_at_too_soon:
    'La hora debe estar al menos 60 segundos en el futuro.',
  scheduled_at_too_far: 'La hora no puede superar los 365 días.',
  time_zone_invalid:
    'La zona horaria no es válida. Usa un nombre IANA, por ejemplo America/Lima.',
  time_zone_offset_mismatch:
    'El offset de la hora no corresponde a la zona horaria en esa fecha.',
  // Imágenes
  media_invalid:
    'La imagen o su referencia no es válida. Se admite una imagen JPEG, PNG o WebP sin animación.',
  media_invalid_for_network: 'La imagen no cumple los límites de la red.',
  media_too_large: 'La imagen supera el tamaño o los píxeles permitidos.',
  media_not_found: 'La imagen no existe en esta marca o ha caducado.',
  media_not_ready: 'La imagen todavía no está disponible.',
  media_same_brand:
    'La imagen ya pertenece a esta marca. Reutiliza su mediaId.',
  media_variant_unchanged:
    'La imagen ya cumple lo que pides. Usa su mediaId o indica otro formato o un tamaño menor.',
  media_variant_source:
    'Una variante no sirve como punto de partida. Usa la imagen original, indicada en sourceMediaId.',
  media_background_required:
    'La imagen tiene transparencia y JPEG no la admite. Indica background, por ejemplo #FFFFFF.',
  media_sources_required:
    'Es una variante. Repite con includeSources: true para copiar también su imagen de partida.',
  media_url_not_allowed:
    'La URL de la imagen debe ser HTTPS pública, en el puerto 443 y sin credenciales.',
  media_fetch_failed:
    'No se pudo descargar la imagen. Comprueba que la URL la abre sin iniciar sesión.',
  media_busy: 'Hay demasiadas imágenes en proceso. Repite en unos segundos.',
  media_upload_failed: 'La red no aceptó la carga de la imagen.',
  media_reconnect_required:
    'La cuenta no autorizó subir imágenes. Reconéctala.',
  // Envíos
  publication_already_active:
    'Ya hay un envío activo de este borrador para la cuenta.',
  already_published_to_account:
    'Este borrador ya se publicó en la cuenta. Usa allowRepublish para repetirlo.',
  publication_in_progress: 'El envío ya está en curso.',
  publication_not_cancellable: 'El envío ya no se puede cancelar.',
  publication_not_editable: 'El envío ya no se puede reprogramar.',
  publication_not_retryable: 'El envío no se puede reintentar en este estado.',
  publication_not_unknown: 'El envío no tiene un resultado incierto.',
  publication_changed: 'El envío cambió durante la operación. Consúltalo.',
  post_has_publications: 'El borrador tiene envíos y no se puede borrar.',
  post_retention_unavailable:
    'El archivo requiere al menos un envío y ninguna aprobación pendiente.',
  duplicate_risk_not_acknowledged:
    'El resultado anterior es incierto. Comprueba la cuenta y confirma el riesgo de duplicado.',
  evidence_required: 'Falta la evidencia que confirma el resultado.',
  invalid_intent: 'La intención guardada ya no es válida. Vuelve a prepararla.',
  invalid_snapshot: 'El contenido guardado del envío no es válido.',
  // Aprobaciones
  approval_not_pending: 'La solicitud de aprobación ya no está pendiente.',
  policy_changed: 'Las reglas de aprobación cambiaron. Solicítala de nuevo.',
  review_verification_failed: 'No se pudo verificar a la persona revisora.',
  // Conexión
  connect_expired: 'El enlace de conexión ha caducado. Crea otro.',
  consent_denied: 'La persona no autorizó la conexión.',
  oauth_failed: 'La red no completó la autorización. Crea otro enlace.',
  authorization_failed: 'No se pudo completar la autorización con la red.',
  // Límites y consumo
  rate_limited: 'Demasiadas peticiones. Espera lo que indica Retry-After.',
  publication_quota_exceeded:
    'El espacio agotó sus publicaciones de este ciclo.',
  network_quota_exceeded: 'El espacio agotó su cuota para esta red.',
  provider_budget_exhausted:
    'El presupuesto global de la red está agotado. Contacta con el operador.',
  plan_limit_exceeded: 'El plan del espacio no incluye esta red.',
  insufficient_x_balance: 'El saldo de X no cubre este envío.',
  price_changed: 'El precio de X cambió. Valida de nuevo antes de enviar.',
  storage_limit_exceeded: 'El espacio no tiene almacenamiento suficiente.',
  subscription_inactive: 'La suscripción no está activa.',
  reservation_required: 'Falta la reserva de capacidad.',
  // Webhooks y transferencias
  webhook_url_invalid: 'La URL debe ser HTTPS pública en el puerto 443.',
  webhook_dns_failed: 'No se pudo resolver el dominio del receptor.',
  webhook_inactive: 'El receptor no está activo.',
  webhook_revoked: 'El receptor está revocado.',
  webhook_already_created:
    'El receptor ya existe. Consulta details.endpointId y rota el secreto si perdiste la primera respuesta.',
  rotation_in_progress: 'Ya hay una rotación de secreto en curso.',
  invalid_destination: 'El espacio de destino no es válido.',
  transfer_busy: 'La marca tiene trabajo en curso. Repite al terminar.',
  transfer_changed: 'El inventario cambió. Revisa la transferencia.',
  transfer_completed: 'La transferencia ya está completada.',
  transfer_conflict: 'Ya existe otra transferencia para esta marca.',
  transfer_copy_changed: 'La copia no coincide con el inventario aceptado.',
  transfer_identity_conflict:
    'El destino ya conserva una de las cuentas sociales de la marca.',
  transfer_not_accepted: 'El destinatario aún no aceptó la transferencia.',
  transfer_state_conflict:
    'La transferencia no admite esta operación en su estado actual.',
  restore_in_progress:
    'El entorno está en recuperación y no admite envíos nuevos.',
  // Ejecución
  provider_rejected: 'La red rechazó la publicación.',
  rejected_before_creation: 'La red rechazó la petición antes de publicar.',
  provider_rate_limited: 'La red limitó el ritmo de envíos.',
  account_reconnect_required:
    'La red ya no acepta la autorización de la cuenta. Reconéctala.',
  reconnect_required:
    'La red ya no acepta la autorización de la cuenta. Reconéctala.',
  retries_exhausted: 'Se agotaron los reintentos sin publicar.',
  outcome_unknown:
    'No se sabe si la red publicó. Comprueba la cuenta antes de reintentar.',
  restore_uncertain:
    'Una recuperación dejó el resultado incierto. Comprueba la cuenta antes de reintentar.',
  evidence_erased:
    'Se borraron los datos antes de confirmar si la red había publicado.',
  erasure_pending: 'Hay un borrado en curso para este destino.',
  erasure_not_found: 'No existe ese elemento o ya se borró.',
  erasure_changed:
    'Los datos cambiaron desde la vista previa. Repite planErasure y confirma el nuevo resumen.',
  erasure_unresolved:
    'Hay envíos sin resultado confirmado. Resuélvelos o repite con acceptUnknown: true.',
  erasure_transfer_open:
    'Hay una transferencia de marca abierta. Complétala o cancélala antes.',
  resolved_not_published: 'Se confirmó manualmente que no se publicó.',
  schedule_missed: 'El envío venció fuera del margen permitido y no se hizo.',
  credential_changed: 'La autorización de la cuenta cambió durante el envío.',
  credential_read_failed: 'No se pudo leer la autorización de la cuenta.',
  credential_unreadable:
    'La autorización guardada no es legible. Reconecta la cuenta.',
  refresh_in_progress: 'La autorización de la cuenta se está renovando.',
  refresh_postponed: 'La renovación de la autorización se aplazó.',
  refresh_uncertain:
    'No se pudo confirmar la renovación de la autorización. Reconecta la cuenta.',
  // Servicio
  service_unavailable: 'El servicio no está disponible. Repite más tarde.',
};
export const errorMessage = (code: string) => errorMessages[code] ?? code;

// Repetir más tarde puede bastar, sin cambiar la cuenta ni el contenido.
const temporary = new Set([
  'provider_rate_limited',
  'rejected_before_creation',
  'media_upload_failed',
  'retries_exhausted',
  'schedule_missed',
  'credential_read_failed',
  'refresh_in_progress',
  'refresh_postponed',
]);
export function executionError(row: {
  // Estado de la publicación o resultado del intento.
  status: string | null;
  errorCode: string | null;
  attribution: string | null;
  occurredAt: Date;
}) {
  const code =
    row.errorCode ?? (row.status === 'unknown' ? 'outcome_unknown' : null);
  if (!code) return null;
  return {
    code,
    message: errorMessage(code),
    attribution: row.attribution,
    retryable: temporary.has(code),
    occurredAt: row.occurredAt,
  };
}

type Issue = {
  code: string;
  path: PropertyKey[];
  keys?: string[];
  values?: unknown[];
};
// Nombra campos y opciones. Nunca incluye los valores recibidos.
export function invalidFields(issues: readonly Issue[]) {
  return issues.slice(0, 10).flatMap((issue) => {
    const path = issue.path.map(String);
    if (issue.code === 'unrecognized_keys')
      return (issue.keys ?? []).slice(0, 10).map((key) => ({
        field: [...path, key.slice(0, 64)].join('.'),
        reason: 'unrecognized',
      }));
    const field = path.join('.') || 'body';
    return issue.code === 'invalid_value'
      ? [{ field, reason: 'invalid_value', allowed: issue.values }]
      : [{ field, reason: issue.code }];
  });
}
