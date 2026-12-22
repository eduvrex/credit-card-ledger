// Payment planner and the portfolio payoff lab, in app.js.
// Run with: node --test
//
// Fixtures are "marked current" (overdueClearedThrough) so that a due date that passed last month
// does not make every card overdue. Tests that need an overdue card say so explicitly.

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const app = require("../app.js");

const TODAY = new Date(2026, 5, 10); // 10 June 2026, local midnight

function card(overrides = {}) {
  return {
    id: "c1",
    name: "Card",
    issuer: "Bank",
    balance: 1000,
    minimumPayment: 40,
    dueDay: 30, // 20 days after TODAY: inside the four-week window
    creditLimit: 5000,
    apr: 20,
    overdueClearedThrough: "2026-06-10",
    ...overrides,
  };
}

const byId = (entries, id) => entries.find((entry) => entry.card.id === id);
const allocatedById = (entries) => Object.fromEntries(entries.map((entry) => [entry.card.id, entry.allocated]));

describe("payment planner: priority order", () => {
  test("an overdue card is paid before a card with a higher APR", () => {
    const late = card({ id: "late", apr: 5, minimumPayment: 60, dueDay: 2, overdueClearedThrough: null });
    const pricey = card({ id: "pricey", apr: 29.99, minimumPayment: 20 });

    const entries = app.computeAllocation(60, 30, [pricey, late], [], TODAY);

    assert.deepEqual(allocatedById(entries), { late: 60, pricey: 0 });
    assert.equal(byId(entries, "late").overdue, true);
    assert.deepEqual(byId(entries, "late").reasons, ["overdue"]);
    assert.equal(byId(entries, "late").priority, 1);
  });

  test("a minimum due within four weeks is covered before one due later", () => {
    const soon = card({ id: "soon", minimumPayment: 50, dueDay: 15 }); // 5 days away
    const later = card({ id: "later", minimumPayment: 30, dueDay: 9, apr: 29 }); // 29 days away

    const entries = app.computeAllocation(60, 30, [later, soon], [], TODAY);

    assert.deepEqual(allocatedById(entries), { soon: 50, later: 10 });
    assert.deepEqual(byId(entries, "soon").reasons, ["due soon"]);
    assert.deepEqual(byId(entries, "later").reasons, ["minimum"]);
  });

  test("after minimums, utilization milestones come before the highest APR", () => {
    // near: 4000 on a 5000 limit is 80% utilisation, so it has to come down to 70% and then 50%.
    const near = card({ id: "near", balance: 4000, creditLimit: 5000, minimumPayment: 40, apr: 10 });
    const aprCard = card({ id: "apr", balance: 900, creditLimit: 10000, minimumPayment: 20, apr: 29 });

    const entries = app.computeAllocation(540, 30, [aprCard, near], [], TODAY);

    // Minimums: 40 + 20 = 60. Then 460 brings near from 80% to 70%, and the last 20 takes it toward 50%.
    assert.equal(byId(entries, "near").allocated, 520);
    assert.equal(byId(entries, "apr").allocated, 20);
    assert.ok(byId(entries, "near").reasons.includes("utilization"));
  });

  test("leftover budget goes to the highest APR balance", () => {
    const low = card({ id: "low", apr: 12, balance: 300, minimumPayment: 10, creditLimit: null });
    const high = card({ id: "high", apr: 26, balance: 300, minimumPayment: 10, creditLimit: null });

    const entries = app.computeAllocation(320, 30, [low, high], [], TODAY);

    // Each gets its 10 minimum. Then the highest APR balance takes 290, and the low APR card gets the last 10.
    assert.deepEqual(allocatedById(entries), { low: 20, high: 300 });
    assert.ok(byId(entries, "high").reasons.includes("high apr"));
  });

  test("a card with a zero balance receives nothing", () => {
    const paid = card({ id: "paid", balance: 0 });
    const other = card({ id: "other", balance: 200, minimumPayment: 10 });

    const entries = app.computeAllocation(500, 30, [paid, other], [], TODAY);

    assert.equal(byId(entries, "paid").allocated, 0);
    assert.equal(byId(entries, "other").allocated, 200);
  });

  test("no budget or no cards returns an empty plan", () => {
    assert.deepEqual(app.computeAllocation(0, 30, [card()], [], TODAY), []);
    assert.deepEqual(app.computeAllocation(100, 30, [], [], TODAY), []);
  });
});

