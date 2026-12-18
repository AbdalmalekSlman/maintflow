#!/usr/bin/env bash
set -euo pipefail
umask 077

ref=${MAINTFLOW_BACKUP_PROJECT_REF:?Set the authorized Supabase project reference}
scratch=${MAINTFLOW_BACKUP_SCRATCH:?Set the private directory on an encrypted volume}
recipients=${MAINTFLOW_BACKUP_RECIPIENTS:?Set the age public recipients file}
remote=${MAINTFLOW_BACKUP_REMOTE:?Set the rclone offsite destination}
history=${MAINTFLOW_BACKUP_HISTORY:?Set migration journal state to present or absent}

if [[ ! $ref =~ ^[a-z0-9]{20}$ || ! -d $scratch || ! -s $recipients || $remote != *:* || $remote == -* ]]; then
  printf 'Invalid MaintFlow backup configuration\n' >&2
  exit 2
fi
if [[ $history != present && $history != absent ]]; then
  printf 'Invalid migration journal state\n' >&2
  exit 2
fi
if [[ $ref == tkofnsyqywhixuotbiet && $history != present ]]; then
  printf 'The MaintFlow production backup must include the migration journal\n' >&2
  exit 2
fi

for program in supabase age rclone tar sha256sum flock grep; do
  command -v "$program" >/dev/null
done

target_db=$ref
if [[ $ref == tkofnsyqywhixuotbiet ]]; then
  pooler=${MAINTFLOW_BACKUP_POOLER_HOST:?Set the production Session Pooler host from the Supabase Dashboard}
  if [[ ! $pooler =~ ^[a-z0-9-]+(\.[a-z0-9-]+)?\.pooler\.supabase\.com$ ]]; then
    printf 'Invalid production Session Pooler host\n' >&2
    exit 2
  fi
  command -v psql >/dev/null
  unset PGSERVICE PGSERVICEFILE PGHOSTADDR PGOPTIONS
  if [[ ! -r ${PGSSLROOTCERT:-} || ! -f ${PGSSLROOTCERT:-} ]]; then
    printf 'Set PGSSLROOTCERT to the Supabase CA downloaded from production Database Settings\n' >&2
    exit 2
  fi
  export PGSSLROOTCERT
  # Password resolution uses the injected PGPASSWORD or a protected pgpass file.
  # The URI contains no password and cannot fall back to a different project.
  target_db="postgresql://postgres.$ref@$pooler:5432/postgres?sslmode=verify-full&connect_timeout=10"
fi

exec 9>"$scratch/.maintflow-$ref.lock"
flock --nonblock 9
job=$(mktemp -d -- "$scratch/maintflow-$ref.XXXXXXXX")
trap 'rm -rf -- "$job"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

stamp=$(date -u +%Y%m%dT%H%M%SZ)
archive="maintflow-$ref-$stamp.tar.gz.age"

files=(roles.sql schema.sql data.sql backup-inventory.txt)
storage_excludes=()
if [[ $ref == tkofnsyqywhixuotbiet ]]; then
  script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
  verify_source() {
    psql -X -w -A -t -q -P pager=off -d "$target_db" -v ON_ERROR_STOP=1 \
      -f "$script_directory/backup-verification.sql"
  }
  verify_source > "$job/source-verification.json"
  if ! grep -Eq '"postgres_major":[[:space:]]*17[,}]' "$job/source-verification.json"; then
    printf 'Production backup requires PostgreSQL 17\n' >&2
    exit 1
  fi
  if [[ ${MAINTFLOW_BACKUP_PHOTOS:-0} == 1 ]]; then
    # The caller quiesces photo writes and supplies the Storage key on descriptor 8.
    # Recreate storage.objects through the Storage API, not a direct database import.
    photo_inventory() {
      psql -X -w -A -t -q -P pager=off -d "$target_db" -v ON_ERROR_STOP=1 \
        -f "$script_directory/work-order-photo-inventory.sql"
    }
    photo_inventory > "$job/photo-inventory.json"
    if ! python3 -c 'import json,sys; sys.exit(json.load(sys.stdin).get("writes_enabled") is not False)' < "$job/photo-inventory.json"; then
      printf 'Pause work order photo writes before taking a photo-inclusive backup\n' >&2
      exit 1
    fi
    python3 "$script_directory/work-order-photo-backup.py" export "$job/photo-inventory.json" \
      "$job/photos" --endpoint "https://$ref.supabase.co" <&8
    files+=(photo-inventory.json photos)
    storage_excludes=(--exclude storage.objects)
  elif ! grep -Eq '"storage_objects":[[:space:]]*0[,}]' "$job/source-verification.json"; then
    printf 'Production backup requires separate handling of Storage objects\n' >&2
    exit 1
  fi
  files+=(source-verification.json)
