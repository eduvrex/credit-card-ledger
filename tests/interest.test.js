// The books have to balance: what was owed, plus interest, minus payments, is what is still owed.
// Run with: node --test

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const app = require("../app.js");

const TODAY = new Date(2026, 11, 27);
const ORDERS = ["avalanche", "hybrid", "utilization"];
const card = (id, balance, apr, minimumPayment, creditLimit) =>
  ({ id, name: id, balance, apr, minimumPayment, creditLimit, dueDay: 28, overdueClearedThrough: "2026-12-27" });
const cents = (amount) => Math.round(amount * 100);

// The built-in demo, and a set with odd cents, fractional rates and a zero-rate card.
const SETS = {
  demo: [card("visa", 2400, 22, 80, 6000), card("mc", 900, 19, 35, 4000), card("store", 450, 28, 25, 1000)],
  odd: [card("a", 1234.57, 24.99, 40, 2000), card("b", 87.31, 0, 10, 500), card("c", 5020.03, 17.49, 110, 9000)],
};

describe("interest reconciles with payments to the cent", () => {
  for (const [name, cards] of Object.entries(SETS)) {
    test(`${name}: every $10 budget from $10 to $1,500 in all three orders`, () => {
      const start = cents(cards.reduce((sum, c) => sum + c.balance, 0));
      const wrong = [];
      let finished = 0;
      let stuck = 0;
      for (const order of ORDERS) {
        // Budgets at the low end don't cover the interest, so the balance is never cleared.
        for (let budget = 10; budget <= 1500; budget += 10) {
          const plan = app.simulatePortfolioPayoff(budget, order, 30, cards, [], TODAY);
          const gap = start + cents(plan.totalInterest) - cents(plan.totalPaid) - cents(plan.schedule.at(-1));
          if (plan.months === null) stuck += 1;
          else finished += 1;
          if (gap !== 0) wrong.push(`${order} $${budget}: off by ${gap} cents`);
        }
      }
      assert.ok(finished > 0 && stuck > 0, "covers both plans that finish and plans that don't");
      assert.deepEqual(wrong, []);
    });
  }

  test("demo cards at $140 a month: interest is what was paid on top of the $3,750", () => {
    const plan = app.simulatePortfolioPayoff(140, "avalanche", 30, SETS.demo, [], TODAY);
    assert.deepEqual([plan.months, plan.totalInterest, plan.totalPaid], [38, 1439.22, 5189.22]);
  });

  test("one card: the single-card calculator and the planner charge the same interest", () => {
    for (const payment of [30, 45.5, 100, 333.33]) {
      const one = app.calcPayoff(1234.57, 24.99, payment);
      const plan = app.simulatePortfolioPayoff(payment, "avalanche", 30, [card("a", 1234.57, 24.99, 0, 2000)], [], TODAY);
      assert.deepEqual([one.months, one.totalInterest], [plan.months, plan.totalInterest], `$${payment}`);
    }
  });
});
