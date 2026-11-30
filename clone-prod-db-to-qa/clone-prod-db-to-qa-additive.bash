#!/usr/bin/env bash
set -euo pipefail

# Additive version of clone-prod-db-to-qa.bash.
#
# Copies a source database into the QA database WITHOUT dropping or
# overwriting anything that already exists in QA:
#   - documents are only inserted when their _id is not already in QA
#   - documents whose _id already exists in QA are skipped (QA's version wins)
#   - collections that only exist in QA are untouched
#
# At the end it reports how many documents were added, skipped (_id already in
# QA) and failed.
#
# Uses the same prod-config.yaml / qa-config.yaml files as clone-prod-db-to-qa.bash.
#
# Usage: bash clone-prod-db-to-qa-additive.bash [prod|local]  (defaults to prod)
SOURCE="${1:-prod}"

# Atlas users and database names - update these if your QA cluster differs
PROD_DB_USER="vercel-admin-user"
PROD_DB_NAME="admin"
LOCAL_DB_NAME="truquote-editor"
QA_DB_USER="qa-vercel-admin-user"
QA_DB_NAME="admin"

# Collections left out of the dump.
# payload-migrations is excluded so QA's own record of which migrations have run
# stays the source of truth - otherwise prod's history could mark a migration as
# already run on QA.
EXCLUDE_COLLECTIONS=(system.views system.users system.roles system.version payload-migrations users payload-preferences payload-locked-documents payload-mcp-api-keys)

# build one --excludeCollection flag per collection
EXCLUDE_ARGS=()
for coll in "${EXCLUDE_COLLECTIONS[@]}"
do
  EXCLUDE_ARGS+=(--excludeCollection "$coll")
done

case "$SOURCE" in
  prod)
    SOURCE_DB_NAME="$PROD_DB_NAME"
    REQUIRED_CONFIGS=(prod-config.yaml qa-config.yaml)
    ;;
  local)
    SOURCE_DB_NAME="$LOCAL_DB_NAME"
    REQUIRED_CONFIGS=(qa-config.yaml)
    ;;
  *)
    echo "Unknown source '$SOURCE' - use 'prod' or 'local'"
    exit 1
    ;;
esac

DUMP_DIR="${SOURCE}-mongo-dump"

# make sure the needed config files exist
for config in "${REQUIRED_CONFIGS[@]}"
do
  if [ ! -f "$config" ]
  then
    echo "Missing $config - see readme.md for setup"
    exit 1
  fi
done

qa_uri=$(grep '^uri:' qa-config.yaml | sed 's/^uri:[[:space:]]*//')

# guard against accidentally restoring over Production
if [ "$SOURCE" == "prod" ]
then
  prod_uri=$(grep '^uri:' prod-config.yaml | sed 's/^uri:[[:space:]]*//')

  if [ "$prod_uri" == "$qa_uri" ]
  then
    echo "The Production and QA URIs are the same - refusing to restore into Production"
    exit 1
  fi
fi

echo "This will ADD $SOURCE data from '$SOURCE_DB_NAME' to the '$QA_DB_NAME' database in QA."
echo "Documents already in QA (matched by _id) are left as-is; nothing is dropped or overwritten."
echo "  QA URI: $qa_uri"
echo "  Excluded collections: ${EXCLUDE_COLLECTIONS[*]}"
read -r -p "Type 'yes' to continue: " confirm
if [ "$confirm" != "yes" ]
then
  echo "Aborted"
  exit 1
fi

# save start time
start_time=$(date +%s)

# the restore log can contain document ids / unique field values, so it is
# temporary and always removed, along with the dump, however the script exits
restore_log=$(mktemp "${TMPDIR:-/tmp}/qa-additive-restore.XXXXXX")
trap 'rm -rf "$DUMP_DIR/" "$restore_log"' EXIT

rm -rf "$DUMP_DIR/"

if [ "$SOURCE" == "prod" ]
then
  echo "1. Running mongodump to export data from Production Atlas Database"
  mongodump --config prod-config.yaml --username "$PROD_DB_USER" --out "$DUMP_DIR/" --db "$PROD_DB_NAME" "${EXCLUDE_ARGS[@]}"
else
  echo "1. Running mongodump to export data from local '$LOCAL_DB_NAME' Database"
  mongodump --out "$DUMP_DIR/" --db "$LOCAL_DB_NAME" "${EXCLUDE_ARGS[@]}"
fi

echo "2. Running mongorestore to add missing data to the QA Atlas Database"
echo "   Per-document duplicate-key messages are hidden; a summary is shown at the end."

# --noIndexRestore: don't push the source's index definitions onto QA collections,
# to avoid conflicts with QA's own indexes
set +e
mongorestore --config qa-config.yaml --username "$QA_DB_USER" \
  --noIndexRestore \
  --nsInclude "${SOURCE_DB_NAME}.*" \
  --nsExclude "${SOURCE_DB_NAME}.system.*" \
  --nsFrom "${SOURCE_DB_NAME}.*" --nsTo "${QA_DB_NAME}.*" \
  "./$DUMP_DIR" 2>&1 | tee "$restore_log" | grep -v -e 'E11000' -e 'document(s) restored successfully'
restore_status=${PIPESTATUS[0]}
set -e

restore_output=$(<"$restore_log")

# fail if the restore never finished, or hit any error other than duplicate keys
other_errors=$(grep -iE 'error|failed' <<<"$restore_output" | grep -viE 'E11000|duplicate key|document\(s\) failed to restore' || true)
if ! grep -q 'document(s) restored successfully' <<<"$restore_output" || [ -n "$other_errors" ]
then
  echo "mongorestore did not complete cleanly (exit status $restore_status) - QA may be partially updated."
  if [ -n "$other_errors" ]
  then
    echo "Errors other than duplicate keys:"
    echo "$other_errors"
  fi
  exit 1
fi

#   skipped = duplicate key on the _id index (that document already exists in QA)
#   failed  = every other failure (e.g. a unique-index clash with a different QA document)
added=$(sed -nE 's/.*[^0-9]([0-9]+) document\(s\) restored successfully.*/\1/p' <<<"$restore_output" | tail -1)
failed_total=$(sed -nE 's/.*[^0-9]([0-9]+) document\(s\) failed to restore.*/\1/p' <<<"$restore_output" | tail -1)
skipped=$(grep -c 'E11000.*index: _id_ ' <<<"$restore_output" || true)
added=${added:-0}
failed_total=${failed_total:-0}
if [ "$skipped" -gt "$failed_total" ]; then skipped=$failed_total; fi
failed=$((failed_total - skipped))

echo "Restore summary:"
printf '  %-38s %s\n' "Added to QA:" "$added"
printf '  %-38s %s\n' "Skipped (_id already exists in QA):" "$skipped"
printf '  %-38s %s\n' "Failed (not copied):" "$failed"

if [ "$failed" -gt 0 ]
then
  echo "Failed documents conflict with a different document already in QA on a unique index:"
  grep 'E11000' <<<"$restore_output" | grep -v 'index: _id_ ' \
    | sed -nE 's/.*collection: ([^ ]+) index: ([^ ]+) .*/    \1 - unique index \2/p' | sort | uniq -c || true
  echo "These documents were NOT copied. Everything else was restored."
  exit 1
fi

echo "3. Cleaning up local dump"
rm -rf "$DUMP_DIR/"

# print the time taken to run the script
end_time=$(date +%s)
duration=$((end_time - start_time))

# duration in minutes and seconds
minutes=$((duration / 60))
seconds=$((duration % 60))
echo "Time taken to run the script: $minutes minutes and $seconds seconds"