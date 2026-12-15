import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import type { Schemas } from '../api/client';
import { useStoreOrders, useStores, useUsers } from '../api/queries';
import { PersonAvatar } from '../components/PersonAvatar';
import { ProblemNotice } from '../components/ProblemNotice';
import { EmptyState, PageTitle } from '../components/States';
import { proofStoreIds } from '../demo/people';
import { money } from '../lib/format';
import { OrderStatusBadge } from './delivery/parts';

/** Read-only, like the admin role in this build (SPEC section 2). Others get the server's 403. */
export function AdminPage() {
  const users = useUsers();
  const stores = useStores();
  const shown = stores.data?.stores.filter((store) => !proofStoreIds.has(store.id)) ?? [];

  return (
    <div className="space-y-10">
      <PageTitle title="Admin overview" />
      <section aria-labelledby="users-heading" className="space-y-3">
        <h2 id="users-heading" className="text-lg font-semibold tracking-tight">
          Users
        </h2>
        {users.isPending && <Skeleton className="h-40 rounded-xl" />}
        {users.isError && <ProblemNotice error={users.error} action="see-users" />}
        {users.isSuccess && (
          <ul className="divide-y rounded-xl border">
            {users.data.users.map((user) => (
              <li key={user.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <PersonAvatar name={user.name} roles={user.roles} />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{user.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{user.email}</span>
                </span>
                <span className="flex gap-1">
                  {user.roles.map((role) => (
                    <Badge key={role} variant="secondary">
                      {role}
                    </Badge>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="orders-heading" className="space-y-3">
        <h2 id="orders-heading" className="text-lg font-semibold tracking-tight">
          Orders by store
        </h2>
        {stores.isPending && <Skeleton className="h-24 rounded-xl" />}
        {stores.isError && <ProblemNotice error={stores.error} action="load" />}
        {stores.isSuccess &&
          (shown.length === 0 ? (
            <EmptyState title="No stores yet" />
          ) : (
            <div className="space-y-4">
              {shown.map((store) => (
                <StoreOrders key={store.id} store={store} />
              ))}
            </div>
          ))}
      </section>
    </div>
  );
}

function StoreOrders({ store }: { store: Schemas['Store'] }) {
  const orders = useStoreOrders(store.id);
  return (
    <div className="rounded-xl border">
      <p className="border-b px-4 py-2.5 text-sm font-medium">
        {store.name} <span className="font-normal text-muted-foreground">· {store.supplier.name}</span>
      </p>
      {orders.isPending && <p className="px-4 py-2.5 text-sm text-muted-foreground">Loading…</p>}
      {orders.isError && <ProblemNotice error={orders.error} action="see-store-orders" />}
      {orders.isSuccess &&
        (orders.data.orders.length === 0 ? (
          <p className="px-4 py-2.5 text-sm text-muted-foreground">No orders.</p>
        ) : (
          <ul className="divide-y">
            {orders.data.orders.map((order) => (
              <li key={order.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-sm">
                <span className="font-medium">{order.contractor.name}</span>
                <OrderStatusBadge status={order.status} driver={order.driver} />
                <span className="ml-auto text-xs text-muted-foreground">
                  {money(order.totalCents)} to {order.jobsite.address}
                </span>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}
