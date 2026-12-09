# Daily run + dashboard on GitHub Pages

## 1. Create the GitHub repository

The folder is not yet a git repo. Once the repo exists on GitHub (public is fine):

```bash
cd C:\Users\kumar\Documents\DarvasBoxGPT
git init -b main
git add .
git commit -m "Initial DarvasBoxGPT"
git remote add origin https://github.com/kumarkaushaliimu/DarvasBoxGPT.git
git push -u origin main
```

If `git init -b main` is unsupported, use `git init` then `git branch -M main`.

## 2. Enable GitHub Pages

In the repo: **Settings → Pages → Build and deployment**
- Source: **Deploy from a branch**
- Branch: **`gh-pages`** / **`/ (root)`** → Save

The `gh-pages` branch is created automatically by the first workflow run.

## 3. Let the workflow run

`.github/workflows/daily.yml` already does the whole job:

1. Runs **11:30 UTC / 17:00 IST, Mon–Fri** (change the `cron` if needed).
2. `node scan.js --index=500` — fetches OHLCV, updates boxes/trades, writes
   `darvas.json`, `state.json` and `index.html`.
3. Commits those three files back to `main` so state persists between runs.
4. Publishes only `index.html` to the `gh-pages` branch.

You can also trigger it any time from **Actions → Daily Darvas Box scan + Pages deploy → Run workflow**.

Dashboard URL after the first successful run:

```
https://kumarkaushaliimu.github.io/DarvasBoxGPT/
```

## 4. Notes / gotchas

- No secrets or tokens need to be added: the built-in `GITHUB_TOKEN` is used, and
  `permissions: contents: write` is already in the workflow.
- Branch protection on `main` that requires PRs will block step 3; disable it or
  change the workflow to commit to a dedicated data branch.
- GitHub disables scheduled workflows after ~60 days of no repository activity —
  a manual commit or workflow run re-enables them.
- Yahoo Finance data from Actions IPs can occasionally be rate-limited. The scanner
  retries; if a run fails, re-run it manually. `state.json` means no history is lost.
- To change the schedule, edit the `cron` expression (UTC). Useful values:
  `0 11 * * 1-5` = 16:30 IST, `30 11 * * 1-5` = 17:00 IST,
  `0 12 * * 1-5` = 17:30 IST.
- The dashboard is fully self-contained; no server is needed.
