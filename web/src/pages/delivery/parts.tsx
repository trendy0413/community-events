import { MapPin, Store } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import type { Schemas } from '../../api/client';
import { money } from '../../lib/format';

type OrderStatus = Schemas['Order']['status'];

const STATUS: Record<OrderStatus, { label: string; className: string }> = {
  placed: { label: 'Waiting for the store', className: 'bg-amber-100 text-amber-900' },
  confirmed: { label: 'Confirmed, waiting for a driver', className: 'bg-sky-100 text-sky-900' },
  claimed: { label: 'Driver on the way to the store', className: 'bg-indigo-100 text-indigo-800' },
  picked_up: { label: 'On the way to the jobsite', className: 'bg-indigo-100 text-indigo-800' },
  delivered: { label: 'Delivered', className: 'bg-success text-success-foreground' },
  cancelled: { label: 'Cancelled', className: 'bg-muted text-muted-foreground' },
  declined: { label: 'Declined by the store', className: 'bg-muted text-muted-foreground' },
};

/** The order's status as the server reported it, in words. */
export function OrderStatusBadge({ status, driver }: { status: OrderStatus; driver?: { name: string } | null }) {
  const { label, className } = STATUS[status];
  const withDriver =
    driver && (status === 'claimed' || status === 'picked_up') ? `${driver.name}: ${label.toLowerCase()}` : label;
  return <Badge className={className}>{withDriver}</Badge>;
}

export function OrderLines({ lines }: { lines: Schemas['Order']['lines'] }) {
  return (
    <ul className="text-sm">
      {lines.map((line) => (
        <li key={line.productId}>
          {line.quantity} × {line.name}{' '}
          <span className="text-muted-foreground">
            ({money(line.unitPriceCents)} per {line.unit})
          </span>
        </li>
      ))}
    </ul>
  );
}

export function Route({ from, to }: { from: { name: string; address: string }; to: { address: string } }) {
  return (
    <div className="space-y-1 text-sm text-muted-foreground">
      <p className="flex items-center gap-1.5">
        <Store className="size-4 shrink-0" aria-hidden="true" />
        {from.name}, {from.address}
      </p>
      <p className="flex items-center gap-1.5">
        <MapPin className="size-4 shrink-0" aria-hidden="true" />
        {to.address}
      </p>
    </div>
  );
}
