import { z } from 'zod';
const token = z.string().min(32).max(256);
export const reviewerCommand = z.discriminatedUnion('operation', [
  z.strictObject({
    operation: z.literal('enrollReviewer'),
    brandId: z.uuid(),
    userId: z.uuid().optional(),
  }),
  z.strictObject({
    operation: z.literal('revokeReviewer'),
    reviewerId: z.uuid(),
  }),
]);
export const proofSchema = z.strictObject({
  purpose: z.enum(['enroll', 'view', 'approved', 'rejected']),
  reason: z.string().trim().min(1).max(500).optional(),
  ticket: token.optional(),
  challenge: token.optional(),
  proof: z.looseObject({ id: z.string().min(1) }).optional(),
});
export type Proof = z.infer<typeof proofSchema>;
export abstract class HumanReview {
  abstract perform(id: string, input: Proof, origin: string): Promise<unknown>;
}
