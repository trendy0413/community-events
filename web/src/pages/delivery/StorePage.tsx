import { useState } from 'react';
import { Loader2, PackagePlus, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { Schemas } from '../../api/client';
import { explain, fieldErrors } from '../../api/problems';
import {
  useAnswerOrder,
  useCreateProduct,
  useProducts,
  useRestock,
  useStoreOrders,
  useStores,
} from '../../api/queries';
import { showProblem } from '../../components/notify';
import { ProblemNotice } from '../../components/ProblemNotice';
import { CardsSkeleton, EmptyState, LoadProblem, PageTitle } from '../../components/States';
import { proofStoreIds } from '../../demo/people';
import { moment } from '../../lib/format';
import { money } from '../../lib/format';
import { OrderLines, OrderStatusBadge } from './parts';

export function StorePage() {
  const stores = useStores({ supplier: 'me' });
  const mine = stores.data?.stores.filter((store) => !proofStoreIds.has(store.id)) ?? [];
  return (
    <div className="space-y-6">
      <PageTitle title="My stores">
        <p className="max-w-md text-sm text-muted-foreground">
          Confirm an order and it becomes a job for drivers. Decline it and the items go back on the shelf.
        </p>
      </PageTitle>
      {stores.isPending && <CardsSkeleton count={2} />}
      {stores.isError && <LoadProblem error={stores.error} action="load" />}
      {stores.isSuccess &&
        (mine.length === 0 ? (
          <EmptyState title="No stores of yours">Switch to a supplier to run a store.</EmptyState>
        ) : (
          <div className="space-y-12">
            {mine.map((store) => (
              <StoreSection key={store.id} store={store} />
            ))}
          </div>
        ))}
    </div>
  );
}

function StoreSection({ store }: { store: Schemas['Store'] }) {
  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold tracking-tight">{store.name}</h2>
        <p className="text-sm text-muted-foreground">{store.address}</p>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <IncomingOrders storeId={store.id} />
        <StoreCatalog storeId={store.id} />
      </div>
    </section>
  );
}

function IncomingOrders({ storeId }: { storeId: string }) {
  const orders = useStoreOrders(storeId);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Orders</CardTitle>
      </CardHeader>
      <CardContent>
        {orders.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
        {orders.isError && <ProblemNotice error={orders.error} action="see-store-orders" />}
        {orders.isSuccess &&
          (orders.data.orders.length === 0 ? (
            <p className="text-sm text-muted-foreground">No orders yet.</p>
          ) : (
            <ul className="divide-y text-sm">
              {orders.data.orders.map((order) => (
                <OrderItem key={order.id} order={order} />
              ))}
            </ul>
          ))}
      </CardContent>
    </Card>
  );
}

function OrderItem({ order }: { order: Schemas['Order'] }) {
  const answer = useAnswerOrder(order.id);
  const send = (to: 'confirmed' | 'declined') => {
    answer.mutate(to, {
      onSuccess: () => toast.success(to === 'confirmed' ? 'Confirmed. Drivers can take it now.' : 'Declined.'),
      onError: (error) => {
        showProblem(error, 'answer-order');
      },
    });
  };
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{order.contractor.name}</span>
        <OrderStatusBadge status={order.status} driver={order.driver} />
        <span className="ml-auto text-muted-foreground">{money(order.itemsCents)}</span>
      </div>
      <OrderLines lines={order.lines} />
      <p className="text-xs text-muted-foreground">
        To {order.jobsite.address} · {moment(order.createdAt)}
      </p>
      {order.status === 'placed' && (
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={answer.isPending}
            onClick={() => {
              send('confirmed');
            }}
          >
            {answer.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
            Confirm
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={answer.isPending}
            onClick={() => {
              send('declined');
            }}
          >
            Decline
          </Button>
        </div>
      )}
    </li>
  );
}

