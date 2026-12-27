// The headline answer: when the balances reach zero, what paying the minimum would cost instead,
// and how much to pay to finish by a date. Run with: node --test

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const app = require("../app.js");

const TODAY = new Date(2026, 11, 22);
const card = (over) => ({ id: "a", name: "A", balance: 1000, apr: 20, minimumPayment: 30, creditLimit: 3000, dueDay: 28, ...over });

// Same balances, rates and minimums as the built-in demo.
const DEMO = [
  card({ id: "visa", name: "Visa", balance: 2400, apr: 22, minimumPayment: 80, creditLimit: 6000 }),
  card({ id: "mc", name: "Mastercard", balance: 900, apr: 19, minimumPayment: 35, creditLimit: 4000 }),
  card({ id: "store", name: "Store", balance: 450, apr: 28, minimumPayment: 25, creditLimit: 1000 }),
];

const simulate = (budget, cards) => app.simulatePortfolioPayoff(budget, "avalanche", 30, cards, [], TODAY);
const finishes = (budget, cards, months) => {
  const plan = simulate(budget, cards);
  return Boolean(plan) && plan.months !== null && plan.months <= months;
};

// Repeatable pseudo-random numbers, so a failure can be reproduced.
function generator(seed) {
  let value = seed;
  return () => {
    value = (value * 1103515245 + 12345) % 2147483648;
    return value / 2147483648;
  };
}

describe("combinedMinimums", () => {
  test("adds the minimums, never more than what is owed on a card", () => {
    assert.equal(app.combinedMinimums(DEMO), 140);
    assert.equal(app.combinedMinimums([card({ balance: 12, minimumPayment: 30 })]), 12);
    assert.equal(app.combinedMinimums([]), 0);
  });
});

describe("comparePlanToMinimum", () => {
  test("puts a real payment next to paying only the minimum", () => {
    const { plan, minimum, minimumPayment, interestSaved, monthsSaved } = app.comparePlanToMinimum(600, 30, DEMO, [], TODAY);
    assert.equal(minimumPayment, 140);
    assert.deepEqual([plan.months, plan.totalInterest], [7, 258.29]);
    assert.deepEqual([minimum.months, minimum.totalInterest], [38, 1439.22]);
    assert.equal(interestSaved, 1180.93);
    assert.equal(monthsSaved, 31);
  });

  test("what is paid equals what was owed plus the interest", () => {
    for (const budget of [140, 333, 600, 1000]) {
      const plan = simulate(budget, DEMO);
      assert.ok(Math.abs(plan.totalPaid - (3750 + plan.totalInterest)) < 0.5, `$${budget}: paid ${plan.totalPaid}, interest ${plan.totalInterest}`);
    }
  });

  test("claims no saving when the minimum never clears the balance", () => {
    const stuck = [card({ balance: 5000, apr: 30, minimumPayment: 50 })]; // $125 of interest a month
    const comparison = app.comparePlanToMinimum(400, 30, stuck, [], TODAY);
    assert.equal(comparison.minimum.months, null);
    assert.equal(comparison.interestSaved, null);
    assert.equal(comparison.monthsSaved, null);
    assert.ok(comparison.plan.months > 0);
  });
});

describe("budgetForMonths", () => {
  test("one dollar less would miss the date", () => {
    for (const months of [1, 3, 6, 12, 24, 36]) {
      const budget = app.budgetForMonths(months, 30, DEMO, [], TODAY);
      assert.ok(finishes(budget, DEMO, months), `$${budget} should finish in ${months} months`);
      assert.ok(!finishes(budget - 1, DEMO, months), `$${budget - 1} should not finish in ${months} months`);
    }
  });

  test("finds the true smallest payment on 40 random sets of cards", () => {
    // The search assumes paying more never takes longer. Trying every dollar amount checks that.
    const random = generator(7);
    for (let i = 0; i < 40; i++) {
      const cards = Array.from({ length: 1 + Math.floor(random() * 4) }, (_, n) => card({
        id: String(n),
        balance: Math.round(random() * 120000) / 100,
        apr: Math.round(random() * 3500) / 100,
        minimumPayment: Math.round(random() * 60),
        creditLimit: 500 + Math.round(random() * 4000),
      }));
      const months = 1 + Math.floor(random() * 30);
      let smallest = 1;
      while (!finishes(smallest, cards, months)) smallest++;
      assert.equal(app.budgetForMonths(months, 30, cards, [], TODAY), smallest, `set ${i}, ${months} months`);
    }
  });

  test("has no answer without a balance or a whole number of months", () => {
    assert.equal(app.budgetForMonths(12, 30, [], [], TODAY), null);
    assert.equal(app.budgetForMonths(12, 30, [card({ balance: 0 })], [], TODAY), null);
    for (const months of [0, -3, 1.5, NaN]) assert.equal(app.budgetForMonths(months, 30, DEMO, [], TODAY), null);
  });
});

