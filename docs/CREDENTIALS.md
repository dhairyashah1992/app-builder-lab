# Deployment credentials: ownership and rotation

No secret values are stored here. Values live only in GitHub Environment secrets
(and in each developer's git-ignored local `.env` / `.aio`).

| GitHub Environment | Purpose | Reviewer | Owner | Created | Rotate by |
|---|---|---|---|---|---|
| `stage` | Trusted PR checks (`aio app test`, `aio app build`). No deploy. | none (PRs must not wait) | dhairyashah1992 | 2026-12-14 | 2027-03-14 |
| `stage-deploy` | Main-branch / rollback deploys to the Stage workspace | dhairyashah1992 (required) | dhairyashah1992 | 2026-12-14 | 2027-03-14 |
| `production` | Release deploys to Production | dhairyashah1992 (required) | not assigned | no secrets (not used in Lab 10) | n/a |

## Secret contract (names only)

`stage` (14): `CLIENTID`, `CLIENTSECRET`, `TECHNICALACCID`, `TECHNICALACCEMAIL`, `IMSORGID`, `SCOPES`,
`AIO_RUNTIME_NAMESPACE`, `AIO_RUNTIME_AUTH`, `AIO_PROJECT_ID`, `AIO_PROJECT_NAME`, `AIO_PROJECT_ORG_ID`,
`AIO_PROJECT_WORKSPACE_ID`, `AIO_PROJECT_WORKSPACE_NAME`, `AIO_PROJECT_WORKSPACE_DETAILS_SERVICES`.

`stage-deploy` (15): the same 14 plus `CUSTOMER_KEY_SECRET`.

`stage-deploy` also needs 3 **environment variables** (not secrets; they are not sensitive), read by
the aio-commerce-lib-app `post-app-deploy` hook:
`AIO_PROJECT_ORG_NAME`, `AIO_PROJECT_TITLE`, `AIO_PROJECT_WORKSPACE_TITLE`.
Get the values locally with `aio config get project.org.name`, `aio config get project.title`,
`aio config get project.workspace.title`. The hook's org header reuses the `IMSORGID` secret.

Source: Developer Console > project `746ChartreusePrimate` > workspace `Stage`, with
App Builder Data Services API and I/O Management API (OAuth Server-to-Server).

## Rotation (every 90 days, or immediately if exposed)

1. Developer Console > Stage workspace > OAuth Server-to-Server credential > **Generate client secret**.
2. Update `CLIENTSECRET` in **both** `stage` and `stage-deploy`.
3. Run **Actions > Deploy to Stage > Run workflow** on the current main SHA and approve; confirm the smoke test.
4. Delete the old client secret in Developer Console.
5. Update the dates in this file.

`CUSTOMER_KEY_SECRET` is **not** rotated on a schedule: changing it makes existing
delivery history unreachable by customer. Rotate only if exposed, and accept that history resets.

## Revocation (suspected leak)

1. Developer Console > delete the exposed client secret (or the whole credential).
2. Remove or replace the affected GitHub Environment secrets.
3. Re-download `workspace.json`, run `aio app use`, update the secrets, delete the downloaded file.
4. Review Actions run history and App Builder activity logs for unexpected deploys.
