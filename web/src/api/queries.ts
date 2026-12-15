import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { setCurrentPerson, useCurrentPerson } from '../identity';
import { api, ApiError, type Schemas, unwrap } from './client';

// TanStack Query hooks, one per API call. Keys start with the person's id,
// so switching person never shows the previous person's data.

function usePersonKey(): string {
  return useCurrentPerson()?.id ?? 'nobody';
}

/** Retries only answers that a retry can change: no answer, or the database waking up. */
function retryTransient(failures: number, error: unknown): boolean {
  return failures < 3 && error instanceof ApiError && (error.status === 0 || error.status === 503);
}

export function useHealth() {
  return useQuery({
    queryKey: ['health'],
    queryFn: () => unwrap(api.GET('/v1/health')),
    // A database that scales to zero can take a few seconds to wake.
    retry: (failures, error) => failures < 5 && retryTransient(0, error),
    retryDelay: 1500,
    refetchInterval: 60_000,
  });
}

export function useMe() {
  const person = usePersonKey();
  return useQuery({
    queryKey: [person, 'me'],
    queryFn: () => unwrap(api.GET('/v1/me')),
    enabled: person !== 'nobody',
    retry: retryTransient,
  });
}

export function useUsers() {
  const person = usePersonKey();
  return useQuery({
    queryKey: [person, 'users'],
    queryFn: () => unwrap(api.GET('/v1/users')),
    retry: retryTransient,
  });
}

/** Picks who you are (W2). The previous person's answers are dropped, so they never show for the new one. */
export function useSwitchPerson() {
  const client = useQueryClient();
  return (id: string | null) => {
    setCurrentPerson(id);
    client.removeQueries({ predicate: (query) => query.queryKey[0] !== 'health' });
  };
}

/** After a write, everything this person sees may have changed: stock, lists, order steps. */
function useRefreshAll() {
  const client = useQueryClient();
  return () => client.invalidateQueries();
}

// Stores, orders and delivery jobs (SPEC section 6).

export function useStores(filter: { lat?: number; lng?: number; supplier?: 'me' } = {}) {
  const person = usePersonKey();
  return useQuery({
    queryKey: [person, 'stores', filter],
    queryFn: () => unwrap(api.GET('/v1/stores', { params: { query: { ...filter, limit: 50 } } })),
    retry: retryTransient,
  });
}

export function useProducts(storeId: string | null, q = '') {
  const person = usePersonKey();
  return useQuery({
    queryKey: [person, 'products', storeId, q],
    queryFn: () =>
      unwrap(
        api.GET('/v1/stores/{id}/products', {
          params: { path: { id: storeId ?? '' }, query: { ...(q ? { q } : {}), limit: 50 } },
        }),
      ),
    enabled: storeId !== null,
    retry: retryTransient,
  });
}

export function useStoreOrders(storeId: string | null) {
  const person = usePersonKey();
  return useQuery({
    queryKey: [person, 'store-orders', storeId],
    queryFn: () =>
      unwrap(api.GET('/v1/stores/{id}/orders', { params: { path: { id: storeId ?? '' }, query: { limit: 50 } } })),
    enabled: storeId !== null,
    retry: retryTransient,
  });
}

export function useMyOrders() {
  const person = usePersonKey();
  return useQuery({
    queryKey: [person, 'my-orders'],
    queryFn: () => unwrap(api.GET('/v1/me/orders', { params: { query: { limit: 50 } } })),
    retry: retryTransient,
  });
}

export function useJobs() {
  const person = usePersonKey();
  return useQuery({
    queryKey: [person, 'jobs'],
    queryFn: () => unwrap(api.GET('/v1/jobs')),
    retry: retryTransient,
  });
}

export function useCreateProduct(storeId: string) {
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: (body: Schemas['CreateProductInput']) =>
      unwrap(api.POST('/v1/stores/{id}/products', { params: { path: { id: storeId } }, body })),
    onSuccess: refresh,
  });
}

export function useRestock(productId: string) {
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: (quantity: number) =>
      unwrap(api.POST('/v1/products/{id}/restock', { params: { path: { id: productId } }, body: { quantity } })),
    onSettled: refresh,
  });
}

/**
 * The caller names the order with its own id (R2) and sends the same id when
 * it tries again, so a resend never orders twice.
 */
export function usePlaceOrder() {
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: ({ orderId, body }: { orderId: string; body: Schemas['PlaceOrderInput'] }) =>
      unwrap(api.PUT('/v1/orders/{orderId}', { params: { path: { orderId } }, body })),
    onSettled: refresh,
  });
}

export function useCancelOrder(orderId: string) {
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: () => unwrap(api.DELETE('/v1/orders/{orderId}', { params: { path: { orderId } } })),
    onSettled: refresh,
  });
}

/** The store's answer to an order: confirmed (it becomes a job) or declined (the stock goes back). */
export function useAnswerOrder(orderId: string) {
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: (answer: 'confirmed' | 'declined') =>
      answer === 'confirmed'
        ? unwrap(api.PUT('/v1/orders/{orderId}/confirmed', { params: { path: { orderId } } }))
        : unwrap(api.PUT('/v1/orders/{orderId}/declined', { params: { path: { orderId } } })),
    onSettled: refresh,
  });
}

/** One step of a delivery job: take it, pick it up, deliver it. */
export function useJobStep(orderId: string) {
  const refresh = useRefreshAll();
  return useMutation({
    mutationFn: (step: 'driver' | 'picked-up' | 'delivered') => {
      const options = { params: { path: { orderId } } };
      if (step === 'driver') return unwrap(api.PUT('/v1/jobs/{orderId}/driver', options));
      if (step === 'picked-up') return unwrap(api.PUT('/v1/jobs/{orderId}/picked-up', options));
      return unwrap(api.PUT('/v1/jobs/{orderId}/delivered', options));
    },
    onSettled: refresh,
  });
}
