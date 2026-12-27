const IS_BROWSER = typeof document !== "undefined";

const els = IS_BROWSER ? Object.fromEntries(Object.entries({
  planControls: "#plan-controls",
  budget: "#planner-budget",
  slider: "#budget-slider",
  sliderMin: "#slider-min",
  sliderMax: "#slider-max",
  planAnswer: "#plan-answer",
  planNote: "#plan-note",
  planChart: "#plan-chart",
  goal: "#goal",
  goalMonths: "#goal-months",
  goalResult: "#goal-result",
  useGoal: "#use-goal",
  overviewGrid: "#overview-grid",
  plannerSection: "#planner-section",
  target: "#planner-target",
  plannerResult: "#planner-result",
  portfolioSimulator: "#portfolio-simulator",
  cardList: "#card-list",
  paymentsChart: "#payments-chart",
  activityList: "#activity-list",
  paymentDrawer: "#payment-drawer",
  paymentForm: "#payment-form",
  paymentCard: "#payment-card",
  paymentAmount: "#payment-amount",
  paymentDate: "#payment-date",
  paymentCardInfo: "#payment-card-info",
  quickFills: "#quick-fills",
  payMinBtn: "#pay-min",
  payFullBtn: "#pay-full",
  feeForm: "#fee-form",
  feeCard: "#fee-card",
  feeDate: "#fee-date",
  feeAdjustBalance: "#fee-adjust-balance",
  feeAdjustHint: "#fee-adjust-hint",
  feeSubmitBtn: "#fee-submit",
  cardDrawer: "#card-drawer",
  cardDrawerTitle: "#card-drawer-title",
  cardForm: "#card-form",
  cardSubmit: "#card-submit",
  cancelEdit: "#cancel-edit",
  loadDemo: "#load-demo",
  exportData: "#export-data",
  appStatus: "#app-status",
}).map(([name, selector]) => [name, document.querySelector(selector)])) : {};

let state = {
  cards: [],
  payments: [],
  fees: [],
  dbPath: "",
};

let isBusy = false;
let budgetSuggested = false;
let latestComparison = null; // redrawn when the window changes width
let cardPanelState = { cardId: null, view: null, payments: {} };

function boot() {
  bindEvents();
  render();

  if (window.location.protocol === "file:") {
    setStatus("Run `python3 server.py` and open http://127.0.0.1:8000 so the app can talk to SQLite.", "error");
    return;
  }

  els.paymentDate.value = todayForInput();
  els.feeDate.value = todayForInput();
  refreshState();
}

function bindEvents() {
  els.cardForm.addEventListener("submit", handleCardSubmit);
  els.paymentForm.addEventListener("submit", handlePaymentSubmit);
  els.feeForm.addEventListener("submit", handleFeeSubmit);
  els.cancelEdit.addEventListener("click", resetCardForm);

  els.paymentCard.addEventListener("change", updatePaymentCardInfo);
  els.paymentAmount.addEventListener("input", updatePaymentCardInfo);

  els.payMinBtn.addEventListener("click", () => {
    const card = state.cards.find((c) => c.id === els.paymentCard.value);
    if (card) fillPaymentAmount(Math.min(getOutstandingMinimum(card) || card.minimumPayment, card.balance));
  });

  els.payFullBtn.addEventListener("click", () => {
    const card = state.cards.find((c) => c.id === els.paymentCard.value);
    if (card) fillPaymentAmount(card.balance);
  });

  els.loadDemo.addEventListener("click", async () => {
    if (!window.confirm("Replace everything in this ledger with demo cards and payments?")) {
      return;
    }

    await runMutation(() => request("/api/demo", { method: "POST" }), "Demo data loaded.");
  });

  els.exportData.addEventListener("click", exportSnapshot);

  els.budget.addEventListener("input", () => {
    saveBudget(readBudget());
    renderPlan();
  });
  els.slider.addEventListener("input", () => setBudget(Number(els.slider.value)));
  els.target.addEventListener("input", renderPlan);
  els.goalMonths.addEventListener("change", () => renderGoal(readTargetUtil()));
  els.useGoal.addEventListener("click", () => {
    if (!els.useGoal.dataset.budget) return;
    setBudget(Number(els.useGoal.dataset.budget));
    els.planControls.scrollIntoView({ behavior: "smooth", block: "center" });
  });
  els.planNote.addEventListener("click", (event) => {
    if (event.target.closest("[data-open-card]")) openCardForm();
  });
  new ResizeObserver(() => {
    if (latestComparison && els.planChart.firstChild) drawPlanChart(latestComparison);
  }).observe(els.planChart);

  els.feeAdjustBalance.addEventListener("change", updateFeeAdjustUI);

  els.cardList.addEventListener("input", (event) => {
    const input = event.target.closest("[data-payoff-input]");
    if (!input) return;
    const cardId = input.dataset.payoffInput;
    cardPanelState.payments[cardId] = parseFloat(input.value) || 0;
    const resultEl = document.getElementById(`payoff-result-${cardId}`);
    if (resultEl) {
      const card = state.cards.find((c) => c.id === cardId);
      if (card) resultEl.innerHTML = buildPayoffResultHTML(card);
    }
  });

  els.cardList.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button || isBusy) {
      return;
    }

    const { action, id } = button.dataset;

    if (action === "edit") {
      populateCardForm(id);
      return;
    }

    if (action === "delete") {
      if (!window.confirm("Delete this card and its payment history?")) {
        return;
      }

      const deleted = await runMutation(
        () => request(`/api/cards/${encodeURIComponent(id)}`, { method: "DELETE" }),
        "Card deleted."
      );
      if (deleted) resetCardForm();
      return;
    }

    if (action === "pay") {
      const card = state.cards.find((c) => c.id === id);
      els.paymentCard.value = id;
      els.paymentDrawer.open = true;
      if (card) fillPaymentAmount(Math.min(getOutstandingMinimum(card) || card.minimumPayment, card.balance));
      els.paymentAmount.focus({ preventScroll: true });
      els.paymentDrawer.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }

    if (action === "clear-overdue") {
      await runMutation(
        () => request(`/api/cards/${encodeURIComponent(id)}/clear-overdue`, { method: "POST" }),
        "Card marked as current."
      );
      return;
    }

    if (action === "toggle-history" || action === "toggle-payoff") {
      const view = action === "toggle-history" ? "history" : "payoff";
      if (cardPanelState.cardId === id && cardPanelState.view === view) {
        cardPanelState.cardId = null;
        cardPanelState.view = null;
      } else {
        cardPanelState.cardId = id;
        cardPanelState.view = view;
      }
      renderCards();
    }
  });

  els.activityList.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-payment-id], button[data-fee-id]");
    if (!button || isBusy) return;

    if (button.dataset.paymentId) {
      await runMutation(
        () => request(`/api/payments/${encodeURIComponent(button.dataset.paymentId)}`, { method: "DELETE" }),
        "Payment removed and balance restored."
      );
    } else if (button.dataset.feeId) {
      await runMutation(
        () => request(`/api/fees/${encodeURIComponent(button.dataset.feeId)}`, { method: "DELETE" }),
        "Fee removed and balance adjusted."
      );
    }
  });
}

async function handleCardSubmit(event) {
  event.preventDefault();
  if (isBusy) {
    return;
  }

  const formData = new FormData(event.currentTarget);
  const cardId = document.querySelector("#card-id").value.trim();

  // Values are sent as typed. The server checks them and explains anything wrong.
  const card = {
    id: cardId || undefined,
    name: formData.get("name").toString().trim(),
    issuer: formData.get("issuer").toString().trim(),
    balance: toAmount(formData.get("balance")),
    minimumPayment: toAmount(formData.get("minimum")),
    dueDay: toNumberOrNull(formData.get("dueDay")),
    creditLimit: toOptionalAmount(formData.get("limit")),
    apr: toOptionalAmount(formData.get("apr")),
  };

  const saved = await runMutation(
    () =>
      request("/api/cards", {
        method: "POST",
        body: JSON.stringify(card),
      }),
    cardId ? "Card updated." : "Card saved."
  );

  if (saved) resetCardForm();
}

