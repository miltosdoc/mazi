#!/bin/sh
set -e

# Create @shared/schema package in node_modules for ESM resolution
mkdir -p /app/node_modules/@shared/schema
cp -r /app/shared/* /app/node_modules/@shared/schema/

echo "Running migrations..."
# A server on a half-built database is worse than no server: stop here.
npx drizzle-kit migrate

echo "Seeding demo data..."
npx tsx server/seed-demo.ts || echo "⚠️  Seed step failed — continuing"

echo "Starting server..."
exec node dist/index.js
