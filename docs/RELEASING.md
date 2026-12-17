# PassTale releases

A release is one HTML file. It is published as `passtale-<version>.html`, together with the HTTP headers the site sends with it (`passtale-<version>-headers.txt`), on the release page of [kldzj/passtale](https://github.com/kldzj/passtale/releases), and served at <https://passtale.kldzj.dev/> by Cloudflare Workers static assets. This document describes how a release is made and protected, and how anyone can check one.

## How a release is made

A signed tag such as `v1.2.3` on `main` starts [the release workflow](../.github/workflows/release.yml):

| Job                        | What it does                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Verify the signed tag      | Runs `scripts/verify-tag.ts` from `main`: the tag is annotated, signed by a security key listed in `.github/allowed_signers` on `main` with a signature that reports user presence and user verification (on those keys, a touch and the PIN), carries its own name inside the signed tag object, matches the `package.json` version, is newer than every other published release, and points at a commit on `main`. |
| Build, Rebuild             | Two jobs on separate runners run `npm ci` and `npm run build`, one in another directory, time zone, locale and umask. `scripts/release-files.ts` checks and stages the output.                                                                                                                                                                                                                                       |
| Builds match               | Fails unless both builds produced identical files.                                                                                                                                                                                                                                                                                                                                                                   |
| Attest provenance          | Signs one [build provenance attestation](https://docs.github.com/en/actions/concepts/security/artifact-attestations) for `passtale-<version>.html` and `passtale-<version>-headers.txt`.                                                                                                                                                                                                                             |
| Publish the GitHub release | Uploads `passtale-<version>.html`, `passtale-<version>-headers.txt` and `SHA256SUMS` (which lists only the page) to a draft, downloads and checks them, checks again that no newer release is published, then publishes.                                                                                                                                                                                             |
| Deploy to Cloudflare       | Waits for approval in the `production` environment, checks that the tag is still the newest published release, then deploys `index.html`, `passtale-<version>.html` and `_headers` with the wrangler version locked in `deploy/`.                                                                                                                                                                                    |
| Verify the live site       | Fetches `/`, `/index.html`, `/passtale-<version>.html` and the page's download link, and compares bytes and headers with the attested release files.                                                                                                                                                                                                                                                                 |

The site does not serve `SHA256SUMS`. A checksum from the same host as the file proves nothing, so the release page carries it instead.

The repository publishes [immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases): once a release is published, its files cannot be changed or deleted, its tag cannot be moved or deleted while the release exists, and GitHub signs a release attestation of the tag, commit and files.

[The monitor workflow](../.github/workflows/monitor.yml) repeats the tag, provenance, live and rebuild checks every day (see [Monitoring](#monitoring)).

### What protects a release

GitHub runs the release workflow as it is in the tagged commit. Whoever can push a `v*` tag could therefore change the workflow, or the scripts it runs, so that a check is skipped. The checks inside the workflow catch mistakes and make tampering visible, but they are not the gate. These are:

1. **Tag ruleset.** Only the maintainer can create, move or delete `v*` tags.
2. **Production environment.** The deploy job needs approval from a required reviewer and may only run for `v*` tags. The Cloudflare API token (`CLOUDFLARE_API_TOKEN`) and account ID (`CLOUDFLARE_ACCOUNT_ID`) are secrets of that environment, so no other job, branch or tag can read them.
3. **The reviewer's own check.** Before approving, the reviewer verifies the signed tag on their own machine, against their copy of `main` and the commit GitHub shows for the run rather than anything the run printed.
4. **Independent verification.** Users and the monitor check the attestation against the release workflow, the tag and the signed commit, and can rebuild the file from source.

The tag job checks out `main` a second time and runs the verifier and key list from there, so a tagged commit cannot add its own key or weaken the verifier. It does not stop a tagged commit that edits the workflow to skip the job, which is why the four gates above matter.

### Which jobs run which code

Every job on a GitHub-hosted runner gets a fresh machine, and code running in a job controls that whole machine, including other steps of the same job. So the checks from `main` never run in a job that runs code from the release, and no job that holds a write permission or the Cloudflare token runs code that is trusted less than the release itself. Jobs pass on only digests and the release files, which later jobs check and never run. A test in `tests/release.test.ts` enforces these rules for all workflows.

Release workflow:

| Job                   | Code it runs                                                                                                 | Permissions and secrets                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| Verify the signed tag | `verify-tag.ts` from `main`; the tag's files are only data                                                   | read contents                                             |
| Build, Rebuild        | The release: `npm ci`, `npm run build`, `release-files.ts`                                                   | read contents                                             |
| Builds match          | Shell on the two builds' digests                                                                             | none                                                      |
| Attest provenance     | Shell and the pinned attestation action, on the release files                                                | OIDC token, write attestations                            |
| Publish               | Shell and `gh`, on the release files                                                                         | write contents                                            |
| Deploy                | The wrangler locked in the release's `deploy/`, installed without install scripts; `gh` to list the releases | read contents, Cloudflare token and account ID (approved) |
| Verify the live site  | `verify-live.ts` from `main`                                                                                 | read contents                                             |

The deploy job is the one place a secret meets code from the release. That code is the release's own pinned deploy tool, which the reviewer approves together with the release.

Monitor workflow:

| Job                             | Code it runs                                                                                                                                                                             | Permissions and secrets        |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Live site matches the release   | `verify-tag.ts` and `verify-live.ts` from `main`; downloads the release files and checks them and the attestations of the files and the immutable release; runs nothing from the release | read contents and attestations |
| Rebuild the release             | The release: `npm ci` and `npm run build` of the verified commit; reports three digests                                                                                                  | read contents                  |
| The rebuild matches the release | Shell comparing those digests with the attested page and headers                                                                                                                         | none                           |
| Open an alert issue             | `gh` only                                                                                                                                                                                | write issues                   |

## Signing keys

Release tags are SSH-signed with keys made on four hardware security keys, which never let a private key out. Each signature needs the device, its PIN and a touch, so no key can sign unattended. [`.github/allowed_signers`](../.github/allowed_signers) lists them, and `scripts/verify-tag.ts` reads that file from `main`, never from the tagged commit. A tag signed by any of them verifies, so a lost or broken device neither stops releases nor calls for a new key. The verifier also reads the flags each signature carries and accepts a tag only if they report both user presence and user verification, so a signature made without them, or by a key that cannot report them, does not verify. The flags do not say how the key checked the user. These keys have no fingerprint reader: on them, presence is a touch and verification is always the PIN.

| Key   | Fingerprint                                          |
| ----- | ---------------------------------------------------- |
| Key 1 | `SHA256:O6BjIDKoJ7XYBnUhsIRd+GUcJ24fnE/6giYAonz1hJs` |
| Key 2 | `SHA256:s9GxfvS3PqqEF/8jBSr/rX0MrcVmFaxjjJ2seywB5ik` |
| Key 3 | `SHA256:/Hza/3PtCREEyCaG24QoBCuGUQrB8d67OFV0ttk0nj0` |
| Key 4 | `SHA256:f76OVZPFK8WRD4rdrBmYMDfgzR9Aqr5i5LRE8BdTxbg` |

The same fingerprints are published outside GitHub at <https://kldzj.dev/keys>, so a release can be checked against a second source.

A retired key keeps its line with `valid-before`, so the tags it signed earlier still verify. That date is checked against the tag's own timestamp, which the signer sets, so it only retires a key that is still in the maintainer's hands. A key that may be compromised is removed instead: tags it signed then fail verification, and a new release signed with another key takes their place. Every change to the file is reviewed like a change to the release workflow, and `git log -p -- .github/allowed_signers` shows all of them.

## Verify a release

Anyone can check a downloaded `passtale-1.2.3.html` before opening it. Each check is independent; the later ones need more tools and give more assurance.

1. **Digest.** Download `SHA256SUMS` from the same release and run `sha256sum -c SHA256SUMS` (Linux) or `shasum -a 256 -c SHA256SUMS` (macOS). This catches a damaged or swapped download, but both files come from GitHub. For a source outside GitHub and Cloudflare, compare the digest with the post for that release on X by [@k1dzj](https://x.com/k1dzj) (with the digit one, not the letter l).

2. **Signed tag.** In a clone of the repository, check the tag against the keys on `main`:

   ```sh
   git clone https://github.com/kldzj/passtale && cd passtale
   npm run verify:tag -- v1.2.3 --released /dev/null
   ```

   The verifier prints the fingerprint of the key that signed the tag, which must be one of those under [Signing keys](#signing-keys). `--released /dev/null` skips the version order check, which only matters when releasing.

3. **Provenance.** With the [GitHub CLI](https://cli.github.com/), check that this repository's release workflow built the file from that tag and commit on a GitHub-hosted runner:

   ```sh
   gh attestation verify passtale-1.2.3.html --repo kldzj/passtale \
     --signer-workflow kldzj/passtale/.github/workflows/release.yml \
     --source-ref refs/tags/v1.2.3 --source-digest "$(git rev-parse 'v1.2.3^{commit}')" \
     --deny-self-hosted-runners
   gh release verify-asset v1.2.3 passtale-1.2.3.html --repo kldzj/passtale
   ```

   The second command checks GitHub's attestation for the immutable release. The same two commands work for `passtale-1.2.3-headers.txt`.

4. **Rebuild.** Build the tag yourself and compare byte for byte. This needs Node.js 24 (22.18 or later also works) and npm, and does not trust GitHub's build at all:

   ```sh
   git checkout v1.2.3
   npm ci
   npm run verify -- ~/Downloads/passtale-1.2.3.html
   ```

### Check the live site

To check the live site against a release, download `SHA256SUMS` and `passtale-1.2.3-headers.txt` from the release, verify the headers file as in step 3, and run this in a clone of the repository (no `npm ci` needed):

```sh
npm run verify:live -- https://passtale.kldzj.dev/ ~/Downloads/SHA256SUMS --headers ~/Downloads/passtale-1.2.3-headers.txt
```

After building the same tag yourself, `npm run verify:live -- https://passtale.kldzj.dev/ dist/SHA256SUMS` checks against your own build instead. Give it the page URL ending in `/` or `/index.html`.

- **What it fetches:** `/`, `/index.html`, `/passtale-1.2.3.html` and the download links of `/` and `/index.html`, each resolved from wherever that page ended up, as a browser would. It follows the redirects browsers follow (301, 302, 303, 307 and 308) on the same origin.
- **How often:** three times each, with `Accept-Encoding: identity`, `gzip` and `br`, since a server may keep a copy for each coding and a browser gets whichever its request selects.
- **What must match:** every body equals the release, every header in the headers file has its exact value, and each page is `text/html` with no charset other than UTF-8 and no `Content-Disposition`.
- **What else fails:** a cookie or a `Refresh` header on any response, redirects included; a redirect with more than one `Location` header, which browsers refuse; a body compressed in any way but one gzip member or one br stream, which browsers decode alike; a response that does not parse; a body over 64 MiB; and a `Location` with a control character, a byte outside ASCII, or a scheme other than http or https.
- **What it points out:** headers on any response that change browser behaviour, such as `nel` or `speculation-rules`.
- **Exit codes:** 0 match, 1 difference, 2 bad arguments, 3 unreachable.

## Monitoring

The monitor runs every day at 06:17 UTC and can be started by hand. It verifies the latest release's tag and provenance, checks GitHub's attestation of the immutable release, compares the bytes and headers the site serves with the release files, and rebuilds the release from source. Any difference, or a check that cannot complete, opens or updates a public issue titled "Live site check failed". What each failure means:

- **A header differs, is missing or is new.** A hosting setting most likely changed.
- **The live bytes differ.** The site may serve something other than the release.
- **The tag or provenance check fails.** The release, `main` or the signing keys changed.
- **The immutable release check fails.** GitHub has no release attestation for the latest release, or a file no longer matches it.
- **The rebuild does not match.** The source of the release no longer builds the published files.
- **The latest release is not deployed.** The site still serves an earlier release.

While such an issue is open and unexplained, treat the live site as untrusted and use an offline copy verified as above.

## Hosting

The site runs on Cloudflare Workers static assets, configured in [`deploy/`](../deploy), whose wrangler version is locked and installed without install scripts. It serves `index.html`, `passtale-<version>.html` and the headers in `_headers`. `/index.html` redirects to `/`, every other path answers 404, and the `workers.dev` address and preview URLs are off. Cloudflare features that rewrite responses stay off for the hostname, and the page's `Cache-Control: no-store, no-transform` asks Cloudflare not to change it. Neither is taken on trust: the monitor and `npm run verify:live` compare every byte and header with the release.
