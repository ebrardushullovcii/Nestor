# Nestor website

The public landing page, live at https://trynestor.netlify.app. Plain HTML, CSS and JS with no build step and no `package.json`, so the pnpm workspace ignores it.

- `index.html`, `style.css`, `script.js`: the page.
- `assets/film/`: the two voiced films (`nestor`, `tuesday`), the silent clips the page plays (`app-loop`, `app-loop-small` on phones, and `step-1` to `step-6` in light and dark), a still for each, and three pictures of the interview helper (`before`, `during`, `after`). They always show the whole app window. Everything on screen is the real app with made-up people, jobs and companies.
- `assets/fonts/`: Newsreader and Hanken Grotesk, self-hosted under the Open Font License.
- The two "Get early access" forms post to Netlify Forms (`early-access`). Submissions are in the Netlify dashboard under the `nestor` project, in Forms.
- `netlify.toml`: publishes this folder as-is and skips deploys for commits that don't touch it.

Preview locally with any static server, for example `python3 -m http.server` in this folder.
