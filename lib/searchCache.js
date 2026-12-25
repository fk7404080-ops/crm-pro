import { redis } from "./redis.js";
import { scopedSearch } from "./viewHelpers.js";

/** Redis holds matching ids only; records are re-read from the workspace so permissions stay current. */
export async function cachedSearch(req, tenant, q) {
  const { user } = req;
  const store = req.app.locals.stateStore;
  const local = `${store?.version ?? ""}:${user.id}:${user.role}:${q.toLowerCase()}`;
  if (!store || !redis()) {
    let results = tenant.searchCache.get(local);
    if (!results) tenant.searchCache.put(local, (results = scopedSearch(tenant, user, q)));
    return results;
  }
  // The data version is part of the key, so any saved change invalidates every cached search.
  const key = `crm:search:${store.version}:${tenant.business.id}:${local}`;
  const repos = {
    leads: tenant.workspace.pipeline, contacts: tenant.workspace.contacts, notes: tenant.workspace.notes,
    invoices: tenant.workspace.invoices, followups: tenant.workspace.followups, employees: tenant.crm.users,
  };
  const hit = await redis().get(key);
  if (hit) {
    return Object.fromEntries(Object.entries(JSON.parse(hit)).map(([name, ids]) => [name, ids.map((id) => repos[name].get(id)).filter(Boolean)]));
  }
  const results = scopedSearch(tenant, user, q);
  const ids = Object.fromEntries(Object.entries(results).map(([name, items]) => [name, items.map((i) => i.id)]));
  await redis().set(key, JSON.stringify(ids), "EX", 60);
  return results;
}
