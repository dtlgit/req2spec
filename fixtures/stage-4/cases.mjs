const hash = `sha256:${"a".repeat(64)}`;
const locations = { sign_date: 2, token: 3, status_query: 4, prize_name: 6, points: 7, items: 8, id: 8, status: 9, note: 10, userId: 11 };
export function field(side, name, overrides = {}) {
  const loc = `L${locations[name] ?? 7}`;
  const usage = { screen: "rewards", component: "demo/rewards.vue", loc, role: overrides.role ?? "display" };
  return {
    name, type: "string", required: true, nullable: false, enum: [], desc: `Documented ${name}`,
    role: usage.role, usedAt: side === "frontend" ? ["rewards#panel"] : [],
    source: side === "frontend" ? "demo-binding" : "api-doc",
    evidence: side === "frontend" ? { type: "demo", file: usage.component, loc } :
      { type: "api-doc", document: "synthetic-stage-4.openapi.json", loc: `#/properties/${name}` },
    confidence: 1, ...(side === "frontend" ? { extensions: { "x-usage": [usage] } } : {}), ...overrides,
  };
}
export function contract(side, request = [], response = []) {
  const usage = { screen: "rewards", component: "demo/rewards.vue", loc: "L2-11", role: "display" };
  return {
    contractVersion: "0.1",
    meta: { project: "synthetic-stage-4", side, generatedAt: "2026-11-04T09:00:00+08:00",
      ...(side === "frontend" ? { prdHash: hash, demoHash: hash } : { apiDocHash: hash }) },
    conventions: { namingStyle: "preserve", envelope: {}, pagination: {}, auth: "none", timeFormat: "unspecified" },
    endpoints: [{ id: "EP-001", name: "Rewards", scene: "rewards", method: "POST", path: "/rewards",
      pathConfidence: 1, usage: side === "frontend" ? [usage] : [],
      evidence: [side === "frontend" ? { type: "demo", file: usage.component, loc: "L2" } :
        { type: "api-doc", document: "synthetic-stage-4.openapi.json", loc: "#/paths/~1rewards/post" }],
      request: { fields: request }, response: { fields: response, envelope: false },
      states: ["success"], frontendAssumptions: [], openQuestions: [] }],
    openQuestions: [],
  };
}
export function scenarios() {
  const f = (name, options) => field("frontend", name, options);
  const b = (name, options) => field("backend", name, options);
  const mixed = {
    frontend: contract("frontend", [
      f("sign_date", { role: "submit", location: "body" }),
      f("token", { role: "submit", required: false, location: "body" }),
      f("status_query", { role: "filter", location: "query" }),
    ], [
      f("prize_name"), f("points", { type: "int" }),
      f("items", { type: "array", items: f("$item", { type: "object", children: [f("id", { type: "int" })] }) }),
      f("status", { enum: ["new", "done"] }), f("note", { nullable: true }), f("userId"),
    ]),
    backend: contract("backend", [b("token", { role: "submit", location: "body" })], [
      b("points"), b("items", { type: "object", children: [b("id", { type: "int" })] }),
      b("status", { enum: ["new"] }), b("note"), b("user_id", { desc: "Documented userId" }), b("audit_id"),
    ]),
    expectedConfirmedP0: [
      "MISSING_IN_BACKEND:request:body:sign_date:fieldPath",
      "MISSING_IN_BACKEND:response:prize_name:fieldPath",
      "TYPE_MISMATCH:response:points:type",
      "NESTING_MISMATCH:response:items:type",
      "NESTING_MISMATCH:response:items[].id:fieldPath",
      "REQUIRED_MISMATCH:request:body:token:required",
    ],
  };
  return {
    mixed,
    aligned: { frontend: contract("frontend", [], [f("points", { type: "int" })]),
      backend: contract("backend", [], [b("points", { type: "int" })]), expectedConfirmedP0: [] },
    review: { frontend: contract("frontend", [], [f("points", { type: "int", confidence: 0.6 })]),
      backend: contract("backend", [], [b("points")]), expectedConfirmedP0: [] },
    semantic: { frontend: contract("frontend", [], [f("prize_name")]),
      backend: contract("backend", [], [b("reward_label")]), expectedConfirmedP0: ["MISSING_IN_BACKEND:response:prize_name:fieldPath"],
      embeddings: { model: "synthetic-vector-fixture", threshold: 0.9, margin: 0.05,
        frontend: [{ endpoint: { method: "POST", path: "/rewards" }, direction: "response", fieldPath: "prize_name", vector: [1, 0] }],
        backend: [{ endpoint: { method: "POST", path: "/rewards" }, direction: "response", fieldPath: "reward_label", vector: [1, 0] }] } },
  };
}
