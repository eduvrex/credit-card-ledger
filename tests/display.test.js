// Labels and the utilization numbers behind the dashboard callout, in app.js.
// Run with: node --test

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const app = require("../app.js");

describe("formatAprLabel", () => {
  test("shows the APR to two decimals", () => {
    assert.equal(app.formatAprLabel(19.5), "19.50% APR");
  });

  test("shows 'APR not set' when no APR was entered", () => {
    assert.equal(app.formatAprLabel(null), "APR not set");
    assert.equal(app.formatAprLabel(undefined), "APR not set");
  });
});

describe("feeTypeLabel", () => {
  test("uses the friendly name for each known fee type", () => {
    assert.equal(app.feeTypeLabel("late_fee"), "Late fee");
    assert.equal(app.feeTypeLabel("annual_fee"), "Annual fee");
    assert.equal(app.feeTypeLabel("interest"), "Interest charge");
    assert.equal(app.feeTypeLabel("other"), "Charge");
  });

  test("falls back to 'Fee' for an unknown type", () => {
    assert.equal(app.feeTypeLabel("bogus"), "Fee");
  });
});

describe("getUtilizationGoals", () => {
  const cards = [
    { balance: 2400, creditLimit: 6000, apr: 22, minimumPayment: 80 },
    { balance: 900, creditLimit: 4000, apr: 19, minimumPayment: 35 },
    { balance: 450, creditLimit: 1000, apr: 28, minimumPayment: 25 },
  ];

  test("returns null when no card has a credit limit", () => {
    assert.equal(app.getUtilizationGoals([{ balance: 100, creditLimit: null, apr: 10 }]), null);
  });

  test("combined utilisation, the amount to reach 30%, and the yearly interest", () => {
    const goals = app.getUtilizationGoals(cards);
    assert.equal(goals.rawUtil, 34);
    assert.equal(goals.totalToHealthy, 750);
    assert.equal(goals.annualInterest, 825);
  });

  test("the next goal from 34% is the 30% milestone", () => {
    const goals = app.getUtilizationGoals(cards);
    assert.equal(goals.nextMilestone, 30);
    assert.equal(goals.toNextMilestone, 750);
  });

  test("below 30% there is no next milestone to pay towards", () => {
    const goals = app.getUtilizationGoals([{ balance: 200, creditLimit: 1000, apr: 10 }]);
    assert.equal(goals.rawUtil, 20);
    assert.equal(goals.nextMilestone, undefined);
    assert.equal(goals.toNextMilestone, 0);
  });
});

describe("known display bugs", () => {
  const oneCard = (balance) => [{ balance, creditLimit: 1000, apr: 10, minimumPayment: 20 }];

  test("at 95% the next goal is the 90% milestone, not the lowest one", () => {
    // Bug: the goal was the last item of the list, so from 95% the 'next goal' jumped to 30%.
    const goals = app.getUtilizationGoals(oneCard(950));
    assert.equal(goals.rawUtil, 95);
    assert.equal(goals.nextMilestone, 90);
    assert.equal(goals.toNextMilestone, 50);
  });

  test("at 55% the next goal is the 50% milestone", () => {
    const goals = app.getUtilizationGoals(oneCard(550));
    assert.equal(goals.nextMilestone, 50);
    assert.equal(goals.toNextMilestone, 50);
  });

  test("a zero APR is shown as 0.00%, not as a missing APR", () => {
    // Bug: 0 is falsy, so a 0% promotional card was labelled 'APR not set'.
    assert.equal(app.formatAprLabel(0), "0.00% APR");
  });

  test("type names that are JavaScript object keys fall back to 'Fee'", () => {
    // Bug: FEE_LABELS['constructor'] is a function, so it was rendered as code.
    for (const type of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      assert.equal(app.feeTypeLabel(type), "Fee", type);
    }
  });
});
