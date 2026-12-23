import { fail } from '../modules/publishing/publishing.contracts.js';

// Cada proceso reparte su memoria entre las imágenes. Sin este límite, unas pocas cargas a la vez lo agotan.
export class ImageSlots {
  private active = 0;
  private readonly queue: (() => void)[] = [];

  constructor(
    private readonly size: number,
    private readonly waiting: number,
  ) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active < this.size) this.active++;
    else {
      if (this.queue.length >= this.waiting)
        fail('media_busy', 503, { retryAfter: 5 });
      // Quien termina cede su plaza, por eso el contador no cambia.
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    try {
      return await work();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }
}
