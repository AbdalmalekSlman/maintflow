This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Equipment records

Asset tags are required and unique after trimming and case normalization. Equipment names are optional. Blank names are stored as SQL `NULL`. The Equipment Registry, Work Orders and Preventive Maintenance display **Unnamed Equipment** wherever the asset has no name. Editing a name leaves the asset ID and its relationships intact. The Registry's **Name Status** filter combines with search, location and equipment status before returning 25 assets per page.

Apply [the optional-name migration](supabase/migrations/20261130082000_optional_equipment_names.sql) after verifying an encrypted backup and isolated restore. The migration retains equipment rows, foreign keys and role permissions. If an application release is rolled back, retain the additive schema and existing NULL names. The earlier application preserves links but cannot reliably display or edit unnamed assets. Pause unnamed-asset operations until a compatible release is restored. Do not restore the NOT NULL constraint with unnamed assets present.

### Import previously unnamed instruments

Use [the import utility](deployment/import-unnamed-equipment.py) with Python and `openpyxl`. Pass the reviewed workbook path, its SHA-256 and an existing private working directory outside Git. The utility reads only the Instruments worksheet, selects rows with missing names marked `create`, and checks text type, tag uniqueness, supported statuses and nonblank locations. Workbook notes are ignored. Review the validation counts and run the generated plan on the authorized production connection before approving the insert.

After the site is serving the release and signed-in checks pass, generate the apply SQL with `--mode apply`. Run it with `psql -XqAt -v ON_ERROR_STOP=1` using the protected production Session Pooler connection and TLS verification. Save its receipt privately. The transaction repeats the normalized-tag conflict checks, inserts new records with NULL names, verifies all old rows are unchanged and leaves existing tags untouched. Confirm the counts and role access after committing. Keep the workbook, generated SQL and receipts outside Git. Follow the [backup and restore runbook](deployment/pull/supabase-free-backups.md) for private recovery evidence.

Run the disposable integration stack with the employee-contact, work-order dispatch, multi-technician and optional-equipment migrations in order. The dispatch suite exercises equipment writes, null-name filters, pagination, role access, Work Orders and Preventive Maintenance.

The original production workbook reconciled to 838 unique tags, including 815 named and 23 unnamed records. The unnamed dry run found 23 valid new rows and no existing tags, conflicts or validation failures. The private import receipts record the actual insert and post-import checks.

## Contractor Engineer

Administrators can choose **Contractor Engineer** in **User Management → Create User** or an existing user's role selector. The stored role is `contractor_engineer`. Account creation uses the existing employee number, temporary password and first sign-in password change. The existing technician permission rules also cover this role.

| Capability | Technician and Contractor Engineer |
| --- | --- |
| Work order dispatch | Eligible in the **Assigned technicians** list. Existing availability rules and multi-technician assignments apply to both. |
| Execution and photos | View and execute assigned orders. Upload and manage own photos on editable assigned orders. Completed orders keep their locked state. |
| Equipment, preventive maintenance, inventory | Existing technician read access. Log parts against authorized orders. |
| Restricted actions | User administration, role changes, dispatching, schedule approvals, and general inventory or equipment modifications remain restricted. |

The [contractor role migration](supabase/migrations/20261218201616_contractor_engineer.sql) extends the role check and existing work order authorization. Run the disposable migration stack through the photo migration and then `migrate-contractor`. Set `MAINTFLOW_TEST_CONTRACTORS=1` and `MAINTFLOW_TEST_PHOTOS=1` for the employee-auth integration suite. Preserve the additive migration during an application rollback. Older releases do not recognize the contractor role everywhere. Hold real contractor provisioning until production acceptance passes. If rollback becomes necessary after provisioning, preserve account roles and assignments and restore a contractor-compatible application promptly.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
