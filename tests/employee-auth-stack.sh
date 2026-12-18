#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
db=maintflow-employee-auth-test-db
auth=maintflow-employee-auth-test-auth
rest=maintflow-employee-auth-test-rest
storage=maintflow-employee-auth-test-storage
label=maintflow.fixture=employee-auth
export GOTRUE_JWT_SECRET=maintflow-local-fixture-jwt-only-2026

case "${1:-start}" in
  stop)
    for name in "$storage" "$rest" "$auth" "$db"; do
      if docker inspect "$name" >/dev/null 2>&1; then
        test "$(docker inspect -f '{{index .Config.Labels "maintflow.fixture"}}' "$name")" = employee-auth
        docker rm -fv "$name" >/dev/null
      fi
    done
    exit ;;
  migrate)
    test "$(docker inspect -f '{{index .Config.Labels "maintflow.fixture"}}' "$db")" = employee-auth
    docker exec -i "$db" psql -Xq -v ON_ERROR_STOP=1 -U postgres < supabase/migrations/20261128141201_employee_contacts.sql
    docker exec "$db" psql -Xq -v ON_ERROR_STOP=1 -U postgres -c "notify pgrst, 'reload schema'"
    exit ;;
  migrate-dispatch)
    test "$(docker inspect -f '{{index .Config.Labels "maintflow.fixture"}}' "$db")" = employee-auth
    docker exec -i "$db" psql -Xq -1 -v ON_ERROR_STOP=1 -U postgres < supabase/migrations/20261128162257_work_order_dispatch_options.sql
    docker exec "$db" psql -Xq -v ON_ERROR_STOP=1 -U postgres -c "notify pgrst, 'reload schema'"
    exit ;;
  migrate-multi)
    test "$(docker inspect -f '{{index .Config.Labels "maintflow.fixture"}}' "$db")" = employee-auth
    docker exec -i "$db" psql -Xq -v ON_ERROR_STOP=1 -U postgres < supabase/migrations/20261129205751_multi_technician_work_orders.sql
    docker exec "$db" psql -Xq -v ON_ERROR_STOP=1 -U postgres -c "notify pgrst, 'reload schema'"
    exit ;;
  migrate-equipment)
    test "$(docker inspect -f '{{index .Config.Labels "maintflow.fixture"}}' "$db")" = employee-auth
    docker exec -i "$db" psql -Xq -v ON_ERROR_STOP=1 -U postgres < supabase/migrations/20261130082000_optional_equipment_names.sql
    docker exec "$db" psql -Xq -v ON_ERROR_STOP=1 -U postgres -c "notify pgrst, 'reload schema'"
    exit ;;
  migrate-photos)
    test "$(docker inspect -f '{{index .Config.Labels "maintflow.fixture"}}' "$db")" = employee-auth
    docker run --pull=never -d --name "$storage" --label "$label" --network "container:$db" \
      -e SERVER_PORT=5000 -e DATABASE_URL='postgresql://supabase_storage_admin@127.0.0.1:5432/postgres?sslmode=disable' \
      -e POSTGREST_URL=http://127.0.0.1:3000 -e PGRST_JWT_SECRET="$GOTRUE_JWT_SECRET" \
      -e ANON_KEY=fixture -e SERVICE_KEY=fixture -e STORAGE_BACKEND=file -e FILE_STORAGE_BACKEND_PATH=/tmp/storage \
      -e TENANT_ID=fixture -e REGION=fixture -e GLOBAL_S3_BUCKET=fixture -e FILE_SIZE_LIMIT=52428800 \
      supabase/storage-api:v1.96.0 >/dev/null
    for attempt in {1..45}; do
      if curl -fsS http://127.0.0.1:55454/status >/dev/null 2>&1; then break; fi
      sleep 1
    done
    curl -fsS http://127.0.0.1:55454/status >/dev/null
    docker exec -i "$db" psql -Xq -1 -v ON_ERROR_STOP=1 -U postgres < supabase/migrations/20261218090113_work_order_photos.sql
    docker exec "$db" psql -Xq -v ON_ERROR_STOP=1 -U postgres -c "update public.work_order_photo_settings set writes_enabled = true where singleton"
    docker exec "$db" psql -Xq -v ON_ERROR_STOP=1 -U postgres -c "notify pgrst, 'reload schema'"
    exit ;;
  migrate-contractor)
    test "$(docker inspect -f '{{index .Config.Labels "maintflow.fixture"}}' "$db")" = employee-auth
    docker exec -i "$db" psql -Xq -1 -v ON_ERROR_STOP=1 -U postgres < supabase/migrations/20261218201616_contractor_engineer.sql
    docker exec "$db" psql -Xq -v ON_ERROR_STOP=1 -U postgres -c "notify pgrst, 'reload schema'"
    exit ;;
  start) ;;
  *) exit 2 ;;