fi

# Use an explicit reference for every export, even if this host is linked elsewhere.
supabase db dump --remote="$target_db" --file "$job/roles.sql" --role-only
supabase db dump --remote="$target_db" --file "$job/schema.sql"
supabase db dump --remote="$target_db" --file "$job/data.sql" --data-only --use-copy \
  --exclude storage.buckets_vectors --exclude storage.vector_indexes "${storage_excludes[@]}"
if [[ $history == present ]]; then
  supabase db dump --remote="$target_db" --file "$job/history_schema.sql" --schema supabase_migrations
  supabase db dump --remote="$target_db" --file "$job/history_data.sql" --schema supabase_migrations --data-only --use-copy
  files+=(history_schema.sql history_data.sql)
fi
if [[ $ref == tkofnsyqywhixuotbiet ]]; then
  verify_source > "$job/source-after-export.json"
  if ! cmp -s "$job/source-verification.json" "$job/source-after-export.json"; then
    printf 'Production row counts, security schema, or migration versions changed during export. No archive uploaded.\n' >&2
    exit 1
  fi
  if [[ ${MAINTFLOW_BACKUP_PHOTOS:-0} == 1 ]]; then
    photo_inventory > "$job/photo-inventory-after.json"
    if ! cmp -s "$job/photo-inventory.json" "$job/photo-inventory-after.json"; then
      printf 'Photo inventory changed during export. No archive uploaded.\n' >&2
      exit 1
    fi
  fi
fi
printf 'project_ref=%s\nsnapshot_utc=%s\nmigration_journal=%s\n' "$ref" "$stamp" "$history" > "$job/backup-inventory.txt"
for file in "${files[@]}"; do
  if [[ $file == photos ]]; then test -d "$job/$file"; else test -s "$job/$file"; fi
done
for table in users identities; do
  if ! grep -Eq "^COPY \"?auth\"?\.\"?$table\"? \(" "$job/data.sql"; then
    printf 'Backup is missing managed Auth COPY data for %s\n' "$table" >&2
    exit 1
  fi
done

tar -C "$job" -czf - "${files[@]}" |
  age --recipients-file "$recipients" --output "$job/$archive"
(cd "$job" && sha256sum "$archive" > "$archive.sha256")

target="${remote%/}/$archive"
rclone copyto --immutable "$job/$archive" "$target"
read -r local_digest _ < "$job/$archive.sha256"
remote_digest=$(rclone cat "$target" | sha256sum)
if [[ ${remote_digest%% *} != "$local_digest" ]]; then
  printf 'Offsite backup checksum mismatch for project %s\n' "$ref" >&2
  exit 1
fi
# The checksum file is also the completion record. Upload it only after verification.
rclone copyto --immutable "$job/$archive.sha256" "$target.sha256"
if [[ $(rclone cat "$target.sha256") != "$(<"$job/$archive.sha256")" ]]; then
  printf 'Offsite completion record mismatch for project %s\n' "$ref" >&2
  exit 1
fi
printf 'Verified offsite MaintFlow backup for project %s at %s\n' "$ref" "$stamp"
