const SOURCE_COLORS = ["#38bdf8", "#2563eb", "#a78bfa", "#34d399", "#f59e0b", "#f472b6"];

export class LeadRiskScorer {
  static BASE_BY_STAGE = { New: 30, Qualified: 45, Proposal: 60 };

  score(lead, todayIso) {
    if (lead.stage === "Won") return [5, "Low"];
    let score =
      (LeadRiskScorer.BASE_BY_STAGE[lead.stage] ?? 50) +
      Math.min(Math.max(lead.ageInDays(todayIso), 0), 30);
    if (lead.value > 200_000) score += 5;
    score = Math.min(95, score);
    const label = score >= 60 ? "High" : score >= 40 ? "Medium" : "Low";
    return [score, label];
  }
}

export class PipelineAnalytics {
  constructor(workspace) {
    this._workspace = workspace;
  }

  summary(todayIso, user = null) {
    const leads = user ? this._workspace.pipeline.visibleTo(user) : this._workspace.pipeline.all();
    const total = leads.length;
    const won = leads.filter((l) => l.stage === "Won");
    const winRate = total ? Math.round((won.length * 100) / total) : 0;
    const pending = this._workspace.followups.pending(user);
    const overdue = pending.filter((f) => f.isOverdue(todayIso)).length;
    const newCount = leads.filter((l) => l.stage === "New").length;
    const health = this._health(total, winRate, newCount, overdue, pending.length);
    const sources = this._sources(leads, total);
    const totalsMap = this._workspace.pipeline.totals(user);
    const invoicesSummary = this._workspace.invoices.summary(user);

    return {
      health,
      healthLabel: health >= 70 ? "Strong" : health >= 45 ? "Fair" : "Needs work",
      observations: this._observations(total, winRate, newCount, overdue),
      pipeline: this._workspace.pipeline.grandTotal(user),
      won: won.reduce((s, l) => s + l.value, 0),
      wonCount: won.length,
      total,
      winRate,
      months: this._months(leads, todayIso),
      quarters: this._quarters(leads, todayIso),
      sources,
      donut: this._donut(sources),
      activity: [...leads].sort((a, b) => b.id - a.id).slice(0, 8),
      stages: Object.entries(totalsMap).map(([name, [count]]) => ({
        name,
        count,
        pct: total ? Math.round((count * 100) / total) : 0,
      })),
      followupDonePct: this._workspace.followups.donePercentage(user),
      invoices: invoicesSummary,
    };
  }

  _quarters(leads, todayIso) {
    const [year] = todayIso.split("-").map(Number);
    const buckets = [
      { label: `${year - 1} Q3`, prefix: [`${year - 1}-07`, `${year - 1}-08`, `${year - 1}-09`], count: 0 },
      { label: `${year - 1} Q4`, prefix: [`${year - 1}-10`, `${year - 1}-11`, `${year - 1}-12`], count: 0 },
      { label: `${year} Q1`, prefix: [`${year}-01`, `${year}-02`, `${year}-03`], count: 0 },
      { label: `${year} Q2`, prefix: [`${year}-04`, `${year}-05`, `${year}-06`], count: 0 },
      { label: `${year} Q3`, prefix: [`${year}-07`, `${year}-08`, `${year}-09`], count: 0 },
      { label: `${year} Q4`, prefix: [`${year}-10`, `${year}-11`, `${year}-12`], count: 0 },
    ];
    for (const l of leads) {
      const ym = (l.created || "").slice(0, 7);
      const bucket = buckets.find((b) => b.prefix.includes(ym));
      if (bucket) bucket.count += 1;
    }
    const peak = Math.max(...buckets.map((b) => b.count), 1);
    return buckets.map((b) => ({
      label: b.label,
      count: b.count,
      pct: Math.round((b.count * 100) / peak),
    }));
  }

  employeePerformance(users, todayIso) {
    const leads = this._workspace.pipeline.all();
    const contacts = this._workspace.contacts.all();
    const followups = this._workspace.followups.all();
    const invoices = this._workspace.invoices.all();

    return users.map((u) => {
      const myLeads = leads.filter((l) => l.assignedTo === u.id);
      const myWon = myLeads.filter((l) => l.stage === "Won");
      const myContacts = contacts.filter((c) => c.assignedTo === u.id);
      const myFollowups = followups.filter((f) => f.assignedTo === u.id);
      const myPending = myFollowups.filter((f) => !f.done);
      const myOverdue = myPending.filter((f) => f.isOverdue(todayIso)).length;
      const myInvoices = invoices.filter((i) => i.assignedTo === u.id);
      const collected = myInvoices.filter((i) => i.status === "paid").reduce((s, i) => s + i.total, 0);

      return {
        user: u,
        leadsCount: myLeads.length,
        wonCount: myWon.length,
        pipelineValue: myLeads.reduce((s, l) => s + l.value, 0),
        wonValue: myWon.reduce((s, l) => s + l.value, 0),
        conversionRate: myLeads.length ? Math.round((myWon.length * 100) / myLeads.length) : 0,
        customersCount: myContacts.length,
        openTasks: myPending.length,
        overdueTasks: myOverdue,
        invoicesCount: myInvoices.length,
        invoicesCollected: collected,
      };
    });
  }

  _health(total, winRate, newCount, overdue, pending) {
    if (!total) return 0;
    const earlyShare = (newCount * 100) / total;
    const overdueShare = pending ? (overdue * 100) / pending : 0;
    return Math.round(0.5 * winRate + 0.3 * (100 - earlyShare) + 0.2 * (100 - overdueShare));
  }

  _observations(total, winRate, newCount, overdue) {
    if (!total) return ["Add or assign leads to see pipeline insights."];
    const notes = [`Win rate is ${winRate}% across ${total} lead(s).`];
    if (newCount) notes.push(`${newCount} lead(s) are still at New. Qualify them soon.`);
    if (overdue) notes.push(`${overdue} follow-up(s) are overdue.`);
    else notes.push("No follow-ups are overdue.");
    return notes;
  }

  _months(leads, todayIso) {
    const [year, month] = todayIso.split("-").map(Number);
    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const keys = [];
    for (let back = 5; back >= 0; back--) {
      const idx = year * 12 + (month - 1) - back;
      const y = Math.floor(idx / 12);
      const m = (idx % 12) + 1;
      keys.push(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`);
    }
    const counts = Object.fromEntries(keys.map((k) => [k, 0]));
    for (const l of leads) {
      const k = (l.created || "").slice(0, 7);
      if (k in counts) counts[k] += 1;
    }
    const peak = Math.max(...Object.values(counts), 1);
    return keys.map((k) => ({
      label: monthNames[Number(k.slice(5, 7)) - 1],
      count: counts[k],
      pct: Math.round((counts[k] * 100) / peak),
    }));
  }

  _sources(leads, total) {
    const counts = new Map();
    for (const l of leads) counts.set(l.source, (counts.get(l.source) || 0) + 1);
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, count], i) => ({
        name,
        count,
        share: total ? (count * 100) / total : 0,
        color: SOURCE_COLORS[i % SOURCE_COLORS.length],
      }));
  }

  _donut(sources) {
    if (!sources.length) return "conic-gradient(#e2e8f0 0 100%)";
    let start = 0;
    const segments = [];
    for (const s of sources) {
      const end = start + s.share;
      segments.push(`${s.color} ${start.toFixed(2)}% ${end.toFixed(2)}%`);
      start = end;
    }
    return `conic-gradient(${segments.join(", ")})`;
  }
}
