// Ningún trabajo del bucle debe durar tanto. Las consultas y los envíos tienen sus propios límites.
const stallAfterMs = 5 * 60000;

export class LoopWatch {
  private readonly started = new Map<symbol, number>();
  constructor(private readonly now: () => number = () => performance.now()) {}

  track<T>(run: Promise<T>): Promise<T> {
    const id = Symbol();
    this.started.set(id, this.now());
    return run.finally(() => this.started.delete(id));
  }

  // Un fallo de PostgreSQL termina con error y no cuenta como bloqueo. Reiniciar no lo resolvería.
  get stalled() {
    const oldest = Math.min(...this.started.values());
    return this.now() - oldest > stallAfterMs;
  }
}
