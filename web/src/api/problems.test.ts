import { describe, expect, it } from 'vitest';
import { ApiError, type Problem } from './client';
import { explain, fieldErrors } from './problems';

const problem = (code: Problem['code'], extra: Partial<Problem> = {}): Problem => ({
  type: 'about:blank',
  title: 'x',
  status: 400,
  code,
  detail: 'Server detail.',
  ...extra,
});

describe('problems', () => {
  it('explains a refusal in words that fit the action, with the real answer', () => {
    const forbidden = new ApiError(403, problem('FORBIDDEN', { status: 403 }));

    expect(explain(forbidden, 'place-order')).toEqual({
      title: 'Only contractors can order.',
      detail: 'Server detail.',
      answer: '403 FORBIDDEN',
    });
    expect(explain(forbidden, 'see-store-orders').title).toBe(
      "Only the store's supplier and admins can see its orders.",
    );
    expect(explain(new ApiError(409, problem('ORDER_CLAIMED')), 'cancel-order').title).toBe(
      'A driver has already taken this delivery, so it can no longer be cancelled.',
    );
  });

  it('explains answers that are not problem+json by their status', () => {
    expect(explain(new ApiError(429, null), 'place-order')).toMatchObject({ answer: '429', detail: null });
    expect(explain(new ApiError(0, null), 'load').answer).toBe('no answer');
  });

  it('keeps the first message for each field', () => {
    const error = new ApiError(
      400,
      problem('VALIDATION_FAILED', {
        errors: [
          { field: 'jobsite.lat', message: 'Invalid number' },
          { field: 'jobsite.lat', message: 'Must be at most 90' },
          { field: 'lines', message: 'Must have at least 1 item' },
        ],
      }),
    );

    expect(fieldErrors(error)).toEqual({ 'jobsite.lat': 'Invalid number', lines: 'Must have at least 1 item' });
    expect(fieldErrors(new ApiError(409, problem('OUT_OF_STOCK')))).toEqual({});
  });
});
