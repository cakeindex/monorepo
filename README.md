# $CAKE

Turborepo monorepo for the $CAKE Cloudflare Workers application.

## Workspace

- `workers/www-cakeindex`: Next.js 16 application deployed through the OpenNext Cloudflare adapter as the `www-cakeindex` Worker.
- Production custom domain: `cakeindex.com`.

## Requirements

- Node.js 20.9 or newer
- Bun 1.3.0 or newer
- A Cloudflare account containing an active `cakeindex.com` zone

## Development

```bash
bun install
bun run dev
```

`bun run dev` uses the Next.js development server. To test in the Cloudflare Workers runtime, run:

```bash
bun run preview
```

## Deployment

Authenticate Wrangler and deploy from the repository root:

```bash
cd workers/www-cakeindex
bunx wrangler whoami
cd ../..
bun run deploy
```

The Wrangler configuration declares `cakeindex.com` as a Custom Domain. Cloudflare creates the DNS record and certificate during deployment. The zone must already be active in the deploying account, and the hostname cannot have a conflicting CNAME record.
# monorepo
