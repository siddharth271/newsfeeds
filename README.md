# Litz news pipeline

Fetches tech news feeds, keeps publishers' original headlines, groups coverage of the
same event, ranks stories, and writes the JSON files the Litz app reads. It needs no AI,
no API keys and no server of its own.

## Run it locally

```
npm ci
npm test
npm run build
```

Feeds appear in `dist/`. `manifest.json` lists the run time, story counts and any feeds
that failed. If too few sources respond, the run exits with an error and leaves the
previous `dist/` untouched.

## Change the sources

Edit `sources.json`. Each entry has a `name`, `url`, `category` and `weight` (higher ranks
more strongly). `classify: true` routes a general outlet's stories to a topic by headline.
`role: "signal"` feeds never appear in the app; they only boost stories they link to.

## Automate it for free

This folder is published as its own **public** GitHub repo, `siddharth271/newsfeeds`.
Public repos get free Actions minutes and free GitHub Pages hosting, with no payment
setup. Feeds are served from `https://siddharth271.github.io/newsfeeds/static`.

1. In the repo, open **Settings > Pages** and set **Source** to **GitHub Actions**.
2. Run the **Publish feeds** workflow, or wait for its schedule.

### Keep it on time with cron-job.org

GitHub runs the 15-minute schedule hours late on quiet repos; in late 2026 it ran about
once a day. cron-job.org (free, email sign-up, no card) starts the workflow on time instead:

1. On GitHub, open **Settings > Developer settings > Fine-grained tokens** and create a
   token with access to **only** `siddharth271/newsfeeds`, permission **Actions: Read and
   write**, and an expiry of one year.
2. On cron-job.org, create a job:
   - URL: `https://api.github.com/repos/siddharth271/newsfeeds/actions/workflows/publish.yml/dispatches`
   - Schedule: every 15 minutes
   - Advanced: method **POST**, body `{"ref":"main"}`, and headers
     `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`,
     `X-GitHub-Api-Version: 2022-11-28`
   - Notifications: on failure, so an expired token emails you
3. Use **Test run**. GitHub answers `204`, and a new run appears under **Actions**.

A failed workflow run emails the repo owner. If the token expires or GitHub refuses the
request, cron-job.org emails you. The app keeps showing the last good feed, and warns in
red when its newest story is over six hours old.

### Alternative: Cloudflare Worker

`worker/` does the same job and also opens a `stale-feed` issue when feeds are over two
hours old. It needs a Cloudflare account (the Workers free plan asks for no card) and a
token that also has **Issues: Read and write**. From `worker/`, with
`CLOUDFLARE_ACCOUNT_ID` set:

   ```
   npx wrangler deploy
   npx wrangler secret put GITHUB_TOKEN
   ```

Use either cron-job.org or the Worker, not both.

## Privacy policy

`site/privacy.html` is published at `https://siddharth271.github.io/newsfeeds/privacy.html`
and linked from the app's Settings and the Play Store listing. Update it if the app ever
starts sending data anywhere.
