#!/usr/bin/env node
const fs = require("fs");
const path = require("path");

// Domain boundaries - what each domain owns
const DOMAINS = {
  proposals: {
    router: "routers/proposals.ts",
    storage: "storage/proposals.ts",
    utils: ["proposal-state-machine.ts", "proposal-structuring.ts", "amendment-processor.ts"]
  },
  amendments: {
    router: "routers/amendments.ts",
    storage: "storage/amendments.ts",
    utils: ["amendment-merger.ts", "amendment-similarity.ts"]
  },
  sortition: {
    router: "routers/sortition.ts",
    storage: "storage/sortition.ts",
    utils: ["sortition.ts", "sortition-timeout.ts"]
  },
  voting: {
    router: null,
    storage: "storage/voting.ts",
    utils: []
  },
  debate: {
    router: "routers/debate.ts",
    storage: "storage/debate.ts",
    utils: ["debate.ts"]
  },
  communities: {
    router: "routers/communities.ts",
    storage: "storage/communities.ts",
    utils: ["community-manager.ts"]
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
  "job-queue.ts", "job-handlers.ts", "llm-validation.ts", "osm-seed.ts",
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
  
  const routerPath = path.join(__dirname, "..", "server", config.router);
  if (!fs.existsSync(routerPath)) continue;
  
  const violations = checkImports(routerPath, domain);
  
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

// server/auth.ts registers the sign-in and account routes. It keeps the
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
// server/utils is for domain logic that is not a query, yet these files still
// import the database client. They are listed so the list can only shrink: a
// new one fails the check, and so does a listed file that no longer does it.
const UTILS_WITH_DIRECT_DB = [
  "admin-action-logger.ts", "admin-audit.ts", "ai-merger.ts", "amendment-merger.ts",
  "amendment-processor.ts", "author-labels.ts", "blind-sig-vault.ts", "chain-anchor.ts",
  "community-manager.ts", "community-visibility.ts", "conference-notify.ts", "constitution-ai.ts",
  "constitution.ts", "database-guard.ts", "debate.ts", "discord.ts", "email-service.ts",
  "job-handlers.ts", "job-queue.ts", "media-scripts.ts", "member-removal.ts", "notifications.ts",
  "option-collection.ts", "osm-seed.ts", "panel-vault.ts", "panel.ts", "proposal-state-machine.ts",
  "push-client.ts", "sortition-timeout.ts", "sortition.ts", "survey-engine.ts", "survey-module.ts",
  "survey-results.ts", "sweep-claim.ts", "vote-chain.ts",
];
const utilsDir = path.join(__dirname, "..", "server", "utils");
const utilFiles = fs.readdirSync(utilsDir).filter((f) => f.endsWith(".ts"));
const utilReachesDb = (file) => /from\s+['"]\.\.\/db['"]|import\(\s*['"]\.\.\/db['"]\s*\)/.test(fs.readFileSync(path.join(utilsDir, file), "utf8"));
for (const f of utilFiles.filter((f) => utilReachesDb(f) && !UTILS_WITH_DIRECT_DB.includes(f))) {
  console.log("\n❌ utils/" + f + " imports the database client; put the query in a storage module");
  totalViolations += 1;
}
for (const f of UTILS_WITH_DIRECT_DB.filter((f) => !utilFiles.includes(f) || !utilReachesDb(f))) {
  console.log("\n❌ utils/" + f + " no longer imports the database client; remove it from UTILS_WITH_DIRECT_DB");
  totalViolations += 1;
}
console.log(UTILS_WITH_DIRECT_DB.length + " of " + utilFiles.length + " utilities still query the database directly (allowed list, may only shrink)");

console.log("\n" + (totalViolations === 0 ? "✓ All domains pass boundary checks" : "❌ " + totalViolations + " violations found"));
process.exit(totalViolations > 0 ? 1 : 0);
