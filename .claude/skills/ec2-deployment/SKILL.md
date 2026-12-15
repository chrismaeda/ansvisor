---
name: ec2-deployment
description: Set up, upgrade, deploy, operate or debug this fork's self-hosted Ansvisor deployment on EC2 (Docker Compose, images in ECR, Cloudflare Tunnel, hosted Supabase). Use when the user asks to deploy, build or push images, sync with upstream, run migrations, check the VM or its env files, configure Supabase auth or email templates, fix invites or sign-in, clean up users or workspaces, or set up a new deployment for another company.
---

# EC2 deployment

Read these two files before acting:

1. `deploy/ec2/README.md`: the design, the placeholders, and the manual steps.
2. `deploy/ec2/RUNBOOK.md`: commands for each procedure (new deployment,
   upgrade, build, deploy, checks, Supabase auth, invites and cleanup), and
   the failures already seen with their fixes.

Follow the runbook's ground rules:

- Ask the user before anything that changes AWS, Supabase, Cloudflare or the
  VM.
- Never print secrets.
- Run exactly one server.
- Deploy as the VM's login user.
- Never commit real env files.

Collect the facts listed under "Facts to collect first" (hostnames, Supabase
ref, AWS account and region, instance id) before running anything that needs
them. Ask the user for any you can't find.
