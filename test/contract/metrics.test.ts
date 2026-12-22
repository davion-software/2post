import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { expect, it } from 'vite-plus/test';
import { createApiApplication, loadConfig } from '../helpers/compiled.js';

it('records request and probe durations without identifiers or secrets', async () => {
  const exporter = new InMemoryMetricExporter(
    AggregationTemporality.CUMULATIVE,
  );
  const provider = new MeterProvider({
    readers: [new PeriodicExportingMetricReader({ exporter })],
  });
  metrics.setGlobalMeterProvider(provider);
  try {
    const app = await createApiApplication(
      loadConfig({
        DATABASE_URL: 'postgresql://local:secret-value@127.0.0.1:1/unavailable',
        LOG_LEVEL: 'silent',
        DATABASE_CONNECT_TIMEOUT_MS: '100',
      }),
    );
    try {
      await app.init();
      const res = await app.inject({
        method: 'GET',
        url: '/health/ready?token=secret-value',
        headers: { authorization: 'Bearer secret-value' },
      });
      expect(res.statusCode).toBe(503);
      await app.inject({ method: 'GET', url: '/secret-value' });
      await provider.forceFlush();
      const recorded = exporter
        .getMetrics()
        .flatMap((r) => r.scopeMetrics.flatMap((s) => s.metrics));
      const points = recorded.flatMap((m) =>
        m.dataPoints.map((p) => p.attributes),
      );
      expect(points).toContainEqual({
        'http.request.method': 'GET',
        'http.route': '/health/ready',
        'http.response.status_code': 503,
      });
      expect(points).toContainEqual({ result: 'down' });
      expect(JSON.stringify(points)).not.toContain('secret-value');
    } finally {
      await app.close();
    }
  } finally {
    metrics.disable();
    await provider.shutdown();
  }
});