esac

wait_for() {
  for attempt in {1..45}; do
    if "$@" >/dev/null 2>&1; then return; fi
    sleep 1
  done
  "$@"
}

docker run --pull=never -d --name "$db" --label "$label" \
  -p 127.0.0.1:55450:9999 -p 127.0.0.1:55451:3000 -p 127.0.0.1:55454:5000 -e POSTGRES_HOST_AUTH_METHOD=trust \
  docker.io/supabase/postgres@sha256:fc40c9f95c92abf57adb08db927007fdd20fbf8a6d48dbff966e6e4d81d01d52 >/dev/null
wait_for docker exec "$db" pg_isready -h 127.0.0.1 -U postgres
docker exec -i "$db" psql -h 127.0.0.1 -Xq -v ON_ERROR_STOP=1 -U postgres \
  < deployment/pull/discard-auth-email.review.sql
docker run --pull=never -d --name "$auth" --label "$label" --network "container:$db" \
  -e GOTRUE_JWT_SECRET -e GOTRUE_JWT_ADMIN_ROLES=service_role -e GOTRUE_JWT_AUD=authenticated \
  -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated \
  -e GOTRUE_DB_DRIVER=postgres -e GOTRUE_DB_NAMESPACE=auth \
  -e GOTRUE_DB_DATABASE_URL='postgresql://supabase_auth_admin@127.0.0.1:5432/postgres?sslmode=disable' \
  -e GOTRUE_API_HOST=0.0.0.0 -e PORT=9999 -e API_EXTERNAL_URL=http://127.0.0.1:55452/auth/v1 \
  -e GOTRUE_SITE_URL=http://127.0.0.1:55453 -e GOTRUE_DISABLE_SIGNUP=true \
  -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=true \
  -e GOTRUE_HOOK_SEND_EMAIL_ENABLED=true \
  -e GOTRUE_HOOK_SEND_EMAIL_URI=pg-functions://postgres/maintflow_auth/discard_auth_email \
  docker.io/supabase/gotrue@sha256:85c8323c05854ba911a8b2968c513e7e1b4cf7ebf75a30124ae923e7127cf01f >/dev/null
wait_for curl -fsS http://127.0.0.1:55450/health
for migration in supabase/migrations/20261121*.sql; do
  docker exec -i "$db" psql -Xq -1 -v ON_ERROR_STOP=1 -U postgres < "$migration"
done
docker run --pull=never -d --name "$rest" --label "$label" --network "container:$db" \
  -e PGRST_DB_URI='postgresql://authenticator@127.0.0.1:5432/postgres?sslmode=disable' \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e PGRST_DB_CHANNEL_ENABLED=true \
  -e PGRST_JWT_SECRET="$GOTRUE_JWT_SECRET" \
  postgrest/postgrest@sha256:f8176256ad55a794a61ee6d76d00121635fac4d63bb3d51594e5ed6790f91c72 >/dev/null
wait_for curl -fsS http://127.0.0.1:55451/
