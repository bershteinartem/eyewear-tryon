#!/bin/zsh
# Full catalogue update: crawl the shop, build what is new or changed, check the models, publish, and
# deploy to Vercel when the try-on catalogue changed. Run by generator/photo/watch.py on a catalogue
# change (or by hand). EWT_DEPLOY=0 skips the deploy.
set -u
cd "${0:A:h}/.."
mkdir -p assets-src/sync
LOG="assets-src/sync/update-$(date +%Y%m%d-%H%M).log"
PY=generator/.venv/bin/python
products_hash() { [ -f public/sku/catalog.json ] && $PY -c "import json,hashlib;print(hashlib.sha1(json.dumps(json.load(open('public/sku/catalog.json'))['products'],sort_keys=True).encode()).hexdigest())" || echo none; }

before=$(products_hash)
echo "$(date '+%F %T') update started" >> "$LOG"
# sync.py serialises itself with a lock file, so this waits for any rebuild that is running
$PY generator/photo/sync.py --single --limit 6000 >> "$LOG" 2>&1 || { echo "$(date '+%F %T') sync failed" >> "$LOG"; exit 1; }
after=$(products_hash)

if [ "$before" = "$after" ]; then
  echo "$(date '+%F %T') try-on catalogue unchanged, no deploy" >> "$LOG"
  exit 0
fi
if [ "${EWT_DEPLOY:-1}" != "1" ]; then
  echo "$(date '+%F %T') catalogue changed, deploy skipped (EWT_DEPLOY=0)" >> "$LOG"
  exit 0
fi
echo "$(date '+%F %T') catalogue changed, deploying" >> "$LOG"
npx vercel build --prod >> "$LOG" 2>&1 || { echo "$(date '+%F %T') vercel build failed" >> "$LOG"; exit 1; }
# the first upload of a large output sometimes fails ("Not authorized", connection resets): retry once
npx vercel deploy --prebuilt --prod --archive=tgz >> "$LOG" 2>&1 \
  || { sleep 60; npx vercel deploy --prebuilt --prod --archive=tgz >> "$LOG" 2>&1; } \
  || { echo "$(date '+%F %T') deploy failed" >> "$LOG"; exit 1; }
echo "$(date '+%F %T') deployed" >> "$LOG"