async function handlePaymentSubmit(event) {
  event.preventDefault();
  if (isBusy) {
    return;
  }

  const form = event.currentTarget; // null once the handler awaits
  const formData = new FormData(form);
  const payload = {
    cardId: formData.get("cardId").toString(),
    amount: toAmount(formData.get("amount")),
    date: formData.get("date").toString(),
    note: formData.get("note").toString().trim(),
  };

  const saved = await runMutation(
    () =>
      request("/api/payments", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    "Payment recorded."
  );

  if (!saved) return;
  form.reset();
  els.paymentDate.value = todayForInput();
  updatePaymentCardInfo();
}

async function handleFeeSubmit(event) {
  event.preventDefault();
  if (isBusy) return;

  const form = event.currentTarget; // null once the handler awaits
  const formData = new FormData(form);
  const adjustBalance = els.feeAdjustBalance.checked;
  const payload = {
    cardId: formData.get("cardId").toString(),
    amount: toAmount(formData.get("amount")),
    date: formData.get("date").toString(),
    type: formData.get("type").toString(),
    note: formData.get("note").toString().trim(),
    adjustBalance,
  };

  const saved = await runMutation(
    () => request("/api/fees", { method: "POST", body: JSON.stringify(payload) }),
    adjustBalance ? "Fee recorded and added to balance." : "Fee recorded (balance unchanged)."
  );

  if (!saved) return;
  form.reset();
  els.feeDate.value = todayForInput();
  els.feeAdjustBalance.checked = true;
  updateFeeAdjustUI();
}

function fillPaymentAmount(amount) {
  els.paymentAmount.value = roundAmount(Number(amount));
  updatePaymentCardInfo();
}

function updateFeeAdjustUI() {
  const adjusting = els.feeAdjustBalance.checked;
  els.feeAdjustHint.textContent = adjusting
    ? "(will increase card balance)"
    : "(already in the balance)";
  els.feeSubmitBtn.textContent = adjusting ? "Add fee to balance" : "Record fee only";
}

// Returns true when the change was saved, so callers only clear their form after success.
async function runMutation(work, successMessage) {
  setBusy(true);
  try {
    await work();
    await refreshState(successMessage);
    return true;
  } catch (error) {
    setStatus(error.message, "error");
    return false;
  } finally {
    setBusy(false);
  }
}

async function refreshState(successMessage = "") {
  try {
    const nextState = await request("/api/state");
    state = {
      cards: Array.isArray(nextState.cards) ? nextState.cards : [],
      payments: Array.isArray(nextState.payments) ? nextState.payments : [],
      fees: Array.isArray(nextState.fees) ? nextState.fees : [],
      dbPath: nextState.dbPath || "",
    };
    render();

    if (successMessage) {
      setStatus(successMessage, "success");
    } else if (state.dbPath) {
      setStatus(`Saved on this computer in ${state.dbPath}`, "ok");
    } else {
      setStatus("Saved on this computer", "ok");
    }
  } catch (error) {
    render();
    setStatus(
      "Could not reach the local server. Start `python3 server.py`, then open http://127.0.0.1:8000.",
      "error"
    );
  }
}

function render() {
  renderPlan();
  renderOverview();
  renderCards();
  renderPaymentsChart();
  renderActivity();
  renderPaymentOptions();
}

/* The plan: when the balances reach zero */

const BUDGET_KEY = "cc-ledger-monthly-budget";
const GOAL_MONTHS = [3, 6, 9, 12, 18, 24, 36];
const MAX_MONTHS = 600;

function combinedMinimums(cards) {
  return roundAmount(cards.reduce((sum, card) => sum + Math.min(Number(card.minimumPayment || 0), Number(card.balance || 0)), 0));
}

function reachesZeroWithin(plan, months) {
  return Boolean(plan) && plan.months !== null && plan.months <= months;
}

// The smallest whole-dollar monthly payment that clears every card within `targetMonths`, highest rate first.
// Null when there is nothing to pay off or the target is not a whole number of months.
function budgetForMonths(targetMonths, targetUtil = 30, cards = state.cards, payments = state.payments, today = todayAtMidnight()) {
  const owed = cards.reduce((sum, card) => sum + Number(card.balance || 0), 0);
  if (owed <= 0 || !Number.isInteger(targetMonths) || targetMonths < 1) return null;

  const works = (budget) => reachesZeroWithin(simulatePortfolioPayoff(budget, "avalanche", targetUtil, cards, payments, today), targetMonths);

  // Paying everything plus one month of interest always works, so the answer is at or below `high`.
  let low = 0;
  let high = Math.ceil(cards.reduce((sum, card) => sum + Number(card.balance || 0) * (1 + Number(card.apr || 0) / 1200), 0)) + 1;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (works(middle)) high = middle;
    else low = middle;
  }
  return high;
}

// The chosen payment next to paying only today's combined minimum every month.
// `interestSaved` and `monthsSaved` are null when the minimum alone never clears the balance.
function comparePlanToMinimum(budget, targetUtil = 30, cards = state.cards, payments = state.payments, today = todayAtMidnight()) {
  const simulate = (amount) => simulatePortfolioPayoff(amount, "avalanche", targetUtil, cards, payments, today);
  const plan = simulate(budget);
  const minimumPayment = combinedMinimums(cards);
  const minimum = simulate(minimumPayment);
  const comparable = Boolean(plan && minimum) && plan.months !== null && minimum.months !== null;
  return {
    plan,
    minimum,
    minimumPayment,
    interestSaved: comparable ? roundAmount(minimum.totalInterest - plan.totalInterest) : null,
    monthsSaved: comparable ? minimum.months - plan.months : null,
  };
}

function formatDuration(months) {
  const plural = (count, unit) => `${count} ${unit}${count === 1 ? "" : "s"}`;
  const years = Math.floor(months / 12);
  const rest = months % 12;
  if (years === 0) return plural(rest, "month");
  return rest === 0 ? plural(years, "year") : `${plural(years, "year")} ${plural(rest, "month")}`;
}

// How many months the chart covers: the whole minimum-only path when it fits, otherwise enough to show it is still going.
function chartMonths(plan, minimum) {
  const planMonths = plan && plan.months !== null ? plan.months : 0;
  const minimumMonths = minimum && minimum.months !== null ? minimum.months : Infinity;
  return Math.max(planMonths + 1, Math.min(minimumMonths, Math.max(60, planMonths * 3)));
}

