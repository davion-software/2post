import { z } from 'zod';
import {
  AccessError,
  missing,
  invalid,
  type Command,
} from '../application/access.js';
import type { PageInput } from '../application/pagination.js';
import { grantSchema, issueSchema, named } from './context.schemas.js';

export function command(
  method: string,
  resource: string,
  id: string | undefined,
  body: unknown,
  match?: string,
  page: PageInput = {},
): Command {
  if (id && !z.uuid().safeParse(id).success) missing();
  switch (method + ' ' + resource + (id ? '/:id' : '')) {
    case 'GET agents':
      return { op: 'listAgents', page };
    case 'GET api-keys':
      return { op: 'listKeys', page };
    case 'GET grants':
      return { op: 'listGrants', page };
    case 'POST brands':
      return { op: 'createBrand', ...named.parse(body) };
    case 'POST agents':
      return { op: 'createAgent', ...named.parse(body) };
    case 'POST api-keys': {
      const { expiresAt, ...key } = issueSchema.parse(body);
      return {
        op: 'issueKey',
        ...key,
        expiresAt: expiresAt ? new Date(expiresAt) : undefined,
      };
    }
    case 'POST grants': {
      const { expiresAt, ...grant } = grantSchema.parse(body);
      return {
        op: 'grant',
        input: {
          ...grant,
          expiresAt: expiresAt ? new Date(expiresAt) : undefined,
        },
      };
    }
    case 'PATCH agents/:id':
      z.strictObject({ status: z.literal('disabled') }).parse(body);
      return { op: 'disableAgent', id: id! };
    case 'DELETE api-keys/:id':
      return { op: 'revokeKey', id: id! };
    case 'DELETE grants/:id':
      return { op: 'revokeGrant', id: id! };
    case 'PATCH brands/:id': {
      if (!match) throw new AccessError(428, 'precondition_required');
      if (
        !/^"[1-9]\d*"$/.test(match) ||
        !Number.isSafeInteger(Number(match.slice(1, -1)))
      )
        invalid();
      return {
        op: 'renameBrand',
        id: id!,
        ...named.parse(body),
        version: Number(match.slice(1, -1)),
      };
    }
    default:
      return missing();
  }
}
