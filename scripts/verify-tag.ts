// Checks a release tag before anything is built from it. The release workflow
// runs this script from a checkout of the protected main branch, not from the
// tagged commit, and the reviewer of a production deploy runs it locally:
//
//   released=$(mktemp)
//   gh api --paginate 'repos/kldzj/passtale/releases?per_page=100' \
//     --jq '.[] | select(.draft | not) | .tag_name' > "$released" &&
//     npm run verify:tag -- v1.2.3 --released "$released" --commit <sha>
//
// The release list goes to a file first: through a pipe, a failed gh would
// look like an empty list, which means nothing has been released yet.
//
// The tag must be annotated, named v<package.json version>, newer than every
// other published release, point at a commit on the trusted branch and carry a
// good SSH signature from a key listed in .github/allowed_signers there, never
// in the tag's own tree. A key list without keys fails every tag. The signed
// tag object must name itself <tag> and point at a commit, so a signature made
// for one name cannot be reused under another.
//
// The key must be a FIDO security key, and its signature must report both user
// presence and user verification. The flags say that the key checked the user,
// not how: by a touch, a PIN or a biometric, depending on the device. The key
// signs those flags along with the data, but ssh-keygen -Y verify does not
// require them and allowed_signers has no option that would, so this script
// reads them from the signature git verified.
//
// The trusted branch is refs/remotes/origin/main, as a fetch from GitHub leaves
// it, and is named in full: git looks up a short name such as origin/main in
// refs/tags/ and refs/heads/ first, so anyone who can push a tag could shadow it.
//
// Exit codes: 0 the tag is good, 1 it is not, 2 bad arguments or input.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const RELEASE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SIGNERS_PATH = '.github/allowed_signers';
const TRUSTED = 'refs/remotes/origin/main';
// A full ref name or object id: neither goes through git's short-name lookup.
const FULL_NAME = /^(?:refs\/[^\s:^~]+|[0-9a-f]{40}|[0-9a-f]{64})$/;
const SIGNATURE_BEGIN = '-----BEGIN SSH SIGNATURE-----';
const SIGNATURE_END = '-----END SSH SIGNATURE-----';
// FIDO key types from OpenSSH's PROTOCOL.u2f. Their signatures carry the flags
// of the security key's authenticator data.
const SECURITY_KEY_TYPES = ['sk-ssh-ed25519@openssh.com', 'sk-ecdsa-sha2-nistp256@openssh.com'];
const USER_PRESENCE = 0x01; // such as a touch
const USER_VERIFICATION = 0x04; // such as a PIN or a biometric

const USAGE = `Usage: node scripts/verify-tag.ts <tag> --released <file | -> [options]

  --released <file>     published release tags, one per line (- reads stdin,
                        where a failed command before the pipe looks empty).
                        The tag must be newer than all of them except itself.
                        An empty file means nothing has been released yet.
Options:
  --trusted <ref>       the protected branch, as a full ref name or a commit id
                        (default: ${TRUSTED}). Its ${SIGNERS_PATH}
                        lists the keys, and the tagged commit must be on it.
  --commit <sha>        require the tag to point at this commit`;

export class Rejected extends Error {}
class UsageError extends Error {}
class Malformed extends Error {}

function git(args: string[]): { ok: boolean; out: string; stdout: string } {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  return {
    ok: result.status === 0,
    out: `${result.stdout}${result.stderr}`.trim(),
    stdout: result.stdout,
  };
}

// The header of an annotated tag object (git cat-file tag): object, type, tag
// and tagger. The signature covers these lines.
export function tagHeader(text: string): Map<string, string> {
  const header = new Map<string, string>();
  for (const line of text.split('\n')) {
    if (!line) break;
    const space = line.indexOf(' ');
    if (space > 0 && !header.has(line.slice(0, space))) {
      header.set(line.slice(0, space), line.slice(space + 1));
    }
  }
  return header;
}

// "Name <email> 1765930923 +0100" as "Name <email>, 2025-12-17 01:22:03 +0100".
export function formatTagger(tagger: string): string {
  const match = /^(.*) (\d+) ([+-])(\d\d)(\d\d)$/.exec(tagger);
  if (!match) return tagger;
  const offset = (match[3] === '-' ? -1 : 1) * (Number(match[4]) * 60 + Number(match[5]));
  const local = new Date((Number(match[2]) + offset * 60) * 1000).toISOString();
  return `${match[1]}, ${local.slice(0, 10)} ${local.slice(11, 19)} ${match[3]}${match[4]}${match[5]}`;
}

