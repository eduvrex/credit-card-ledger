// Due dates, overdue detection and the minimum still owed, in app.js.
// Run with: node --test   (Node 18 or newer; no dependencies)

const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const app = require("../app.js");

const day = (y, m, d) => new Date(y, m - 1, d); // local midnight, month is 1-based here

function card(overrides = {}) {
  return {
    id: "c1",
    name: "Test card",
    issuer: "Test bank",
    balance: 1000,
    minimumPayment: 40,
    dueDay: 18,
    creditLimit: 5000,
    apr: 20,
    overdueClearedThrough: null,
    ...overrides,
  };
}

const pay = (amount, date, cardId = "c1") => ({ id: `${cardId}-${date}-${amount}`, cardId, amount, date });
const iso = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

describe("createDueDate clamps short months", () => {
  test("day 31 in February becomes the last day, in leap and common years", () => {
    assert.equal(iso(app.createDueDate(2027, 1, 31)), "2027-02-28");
    assert.equal(iso(app.createDueDate(2028, 1, 31)), "2028-02-29");
  });

  test("day 30 in April and day 29 in February are clamped too", () => {
    assert.equal(iso(app.createDueDate(2026, 3, 30)), "2026-04-30");
    assert.equal(iso(app.createDueDate(2026, 2, 29)), "2026-03-29"); // months are 0-based here
    assert.equal(iso(app.createDueDate(2027, 1, 29)), "2027-02-28");
  });
});

describe("next and last due dates", () => {
  test("next due date is this month when it has not passed, including today", () => {
    assert.equal(iso(app.getNextDueDate(18, day(2026, 6, 10))), "2026-06-18");
    assert.equal(iso(app.getNextDueDate(18, day(2026, 6, 18))), "2026-06-18");
  });

  test("next due date rolls to next month once today is past it", () => {
    assert.equal(iso(app.getNextDueDate(18, day(2026, 6, 19))), "2026-07-18");
  });

  test("day 31 on a 28-day February uses February 28 as the due date", () => {
    assert.equal(iso(app.getNextDueDate(31, day(2027, 2, 10))), "2027-02-28");
    assert.equal(iso(app.getNextDueDate(31, day(2027, 2, 28))), "2027-02-28");
  });

  test("last due date is the most recent one that has passed", () => {
    assert.equal(iso(app.getLastDueDate(18, day(2026, 6, 17))), "2026-05-18");
    assert.equal(iso(app.getLastDueDate(18, day(2026, 6, 18))), "2026-06-18");
  });

  test("month-end: day 31 on March 1 points back to February 28", () => {
    assert.equal(iso(app.getLastDueDate(31, day(2027, 3, 1))), "2027-02-28");
    assert.equal(iso(app.getNextDueDate(31, day(2027, 3, 1))), "2027-03-31");
  });

  test("leap year: day 29 falls on February 29 only in leap years", () => {
    assert.equal(iso(app.getNextDueDate(29, day(2028, 2, 1))), "2028-02-29");
    assert.equal(iso(app.getNextDueDate(29, day(2027, 2, 1))), "2027-02-28");
    assert.equal(iso(app.getLastDueDate(29, day(2028, 3, 1))), "2028-02-29");
  });

  test("year boundary: due dates roll across December and January", () => {
    assert.equal(iso(app.getLastDueDate(5, day(2027, 1, 3))), "2026-12-05");
    assert.equal(iso(app.getNextDueDate(5, day(2026, 12, 20))), "2027-01-05");
    assert.equal(iso(app.getLastDueDate(31, day(2027, 1, 10))), "2026-12-31");
  });
});

describe("overdue detection", () => {
  const today = day(2026, 6, 15);

  test("unpaid minimum after the due date is overdue", () => {
    assert.equal(app.isCardOverdue(card({ dueDay: 10 }), [], today), true);
  });

  test("a minimum paid since the due date clears it", () => {
    const payments = [pay(40, "2026-06-12")];
    assert.equal(app.isCardOverdue(card({ dueDay: 10 }), payments, today), false);
  });

  test("a partial payment is not enough", () => {
    const payments = [pay(25, "2026-06-12")];
    assert.equal(app.isCardOverdue(card({ dueDay: 10 }), payments, today), true);
  });

  test("on the due date itself the card is not overdue yet", () => {
    assert.equal(app.isCardOverdue(card({ dueDay: 15 }), [], today), false);
  });

  test("a zero balance is never overdue", () => {
    assert.equal(app.isCardOverdue(card({ balance: 0, dueDay: 10 }), [], today), false);
  });

  test("a bill due before the card was added is not overdue, the next one can be", () => {
    // Bug: a card added today with no payment history was flagged overdue straight away.
    const added = card({ dueDay: 10, addedOn: "2026-06-14" });
    assert.equal(app.isCardOverdue(added, [], day(2026, 6, 14)), false);
    assert.equal(app.getOutstandingMinimum(added, [], day(2026, 6, 14)), 40);
    assert.equal(app.getOutstandingMinimum(added, [pay(40, "2026-06-20")], day(2026, 6, 21)), 0);
    assert.equal(app.isCardOverdue(added, [], day(2026, 7, 11)), true);
  });

  test("a bill due the day the card was added still counts", () => {
    assert.equal(app.isCardOverdue(card({ dueDay: 10, addedOn: "2026-06-10" }), [], day(2026, 6, 12)), true);
  });

  test("'Mark current' stops the overdue flag until the next due date passes", () => {
    const cleared = card({ dueDay: 10, overdueClearedThrough: "2026-06-14" });
    assert.equal(app.isCardOverdue(cleared, [], today), false);
    assert.equal(app.isCardOverdue(cleared, [], day(2026, 7, 11)), true);
  });

  test("payments for another card do not count", () => {
    const payments = [pay(40, "2026-06-12", "other")];
    assert.equal(app.isCardOverdue(card({ dueDay: 10 }), payments, today), true);
  });
});