// Month-end balances as stairs down to zero. The answer color is used once: for the months with nothing owed.
function buildStairsSVG({ plan, minimum, minimumPayment }, width, height, today = todayAtMidnight()) {
  if (!plan || width < 50) return "";
  const TOP = 26;
  const BOTTOM = 30;
  const FONT = 14;
  const span = chartMonths(plan, minimum);
  const done = plan.months !== null;
  const planSteps = plan.schedule.slice(0, span + 1);
  // The simulation stops once it is clear the balance won't fall. Carry its last step on, so the chart shows that.
  const growth = done || planSteps.length < 2 ? 0 : planSteps.at(-1) - planSteps.at(-2);
  while (!done && planSteps.length <= span) planSteps.push(planSteps.at(-1) + growth);
  const minimumSteps = minimum ? minimum.schedule.slice(0, span + 1) : [];
  const highest = Math.max(...planSteps, ...minimumSteps);
  const floor = height - BOTTOM;
  const x = (month) => (month / span) * width;
  const y = (balance) => floor - (balance / highest) * (floor - TOP);
  const stairs = (steps) => steps.slice(1).reduce(
    (path, balance, i) => `${path}H${x(i + 1).toFixed(1)}V${y(balance).toFixed(1)}`,
    `M0 ${y(steps[0]).toFixed(1)}`
  );

  const showMinimum = minimumSteps.length > 1 && (!done || minimum.months === null || minimum.months > plan.months * 1.15);
  const end = done ? x(plan.months) : width;
  const endLabel = (month) => `<text class="stairs__label" x="${width}" y="${height - 6}" text-anchor="end" font-size="${FONT}">${formatPayoffMonth(month, today)}</text>`;
  const parts = [`<path class="stairs__floor" d="M0 ${floor}H${width}"/>`];

  if (showMinimum) {
    const at = Math.round(span * 0.45);
    parts.push(`<path class="stairs__minimum" d="${stairs(minimumSteps)}"/>`);
    if (minimumSteps[at] !== undefined && width > 420) {
      parts.push(`<text class="stairs__label" x="${x(at) + 8}" y="${y(minimumSteps[at - 1]) - 8}" font-size="${FONT}">Fixed ${formatCurrency(minimumPayment)} a month</text>`);
    }
  }

  parts.push(`<path class="stairs__plan" d="${stairs(planSteps)}"/>`);
  parts.push(`<text class="stairs__label" x="0" y="${TOP - 10}" font-size="${FONT}">${formatCurrency(planSteps[0])}</text>`);
  parts.push(`<text class="stairs__label" x="0" y="${height - 6}" font-size="${FONT}">Today</text>`);

  if (done) {
    const label = formatPayoffMonth(plan.months, today);
    const anchor = end > width - 70 ? "end" : end < 110 ? "start" : "middle";
    const labelX = anchor === "start" ? Math.max(end, 56) : anchor === "end" ? width : end;
    parts.push(`<path class="stairs__free" d="M${end.toFixed(1)} ${floor}H${width}"/>`);
    parts.push(`<text class="stairs__label stairs__label--free" x="${labelX.toFixed(1)}" y="${height - 6}" text-anchor="${anchor}" font-size="${FONT}">${label}</text>`);
    if (showMinimum && minimum.months === span && labelX < width - 200) parts.push(endLabel(span));
  } else if (showMinimum && minimum.months === span) {
    parts.push(endLabel(span));
  }

  const summary = done
    ? `The balance falls from ${formatCurrency(planSteps[0])} to zero in ${formatDuration(plan.months)}.`
    : `The balance starts at ${formatCurrency(planSteps[0])} and does not reach zero.`;
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${summary}">${parts.join("")}</svg>`;
}

function readBudget() {
  return Math.max(0, parseFloat(els.budget.value) || 0);
}

function readTargetUtil() {
  return Math.max(1, Math.min(100, parseFloat(els.target.value) || 30));
}

function saveBudget(budget) {
  try {
    window.localStorage.setItem(BUDGET_KEY, String(budget));
  } catch {
    // Private windows can refuse storage. The plan still works, it just isn't remembered.
  }
}

function loadBudget() {
  try {
    return parseFloat(window.localStorage.getItem(BUDGET_KEY)) || 0;
  } catch {
    return 0;
  }
}

function setBudget(budget) {
  els.budget.value = budget;
  saveBudget(budget);
  renderPlan();
}

function renderPlan() {
  const owed = roundAmount(state.cards.reduce((sum, card) => sum + Number(card.balance || 0), 0));
  const hasDebt = owed > 0;
  els.planControls.hidden = !hasDebt;
  els.goal.hidden = !hasDebt;
  els.plannerSection.hidden = !hasDebt;

  if (!hasDebt) {
    els.planAnswer.textContent = state.cards.length === 0 ? "Add a card to find out." : "You already are.";
    els.planAnswer.classList.toggle("is-waiting", state.cards.length === 0);
    els.planNote.innerHTML = state.cards.length === 0
      ? `<p>Enter a balance, a rate and a minimum payment, or load the demo to look around.</p><button class="button" type="button" data-open-card>Add your first card</button>`
      : `<p>Nothing is owed on any card.</p>`;
    els.planChart.innerHTML = "";
    return;
  }

  // First visit: suggest the payment that finishes in a year. Only once, so the box can be cleared and retyped.
  if (!budgetSuggested) {
    budgetSuggested = true;
    els.budget.value = loadBudget() || Math.max(budgetForMonths(12) || 0, Math.ceil(combinedMinimums(state.cards)));
  }

  const budget = readBudget();
  const targetUtil = readTargetUtil();
  const comparison = comparePlanToMinimum(budget, targetUtil);
  const { plan, minimum, minimumPayment, interestSaved, monthsSaved } = comparison;
  syncSlider(budget, minimumPayment, owed);

  els.planAnswer.classList.remove("is-waiting");
  const notes = [];
  if (!plan) {
    els.planAnswer.textContent = "Enter an amount.";
    els.planAnswer.classList.add("is-waiting");
  } else if (plan.months === null) {
    els.planAnswer.textContent = "Not at this rate.";
    els.planAnswer.classList.add("is-waiting");
    notes.push(`${formatCurrency(monthlyInterest(state.cards))} of interest is added every month, so ${formatCurrency(budget)} doesn't bring the balance down.`);
  } else {
    els.planAnswer.textContent = `In ${formatDuration(plan.months)}.`;
    notes.push(`You'd pay <strong>${formatCurrency(plan.totalInterest)}</strong> in interest and finish in ${formatPayoffMonth(plan.months)}.`);
    if (minimum && minimum.months === null) {
      notes.push(`Paying a fixed ${formatCurrency(minimumPayment)} a month, today's minimums, would never clear these cards.`);
    } else if (monthsSaved > 0) {
      notes.push(`Paying a fixed ${formatCurrency(minimumPayment)} a month, today's minimums, would take ${formatDuration(minimum.months)} and cost <strong>${formatCurrency(interestSaved)}</strong> more.`);
    }
    const more = simulatePortfolioPayoff(budget + 50, "avalanche", targetUtil);
    const extra = more && more.months !== null ? roundAmount(plan.totalInterest - more.totalInterest) : 0;
    if (plan.months > 1 && extra > 0) notes.push(`Another $50 a month would save ${formatCurrency(extra)} more.`);
  }
  if (budget > 0 && budget < minimumPayment) {
    notes.push(`<span class="is-warning">This is below your combined minimums of ${formatCurrency(minimumPayment)}. Late fees aren't included.</span>`);
  }
  els.planNote.innerHTML = notes.map((note) => `<p>${note}</p>`).join("");

  drawPlanChart(comparison);
  renderGoal(targetUtil);
  renderMonth(budget, targetUtil);
  renderOrder(budget, targetUtil, comparison);
}

function drawPlanChart(comparison) {
  latestComparison = comparison;
  const width = Math.floor(els.planChart.clientWidth);
  els.planChart.innerHTML = buildStairsSVG(comparison, width, Math.round(Math.max(220, Math.min(380, width * 0.5))));
}

function syncSlider(budget, minimumPayment, owed) {
  const min = Math.max(10, Math.ceil(minimumPayment / 10) * 10);
  const max = Math.max(min + 100, Math.ceil(owed / 3 / 50) * 50);
  els.slider.min = min;
  els.slider.max = max;
  els.slider.step = Math.max(10, Math.round((max - min) / 100 / 10) * 10);
  els.slider.value = Math.max(min, Math.min(max, budget));
  els.sliderMin.textContent = `$${min.toLocaleString("en-US")}`;
  els.sliderMax.textContent = `$${max.toLocaleString("en-US")}`;
}

function renderGoal(targetUtil) {
  if (els.goalMonths.options.length === 0) {
    els.goalMonths.innerHTML = GOAL_MONTHS
      .map((months) => `<option value="${months}"${months === 12 ? " selected" : ""}>${formatDuration(months)} (${formatPayoffMonth(months)})</option>`)
      .join("");
  }
  const budget = budgetForMonths(Number(els.goalMonths.value), targetUtil);
  els.goalResult.innerHTML = budget === null ? "" : `Pay <strong>${wholeDollars(budget)}</strong> a month.`;
  els.useGoal.dataset.budget = budget ?? "";
}

// One card's interest for one month, rounded to the cent. Every payoff figure adds up these rounded charges,
// so total paid minus the starting balance equals total interest once the balance is cleared.
function monthlyCharge(balance, apr) {
  // Work from whole cents. The tiny nudge stops an exact half cent being rounded down by binary noise.
  const cents = Math.round(Number(balance || 0) * 100);
  return Math.round(cents * Number(apr || 0) / 1200 + 1e-7) / 100;
}

