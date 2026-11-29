#!/usr/bin/env node
const fs = require("fs");
const path = require("path");

// Domain boundaries - what each domain owns
const DOMAINS = {
  proposals: {
    router: ["routers/proposals.ts", "routers/proposal-lifecycle.ts", "routers/proposal-voting.ts", "routers/proposal-sortition.ts"],
    storage: "storage/proposals.ts",
    utils: ["proposal-state-machine.ts", "proposal-structuring.ts", "amendment-processor.ts"]
  },
  amendments: {
    router: "routers/amendments.ts",
    storage: "storage/amendments.ts",
    utils: [ "amendment-similarity.ts"]
  },
  sortition: {
    router: "routers/sortition.ts",
    storage: "storage/sortition.ts",
    utils: ["sortition.ts", "sortition-timeout.ts"]
  },
  debate: {
    router: "routers/debate.ts",
    storage: "storage/debate.ts",
    utils: ["debate.ts"]
  },
  communities: {
    router: ["routers/communities.ts", "routers/community-members.ts", "routers/community-removals.ts"],
    storage: "storage/communities.ts",
    utils: []
  },
  users: {
    router: "routers/users.ts",
    storage: "storage/users.ts",
    utils: ["location-validator.ts", "geo-region-detector.ts", "reverse-geocoding.ts"]
  },
  notifications: {
    router: "routers/notifications.ts",
    storage: "storage/notifications.ts",
    utils: ["notifications.ts"]
  },
  analytics: {
    router: "routers/analytics.ts",
    storage: null,
    utils: ["democracy-score.ts"]
  },
  platform: {
    router: "routers/platform.ts",
    storage: "storage/platform.ts",
    utils: []
  },
  admin: {
    router: "routers/admin.ts",
    storage: null,
    utils: ["admin-action-logger.ts"]
  }
};

// Shared infrastructure - allowed for all domains
const SHARED = [
  "auth.ts", "storage.ts", "db.ts", "schema.ts", "types.ts",
  "job-queue.ts", "job-handlers.ts", "llm-validation.ts",
  "storage/types.ts"
];

function getDomainForModule(moduleName) {
  for (const [domain, config] of Object.entries(DOMAINS)) {
    if (config.storage && moduleName.includes(config.storage)) return domain;
    if (config.utils.some(u => moduleName.includes(u))) return domain;
  }
  return null;
}

function checkImports(filePath, domain) {
  const content = fs.readFileSync(filePath, "utf8");
  const imports = content.match(/from\s+['"]([^'"]+)['"]/g) || [];
  const violations = [];
  
  for (const imp of imports) {
    const module = imp.match(/from\s+['"]([^'"]+)['"]/)[1];
    if (!module.startsWith(".")) continue;
    if (SHARED.some(s => module.includes(s))) continue;
    
    const moduleDomain = getDomainForModule(module);
    if (moduleDomain && moduleDomain !== domain) {
      violations.push({ import: module, fromDomain: moduleDomain, toDomain: domain });
    }
  }
  
  return violations;
}

let totalViolations = 0;

for (const [domain, config] of Object.entries(DOMAINS)) {
  if (!config.router) continue;

  // A domain's routes may be spread over several files.
  const violations = [];
  for (const file of [].concat(config.router)) {
    const routerPath = path.join(__dirname, "..", "server", file);
    if (!fs.existsSync(routerPath)) {
      console.log("\n❌ " + domain + ": " + file + " is listed but does not exist");
      totalViolations += 1;
      continue;
    }
    violations.push(...checkImports(routerPath, domain));
  }

  if (violations.length > 0) {
    console.log("\n❌ " + domain + " router has " + violations.length + " cross-domain violations:");
    for (const v of violations) {
      console.log("   - imports from " + v.fromDomain + " domain: " + v.import);
    }
    totalViolations += violations.length;
  } else {
    console.log("✓ " + domain + " - clean");
  }
}

// ── Routers and the database ─────────────────────────────────────────────
// A router asks a storage module for data; it does not query the database
// itself. That keeps a domain's queries in one place, where they can be
// indexed, cached or moved. No router is exempt.
const routersDir = path.join(__dirname, "..", "server", "routers");
const routerFiles = fs.readdirSync(routersDir).filter((f) => f.endsWith(".ts"));
const reachesDb = (file) => {
  const src = fs.readFileSync(path.join(routersDir, file), "utf8");
  return /from\s+['"]\.\.\/db['"]/.test(src) || /import\(\s*['"]\.\.\/db['"]\s*\)/.test(src) || /from\s+['"]drizzle-orm['"]/.test(src);
};
const offenders = routerFiles.filter(reachesDb);
for (const f of offenders) {
  console.log("\n❌ routers/" + f + " imports the database client or the query builder; go through a storage module");
  totalViolations += 1;
}
if (offenders.length === 0) console.log("\n✓ none of the " + routerFiles.length + " routers queries the database directly");

