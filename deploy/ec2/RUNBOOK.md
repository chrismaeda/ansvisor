# EC2 deployment runbook (for Claude Code)

How to set up, upgrade, operate and debug an Ansvisor deployment on EC2 from
a clone of this branch. [README.md](README.md) explains the design and the
manual steps. This file gives the commands and the failures already seen.
Read the README first.

## Ground rules

- **Ask the user before** anything that changes AWS, Supabase, Cloudflare or
  the VM: deploys, migrations, auth settings, deleting users or workspaces,
  network rules. Read-only checks are fine.
- **Never print a secret.** When checking env files, show only whether each
  key is set (`KEY=<set>` / `KEY=<empty>`) or its first few characters. Don't
  put secrets in commit messages, PR text, SSM command parameters (SSM keeps
  them in its history) or memory.
- Treat users' email addresses as private. Use them only to query the
  database.
- **Run exactly one server** (see the README). Never start a second one,
  locally or elsewhere, against the same Supabase project.
- Never commit `.env`, `web.env`, `server.env`, `web/.env.build` or
  `web/.env.production`. They're gitignored. Keep it that way.
- Follow the repo's root `CLAUDE.md` for code changes: one concern per branch,
  merge rather than rebase, and run the typecheck, ESLint, Prettier and the
  tests you touched before pushing.

## Facts to collect first

Ask the user for anything you can't find:

| Fact                   | How to find it                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| App and API hostnames  | `NEXT_PUBLIC_APP_URL` in `web/.env.build`. The API is the host in `CLORO_WEBHOOK_URL`.                                                          |
| Supabase project ref   | `supabase/.temp/project-ref` after `supabase link`, or the host in `NEXT_PUBLIC_SUPABASE_URL`                                                   |
| AWS account and region | `aws sts get-caller-identity`. The region is the Supabase project's.                                                                            |
| EC2 instance id        | `aws ec2 describe-instances --filters Name=tag:Name,Values=<name> --query 'Reservations[].Instances[].[InstanceId,State.Name,PublicIpAddress]'` |
| Image tag running now  | `TAG=` in `/opt/ansvisor/.env` on the VM (see [Run a command on the VM](#run-a-command-on-the-vm))                                              |

## Tools

- `aws` CLI, signed in to the account. Docker with `buildx`, and about 8 GB
  of memory for Docker. `git`, `gh`, `jq`.
- Node with corepack. Yarn isn't on the PATH: use
  `corepack yarn install --frozen-lockfile` in `web/`.
- Supabase CLI through `npx --yes supabase@2 …`. `npx supabase@2 login` stores
  a token in `~/.supabase/access-token`, which the Management API calls below
  use.
- Supabase MCP: `.mcp.json` reads the project from the `SUPABASE_PROJECT_REF`
  environment variable. Export it in the shell that starts Claude Code, for
  example `export SUPABASE_PROJECT_REF=<ref>` in `~/.bashrc`. Its
  `execute_sql` tool is the easiest way to query the database.

## Run a command on the VM

Use SSM Run Command. Send scripts base64-encoded: quoting multi-line scripts
inside the JSON parameter breaks. Commands run as **root**, and only the
login user (`ubuntu`) can pull from ECR, so run `deploy.sh` through
`sudo -iu ubuntu`.

```bash
REGION=<REGION>; INSTANCE=<INSTANCE_ID>
S=$(base64 -w0 <<'EOF'
cd /opt/ansvisor
grep '^TAG=' .env
docker ps --format '{{.Names}} {{.Image}} {{.Status}}'
EOF
)
ID=$(aws ssm send-command --region $REGION --instance-ids $INSTANCE \
  --document-name AWS-RunShellScript \
  --parameters "commands=[\"echo $S | base64 -d | bash\"]" \
  --query Command.CommandId --output text)
aws ssm wait command-executed --region $REGION --command-id $ID --instance-id $INSTANCE
aws ssm get-command-invocation --region $REGION --command-id $ID --instance-id $INSTANCE \
  --query '[Status,StandardOutputContent,StandardErrorContent]' --output text
```

`aws ssm wait` gives up after about 100 seconds. For a longer script, call
`get-command-invocation` again until the status is no longer `InProgress`.

## New deployment

1. **Code.** Clone the fork's `ec2-deployment` branch. Bring it up to date
   ([Upgrade](#upgrade), step 1).
2. **Supabase project.** The user creates it. Then:
   - `npx --yes supabase@2 link --project-ref <REF>`
   - `npx --yes supabase@2 db push --linked --include-all --dry-run`, then
     again without `--dry-run`.
   - Auth settings: see [Supabase auth settings](#supabase-auth-settings).
     SMTP has to be set by the user (it involves a password).
3. **AWS.**
   - The user launches the instance (README step 2) with an IAM role that has
     `AmazonEC2ContainerRegistryReadOnly` and `AmazonSSMManagedInstanceCore`,
     and no inbound rules.
   - Elastic IP, only if a provider allows only known addresses:
     `aws ec2 allocate-address --domain vpc`, then
     `aws ec2 associate-address --instance-id <ID> --allocation-id <eipalloc-…>`.
     If the account is at its address limit (`AddressLimitExceeded`), list
     unattached ones with `aws ec2 describe-addresses` and ask the user before
     reusing one.
4. **VM.** Copy `vm-setup.sh` over and run `sudo ./vm-setup.sh` (README step 3).
5. **Cloudflare.** The user sets up the tunnel and Access (README step 4).
6. **Env files.** Fill `web/.env.build` locally from its example. The user
   fills `web.env` and `server.env` from the examples and puts them in
   `/opt/ansvisor/` with mode 600. Don't pass their contents through SSM.
   Check them with the masked listing in [Check env files](#check-env-files).
7. **Build:** [Build and push](#build-and-push).
8. **Deploy:** [Deploy a tag](#deploy-a-tag), with `docker-compose.yml`,
   `deploy.sh` and `.env` in `/opt/ansvisor/`.
9. **First user.** The user signs up at `https://<app>/sign-up` and invites
   everyone else from Settings → Team. Test one invite end to end (see
   [Invites](#invites)).

## Upgrade

1. **Sync the code.**

   ```bash
   git remote add upstream https://github.com/ansvisor/ansvisor.git 2>/dev/null
   git fetch upstream && git fetch origin
   git merge-base --is-ancestor origin/main upstream/main && git push origin upstream/main:refs/heads/main
   git switch ec2-deployment && git merge --no-edit origin/main
   ```

   - Conflicts usually come from this branch's own changes (README, "Where the
     code comes from"). Keep both sides. Past examples: `.gitignore` (both
     sides added lines), `web/next.config.ts` (`output: 'standalone'` next to
     an upstream setting), and `web/src/app/auth/*/route.ts` (keep
     `appOrigin(request.url)`).
   - When an upstream PR merges a fix that this branch also cherry-picked,
     take upstream's version.
   - Then:

   ```bash
   cd web && corepack yarn install --frozen-lockfile
   NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit -p .
   npx vitest run src/lib/actions src/app/auth src/lib/use-server-exports.test.ts
   ```

   - Commit the merge and push `ec2-deployment` to the fork.
   - Check upstream's env examples for new settings:
     `git diff <old-tag> HEAD -- '*.env.example'`.

2. **Migrations.** Ask the user first.
   `npx --yes supabase@2 db push --linked --include-all --dry-run`, check the
   list, then run it again without `--dry-run`. Push them before deploying.
3. **Build:** [Build and push](#build-and-push).
4. **Deploy:** [Deploy a tag](#deploy-a-tag).
5. **Check:** [After a deploy](#after-a-deploy). Ask the user to open Settings
   → Team and send a test invite.

## Build and push

```bash
AWS_ACCOUNT_ID=<ACCOUNT_ID> AWS_REGION=<REGION> ./deploy/ec2/build-and-push.sh
```

- It takes several minutes. Run it in the background and wait for it to
  finish.
- It tags images with the short SHA of `HEAD`, so commit first.
- Don't switch branches in this checkout while it runs: it builds from the
  working tree. Use `git worktree add` for other work meanwhile.
- **No secrets in the images.** After a change to a Dockerfile or
  `.dockerignore`, build with `PUSH=false` and check:
  `docker run --rm --entrypoint sh <image> -c 'find / -name ".env*" -not -path "/proc/*" 2>/dev/null'`.
  Only `/app/.env.production`, with public values only, may appear in web.
  Nothing may appear in server.

## Deploy a tag

On the VM, through SSM (ask the user first):

```bash
cd /opt/ansvisor
sed -i 's/^TAG=.*/TAG=<TAG>/' .env
sudo -iu ubuntu bash -c "cd /opt/ansvisor && ./deploy.sh" > /tmp/deploy.log 2>&1 || { tail -20 /tmp/deploy.log; exit 1; }
sleep 20
curl -s -o /dev/null -w "sign-in %{http_code}\n" http://127.0.0.1:3000/sign-in
docker ps --format '{{.Names}} {{.Image}} {{.Status}}'
```

Roll back the same way, with the previous tag.

## After a deploy

- Both containers are up, on the new tag, and the sign-in page answers 200.
  The server has no `/health` route, so a 404 there is normal.
- Errors since the deploy:
  `docker logs --since 30m ansvisor-web-1 2>&1 | grep -E "^ ?⨯|Error:" | sort | uniq -c | sort -rn | head`.
  Do the same for `ansvisor-server-1`, grepping for `error`.
- A page that loads isn't enough: Server Actions can fail when their module
  loads. Ask the user to try one action (for example, an invite).

## Check env files

On the VM, masked:

```bash
for f in web.env server.env; do echo "== $f"; grep -E '^[A-Z_]+=' /opt/ansvisor/$f | sed -E 's/=(.{1,6}).*/=\1…/; s/=$/=<empty>/'; done
```

And in the running container, without printing values:
`docker exec ansvisor-server-1 sh -c 'for k in ANTHROPIC_API_KEY OPENAI_API_KEY CLORO_API_KEY; do [ -n "$(printenv $k)" ] && echo "$k set" || echo "$k EMPTY"; done'`

To change one value, the user edits the file (or you run a `sed` on the key
with the user's value, without echoing it). Then recreate the containers with
`deploy.sh` or `docker compose up -d --force-recreate`. `restart` doesn't
re-read `env_file`.

## Supabase auth settings

Read them (Management API):

```bash
TOK=$(cat ~/.supabase/access-token)
curl -s -H "Authorization: Bearer $TOK" https://api.supabase.com/v1/projects/<REF>/config/auth \
  | jq '{site_url, uri_allow_list, smtp_host, mailer_templates_invite_content, mailer_templates_recovery_content}'
```

They should be:

- `site_url` = `https://<app>`
- `uri_allow_list` = `https://<app>/**`
- each email template linking to
  `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=<type>&redirect_to={{ .RedirectTo }}`,
  as in the README table.

Change them with a `PATCH` to the same URL, with a JSON body of only the keys
to change. Ask the user first. Build the body with `jq -n --arg`. The full
config includes SMTP credentials, so never print it whole.

Before changing a template, read how the app builds that email's `redirectTo`
(`grep -rn "redirectTo" web/src`). The template and the code have to agree:
the template passes `redirectTo` on as `redirect_to`, and `/auth/confirm`
sends the person there after verifying. `redirectTo` must therefore be the
final page (for example `/invite/<token>`), never `/auth/confirm` itself.

## Invites

How it works:

- Settings → Team → Invite inserts a row in `invitations` with a `token`.
- `inviteUserByEmail` creates the auth user and a `profiles` row with no
  workspace, then emails the link.
- The link goes `/auth/confirm` → `/invite/<token>` → accept. Accepting sets
  `profiles.organization_id` to the inviting workspace.

Things that go wrong:

- **The invitee got a workspace of their own.** They reached onboarding rather
  than `/invite/<token>`. Check the redirect allow list and the template, and
  that `inviteMember` (`web/src/lib/actions/team.ts`) uses the invitation page
  as `redirectTo`. The fix is `a8eabecd8` on this branch, upstream PR #3320.
- **The invitee already has an account.** Supabase sends no email
  (`email_exists`), but the UI still says one was sent (a known bug:
  `inviteUserByEmail` returns `{ error }` rather than throwing). Have the
  admin copy the link from Settings → Team. The invitee opens it while signed
  in and accepts.
- **Every action on Settings → Team answers 500.** See
  [Known failures](#known-failures) (the Stripe entry).

Inspect them (read-only):

```sql
select json_build_object(
 'invites',(select json_agg(x) from (select email,status,organization_id,created_at,accepted_at,expires_at from invitations order by created_at desc limit 20) x),
 'workspaces',(select json_agg(x) from (select o.id,o.name,o.created_at,(select count(*) from profiles where organization_id=o.id) members from organizations o) x));
```

To clean up after a failed invite, ask the user first. Check what would go:
the account's workspace has only that member, and its brands' prompts (a
join through `prompt_sets`). Every foreign key to `auth.users`,
`organizations` and `brands` cascades or sets null, but check with
`pg_constraint` (`confdeltype`) after big upgrades. Then, in one transaction:
delete the pending `invitations` row, the `auth.users` row (this cascades to
`profiles`), and the stray `organizations` row (this cascades to its brands).
Count again afterwards.

## Known failures

| Symptom                                                                                                          | Cause                                                                                                                                                                      | Fix                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Invitee lands in onboarding and gets a workspace of their own                                                    | Invite email's `redirectTo` pointed back at `/auth/confirm`. The second hop has no token, bounces to sign-in, and the signed-in user with no workspace goes to onboarding. | `a8eabecd8` (upstream #3320), plus the wildcard redirect URL                                                                                                                |
| All Server Actions on a page answer 500, with `Neither apiKey nor config.authenticator provided` in the web logs | `lib/stripe.ts` created its client on import, with no `STRIPE_SECRET_KEY`. Every action bundled with an importer failed to load.                                           | `0f24b6d96` (upstream #3321). Don't set a fake Stripe key: other code reads "key set" as "billing on".                                                                      |
| Password-reset link signs the person in but never shows the form to choose a new password                        | `forgot-password-form.tsx` passed `redirectTo: /auth/confirm?next=/reset-password`: the same double hop as the invite bug                                                  | `7fec637d4`, branch `fix/password-reset-redirect`                                                                                                                           |
| `deploy.sh` fails with `no basic auth credentials`                                                               | Run as root, without the ECR credential helper                                                                                                                             | `sudo -iu ubuntu bash -c "cd /opt/ansvisor && ./deploy.sh"`                                                                                                                 |
| `next build` runs out of memory (locally or in Docker)                                                           | The type check outgrows Node's default heap                                                                                                                                | `NODE_OPTIONS=--max-old-space-size=8192` locally. The Dockerfile sets 6 GB. Give Docker enough memory.                                                                      |
| Hundreds of TypeScript errors locally after a merge                                                              | Stale `node_modules`                                                                                                                                                       | `corepack yarn install --frozen-lockfile` in `web/`                                                                                                                         |
| `db push` refuses, or skips migrations                                                                           | Upstream added files numbered below the latest one applied                                                                                                                 | `--include-all`                                                                                                                                                             |
| A model's tracking fails with `… API key is not configured`                                                      | A prompt lists a `claude-*` or `gpt-*` model, and `server.env` lacks that provider's key                                                                                   | Set the key, then recreate the container                                                                                                                                    |
| Cloro tasks fail with `INSUFFICIENT_CREDITS`                                                                     | The Cloro account is out of credits                                                                                                                                        | The user tops it up. The next daily run uses it.                                                                                                                            |
| Tracking waits ~30 min for results                                                                               | `/cloro/callback` isn't reachable, or `CLORO_WEBHOOK_URL` is empty (so it polls)                                                                                           | README setup step 4                                                                                                                                                         |
| Calls to an Azure OpenAI (or another IP-restricted) endpoint answer 403                                          | The VM's public address isn't on the resource's allow list                                                                                                                 | Attach an Elastic IP, then `az cognitiveservices account network-rule add -g <rg> -n <resource> --ip-address <eip>`. Remove the old address. Check with a call from the VM. |
| Edited `web.env` / `server.env` has no effect                                                                    | `env_file` is read only when a container is created                                                                                                                        | `deploy.sh` or `docker compose up -d --force-recreate`                                                                                                                      |
| Chat or agents say there's no AI key                                                                             | `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` empty in `web.env`, which is separate from `server.env`                                                                             | Set them in `web.env`, then recreate                                                                                                                                        |

## This branch compared with upstream

`git log --oneline --no-merges upstream/main..ec2-deployment` lists this
branch's own commits. Expect the deployment files, the build and auth changes
the README lists, and any fixes still waiting on an upstream PR (check with
`gh pr list --repo ansvisor/ansvisor --author @me`). Once an upstream PR
merges, the next merge of `main` brings the same change. Resolve any conflict
by taking upstream's side.