function monthlyInterest(cards) {
  return roundAmount(cards.reduce((sum, card) => sum + monthlyCharge(card.balance, card.apr), 0));
}

/* The figures under the plan */

function renderOverview() {
  if (state.cards.length === 0) {
    els.overviewGrid.innerHTML = "";
    return;
  }

  const sorted = getSortedCardsByDue();
  const overdue = sorted.filter((card) => card.overdue);
  const overdueTotal = overdue.reduce((sum, card) => sum + getOutstandingMinimum(card), 0);
  const minimums = state.cards.reduce((sum, card) => sum + getOutstandingMinimum(card), 0);
  const balance = state.cards.reduce((sum, card) => sum + Number(card.balance || 0), 0);
  const interest = monthlyInterest(state.cards);
  const goals = getUtilizationGoals(state.cards);
  const missingApr = state.cards.filter((card) => card.apr === null || card.apr === undefined).length;

  const facts = [
    {
      term: "Owed",
      value: formatCurrency(balance),
      detail: `on ${state.cards.length} card${state.cards.length === 1 ? "" : "s"}`,
    },
    overdue.length > 0
      ? {
          term: "Overdue",
          value: formatCurrency(overdueTotal),
          detail: overdue.map((card) => escapeHtml(card.name)).join(", "),
          alert: true,
        }
      : { term: "Minimums still due", value: formatCurrency(minimums), detail: minimums > 0 ? "this cycle" : "all covered this cycle" },
    {
      term: "Interest this month",
      value: formatCurrency(interest),
      detail: missingApr > 0 ? `${missingApr} card${missingApr === 1 ? " has" : "s have"} no rate yet` : "at today's balances",
    },
    goals
      ? {
          term: "Credit used",
          value: `${goals.rawUtil}%`,
          detail: goals.nextMilestone === undefined
            ? "under the usual 30% mark"
            : `${formatCurrency(goals.toNextMilestone)} gets every card under ${goals.nextMilestone}%`,
        }
      : { term: "Credit used", value: "—", detail: "add credit limits to see this" },
  ];

  els.overviewGrid.innerHTML = facts
    .map(({ term, value, detail, alert }) => `
      <div class="fact${alert ? " fact--alert" : ""}">
        <dt>${term}</dt>
        <dd><strong>${value}</strong><span>${detail}</span></dd>
      </div>`)
    .join("");
}

function getUtilizationGoals(cards) {
  const totalBalance = cards.reduce((sum, card) => sum + Number(card.balance || 0), 0);
  const totalLimit = cards.reduce((sum, card) => sum + Number(card.creditLimit || 0), 0);
  if (totalLimit === 0) return null;

  const rawUtil = Math.round((totalBalance / totalLimit) * 100);
  const totalToHealthy = cards.reduce((sum, card) => {
    if (!card.creditLimit) return sum;
    return sum + Math.max(0, Number(card.balance) - card.creditLimit * 0.30);
  }, 0);
  const annualInterest = cards.reduce((sum, card) => {
    if (!card.apr || !card.balance) return sum;
    return sum + Number(card.balance) * Number(card.apr) / 100;
  }, 0);

  // Milestones below the current utilisation, highest first. The first one is the nearest goal.
  const milestones = [90, 70, 50, 30].filter((t) => rawUtil > t);
  const nextMilestone = milestones[0];
  const toNextMilestone = nextMilestone === undefined ? 0 : cards.reduce((sum, card) => {
    if (!card.creditLimit) return sum;
    return sum + Math.max(0, Number(card.balance) - card.creditLimit * (nextMilestone / 100));
  }, 0);

  return { rawUtil, totalToHealthy, annualInterest, nextMilestone, toNextMilestone };
}

function calcPayoff(balance, apr, monthlyPayment) {
  if (balance <= 0) return { months: 0, totalInterest: 0, schedule: [0] };
  if (monthlyPayment <= 0) return null;
  let b = balance;
  let totalInterest = 0;
  const schedule = [balance];
  for (let m = 0; m < 600; m++) {
    const interest = monthlyCharge(b, apr);
    totalInterest += interest;
    b = roundAmount(b + interest - monthlyPayment);
    if (b <= 0) {
      schedule.push(0);
      return { months: m + 1, totalInterest: roundAmount(totalInterest), schedule };
    }
    schedule.push(b);
  }
  return null; // payment can't cover interest
}

function buildPayoffResultHTML(card) {
  const payment = cardPanelState.payments[card.id] ?? Number(card.minimumPayment);
  const balance = Number(card.balance);
  const result = calcPayoff(balance, Number(card.apr || 0), payment);

  if (result && result.months === 0) return `<p>Nothing is owed on this card.</p>`;
  if (!result) {
    return `<p>${formatCurrency(monthlyInterest([card]))} of interest is added every month, so ${formatCurrency(payment)} doesn't bring this balance down.</p>`;
  }
  const interest = result.totalInterest > 0 ? `, with <strong>${formatCurrency(result.totalInterest)}</strong> in interest` : "";
  return `<p>Paid off in <strong class="is-free">${formatDuration(result.months)}</strong>, by ${formatPayoffMonth(result.months)}${interest}.</p>`;
}

function simulatePortfolioPayoff(monthlyBudget, strategy, targetUtil, cardsInput = state.cards, payments = state.payments, today = todayAtMidnight()) {
  const cards = cardsInput
    .filter((card) => Number(card.balance || 0) > 0)
    .map((card) => ({
      id: card.id,
      name: card.name,
      balance: Number(card.balance || 0),
      apr: Number(card.apr || 0),
      minimumPayment: Number(card.minimumPayment || 0),
      creditLimit: Number(card.creditLimit || 0),
      overdue: isCardOverdue(card, payments, today),
      minimumGap: getOutstandingMinimum(card, payments, today),
      dueDay: Number(card.dueDay || 1),
    }));

  if (cards.length === 0) {
    return { months: 0, totalInterest: 0, totalPaid: 0, schedule: [0], warning: "" };
  }

  if (monthlyBudget <= 0) {
    return null;
  }

  const combinedMinimums = roundAmount(cards.reduce((sum, card) => sum + Math.min(card.minimumPayment, card.balance), 0));
  // Every card's limit counts, including cards already paid off, because they still sit in the utilisation ratio.
  const totalLimit = cardsInput.reduce((sum, card) => sum + Number(card.creditLimit || 0), 0);
  const schedule = [roundAmount(cards.reduce((sum, card) => sum + card.balance, 0))];
  let totalInterest = 0;
  let totalPaid = 0;
  let warning = monthlyBudget < combinedMinimums
    ? "Monthly budget is below combined minimums. Projection excludes missed-payment fees."
    : "";

  for (let month = 0; month < 600; month++) {
    if (schedule[schedule.length - 1] <= 0.005) {
      break;
    }

    let monthInterest = 0;
    for (const card of cards) {
      if (card.balance <= 0) continue;
      const interest = monthlyCharge(card.balance, card.apr);
      monthInterest += interest;
      totalInterest += interest;
      card.balance = roundAmount(card.balance + interest);
    }

    const paidThisMonth = allocateSimulationBudget(cards, monthlyBudget, strategy, targetUtil, month === 0, today);
    totalPaid = roundAmount(totalPaid + paidThisMonth);
    const monthEndBalance = roundAmount(cards.reduce((sum, card) => sum + card.balance, 0));
    schedule.push(monthEndBalance);

    if (monthEndBalance <= 0.005) {
      return {
        months: month + 1,
        totalInterest: roundAmount(totalInterest),
        totalPaid,
        schedule,
        warning,
        utilAfter12: totalLimit > 0 ? Math.round(((schedule[Math.min(12, schedule.length - 1)] || 0) / totalLimit) * 100) : null,
      };
    }

    const priorBalance = schedule[schedule.length - 2];
    if (paidThisMonth <= monthInterest + 0.005 && monthEndBalance >= priorBalance - 0.005) {
      warning = warning || "Budget does not cover interest well enough to pay these balances down.";
      return {
        months: null,
        totalInterest: roundAmount(totalInterest),
        totalPaid,
        schedule,
        warning,
        utilAfter12: totalLimit > 0 ? Math.round(((schedule[Math.min(12, schedule.length - 1)] || monthEndBalance) / totalLimit) * 100) : null,
      };
    }
  }

  warning = warning || "Projection runs longer than 50 years at this payment level.";
  return {
    months: null,
    totalInterest: roundAmount(totalInterest),
    totalPaid,
    schedule,
    warning,
    utilAfter12: totalLimit > 0 ? Math.round(((schedule[Math.min(12, schedule.length - 1)] || schedule[schedule.length - 1]) / totalLimit) * 100) : null,
  };
}

