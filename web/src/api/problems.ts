import { ApiError } from './client';

// The server's answers in plain words, in one place. The text explains what
// the server decided (SPEC sections 4 and 7); it never decides anything (W1).

export type Action =
  | 'load'
  | 'see-users'
  | 'add-product'
  | 'restock'
  | 'see-store-orders'
  | 'answer-order'
  | 'place-order'
  | 'cancel-order'
  | 'my-orders'
  | 'work-jobs';

export interface Explanation {
  /** Plain words for the visitor. */
  title: string;
  /** The server's own detail, when it sent one. */
  detail: string | null;
  /** For example "409 OUT_OF_STOCK", so the real answer stays visible. */
  answer: string;
}

const FORBIDDEN: Record<Action, string> = {
  load: 'This person may not see this.',
  'see-users': 'Only admins can see all users.',
  'add-product': "Only the store's supplier can add to its catalog.",
  restock: "Only the store's supplier can restock it.",
  'see-store-orders': "Only the store's supplier and admins can see its orders.",
  'answer-order': "Only the store's supplier can confirm or decline its orders.",
  'place-order': 'Only contractors can order.',
  'cancel-order': 'Only the contractor who placed an order can cancel it.',
  'my-orders': 'Only contractors have orders.',
  'work-jobs': 'Only drivers can take and deliver jobs, and only their own.',
};

const BY_CODE: Record<string, string> = {
  VALIDATION_FAILED: 'Some fields need a fix.',
  UNAUTHENTICATED: 'Pick a demo person first.',
  OUT_OF_STOCK: 'Not enough on the shelf.',
  ORDER_ID_IN_USE:
    'An earlier send of this order was already placed as a different order. Check My orders, then try again.',
  ORDER_CLAIMED: 'A driver has already taken this delivery, so it can no longer be cancelled.',
  ORDER_NOT_PLACED: 'This order has moved on, so that answer no longer applies.',
  JOB_TAKEN: 'Another driver took this job first.',
  JOB_NOT_OPEN: 'This order is not an open job: the store has not confirmed it, or it was cancelled.',
  JOB_NOT_PICKED_UP: 'Pick the delivery up at the store first.',
  INTERNAL_ERROR: 'The server had a problem. Please try again.',
};

const NOT_FOUND: Partial<Record<Action, string>> = {
  'add-product': 'This store does not exist.',
  restock: 'This product does not exist.',
  'see-store-orders': 'This store does not exist.',
  'answer-order': 'This order does not exist.',
  'place-order': 'This store, or a product in the order, does not exist in its catalog.',
  'cancel-order': 'This order does not exist.',
  'work-jobs': 'This delivery job does not exist.',
};

const BY_STATUS: Record<number, string> = {
  0: 'The server could not be reached. Check your connection and try again.',
  429: 'Too many requests from your network. Wait a minute, then try again.',
  503: 'The database is not answering. Try again in a moment.',
};

export function explain(error: unknown, action: Action): Explanation {
  if (!(error instanceof ApiError)) {
    return { title: 'Something went wrong in the page.', detail: null, answer: 'no answer' };
  }
  const code = error.problem?.code ?? null;
  let title: string;
  if (code === 'FORBIDDEN') title = FORBIDDEN[action];
  else if (code === 'NOT_FOUND') title = NOT_FOUND[action] ?? 'It does not exist.';
  else title = (code && BY_CODE[code]) ?? BY_STATUS[error.status] ?? 'Something went wrong.';

  // For a validation error, the first field and its reason say more than
  // "The request has invalid fields".
  const firstField = error.problem?.errors?.[0];
  return {
    title,
    detail: firstField ? `${firstField.field}: ${firstField.message}` : (error.problem?.detail ?? null),
    answer: error.status === 0 ? 'no answer' : [error.status, code].filter(Boolean).join(' '),
  };
}

/** Field messages from a VALIDATION_FAILED answer, by field name: the first message for each field. */
export function fieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError) || error.problem?.code !== 'VALIDATION_FAILED') return {};
  const byField: Record<string, string> = {};
  for (const item of error.problem.errors ?? []) byField[item.field] ??= item.message;
  return byField;
}
