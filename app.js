const IS_BROWSER = typeof document !== "undefined";

const els = IS_BROWSER ? {
  overviewGrid: document.querySelector("#overview-grid"),
  agendaList: document.querySelector("#agenda-list"),
  activityList: document.querySelector("#activity-list"),
  cardList: document.querySelector("#card-list"),
  cardForm: document.querySelector("#card-form"),
  paymentForm: document.querySelector("#payment-form"),
  cancelEdit: document.querySelector("#cancel-edit"),
  loadDemo: document.querySelector("#load-demo"),
  exportData: document.querySelector("#export-data"),
  paymentCard: document.querySelector("#payment-card"),
  paymentDate: document.querySelector("#payment-date"),
  appStatus: document.querySelector("#app-status"),
  paymentCardInfo: document.querySelector("#payment-card-info"),
  quickFills: document.querySelector("#quick-fills"),
  payMinBtn: document.querySelector("#pay-min"),
  payFullBtn: document.querySelector("#pay-full"),
  motivationCallout: document.querySelector("#motivation-callout"),
  feeForm: document.querySelector("#fee-form"),
  feeCard: document.querySelector("#fee-card"),
  feeDate: document.querySelector("#fee-date"),
  feeAdjustBalance: document.querySelector("#fee-adjust-balance"),
  feeAdjustHint: document.querySelector("#fee-adjust-hint"),
  feeSubmitBtn: document.querySelector("#fee-submit"),
  portfolioSimulator: document.querySelector("#portfolio-simulator"),
} : {};

let state = {
  cards: [],
  payments: [],
  fees: [],
  dbPath: "",
};