// Non-comment lines of an allowed signers file. ssh-keygen checks their format
// during verification; this only tells a placeholder from a key list.
export function signerEntries(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

const parse = (tag: string) => RELEASE_TAG.exec(tag)?.slice(1).map(Number);

// The highest published release other than this tag, or null if there is none.
// Names that are not release tags cannot be compared and are skipped.
export function newestOtherRelease(tag: string, released: string[]): string | null {
  let newest: { tag: string; parts: number[] } | null = null;
  for (const name of released.map((line) => line.trim()).filter(Boolean)) {
    const parts = parse(name);
    if (!parts || name === tag) continue;
    if (!newest || compare(parts, newest.parts) > 0) newest = { tag: name, parts };
  }
  return newest?.tag ?? null;
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

// The commit a full ref name or object id stands for. show-ref --verify takes
// exactly the ref it is given, and every later check uses the commit id, so the
// key list and the branch the tag must be on are one and the same commit.
export function resolveTrusted(ref: string): string {
  if (!FULL_NAME.test(ref)) {
    throw new Rejected(`${ref} is not a full ref name like ${TRUSTED} or a commit id`);
  }
  const object = ref.startsWith('refs/')
    ? git(['show-ref', '--verify', '--hash', ref])
    : { ok: true, out: ref };
  const commit = object.ok && git(['rev-parse', '--verify', '--quiet', `${object.out}^{commit}`]);
  if (!commit || !commit.ok) throw new Rejected(`There is no commit ${ref} in this repository`);
  return commit.out;
}

// OpenSSH's SHA256 fingerprint of a public key blob, as ssh-keygen -l prints it.
export function fingerprint(publicKey: Uint8Array): string {
  return `SHA256:${createHash('sha256').update(publicKey).digest('base64').replace(/=+$/, '')}`;
}

// The SSH wire encoding of RFC 4251. Every read is bounds-checked and end()
// fails on leftover bytes, so a blob reads in exactly one way.
function wire(bytes: Buffer) {
  let offset = 0;
  const take = (length: number) => {
    if (length > bytes.length - offset) {
      throw new Malformed('a field runs past the end of its data');
    }
    offset += length;
    return bytes.subarray(offset - length, offset);
  };
  const uint32 = () => take(4).readUInt32BE(0);
  const string = () => take(uint32());
  return {
    take,
    byte: () => take(1)[0]!,
    uint32,
    string,
    // A key or signature type: printable US-ASCII without commas (RFC 4251, section 6).
    name: () => {
      const name = string().toString('latin1');
      if (!/^[\x21-\x2b\x2d-\x7e]{1,64}$/.test(name)) throw new Malformed('a type is not a name');
      return name;
    },
    end: () => {
      if (offset !== bytes.length) throw new Malformed('bytes follow its last field');
    },
  };
}

// The signature block git verify-tag hands to ssh-keygen. git splits a tag
// object at the last line that starts a signature; any line starting
// "-----BEGIN " counts here, a superset of git's markers, so a block accepted
// here is the one git verified and not an earlier copy in the tag message. The
// armor is read more strictly than ssh-keygen reads it, so both decode the
// same bytes.
function signatureBlob(object: string): Buffer {
  const lines = object.split('\n');
  let begin = -1;
  lines.forEach((line, index) => {
    if (line.startsWith('-----BEGIN ')) begin = index;
  });
  if (begin < 0 || lines[begin] !== SIGNATURE_BEGIN) {
    throw new Malformed('the tag object does not end in an SSH signature block');
  }
  const armor = lines.slice(begin + 1);
  if (armor.at(-1) === '') armor.pop();
  const body = armor.slice(0, -1);
  const base64 = body.join('');
  if (
    !body.length ||
    armor.at(-1) !== SIGNATURE_END ||
    !body.every((line) => /^[A-Za-z0-9+/]+=*$/.test(line)) ||
    Buffer.from(base64, 'base64').toString('base64') !== base64
  ) {
    throw new Malformed('it is not base64 lines between a BEGIN and an END line');
  }
  return Buffer.from(base64, 'base64');
}

// The fields of an SSHSIG blob (OpenSSH PROTOCOL.sshsig).
function sshsig(blob: Buffer) {
  const fields = wire(blob);
  if (fields.take(6).toString('latin1') !== 'SSHSIG') {
    throw new Malformed('it does not start with SSHSIG');
  }
  const version = fields.uint32();
  if (version !== 1) throw new Malformed(`it is SSHSIG version ${version}, not 1`);
  const publicKey = fields.string();
  const namespace = fields.string().toString('latin1');
  fields.string(); // reserved
  fields.name(); // hash algorithm
  const signature = fields.string();
  fields.end();
  return { publicKey, namespace, signature };
}

// The security key type and flags of the signature git verify-tag accepted,
// given the tag object and the fingerprint git reported for the signing key.
// The flags are signed along with the data, so they are as trustworthy as the
// signature once the key read here is the key git verified.
export function checkSecurityKeySignature(tag: string, object: string, verified: string) {
  try {
    const { publicKey, namespace, signature } = sshsig(signatureBlob(object));
    if (namespace !== 'git') {
      throw new Rejected(
        `${tag} is signed for the namespace ${JSON.stringify(namespace)}, not "git"`,
      );
    }
    const signer = fingerprint(publicKey);
    if (signer !== verified) {
      throw new Rejected(
        `${tag} carries a signature by ${signer}, not by the key git verified (${verified})`,
      );
    }

    const key = wire(publicKey);
    const type = key.name();
    if (!SECURITY_KEY_TYPES.includes(type)) {
      throw new Rejected(
        `${tag} carries a signature that does not use a supported FIDO security key type (its key type is ${type})`,
      );
    }
    const ed25519 = type === 'sk-ssh-ed25519@openssh.com';
    if (ed25519) {
      if (key.string().length !== 32) throw new Malformed('its Ed25519 key is not 32 bytes');
    } else if (key.name() !== 'nistp256' || key.string().length !== 65) {
      throw new Malformed('its ECDSA key is not a P-256 point');
    }
    key.string(); // application
    key.end();

    const fields = wire(signature);
    const signatureType = fields.name();
    if (signatureType !== type) {
      throw new Malformed(`a ${signatureType} signature does not fit a ${type} key`);
    }
    const raw = fields.string();
    if (ed25519) {
      if (raw.length !== 64) throw new Malformed('its Ed25519 signature is not 64 bytes');
    } else {
      const ecdsa = wire(raw);
      ecdsa.string(); // r
      ecdsa.string(); // s
      ecdsa.end();
    }
    const flags = fields.byte();
    const counter = fields.uint32();
    fields.end();

    const missing: string[] = [];
    if (!(flags & USER_PRESENCE)) missing.push('user presence');
    if (!(flags & USER_VERIFICATION)) missing.push('user verification');
    if (missing.length) {
      throw new Rejected(
        `${tag} carries a signature that does not confirm ${missing.join(' or ')}`,
      );
    }
    return { type, flags, counter };
  } catch (error) {
    if (error instanceof Malformed) {
      throw new Rejected(`${tag} has a malformed SSH signature: ${error.message}`);
    }
    throw error;
  }
}

export function verifyTag(
  tag: string,
  options: {
    released: string[];
    trusted: string;
    commit?: string | undefined;
  },
) {
  const parts = parse(tag);
  if (!parts) throw new Rejected(`${tag} is not a release tag name like v1.2.3`);
  const version = tag.slice(1);

  const newest = newestOtherRelease(tag, options.released);
  if (newest && compare(parts, parse(newest)!) <= 0) {
    throw new Rejected(`${tag} is not newer than the published release ${newest}`);
  }

  // The key list comes from the trusted branch, so a tagged commit cannot add its own key.
  const trusted = resolveTrusted(options.trusted);
  const signers = git(['show', `${trusted}:${SIGNERS_PATH}`]);
  if (!signers.ok) {
    throw new Rejected(`Cannot read ${SIGNERS_PATH} at ${options.trusted}: ${signers.out}`);
  }
  if (!signerEntries(signers.out).length) {
    throw new Rejected(
      `${SIGNERS_PATH} at ${options.trusted} lists no signing key, so no tag can be trusted.`,
    );
  }

  const type = git(['cat-file', '-t', `refs/tags/${tag}`]);
  if (!type.ok) throw new Rejected(`There is no tag ${tag} in this repository`);
  if (type.out !== 'tag') {
    throw new Rejected(`${tag} is a lightweight tag. Create release tags with git tag -s.`);
  }
  // git verify-tag checks the signature, not that the signed object carries
  // the name it was fetched under.
  const object = git(['cat-file', 'tag', `refs/tags/${tag}`]).stdout;
  const header = tagHeader(object);
  if (header.get('tag') !== tag) {
    throw new Rejected(
      `refs/tags/${tag} holds a tag object named ${header.get('tag') ?? '(none)'}, not ${tag}`,
    );
  }
  if (header.get('type') !== 'commit') {
    throw new Rejected(
      `${tag} points to a ${header.get('type') ?? 'unknown object'}, not a commit`,
    );
  }
  const commit = header.get('object') ?? '';
  if (options.commit && commit !== options.commit) {
    throw new Rejected(`${tag} points to ${commit}, not to ${options.commit}`);
  }

  // minTrustLevel makes git fail closed even where an older version would
  // accept a good signature by a key that is not on the list.
  const dir = mkdtempSync(join(tmpdir(), 'passtale-signers-'));
  let signature: { ok: boolean; out: string };
  try {
    const file = join(dir, 'allowed_signers');
    writeFileSync(file, signers.out + '\n');
    signature = git([
      '-c',
      `gpg.ssh.allowedSignersFile=${file}`,
      '-c',
      'gpg.minTrustLevel=fully',
      'verify-tag',
      `refs/tags/${tag}`,
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const signer = /^Good "git" signature for (.+) with (\S+) key (SHA256:\S+)$/m.exec(signature.out);
  if (!signature.ok || !signer) {
    throw new Rejected(`${tag} has no good signature by an allowed key:\n${signature.out}`);
  }
  checkSecurityKeySignature(tag, object, signer[3]!);

  const manifest = git(['show', `${commit}:package.json`]);
  let declared: unknown;
  try {
    declared = JSON.parse(manifest.out).version;
  } catch {
    throw new Rejected(`Cannot read package.json at ${tag}`);
  }
  if (declared !== version) {
    throw new Rejected(`${tag} does not match the package.json version ${String(declared)}`);
  }

  if (!git(['merge-base', '--is-ancestor', commit, trusted]).ok) {
    throw new Rejected(`${tag} points to a commit that is not on ${options.trusted}`);
  }
  return {
    tag,
    version,
    commit,
    newest,
    principal: signer[1]!,
    key: `${signer[2]} ${signer[3]}`,
    tagger: formatTagger(header.get('tagger') ?? '(none)'),
    trusted,
  };
}

function main(argv: string[]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        released: { type: 'string' },
        trusted: { type: 'string', default: TRUSTED },
        commit: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  let released: string[];
  try {
    if (positionals.length !== 1) throw new UsageError('Expected one tag');
    // Without the list of published releases, an old signed tag could be
    // released again, so the check cannot be skipped.
    if (values.released === undefined) throw new UsageError('--released is required');
    if (!FULL_NAME.test(values.trusted)) {
      throw new UsageError(
        `--trusted takes a full ref name like ${TRUSTED} or a commit id, not ${values.trusted}`,
      );
    }
    try {
      const source = values.released === '-' ? 0 : values.released;
      released = readFileSync(source, 'utf8').split(/\r?\n/);
    } catch {
      throw new UsageError(`Cannot read ${values.released}`);
    }
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${USAGE}`);
    return 2;
  }
  try {
    const result = verifyTag(positionals[0]!, {
      released,
      trusted: values.trusted,
      commit: values.commit,
    });
    console.log(
      [
        `${result.tag} is a good release tag`,
        `  version   ${result.version}, ${result.newest ? `newer than ${result.newest}` : 'no other release in the list given'}`,
        `  commit    ${result.commit}`,
        `  signed by ${result.principal} (${result.key})`,
        '            the signing key reported user presence and user verification',
        `  tagger    ${result.tagger}`,
        `  trusted   ${values.trusted} at ${result.trusted}`,
        `            holds ${SIGNERS_PATH} and the tagged commit`,
      ].join('\n'),
    );
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `version=${result.version}\ncommit=${result.commit}\n`,
      );
    }
    return 0;
  } catch (error) {
    if (!(error instanceof Rejected)) throw error;
    console.error(`Rejected: ${error.message}`);
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log(`::error title=Release tag rejected::${error.message.split('\n')[0]}`);
    }
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