describe("payment planner: budgets below the minimums", () => {
  test("the overdue minimum is covered first and the rest goes to the next due card", () => {
    const late = card({ id: "late", minimumPayment: 100, dueDay: 2, overdueClearedThrough: null });
    const soon = card({ id: "soon", minimumPayment: 100, dueDay: 15 });

    const entries = app.computeAllocation(150, 30, [soon, late], [], TODAY);

    assert.deepEqual(allocatedById(entries), { late: 100, soon: 50 });
  });

  test("a budget far below every minimum never allocates more than it was given", () => {
    const cards = [15, 16, 17].map((dueDay, i) => card({ id: `c${i}`, minimumPayment: 80, dueDay }));

    const entries = app.computeAllocation(25.5, 30, cards, [], TODAY);

    const total = entries.reduce((sum, entry) => sum + entry.allocated, 0);
    assert.equal(Math.round(total * 100) / 100, 25.5);
    assert.ok(entries.every((entry) => entry.allocated >= 0));
  });
});

describe("portfolio payoff lab", () => {
  test("a zero-APR balance is paid in two months of 500 with no interest", () => {
    const result = app.simulatePortfolioPayoff(500, "avalanche", 30, [card({ apr: 0, balance: 1000 })], [], TODAY);

    assert.equal(result.months, 2);
    assert.equal(result.totalInterest, 0);
    assert.equal(result.totalPaid, 1000);
  });

  test("zero-APR cards add no interest even when the payoff is slow", () => {
    const result = app.simulatePortfolioPayoff(50, "hybrid", 30, [card({ apr: 0, balance: 400, minimumPayment: 10 })], [], TODAY);

    assert.equal(result.months, 8);
    assert.equal(result.totalInterest, 0);
  });

  test("a balance that never pays off is reported as not reached, with a warning", () => {
    // 30% APR on 1000 is 25 of interest a month. Minimums of 10 are covered, but the other 10 cannot catch up.
    const result = app.simulatePortfolioPayoff(20, "avalanche", 30, [card({ apr: 30, balance: 1000, minimumPayment: 10 })], [], TODAY);

    assert.equal(result.months, null);
    assert.match(result.warning, /does not cover interest/);
  });

  test("a budget below the combined minimums is flagged", () => {
    const result = app.simulatePortfolioPayoff(10, "hybrid", 30, [card({ minimumPayment: 40, balance: 500 })], [], TODAY);

    assert.match(result.warning, /below combined minimums/);
  });

  test("with nothing owed the projection is zero months", () => {
    const result = app.simulatePortfolioPayoff(100, "hybrid", 30, [card({ balance: 0 })], [], TODAY);

    assert.equal(result.months, 0);
  });

  test("an overdue balance is paid first, then the normal schedule continues", () => {
    const late = card({ id: "late", balance: 300, minimumPayment: 60, apr: 0, dueDay: 2, overdueClearedThrough: null });

    const result = app.simulatePortfolioPayoff(60, "avalanche", 30, [late], [], TODAY);

    assert.equal(result.months, 5);
    assert.equal(result.totalPaid, 300);
  });
});

describe("allocateSimulationBudget", () => {
  test("never spends more than the budget in one month", () => {
    const cards = [
      { id: "a", balance: 500, apr: 20, minimumPayment: 25, creditLimit: 1000, overdue: false, minimumGap: 25, dueDay: 20 },
      { id: "b", balance: 900, apr: 10, minimumPayment: 30, creditLimit: 1000, overdue: false, minimumGap: 30, dueDay: 25 },
    ];

    const spent = app.allocateSimulationBudget(cards, 200, "hybrid", 30, false, TODAY);

    assert.equal(spent, 200);
  });
});

describe("portfolio utilisation after 12 months", () => {
  test("the limit of a card that is already paid off still counts", () => {
    // Bug: the limit was summed over cards with a balance only, which inflated the figure
    // once a card had been paid off. 3600 owed on 20000 of total limit is 18%, not 36%.
    const big = card({ id: "big", balance: 6000, creditLimit: 10000, minimumPayment: 100, apr: 0 });
    const paidOff = card({ id: "paid", balance: 0, creditLimit: 10000, minimumPayment: 0, apr: 0 });

    const result = app.simulatePortfolioPayoff(200, "avalanche", 30, [big, paidOff], [], TODAY);

    assert.equal(result.utilAfter12, 18);
  });
});
