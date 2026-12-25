import crypto from "node:crypto";
import { LeadRiskScorer, PipelineAnalytics } from "./analytics.js";
import { DEFAULT_DEPLOY_BASE_URL, DEFAULT_DEPLOY_MODEL } from "./config.js";

export const DEFAULT_DEPLOY_CHAT_URL = `${DEFAULT_DEPLOY_BASE_URL}/chat/completions`;
const MAX_HISTORY_MESSAGES = 16;
const MAX_HISTORY_CONTENT_CHARS = 2000;
const MAX_QUESTION_CHARS = 1000;
const REQUEST_TIMEOUT_MS = 45000;

export function resolveDeployChatUrl(baseUrl = "") {
  const raw = String(baseUrl || DEFAULT_DEPLOY_BASE_URL).trim().replace(/\/+$/, "");
  try {
    const parsed = new URL(raw);
    const host = (parsed.hostname || "").toLowerCase();
    const hostOk = host === "deploy.com" || host.endsWith(".deploy.com");
    const noExtras = !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
    if (parsed.protocol !== "https:" || !hostOk || !noExtras) {
      return DEFAULT_DEPLOY_CHAT_URL;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, "") || "/api/v1";
    return `https://${host}${cleanPath}/chat/completions`;
  } catch {
    return DEFAULT_DEPLOY_CHAT_URL;
  }
}

export class AssistantError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = "AssistantError";
    this.status = status;
  }
}

function monthKey(dateStr) {
  return dateStr.slice(0, 7);
}

