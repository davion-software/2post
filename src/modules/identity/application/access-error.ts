export class AccessError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly scope?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(code);
  }
}
