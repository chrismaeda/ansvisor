# Deploying Ansvisor to a small EC2 VM

Images are built on your machine, pushed to Amazon ECR, and pulled by one EC2
instance running Docker Compose. The app is reachable only through a
Cloudflare Tunnel, behind Cloudflare Zero Trust (Access), so only your users
can open it. The VM never builds anything and holds no source code. The
database and auth are a hosted Supabase project, so this deployment has no
database.

```
user ──https──> Cloudflare Access ──tunnel──> cloudflared (host)
                                               └─> 127.0.0.1:3000  web (Next.js)
                                                                    └─> server:80  server (Express API, workers, node-cron)
```

The instance accepts no inbound traffic. `cloudflared` makes an outbound
connection to Cloudflare. Browsers reach the API through the web app's
`/api/aeo` proxy, and the web container calls it directly as
`http://server:80`. The API's own hostname is blocked by Access except for
`/cloro/callback`, so Cloro can push tracking results.

For Claude Code: [RUNBOOK.md](RUNBOOK.md) has the same procedures as
commands, plus every known failure and its fix.

## Values to choose

Every file in this directory uses these placeholders. Pick yours first.

| Placeholder                | Meaning                                                         | Where it goes                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `app.example.com`          | The web app's hostname                                          | `web/.env.build`, `web.env` (`NEXT_PUBLIC_APP_URL`), `server.env` (`ALLOWED_ORIGINS`, `PUBLIC_APP_URL`), Supabase URL configuration, Cloudflare |
| `api.example.com`          | The API's hostname, used only for Cloro's callback              | `server.env` (`CLORO_WEBHOOK_URL`), Cloudflare                                                                                                  |
| `<SUPABASE_PROJECT_REF>`   | The hosted Supabase project's ref (`https://<ref>.supabase.co`) | `supabase link`, the Supabase keys in all three env files, the `SUPABASE_PROJECT_REF` environment variable for Claude Code (see RUNBOOK.md)     |
| `<ACCOUNT_ID>`, `<REGION>` | AWS account and region. Use the Supabase project's region.      | `build-and-push.sh`, `/opt/ansvisor/.env` (`REGISTRY`)                                                                                          |
| `<TAG>`                    | Image tag. Defaults to the short git SHA.                       | `/opt/ansvisor/.env`                                                                                                                            |

## Files

| File                                        | Where it goes                                            |
| ------------------------------------------- | -------------------------------------------------------- |
| `build-and-push.sh`                         | Run locally from the repo                                |
| `docker-compose.yml`, `deploy.sh`           | `/opt/ansvisor/` on the VM                               |
| `.env.example` → `.env`                     | `/opt/ansvisor/.env` (`REGISTRY`, `TAG`)                 |
| `web.env.example` → `web.env`               | `/opt/ansvisor/web.env` (web runtime env, secrets)       |
| `server.env.example` → `server.env`         | `/opt/ansvisor/server.env` (server runtime env, secrets) |
| `vm-setup.sh`                               | Run once on the VM                                       |
| `web/.env.build.example` → `web/.env.build` | Local only, read at web build time                       |

Real `.env`, `web.env`, `server.env`, `web/.env.build` and
`web/.env.production` files are gitignored. Never commit one.

> **Run exactly one server.** It runs the daily tracking job in-process with
> node-cron (`DAILY_CRON_SCHEDULE`, default `0 6 * * *` UTC). A second instance
> would duplicate tracking runs and API spend. That includes a copy left
> running locally against the same Supabase project. Don't scale the `server`
> service.

## Where the code comes from

This deployment needs a few changes that upstream (`ansvisor/ansvisor`)
doesn't have. They live on the `ec2-deployment` branch of the fork you deploy
from:

- this directory, `web/.dockerignore`, `server/.dockerignore` and
  `web/.env.build.example`;
- `output: 'standalone'` in `web/next.config.ts`, and a 6 GB heap for
  `next build` in `web/Dockerfile`;
- `appOrigin()` in `web/src/lib/auth-next.ts`, so the auth routes redirect to
  `NEXT_PUBLIC_APP_URL` rather than the container's internal address.

