import { randomBytes } from 'node:crypto';
import { Controller, Get, Post, Req, Res } from '@nestjs/common';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { HumanReview, proofSchema } from '../review.contracts.js';
import { screen } from './screen.js';

@Controller('review')
export class ReviewController {
  constructor(private readonly service: HumanReview) {}
  @Get(':id')
  show(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    if (!req.publicOrigin && !/^localhost(:\d+)?$/.test(req.headers.host ?? ''))
      return reply.status(403).send();
    const nonce = randomBytes(20).toString('base64');
    return reply
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .header(
        'content-security-policy',
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; connect-src 'self'; img-src data:; script-src 'nonce-" +
          nonce +
          "'; style-src 'nonce-" +
          nonce +
          "'",
      )
      .type('text/html; charset=utf-8')
      .send(screen(nonce));
  }
  @Post(':id')
  async proof(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    reply.header('cache-control', 'no-store');
    const { host, origin } = req.headers;
    if (
      !origin ||
      (!req.publicOrigin && (!host || !/^localhost(:\d+)?$/.test(host))) ||
      origin !== (req.publicOrigin ?? 'http://' + host) ||
      req.headers.authorization
    )
      return reply.status(403).send();
    try {
      const { id } = z.object({ id: z.uuid() }).parse(req.params);
      const data = await this.service.perform(
        id,
        proofSchema.parse(req.body),
        origin,
      );
      return reply.status(200).send(data);
    } catch {
      return reply
        .status(403)
        .send({ error: { code: 'review_verification_failed' } });
    }
  }
}
