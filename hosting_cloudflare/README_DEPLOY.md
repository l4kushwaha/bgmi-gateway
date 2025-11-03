# Deploy Gateway to Cloudflare Workers (BGMI Market)

This folder contains a Cloudflare Worker gateway that proxies `/api/<service>` to your microservices.
It mirrors the original Flask `gateway/app.py` behavior.

## Prerequisites
- Node.js + npm
- Wrangler CLI (`npm i -g wrangler`)
- Cloudflare account

## Steps

1. Login to Cloudflare:
```bash
wrangler login
