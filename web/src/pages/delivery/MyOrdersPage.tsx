import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Schemas } from '../../api/client';
import { useCancelOrder, useMyOrders } from '../../api/queries';
import { showProblem } from '../../components/notify';
import { EmptyState, LoadProblem, PageTitle } from '../../components/States';
import { moment } from '../../lib/format';
import { money } from '../../lib/format';
import { OrderLines, OrderStatusBadge, Route } from './parts';

export function MyOrdersPage() {
  const orders = useMyOrders();
  return (
    <div className="space-y-6">
      <PageTitle title="My orders">
        <p className="text-sm text-muted-foreground">Each order goes from one store to one jobsite, with one driver.</p>
      </PageTitle>
      {orders.isPending && <Skeleton className="h-40 rounded-xl" />}
      {orders.isError && <LoadProblem error={orders.error} action="my-orders" />}
      {orders.isSuccess &&
        (orders.data.orders.length === 0 ? (
          <EmptyState title="No orders yet">Order from a store near your jobsite.</EmptyState>
        ) : (
          <ul className="divide-y rounded-xl border">
            {orders.data.orders.map((order) => (
              <OrderRow key={order.id} order={order} />
            ))}
          </ul>
        ))}
    </div>
  );
}

function OrderRow({ order }: { order: Schemas['Order'] }) {
  const cancel = useCancelOrder(order.id);
  return (
    <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{money(order.totalCents)}</span>
          <OrderStatusBadge status={order.status} driver={order.driver} />
        </div>
        <OrderLines lines={order.lines} />
        <Route from={order.store} to={order.jobsite} />
        <p className="text-xs text-muted-foreground">
          Items {money(order.itemsCents)} + delivery {money(order.deliveryFeeCents)} · ordered {moment(order.createdAt)}
        </p>
      </div>
      {/* Offered while a driver may have it too: the server decides whether it is too late (R3) and says why it refuses. */}
      {(order.status === 'placed' || order.status === 'confirmed' || order.status === 'claimed') && (
        <Button
          variant="outline"
          disabled={cancel.isPending}
          onClick={() => {
            cancel.mutate(undefined, {
              onSuccess: () => toast.success('Order cancelled. The items are back on the shelf.'),
              onError: (error) => {
                showProblem(error, 'cancel-order');
              },
            });
          }}
        >
          {cancel.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
          Cancel order
        </Button>
      )}
    </li>
  );
}