function prevMonthKey(dateStr) {
  let [year, month] = dateStr.split("-").map(Number);
  month -= 1;
  if (month === 0) {
    year -= 1;
    month = 12;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

function shuffleCopy(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function getSuggestions(user, refresh = false) {
  let canonical;
  let primaryCount;

  if (user.isPlatformOwner) {
    canonical = [
      ["Platform Overview", "How many businesses are registered?"],
      ["Platform Overview", "How many users are currently active?"],
      ["Platform Overview", "Show overall platform statistics."],
      ["Business Activity & Growth", "Which businesses have the highest activity?"],
      ["Business Activity & Growth", "How many new businesses registered this month?"],
      ["Subscriptions & Support", "Show the breakdown by subscription plan."],
      ["Subscriptions & Support", "Which businesses are currently suspended?"],
      ["Subscriptions & Support", "Which businesses have open support tickets?"],
      ["Subscriptions & Support", "Show total subscription deal value across businesses."],
    ];
    primaryCount = 5;
  } else if (user.isOwner) {
    canonical = [
      ["Sales & Pipeline", "How many leads do I have?"],
      ["Sales & Pipeline", "Show this month's sales."],
      ["Invoices & Customers", "Which invoices are pending?"],
      ["Follow-ups & Performance", "Show my overdue follow-ups."],
      ["Invoices & Customers", "Who are my top customers?"],
      ["Follow-ups & Performance", "How is my business performing?"],
      ["Follow-ups & Performance", "Compare this month with last month."],
      ["Sales & Pipeline", "Which leads need immediate attention?"],
      ["Team & Operations", "Show my pipeline breakdown by stage."],
      ["Invoices & Customers", "Which invoices are overdue?"],
      ["Team & Operations", "How is my team performing?"],
      ["Follow-ups & Performance", "What follow-ups are due today?"],
      ["Team & Operations", "Show my recent business activity."],
      ["Team & Operations", "Which lead sources convert best?"],
    ];
    primaryCount = 8;
  } else {
    canonical = [
      ["My Leads", "Show my assigned leads."],
      ["My Tasks & Follow-ups", "Which tasks are pending?"],
      ["My Tasks & Follow-ups", "What follow-ups are due today?"],
      ["My Activity", "Show my recent activities."],
      ["My Leads", "Which leads need attention?"],
      ["My Tasks & Follow-ups", "Show my overdue follow-ups."],
      ["My Leads", "Show my lead pipeline summary."],
    ];
    if (user.hasPermission("canEditCustomers")) {
      canonical.push(["My Activity", "Show my assigned customers."]);
    }
    if (user.hasPermission("canViewSales") || user.hasPermission("canCreateInvoices")) {
      canonical.push(["My Activity", "Which of my invoices are pending?"]);
    }
    if (user.hasPermission("canViewSales")) {
      canonical.push(["My Activity", "Show my sales summary."]);
    }
    primaryCount = 5;
  }

  let items = canonical.map(([category, question]) => ({ category, question }));
  if (refresh && items.length > 1) items = shuffleCopy(items);

  const primary = items.slice(0, primaryCount);
  const more = items.slice(primaryCount);

  const categories = [];
  const idxByCat = new Map();
  for (const item of primary) {
    if (!idxByCat.has(item.category)) {
      idxByCat.set(item.category, categories.length);
      categories.push({ name: item.category, questions: [] });
    }
    categories[idxByCat.get(item.category)].questions.push(item.question);
  }

  return {
    role: user.roleLabel,
    categories,
    primary,
    more,
    all: items,
  };
}

export function buildCrmContext(registry, user, tenant = null, todayIso = new Date().toISOString().slice(0, 10)) {
  const thisMonth = monthKey(todayIso);
  const lastMonth = prevMonthKey(todayIso);

  if (user.isPlatformOwner) {
    const overview = registry.platformOverview();
    const tenants = registry.all();
    let activeUsers = 0;
    let totalUsers = 0;
    for (const t of tenants) {
      for (const u of t.crm.users.all()) {
        totalUsers += 1;
        if (u.active && !u.isDeleted && !t.business.isSuspended) activeUsers += 1;
      }
    }
    if (registry.platformOwner && registry.platformOwner.active) {
      activeUsers += 1;
      totalUsers += 1;
    }

    const byPlan = {};
    for (const b of overview) {
      if (!byPlan[b.plan]) byPlan[b.plan] = { businesses: 0, active: 0, dealValue: 0 };
      byPlan[b.plan].businesses += 1;
      byPlan[b.plan].dealValue += b.dealValue || 0;
      if (b.status === "active") byPlan[b.plan].active += 1;
    }

    const ranked = [...overview].sort(
      (a, b) => (b.leads + b.complaints + b.openTickets + b.employees) - (a.leads + a.complaints + a.openTickets + a.employees),
    );
    const newThisMonth = overview.filter((b) => String(b.createdAt || "").startsWith(thisMonth));

    return {
      scope: "platform_owner",
      today: todayIso,
      current_month: thisMonth,
      user_name: user.name,
      role: "Platform Owner",
      access_notes:
        "Aggregate platform-level business metrics only. You do NOT have access to private customer contacts, leads, or invoices inside individual businesses.",
      platform_totals: {
        total_businesses: overview.length,
        active_businesses: overview.filter((b) => b.status === "active").length,
        trial_businesses: overview.filter((b) => b.status === "trial").length,
        suspended_businesses: overview.filter((b) => b.status === "suspended").length,
        new_businesses_this_month: newThisMonth.length,
        active_users: activeUsers,
        total_users: totalUsers,
        live_sessions: registry.activeSessions.size,
        total_leads_platform: overview.reduce((s, b) => s + b.leads, 0),
        total_complaints: overview.reduce((s, b) => s + b.complaints, 0),
        total_open_support_tickets: overview.reduce((s, b) => s + b.openTickets, 0),
        total_subscription_deal_value: overview.reduce((s, b) => s + (b.dealValue || 0), 0),
      },
      subscription_plans: byPlan,
      businesses: ranked.slice(0, 25).map((b) => ({
        id: b.businessId,
        name: b.name,
        plan: b.plan,
        status: b.status,
        employees: b.employees,
        leads: b.leads,
        complaints: b.complaints,
        open_tickets: b.openTickets,
        deal_value: b.dealValue,
        registered_on: b.createdAt,
      })),
    };
  }

  if (!tenant) {
    return { scope: "unavailable", today: todayIso, error: "Workspace unavailable" };
  }

  const ws = tenant.workspace;
  const cur = tenant.business.currency;
  const scorer = new LeadRiskScorer();
  const assignee = (uid) => {
    if (!uid) return "Unassigned";
    const m = tenant.crm.users.get(uid, true);
    return m ? m.name : "Unknown";
  };

  if (user.isOwner) {
    const analytics = new PipelineAnalytics(ws);
    const summary = analytics.summary(todayIso, user);
    const leads = ws.pipeline.visibleTo(user);
    const invoices = ws.invoices.visibleTo(user);
    const contacts = ws.contacts.all();
    const pendingFus = ws.followups.pending(user);
    const overdueFus = pendingFus.filter((f) => f.isOverdue(todayIso)).sort((a, b) => a.due.localeCompare(b.due));
    const dueTodayFus = pendingFus.filter((f) => f.due === todayIso);

    const salesForMonth = (mkey) => {
      const paid = invoices.filter((i) => i.status === "paid" && String(i.paidAt || i.createdAt || i.dueDate).slice(0, 7) === mkey);
      const monthAll = invoices.filter((i) => String(i.createdAt || i.dueDate).slice(0, 7) === mkey);
      const monthLeads = leads.filter((l) => String(l.created || "").slice(0, 7) === mkey);
      return {
        month: mkey,
        paid_invoice_revenue: Math.round(paid.reduce((s, i) => s + i.total, 0) * 100) / 100,
        paid_invoices_count: paid.length,
        total_invoiced: Math.round(monthAll.reduce((s, i) => s + i.total, 0) * 100) / 100,
        new_leads_count: monthLeads.length,
        won_leads_value: monthLeads.filter((l) => l.stage === "Won").reduce((s, l) => s + l.value, 0),
      };
    };

    const riskLeads = leads
      .filter((l) => l.stage !== "Won")
      .map((l) => {
        const [score, label] = scorer.score(l, todayIso);
        return { score, label, lead: l };
      })
      .sort((a, b) => b.score - a.score || b.lead.value - a.lead.value);

    const customerTotals = new Map();
    for (const i of invoices) {
      const e = customerTotals.get(i.customerName) || { paid: 0, billed: 0, invoices: 0 };
      e.billed = Math.round((e.billed + i.total) * 100) / 100;
      e.invoices += 1;
      if (i.status === "paid") e.paid = Math.round((e.paid + i.total) * 100) / 100;
      customerTotals.set(i.customerName, e);
    }
    for (const l of leads) {
      if (l.stage === "Won") {
        const e = customerTotals.get(l.company) || { paid: 0, billed: 0, invoices: 0 };
        if (e.invoices === 0) e.billed += l.value;
        customerTotals.set(l.company, e);
      }
    }
    const topCustomers = [...customerTotals.entries()]
      .map(([customer, vals]) => ({ customer, ...vals }))
      .sort((a, b) => b.paid - a.paid || b.billed - a.billed)
      .slice(0, 10);

    const pendingInvs = invoices
      .filter((i) => i.status !== "paid")
      .sort((a, b) => (a.status === "overdue" ? -1 : 1) - (b.status === "overdue" ? -1 : 1) || a.dueDate.localeCompare(b.dueDate));

    const empRows = analytics
      .employeePerformance(tenant.crm.users.all(), todayIso)
      .sort((a, b) => b.wonValue - a.wonValue || b.pipelineValue - a.pipelineValue);

    const stageTotals = Object.fromEntries(
      Object.entries(ws.pipeline.totals(user)).map(([st, [cnt, val]]) => [st, { count: cnt, value: val }]),
    );

    return {
      scope: "business_owner",
      today: todayIso,
      current_month: thisMonth,
      previous_month: lastMonth,
      user_name: user.name,
      role: "Business Owner",
      business: {
        name: tenant.business.name,
        plan: tenant.business.plan,
        status: tenant.business.status,
        currency: cur,
        tax_rate_pct: tenant.business.taxRate,
      },
      performance: {
        health_score: summary.health,
        health_label: summary.healthLabel,
        total_leads: summary.total,
        won_leads: summary.wonCount,
        won_value: summary.won,
        pipeline_value: summary.pipeline,
        win_rate_pct: summary.winRate,
        followup_done_pct: summary.followupDonePct,
        total_customers: contacts.length,
        observations: summary.observations,
      },
      monthly_comparison: {
        this_month: salesForMonth(thisMonth),
        last_month: salesForMonth(lastMonth),
      },
      pipeline_by_stage: stageTotals,
      lead_sources: summary.sources.map((s) => ({
        source: s.name,
        count: s.count,
        share_pct: Math.round(s.share * 10) / 10,
      })),
      high_priority_leads: riskLeads.slice(0, 12).map(({ score, label, lead: l }) => ({
        name: l.name,
        company: l.company,
        stage: l.stage,
        value: l.value,
        source: l.source,
        risk_score: score,
        risk_label: label,
        assigned_to: assignee(l.assignedTo),
        created: l.created,
      })),
      invoices_summary: summary.invoices,
      pending_invoices: pendingInvs.slice(0, 15).map((i) => ({
        number: i.number,
        customer: i.customerName,
        total: i.total,
        due_date: i.dueDate,
        status: i.status,
        assigned_to: assignee(i.assignedTo),
      })),
      top_customers: topCustomers,
      followups_summary: {
        pending_count: pendingFus.length,
        overdue_count: overdueFus.length,
        due_today_count: dueTodayFus.length,
      },
      overdue_followups: overdueFus.slice(0, 12).map((f) => ({
        title: f.title,
        lead: f.lead,
        due: f.due,
        assigned_to: assignee(f.assignedTo),
      })),
      due_today_followups: dueTodayFus.slice(0, 10).map((f) => ({
        title: f.title,
        lead: f.lead,
        due: f.due,
        assigned_to: assignee(f.assignedTo),
      })),
      team_performance: empRows.slice(0, 15).map((r) => ({
        name: r.user.name,
        role: r.user.roleLabel,
        leads: r.leadsCount,
        won: r.wonCount,
        pipeline_value: r.pipelineValue,
        customers: r.customersCount,
        open_tasks: r.openTasks,
        overdue_tasks: r.overdueTasks,
        invoices_collected: r.invoicesCollected,
      })),
      recent_activity: tenant.crm.log.visibleAudit(user, 12).map((a) => ({
        time: a.time,
        actor: a.actorName,
        action: a.action,
        details: a.details,
      })),
    };
  }

  const myLeads = ws.pipeline.visibleTo(user);
  const myPending = ws.followups.pending(user);
  const myOverdue = myPending.filter((f) => f.isOverdue(todayIso)).sort((a, b) => a.due.localeCompare(b.due));
  const myDueToday = myPending.filter((f) => f.due === todayIso);
  const canCustomers = user.hasPermission("canEditCustomers");
  const canSales = user.hasPermission("canViewSales") || user.hasPermission("canCreateInvoices");
  const canReports = user.hasPermission("canViewReports");

  const restricted = [];
  if (!canCustomers) restricted.push("customers/contacts");
  if (!canSales) restricted.push("sales/invoices");
  restricted.push(canReports ? "other employees' private records" : "business-wide reports and team metrics");

  const riskLeadsEmp = myLeads
    .filter((l) => l.stage !== "Won")
    .map((l) => {
      const [score, label] = scorer.score(l, todayIso);
      return { score, label, lead: l };
    })
    .sort((a, b) => b.score - a.score || b.lead.value - a.lead.value);

  const ctx = {
    scope: "employee",
    today: todayIso,
    current_month: thisMonth,
    user_name: user.name,
    role: "Employee",
    business: { name: tenant.business.name, currency: cur },
    permissions: { ...user.permissions },
    restricted_data: restricted,
    my_leads_summary: {
      total_assigned: myLeads.length,
      pipeline_value: myLeads.reduce((s, l) => s + l.value, 0),
      won_count: myLeads.filter((l) => l.stage === "Won").length,
      by_stage: Object.fromEntries(
        Object.entries(ws.pipeline.totals(user)).map(([st, [cnt, val]]) => [st, { count: cnt, value: val }]),
      ),
    },
    my_assigned_leads: [...myLeads]
      .sort((a, b) => b.value - a.value)
      .slice(0, 15)
      .map((l) => ({
        name: l.name,
        company: l.company,
        stage: l.stage,
        value: l.value,
        source: l.source,
        created: l.created,
      })),
    my_leads_needing_attention: riskLeadsEmp.slice(0, 10).map(({ score, label, lead: l }) => ({
      name: l.name,
      company: l.company,
      stage: l.stage,
      value: l.value,
      risk_score: score,
      risk_label: label,
    })),
    my_followups_summary: {
      pending_count: myPending.length,
      overdue_count: myOverdue.length,
      due_today_count: myDueToday.length,
    },
    my_pending_tasks: [...myPending]
      .sort((a, b) => a.due.localeCompare(b.due))
      .slice(0, 15)
      .map((f) => ({ title: f.title, lead: f.lead, due: f.due, overdue: f.isOverdue(todayIso) })),
    my_recent_activity: tenant.crm.log.visibleAudit(user, 12).map((a) => ({
      time: a.time,
      action: a.action,
      details: a.details,
    })),
  };

  if (canCustomers) {
    const myContacts = ws.contacts.visibleTo(user);
    ctx.my_assigned_customers_count = myContacts.length;
    ctx.my_assigned_customers = myContacts.slice(0, 15).map((c) => ({
      name: c.name,
      company: c.company,
      email: c.email,
      phone: c.phone,
    }));
  }

  if (canSales) {
    const myInvoices = ws.invoices.visibleTo(user);
    ctx.my_invoices_summary = {
      total_count: myInvoices.length,
      paid_total: Math.round(myInvoices.filter((i) => i.status === "paid").reduce((s, i) => s + i.total, 0) * 100) / 100,
      pending_total: Math.round(myInvoices.filter((i) => i.status !== "paid").reduce((s, i) => s + i.total, 0) * 100) / 100,
      overdue_count: myInvoices.filter((i) => i.status === "overdue").length,
    };
    ctx.my_invoices = myInvoices.slice(0, 15).map((i) => ({
      number: i.number,
      customer: i.customerName,
      total: i.total,
      due_date: i.dueDate,
      status: i.status,
    }));
  }

  return ctx;
}

function buildSystemPrompt(user, context) {
  return [
    "You are CRM Pro Smart AI Assistant — a helpful, conversational AI analyst embedded inside CRM Pro.",
    `You are speaking with ${user.name} (Role: ${user.roleLabel}).`,
    "Strict rules:",
    "1. Always respond clearly and naturally in English using clean Markdown (short paragraphs, bullet lists, bold numbers, and compact tables when helpful).",
    "2. Base every factual claim, count, revenue figure, lead, invoice, follow-up, customer, or business metric STRICTLY on the authorized live CRM JSON snapshot below. Never fabricate or guess missing records.",
    "3. Enforce role and tenant privacy strictly: NEVER speculate about or claim access to other businesses' private data, restricted permissions, passwords, tokens, or unprovided records. If a user asks for data outside their role/permissions, politely explain that access is restricted.",
    "4. You are strictly READ-ONLY. Never execute SQL and never claim you created, edited, updated, or deleted any CRM record.",
    "5. Support follow-up questions smoothly using the conversation history.",
    "6. Do not dump the raw JSON context unless specifically asked; synthesize actionable insights like ChatGPT or Gemini.",
    "",
    `AUTHORIZED_LIVE_CRM_CONTEXT:\n${JSON.stringify(context)}`,
  ].join("\n");
}

function sanitizeHistory(rawHistory) {
  if (!Array.isArray(rawHistory)) return [];
  const cleaned = [];
  for (const entry of rawHistory.slice(-MAX_HISTORY_MESSAGES)) {
    if (!entry || (entry.role !== "user" && entry.role !== "assistant")) continue;
    if (typeof entry.content !== "string") continue;
    const text = entry.content.trim();
    if (!text) continue;
    cleaned.push({ role: entry.role, content: text.slice(0, MAX_HISTORY_CONTENT_CHARS) });
  }
  return cleaned;
}

function prepareDeployPayload({
  apiKey,
  baseUrl = "",
  model,
  registry,
  user,
  question,
  history = [],
  tenant = null,
  todayIso = new Date().toISOString().slice(0, 10),
  stream = false,
}) {
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey) {
    throw new AssistantError(
      "Deploy.com AI is not configured yet. Please set the DEPLOY_API_KEY environment variable on the server and redeploy.",
      503,
    );
  }

  const cleanQ = String(question || "").trim();
  if (!cleanQ) {
    throw new AssistantError("Please enter a message.", 400);
  }
  if (cleanQ.length > MAX_QUESTION_CHARS) {
    throw new AssistantError(`Message is too long (max ${MAX_QUESTION_CHARS} characters).`, 400);
  }

  const context = buildCrmContext(registry, user, tenant, todayIso);
  const chosenModel = String(model || "").trim() || DEFAULT_DEPLOY_MODEL;
  const chatUrl = resolveDeployChatUrl(baseUrl);
  const messages = [
    { role: "system", content: buildSystemPrompt(user, context) },
    ...sanitizeHistory(history),
    { role: "user", content: cleanQ },
  ];

  return {
    cleanKey,
    chosenModel,
    chatUrl,
    body: JSON.stringify({
      model: chosenModel,
      messages,
      temperature: 0.3,
      max_completion_tokens: 2048,
      stream,
    }),
  };
}

function mapDeployHttpError(status, rawText, chosenModel) {
  let errMsg = "";
  try {
    errMsg = String(JSON.parse(rawText)?.error?.message || "");
  } catch {
    errMsg = "";
  }
  console.warn(`Deploy.com API HTTP ${status} for model ${chosenModel}: ${errMsg.slice(0, 200)}`);
  const lowerMsg = errMsg.toLowerCase();
  if (status === 401 || status === 403) {
    return new AssistantError(
      "Deploy.com authentication failed. Please verify the DEPLOY_API_KEY configured on the server.",
      502,
    );
  }
  if (status === 402 || status === 405 || lowerMsg.includes("insufficient_credit") || lowerMsg.includes("out of balance")) {
    return new AssistantError(
      "Deploy.com account credits are exhausted. Please top up your Deploy.com balance.",
      502,
    );
  }
  if (status === 429) {
    return new AssistantError("Deploy.com rate limit reached. Please wait a moment and try again.", 429);
  }
  if (status === 404) {
    return new AssistantError(
      `The configured Deploy.com model '${chosenModel}' or endpoint was not found. Verify DEPLOY_MODEL and DEPLOY_BASE_URL.`,
      502,
    );
  }
  return new AssistantError("Deploy.com AI could not generate a response right now. Please try again shortly.", 502);
}

function combineSignals(externalSignal, timeoutMs) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([externalSignal, timeoutSignal]);
  }
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  externalSignal.addEventListener("abort", onAbort, { once: true });
  timeoutSignal.addEventListener("abort", onAbort, { once: true });
  return controller.signal;
}