let isBusy = false;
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
  document.querySelector("#payment-amount").addEventListener("input", updatePaymentCardInfo);

  els.payMinBtn.addEventListener("click", () => {
    const card = state.cards.find((c) => c.id === els.paymentCard.value);
    if (card) document.querySelector("#payment-amount").value = card.minimumPayment;
  });

  els.payFullBtn.addEventListener("click", () => {
    const card = state.cards.find((c) => c.id === els.paymentCard.value);
    if (card) document.querySelector("#payment-amount").value = card.balance;
  });

  els.loadDemo.addEventListener("click", async () => {
    if (!window.confirm("Replace the current SQLite data with demo cards and payments?")) {
      return;
    }

    await runMutation(() => request("/api/demo", { method: "POST" }), "Demo data loaded into SQLite.");
  });

  els.exportData.addEventListener("click", exportSnapshot);

  document.querySelector("#planner-budget").addEventListener("input", renderPlanner);
  document.querySelector("#planner-target").addEventListener("input", renderPlanner);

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
      if (!window.confirm("Delete this card and its payment history from the database?")) {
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
      updatePaymentCardInfo();
      if (card) document.querySelector("#payment-amount").value = card.minimumPayment;
      els.paymentForm.scrollIntoView({ behavior: "smooth", block: "nearest" });
      setTimeout(() => document.querySelector("#payment-amount").focus(), 250);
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
    "Payment recorded in SQLite."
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

function updateFeeAdjustUI() {
  const adjusting = els.feeAdjustBalance.checked;
  els.feeAdjustHint.textContent = adjusting
    ? "(will increase card balance)"
    : "(balance stays the same — already included)";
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
      setStatus(`Connected to local SQLite database at ${state.dbPath}.`, "ok");
    } else {
      setStatus("Connected to local SQLite database.", "ok");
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
  renderOverview();
  renderMotivation();
  renderCharts();
  renderAgenda();
  renderCards();
  renderPlanner();
  renderActivity();
  renderPaymentOptions();
}

function renderCharts() {
  renderUtilizationChart();
  renderPaymentsChart();
}

function renderUtilizationChart() {
  const el = document.querySelector("#utilization-chart");
  if (!el) return;

  const cards = getSortedCardsByDue().filter((c) => Number(c.creditLimit) > 0);

  if (cards.length === 0) {
    el.innerHTML = '<p class="empty-state">Add credit limits to cards to see this chart.</p>';
    return;
  }

  const ROW_H = 28;
  const GAP = 9;
  const LABEL_W = 108;
  const BAR_W = 210;
  const totalH = GAP + cards.length * (ROW_H + GAP) + 14;
  const W = LABEL_W + BAR_W + 38;
  const thirtyX = LABEL_W + (30 / 100) * BAR_W;

  let svg = `<svg viewBox="0 0 ${W} ${totalH}" style="width:100%;height:auto;overflow:visible" aria-hidden="true">`;

  svg += `
    <line x1="${thirtyX}" y1="0" x2="${thirtyX}" y2="${totalH - 12}"
          stroke="currentColor" stroke-width="1" stroke-dasharray="3,3" opacity="0.22"/>
    <text x="${thirtyX + 3}" y="${totalH - 1}" font-size="9" fill="currentColor" opacity="0.32" font-family="inherit">30%</text>
  `;

  cards.forEach((card, i) => {
    const util = Math.min(100, Math.round((Number(card.balance) / Number(card.creditLimit)) * 100));
    const filledW = (util / 100) * BAR_W;
    const y = GAP + i * (ROW_H + GAP);
    const pad = 3;
    const name = card.name.length > 15 ? card.name.slice(0, 14) + "…" : card.name;
    const color = util > 70 ? "var(--danger)" : util > 30 ? "var(--accent)" : "var(--accent-2)";

    svg += `
      <text x="${LABEL_W - 7}" y="${y + ROW_H / 2 + 4}" text-anchor="end" font-size="11"
            fill="currentColor" opacity="0.65" font-family="inherit">${escapeHtml(name)}</text>
      <rect x="${LABEL_W}" y="${y + pad}" width="${BAR_W}" height="${ROW_H - pad * 2}" rx="4"
            style="fill:currentColor;opacity:0.07"/>
      ${filledW > 0 ? `<rect x="${LABEL_W}" y="${y + pad}" width="${filledW}" height="${ROW_H - pad * 2}" rx="4"
            style="fill:${color};opacity:0.88"/>` : ""}
      <text x="${LABEL_W + BAR_W + 6}" y="${y + ROW_H / 2 + 4}" font-size="10"
            fill="currentColor" opacity="0.5" font-family="inherit">${util}%</text>
    `;
  });

  svg += "</svg>";
  el.innerHTML = svg;
}

function renderPaymentsChart() {
  const el = document.querySelector("#payments-chart");
  if (!el) return;

  const now = new Date();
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

  state.payments.forEach((p) => {
    const b = months.find((m) => m.key === p.date.substring(0, 7));
    if (b) b.paid += Number(p.amount);
  });
  state.fees.forEach((f) => {
    const b = months.find((m) => m.key === f.date.substring(0, 7));
    if (b) b.fees += Number(f.amount);
  });

  const maxVal = Math.max(...months.map((m) => m.paid + m.fees), 1);
  const CHART_H = 80;
  const CHART_W = 260;
  const PAD_BOTTOM = 18;
  const H = CHART_H + PAD_BOTTOM;
  const colW = CHART_W / months.length;
  const gap = 2;
  const totalBarW = colW - 8;
  const bw = Math.max((totalBarW - gap) / 2, 4);

  let svg = `<svg viewBox="0 0 ${CHART_W} ${H}" style="width:100%;height:auto;overflow:visible" aria-hidden="true">`;

  // Legend
  svg += `
    <rect x="0" y="0" width="8" height="8" rx="2" style="fill:var(--accent-2);opacity:0.8"/>
    <text x="11" y="8" font-size="8" fill="currentColor" opacity="0.45" font-family="inherit">Payments</text>
    <rect x="70" y="0" width="8" height="8" rx="2" style="fill:var(--danger);opacity:0.8"/>
    <text x="81" y="8" font-size="8" fill="currentColor" opacity="0.45" font-family="inherit">Fees</text>
  `;

  const chartOffsetY = 14;

  months.forEach((m, i) => {
    const colX = i * colW + (colW - totalBarW) / 2;
    const payH = m.paid > 0 ? Math.max(4, (m.paid / maxVal) * (CHART_H - chartOffsetY)) : 0;
    const feeH = m.fees > 0 ? Math.max(4, (m.fees / maxVal) * (CHART_H - chartOffsetY)) : 0;
    const baseline = CHART_H;

    // floor line
    svg += `<rect x="${colX}" y="${baseline - 1}" width="${totalBarW}" height="1" style="fill:currentColor;opacity:0.08"/>`;

    // payment bar (left)
    if (payH > 0) {
      svg += `<rect x="${colX}" y="${baseline - payH}" width="${bw}" height="${payH}" rx="2" style="fill:var(--accent-2);opacity:0.82"/>`;
    }

    // fee bar (right)
    if (feeH > 0) {
      svg += `<rect x="${colX + bw + gap}" y="${baseline - feeH}" width="${bw}" height="${feeH}" rx="2" style="fill:var(--danger);opacity:0.82"/>`;
    }

    svg += `<text x="${colX + totalBarW / 2}" y="${H - 2}" text-anchor="middle" font-size="9"
                  fill="currentColor" opacity="0.4" font-family="inherit">${m.label}</text>`;
  });

  svg += "</svg>";
  el.innerHTML = svg;
}

function renderOverview() {
  const sortedCards = getSortedCardsByDue();
  const overdueCards = sortedCards.filter((c) => c.overdue);
  const totalBalance = state.cards.reduce((sum, card) => sum + Number(card.balance || 0), 0);
  const totalMinimums = state.cards.reduce((sum, card) => sum + getOutstandingMinimum(card), 0);
  const nextCard = sortedCards.find((c) => !c.overdue) || sortedCards[0];
  const totalLimit = state.cards.reduce((sum, card) => sum + Number(card.creditLimit || 0), 0);
  const rawUtil = totalLimit > 0 ? Math.round((totalBalance / totalLimit) * 100) : null;
  const utilization = rawUtil !== null ? `${rawUtil}%` : "N/A";
  const dueSoonTotal = sortedCards
    .filter(({ nextDueDate }) => daysBetween(todayAtMidnight(), nextDueDate) <= 14)
    .reduce((sum, card) => sum + getOutstandingMinimum(card), 0);

  const totalToHealthy = state.cards.reduce((sum, card) => {
    if (!card.creditLimit) return sum;
    return sum + Math.max(0, Number(card.balance) - card.creditLimit * 0.30);
  }, 0);
  const annualInterest = state.cards.reduce((sum, card) => {
    if (!card.apr || !card.balance) return sum;
    return sum + Number(card.balance) * Number(card.apr) / 100;
  }, 0);

  const utilUrgency = rawUtil === null ? null : rawUtil > 70 ? "high" : rawUtil > 30 ? "medium" : "low";
  const utilHint = rawUtil === null
    ? "Add credit limits to calculate this"
    : rawUtil > 30
      ? `Pay ${formatCurrency(totalToHealthy)} to reach 30%`
      : `${formatCurrency(totalLimit - totalBalance)} available · you're in good shape`;

  const interestValue = annualInterest > 0 ? `${formatCurrency(annualInterest / 12)}/mo` : "—";
  const interestHint = annualInterest > 0
    ? `${formatCurrency(annualInterest)}/year just to carry these balances`
    : "Add APR to cards to see this";

  const metrics = [
    {
      value: formatCurrency(totalBalance),
      label: "Total card balance",
      hint: `${state.cards.length} tracked card${state.cards.length === 1 ? "" : "s"}`,
    },
    {
      value: overdueCards.length > 0 ? `${overdueCards.length} overdue` : formatCurrency(totalMinimums),
      label: overdueCards.length > 0 ? "Missed payments" : "Minimums this cycle",
      hint: overdueCards.length > 0
        ? `${formatCurrency(overdueCards.reduce((s, c) => s + getOutstandingMinimum(c), 0))} still needed to get current`
        : `${formatCurrency(dueSoonTotal)} due in the next 14 days`,
      urgency: overdueCards.length > 0 ? "high" : null,
    },
    {
      value: utilization,
      label: "Combined utilization",
      hint: utilHint,
      urgency: utilUrgency,
    },
    {
      value: interestValue,
      label: "Interest burn",
      hint: interestHint,
      urgency: annualInterest > 0 ? (annualInterest / 12 > 100 ? "high" : "medium") : null,
    },
  ];

  els.overviewGrid.innerHTML = metrics
    .map(
      (metric) => `
        <article class="metric"${metric.urgency ? ` data-urgency="${metric.urgency}"` : ""}>
          <span class="metric__value">${metric.value}</span>
          <span class="metric__label">${metric.label}</span>
          <span class="metric__hint">${metric.hint}</span>
        </article>
      `
    )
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

function renderMotivation() {
  if (!els.motivationCallout) return;

  const goals = state.cards.length === 0 ? null : getUtilizationGoals(state.cards);
  if (!goals) {
    els.motivationCallout.innerHTML = "";
    return;
  }

  const { rawUtil, totalToHealthy, annualInterest, nextMilestone, toNextMilestone } = goals;

  if (rawUtil <= 30) {
    els.motivationCallout.dataset.tone = "good";
    els.motivationCallout.innerHTML = `
      <div class="motivation__icon">✦</div>
      <div class="motivation__body">
        <strong>Below 30% — strong credit position.</strong>
        <span>This is the sweet spot. Lenders see low utilization as a sign of financial discipline.</span>
      </div>
    `;
    return;
  }

  const interestLine = annualInterest > 0
    ? `<span class="motivation__interest">Carrying this balance costs <strong>${formatCurrency(annualInterest / 12)}/month</strong> in interest — ${formatCurrency(annualInterest)}/year.</span>`
    : "";

  els.motivationCallout.dataset.tone = rawUtil > 70 ? "urgent" : "warn";
  els.motivationCallout.innerHTML = `
    <div class="motivation__body">
      <strong>${rawUtil}% utilization is hurting your credit score.</strong>
      ${interestLine}
    </div>
    <div class="motivation__milestones">
      <div class="motivation__milestone motivation__milestone--next">
        <span>Next goal · get below ${nextMilestone}%</span>
        <strong>Pay ${formatCurrency(toNextMilestone)}</strong>
      </div>
      <div class="motivation__milestone">
        <span>Debt-healthy · reach 30%</span>
        <strong>Pay ${formatCurrency(totalToHealthy)}</strong>
      </div>
    </div>
  `;
}

function renderAgenda() {
  const sorted = getSortedCardsByDue();

  if (sorted.length === 0) {
    els.agendaList.innerHTML = `<p class="empty-state">No cards in SQLite yet. Add your first account below.</p>`;
    return;
  }

  els.agendaList.innerHTML = sorted
    .map((card) => {
      const displayDate = card.overdue ? getLastDueDate(card.dueDay) : card.nextDueDate;
      const dueAmount = card.overdue ? getOutstandingMinimum(card) : card.minimumPayment;
      const days = daysBetween(todayAtMidnight(), card.nextDueDate);
      const pillClass = card.overdue ? "pill is-overdue"
        : days <= 3 ? "pill is-urgent"
        : days <= 10 ? "pill"
        : "pill is-safe";
      const daysLabel = card.overdue ? "Overdue"
        : days === 0 ? "Due today"
        : days === 1 ? "Due tomorrow"
        : `${days} days left`;

      return `
        <article class="agenda-item${card.overdue ? " is-overdue" : ""}">
          <div class="agenda-item__date">
            <span class="agenda-item__month">${displayDate.toLocaleString("en-US", { month: "short" })}</span>
            <span class="agenda-item__day">${displayDate.getDate()}</span>
          </div>
          <div class="agenda-item__body">
            <strong>${escapeHtml(card.name)}</strong>
            <p class="agenda-item__meta">${escapeHtml(card.issuer)} · ${formatCurrency(card.balance)}</p>
          </div>
          <div class="agenda-item__amount">
            <span>${formatCurrency(dueAmount)}</span>
            <span class="${pillClass}">${daysLabel}</span>
          </div>
        </article>
      `;
    })
    .join("");
}

function calcPayoff(balance, apr, monthlyPayment) {
  if (balance <= 0) return { months: 0, totalInterest: 0, schedule: [0] };
  if (monthlyPayment <= 0) return null;
  const monthlyRate = (apr || 0) / 100 / 12;
  let b = balance;
  let totalInterest = 0;
  const schedule = [balance];
  for (let m = 0; m < 600; m++) {
    const interest = b * monthlyRate;
    totalInterest += interest;
    b = b + interest - monthlyPayment;
    if (b <= 0) {
      schedule.push(0);
      return { months: m + 1, totalInterest: Math.round(totalInterest * 100) / 100, schedule };
    }
    schedule.push(Math.round(b * 100) / 100);
  }
  return null; // payment can't cover interest
}

function buildPayoffChartSVG(schedule) {
  if (!schedule || schedule.length < 2) return "";
  const W = 340, H = 72, PL = 8, PR = 8, PT = 6, PB = 18;
  const cW = W - PL - PR, cH = H - PT - PB;
  const maxBal = schedule[0];
  const n = schedule.length - 1;
  if (n === 0 || maxBal === 0) return "";

  const px = (i) => (PL + (i / n) * cW).toFixed(1);
  const py = (b) => (PT + cH - (b / maxBal) * cH).toFixed(1);

  const points = schedule.map((b, i) => `${px(i)},${py(b)}`);
  const linePath = `M${points.join("L")}`;
  const areaPath = `${linePath}L${px(n)},${(PT + cH).toFixed(1)}L${PL},${(PT + cH).toFixed(1)}Z`;

  let markers = "";
  for (let yr = 1; yr * 12 <= n; yr++) {
    const x = px(yr * 12);
    markers += `<line x1="${x}" y1="${PT}" x2="${x}" y2="${PT + cH}" stroke="currentColor" stroke-width="0.5" opacity="0.12"/>`;
    markers += `<text x="${x}" y="${H - 3}" text-anchor="middle" font-size="8" fill="currentColor" opacity="0.28" font-family="inherit">yr${yr}</text>`;
  }

  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block" aria-hidden="true">
    ${markers}
    <path d="${areaPath}" style="fill:var(--accent-2);opacity:0.12"/>
    <path d="${linePath}" fill="none" style="stroke:var(--accent-2);stroke-width:1.8;opacity:0.75"/>
    <circle cx="${PL}" cy="${py(schedule[0])}" r="3" style="fill:var(--accent-2);opacity:0.65"/>
    <circle cx="${px(n)}" cy="${(PT + cH).toFixed(1)}" r="3" style="fill:var(--accent-2);opacity:0.65"/>
  </svg>`;
}

function buildPayoffResultHTML(card) {
  const monthlyPayment = cardPanelState.payments[card.id] ?? Number(card.minimumPayment);
  const apr = Number(card.apr || 0);
  const balance = Number(card.balance);
  const monthlyInterest = apr > 0 && balance > 0 ? balance * apr / 100 / 12 : 0;
  const result = calcPayoff(balance, apr, monthlyPayment);

  const interestNote = apr > 0
    ? `<p class="panel-interest-note">At ${apr}% APR — <strong>${formatCurrency(monthlyInterest)}</strong> accrues in interest this month at current balance.</p>`
    : "";

  if (!result) {
    return `
      ${interestNote}
      <p class="panel-empty">At ${formatCurrency(monthlyPayment)}/mo the payment doesn't cover the ${formatCurrency(monthlyInterest)} monthly interest. Increase the payment to make progress.</p>`;
  }

  if (result.months === 0) {
    return `<p class="panel-empty">Balance is already $0.</p>`;
  }

  const payoffDateStr = formatPayoffMonth(result.months);
  const yrs = Math.floor(result.months / 12);
  const mos = result.months % 12;
  const timeLabel = yrs > 0
    ? `${yrs}y ${mos > 0 ? mos + "m" : ""}`.trim()
    : `${mos} month${mos !== 1 ? "s" : ""}`;

  return `
    ${interestNote}
    <div class="payoff-stats">
      <div class="payoff-stat">
        <span class="payoff-stat__value">${timeLabel}</span>
        <span class="payoff-stat__label">to pay off</span>
      </div>
      <div class="payoff-stat">
        <span class="payoff-stat__value">${payoffDateStr}</span>
        <span class="payoff-stat__label">payoff date</span>
      </div>
      ${result.totalInterest > 0 ? `
      <div class="payoff-stat">
        <span class="payoff-stat__value payoff-stat__value--interest">${formatCurrency(result.totalInterest)}</span>
        <span class="payoff-stat__label">total interest paid</span>
      </div>` : ""}
    </div>
    <div class="payoff-chart">${buildPayoffChartSVG(result.schedule)}</div>`;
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
      const interest = card.balance * (card.apr / 100 / 12);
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

function formatMonthsToLabel(months) {
  if (months === 0) return "Paid off";
  const yrs = Math.floor(months / 12);
  const mos = months % 12;
  return yrs > 0
    ? `${yrs}y ${mos > 0 ? `${mos}m` : ""}`.trim()
    : `${mos} month${mos !== 1 ? "s" : ""}`;
}

// Build the target month from its first day. Calling setMonth() on the 31st would overflow into the next month.
function formatPayoffMonth(months, from = new Date()) {
  const payoffDate = new Date(from.getFullYear(), from.getMonth() + months, 1);
  return payoffDate.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

function renderPortfolioSimulator(monthlyBudget, targetUtil) {
  if (!els.portfolioSimulator) return;

  if (state.cards.length === 0) {
    els.portfolioSimulator.innerHTML = `<p class="empty-state">Add cards to compare full payoff strategies.</p>`;
    return;
  }

  if (monthlyBudget <= 0) {
    els.portfolioSimulator.innerHTML = `<p class="empty-state">Enter a monthly budget above to simulate payoff strategies.</p>`;
    return;
  }

  const totalMinimums = roundAmount(state.cards.reduce((sum, card) => sum + Math.min(Number(card.minimumPayment || 0), Number(card.balance || 0)), 0));
  const strategies = [
    {
      id: "hybrid",
      label: "Hybrid",
      description: "Overdue and fee-risk protection first, then utilization cliffs, then APR.",
    },
    {
      id: "avalanche",
      label: "Avalanche",
      description: "Minimums first, then every extra dollar to the highest APR balance.",
    },
    {
      id: "utilization",
      label: "Util first",
      description: "Minimums first, then the most over-limit and score-heavy utilization balances.",
    },
  ].map((meta) => ({
    ...meta,
    result: simulatePortfolioPayoff(monthlyBudget, meta.id, targetUtil),
  }));

  const feasible = strategies.filter((item) => item.result && item.result.months !== null);
  const best = feasible
    .slice()
    .sort((a, b) => a.result.totalInterest - b.result.totalInterest || a.result.months - b.result.months)[0];

  const summaryLine = best
    ? `${best.label} has the lowest projected interest cost at ${formatCurrency(best.result.totalInterest)} and pays everything off by ${formatPayoffMonth(best.result.months)}.`
    : "At this monthly budget, none of the compared strategies reaches full payoff in the projection window.";

  const minimumWarning = monthlyBudget < totalMinimums
    ? `<p>Budget is below the current combined minimums of ${formatCurrency(totalMinimums)}. Late fees are not simulated here.</p>`
    : "";

  const cards = strategies
    .map(({ id, label, description, result }) => {
      const isBest = best && best.id === id;
      if (!result) {
        return `<article class="portfolio-card"><div class="portfolio-card__top"><div><strong>${label}</strong><span class="portfolio-card__desc">${description}</span></div></div><p class="portfolio-card__warning">Enter a monthly budget to run this simulation.</p></article>`;
      }

      const timeValue = result.months === null ? "Not reached" : formatMonthsToLabel(result.months);
      const payoffValue = result.months === null ? "Beyond model" : formatPayoffMonth(result.months);
      const utilValue = result.utilAfter12 == null ? "N/A" : `${result.utilAfter12}%`;
      const warning = result.warning ? `<p class="portfolio-card__warning">${result.warning}</p>` : "";

      return `
        <article class="portfolio-card${isBest ? " is-best" : ""}">
          <div class="portfolio-card__top">
            <div>
              <strong>${label}</strong>
              <span class="portfolio-card__desc">${description}</span>
            </div>
            ${isBest ? `<span class="portfolio-card__tag">Best cost</span>` : ""}
          </div>
          <div class="portfolio-card__stats">
            <div class="portfolio-card__stat">
              <span class="portfolio-card__stat-value">${timeValue}</span>
              <span class="portfolio-card__stat-label">to payoff</span>
            </div>
            <div class="portfolio-card__stat">
              <span class="portfolio-card__stat-value">${utilValue}</span>
              <span class="portfolio-card__stat-label">12-mo util</span>
            </div>
            <div class="portfolio-card__stat">
              <span class="portfolio-card__stat-value portfolio-card__stat-value--interest">${formatCurrency(result.totalInterest)}</span>
              <span class="portfolio-card__stat-label">interest paid</span>
            </div>
          </div>
          <div class="payoff-chart">${buildPayoffChartSVG(result.schedule)}</div>
          <div class="portfolio-card__desc">Projected payoff date: ${payoffValue}</div>
          ${warning}
        </article>`;
    })
    .join("");

  els.portfolioSimulator.innerHTML = `
    <div class="portfolio-sim">
      <div class="portfolio-sim__summary">
        <strong>Monthly payoff comparison</strong>
        <span>${summaryLine}</span>
        <span>Simulation uses ${formatCurrency(monthlyBudget)}/month against ${formatCurrency(totalMinimums)} in current minimums.</span>
        ${minimumWarning}
      </div>
      <div class="portfolio-sim__grid">${cards}</div>
    </div>`;
}

function buildHistoryPanelHTML(card) {
  const items = [
    ...state.payments.filter((p) => p.cardId === card.id).map((p) => ({ ...p, _kind: "payment" })),
    ...state.fees.filter((f) => f.cardId === card.id).map((f) => ({ ...f, _kind: "fee" })),
  ].sort((a, b) => b.date.localeCompare(a.date));

  if (items.length === 0) {
    return `<p class="panel-empty">No payments or fees recorded for this card yet.</p>`;
  }

  return `<div class="panel-history-list">` + items.map((item) => {
    const dateStr = formatDate(new Date(item.date + "T00:00:00"));
    if (item._kind === "fee") {
      const typeLabel = feeTypeLabel(item.type);
      const adjNote = item.balanceAdjusted === false ? " · already in balance" : "";
      return `
        <div class="panel-history-item panel-history-item--fee">
          <span class="panel-history-item__date">${dateStr}</span>
          <span class="panel-history-item__label">${typeLabel}${adjNote}${item.note ? " · " + escapeHtml(item.note) : ""}</span>
          <span class="panel-history-item__amount panel-history-item__amount--fee">+${formatCurrency(item.amount)}</span>
        </div>`;
    }
    return `
      <div class="panel-history-item">
        <span class="panel-history-item__date">${dateStr}</span>
        <span class="panel-history-item__label">${item.note ? escapeHtml(item.note) : "Payment"}</span>
        <span class="panel-history-item__amount">-${formatCurrency(item.amount)}</span>
      </div>`;
  }).join("") + `</div>`;
}

function renderCards() {
  // Close panel if its card was deleted
  if (cardPanelState.cardId && !state.cards.find((c) => c.id === cardPanelState.cardId)) {
    cardPanelState.cardId = null;
    cardPanelState.view = null;
  }

  if (state.cards.length === 0) {
    els.cardList.innerHTML = `<p class="empty-state">No cards yet. Add an account to start tracking due dates and balances.</p>`;
    return;
  }

  els.cardList.innerHTML = getSortedCardsByDue()
    .map((card) => {
      const utilization = card.creditLimit ? Math.min(100, Math.round((card.balance / card.creditLimit) * 100)) : null;
      const days = daysBetween(todayAtMidnight(), card.nextDueDate);
      const aprLabel = formatAprLabel(card.apr);
      const dueFactClass = card.overdue ? "fact fact--overdue"
        : days <= 3 ? "fact fact--urgent"
        : days <= 10 ? "fact fact--soon"
        : "fact";
      const dueFact = card.overdue ? "Overdue"
        : days === 0 ? "Due today"
        : days === 1 ? "Due tomorrow"
        : `${days} days left`;
      const cardClass = card.overdue ? "account-card is-overdue"
        : days <= 3 ? "account-card is-urgent"
        : days <= 10 ? "account-card is-soon"
        : "account-card";
      const progressLevel = utilization === null ? "good" : utilization > 70 ? "danger" : utilization > 30 ? "warning" : "good";
      const dailyInterest = card.apr && card.balance > 0
        ? `<span class="fact">${formatCurrency(card.balance * card.apr / 100 / 365)}/day interest</span>`
        : "";

      const isHistoryOpen = cardPanelState.cardId === card.id && cardPanelState.view === "history";
      const isPayoffOpen  = cardPanelState.cardId === card.id && cardPanelState.view === "payoff";

      let panelHTML = "";
      if (isHistoryOpen) {
        panelHTML = `<div class="card-panel">${buildHistoryPanelHTML(card)}</div>`;
      } else if (isPayoffOpen) {
        const monthlyPayment = cardPanelState.payments[card.id] ?? Number(card.minimumPayment);
        panelHTML = `
          <div class="card-panel">
            <div class="payoff-input-row">
              <label class="payoff-payment-label">Monthly payment
                <div class="planner-input-wrap">
                  <span class="planner-affix" aria-hidden="true">$</span>
                  <input type="number" min="0.01" step="1" value="${monthlyPayment}" data-payoff-input="${escapeHtml(card.id)}" />
                </div>
              </label>
            </div>
            <div id="payoff-result-${escapeHtml(card.id)}">${buildPayoffResultHTML(card)}</div>
          </div>`;
      }

      return `
        <article class="${cardClass}">
          <div class="card__row">
            <div class="card__title">
              <strong>${escapeHtml(card.name)}</strong>
              <span class="card__meta">${escapeHtml(card.issuer)}</span>
            </div>
            <div class="card__balance">
              <strong>${formatCurrency(card.balance)}</strong>
              <span class="card__meta">Current balance</span>
            </div>
          </div>

          <div class="card__facts">
            <span class="fact">Minimum ${formatCurrency(card.minimumPayment)}</span>
            <span class="${dueFactClass}">${dueFact}</span>
            <span class="fact">${aprLabel}</span>
            ${dailyInterest}
          </div>

          ${
            utilization === null
              ? ""
              : (() => {
                  const toHealthy = card.balance > card.creditLimit * 0.30
                    ? `<div class="to-healthy">Pay <strong>${formatCurrency(card.balance - card.creditLimit * 0.30)}</strong> to reach 30% utilization</div>`
                    : `<div class="to-healthy to-healthy--done">Below 30% on this card ✦</div>`;
                  return `
                    <div class="card__util">
                      <div class="card__row">
                        <span class="card__meta">Utilization</span>
                        <span class="card__meta">${utilization}% of ${formatCurrency(card.creditLimit)}</span>
                      </div>
                      <div class="progress" data-level="${progressLevel}" style="--progress: ${utilization}%">
                        <span></span>
                      </div>
                      ${toHealthy}
                    </div>
                  `;
                })()
          }

          <div class="card__actions">
            <button class="card__action" type="button" data-action="pay" data-id="${escapeHtml(card.id)}">Quick pay</button>
            <button class="card__action${isHistoryOpen ? " is-active" : ""}" type="button" data-action="toggle-history" data-id="${escapeHtml(card.id)}">History</button>
            <button class="card__action${isPayoffOpen ? " is-active" : ""}" type="button" data-action="toggle-payoff" data-id="${escapeHtml(card.id)}">Payoff</button>
            ${card.overdue ? `<button class="card__action is-clear" type="button" data-action="clear-overdue" data-id="${escapeHtml(card.id)}">Mark current</button>` : ""}
            <button class="card__action" type="button" data-action="edit" data-id="${escapeHtml(card.id)}">Edit</button>
            <button class="card__action is-danger" type="button" data-action="delete" data-id="${escapeHtml(card.id)}">Delete</button>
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

function renderActivity() {
  const allItems = [
    ...state.payments.map((p) => ({ ...p, _kind: "payment" })),
    ...state.fees.map((f) => ({ ...f, _kind: "fee" })),
  ].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 20);

  if (allItems.length === 0) {
    els.activityList.innerHTML = `<p class="empty-state">No payments or fees recorded yet.</p>`;
    return;
  }

  els.activityList.innerHTML = allItems.map((item) => {
    const card = state.cards.find((c) => c.id === item.cardId);
    const cardName = escapeHtml(card ? card.name : "Deleted card");
    const dateStr = formatDate(new Date(`${item.date}T00:00:00`));

    if (item._kind === "fee") {
      const typeLabel = feeTypeLabel(item.type);
      const adjustedNote = item.balanceAdjusted === false ? " · already in balance" : "";
      const amountDisplay = item.balanceAdjusted === false
        ? `<span class="activity-item__amount activity-item__amount--fee activity-item__amount--nonadj">${formatCurrency(item.amount)}</span>`
        : `<span class="activity-item__amount activity-item__amount--fee">+${formatCurrency(item.amount)}</span>`;
      return `
        <article class="activity-item activity-item--fee${item.balanceAdjusted === false ? " activity-item--fee-nonadj" : ""}">
          <div class="activity-item__top">
            <strong>${cardName}</strong>
            ${amountDisplay}
          </div>
          <span class="activity-item__meta">${dateStr} · ${typeLabel}${adjustedNote}${item.note ? ` · ${escapeHtml(item.note)}` : ""}</span>
          <button class="text-button text-button--danger" type="button" data-fee-id="${escapeHtml(item.id)}">Remove</button>
        </article>
      `;
    }

    return `
      <article class="activity-item">
        <div class="activity-item__top">
          <strong>${cardName}</strong>
          <span class="activity-item__amount">-${formatCurrency(item.amount)}</span>
        </div>
        <span class="activity-item__meta">${dateStr}${item.note ? ` · ${escapeHtml(item.note)}` : ""}</span>
        <button class="text-button" type="button" data-payment-id="${escapeHtml(item.id)}">Undo</button>
      </article>
    `;
  }).join("");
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

function renderPlanner() {
  const budgetEl = document.querySelector("#planner-budget");
  const targetEl = document.querySelector("#planner-target");
  const resultEl = document.querySelector("#planner-result");
  if (!resultEl) return;

  const budget = parseFloat(budgetEl.value) || 0;
  const targetUtil = Math.max(1, Math.min(100, parseFloat(targetEl.value) || 30));

  if (state.cards.length === 0) {
    resultEl.innerHTML = `<p class="empty-state">Add cards to use the payment planner.</p>`;
    renderPortfolioSimulator(budget, targetUtil);
    return;
  }

  if (budget <= 0) {
    resultEl.innerHTML = `<p class="empty-state">Enter a budget to see a recommended allocation.</p>`;
    renderPortfolioSimulator(budget, targetUtil);
    return;
  }

  const alloc = computeAllocation(budget, targetUtil);
  const active = alloc.filter((a) => a.allocated > 0.005);

  if (active.length === 0) {
    resultEl.innerHTML = `<p class="empty-state">All balances are already $0.</p>`;
    return;
  }

  const totalAllocated = Math.round(active.reduce((s, a) => s + a.allocated, 0) * 100) / 100;
  const unallocated = Math.max(0, Math.round((budget - totalAllocated) * 100) / 100);
  const checkpoints = getPlannerUtilizationMilestones(targetUtil).map((value) => `${value}%`).join(" / ");

  const BADGE = {
    "overdue":     { label: "Overdue", cls: "planner-badge planner-badge--overdue" },
    "due soon":    { label: "< 4 weeks", cls: "planner-badge planner-badge--due" },
    "minimum":     { label: "Minimum", cls: "planner-badge planner-badge--min" },
    "utilization": { label: "Util milestone", cls: "planner-badge planner-badge--util" },
    "high apr":    { label: "High APR", cls: "planner-badge planner-badge--avl" },
  };

  const summary = `
    <div class="planner-summary">
      <strong>Strategy</strong>
      <span>Catch overdue minimums first, then cover cards due within 4 weeks to avoid late fees, reserve any other unpaid minimums, push balances below ${checkpoints} utilization checkpoints, and send the remainder to the highest APR balance.</span>
    </div>`;

  const rows = active
    .sort((a, b) =>
      a.priority - b.priority
      || (a.overdue === b.overdue ? 0 : a.overdue ? -1 : 1)
      || b.allocated - a.allocated
      || b.apr - a.apr
    )
    .map((a) => {
      const origBalance = Number(a.card.balance);
      const newBalance = Math.max(0, origBalance - a.allocated);
      const origUtil = a.card.creditLimit ? Math.round((origBalance / a.card.creditLimit) * 100) : null;
      const newUtil  = a.card.creditLimit ? Math.round((newBalance / a.card.creditLimit) * 100) : null;
      const utilStr  = origUtil !== null ? ` · ${origUtil}% → ${newUtil}% util` : "";
      const badges   = [...new Set(a.reasons)]
        .map((r) => { const m = BADGE[r] || { label: r, cls: "planner-badge" }; return `<span class="${m.cls}">${m.label}</span>`; })
        .join("");
      const rowClass = a.reasons.includes("overdue") ? "planner-row planner-row--overdue" : "planner-row";

      return `
        <div class="${rowClass}">
          <div class="planner-row__info">
            <strong>${escapeHtml(a.card.name)}</strong>
            <span class="planner-row__after">${formatCurrency(origBalance)} → ${formatCurrency(newBalance)}${utilStr}</span>
          </div>
          <div class="planner-row__right">
            <span class="planner-row__amount">${formatCurrency(a.allocated)}</span>
            <div class="planner-row__badges">${badges}</div>
          </div>
        </div>`;
    })
    .join("");

  const unallocNote = unallocated > 0.01
    ? `<div class="planner-unalloc">${formatCurrency(unallocated)} left over — all balances would be fully paid off</div>`
    : "";

  resultEl.innerHTML = `${summary}<div class="planner-rows">${rows}</div>${unallocNote}`;
  renderPortfolioSimulator(budget, targetUtil);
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
  if (!card) {
    els.paymentCardInfo.innerHTML = "";
    els.quickFills.hidden = true;
    return;
  }

  const nextDue = getNextDueDate(card.dueDay);
  const days = daysBetween(todayAtMidnight(), nextDue);
  const daysLabel = days === 0 ? "due today" : days === 1 ? "due tomorrow" : `due in ${days} days`;
  const urgencyClass = days <= 3 ? "card-info__due card-info__due--urgent" : days <= 10 ? "card-info__due card-info__due--soon" : "card-info__due";

  const cardOverdue = isCardOverdue(card);
  const noteInput = document.querySelector("#payment-note");
  noteInput.placeholder = cardOverdue ? "Late payment — missed minimum..." : "Autopay, extra payment...";

  const enteredAmount = parseFloat(document.querySelector("#payment-amount").value) || 0;
  let impactLine = "";
  if (enteredAmount > 0 && card.creditLimit) {
    const newBalance = Math.max(0, Number(card.balance) - enteredAmount);
    const newUtil = Math.round((newBalance / card.creditLimit) * 100);
    const oldUtil = Math.round((Number(card.balance) / card.creditLimit) * 100);
    const direction = newUtil < oldUtil ? "↓" : "";
    impactLine = `<span class="card-info__impact">After payment: ${formatCurrency(newBalance)} · ${newUtil}% utilization ${direction}</span>`;
  }

  const overdueWarning = cardOverdue
    ? `<span class="card-info__overdue">⚠ Overdue since ${formatDate(getLastDueDate(card.dueDay))}</span>`
    : "";

  els.paymentCardInfo.innerHTML = `
    ${overdueWarning}
    <span class="card-info__item">Balance <strong>${formatCurrency(card.balance)}</strong></span>
    <span class="card-info__item">Minimum <strong>${formatCurrency(card.minimumPayment)}</strong></span>
    <span class="${urgencyClass}">${daysLabel}</span>
    ${impactLine}
  `;
  els.quickFills.hidden = false;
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
  els.cancelEdit.hidden = false;
  document.querySelector("#card-name").focus();
}

function resetCardForm() {
  els.cardForm.reset();
  document.querySelector("#card-id").value = "";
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

function isCardOverdue(card, payments = state.payments, today = todayAtMidnight()) {
  if (Number(card.balance) <= 0) return false;
  // Use the most recent due date that has already passed (could be last month's)
  const lastDue = getLastDueDate(card.dueDay, today);
  if (lastDue >= today) return false; // due date is today or future — not overdue yet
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
  const gapBeforeDue = Math.max(0, roundAmount(minimum - beforeDue));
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
    calcPayoff,
    computeAllocation,
    createDueDate,
    daysBetween,
    escapeHtml,
    formatCurrency,
    formatMonthsToLabel,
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
