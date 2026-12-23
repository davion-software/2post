import { expect, it } from 'vite-plus/test';
import { LoopWatch } from '../helpers/compiled.js';

it('solo declara bloqueado un trabajo que no termina en cinco minutos', async () => {
  let now = 0;
  const watch = new LoopWatch(() => now);
  expect(watch.stalled).toBe(false);
  let finish!: () => void;
  const hung = watch.track(new Promise<void>((resolve) => (finish = resolve)));
  await expect(
    watch.track(Promise.reject(new Error('PostgreSQL down'))),
  ).rejects.toThrow();
  now = 5 * 60000;
  expect(watch.stalled).toBe(false);
  now++;
  expect(watch.stalled).toBe(true);
  finish();
  await hung;
  expect(watch.stalled).toBe(false);
});
