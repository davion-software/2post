import { createHash } from 'node:crypto';
import { AccessError } from './access-error.js';

export type PageInput = { limit?: number; cursor?: string };
const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function invalidCursor(): never {
  throw new AccessError(400, 'invalid_cursor');
}
// La huella detecta un cursor usado con otra consulta o permiso. No protege ningún dato:
// quien lista vuelve a buscar el elemento entre los que puede ver.
export function pager(binding: unknown, { limit = 20, cursor }: PageInput) {
  const seal = (id: string) =>
    id +
    '.' +
    createHash('sha256')
      .update(JSON.stringify([binding, id]))
      .digest('base64url');
  const after = cursor?.split('.')[0];
  if (after !== undefined && (!uuid.test(after) || cursor !== seal(after)))
    invalidCursor();
  return {
    after,
    size: limit + 1,
    close: <T extends { id: string }>(rows: T[]) => {
      const data = rows.slice(0, limit);
      const last = data.at(-1);
      const more = rows.length > limit && last;
      return { data, nextCursor: more ? seal(last.id) : null };
    },
  };
}
export function pageOf<T extends { id: string }>(
  items: T[],
  binding: unknown,
  input: PageInput,
) {
  const { after, close } = pager(binding, input);
  if (!after) return close(items);
  const at = items.findIndex((item) => item.id === after);
  if (at < 0) invalidCursor();
  return close(items.slice(at + 1));
}
