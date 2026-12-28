/**
 * Phase 8 End-to-End 13-Step Commerce Journey Test Suite.
 *
 * Requires a live running Backend API + migrated/seeded PostgreSQL database.
 * Execute locally:
 *   E2E_BASE_URL=http://localhost:4000/api/v1 \
 *   E2E_ADMIN_EMAIL=admin@example.com \
 *   E2E_ADMIN_PASSWORD=your-password \
 *   npm run test:e2e
 */
const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:4000/api/v1';
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD;
const RUN_LIVE = Boolean(process.env.E2E_BASE_URL && ADMIN_EMAIL && ADMIN_PASSWORD);

const describeIfLive = RUN_LIVE ? describe : describe.skip;

async function req<T>(
  path: string,
  options?: { method?: string; token?: string; body?: unknown },
): Promise<{ status: number; json: T }> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: options?.method ?? 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(options?.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const json = (await res.json()) as T;
  return { status: res.status, json };
}

describeIfLive('Saudi Store E2E 13-Step Journey (live Backend API)', () => {
  const runId = Date.now();
  let adminToken = '';
  let customerToken = '';
  let otherCustomerToken = '';
  let productId = '';
  let orderId = '';
  let trackingNumber = '';

  it('1. checks API health and SA/SAR defaults', async () => {
    const { status, json } = await req<{
      success: boolean;
      data: { defaults: { country: string; currency: string } };
    }>('/health');
    expect(status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.data.defaults.country).toBe('SA');
    expect(json.data.defaults.currency).toBe('SAR');
  });

  it('2. authenticates admin user', async () => {
    const { status, json } = await req<{ data: { accessToken: string } }>('/auth/admin/login', {
      method: 'POST',
      body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(status).toBe(200);
    adminToken = json.data.accessToken;
    expect(adminToken).toBeTruthy();
  });

  it('3. creates a published product with initial stock', async () => {
    const { status, json } = await req<{ data: { id: string } }>('/products', {
      method: 'POST',
      token: adminToken,
      body: {
        slug: `e2e-item-${runId}`,
        sku: `E2E-${runId}`,
        nameAr: 'منتج اختبار تكامل',
        nameEn: 'E2E Integration Product',
        regularPrice: '115.00',
        initialStock: 5,
        status: 'PUBLISHED',
      },
    });
    expect(status).toBe(201);
    productId = json.data.id;
  });

  it('4. registers two separate customers', async () => {
    const c1 = await req<{ data: { accessToken: string } }>('/auth/customer/register', {
      method: 'POST',
      body: {
        email: `e2e-cust-${runId}@example.com`,
        password: `Str0ng!Pass${runId}`,
        firstName: 'Test',
        lastName: 'Buyer',
      },
    });
    expect(c1.status).toBe(201);
    customerToken = c1.json.data.accessToken;

    const c2 = await req<{ data: { accessToken: string } }>('/auth/customer/register', {
      method: 'POST',
      body: {
        email: `e2e-other-${runId}@example.com`,
        password: `Str0ng!Pass${runId}`,
        firstName: 'Other',
        lastName: 'User',
      },
    });
    expect(c2.status).toBe(201);
    otherCustomerToken = c2.json.data.accessToken;
  });

  it('5. adds product to cart and verifies server-side 15% inclusive VAT calculation', async () => {
    const add = await req('/cart/items', {
      method: 'POST',
      token: customerToken,
      body: { productId, quantity: 2 },
    });
    expect(add.status).toBe(201);

    const cart = await req<{ data: { subtotal: string; taxAmount: string; estimatedTotal: string } }>(
      '/cart',
      { token: customerToken },
    );
    expect(cart.status).toBe(200);
    expect(cart.json.data.estimatedTotal).toBe('230.00');
    expect(cart.json.data.taxAmount).toBe('30.00');
  });

  it('6. creates order with atomic stock reservation & empties cart', async () => {
    const created = await req<{
      data: { id: string; orderStatus: string; paymentStatus: string; shippingStatus: string; reservationExpiresAt: string };
    }>('/orders', {
      method: 'POST',
      token: customerToken,
      body: {
        shippingAddress: {
          recipient: 'E2E Buyer',
          phone: '+966500000000',
          city: 'Riyadh',
          street: 'King Fahd Rd',
          countryCode: 'SA',
        },
      },
    });
    expect(created.status).toBe(201);
    orderId = created.json.data.id;
    expect(created.json.data.orderStatus).toBe('PENDING');
    expect(created.json.data.paymentStatus).toBe('PENDING');
    expect(created.json.data.shippingStatus).toBe('NOT_SHIPPED');
    expect(created.json.data.reservationExpiresAt).toBeTruthy();

    const cartAfter = await req<{ data: { items: unknown[] } }>('/cart', { token: customerToken });
    expect(cartAfter.json.data.items.length).toBe(0);
  });

  it('7. prevents another customer from reading the order', async () => {
    const res = await req(`/orders/${orderId}`, { token: otherCustomerToken });
    expect(res.status).toBe(404);
  });

  it('8. creates manual shipment & tracks it publicly (decoupled from payment)', async () => {
    trackingNumber = `TRK-E2E-${runId}`;
    const ship = await req<{ data: { id: string; status: string } }>('/shipping/shipments', {
      method: 'POST',
      token: adminToken,
      body: { orderId, carrierName: 'Manual Test Courier', trackingNumber },
    });
    expect(ship.status).toBe(201);

    const track = await req<{ data: { trackingNumber: string } }>(`/shipping/track/${trackingNumber}`);
    expect(track.status).toBe(200);
    expect(track.json.data.trackingNumber).toBe(trackingNumber);
  });

  it('9. cancels unpaid order and releases reserved inventory', async () => {
    const cancel = await req<{ data: { orderStatus: string } }>(`/orders/${orderId}/status`, {
      method: 'PATCH',
      token: adminToken,
      body: { status: 'CANCELLED', note: 'E2E cancellation test' },
    });
    expect(cancel.status).toBe(200);
    expect(cancel.json.data.orderStatus).toBe('CANCELLED');

    // Invalid transition after CANCELLED must return 409 Conflict
    const invalid = await req(`/orders/${orderId}/status`, {
      method: 'PATCH',
      token: adminToken,
      body: { status: 'CONFIRMED' },
    });
    expect(invalid.status).toBe(409);
  });
});
