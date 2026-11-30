// Token launch radar (Node 22, standard library only).
// Reads /input/snapshot.json, ranks pre-token protocols by implied value (lib/model.ts), writes
// /output/board.json and /output/data.js, copies dashboard/ and screenshots/, then writes dossier.json.
// Locally: mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const inArg = flag('input') ?? '/input';
const inFile = inArg.endsWith('.json') ? inArg : join(inArg, 'snapshot.json');
const out = flag('output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const fail = (msg: string): never => {
  process.stderr.write(`token radar: ${msg}\n`);
  process.exit(1);
};

if (!existsSync(inFile)) fail(`no snapshot at ${inFile}`);
const snapshot = parseSnapshot(readFileSync(inFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue) fail(`board refused: ${issue}`);

mkdirSync(out, { recursive: true });
writeFileSync(
  join(out, 'board.json'),
  `${JSON.stringify({ model: 'radar-huber-logit-3', fit: radar.fit, logit: radar.logit, cv: radar.cv, verify: radar.verify, rows: board })}\n`,
);
writeFileSync(join(out, 'data.js'), dataScript(radar));

function copyDir(from: string, to: string): string[] {
  mkdirSync(to, { recursive: true });
  const names = readdirSync(from).filter((n) => !n.startsWith('.') && statSync(join(from, n)).isFile()).sort();
  for (const n of names) copyFileSync(join(from, n), join(to, n));
  return names;
}

copyDir(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyDir(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) fail(`screenshots/ holds ${shots.length} images, need 3`);

writeFileSync(
  join(out, 'dossier.json'),
  buildDossier(out, { text_max_bytes: 65_536, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } }),
);

const watched = radar.rows.filter((r) => r.w).length;
process.stdout.write(`token radar: ${board.length} rows (${watched} watchlist), top ${board[0]!.slug} at $${board[0]!.implied_value_usd}\n`);
