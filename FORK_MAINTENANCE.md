# Fork maintenance and deployment

This repository is a customization fork of `QuantumNous/new-api`.

## Branch workflow

- Keep `main` deployable and update it only through pull requests.
- Create work on `feat/*`, `fix/*`, or `chore/*` branches.
- Wait for the protected CI checks before merging.
- Do not commit deployment secrets, server `.env` files, database dumps, or registry tokens.

## Sync upstream

```bash
git fetch upstream
git switch main && git pull --ff-only origin main
git switch -c chore/sync-upstream-YYYYMMDD
git merge --no-ff upstream/main
git push -u origin chore/sync-upstream-YYYYMMDD
```

Resolve customization conflicts in the merge commit, then open a pull request into `main`.

Merge sync pull requests with **Create a merge commit**. Squash or rebase merges rewrite the upstream commits, so the next sync no longer sees them as merged and repeats the same conflicts. Do not rebase the sync branch onto `upstream/main` either, because that rewrites fork commits already on `main`. Feature pull requests may still be squash-merged.

## Fork behavior to preserve during sync

- Wallet reminders use the total across balance buckets. The balance transaction updates the cache once after commit and rearms reminders on recovery. Subscription settlement caps the final charge at the remaining allowance without charging the wallet for an overrun.
- Keep Vidu task results and artifacts on the original creation URL. Empty stream refunds are opt-in per channel. Model recommendations apply to visible models and retain config-group filters.
- Check pending Stripe top-ups and subscriptions before changing order identifiers. Reconcile any outstanding legacy orders with the payment provider before deployment.
- Keep pluginkit in the Docker module download stage and in the independent module checks alongside relaykit and tokenkit.

## Waffo Pancake wallet refunds

- In the Pancake dashboard, subscribe the existing `/api/waffo-pancake/webhook/test` and `/api/waffo-pancake/webhook/prod` endpoints in their matching environments to `order.completed`, `refund.succeeded` and `refund.failed`. Use the same merchant credentials and store as checkout. The server signs merchant refund requests. Customer and reviewer comments stay on this site.
- If a paid MC top-up stays pending, an administrator can retry that order with **Complete Order**. Before crediting the locked quota, the server requires one successful, unrefunded payment and checks the minor-unit amount, displayed total and PSP charge against the order snapshot. If verification fails, leave the order pending for investigation.
- Set **System Settings → Site & Branding → System Information → Support email** (`SupportEmail`) to publish a contact address. It is empty by default. The support-ticket label indicates a feature in development.
- Only successful Waffo Pancake wallet top-ups qualify. Ordinary Waffo and subscriptions are excluded. Orders without verifiable payment and usage details, including pre-upgrade credits, go to support. Deploy the wallet changes to all writers together so each debit records its source.
- In **Wallet → Order History**, a customer can refund the unused portion through 72 hours after settlement. After 72 hours and through 14 days they must enter a reason. Later requests go to support. Windows use elapsed time from the local credit transaction. A submitted review may finish after the deadline.
- Within the top-up bucket, earlier credits are spent first. Reversals restore their original allocation. Refundable money is the unused fraction of the original amount paid, rounded down to a whole minor currency unit. Any residual credit stays in the wallet. The site holds the corresponding credit while waiting for review or channel confirmation. Rejection and confirmed failure release it. A successful refund consumes the hold once and leaves the original payment marked successful to prevent duplicate credit.
- Administrators can filter **Pending refunds** in Order History. Another administrator must review an administrator’s own request. Rejection requires a reason visible to the customer and closes that request. A failed payment-channel refund may be requested again while eligible.
- In **Wallet → Order History**, a signed-in administrator can choose **Request refund** or **Force refund** on another user's eligible top-up through day 14. Verify the user ID, order number, original-currency amount and credit to be held, then enter a reason visible to the customer. Both options reserve the unused credit immediately. **Force refund** submits to the original payment method without customer consent. **Request refund** waits for the owner to accept or reject the request in Order History. Rejection requires a reason and releases the credit. Pending requests stay visible past the usual history cutoff. Administrators cannot approve a request for the customer or override a pending refund. Their own orders follow the customer workflow.
- The staff endpoint `POST /api/user/topup/refund/issue` requires an explicit `mode` of `force` or `request`, the trade number, reason and displayed offer. Only the owner's dashboard session can respond to `awaiting_user` via `POST /api/user/waffo-pancake/refund/respond` with the trade number, current reference and `approve` or `reject` decision. The staff review endpoint only accepts customer-initiated requests in `review`. Access tokens cannot perform these actions. Audit records identify the action, actor, order, amount and reference without the free-text reason. Refresh the order before trying again after a changed quote or a confirmed channel failure.
- The wallet home page shows the oldest refund awaiting the signed-in owner's decision. Each decision refreshes the balance and brings up the next request. Order History lists all requests. Neither a time limit nor inactivity counts as consent.
- If a response or notification is lost, select **Check refund status**. The server checks the merchant ticket and executed record. Between one minute and 23 hours after submission, if both are absent and no ticket was recorded, it can resubmit with the original idempotency key. Ambiguous outcomes keep the hold. For unresolved discrepancies, verify the payment and refund reference in Pancake and resend the matching webhook. Avoid issuing an independent refund while the original request is unresolved.