function StoreCatalog({ storeId }: { storeId: string }) {
  const products = useProducts(storeId);
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle className="text-base">Catalog</CardTitle>
        <NewProductDialog storeId={storeId} />
      </CardHeader>
      <CardContent>
        {products.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
        {products.isError && <ProblemNotice error={products.error} action="load" />}
        {products.isSuccess &&
          (products.data.products.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing in the catalog yet.</p>
          ) : (
            <ul className="divide-y text-sm">
              {products.data.products.map((product) => (
                <ProductItem key={product.id} product={product} />
              ))}
            </ul>
          ))}
      </CardContent>
    </Card>
  );
}

const RESTOCK_BY = 10;

function ProductItem({ product }: { product: Schemas['Product'] }) {
  const restock = useRestock(product.id);
  return (
    <li className="flex items-center gap-3 py-2">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{product.name}</p>
        <p className="text-muted-foreground">
          {money(product.priceCents)} per {product.unit} · {product.stock} on the shelf
        </p>
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={restock.isPending}
        onClick={() => {
          restock.mutate(RESTOCK_BY, {
            onSuccess: () => toast.success(`Added ${RESTOCK_BY} ${product.unit} of ${product.name}.`),
            onError: (error) => {
              showProblem(error, 'restock');
            },
          });
        }}
      >
        {restock.isPending ? (
          <Loader2 className="animate-spin" aria-hidden="true" />
        ) : (
          <PackagePlus aria-hidden="true" />
        )}
        +{RESTOCK_BY}
      </Button>
    </li>
  );
}

const FIELDS = ['name', 'unit', 'priceCents', 'stock'];

/** Adds a product. The form checks nothing itself (W1); the server's field errors show next to the fields. */
function NewProductDialog({ storeId }: { storeId: string }) {
  const [open, setOpen] = useState(false);
  const create = useCreateProduct(storeId);
  const errors = fieldErrors(create.error);
  const otherErrors = Object.entries(errors).filter(([field]) => !FIELDS.includes(field));
  const failedOtherwise = create.isError && Object.keys(errors).length === 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) create.reset();
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus aria-hidden="true" /> Add product
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a product</DialogTitle>
          <DialogDescription>Contractors near the store can order it as soon as it is saved.</DialogDescription>
        </DialogHeader>
        <form
          id={`new-product-${storeId}`}
          className="space-y-4"
          noValidate
          onSubmit={(submitted) => {
            submitted.preventDefault();
            const form = new FormData(submitted.currentTarget);
            const text = (name: string) => {
              const value = form.get(name);
              return typeof value === 'string' ? value : '';
            };
            create.mutate(
              {
                name: text('name'),
                unit: text('unit'),
                // Dollars as typed, sent as cents; the server checks the range (R10).
                priceCents: Math.round(Number(text('price')) * 100),
                stock: Number(text('stock')),
              },
              {
                onSuccess: (product) => {
                  toast.success(`Added ${product.name}.`);
                  setOpen(false);
                  create.reset();
                },
                onError: (error) => {
                  if (Object.keys(fieldErrors(error)).length === 0) toast.error(explain(error, 'add-product').title);
                },
              },
            );
          }}
        >
          <Field id={`${storeId}-name`} label="Name" error={errors.name}>
            <Input id={`${storeId}-name`} name="name" placeholder="Deck screws, 3 in" autoComplete="off" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field id={`${storeId}-unit`} label="Unit" error={errors.unit}>
              <Input id={`${storeId}-unit`} name="unit" placeholder="box" autoComplete="off" />
            </Field>
            <Field id={`${storeId}-price`} label="Price ($)" error={errors.priceCents}>
              <Input id={`${storeId}-price`} name="price" type="number" step="0.01" inputMode="decimal" />
            </Field>
            <Field id={`${storeId}-stock`} label="On the shelf" error={errors.stock}>
              <Input id={`${storeId}-stock`} name="stock" type="number" inputMode="numeric" />
            </Field>
          </div>
          {otherErrors.length > 0 && (
            <ul className="text-sm text-destructive">
              {otherErrors.map(([field, message]) => (
                <li key={field}>
                  {field}: {message}
                </li>
              ))}
            </ul>
          )}
          {failedOtherwise && <ProblemNotice error={create.error} action="add-product" />}
        </form>
        <DialogFooter>
          <Button type="submit" form={`new-product-${storeId}`} disabled={create.isPending}>
            {create.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
            Add product
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