Clone that branch. To pick up upstream, merge `main` into it (see
[Upgrades](#upgrades)).

## Environment: build time vs runtime

- **`web/.env.build`** (local, gitignored) holds only `NEXT_PUBLIC_*` values.
  Next.js inlines them into the browser bundle at build time, so changing them
  means rebuilding the web image. The web `.dockerignore` keeps every other
  `.env*` file out of the build context. The Dockerfile copies `.env.build` to
  `.env.production` for `next build`. That file, with public values only, is
  the one env file inside the web image. `build-and-push.sh` refuses to build
  if `.env.build` has any key that isn't `NEXT_PUBLIC_*`.
- **`web.env` / `server.env`** (on the VM only) hold everything else,
  including all secrets. Compose reads them only when it **creates** a
  container, so after editing one run `./deploy.sh` (or
  `docker compose up -d --force-recreate`), not `docker compose restart`. The
  `NEXT_PUBLIC_*` values in `web.env` must match `web/.env.build`.
- **`NEXT_PUBLIC_API_URL=http://server:80`** in both web files. The web
  container calls the API server-side. A hostname behind Access would block
  those calls, because they carry no user login.
- **`NEXT_PUBLIC_APP_URL`**, **`PUBLIC_APP_URL`** and **`ALLOWED_ORIGINS`** are
  all `https://app.example.com`.
- **`SUPABASE_SERVICE_ROLE_KEY`** is needed by **both** web and server at
  runtime. Several web routes use a Supabase admin client.
- **Stripe** is cloud-only. Leave the `STRIPE_*` keys unset when self-hosting.

## AI providers and keys

Each tracked prompt has two lists:

- **Platforms** (ChatGPT, Google AI Overviews, Google AI Mode, Gemini,
  Perplexity, Grok, Copilot) are scraped through **Cloro**, which asks the
  consumer apps the way a person would. Needs `CLORO_API_KEY` and credits on
  the Cloro account. When credits run out, the server logs
  `INSUFFICIENT_CREDITS`.
- **Models** call a provider's API directly, with your key: `claude-*` uses
  `ANTHROPIC_API_KEY`, and `gpt-*` and anything else uses `OPENAI_API_KEY`. A
  prompt with a model whose key is missing fails that part of every run.

Analysis (suggestions, topics, competitors, site audit, sentiment) uses the
`*_MODEL` settings in `server.env`, written as `provider/model`:

- `google/...` needs `GOOGLE_GENERATIVE_AI_API_KEY`. The example file defaults
  several models to `google/gemini-...`, so set this key or change those
  models.
- `anthropic/...` and `openai/...` use the keys above.
- `openrouter/...` uses `OPENROUTER_API_KEY` and `OPENROUTER_BASE_URL`. Any
  OpenAI-compatible endpoint works here. For example, an Azure OpenAI resource
  has `OPENROUTER_BASE_URL=https://<resource>.cognitiveservices.azure.com/openai/v1`,
  its key, and models named after its deployments
  (`SENTIMENT_MODEL=openrouter/<deployment>`).

The web app's Chat and agents read `OPENAI_API_KEY` and `ANTHROPIC_API_KEY`
from **`web.env`**. They're separate from the server's, so set them in both
files if you want Chat to work.

## What the restricted API means

Only `/cloro/callback` is reachable from outside, so these features stay off:

- **AI-bot traffic connections** (Cloudflare Worker, Logpush, Vercel drain to
  `/bots/ingest`) can't be created without `PUBLIC_SERVER_URL`.
- **Content-publish webhook callbacks** (`/webhooks/content*`) can't reach the
  server.
- **The AI-traffic tracking snippet** (`/t.js`, `/track/*`), which visitors
  on a brand's website load.
- **External MCP clients and scripts** calling
  `https://app.example.com/api/mcp/*` are stopped by Access unless you give
  them an Access service token or a bypass policy.

To turn one on, add a Bypass for its path on `api.example.com`. For AI-bot
connections, also set `PUBLIC_SERVER_URL=https://api.example.com`. The
tracking snippet in Brand Settings shows `http://server:80/t.js`. Change it to
`https://api.example.com/t.js` when you paste it into a site.

## One-time setup

### 1. Supabase

Create a hosted project in the region you'll run the VM in. Then:

1. **Schema.** From the repo root:
   `npx supabase@2 link --project-ref <SUPABASE_PROJECT_REF> && npx supabase@2 db push`
2. **Authentication → URL Configuration.**
   - Site URL: `https://app.example.com`.
   - Redirect URLs: `https://app.example.com/**`. The wildcard is required.
     Invite emails redirect to `/invite/<token>`, and when a redirect isn't
     allowed, Supabase silently uses the Site URL instead. The invitee then
     signs in with no workspace, goes through setup and gets a workspace of
     their own.
3. **Authentication → Email Templates.** The app verifies email links
   server-side at `/auth/confirm`. Supabase's default templates return the
   session in the URL fragment, which the server can't read. In each template,
   make the link:

   | Template       | Link `href`                                                                                               |
   | -------------- | --------------------------------------------------------------------------------------------------------- |
   | Invite user    | `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite&redirect_to={{ .RedirectTo }}`       |
   | Confirm signup | `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=signup&redirect_to={{ .RedirectTo }}`       |
   | Magic link     | `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=magiclink&redirect_to={{ .RedirectTo }}`    |
   | Reset password | `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&redirect_to={{ .RedirectTo }}`     |
   | Change email   | `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email_change&redirect_to={{ .RedirectTo }}` |

4. **Authentication → SMTP.** Configure a real provider (SES, Resend, Paubox
   and so on). The built-in sender is rate-limited.
5. Optional: create a public storage bucket named `brand-logos`.
6. **Keys**, from Project Settings → API Keys:
   - Project URL: `NEXT_PUBLIC_SUPABASE_URL` (web) and `SUPABASE_URL` (server).
   - Publishable key (`sb_publishable_…`): `NEXT_PUBLIC_SUPABASE_ANON_KEY` (web)
     and `SUPABASE_ANON_KEY` (server).
   - Secret key (`sb_secret_…`): `SUPABASE_SERVICE_ROLE_KEY` in `web.env` and
     `server.env`. Never put it in `web/.env.build`.

### 2. EC2

- Instance: t3.medium or t3a.medium (t3.small at minimum), with
  `PLATFORM=linux/amd64`. Ubuntu 24.04 or Amazon Linux 2023, in the Supabase
  project's region.
- Security group: **no inbound rules**. Outbound is open by default, and
  `cloudflared`, ECR, Supabase and the AI providers all need it.
- IAM instance role: `AmazonEC2ContainerRegistryReadOnly` and
  `AmazonSSMManagedInstanceCore`. Use SSM for shell access and for deploying.
- **Elastic IP: only if a provider allows calls only from known IP
  addresses**, such as an Azure OpenAI resource with network rules. Attach
  one, then add it to that provider's allow list. Without one, the address
  changes whenever the instance stops and starts.

### 3. Prepare the VM

Copy `deploy/ec2/vm-setup.sh` to the VM and run `sudo ./vm-setup.sh`. It:

- installs Docker with the Compose plugin, the AWS CLI and
  `amazon-ecr-credential-helper`;
- points Docker at the credential helper for your ECR registry, which it reads
  from the instance identity document (or set `REGISTRY=...`), for **root and
  the login user (`ubuntu` or `ec2-user`)**;
- adds 2 GB of swap if the instance has 4 GB of RAM or less;
- creates `/opt/ansvisor`.

Log out and back in afterwards so the docker group membership takes effect.
Run `deploy.sh` as the login user. Through SSM, commands run as root, so use
`sudo -iu ubuntu bash -c 'cd /opt/ansvisor && ./deploy.sh'`.

### 4. Cloudflare Tunnel and Access

1. Zero Trust → Networks → Tunnels: create a tunnel and install `cloudflared`
   on the VM with the command Cloudflare gives you.
2. Add two public hostnames. Cloudflare creates the DNS records.
   - `app.example.com` → `http://localhost:3000`
   - `api.example.com` → `http://localhost:8080`
3. Zero Trust → Access → Applications: add these self-hosted apps.
   - `app.example.com`: Allow your users, through your identity provider or by
     email domain. **Everyone you invite to Ansvisor must pass this policy
     too**, or they can't open the invite link.
   - `api.example.com`: Block everyone.
   - `api.example.com/cloro/callback`: Bypass, everyone. Access applies the
     more specific path, so this is the only open route.
4. Cloro: set `CLORO_WEBHOOK_URL=https://api.example.com/cloro/callback` in
   `server.env`. Without it, tracking polls Cloro inline instead. To sign
   deliveries, turn on signing at dashboard.cloro.dev/webhooks and put the
   `whsec_…` secret in `CLORO_WEBHOOK_SECRET` **at the same time**. Changing
   only one of the two breaks delivery, and without the secret the open path
   accepts unsigned posts.

## Build and push (locally)

You need Docker with `buildx`, the AWS CLI signed in to the account, and
about 8 GB of memory free for Docker. `next build` alone takes a 6 GB heap.

```bash
cp web/.env.build.example web/.env.build    # fill in the Supabase URL, publishable key and app.example.com
AWS_ACCOUNT_ID=<ACCOUNT_ID> AWS_REGION=<REGION> \
  ./deploy/ec2/build-and-push.sh             # PLATFORM defaults to linux/amd64; TAG to the short git SHA
```

The script checks `web/.env.build`. It also builds each context once with
`.dockerignore` applied and confirms no env files leak into it. Then it
creates the `ansvisor-web` and `ansvisor-server` ECR repos if they're missing,
logs in to ECR, runs `docker buildx build --push` for both images, and prints
the image URIs. `PUSH=false` builds into your local Docker instead and makes
no AWS calls.

## First run (on the VM)

Copy `docker-compose.yml`, `deploy.sh` and your filled-in `.env`, `web.env` and
`server.env` to `/opt/ansvisor/`. Then, as the login user:

```bash
chmod 600 /opt/ansvisor/*.env /opt/ansvisor/.env
cd /opt/ansvisor && ./deploy.sh
```

Then sign up at `https://app.example.com/sign-up`. The first user creates the
first workspace and becomes its admin. Add everyone else from Settings → Team
→ Invite. Anyone who signs up on their own instead gets a workspace of their
own. (In the database a workspace is a row in `organizations`, and
`profiles.organization_id` says which one a person belongs to.)

## Upgrades

1. **Sync the code.** Fast-forward your fork's `main` to upstream's, then merge
   `main` into `ec2-deployment`. Don't rebase. Conflicts usually come from the
   changes listed in [Where the code comes from](#where-the-code-comes-from):
   keep both sides. Then run `corepack yarn install --frozen-lockfile` in
   `web/`, the typecheck and the tests.
2. **Migrations.** `npx supabase@2 db push --linked --include-all --dry-run`,
   check the list, then run it again without `--dry-run`. `--include-all` is
   needed when upstream adds a migration numbered below one you already have.
   Push migrations **before** deploying new images.
3. **Build:** run `build-and-push.sh`.
4. **Deploy.** On the VM, set `TAG` in `/opt/ansvisor/.env` to the new tag and
   run `./deploy.sh` as the login user.
5. **Check.** The web and server logs are free of errors, the sign-in page
   loads, and a Server Action works (for example, open Settings → Team).

To roll back, set `TAG` back to the previous tag and run `./deploy.sh` again.
Migrations don't roll back, so the older images run against the newer
schema. Old images pile up on a small disk, so run
`docker image prune -f` now and then.

## Troubleshooting

- Logs: `docker compose logs -f server` / `web`.
- **"Couldn't fetch …" in the app:** check the web logs for
  `[aeo-proxy] upstream unreachable`. `NEXT_PUBLIC_API_URL` must be
  `http://server:80`, in `web/.env.build` (then rebuild) and in `web.env`.
- **An invitee ends up in a workspace of their own:** check the Redirect URLs
  wildcard (setup step 1.2) and the Invite user template (step 1.3). A person
  who already has an account doesn't get Supabase's invite email at all. Copy
  the invite link from Settings → Team and send it yourself. They open it
  while signed in and accept.
- **A page's actions all answer 500:** look for an error thrown while a module
  loads, in the web logs. Every Server Action bundled with that module fails
  with it. One known cause is a client created at import time from an env var
  that isn't set.
- **Tracking runs wait a long time for Cloro:** check that
  `https://api.example.com/cloro/callback` is bypassed in Access (a `POST` from
  outside should reach the server, not an Access login page), and look for
  `/cloro/callback` requests in the server logs. Check the Cloro account's
  credits too.
- **A model's runs fail with "… API key is not configured":** set that
  provider's key in `server.env` (see [AI providers and keys](#ai-providers-and-keys)),
  then recreate the container.
- **`cloudflared` problems:** `journalctl -u cloudflared -f`. The tunnel's
  status also appears in the Zero Trust dashboard.
- **An ECR pull fails with "no basic auth credentials":** you ran
  `deploy.sh` as a user without the credential helper (usually root through
  SSM). Run it as the login user. Otherwise, check the instance role and the
  `credHelpers` entry in that user's `~/.docker/config.json`.
- **Sign-in redirects fail:** check the Supabase URL configuration (step 1.2).
- **The web image build runs out of memory:** give Docker more memory. The
  Dockerfile already raises Node's heap for `next build`.