## Image publishing

CI (`.github/workflows/fork-ci.yml`) replaces the upstream `ci.yml`, which is kept unmodified so upstream syncs do not conflict, and is disabled in the fork's Actions settings.

- Branch push without an open pull request: incremental check of what changed since the merge base with `main` (backend when Go code changed, frontend tests related to changed `web/` files).
- Pull request into `main`: full check (backend and 3 frontend test shards in parallel) when it is opened and on every later push to its branch.
- Merge to `main`: no re-check, because branch protection requires the branch to be up to date and `main` therefore equals the checked pull request head. After 30 seconds the image is built; a newer merge cancels the older run, so only the latest merge is published. Images are built only from `main`.

Merges to `main` publish two Docker Hub tags (credentials come from the `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` repository secrets):

```text
docker.io/mmsfus/new-api:main
docker.io/mmsfus/new-api:sha-<short-commit>
```

Images published before the switch remain on `ghcr.io/mmsfus/new-api`.

## Security checks

All of these are report-only and are not required status checks:

- `.github/workflows/fork-security.yml` (fork-only, so upstream syncs do not touch it): dependency review on pull requests, and a Trivy scan of the published `docker.io/mmsfus/new-api` image after every Fork CI run on `main` and every Monday. Results appear under Security > Code scanning (category `trivy-image`).
- Repository settings: Dependabot alerts and security updates, CodeQL default setup, secret scanning with push protection, and private vulnerability reporting.
- Dependabot version updates stay off in the fork. The upstream `.github/dependabot.yml` is kept unmodified, and routine dependency upgrades arrive through upstream syncs. Dependabot security-update PRs still appear when a dependency has a known vulnerability. Merging one publishes a new `main` image, which watchtower deploys overnight.

## Server deployment

Production (`/opt/services/new-api/compose.yml`) runs `docker.io/mmsfus/new-api:main` with the label `com.centurylinklabs.watchtower.enable: "true"`. The Watchtower instance on the server checks labelled containers every day at 03:20 (server time) and recreates `new-api` when `main` has a new digest, so a merge to `main` reaches production that night.

Watchtower does not back up the database. Before merging a change with a migration, back up PostgreSQL yourself, or pin the image to the immutable `sha-*` tag (or the digest shown in the workflow summary) and deploy it manually as below. To pin or roll back, set `image:` to `docker.io/mmsfus/new-api:sha-<short-commit>` and remove the Watchtower label.

To deploy immediately instead of waiting for Watchtower, back up the database, then run:

```bash
cd /opt/services/new-api
docker compose config --quiet
docker compose pull new-api
docker compose up -d --wait new-api
docker compose ps
docker compose logs --tail=100 new-api
```

Do not edit files inside the running container; container-local changes are discarded when it is recreated.
