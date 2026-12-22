import { metrics } from '@opentelemetry/api';

// El proceso que instala el MeterProvider decide el destino de los datos.
// Sin proveedor, los instrumentos de la API de OpenTelemetry son inertes.
export function queueMetrics() {
  const meter = metrics.getMeter('2post.worker');
  return {
    depth: meter.createGauge('2post.queue.depth'),
    due: meter.createGauge('2post.queue.due'),
    age: meter.createGauge('2post.queue.oldest_seconds'),
    expired: meter.createGauge('2post.leases.expired'),
  };
}
export const transitions = metrics
  .getMeter('2post.worker')
  .createCounter('2post.publication.transitions');
export function httpDuration() {
  return metrics
    .getMeter('2post.api')
    .createHistogram('http.server.request.duration', {
      unit: 's',
    });
}

export function databaseProbeDuration() {
  return metrics
    .getMeter('2post.postgres')
    .createHistogram('2post.database.probe.duration', {
      unit: 's',
    });
}
export const webhookMetrics = {
  pending: metrics
    .getMeter('2post.worker')
    .createGauge('2post.webhook.pending'),
  results: metrics
    .getMeter('2post.worker')
    .createCounter('2post.webhook.results'),
};
