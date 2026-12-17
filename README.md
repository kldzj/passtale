# PassTale

PassTale creates passphrases and random character passwords in the browser. A private memory trail turns each pair of words into a scene. Typing practice moves from a visible reference to an exact match from memory. Character passwords use short visual groups. The interface and the word list can be switched between English and German independently; switching the interface keeps the result. The German list writes umlauts as ae, oe and ue and ß as ss.

PassTale is published only at <https://passtale.kldzj.dev/> and <https://github.com/kldzj/passtale>. A copy anywhere else may be modified; see [Official copies](SECURITY.md#official-copies).

Use the pause button next to the theme switch (on phones, under the page) to stop the landscape animation for this tab. Motion also pauses while the practice field has focus, a dialog is open or the tab is hidden. With reduced motion or forced colors enabled, the scene stays still and the button is hidden.

## Use it offline

1. On a trusted HTTPS copy of the site, choose **Use offline** (**Offline** on phones), then **Download PassTale**. The download is the original, blank application. It contains the fonts, illustrations and dictionaries. Using your browser’s “Save page” on a live session could capture sensitive content.
2. Optionally, for extra assurance, check the download before opening it against its release on [GitHub](https://github.com/kldzj/passtale/releases). GitHub builds every release from the public source and attests the build, so the `SHA256SUMS` file there does not depend on the website you downloaded from. Run the command below in the download folder and compare all 64 hexadecimal characters, ignoring case, with the line for the file. Discard a file that differs. A checksum supplied only by the same host cannot establish authenticity. The digest of every release is also posted on X by [@k1dzj](https://x.com/k1dzj) (with the digit one, not the letter l), outside GitHub and Cloudflare.
3. Disconnect the device, open the downloaded `passtale-<version>.html` in a current browser with JavaScript enabled, and generate a **new** result offline. No server, extensions, packages or account are required. If a phone opens a file preview that cannot run JavaScript, open it in a browser that supports local HTML files or use a desktop browser.

| System             | Command                                            |
| ------------------ | -------------------------------------------------- |
| Linux              | `sha256sum passtale-*.html`                        |
| macOS              | `shasum -a 256 passtale-*.html`                    |
| Windows PowerShell | `Get-FileHash .\passtale-*.html -Algorithm SHA256` |

The file name carries the release version, which is also shown under **Use offline**. Match the digest against the one published for that version. [Verify a release](docs/RELEASING.md#verify-a-release) also shows how to check the signed release tag, the build provenance, and a rebuild from source.

If you built from reviewed source yourself, open `dist/index.html` directly. Its SHA-256 digest is in `dist/SHA256SUMS`. Offline use avoids loading fresh code on each visit. It still requires a trustworthy file, browser, keyboard and device.

## Practice safely

- Choose a configuration that the target service accepts. A new separator, the **Capitals and a digit** option or another word count writes the same words again and only draws what is new (a random symbol for each separator, the digit, a word at the end). Fewer words remove the last ones, and more words bring them back. **Regenerate**, the word list and the character sets replace the result. **Passphrase** and **Password** each keep their own result and their own **Undo**, which steps back through the last 10 changes in that mode. Undo only changes how a passphrase is written and never draws a part of it again. The steps are kept in memory only, end when practice starts, so the practised result stays, and go with the session. Take a fresh draw as given; a word may appear twice, because every word is drawn on its own from the whole list. Check any length limit before saving and never truncate the result.
- Some sites insist on capital letters and digits. **Capitals and a digit** starts every word with a capital letter and adds one random digit at the end. The capitals follow a fixed rule, so they add no strength; the digit adds about 3 bits. Leave it off where a site accepts plain words.
- Use a unique password for each account. Save it securely in your password manager before leaving the page. Copying is optional and may leave a copy in clipboard history or sync it to other devices.
- **Practice** has three steps on one trail of places. **Picture it** shows a story (for character passwords, **Learn the groups** shows short groups). Treat both like the password itself. **New story** changes the scenes without changing the secret, and the places stay the same for every result of that length. **Fill the gaps** shows each place's scene with one word left out, and each character group's first half. On a narrow screen the whole passphrase with the same gaps also sits right above the field, so the places can scroll away while you type. **From memory** asks for the whole password while the trail shows only the places and an empty slot per word. Capitalization, separators and spaces count. With random symbols, every step that shows a scene, a hint included, also shows the place's words in typing order with each symbol as its own chip.
- **Check** marks each place or group and names the ones to look at again. A place shows as right only when its text is exactly right: a place whose words are right but whose capitals, umlauts or separators are not is marked **Check capitals**, **Check umlauts**, **Check separators**, **Check symbols** or **Check spaces**, and the summary explains the rule once. A digit typed where a symbol belongs, as when Shift is missed, counts as a separator slip, and a wrong or missing final digit is named on its own. In the gaps step a miss keeps the text to fix, with the caret at its end; from memory it is selected to type again. Choosing a place's **Hint** opens its scene without the words, then first letters, more letters and finally the words. Any hint, paste or drop makes the round practice with help, and another round without help follows. The browser’s **Back** and **Forward** move between the steps; Back from the first step returns to the generator. While the result stays the same, **Practice** continues at the furthest step reached. **Practice**, **Continue** and **Practice again** show a hidden result, since asking to practise is asking to see it; if it is hidden again during **Picture it**, a **Show passphrase and story** button stands where the trail goes. On the success screen, **Copy** copies the result without showing it, and **Show the result** beside it shows it only when asked. If the browser refuses to copy, the shown result can be selected right there. **Practice again** repeats recall, **Back to generator** returns with the result hidden, and **Done – clear this page**, the quietest and last action, ends the session. If the result was neither copied nor shown on that screen, its first tap asks **Clear without saving?** and a second tap clears; Escape, a tap elsewhere or a few seconds put it back. **Clear this page**, under the page and in **Security**, drops every result and the practice state. The app cannot erase other copies or guarantee memory erasure.
- To make it stick, recall the password privately tomorrow, in 3 days, in a week and in 3 weeks, and check it: unlock your password manager with it, or compare with your saved copy. The optional calendar file holds these 4 reminders and no part of the password. Never type a password you already use into PassTale. It stores no verifiers, hints or progress for future sessions.

See [Security and randomness](SECURITY.md) for what the estimates assume and how to review the code.

## Build and test

Use Node.js 24 LTS and npm. The build runs locally. Only the development tools need installation. The project `.npmrc` stops dependencies from running install scripts. With an npm version that supports its `min-release-age` setting, `npm install` and `npm update` also only pick package versions that have been public for at least a week. Older versions ignore the setting with a warning. `npm ci` installs the reviewed lockfile as it is.

```sh
npm ci --ignore-scripts
npm run build
npm run dev
```

The development server binds to `127.0.0.1:5173` by default and builds the document on each page request. Refresh after editing. To use another port, run `npm run dev -- --port 5180`. Use `npm start` for one build in memory at startup.

```sh
npx playwright-core install firefox chromium
npm run check
npm run format:check
```

The browser installation is needed only for development tests. `npm run check` type-checks, runs the unit tests, rebuilds and runs the browser suites: `tests/site.browser.ts` and `tests/release.browser.ts` in Playwright Firefox, and `tests/chromium.browser.ts` in Playwright Chromium. The site suite answers hosted-path requests inside Playwright for a reserved test origin, without a network. The Chromium and release suites serve the built files from a temporary server on `127.0.0.1`, because the back/forward cache and real response headers need HTTP. Set `PASSTALE_CHROMIUM` to the path of a Chromium binary to use that one instead. Clipboard tests use a substitute and never read the operating system clipboard. Run `npm test` for just the unit tests and `npm run test:e2e` for just the browser suites.

## Deploy

Serve the contents of `dist/` on a dedicated HTTPS origin. No server-side application, external assets or environment variables are needed. Redirect plain HTTP to HTTPS. `dist/_headers` also sends `Strict-Transport-Security`, so browsers refuse plain HTTP after the first secure visit. It leaves out `includeSubDomains` because that would also force HTTPS on every subdomain of the host; add it with `preload` only when that is true. Domains on the HSTS preload list, such as every `.dev` and `.app` domain, are protected from the first visit. Host the page at a directory URL ending in a slash or directly at `index.html`. Deploy `passtale-<version>.html` from `dist/` next to it: the download link fetches that file, which has the same bytes under the release’s name, so a page left open across a deployment never hands out a newer file under an older name.

- Keep `index.html` byte-for-byte unchanged. Disable HTML rewriting, script injection, analytics, automatic translation and third-party widgets on this origin. Transport compression is fine.
- Apply `dist/_headers` on hosts that support that format, such as Cloudflare Workers static assets, Cloudflare Pages and Netlify. GitHub Pages cannot send custom headers. On other hosts, configure equivalent response headers using the generated values. Regenerate the script and style hashes with every build. The file also has a CSP meta tag. Frame protection needs HTTP headers.
- Build each release from a clean checkout in a fresh environment, running only `npm ci` and `npm run build`. Development tools such as Prettier, TypeScript and Playwright run with your permissions, so do not release from a tree where they ran. The build is reproducible: an independent rebuild of the same source must give the same digest.
- Publish the SHA-256 digest of the reviewed artifact through an independently authenticated channel. The adjacent checksum file helps detect accidental changes.
- Before sharing a release, verify the HTTPS response headers, compare the served bytes (`curl -s https://your-host/ | sha256sum`) and the downloaded bytes with the build, and reopen the saved file disconnected. Test both languages and orientations on the devices you support. Keep old offline copies up to date by repeating the verification procedure. `npm run verify:live -- https://your-host/ dist/SHA256SUMS` compares the served pages and headers with a build.
- The official site is released by the workflows in `.github/workflows/`. [docs/RELEASING.md](docs/RELEASING.md) describes how a release is signed, built twice, attested, published, deployed and monitored, and how to verify one.

## Add a word list

1. Add a UTF-8 file named after its lowercase two- or three-letter language code, such as `src/dictionaries/fr.txt`. The build discovers it automatically. The selector uses the browser’s localized language name. Adding a list does not require adding a new interface translation.
2. Use 2,048–65,536 distinct words, one per line, sorted by ASCII code point. Each entry must match `^[a-z]{3,16}$`. Prefer short familiar singular nouns that are easy to picture. Keep the provenance and redistribution terms of contributed lists with the project.
3. Use a single consistent spelling convention. German uses `ae`, `oe`, `ue` and `ss` for umlauts and ß, and `src/lists.ts` names that rule so the app explains it beside the list and in practice. Check uniqueness **after** transliteration. Excluding punctuation and spaces keeps every word boundary unambiguous. Adding other scripts would require reviewing Unicode normalization, keyboard behavior and the separator rules.
4. Run `npm run check` and try the new list with every separator and every interface language. The build fails on invalid entries, duplicates or ordering errors. The strength calculation uses the actual list size, including sizes that are not powers of two.

The two bundled lists were composed for PassTale. They each contain 2,048 entries. Lists are bundled at build time so no dictionary request can disclose the selected language.

## Add an interface language

1. Add a module named after the language’s lowercase two- or three-letter code, such as `src/locales/fr.ts`. Start from a copy of `src/locales/de.ts`, which is typed like every catalog but English, and translate from `src/locales/en.ts`, whose strings define the keys. A catalog holds all of a language’s copy: page strings, stories, practice feedback, strength explanations, spelling advice and reminders. Feedback and explanations are functions, so grammar and word order stay with the language.
2. Register it in `src/locales/index.ts`. The language picker lists languages in that order, by the catalog’s own `name`. A browser whose base language has a catalog starts in it, and with the word list of the same code if there is one, otherwise English.
3. Run `npm run check`. The compiler rejects a catalog that leaves anything out, and nothing falls back to English. The tests check that every catalog keeps the `{step}` and `{word}` placeholders and the `|` word slots of each story line, and that no code outside `src/locales/` names a language.
4. Try practice in the new language with every separator, with capitals and a digit, and with passwords.

## Project guide

| Path                                                | Purpose                                                               |
| --------------------------------------------------- | --------------------------------------------------------------------- |
| `src/generator.ts`                                  | Random sampling, generation policies and entropy                      |
| `src/memory.ts`                                     | Trail route, scenes, character grouping and strength facts            |
| `src/practice.ts`, `src/trail.ts`                   | Practice trail, place-by-place grading, hint ladders and gaps         |
| `src/main.ts`, `src/dom.ts`                         | In-tab state, interactions, focus and rendering                       |
| `src/locales/`                                      | One complete catalog of copy per interface language, and the registry |
| `src/lists.ts`                                      | Default word list and each list’s spelling rule                       |
| `src/index.html`, `src/styles.css`, `src/icons.svg` | Page template, responsive themes and controls                         |
| `src/landscape.html`, `src/landscape.css`           | Illustration framing, animated birds, starlight and chimney smoke     |
| `scripts/dictionaries.ts`, `scripts/build.ts`       | Word-list validation, self-contained artifact and security headers    |
| `tests/`                                            | Generator, mnemonic, privacy, accessibility and browser checks        |

## License

PassTale is released under the [MIT License](LICENSE). It bundles Schibsted Grotesk, Source Serif 4 and JetBrains Mono under the SIL Open Font License (`src/assets/*-OFL.txt`), and the GitHub mark from Primer Octicons under the MIT License (`src/assets/octicons-MIT.txt`). The built HTML file carries all of these notices, PassTale's own included.
