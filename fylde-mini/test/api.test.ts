import { beforeEach, describe, expect, it } from "vitest";
import { app, WEBHOOK_SECRET } from "../src/app";
import { db, resetDb } from "../src/db";

beforeEach(() => resetDb());

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

describe("API", () => {
  it("lists products", async () => {
    const res = await app.request("/products");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: unknown[] };
    expect(json.data.length).toBe(4);
  });

  it("refuses to place an order without a user", async () => {
    const res = await post("/orders", { lines: [{ productId: 1, quantity: 1 }] });
    expect(res.status).toBe(401);
  });

  it("places an order at the standard price for a first-time customer", async () => {
    const res = await post(
      "/orders",
      { lines: [{ productId: 1, quantity: 1 }] },
      { "x-user-id": "u_alice" },
    );
    expect(res.status).toBe(201);
    const json = (await res.json()) as { data: { total: string; status: string } };
    expect(json.data.status).toBe("pending");
    expect(json.data.total).toBe("153.99");
  });

  it("rejects an unknown product", async () => {
    const res = await post(
      "/orders",
      { lines: [{ productId: 999, quantity: 1 }] },
      { "x-user-id": "u_alice" },
    );
    expect(res.status).toBe(400);
  });

  it("allows a customer to view their own order", async () => {
    const created = await post(
      "/orders",
      { lines: [{ productId: 1, quantity: 1 }] },
      { "x-user-id": "u_alice" },
    );

    expect(created.status).toBe(201);

    const json = (await created.json()) as { data: { id: number } };

    const res = await app.request(`/orders/${json.data.id}`, {
      headers: { "x-user-id": "u_alice" },
    });

    expect(res.status).toBe(200);
    const order = (await res.json()) as {
      data: { id: number; userId: string };
    };

    expect(order.data.id).toBe(json.data.id);
    expect(order.data.userId).toBe("u_alice");
  });

  it("prevents a customer from viewing another customer's order", async () => {
    const created = await post(
      "/orders",
      { lines: [{ productId: 1, quantity: 1 }] },
      { "x-user-id": "u_alice" },
    );

    expect(created.status).toBe(201);

    const json = (await created.json()) as { data: { id: number } };

    const res = await app.request(`/orders/${json.data.id}`, {
      headers: { "x-user-id": "u_bob" },
    });

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
  });

  it("prevents unauthenticated users from viewing orders", async () => {
    const created = await post(
      "/orders",
      { lines: [{ productId: 1, quantity: 1 }] },
      { "x-user-id": "u_alice" },
    );

    expect(created.status).toBe(201);

    const json = (await created.json()) as { data: { id: number } };

    const res = await app.request(`/orders/${json.data.id}`);

    expect(res.status).toBe(401);
  });

  it("awards referral credit after a successful payment", async () => {
    const created = await post(
      "/orders",
      { lines: [{ productId: 1, quantity: 1 }] },
      { "x-user-id": "u_bob" },
    );

    expect(created.status).toBe(201);

    const json = (await created.json()) as { data: { id: number } };

    const res = await post(
      "/webhooks/payment",
      {
        orderId: json.data.id,
        paymentId: "payment-001",
        status: "paid",
      },
      { "x-webhook-secret": WEBHOOK_SECRET },
    );

    expect(res.status).toBe(200);

    const alice = db.users.find((u) => u.id === "u_alice");
    const order = db.orders.find((o) => o.id === json.data.id);

    expect(alice?.credit).toBe("5.00");
    expect(order?.status).toBe("paid");
    expect(order?.paymentId).toBe("payment-001");
  });

  it("does not award referral credit twice for a duplicate webhook", async () => {
    const created = await post(
      "/orders",
      { lines: [{ productId: 1, quantity: 1 }] },
      { "x-user-id": "u_bob" },
    );

    expect(created.status).toBe(201);

    const json = (await created.json()) as { data: { id: number } };

    const payment = {
      orderId: json.data.id,
      paymentId: "payment-002",
      status: "paid",
    };

    const first = await post(
      "/webhooks/payment",
      payment,
      { "x-webhook-secret": WEBHOOK_SECRET },
    );

    expect(first.status).toBe(200);
    expect(db.users.find((u) => u.id === "u_alice")?.credit).toBe("5.00");

    const duplicate = await post(
      "/webhooks/payment",
      payment,
      { "x-webhook-secret": WEBHOOK_SECRET },
    );

    expect(duplicate.status).toBe(200);
    expect(db.users.find((u) => u.id === "u_alice")?.credit).toBe("5.00");
  });

  it("does not change a dispatched order back to paid", async () => {
    const created = await post(
      "/orders",
      { lines: [{ productId: 1, quantity: 1 }] },
      { "x-user-id": "u_bob" },
    );

    expect(created.status).toBe(201);

    const json = (await created.json()) as { data: { id: number } };

    const payment = {
      orderId: json.data.id,
      paymentId: "payment-003",
      status: "paid",
    };

    const first = await post(
      "/webhooks/payment",
      payment,
      { "x-webhook-secret": WEBHOOK_SECRET },
    );

    expect(first.status).toBe(200);

    const order = db.orders.find((o) => o.id === json.data.id);

    if (!order) throw new Error("Order not found");

    order.status = "dispatched";
    order.dispatchedAt = new Date();

    const duplicate = await post(
      "/webhooks/payment",
      payment,
      { "x-webhook-secret": WEBHOOK_SECRET },
    );

    expect(duplicate.status).toBe(200);
    expect(order.status).toBe("dispatched");
    expect(db.users.find((u) => u.id === "u_alice")?.credit).toBe("5.00");
  });

  it("only awards referral credit once across separate orders", async () => {
    for (let i = 1; i <= 2; i++) {
      const created = await post(
        "/orders",
        { lines: [{ productId: 1, quantity: 1 }] },
        { "x-user-id": "u_bob" },
      );

      expect(created.status).toBe(201);

      const json = (await created.json()) as {
        data: { id: number };
      };

      const payment = await post(
        "/webhooks/payment",
        {
          orderId: json.data.id,
          paymentId: `referral-payment-${i}`,
          status: "paid",
        },
        { "x-webhook-secret": WEBHOOK_SECRET },
      );

      expect(payment.status).toBe(200);
      expect(db.users.find((u) => u.id === "u_alice")?.credit).toBe("5.00");
    }
  });

  it("does not award another referral reward after a previous order is dispatched", async () => {
    const first = await post(
      "/orders",
      { lines: [{ productId: 1, quantity: 1 }] },
      { "x-user-id": "u_bob" },
    );

    expect(first.status).toBe(201);

    const firstJson = (await first.json()) as {
      data: { id: number };
    };

    const firstPayment = await post(
      "/webhooks/payment",
      {
        orderId: firstJson.data.id,
        paymentId: "dispatch-payment-001",
        status: "paid",
      },
      { "x-webhook-secret": WEBHOOK_SECRET },
    );

    expect(firstPayment.status).toBe(200);
    expect(db.users.find((u) => u.id === "u_alice")?.credit).toBe("5.00");

    const order = db.orders.find((o) => o.id === firstJson.data.id);

    if (!order) throw new Error("Order not found");

    order.status = "dispatched";
    order.dispatchedAt = new Date();

    const second = await post(
      "/orders",
      { lines: [{ productId: 1, quantity: 1 }] },
      { "x-user-id": "u_bob" },
    );

    expect(second.status).toBe(201);

    const secondJson = (await second.json()) as {
      data: { id: number };
    };

    const secondPayment = await post(
      "/webhooks/payment",
      {
        orderId: secondJson.data.id,
        paymentId: "dispatch-payment-002",
        status: "paid",
      },
      { "x-webhook-secret": WEBHOOK_SECRET },
    );

    expect(secondPayment.status).toBe(200);
    expect(db.users.find((u) => u.id === "u_alice")?.credit).toBe("5.00");
  });

  it("allows the first referral reward when another order is still pending", async () => {
    const pending = await post(
      "/orders",
      { lines: [{ productId: 1, quantity: 1 }] },
      { "x-user-id": "u_bob" },
    );

    expect(pending.status).toBe(201);
    expect(db.users.find((u) => u.id === "u_alice")?.credit).toBe("0.00");

    const created = await post(
      "/orders",
      { lines: [{ productId: 1, quantity: 1 }] },
      { "x-user-id": "u_bob" },
    );

    expect(created.status).toBe(201);

    const json = (await created.json()) as {
      data: { id: number };
    };

    const payment = await post(
      "/webhooks/payment",
      {
        orderId: json.data.id,
        paymentId: "pending-payment-001",
        status: "paid",
      },
      { "x-webhook-secret": WEBHOOK_SECRET },
    );

    expect(payment.status).toBe(200);
    expect(db.users.find((u) => u.id === "u_alice")?.credit).toBe("5.00");
  });

  it.each([0, -1, 1.5])(
    "rejects an invalid order quantity of %s",
    async (quantity) => {
      const orderCount = db.orders.length;

      const res = await post(
        "/orders",
        { lines: [{ productId: 1, quantity }] },
        { "x-user-id": "u_alice" },
      );

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "Invalid body" });
      expect(db.orders.length).toBe(orderCount);
    },
  );

  describe("single-pen price lock eligibility", () => {
    beforeEach(async () => {
      const created = await post(
        "/orders",
        { lines: [{ productId: 1, quantity: 1 }] },
        { "x-user-id": "u_alice" },
      );

      expect(created.status).toBe(201);

      const json = (await created.json()) as {
        data: { id: number };
      };

      const payment = await post(
        "/webhooks/payment",
        {
          orderId: json.data.id,
          paymentId: "price-lock-payment",
          status: "paid",
        },
        { "x-webhook-secret": WEBHOOK_SECRET },
      );

      expect(payment.status).toBe(200);

      const order = db.orders.find((o) => o.id === json.data.id);

      if (!order) throw new Error("Order not found");

      order.status = "dispatched";
      order.dispatchedAt = new Date(
        Date.now() - 10 * 24 * 60 * 60 * 1000,
      );
    });

    it("applies the locked price to an eligible single-pen reorder", async () => {
      const product = db.products.find((p) => p.id === 1);

      if (!product || !product.lockPrice) {
        throw new Error("Price-lock product not found");
      }

      const res = await post(
        "/orders",
        { lines: [{ productId: 1, quantity: 1 }] },
        { "x-user-id": "u_alice" },
      );

      expect(res.status).toBe(201);

      const json = (await res.json()) as {
        data: { lines: { unitPrice: string }[] };
      };

      expect(json.data.lines[0]?.unitPrice).toBe(product.lockPrice);
    });

    it("charges the standard price when multiple pens are ordered", async () => {
      const product = db.products.find((p) => p.id === 1);

      if (!product) throw new Error("Product not found");

      const res = await post(
        "/orders",
        { lines: [{ productId: 1, quantity: 2 }] },
        { "x-user-id": "u_alice" },
      );

      expect(res.status).toBe(201);

      const json = (await res.json()) as {
        data: {
          lines: { unitPrice: string }[];
          total: string;
        };
      };

      expect(json.data.lines[0]?.unitPrice).toBe(product.standardPrice);
      expect(json.data.total).toBe("302.99");
    });

    it("charges the standard pen price when ordered alongside another product", async () => {
      const product = db.products.find((p) => p.id === 1);

      if (!product) throw new Error("Product not found");

      const res = await post(
        "/orders",
        {
          lines: [
            { productId: 1, quantity: 1 },
            { productId: 3, quantity: 1 },
          ],
        },
        { "x-user-id": "u_alice" },
      );

      expect(res.status).toBe(201);

      const json = (await res.json()) as {
        data: {
          lines: { productId: number; unitPrice: string }[];
        };
      };

      const pen = json.data.lines.find((l) => l.productId === 1);

      expect(pen?.unitPrice).toBe(product.standardPrice);
    });
  });
});