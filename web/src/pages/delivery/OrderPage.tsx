import { useState } from 'react';
import { Loader2, Minus, Plus, Search } from 'lucide-react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { Schemas } from '../../api/client';
import { usePlaceOrder, useProducts, useStores } from '../../api/queries';
import { showProblem } from '../../components/notify';
import { CardsSkeleton, EmptyState, LoadProblem, PageTitle } from '../../components/States';
import { jobsites, proofStoreIds } from '../../demo/people';
import { money } from '../../lib/format';

type Cart = Record<string, number>;

export function OrderPage() {
  const [siteIndex, setSiteIndex] = useState(0);
  const jobsite = jobsites[siteIndex] ?? jobsites[0];
  const [storeId, setStoreId] = useState<string | null>(null);
  const stores = useStores(jobsite ? { lat: jobsite.lat, lng: jobsite.lng } : {});
  const shown = stores.data?.stores.filter((store) => !proofStoreIds.has(store.id)) ?? [];
  const store = shown.find((s) => s.id === storeId) ?? null;

  return (
    <div className="space-y-8">
      <PageTitle title="Order to the jobsite">
        <p className="max-w-md text-sm text-muted-foreground">
          Pick where the crew is, then a supply store near it. A driver brings the order to the site.
        </p>
      </PageTitle>

      <section className="max-w-xl space-y-2">
        <Label htmlFor="jobsite">Jobsite</Label>
        <Select
          value={String(siteIndex)}
          onValueChange={(value) => {
            setSiteIndex(Number(value));
            setStoreId(null);
          }}
        >
          <SelectTrigger id="jobsite" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {jobsites.map((site, index) => (
              <SelectItem key={site.address} value={String(index)}>
                {site.address}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold tracking-tight">Stores near this jobsite</h2>
        {stores.isPending && <CardsSkeleton count={3} />}
        {stores.isError && <LoadProblem error={stores.error} action="load" />}
        {stores.isSuccess &&
          (shown.length === 0 ? (
            <EmptyState title="No stores yet" />
          ) : (
            <ul className="grid gap-3 sm:grid-cols-3">
              {shown.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setStoreId(s.id);
                    }}
                    aria-pressed={s.id === storeId}
                    className="h-full w-full rounded-xl border p-4 text-left transition-colors hover:bg-muted aria-pressed:border-primary aria-pressed:bg-muted"
                  >
                    <span className="block font-medium">{s.name}</span>
                    <span className="block text-sm text-muted-foreground">{s.address}</span>
                    {s.distanceKm !== null && (
                      <Badge variant="secondary" className="mt-2">
                        {s.distanceKm} km away
                      </Badge>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          ))}
      </section>

      {store && jobsite && <Catalog key={`${store.id}:${jobsite.address}`} store={store} jobsite={jobsite} />}
    </div>
  );
}

function Catalog({ store, jobsite }: { store: Schemas['Store']; jobsite: Schemas['JobsiteInput'] }) {
  const [q, setQ] = useState('');
  const [cart, setCart] = useState<Cart>({});
  // One id per order the crew means to place, so a resend after a lost answer is the same order (R2).
  const [orderId, setOrderId] = useState(() => crypto.randomUUID());
  const products = useProducts(store.id, q.trim());
  const place = usePlaceOrder();
  const navigate = useNavigate();
  const lines = Object.entries(cart)
    .filter(([, quantity]) => quantity > 0)
    .map(([productId, quantity]) => ({ productId, quantity }));

  const change = (productId: string, by: number) => {
    setCart((current) => ({ ...current, [productId]: Math.max(0, Math.min(99, (current[productId] ?? 0) + by)) }));
  };

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-lg font-semibold tracking-tight">{store.name}</h2>
        <div className="relative w-full sm:w-64">
          <Search className="absolute top-2.5 left-2.5 size-4 text-muted-foreground" aria-hidden="true" />
          <Input
            aria-label="Search the catalog"
            placeholder="Search: screws, PVC, drywall…"
            className="pl-8"
            value={q}
            onChange={(event) => {
              setQ(event.target.value);
            }}
          />
        </div>
      </div>
      {products.isPending && <CardsSkeleton count={3} />}
      {products.isError && <LoadProblem error={products.error} action="load" />}
      {products.isSuccess &&
        (products.data.products.length === 0 ? (
          <EmptyState title="Nothing matches" />
        ) : (
          <ul className="divide-y rounded-xl border">
            {products.data.products.map((product) => (
              <li key={product.id} className="flex flex-wrap items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{product.name}</p>
                  <p className="text-sm text-muted-foreground">
                    {money(product.priceCents)} per {product.unit} · {product.stock} on the shelf
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="icon"
                    variant="outline"
                    aria-label={`One less ${product.name}`}
                    onClick={() => {
                      change(product.id, -1);
                    }}
                  >
                    <Minus />
                  </Button>
                  <span className="w-6 text-center tabular-nums" aria-live="polite">
                    {cart[product.id] ?? 0}
                  </span>
                  <Button
                    size="icon"
                    variant="outline"
                    aria-label={`One more ${product.name}`}
                    onClick={() => {
                      change(product.id, 1);
                    }}
                  >
                    <Plus />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        ))}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Deliver to {jobsite.address}</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          {lines.length === 0
            ? 'Add items above. The store checks its shelf when you place the order.'
            : `${lines.length} item${lines.length === 1 ? '' : 's'} in the order. The total, with the delivery fee, comes back from the server.`}
        </CardContent>
        <CardFooter>
          <Button
            disabled={lines.length === 0 || place.isPending}
            onClick={() => {
              place.mutate(
                { orderId, body: { storeId: store.id, lines, jobsite } },
                {
                  onSuccess: (order) => {
                    toast.success(`Order placed: ${money(order.totalCents)} with delivery.`);
                    setCart({});
                    setOrderId(crypto.randomUUID());
                    void navigate('/orders');
                  },
                  onError: (error) => {
                    showProblem(error, 'place-order');
                  },
                },
              );
            }}
          >
            {place.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
            Place order
          </Button>
        </CardFooter>
      </Card>
    </section>
  );
}