export async function openDeployStream({
  apiKey,
  baseUrl = "",
  model,
  registry,
  user,
  question,
  history = [],
  tenant = null,
  todayIso = new Date().toISOString().slice(0, 10),
  signal = null,
  fetchImpl = globalThis.fetch,
}) {
  const { cleanKey, chosenModel, chatUrl, body } = prepareDeployPayload({
    apiKey,
    baseUrl,
    model,
    registry,
    user,
    question,
    history,
    tenant,
    todayIso,
    stream: true,
  });

  let res;
  try {
    res = await fetchImpl(chatUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cleanKey}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body,
      signal: combineSignals(signal, REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      throw new AssistantError("Deploy.com AI took too long to respond. Please try again.", 504);
    }
    throw new AssistantError("Could not reach Deploy.com AI service. Please check server connectivity and try again.", 504);
  }

  if (!res.ok) {
    const rawText = await res.text().catch(() => "");
    throw mapDeployHttpError(res.status, rawText, chosenModel);
  }

  if (!res.body) {
    throw new AssistantError("Deploy.com AI returned an empty stream.", 502);
  }

  return { response: res, model: chosenModel };
}

export async function streamDeployEvents(response, chosenModel, roleLabel, onEvent) {
  let usedModel = chosenModel;
  let emittedAny = false;
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  let buffer = "";

  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line || line.startsWith(":") || !line.startsWith("data:")) return false;
    const dataStr = line.slice(5).trim();
    if (!dataStr) return false;
    if (dataStr === "[DONE]") return true;

    let chunk;
    try {
      chunk = JSON.parse(dataStr);
    } catch {
      return false;
    }
    if (chunk?.error) {
      const msg = typeof chunk.error === "object" ? String(chunk.error.message || "") : String(chunk.error);
      console.warn(`Deploy.com mid-stream error for model ${chosenModel}: ${msg.slice(0, 200)}`);
      onEvent({ type: "error", error: "Deploy.com AI stopped unexpectedly. Please try again." });
      return "error";
    }
    if (chunk?.model) usedModel = String(chunk.model);
    const content = chunk?.choices?.[0]?.delta?.content;
    if (typeof content === "string" && content.length > 0) {
      emittedAny = true;
      onEvent({ type: "delta", content });
    }
    return false;
  };

  try {
    onEvent({ type: "start", model: usedModel, role: roleLabel });
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIdx;
      while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        const status = processLine(line);
        if (status === "error") return;
        if (status === true) {
          if (!emittedAny) {
            onEvent({
              type: "error",
              error: "Deploy.com AI returned an empty response. Please try rephrasing your question.",
            });
            return;
          }
          onEvent({ type: "done", model: usedModel, role: roleLabel });
          return;
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const status = processLine(buffer);
      if (status === "error") return;
    }
    if (!emittedAny) {
      onEvent({
        type: "error",
        error: "Deploy.com AI returned an empty response. Please try rephrasing your question.",
      });
      return;
    }
    onEvent({ type: "done", model: usedModel, role: roleLabel });
  } catch (err) {
    if (err?.name === "AbortError") return;
    if (err?.name === "TimeoutError") {
      onEvent({ type: "error", error: "Deploy.com AI stream timed out. Please try again." });
      return;
    }
    console.warn("Deploy.com stream read error:", err?.message || err);
    onEvent({ type: "error", error: "Connection interrupted while streaming from Deploy.com AI." });
  } finally {
    try {
      await reader.cancel();
    } catch {

    }
  }
}

