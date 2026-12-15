import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { actorOf } from '../../auth/devAuth.js';
import { authorize } from '../../auth/policy.js';
import type { Db } from '../../db/client.js';
import { DomainError } from '../../http/errors.js';
import { problems } from '../../http/schemas.js';
import { findStoreOwner } from '../stores/repository.js';
import { StoreIdParams } from '../stores/schemas.js';
import { findJobView, findOrderStoreOwner, findOrderView, listMyJobs, listOpenJobs, listOrders } from './repository.js';
import {
  JobBoardResponse,
  JobResponse,
  ListOrdersQuery,
  OrderIdParams,
  OrderListResponse,
  OrderResponse,
  PlaceOrderBody,
} from './schemas.js';
import { cancelOrder, claim, confirmOrder, declineOrder, markDelivered, pickUp, placeOrder } from './service.js';

// On-demand orders and delivery jobs (SPEC section 6). Writes are PUT and
// DELETE on ids the client knows, so a phone on a jobsite can resend them
// safely.

const storeNotFound = () => new DomainError('NOT_FOUND', 'This store does not exist.');
const orderNotFound = () => new DomainError('NOT_FOUND', 'This order does not exist.');

export const orderRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  app.put(
    '/orders/:orderId',
    {
      schema: {
        operationId: 'placeOrder',
        tags: ['orders'],
        summary: 'Order items from a store to your jobsite, under your own order id (201 new, 200 the same order again)',
        params: OrderIdParams,
        body: PlaceOrderBody,
        response: { 200: OrderResponse, 201: OrderResponse, ...problems(400, 401, 403, 404, 409) },
      },
    },
    async (request, reply) => {
      const actor = actorOf(request);
      authorize(actor, 'order:own');
      const { created } = await placeOrder(db, request.params.orderId, actor.id, request.body);
      const order = await findOrderView(db, request.params.orderId);
      if (!order) throw orderNotFound();
      return reply.status(created ? 201 : 200).send(order);
    },
  );

  app.delete(
    '/orders/:orderId',
    {
      schema: {
        operationId: 'cancelOrder',
        tags: ['orders'],
        summary: 'Cancel your order until a driver takes it (204, also when already cancelled)',
        params: OrderIdParams,
        response: { 204: z.null().describe('Cancelled, or already cancelled'), ...problems(400, 401, 403, 404, 409) },
      },
    },
    async (request, reply) => {
      const actor = actorOf(request);
      authorize(actor, 'order:own');
      await cancelOrder(db, request.params.orderId, actor.id);
      return reply.status(204).send(null);
    },
  );

  app.get(
    '/me/orders',
    {
      schema: {
        operationId: 'listMyOrders',
        tags: ['orders'],
        summary: 'Your orders, newest first (contractors)',
        querystring: ListOrdersQuery,
        response: { 200: OrderListResponse, ...problems(400, 401, 403) },
      },
    },
    async (request) => {
      const actor = actorOf(request);
      authorize(actor, 'order:own');
      return { orders: await listOrders(db, { contractorId: actor.id, limit: request.query.limit }) };
    },
  );

  app.get(
    '/stores/:id/orders',
    {
      schema: {
        operationId: 'listStoreOrders',
        tags: ['orders'],
        summary: "A store's incoming orders, newest first (its supplier and admins)",
        params: StoreIdParams,
        querystring: ListOrdersQuery,
        response: { 200: OrderListResponse, ...problems(400, 401, 403, 404) },
      },
    },
    async (request) => {
      const actor = actorOf(request);
      const owner = await findStoreOwner(db, request.params.id);
      if (!owner) throw storeNotFound();
      authorize(actor, 'store:list-orders', owner);
      return { orders: await listOrders(db, { storeId: request.params.id, limit: request.query.limit }) };
    },
  );

  /** The store's supplier answers an order: the owner check reads the order's store. */
  async function authorizeSupplier(actor: ReturnType<typeof actorOf>, orderId: string): Promise<void> {
    const owner = await findOrderStoreOwner(db, orderId);
    if (!owner) throw orderNotFound();
    authorize(actor, 'store:manage', owner);
  }

  app.put(
    '/orders/:orderId/confirmed',
    {
      schema: {
        operationId: 'confirmOrder',
        tags: ['orders'],
        summary: 'Confirm an order: the items are being got ready and drivers can take the job (its store\'s supplier)',
        params: OrderIdParams,
        response: { 200: OrderResponse, ...problems(400, 401, 403, 404, 409) },
      },
    },
    async (request) => {
      await authorizeSupplier(actorOf(request), request.params.orderId);
      await confirmOrder(db, request.params.orderId);
      const order = await findOrderView(db, request.params.orderId);
      if (!order) throw orderNotFound();
      return order;
    },
  );

  app.put(
    '/orders/:orderId/declined',
    {
      schema: {
        operationId: 'declineOrder',
        tags: ['orders'],
        summary: 'Decline an order the store cannot fill; its stock goes back on the shelf (its store\'s supplier)',
        params: OrderIdParams,
        response: { 200: OrderResponse, ...problems(400, 401, 403, 404, 409) },
      },
    },
    async (request) => {
      await authorizeSupplier(actorOf(request), request.params.orderId);
      await declineOrder(db, request.params.orderId);
      const order = await findOrderView(db, request.params.orderId);
      if (!order) throw orderNotFound();
      return order;
    },
  );

  app.get(
    '/jobs',
    {
      schema: {
        operationId: 'listJobs',
        tags: ['jobs'],
        summary: 'Confirmed deliveries nobody has taken, and yours (drivers)',
        response: { 200: JobBoardResponse, ...problems(401, 403) },
      },
    },
    async (request) => {
      const actor = actorOf(request);
      authorize(actor, 'job:work');
      const [open, mine] = await Promise.all([listOpenJobs(db), listMyJobs(db, actor.id)]);
      return { open, mine };
    },
  );

  const jobStep = (
    path: string,
    operationId: string,
    summary: string,
    run: (db: Db, orderId: string, driverId: string) => Promise<void>,
  ) =>
    app.put(
      path,
      {
        schema: {
          operationId,
          tags: ['jobs'],
          summary,
          params: OrderIdParams,
          response: { 200: JobResponse, ...problems(400, 401, 403, 404, 409) },
        },
      },
      async (request) => {
        const actor = actorOf(request);
        authorize(actor, 'job:work');
        await run(db, request.params.orderId, actor.id);
        const job = await findJobView(db, request.params.orderId);
        if (!job) throw orderNotFound();
        return job;
      },
    );

  jobStep('/jobs/:orderId/driver', 'claimJob', 'Take a delivery job. Exactly one driver gets it; taking it again is fine.', claim);
  jobStep('/jobs/:orderId/picked-up', 'pickUpJob', 'Mark your job picked up at the store', pickUp);
  jobStep('/jobs/:orderId/delivered', 'markJobDelivered', 'Mark your job delivered at the jobsite', markDelivered);
  done();
};
