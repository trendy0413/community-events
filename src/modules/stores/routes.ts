import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { actorOf } from '../../auth/devAuth.js';
import { authorize } from '../../auth/policy.js';
import type { Db } from '../../db/client.js';
import { DomainError } from '../../http/errors.js';
import { problems } from '../../http/schemas.js';
import {
  findProductOwner,
  findStoreOwner,
  findStoreView,
  insertProduct,
  listProducts,
  listStoreViews,
  restockProduct,
} from './repository.js';
import {
  CreateProductBody,
  ListProductsQuery,
  ListStoresQuery,
  ProductIdParams,
  ProductListResponse,
  ProductResponse,
  RestockBody,
  StoreIdParams,
  StoreListResponse,
  StoreResponse,
} from './schemas.js';

// Stores and their catalogs (SPEC section 6). Anyone signed in can browse;
// only the store's supplier changes its catalog (R6).

const storeNotFound = () => new DomainError('NOT_FOUND', 'This store does not exist.');
const productNotFound = () => new DomainError('NOT_FOUND', 'This product does not exist.');

export const storeRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  app.get(
    '/stores',
    {
      schema: {
        operationId: 'listStores',
        tags: ['stores'],
        summary: 'List stores: nearest first with lat and lng (the jobsite), supplier=me for your own',
        querystring: ListStoresQuery,
        response: { 200: StoreListResponse, ...problems(400, 401, 403) },
      },
    },
    async (request) => {
      const actor = actorOf(request);
      authorize(actor, 'store:read');
      const { lat, lng, supplier, limit } = request.query;
      const stores = await listStoreViews(db, {
        ...(lat !== undefined && lng !== undefined ? { near: { lat, lng } } : {}),
        ...(supplier === 'me' ? { supplierId: actor.id } : {}),
        limit,
      });
      return { stores };
    },
  );

  app.get(
    '/stores/:id',
    {
      schema: {
        operationId: 'getStore',
        tags: ['stores'],
        summary: 'Get one store',
        params: StoreIdParams,
        response: { 200: StoreResponse, ...problems(400, 401, 403, 404) },
      },
    },
    async (request) => {
      authorize(actorOf(request), 'store:read');
      const store = await findStoreView(db, request.params.id);
      if (!store) throw storeNotFound();
      return store;
    },
  );

  app.get(
    '/stores/:id/products',
    {
      schema: {
        operationId: 'listProducts',
        tags: ['stores'],
        summary: "Search a store's catalog by name, with the stock on the shelf",
        params: StoreIdParams,
        querystring: ListProductsQuery,
        response: { 200: ProductListResponse, ...problems(400, 401, 403, 404) },
      },
    },
    async (request) => {
      authorize(actorOf(request), 'store:read');
      if (!(await findStoreOwner(db, request.params.id))) throw storeNotFound();
      return { products: await listProducts(db, request.params.id, request.query) };
    },
  );

  app.post(
    '/stores/:id/products',
    {
      schema: {
        operationId: 'createProduct',
        tags: ['stores'],
        summary: "Add a product to your store's catalog (its supplier). The Location header gives its URL.",
        params: StoreIdParams,
        body: CreateProductBody,
        response: { 201: ProductResponse, ...problems(400, 401, 403, 404) },
      },
    },
    async (request, reply) => {
      const actor = actorOf(request);
      const owner = await findStoreOwner(db, request.params.id);
      if (!owner) throw storeNotFound();
      authorize(actor, 'store:manage', owner);
      const product = await insertProduct(db, request.params.id, request.body);
      return reply.status(201).header('location', `/v1/products/${product.id}`).send(product);
    },
  );

  app.post(
    '/products/:id/restock',
    {
      schema: {
        operationId: 'restockProduct',
        tags: ['stores'],
        summary: 'Put more of a product on the shelf (its store\'s supplier)',
        params: ProductIdParams,
        body: RestockBody,
        response: { 200: ProductResponse, ...problems(400, 401, 403, 404) },
      },
    },
    async (request) => {
      const actor = actorOf(request);
      const owner = await findProductOwner(db, request.params.id);
      if (!owner) throw productNotFound();
      authorize(actor, 'store:manage', owner);
      const product = await restockProduct(db, request.params.id, request.body.quantity);
      if (!product) throw productNotFound();
      return product;
    },
  );
  done();
};