describe("buildStairsSVG", () => {
  const draw = (budget, cards = DEMO, width = 800) => app.buildStairsSVG(app.comparePlanToMinimum(budget, 30, cards, [], TODAY), width, 360, TODAY);

  test("marks the debt-free months and names the month they start", () => {
    const svg = draw(600);
    assert.match(svg, /class="stairs__free"/);
    assert.match(svg, />July 2027</);
    assert.match(svg, /to zero in 7 months/);
    assert.match(svg, /class="stairs__minimum"/);
  });

  test("never draws a debt-free stretch for a payment that doesn't get there", () => {
    const svg = draw(60, [card({ balance: 5000, apr: 30, minimumPayment: 50 })]);
    assert.doesNotMatch(svg, /stairs__free/);
    assert.match(svg, /does not reach zero/);
  });

  test("leaves out the minimum line when it is the same plan", () => {
    assert.doesNotMatch(draw(140), /stairs__minimum/);
  });

  test("every coordinate is a real number, at any width and amount", () => {
    for (const width of [280, 350, 700, 1100]) {
      for (const budget of [1, 69, 140, 350, 1250, 5000]) {
        assert.doesNotMatch(draw(budget, DEMO, width), /NaN|Infinity|undefined/, `$${budget} at ${width}px`);
      }
    }
  });

  test("draws nothing without a plan or without room", () => {
    assert.equal(draw(0), "");
    assert.equal(draw(600, DEMO, 0), "");
  });
});

describe("describeOrderEffect", () => {
  const cost = (totalInterest, months = 7) => ({ months, totalInterest });

  test("says so when the order hardly matters next to the amount", () => {
    assert.equal(
      app.describeOrderEffect([cost(258.29), cost(260.03), cost(263.01)], 1180.93),
      "A little. The order changes the total by $4.72. Paying this much instead of a fixed minimum payment changes it by $1,180.93."
    );
  });

  test("handles equal costs, a big spread and plans that never finish", () => {
    assert.equal(app.describeOrderEffect([cost(10), cost(10), cost(10)], 500), "Not here. All three cost the same.");
    assert.equal(app.describeOrderEffect([cost(100), cost(400), cost(300)], 500), "The order changes the total by $300.00.");
    assert.equal(app.describeOrderEffect([cost(0, null), null, cost(0, null)], null), "None of these orders clears the balance at this amount.");
  });
});

describe("describeReasons", () => {
  test("explains each step in the order the planner took it", () => {
    const entry = { card: card({ balance: 450, creditLimit: 1000 }), allocated: 150, reasons: ["overdue", "utilization"], nextDueDate: TODAY };
    assert.equal(app.describeReasons({ ...entry, allocated: 450 }), "Pays this card off.");
    assert.equal(app.describeReasons(entry), "Catches up the overdue minimum, then lowers credit used from 45% to 30%.");
  });

  test("covers every reason the planner can give", () => {
    for (const reason of ["overdue", "due soon", "minimum", "utilization", "high apr"]) {
      const text = app.describeReasons({ card: card({ creditLimit: null }), allocated: 10, reasons: [reason], nextDueDate: TODAY });
      assert.doesNotMatch(text, /undefined|NaN/, reason);
    }
  });
});
