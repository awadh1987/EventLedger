#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${EVENTLEDGER_ENV_FILE:-/opt/eventledger/app/.env}"
BACKUP_DIR="${EVENTLEDGER_BACKUP_DIR:-/opt/eventledger/backups}"
MEDIA_DIR="${EVENTLEDGER_MEDIA_DIR:-/opt/eventledger/media}"
STORAGE_DIR="${EVENTLEDGER_STORAGE_DIR:-/opt/eventledger/storage}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
MEDIA_RETENTION_DAYS="${MEDIA_BACKUP_RETENTION_DAYS:-7}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing env file: $ENV_FILE" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

set -a
# shellcheck source=/dev/null
source "$ENV_FILE"
set +a

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL is not set in $ENV_FILE" >&2
  exit 1
fi

# AUD-OPS-005: Parse DATABASE_URL into libpq environment vars so credentials never appear in argv / /proc/<pid>/cmdline.
eval "$(python3 - <<'PY'
import os, shlex, urllib.parse
raw = os.environ["DATABASE_URL"].replace("postgresql+asyncpg://", "postgresql://", 1)
p = urllib.parse.urlsplit(raw)
vals = {
    "PGHOST": p.hostname or "127.0.0.1",
    "PGPORT": str(p.port or 5432),
    "PGUSER": urllib.parse.unquote(p.username or ""),
    "PGPASSWORD": urllib.parse.unquote(p.password or ""),
    "PGDATABASE": (p.path or "/").lstrip("/"),
}
for k, v in vals.items():
    print(f"export {k}={shlex.quote(v)}")
PY
)"

TS="$(date -u +%Y%m%dT%H%M%SZ)"
TMP_DB_FILE="$BACKUP_DIR/.eventledger_prod_${TS}.sql.gz.tmp"
OUT_DB_FILE="$BACKUP_DIR/eventledger_prod_${TS}.sql.gz"

pg_dump --no-owner --no-privileges --clean --if-exists | gzip -9 > "$TMP_DB_FILE"
unset PGPASSWORD
if [[ ! -s "$TMP_DB_FILE" ]]; then
  rm -f "$TMP_DB_FILE"
  echo "pg_dump produced an empty archive" >&2
  exit 1
fi
gzip -t "$TMP_DB_FILE"
mv "$TMP_DB_FILE" "$OUT_DB_FILE"
chmod 640 "$OUT_DB_FILE"

# Retain at least the latest backup archive even if all files exceed RETENTION_DAYS
LATEST_DB="$(ls -1t "$BACKUP_DIR"/eventledger_prod_*.sql.gz 2>/dev/null | head -n 1 || true)"
while IFS= read -r f; do
  [[ -z "$f" || "$f" == "$LATEST_DB" ]] && continue
  rm -f "$f"
done < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'eventledger_prod_*.sql.gz' -mtime +"$RETENTION_DAYS")

TMP_MEDIA_FILE="$BACKUP_DIR/.eventledger_media_storage_${TS}.tar.gz.tmp"
OUT_MEDIA_FILE="$BACKUP_DIR/eventledger_media_storage_${TS}.tar.gz"

TAR_ARGS=()
[[ -d "$MEDIA_DIR" ]] && TAR_ARGS+=(-C "$(dirname "$MEDIA_DIR")" "$(basename "$MEDIA_DIR")")
[[ -d "$STORAGE_DIR" ]] && TAR_ARGS+=(-C "$(dirname "$STORAGE_DIR")" "$(basename "$STORAGE_DIR")")

if [[ ${#TAR_ARGS[@]} -gt 0 ]]; then
  tar --warning=no-file-changed \
      --exclude='storage/celerybeat-schedule*' \
      --exclude='*.env*' \
      --exclude='*.key' \
      --exclude='*.jks' \
      -czf "$TMP_MEDIA_FILE" "${TAR_ARGS[@]}"
  if [[ ! -s "$TMP_MEDIA_FILE" ]]; then
    rm -f "$TMP_MEDIA_FILE"
    echo "media/storage tar produced an empty archive" >&2
    exit 1
  fi
  gzip -t "$TMP_MEDIA_FILE"
  mv "$TMP_MEDIA_FILE" "$OUT_MEDIA_FILE"
  chmod 640 "$OUT_MEDIA_FILE"
  LATEST_MEDIA="$(ls -1t "$BACKUP_DIR"/eventledger_media_storage_*.tar.gz 2>/dev/null | head -n 1 || true)"
  while IFS= read -r f; do
    [[ -z "$f" || "$f" == "$LATEST_MEDIA" ]] && continue
    rm -f "$f"
  done < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'eventledger_media_storage_*.tar.gz' -mtime +"$MEDIA_RETENTION_DAYS")
else
  OUT_MEDIA_FILE=""
fi

# Optional off-host replication hook (configure in .env during cutover):
# BACKUP_OFFSITE_RCLONE_REMOTE="s3-crypt:eventledger-backups"
if [[ -n "${BACKUP_OFFSITE_RCLONE_REMOTE:-}" ]] && command -v rclone >/dev/null 2>&1; then
  rclone copy "$OUT_DB_FILE" "$BACKUP_OFFSITE_RCLONE_REMOTE"
  [[ -n "$OUT_MEDIA_FILE" ]] && rclone copy "$OUT_MEDIA_FILE" "$BACKUP_OFFSITE_RCLONE_REMOTE"
fi

python3 - "$TS" "$OUT_DB_FILE" "$OUT_MEDIA_FILE" "$MEDIA_DIR" "$STORAGE_DIR" "$BACKUP_DIR/latest_backup_manifest.json" <<'PY'
import hashlib, json, os, sys
from pathlib import Path

ts, db_path, media_tar_path, media_dir, storage_dir, manifest_path = sys.argv[1:7]

def sha256_file(p: str) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()

tenant_media_dirs = sorted(
    d.name for d in Path(media_dir).iterdir() if d.is_dir()
) if Path(media_dir).is_dir() else []

receipts_dir = Path(storage_dir) / "receipts"
receipts_count = sum(1 for f in receipts_dir.iterdir() if f.is_file()) if receipts_dir.is_dir() else 0

manifest = {
    "timestamp_utc": ts,
    "db_archive": db_path,
    "db_bytes": os.path.getsize(db_path),
    "db_sha256": sha256_file(db_path),
    "media_storage_archive": media_tar_path or None,
    "media_storage_bytes": os.path.getsize(media_tar_path) if media_tar_path and os.path.exists(media_tar_path) else 0,
    "media_storage_sha256": sha256_file(media_tar_path) if media_tar_path and os.path.exists(media_tar_path) else None,
    "tenant_media_dirs": tenant_media_dirs,
    "storage_receipts_count": receipts_count,
}
tmp_manifest = f"{manifest_path}.tmp"
with open(tmp_manifest, "w", encoding="utf-8") as fh:
    json.dump(manifest, fh, indent=2)
os.replace(tmp_manifest, manifest_path)
os.chmod(manifest_path, 0o640)
PY

echo "BACKUP_OK: $OUT_DB_FILE"
if [[ -n "$OUT_MEDIA_FILE" ]]; then
  echo "MEDIA_BACKUP_OK: $OUT_MEDIA_FILE"
fi
