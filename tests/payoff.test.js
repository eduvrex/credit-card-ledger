// Single-card payoff calculator and display helpers, in app.js.
// Run with: node --test

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const app = require("../app.js");

describe("calcPayoff (one card, fixed monthly payment)", () => {
  test("a zero balance is already paid off", () => {
    assert.deepEqual(app.calcPayoff(0, 20, 100), { months: 0, totalInterest: 0, schedule: [0] });
  });

  test("zero APR: payment divides the balance evenly with no interest", () => {
    const result = app.calcPayoff(1000, 0, 300);
    assert.equal(result.months, 4);
    assert.equal(result.totalInterest, 0);
    assert.deepEqual(result.schedule, [1000, 700, 400, 100, 0]);
  });

  test("with interest the payoff takes longer and costs something", () => {
    const result = app.calcPayoff(1000, 12, 100);
    assert.equal(result.months, 11);
    assert.ok(result.totalInterest > 50 && result.totalInterest < 150, `interest was ${result.totalInterest}`);
  });

  test("a payment that never covers the interest returns null", () => {
    // 24% APR on 1000 is 20 of interest a month, so a 10 payment only ever adds to the balance.
    assert.equal(app.calcPayoff(1000, 24, 10), null);
  });

  test("no payment at all returns null unless the balance is already zero", () => {
    assert.equal(app.calcPayoff(1000, 0, 0), null);
    assert.equal(app.calcPayoff(0, 0, 0).months, 0);
  });
});

describe("formatMonthsToLabel", () => {
  test("reads zero, singular and plural months, and whole years", () => {
    assert.equal(app.formatMonthsToLabel(0), "Paid off");
    assert.equal(app.formatMonthsToLabel(1), "1 month");
    assert.equal(app.formatMonthsToLabel(2), "2 months");
    assert.equal(app.formatMonthsToLabel(12), "1y");
    assert.equal(app.formatMonthsToLabel(14), "1y 2m");
    assert.equal(app.formatMonthsToLabel(25), "2y 1m");
  });
});

describe("escapeHtml", () => {
  test("escapes every character that can start markup or end an attribute", () => {
    assert.equal(
      app.escapeHtml(`<a href="x" onclick='y'>&</a>`),
      "&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;"
    );
  });

  test("leaves ordinary card names alone", () => {
    assert.equal(app.escapeHtml("Everyday Rewards Visa"), "Everyday Rewards Visa");
  });
});

describe("formatCurrency", () => {
  test("formats US dollars with cents and thousands separators", () => {
    assert.equal(app.formatCurrency(1234.5), "$1,234.50");
    assert.equal(app.formatCurrency(0), "$0.00");
    assert.equal(app.formatCurrency(undefined), "$0.00");
  });
});

describe("roundAmount", () => {
  test("rounds to cents so binary noise does not leak into totals", () => {
    assert.equal(app.roundAmount(0.1 + 0.2), 0.3);
    assert.equal(app.roundAmount(19.99 * 3), 59.97);
  });
});

describe("payoff month labels", () => {
  const day = (y, m, d) => new Date(y, m - 1, d);

  test("adding one month to 31 January gives February, not March", () => {
    // Bug: setMonth() on the 31st rolls over into the following month.
    assert.equal(app.formatPayoffMonth(1, day(2027, 1, 31)), "February 2027");
  });

  test("adding months across the year boundary", () => {
    assert.equal(app.formatPayoffMonth(13, day(2026, 12, 31)), "January 2028");
  });

  test("zero months is the current month", () => {
    assert.equal(app.formatPayoffMonth(0, day(2026, 5, 31)), "May 2026");
  });
});
