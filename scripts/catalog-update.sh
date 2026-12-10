#!/bin/zsh
# Full catalogue update: crawl the shop, build what is new or changed, check the models, publish, and
# deploy to Vercel when the try-on catalogue changed. Run by generator/photo/watch.py on a catalogue
# change (or by hand). Where the result goes: see EWT_DEPLOY_CMD / EWT_DEPLOY below.
set -u
cd "${0:A:h}/.."
mkdir -p assets-src/sync
LOG="assets-src/sync/update-$(date +%Y%m%d-%H%M).log"
PY=generator/.venv/bin/python
products_hash() { [ -f public/sku/catalog.json ] && $PY -c "import json,hashlib;print(hashlib.sha1(json.dumps(json.load(open('public/sku/catalog.json'))['products'],sort_keys=True).encode()).hexdigest())" || echo none; }

before=$(products_hash)
echo "$(date '+%F %T') update started" >> "$LOG"
# sync.py serialises itself with a lock file, so this waits for any rebuild that is running
$PY generator/photo/sync.py --single --limit 6000 --models-url "${EWT_MODELS_URL:-/sku/}" >> "$LOG" 2>&1 || { echo "$(date '+%F %T') sync failed" >> "$LOG"; exit 1; }
after=$(products_hash)

if [ "$before" = "$after" ]; then
  echo "$(date '+%F %T') try-on catalogue unchanged, no deploy" >> "$LOG"
  exit 0
fi
# Publishing the result: EWT_DEPLOY_CMD runs any command of yours (rsync to the shop's server, an upload
# to object storage), EWT_DEPLOY=vercel deploys this repo's demo site to Vercel, nothing set: files stay
# in public/sku for you to copy.
if [ -n "${EWT_DEPLOY_CMD:-}" ]; then
  echo "$(date '+%F %T') catalogue changed, running EWT_DEPLOY_CMD" >> "$LOG"
  zsh -c "$EWT_DEPLOY_CMD" >> "$LOG" 2>&1 || { echo "$(date '+%F %T') deploy failed" >> "$LOG"; exit 1; }
  echo "$(date '+%F %T') deployed" >> "$LOG"
  exit 0
fi
if [ "${EWT_DEPLOY:-0}" != "vercel" ]; then
  echo "$(date '+%F %T') catalogue changed, no deploy configured (EWT_DEPLOY_CMD / EWT_DEPLOY=vercel)" >> "$LOG"
  exit 0
fi
echo "$(date '+%F %T') catalogue changed, deploying" >> "$LOG"
npx vercel build --prod >> "$LOG" 2>&1 || { echo "$(date '+%F %T') vercel build failed" >> "$LOG"; exit 1; }
# the first upload of a large output sometimes fails ("Not authorized", connection resets): retry once
npx vercel deploy --prebuilt --prod --archive=tgz >> "$LOG" 2>&1 \
  || { sleep 60; npx vercel deploy --prebuilt --prod --archive=tgz >> "$LOG" 2>&1; } \
  || { echo "$(date '+%F %T') deploy failed" >> "$LOG"; exit 1; }
echo "$(date '+%F %T') deployed" >> "$LOG"