function allocateSimulationBudget(cards, monthlyBudget, strategy, targetUtil, includeCurrentOverdue, today = todayAtMidnight()) {
  let remaining = roundAmount(monthlyBudget);

  const currentUtilization = (card) =>
    card.creditLimit > 0 ? (card.balance / card.creditLimit) * 100 : null;

  const applyPayment = (card, requested) => {
    const payment = Math.min(roundAmount(requested), card.balance, remaining);
    if (payment <= 0.005) return 0;
    card.balance = roundAmount(card.balance - payment);
    remaining = roundAmount(remaining - payment);
    return payment;
  };

  if (includeCurrentOverdue) {
    const overdueCards = cards
      .filter((card) => card.balance > 0 && card.overdue && card.minimumGap > 0.009)
      .sort((a, b) =>
        getLastDueDate(a.dueDay, today) - getLastDueDate(b.dueDay, today)
        || b.minimumGap - a.minimumGap
        || b.apr - a.apr
      );

    for (const card of overdueCards) {
      applyPayment(card, card.minimumGap);
      if (remaining < 0.01) return roundAmount(monthlyBudget - remaining);
    }
  }

  const minimumCards = cards
    .filter((card) => card.balance > 0 && (!includeCurrentOverdue || !card.overdue))
    .sort((a, b) => b.apr - a.apr || compareNullableNumbersDesc(currentUtilization(a), currentUtilization(b)));

  for (const card of minimumCards) {
    applyPayment(card, Math.min(card.minimumPayment, card.balance));
    if (remaining < 0.01) return roundAmount(monthlyBudget - remaining);
  }

  const milestones = getPlannerUtilizationMilestones(targetUtil);

  if (strategy === "hybrid" || strategy === "utilization") {
    for (const threshold of milestones) {
      const candidates = cards
        .filter((card) => card.balance > 0 && card.creditLimit > 0 && (card.balance / card.creditLimit) * 100 > threshold + 0.01)
        .sort((a, b) => {
          const aGap = (a.balance / a.creditLimit) * 100 - threshold;
          const bGap = (b.balance / b.creditLimit) * 100 - threshold;
          return bGap - aGap || b.apr - a.apr;
        });

      for (const card of candidates) {
        const targetBalance = card.creditLimit * (threshold / 100);
        applyPayment(card, Math.max(0, roundAmount(card.balance - targetBalance)));
        if (remaining < 0.01) return roundAmount(monthlyBudget - remaining);
      }
    }
  }

  const extraSort = strategy === "utilization"
    ? (a, b) =>
        compareNullableNumbersDesc(currentUtilization(a), currentUtilization(b))
        || b.apr - a.apr
        || a.balance - b.balance
    : (a, b) =>
        b.apr - a.apr
        || compareNullableNumbersDesc(currentUtilization(a), currentUtilization(b))
        || a.balance - b.balance;

  for (const card of cards.filter((card) => card.balance > 0).sort(extraSort)) {
    applyPayment(card, card.balance);
    if (remaining < 0.01) break;
  }

  return roundAmount(monthlyBudget - remaining);
}

// Build the target month from its first day. Calling setMonth() on the 31st would overflow into the next month.
function formatPayoffMonth(months, from = new Date()) {
  const payoffDate = new Date(from.getFullYear(), from.getMonth() + months, 1);
  return payoffDate.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

function buildHistoryPanelHTML(card) {
  const items = [
    ...state.payments.filter((p) => p.cardId === card.id).map((p) => ({ ...p, isFee: false })),
    ...state.fees.filter((f) => f.cardId === card.id).map((f) => ({ ...f, isFee: true })),
  ].sort((a, b) => b.date.localeCompare(a.date));

  if (items.length === 0) return `<p>No payments or fees recorded for this card yet.</p>`;

  return `<ul class="rows rows--tight">${items.map((item) => {
    const details = [
      item.isFee ? feeTypeLabel(item.type) : "Payment",
      item.isFee && item.balanceAdjusted === false ? "already in the balance" : "",
      item.note ? escapeHtml(item.note) : "",
    ].filter(Boolean).join(", ");
    return `
      <li>
        <div><strong>${formatDate(new Date(`${item.date}T00:00:00`))}</strong><span>${details}</span></div>
        <span class="amount${item.isFee ? " is-alert" : ""}">${item.isFee ? "+" : "−"}${formatCurrency(item.amount)}</span>
      </li>`;
  }).join("")}</ul>`;
}

function describeDue(card) {
  if (Number(card.balance) <= 0) return { text: "Nothing due", tone: "" };
  if (card.overdue) {
    return { text: `${formatCurrency(getOutstandingMinimum(card))} overdue since ${formatShortDate(getLastDueDate(card.dueDay))}`, tone: "is-alert" };
  }
  const days = daysBetween(todayAtMidnight(), card.nextDueDate);
  const when = days === 0 ? "today" : days === 1 ? "tomorrow" : `${formatShortDate(card.nextDueDate)}, in ${days} days`;
  const due = getOutstandingMinimum(card);
  return due > 0.009
    ? { text: `${formatCurrency(due)} due ${when}`, tone: days <= 3 ? "is-soon" : "" }
    : { text: `Minimum covered. Next due ${when}`, tone: "" };
}

function renderCards() {
  // Close panel if its card was deleted
  if (cardPanelState.cardId && !state.cards.find((c) => c.id === cardPanelState.cardId)) {
    cardPanelState.cardId = null;
    cardPanelState.view = null;
  }

  if (state.cards.length === 0) {
    els.cardList.innerHTML = `<p class="empty-state">No cards yet.</p>`;
    return;
  }

  els.cardList.innerHTML = getSortedCardsByDue()
    .map((card) => {
      const id = escapeHtml(card.id);
      const due = describeDue(card);
      const limit = Number(card.creditLimit || 0);
      const used = limit ? Math.round((card.balance / limit) * 100) : null;
      const isOpen = (view) => cardPanelState.cardId === card.id && cardPanelState.view === view;

      let panelHTML = "";
      if (isOpen("history")) {
        panelHTML = `<div class="card-panel">${buildHistoryPanelHTML(card)}</div>`;
      } else if (isOpen("payoff")) {
        const monthlyPayment = cardPanelState.payments[card.id] ?? Number(card.minimumPayment);
        panelHTML = `
          <div class="card-panel">
            <label class="inline-field">Paying each month
              <span class="money-input"><span aria-hidden="true">$</span>
                <input type="number" min="0.01" step="1" value="${monthlyPayment}" data-payoff-input="${id}" /></span>
            </label>
            <div id="payoff-result-${id}">${buildPayoffResultHTML(card)}</div>
          </div>`;
      }

      const toggle = (view, label) =>
        `<button class="text-button" type="button" aria-expanded="${isOpen(view)}" data-action="toggle-${view}" data-id="${id}">${label}</button>`;

      return `
        <article class="account">
          <div class="account__name">
            <h3>${escapeHtml(card.name)}</h3>
            <p>${escapeHtml(card.issuer)}, ${formatAprLabel(card.apr)}</p>
          </div>
          <p class="account__due ${due.tone}">${due.text}</p>
          <p class="account__balance">${formatCurrency(card.balance)}</p>
          ${used === null
            ? `<p class="account__used">No credit limit set</p>`
            : `<div class="account__used">
                <div class="meter" style="--used:${Math.min(100, used)}%"><span></span></div>
                <p>${used}% of ${formatCurrency(limit)} used</p>
              </div>`}
          <div class="account__actions">
            <button class="text-button" type="button" data-action="pay" data-id="${id}">Record a payment</button>
            ${toggle("payoff", "Pay off this card")}
            ${toggle("history", "History")}
            ${card.overdue ? `<button class="text-button" type="button" data-action="clear-overdue" data-id="${id}">Mark current</button>` : ""}
            <button class="text-button" type="button" data-action="edit" data-id="${id}">Edit</button>
            <button class="text-button" type="button" data-action="delete" data-id="${id}">Delete</button>
          </div>
          ${panelHTML}
        </article>
      `;
    })
    .join("");
}

const FEE_LABELS = {
  late_fee: "Late fee",
  annual_fee: "Annual fee",
  interest: "Interest charge",
  other: "Charge",
};

function feeTypeLabel(type) {
  // Own properties only, so a type such as "constructor" cannot pick up an Object.prototype member.
  return Object.prototype.hasOwnProperty.call(FEE_LABELS, type) ? FEE_LABELS[type] : "Fee";
}

function formatAprLabel(apr) {
  // 0 is a real APR (a promotional 0% card), so only a missing value counts as "not set".
  if (apr === null || apr === undefined || apr === "") return "APR not set";
  return `${Number(apr).toFixed(2)}% APR`;
}

function renderPaymentsChart() {
  const now = todayAtMidnight();
  const months = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push({
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
      label: d.toLocaleString("en-US", { month: "short" }),
      paid: 0,
      fees: 0,
    });
  }

  for (const [items, field] of [[state.payments, "paid"], [state.fees, "fees"]]) {
    items.forEach((item) => {
      const month = months.find((m) => m.key === item.date.substring(0, 7));
      if (month) month[field] = roundAmount(month[field] + Number(item.amount));
    });
  }

  const highest = Math.max(...months.map((m) => Math.max(m.paid, m.fees)));
  if (highest === 0) {
    els.paymentsChart.innerHTML = "";
    return;
  }

  const bar = (value, kind) => (value > 0
    ? `<span class="months__bar months__bar--${kind}" style="--h:${Math.max(3, (value / highest) * 100).toFixed(1)}%"></span>`
    : "");
  els.paymentsChart.innerHTML = `
    <p class="months__key"><span class="months__swatch"></span>Payments<span class="months__swatch months__swatch--fees"></span>Fees</p>
    <ol class="months">${months.map((m) => `
      <li>
        <div class="months__bars">${bar(m.paid, "paid")}${bar(m.fees, "fees")}</div>
        <span>${m.label}</span>
        <span class="months__value">${m.paid > 0 ? wholeDollars(m.paid) : "$0"}${m.fees > 0 ? `<em>+${wholeDollars(m.fees)} fee</em>` : ""}</span>
      </li>`).join("")}</ol>`;
}