describe("minimum still owed on the next bill", () => {
  test("a payment before the due date covers that bill, so the next one is still owed", () => {
    const payments = [pay(40, "2026-06-08")];
    assert.equal(app.getOutstandingMinimum(card({ dueDay: 10 }), payments, day(2026, 6, 15)), 40);
  });

  test("a late payment that clears the overdue bill does not also clear the next one", () => {
    // The 12 June payment is for the bill due on the 10th; the 10 July bill is still owed in full.
    const payments = [pay(40, "2026-06-12")];
    assert.equal(app.getOutstandingMinimum(card({ dueDay: 10 }), payments, day(2026, 6, 15)), 40);
  });

  test("a late payment covers the bill first, and only the excess goes to the next bill", () => {
    const payments = [pay(60, "2026-06-12")];
    assert.equal(app.getOutstandingMinimum(card({ dueDay: 10 }), payments, day(2026, 6, 15)), 20);
  });

  test("never goes below zero when several payments overshoot", () => {
    // The 5 May payment covers the May bill; the June payments then overshoot the June bill.
    const payments = [pay(40, "2026-05-05"), pay(30, "2026-06-01"), pay(30, "2026-06-02")];
    assert.equal(app.getOutstandingMinimum(card({ dueDay: 10, minimumPayment: 40 }), payments, day(2026, 6, 9)), 0);
  });

  test("amounts are rounded to cents, so repeated small payments add up exactly", () => {
    const payments = [pay(0.3, "2026-05-05"), pay(0.1, "2026-06-01"), pay(0.2, "2026-06-02")];
    const owed = app.getOutstandingMinimum(card({ dueDay: 10, minimumPayment: 0.3 }), payments, day(2026, 6, 9));
    assert.equal(owed, 0);
  });
});

describe("date helpers", () => {
  test("daysBetween counts whole calendar days", () => {
    assert.equal(app.daysBetween(day(2026, 6, 10), day(2026, 6, 18)), 8);
    assert.equal(app.daysBetween(day(2027, 2, 28), day(2027, 3, 1)), 1);
  });

  test("todayAtMidnight has no time of day", () => {
    const today = app.todayAtMidnight();
    assert.equal(today.getHours(), 0);
    assert.equal(today.getMinutes(), 0);
  });
});

describe("payments made before the due date", () => {
  // Bug: overdue detection only counted payments made on or after the most recent due date.
  // Someone who paid on the 10th for an 18th due date was flagged overdue from the 19th.
  test("a minimum paid early still counts once the due date has passed", () => {
    const payments = [pay(40, "2026-06-10")];
    assert.equal(app.isCardOverdue(card({ dueDay: 18 }), payments, day(2026, 6, 19)), false);
  });

  test("a month-end due date is not missed by a payment made in February", () => {
    const payments = [pay(40, "2027-02-10")];
    assert.equal(app.isCardOverdue(card({ dueDay: 31 }), payments, day(2027, 3, 1)), false);
  });

  test("a payment on the due date pays that bill, not the next one", () => {
    // Bug: the payment on 18 June was counted towards the July minimum as well.
    const payments = [pay(40, "2026-06-18")];
    assert.equal(app.getOutstandingMinimum(card({ dueDay: 18 }), payments, day(2026, 7, 17)), 40);
  });

  test("a payment made before the last due date does not satisfy the next bill", () => {
    const payments = [pay(40, "2026-06-10")];
    assert.equal(app.isCardOverdue(card({ dueDay: 18 }), payments, day(2026, 7, 19)), true);
  });
});

describe("one payment covers one bill", () => {
  test("a late payment covers the bill that was due, not the next one as well", () => {
    // Bug: 40 paid on 19 June for the 18 June bill was also counted against the July minimum,
    // so July showed nothing owed. The payment can only go to one bill.
    const payments = [pay(40, "2026-06-19")];
    assert.equal(app.getOutstandingMinimum(card({ dueDay: 18 }), payments, day(2026, 6, 20)), 40);
  });
});