export async function askDeploy({
  apiKey,
  baseUrl = "",
  model,
  registry,
  user,
  question,
  history = [],
  tenant = null,
  todayIso = new Date().toISOString().slice(0, 10),
  fetchImpl = globalThis.fetch,
}) {
  const { cleanKey, chosenModel, chatUrl, body } = prepareDeployPayload({
    apiKey,
    baseUrl,
    model,
    registry,
    user,
    question,
    history,
    tenant,
    todayIso,
    stream: false,
  });

  let res;
  try {
    res = await fetchImpl(chatUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cleanKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      throw new AssistantError("Deploy.com AI took too long to respond. Please try again.", 504);
    }
    throw new AssistantError("Could not reach Deploy.com AI service. Please check server connectivity and try again.", 504);
  }

  const rawText = await res.text();
  if (!res.ok) {
    throw mapDeployHttpError(res.status, rawText, chosenModel);
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new AssistantError("Received an unexpected response format from Deploy.com AI.", 502);
  }
  const reply = String(data?.choices?.[0]?.message?.content || "").trim();
  if (!reply) {
    throw new AssistantError("Deploy.com AI returned an empty response. Please try rephrasing your question.", 502);
  }

  return {
    reply,
    model: String(data?.model || chosenModel),
    role: user.roleLabel,
  };
}
