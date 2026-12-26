import { describe, expect, it } from "vitest";
import { db, resetDb } from "../src/db";
import {
  computeTotals,
  isPriceLockActive,
  lastSinglePenDispatch,
} from "../src/lib/pricing";
import type { Order, OrderLine } from "../src/types";

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2027-01-20T10:00:00Z");

describe("isPriceLockActive", () => {
  it("is off when there was no previous single pen", () => {
    expect(isPriceLockActive(null, now)).toBe(false);
  });

  it("is on 24 days after dispatch", () => {
    expect(isPriceLockActive(new Date(now.getTime() - 24 * DAY), now)).toBe(true);
  });

  it("is off 25 days and 1 hour after dispatch", () => {
    const dispatched = new Date(now.getTime() - 25 * DAY - 60 * 60 * 1000);
    expect(isPriceLockActive(dispatched, now)).toBe(false);
  });

  it("expires at exactly 25 days after dispatch", () => {
    const dispatched = new Date(now.getTime() - 25 * DAY);
    expect(isPriceLockActive(dispatched, now)).toBe(false);
  });

  it("remains active one millisecond before expiry", () => {
    const dispatched = new Date(now.getTime() - 25 * DAY + 1);
    expect(isPriceLockActive(dispatched, now)).toBe(true);
  });

  it("is off when the dispatch date is in the future", () => {
    const dispatched = new Date(now.getTime() + DAY);
    expect(isPriceLockActive(dispatched, now)).toBe(false);
  });
});

describe("computeTotals", () => {
  resetDb();

  it("adds delivery to a zero-VAT order", () => {
    const t = computeTotals(
      [{ productId: 1, quantity: 1, unitPrice: "109.00" }],
      db.products,
      "4.99",
    );
    expect(t).toEqual({
      subtotal: "109.00",
      vat: "0.00",
      delivery: "4.99",
      total: "113.99",
    });
  });

  it("works out the VAT included in a 20% item", () => {
    const t = computeTotals(
      [{ productId: 3, quantity: 1, unitPrice: "12.00" }],
      db.products,
      "4.99",
    );
    expect(t.vat).toBe("2.00");
    expect(t.total).toBe("16.99");
  });

  it("adds delivery correctly for multiple units", () => {
    const t = computeTotals(
      [{ productId: 1, quantity: 2, unitPrice: "109.00" }],
      db.products,
      "4.99",
    );

    expect(t.subtotal).toBe("218.00");
    expect(t.delivery).toBe("4.99");
    expect(t.total).toBe("222.99");
  });

  it("calculates included VAT for multiple taxable items", () => {
    const t = computeTotals(
      [{ productId: 3, quantity: 3, unitPrice: "12.00" }],
      db.products,
      "4.99",
    );

    expect(t.subtotal).toBe("36.00");
    expect(t.vat).toBe("6.00");
    expect(t.total).toBe("40.99");
  });
});

describe("lastSinglePenDispatch", () => {
  const dispatched = new Date("2027-01-10T10:00:00Z");

  const makeOrder = (
    lines: OrderLine[],
    dispatchedAt: Date | null = dispatched,
  ): Order => ({
    id: 1,
    userId: "u_alice",
    status: dispatchedAt ? "dispatched" : "pending",
    lines,
    ...computeTotals(lines, db.products, "4.99"),
    createdAt: new Date("2027-01-09T10:00:00Z"),
    dispatchedAt,
    paymentId: dispatchedAt ? "test-payment" : null,
  });

  it("recognises a dispatched order containing exactly one pen", () => {
    const order = makeOrder([
      { productId: 1, quantity: 1, unitPrice: "149.00" },
    ]);

    expect(lastSinglePenDispatch([order], db.products)).toEqual(dispatched);
  });

  it("does not qualify an order containing multiple pens", () => {
    const order = makeOrder([
      { productId: 1, quantity: 2, unitPrice: "149.00" },
    ]);

    expect(lastSinglePenDispatch([order], db.products)).toBeNull();
  });

  it("does not qualify a pen ordered alongside another product", () => {
    const order = makeOrder([
      { productId: 1, quantity: 1, unitPrice: "149.00" },
      { productId: 3, quantity: 1, unitPrice: "12.00" },
    ]);

    expect(lastSinglePenDispatch([order], db.products)).toBeNull();
  });

  it("does not qualify an order containing only non-pen products", () => {
    const order = makeOrder([
      { productId: 3, quantity: 1, unitPrice: "12.00" },
    ]);

    expect(lastSinglePenDispatch([order], db.products)).toBeNull();
  });

  it("does not qualify a single pen that has not been dispatched", () => {
    const order = makeOrder(
      [{ productId: 1, quantity: 1, unitPrice: "149.00" }],
      null,
    );

    expect(lastSinglePenDispatch([order], db.products)).toBeNull();
  });

  it("returns the most recent dispatch rather than the first matching order", () => {
    const olderDate = new Date("2027-01-10T10:00:00Z");
    const newerDate = new Date("2027-01-15T10:00:00Z");

    const olderOrder = makeOrder(
      [{ productId: 1, quantity: 1, unitPrice: "149.00" }],
      olderDate,
    );

    const newerOrder = {
      ...makeOrder(
        [{ productId: 1, quantity: 1, unitPrice: "149.00" }],
        newerDate,
      ),
      id: 2,
    };

    expect(
      lastSinglePenDispatch([olderOrder, newerOrder], db.products),
    ).toEqual(newerDate);
  });

  it("returns the most recent dispatch regardless of array order", () => {
    const olderDate = new Date("2027-01-10T10:00:00Z");
    const newerDate = new Date("2027-01-15T10:00:00Z");

    const olderOrder = makeOrder(
      [{ productId: 1, quantity: 1, unitPrice: "149.00" }],
      olderDate,
    );

    const newerOrder = {
      ...makeOrder(
        [{ productId: 1, quantity: 1, unitPrice: "149.00" }],
        newerDate,
      ),
      id: 2,
    };

    expect(
      lastSinglePenDispatch([newerOrder, olderOrder], db.products),
    ).toEqual(newerDate);
  });

  it("ignores a more recent dispatch that does not qualify for the price lock", () => {
    const eligibleDate = new Date("2027-01-10T10:00:00Z");
    const ineligibleDate = new Date("2027-01-15T10:00:00Z");

    const eligibleOrder = makeOrder(
      [{ productId: 1, quantity: 1, unitPrice: "149.00" }],
      eligibleDate,
    );

    const ineligibleOrder = {
      ...makeOrder(
        [{ productId: 1, quantity: 2, unitPrice: "149.00" }],
        ineligibleDate,
      ),
      id: 2,
    };

    expect(
      lastSinglePenDispatch(
        [ineligibleOrder, eligibleOrder],
        db.products,
      ),
    ).toEqual(eligibleDate);
  });
});