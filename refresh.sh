#!/bin/bash
# Auto-refresh script — runs analyzer + rebuilds viewer
# Triggered by cron or manually

set -e
cd /opt/ai-doc-generator

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Starting refresh..."

# Re-analyze Angular source
npm run analyze:sync

# Rebuild the static viewer
npm run build:viewer

echo "[$(date '+%Y-%m-%d %H:%M:%S')] ✅ Done. Docker serves updated dist/ automatically."