// server/auth.ts sets up sessions and sign-in. It keeps the
// connection pool for the session store, and nothing else of the database.
{
  const src = fs.readFileSync(path.join(__dirname, "..", "server", "auth.ts"), "utf8");
  if (/from\s+['"]drizzle-orm['"]/.test(src) || /import\s*\{[^}]*\bdb\b[^}]*\}\s*from\s+['"]\.\/db['"]/.test(src)) {
    console.log("\n❌ auth.ts imports the database client or the query builder; go through a storage module");
    totalViolations += 1;
  } else {
    console.log("✓ auth.ts queries the database only through storage modules");
  }
}

// ── Direction of dependencies ────────────────────────────────────────────
// Routers call utilities and storage; nothing below the HTTP layer may reach
// back up into a router.
for (const dir of ["utils", "storage", "voting", "economy"]) {
  const abs = path.join(__dirname, "..", "server", dir);
  if (!fs.existsSync(abs)) continue;
  for (const f of fs.readdirSync(abs).filter((f) => f.endsWith(".ts"))) {
    if (/['"]\.\.\/routers\//.test(fs.readFileSync(path.join(abs, f), "utf8"))) {
      console.log("\n❌ " + dir + "/" + f + " imports from a router; move the shared code into utils or storage");
      totalViolations += 1;
    }
  }
}

// ── Utilities and the database ───────────────────────────────────────────
// server/utils is domain logic that is not a query. Nothing there imports the
// database client or the query builder; storage modules (and the ballot box
// in server/voting, which owns the ballot tables) do the querying.
{
  const utilsDir = path.join(__dirname, "..", "server", "utils");
  const utilFiles = fs.readdirSync(utilsDir).filter((f) => f.endsWith(".ts"));
  const offenders = utilFiles.filter((f) => {
    const src = fs.readFileSync(path.join(utilsDir, f), "utf8");
    return /from\s+['"]\.\.\/db['"]|import\(\s*['"]\.\.\/db['"]\s*\)|from\s+['"]drizzle-orm['"]/.test(src);
  });
  for (const f of offenders) {
    console.log("\n❌ utils/" + f + " imports the database client or the query builder; put the query in a storage module");
    totalViolations += 1;
  }
  if (offenders.length === 0) console.log("✓ none of the " + utilFiles.length + " utilities queries the database directly");
}

// ── The whole server ─────────────────────────────────────────────────────
// One rule covers everything else: outside server/storage and the ballot box
// in server/voting, no file imports the query builder or the database client.
// The exceptions are named, with the reason each needs a connection.
{
  const ALLOWED = new Map([
    ["db.ts", "creates the connection pools"],
    ["index.ts", "passes the pool to shutdown and to the notification bridge"],
    ["auth.ts", "hands the pool to the session store"],
    ["seed-demo.ts", "a script that fills a demo database, not part of the running server"],
  ]);
  const serverDir = path.join(__dirname, "..", "server");
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(path.join(dir, entry.name)) : entry.name.endsWith(".ts") ? [path.join(dir, entry.name)] : []);
  const offenders = [];
  for (const file of walk(serverDir)) {
    const rel = path.relative(serverDir, file).split(path.sep).join("/");
    if (rel.startsWith("storage/") || rel === "storage.ts" || rel.startsWith("voting/") || ALLOWED.has(rel)) continue;
    const src = fs.readFileSync(file, "utf8");
    const importsDb = /(from\s+|import\(\s*)['"](\.\.?\/)+db['"]/.test(src);
    const importsBuilder = /(from\s+|import\(\s*)['"]drizzle-orm(\/[^'"]*)?['"]/.test(src);
    if (importsDb || importsBuilder) offenders.push(rel);
  }
  for (const rel of offenders) {
    console.log("\n❌ server/" + rel + " reaches the database directly; go through a storage module");
    totalViolations += 1;
  }
  if (offenders.length === 0) console.log("✓ only server/storage and server/voting query the database (" + ALLOWED.size + " named exceptions, each with its reason in the script)");
}

console.log("\n" + (totalViolations === 0 ? "✓ All domains pass boundary checks" : "❌ " + totalViolations + " violations found"));
process.exit(totalViolations > 0 ? 1 : 0);
