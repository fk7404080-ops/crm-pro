// Waits for Render to deploy a commit, probes it, and rolls back to the previous deploy if it is unhealthy.
const { RENDER_API_KEY, RENDER_SERVICE_ID, APP_URL, COMMIT_SHA } = process.env;
if (![RENDER_API_KEY, RENDER_SERVICE_ID, APP_URL, COMMIT_SHA].every(Boolean)) throw new Error("Missing environment variables.");

const api = async (path, options = {}) => {
  const res = await fetch(`https://api.render.com/v1/services/${RENDER_SERVICE_ID}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${RENDER_API_KEY}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Render API ${res.status} on ${path}`);
  return res.json();
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const probe = async () => {
  try {
    const health = await fetch(new URL("/healthz", APP_URL), { signal: AbortSignal.timeout(20_000) });
    const login = await fetch(new URL("/login", APP_URL), { signal: AbortSignal.timeout(20_000) });
    return health.ok && login.ok;
  } catch {
    return false;
  }
};

let deploys, current;
for (let i = 0; i < 90; i += 1) {
  deploys = (await api("/deploys?limit=20")).map((row) => row.deploy);
  current = deploys.find((d) => d.commit?.id === COMMIT_SHA);
  if (current && ["live", "build_failed", "update_failed", "canceled", "pre_deploy_failed"].includes(current.status)) break;
  await sleep(10_000);
}
if (current?.status !== "live") {
  // A deploy that never went live leaves the previous version serving, so there is nothing to undo.
  console.error(`Deploy did not go live (status: ${current?.status || "not found"}).`);
  process.exit(1);
}
for (let attempt = 1; attempt <= 5; attempt += 1) {
  if (await probe()) {
    console.log("Deploy is healthy.");
    process.exit(0);
  }
  await sleep(15_000);
}
const previous = deploys.slice(deploys.indexOf(current) + 1).find((d) => d.status === "deactivated");
if (!previous) throw new Error("Deploy is unhealthy and there is no earlier deploy to roll back to.");
await api("/rollback", { method: "POST", body: JSON.stringify({ deployId: previous.id }) });
console.error(`Unhealthy deploy rolled back to ${previous.id}. Turn off auto-deploy until it is fixed.`);
process.exit(1);
