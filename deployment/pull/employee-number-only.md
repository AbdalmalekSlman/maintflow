# Employee-number-only onboarding

Employees sign in with their employee number and password. MaintFlow derives new internal addresses in `maintflow.invalid` using the existing server-only `AUTH_RATE_LIMIT_SECRET` and a separate HMAC label. An employee number alone cannot reveal the address. The server-side Supabase Admin API provisions it without sending a confirmation email. Login reads the stored address, so a later secret rotation does not change existing identities. Optional email and phone details are separate contact data. The administrator-assisted reset workflow generates a temporary password and requires a change at the next sign-in. Keep any outbound Auth mailer or recovery automation from sending to the reserved namespace.

The migration leaves all existing Auth identities, profiles, credentials and roles in place. `public.users.email` continues to be the sign-in identity so the previously published release can still authenticate accounts created by the new release. The new contact table has RLS and is accessible only to the server role. A server-only RPC creates the profile and any contact row in one transaction, after rechecking that the actor is a password-ready administrator. Employee-number uniqueness remains enforced by the existing constraint.

## Test and release

Start the disposable test stack with `bash tests/employee-auth-stack.sh start` on an isolated machine with Docker and the images specified in the script. Run `node tests/employee-auth.integration.mjs before`, then `bash tests/employee-auth-stack.sh migrate`, then `node tests/employee-auth.integration.mjs after`. Finish with `bash tests/employee-auth-stack.sh stop`. Use a loopback network and no production environment variables or data.

1. Review the [contact migration](../../supabase/migrations/20261128141201_employee_contacts.sql) and confirm the latest encrypted production backup can be restored. Check the approved production project's migration journal before applying anything. Apply the additive migration only with explicit production approval.
2. Build the reviewed commit in the existing protected production build and publication environments. Verify the production project binding, checksum and attestation. Run the private VPS candidate against the approved artifact, then use the [cutover runbook](provider-cutover.md) for the separate activation decision.
3. Verify administrator 7698 can sign in with the existing credentials. Verify the admin-only creation and temporary password workflow in a disposable environment before employee onboarding. Deliver temporary passwords privately once the owner authorizes the import.

If an application rollback is needed, reactivate the previously reviewed artifact using the normal deployment rollback. Leave the additive migration installed. The old app can still sign in new accounts because their internal Auth identity remains in `public.users.email`. Keeping the migration also preserves any contact records already entered.

## Employee import review

Prepare a private list with employee number, full name, approved MaintFlow role, optional contact email and optional phone. Treat employee numbers and phone numbers as text. Reject invalid employee numbers, repeated numbers, and existing account 7698. Flag unknown roles and unexpected formats for the owner. Normalize phone punctuation without inventing a country prefix. Keep contact data out of Git, and do not include temporary passwords in the workbook or import list. Account creation is a separate approved step.
