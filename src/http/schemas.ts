import { z } from 'zod';

// Shared request and response schemas. Zod validates every input, and each
// /v1 route also declares its responses: the server sends only the fields
// listed there, so a new database column never leaks (SPEC section 6).
// `.meta({ id })` names a schema in the OpenAPI contract (src/http/openapi.ts).

export const ProblemSchema = z
  .object({
    type: z.literal('about:blank'),
    title: z.string(),
    status: z.number().int(),
    code: z.enum([
      'VALIDATION_FAILED',
      'UNAUTHENTICATED',
      'FORBIDDEN',
      'NOT_FOUND',
      'OUT_OF_STOCK',
      'ORDER_ID_IN_USE',
      'ORDER_CLAIMED',
      'ORDER_NOT_PLACED',
      'JOB_TAKEN',
      'JOB_NOT_OPEN',
      'JOB_NOT_PICKED_UP',
      'INTERNAL_ERROR',
    ]),
    detail: z.string(),
    errors: z.array(z.object({ field: z.string(), message: z.string() })).optional(),
  })
  .meta({ id: 'Problem', description: 'Error in the problem+json shape (SPEC section 7)' });

const PROBLEM_RESPONSE = {
  description: 'Error (SPEC section 7). Clients switch on `code`.',
  content: { 'application/problem+json': { schema: ProblemSchema } },
};

type ErrorStatus = 400 | 401 | 403 | 404 | 409;

/**
 * Error responses a route can return, plus 500, which any route can. They
 * are declared with the content type the server really sends, so generated
 * clients read error bodies as problem+json.
 */
export function problems<S extends ErrorStatus>(...statuses: S[]): Record<S | 500, typeof PROBLEM_RESPONSE> {
  return Object.fromEntries([...statuses, 500].map((status) => [status, PROBLEM_RESPONSE])) as Record<
    S | 500,
    typeof PROBLEM_RESPONSE
  >;
}

// Lists have no pages beyond this (SPEC section 12), so every list is capped.
export const LimitQuery = z.coerce.number().int().min(1).max(50).default(20);

// PostgreSQL text cannot hold a NUL character; without this check such a
// name would fail in the database (500) instead of here (400).
export const NO_NUL = [(value: string) => !value.includes('\0'), 'Must not contain a NUL character'] as const;

/** A free-text field: trimmed, within limits, no NUL. */
export function text(min: number, max: number) {
  return z.string().trim().min(min).max(max).refine(...NO_NUL);
}

export const Latitude = z.number().min(-90).max(90);
export const Longitude = z.number().min(-180).max(180);