function wholeDollars(amount) {
  return `$${Math.round(amount).toLocaleString("en-US")}`;
}

function renderActivity() {
  const items = [
    ...state.payments.map((payment) => ({ ...payment, isFee: false })),
    ...state.fees.map((fee) => ({ ...fee, isFee: true })),
  ].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 20);

  if (items.length === 0) {
    els.activityList.innerHTML = `<p class="empty-state">No payments or fees recorded yet.</p>`;
    return;
  }

  els.activityList.innerHTML = `<ul class="rows">${items.map((item) => {
    const card = state.cards.find((c) => c.id === item.cardId);
    const recordedOnly = item.isFee && item.balanceAdjusted === false;
    const details = [
      formatDate(new Date(`${item.date}T00:00:00`)),
      item.isFee ? feeTypeLabel(item.type) : "Payment",
      recordedOnly ? "already in the balance" : "",
      item.note ? escapeHtml(item.note) : "",
    ].filter(Boolean).join(", ");
    const button = item.isFee
      ? `<button class="text-button" type="button" data-fee-id="${escapeHtml(item.id)}">Remove</button>`
      : `<button class="text-button" type="button" data-payment-id="${escapeHtml(item.id)}">Undo</button>`;
    return `
      <li>
        <div><strong>${escapeHtml(card ? card.name : "Deleted card")}</strong><span>${details}</span></div>
        <span class="amount${item.isFee ? " is-alert" : ""}${recordedOnly ? " is-recorded-only" : ""}">${item.isFee ? "+" : "−"}${formatCurrency(item.amount)}</span>
        ${button}
      </li>`;
  }).join("")}</ul>`;
}

function computeAllocation(budget, targetUtil, cards = state.cards, payments = state.payments, today = todayAtMidnight()) {
  if (!budget || budget <= 0 || cards.length === 0) return [];

  const milestones = getPlannerUtilizationMilestones(targetUtil);
  const alloc = cards.map((card) => {
    const balance = Number(card.balance || 0);
    const creditLimit = Number(card.creditLimit || 0);
    return {
      card,
      balance,
      allocated: 0,
      reasons: [],
      priority: 99,
      overdue: isCardOverdue(card, payments, today),
      apr: Number(card.apr || 0),
      creditLimit,
      minimumGap: getOutstandingMinimum(card, payments, today),
      nextDueDate: getNextDueDate(card.dueDay, today),
      lastDueDate: getLastDueDate(card.dueDay, today),
      daysUntilDue: daysBetween(today, getNextDueDate(card.dueDay, today)),
    };
  });

  let remaining = roundAmount(budget);

  const applyAllocation = (entry, requested, reason, priority) => {
    const payment = Math.min(roundAmount(requested), entry.balance, remaining);
    if (payment <= 0.005) return;

    entry.allocated = roundAmount(entry.allocated + payment);
    entry.balance = roundAmount(entry.balance - payment);
    entry.priority = Math.min(entry.priority, priority);
    remaining = roundAmount(remaining - payment);

    if (!entry.reasons.includes(reason)) {
      entry.reasons.push(reason);
    }
  };

  const currentUtilization = (entry) =>
    entry.creditLimit > 0 ? (entry.balance / entry.creditLimit) * 100 : null;

  const byOverdueNeed = (a, b) =>
    a.lastDueDate - b.lastDueDate
    || b.minimumGap - a.minimumGap
    || b.apr - a.apr
    || compareNullableNumbersDesc(currentUtilization(a), currentUtilization(b));

  const byDueMinimum = (a, b) =>
    a.daysUntilDue - b.daysUntilDue
    || b.apr - a.apr
    || compareNullableNumbersDesc(currentUtilization(a), currentUtilization(b));

  const byUtilizationCliff = (threshold) => (a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;

    const aGap = a.creditLimit > 0 ? (a.balance / a.creditLimit) * 100 - threshold : -Infinity;
    const bGap = b.creditLimit > 0 ? (b.balance / b.creditLimit) * 100 - threshold : -Infinity;
    return bGap - aGap
      || b.apr - a.apr
      || a.daysUntilDue - b.daysUntilDue;
  };

  const byAvalanche = (a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;

    return b.apr - a.apr
      || compareNullableNumbersDesc(currentUtilization(a), currentUtilization(b))
      || a.daysUntilDue - b.daysUntilDue
      || a.balance - b.balance;
  };

  // Phase 1 — make overdue cards current first.
  for (const entry of alloc.filter((a) => a.balance > 0 && a.overdue).sort(byOverdueNeed)) {
    applyAllocation(entry, entry.minimumGap, "overdue", 1);
    if (remaining < 0.01) return alloc;
  }

  // Phase 2 — protect cards due within 4 weeks to reduce fee risk.
  for (const entry of alloc
    .filter((a) => a.balance > 0 && a.minimumGap > 0.009 && !a.overdue && a.daysUntilDue <= 28)
    .sort(byDueMinimum)) {
    applyAllocation(entry, entry.minimumGap, "due soon", 2);
    if (remaining < 0.01) return alloc;
  }

  // Phase 3 — reserve any remaining unpaid minimums even if they are slightly farther out.
  for (const entry of alloc
    .filter((a) => a.balance > 0 && a.minimumGap > 0.009 && !a.overdue && a.daysUntilDue > 28)
    .sort(byDueMinimum)) {
    applyAllocation(entry, entry.minimumGap, "minimum", 3);
    if (remaining < 0.01) return alloc;
  }

  // Phase 4 — attack utilization cliffs before optimizing payoff speed.
  for (const threshold of milestones) {
    const candidates = alloc
      .filter((a) => a.balance > 0 && a.creditLimit > 0 && (a.balance / a.creditLimit) * 100 > threshold + 0.01)
      .sort(byUtilizationCliff(threshold));

    for (const entry of candidates) {
      const targetBalance = entry.creditLimit * (threshold / 100);
      const needed = Math.max(0, roundAmount(entry.balance - targetBalance));
      applyAllocation(entry, needed, "utilization", 4);
      if (remaining < 0.01) return alloc;
    }
  }

  // Phase 5 — avalanche whatever is left into the highest APR card.
  for (const entry of alloc.filter((a) => a.balance > 0).sort(byAvalanche)) {
    applyAllocation(entry, entry.balance, "high apr", 5);
    if (remaining < 0.01) return alloc;
  }

  return alloc;
}

