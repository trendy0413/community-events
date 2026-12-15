import type { Role } from '../db/schema.js';
import { DomainError } from '../http/errors.js';

// Who may do what (SPEC section 4). Every
// /v1 route except /v1/health calls authorize() with one of these actions
// before it reads or changes anything the actor may not see. Owner checks
// first read the owner from the database, never from the request.

export interface Actor {
  id: string;
  name: string;
  email: string;
  roles: Role[];
}

export type Action =
  | 'me:read'
  | 'user:list'
  | 'store:read'
  | 'store:manage'
  | 'store:list-orders'
  | 'order:own'
  | 'job:work';

/** The store an action is about, when the answer depends on who runs it. */
export interface OwnedResource {
  /** The store's supplier. */
  ownerId: string;
}

export function can(actor: Actor, action: Action, resource?: OwnedResource): boolean {
  const has = (role: Role) => actor.roles.includes(role);
  const owns = resource !== undefined && resource.ownerId === actor.id;

  switch (action) {
    case 'me:read':
    case 'store:read':
      return true;
    case 'user:list':
      return has('admin');
    case 'store:manage':
      return has('supplier') && owns;
    case 'store:list-orders':
      return has('admin') || (has('supplier') && owns);
    case 'order:own':
      return has('contractor');
    case 'job:work':
      return has('driver');
    default: {
      // An action added to the type but not to this switch is a compile
      // error here; at runtime it fails the request instead of allowing it.
      const unhandled: never = action;
      throw new Error(`can(): no rule for action ${String(unhandled)}`);
    }
  }
}

export function authorize(actor: Actor, action: Action, resource?: OwnedResource): void {
  if (!can(actor, action, resource)) {
    throw new DomainError('FORBIDDEN', 'You are not allowed to do this.');
  }
}