/* This month's split, and the three payoff orders */

// Why a card gets money this month, in the order the planner decided it.
function describeReasons(entry) {
  const limit = Number(entry.card.creditLimit || 0);
  const used = (balance) => `${Math.round((balance / limit) * 100)}%`;
  const before = Number(entry.card.balance);
  if (entry.allocated >= before - 0.005) return "Pays this card off.";
  const phrases = {
    "overdue": "catches up the overdue minimum",
    "due soon": `covers the minimum due ${formatShortDate(entry.nextDueDate)}`,
    "minimum": "covers the minimum",
    "utilization": limit > 0 ? `lowers credit used from ${used(before)} to ${used(before - entry.allocated)}` : "lowers credit used",
    "high apr": "pays down the highest rate left",
  };
  const text = entry.reasons.map((reason) => phrases[reason]).join(", then ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

function renderMonth(budget, targetUtil) {
  const paid = computeAllocation(budget, targetUtil).filter((entry) => entry.allocated > 0.005);
  if (paid.length === 0) {
    els.plannerResult.innerHTML = `<p class="empty-state">Enter a monthly amount to see where to send it.</p>`;
    return;
  }

  const total = roundAmount(paid.reduce((sum, entry) => sum + entry.allocated, 0));
  const left = roundAmount(budget - total);

  const rows = paid
    .sort((a, b) => a.priority - b.priority || Number(b.overdue) - Number(a.overdue) || b.allocated - a.allocated)
    .map((entry) => `
        <li>
          <div><strong>${escapeHtml(entry.card.name)}</strong><span>${describeReasons(entry)}</span></div>
          <strong class="amount">${formatCurrency(entry.allocated)}</strong>
        </li>`)
    .join("");

  els.plannerResult.innerHTML = `<ol class="rows">${rows}</ol>${
    left > 0.01 ? `<p class="aside">${formatCurrency(left)} is left over because every balance would be paid.</p>` : ""}`;
}

const STRATEGIES = [
  { id: "avalanche", label: "Highest rate first", description: "Cheapest order on paper" },
  { id: "hybrid", label: "Credit used, then rate", description: "Gets cards under your limit, then the highest rate" },
  { id: "utilization", label: "Fullest card first", description: "Best for lowering credit used quickly" },
];

// One plain sentence comparing what the order changes with what the amount changes.
function describeOrderEffect(results, interestSaved) {
  const costs = results.filter((result) => result && result.months !== null).map((result) => result.totalInterest);
  if (costs.length < 2) return "None of these orders clears the balance at this amount.";
  const spread = roundAmount(Math.max(...costs) - Math.min(...costs));
  if (spread < 0.01) return "Not here. All three cost the same.";
  if (interestSaved !== null && interestSaved > spread * 3) {
    return `A little. The order changes the total by ${formatCurrency(spread)}. Paying this much instead of a fixed minimum payment changes it by ${formatCurrency(interestSaved)}.`;
  }
  return `The order changes the total by ${formatCurrency(spread)}.`;
}

function renderOrder(budget, targetUtil, { interestSaved }) {
  if (budget <= 0) {
    els.portfolioSimulator.innerHTML = `<p class="empty-state">Enter a monthly amount to compare payoff orders.</p>`;
    return;
  }

  const plans = STRATEGIES.map((strategy) => ({ ...strategy, result: simulatePortfolioPayoff(budget, strategy.id, targetUtil) }));
  const costs = plans.filter(({ result }) => result && result.months !== null).map(({ result }) => result.totalInterest);
  const lowest = Math.min(...costs);

  const rows = plans
    .map(({ label, description, result }) => {
      const done = result && result.months !== null;
      return `
        <tr${done && result.totalInterest === lowest ? ` class="is-lowest"` : ""}>
          <th scope="row">${label}<span>${description}</span></th>
          <td>${done ? formatDuration(result.months) : "Never"}</td>
          <td>${done ? formatCurrency(result.totalInterest) : "—"}</td>
        </tr>`;
    })
    .join("");

  els.portfolioSimulator.innerHTML = `
    <p class="lead">${describeOrderEffect(plans.map(({ result }) => result), interestSaved)}</p>
    <table class="orders">
      <thead><tr><th scope="col">Order</th><th scope="col">Time</th><th scope="col">Interest</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function renderPaymentOptions() {
  const noCards = `<option value="">Add a card first</option>`;
  const options = state.cards
    .map((card) => `<option value="${escapeHtml(card.id)}">${escapeHtml(card.name)} · ${formatCurrency(card.balance)}</option>`)
    .join("");

  if (state.cards.length === 0) {
    els.paymentCard.innerHTML = noCards;
    els.feeCard.innerHTML = noCards;
    updatePaymentCardInfo();
    return;
  }

  const currentPayment = els.paymentCard.value;
  els.paymentCard.innerHTML = options;
  els.paymentCard.value = state.cards.some((c) => c.id === currentPayment) ? currentPayment : state.cards[0].id;

  const currentFee = els.feeCard.value;
  els.feeCard.innerHTML = options;
  els.feeCard.value = state.cards.some((c) => c.id === currentFee) ? currentFee : state.cards[0].id;

  updatePaymentCardInfo();
}

function updatePaymentCardInfo() {
  const card = state.cards.find((c) => c.id === els.paymentCard.value);
  els.quickFills.hidden = !card;
  if (!card) {
    els.paymentCardInfo.innerHTML = "";
    return;
  }

  const due = describeDue({ ...card, nextDueDate: getNextDueDate(card.dueDay), overdue: isCardOverdue(card) });
  const amount = parseFloat(els.paymentAmount.value) || 0;
  let after = "";
  if (amount > 0) {
    const balance = Math.max(0, roundAmount(Number(card.balance) - amount));
    const used = card.creditLimit ? `, ${Math.round((balance / card.creditLimit) * 100)}% of the limit` : "";
    after = `<p>Leaves ${formatCurrency(balance)}${used}.</p>`;
  }
  els.paymentCardInfo.innerHTML = `<p class="${due.tone}">${due.text}.</p>${after}`;
}

function openCardForm() {
  els.cardDrawer.open = true;
  document.querySelector("#card-name").focus({ preventScroll: true });
  els.cardDrawer.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function populateCardForm(cardId) {
  const card = state.cards.find((entry) => entry.id === cardId);
  if (!card) {
    return;
  }

  document.querySelector("#card-id").value = card.id;
  document.querySelector("#card-name").value = card.name;
  document.querySelector("#card-issuer").value = card.issuer;
  document.querySelector("#card-balance").value = card.balance;
  document.querySelector("#card-minimum").value = card.minimumPayment;
  document.querySelector("#card-due-day").value = card.dueDay;
  document.querySelector("#card-limit").value = card.creditLimit ?? "";
  document.querySelector("#card-apr").value = card.apr ?? "";
  els.cardDrawerTitle.textContent = `Changes to ${card.name}`;
  els.cardSubmit.textContent = "Save changes";
  els.cancelEdit.hidden = false;
  openCardForm();
}

function resetCardForm() {
  els.cardForm.reset();
  document.querySelector("#card-id").value = "";
  els.cardDrawerTitle.textContent = "A new card";
  els.cardSubmit.textContent = "Save card";
  els.cancelEdit.hidden = true;
}

async function request(path, options = {}) {
  const config = {
    headers: {
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
    ...options,
  };

  let response;
  try {
    response = await fetch(path, config);
  } catch {
    throw new Error("Could not reach the local server. Check that `python3 server.py` is still running.");
  }
  const text = await response.text();
  const payload = text ? safeJsonParse(text) : null;

  if (!response.ok) {
    const message = payload && payload.error ? payload.error : `Request failed (${response.status})`;
    throw new Error(message);
  }

  return payload;
}

function setBusy(nextBusy) {
  isBusy = nextBusy;
  const disabled = Boolean(nextBusy);
  document.querySelectorAll("button, input, select").forEach((element) => {
    if (element.id === "cancel-edit" && document.querySelector("#card-id").value && !disabled) {
      element.disabled = false;
      return;
    }

    element.disabled = disabled;
  });
}

function setStatus(message, tone = "ok") {
  els.appStatus.textContent = message;
  els.appStatus.dataset.tone = tone;
}

function getSortedCardsByDue() {
  return [...state.cards]
    .map((card) => ({
      ...card,
      nextDueDate: getNextDueDate(card.dueDay),
      overdue: isCardOverdue(card),
    }))
    .sort((a, b) => {
      if (a.overdue && !b.overdue) return -1;
      if (!a.overdue && b.overdue) return 1;
      return a.nextDueDate - b.nextDueDate;
    });
}

function getNextDueDate(dueDay, today = todayAtMidnight()) {
  let next = createDueDate(today.getFullYear(), today.getMonth(), dueDay);
  if (next < today) {
    next = createDueDate(today.getFullYear(), today.getMonth() + 1, dueDay);
  }
  return next;
}

function getLastDueDate(dueDay, today = todayAtMidnight()) {
  const thisMonthDue = createDueDate(today.getFullYear(), today.getMonth(), dueDay);
  return thisMonthDue <= today
    ? thisMonthDue
    : createDueDate(today.getFullYear(), today.getMonth() - 1, dueDay);
}

// The due date before `dueDate`. Each bill is covered by payments made after the date before it.
function getPreviousDueDate(dueDay, dueDate) {
  return createDueDate(dueDate.getFullYear(), dueDate.getMonth() - 1, dueDay);
}

// Payments on this card dated after `startExclusive` and up to and including `endInclusive`.
function sumPaymentsBetween(card, payments, startExclusive, endInclusive) {
  return roundAmount(payments.reduce((sum, payment) => {
    if (payment.cardId !== card.id) return sum;
    const paymentDate = new Date(payment.date + "T00:00:00");
    if (paymentDate <= startExclusive || paymentDate > endInclusive) return sum;
    return sum + Number(payment.amount || 0);
  }, 0));
}

// A bill due before the card was added to the ledger was never tracked, so it can't be missed.
function wasAddedAfter(card, dueDate) {
  return Boolean(card.addedOn) && new Date(card.addedOn + "T00:00:00") > dueDate;
}

function isCardOverdue(card, payments = state.payments, today = todayAtMidnight()) {
  if (Number(card.balance) <= 0) return false;
  // Use the most recent due date that has already passed (could be last month's)
  const lastDue = getLastDueDate(card.dueDay, today);
  if (lastDue >= today) return false; // due date is today or future — not overdue yet
  if (wasAddedAfter(card, lastDue)) return false;
  // Manually cleared for this cycle?
  if (card.overdueClearedThrough) {
    const cleared = new Date(card.overdueClearedThrough + "T00:00:00");
    if (cleared >= lastDue) return false;
  }
  // A payment made before the due date still counts for that bill once the date has passed.
  const paid = sumPaymentsBetween(card, payments, getPreviousDueDate(card.dueDay, lastDue), today);
  return roundAmount(Number(card.minimumPayment || 0) - paid) > 0.009;
}

function getOutstandingMinimum(card, payments = state.payments, today = todayAtMidnight()) {
  const minimum = Number(card.minimumPayment || 0);
  const lastDue = getLastDueDate(card.dueDay, today);

  if (lastDue >= today) {
    // Due today: this is the bill, covered by payments since the due date before it.
    const paid = sumPaymentsBetween(card, payments, getPreviousDueDate(card.dueDay, lastDue), today);
    return Math.max(0, roundAmount(minimum - paid));
  }

  const previousDue = getPreviousDueDate(card.dueDay, lastDue);
  if (isCardOverdue(card, payments, today)) {
    // The bill due on lastDue is still unpaid, so that is what is owed.
    const paid = sumPaymentsBetween(card, payments, previousDue, today);
    return Math.max(0, roundAmount(minimum - paid));
  }

  // The bill due on lastDue is covered, so each payment is used once. Money paid before that due
  // date covers it. Money paid after it fills any gap left, and only the remainder counts towards the next bill.
  const beforeDue = sumPaymentsBetween(card, payments, previousDue, lastDue);
  const afterDue = sumPaymentsBetween(card, payments, lastDue, today);
  const gapBeforeDue = wasAddedAfter(card, lastDue) ? 0 : Math.max(0, roundAmount(minimum - beforeDue));
  const leftover = Math.max(0, roundAmount(afterDue - gapBeforeDue));
  return Math.max(0, roundAmount(minimum - leftover));
}

function createDueDate(year, monthIndex, dueDay) {
  const lastDay = new Date(year, monthIndex + 1, 0).getDate();
  return new Date(year, monthIndex, Math.min(dueDay, lastDay), 0, 0, 0);
}

function todayAtMidnight() {
  const today = new Date();
  return new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0);
}

function daysBetween(fromDate, toDate) {
  return Math.round((toDate - fromDate) / (1000 * 60 * 60 * 24));
}

function getPlannerUtilizationMilestones(targetUtil) {
  return [...new Set([[90, 70, 50].filter((value) => value > targetUtil), targetUtil].flat())]
    .filter((value) => value > 0 && value <= 100)
    .sort((a, b) => b - a);
}

function compareNullableNumbersDesc(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return b - a;
}

function formatCurrency(amount) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(Number(amount || 0));
}

function formatShortDate(date) {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(date);
}

function formatDate(date) {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function todayForInput() {
  return toLocalInputDate(new Date());
}

function toLocalInputDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// Blank or non-numeric input becomes null, which the server reports as "... is required" or "... must be a number".
function toNumberOrNull(value) {
  if (value === null || value === undefined || String(value).trim() === "") {
    return null;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function toAmount(value) {
  return toNumberOrNull(value);
}

function toOptionalAmount(value) {
  return toNumberOrNull(value);
}

function roundAmount(value) {
  return Math.round(value * 100) / 100;
}

function exportSnapshot() {
  const file = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `credit-card-ledger-${todayForInput()}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

function safeJsonParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

if (IS_BROWSER) {
  boot();
}

// Node's test runner loads this file to reach the pure helpers. In the browser this is skipped.
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    allocateSimulationBudget,
    budgetForMonths,
    buildStairsSVG,
    calcPayoff,
    chartMonths,
    combinedMinimums,
    comparePlanToMinimum,
    computeAllocation,
    createDueDate,
    daysBetween,
    describeOrderEffect,
    describeReasons,
    escapeHtml,
    formatCurrency,
    formatDuration,
    feeTypeLabel,
    formatAprLabel,
    formatPayoffMonth,
    getLastDueDate,
    getNextDueDate,
    getOutstandingMinimum,
    getPlannerUtilizationMilestones,
    getUtilizationGoals,
    isCardOverdue,
    roundAmount,
    simulatePortfolioPayoff,
    todayAtMidnight,
  };
}
