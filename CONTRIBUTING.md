# Contributing

Thank you for your help. Bug reports, PLC compatibility reports and pull requests are welcome.

## Set up

You need Linux x64, [rustup](https://rustup.rs) (it installs the Rust version of `rust-toolchain.toml`) and
Node.js ≥ 22.9 (the default tests use Node-RED 5; the package itself supports Node.js 18):

```sh
git clone https://github.com/oriolrius/node-red-contrib-s7-rust.git
cd node-red-contrib-s7-rust
npm install
npm test        # Rust unit tests + Node-RED tests against fake PLCs
npm run lint    # rustfmt + clippy (warnings are errors)
```

Node-RED 4 runs from the locked alias `node-red-4` (Node.js ≥ 20): `S7RS_NODE_RED=node-red-4 npm run test:node`.

| Command | What it does |
|---|---|
| `npm run build` | the addon for this computer: `bin/linux-x64-<gnu\|musl>/s7napi.node` |
| `npm run build:release` | the two published binaries (glibc 2.28 and musl). It needs `cargo-zigbuild`, or `uvx` |
| `npm run test:rust`, `npm run test:node` | one half of `npm test` |
| `npm run validate` | the scorecard checks of the Flow Library |

`S7RS_NAPI=/path/to/s7napi.node` makes the nodes load another build of the addon.

```text
crates/s7        S7comm client (Rust)
crates/s7plus    S7CommPlus client (Rust)
crates/s7napi    Node-API addon
lib/             JavaScript bridge to the addon, shared helpers
nodes/           Node-RED nodes (.js runtime, .html editor), locales/ (labels, help), icons/
examples/        example flows for the Node-RED import menu
test/            Node-RED tests; test/plcsim: tests with the Siemens simulators
scripts/         build and packaging checks
site/            the manual (GitHub Pages)
docs/            release process
```

Fuzzing (nightly toolchain and `cargo install cargo-fuzz --locked`):

```sh
cd fuzz
cargo +nightly fuzz list
cargo +nightly fuzz run s7_reply -- -max_total_time=60
```

Try your build in a local Node-RED: `npm run build`, then in `~/.node-red`:
`npm install /path/to/node-red-contrib-s7-rust` and restart Node-RED.

## The manual

The manual is in `site/` (Astro Starlight, Markdown in `site/src/content/docs/`). It needs Node.js ≥ 22.23.4:

```sh
cd site
npm ci
npm run dev      # http://localhost:4321/node-red-contrib-s7-rust/
npm run build    # also checks all internal links
```

Write simple English: short sentences, one meaning for each word. The diagrams are PlantUML files in
`site/diagrams/`; `render.sh` there makes the SVG files. The `Docs` workflow builds the manual in each pull request that changes it,
and publishes it from `main`.

## Pull requests

1. Fork the repository and create a branch from `main`.
2. Make the change with its tests, run `npm test` and `npm run lint`, and add a line under
   `[Unreleased]` in `CHANGELOG.md`.
3. Open a pull request against `main` and fill in the checklist of the template.
4. `main` takes changes only through pull requests. The required checks (CI, CodeQL, secret
   scanning, dependency audit and review) must pass and the branch must be up to date with
   `main`. Pull requests are squash-merged.
5. Each pull request needs one approval from a code owner who is not its author
   (`.github/CODEOWNERS`), given after the last push.

AI models: development and bug fixes are made with Claude Opus; the account `i40sys`
reviews pull requests with the Astra model (a different model from the one that wrote the
change). Each review says which model made it. Maintainers still own every merge.

## Rules

- Tests run against the in-process fake PLCs (cargo features `fakecpu` and `fake`). Add a test
  for each fix or feature. Code that parses bytes from the PLC gets a fuzz target in `fuzz/`.
- Never run tests that write against a production PLC. Use a simulator.
- The addon must not expose CPU STOP/START or block upload.
- Keep the editor help (`nodes/locales/en-US/*.html`) and the manual (`site/`) in step with the code. The README is
  short: details go in the manual.
- Commit messages: [Conventional Commits](https://www.conventionalcommits.org/)
  (`feat:`, `fix:`, `docs:`, `test:`, `ci:`, `chore:`).

## PLC reports

Open an issue with the CPU (order number and firmware: `s7 info` → `identify` or `info`), the
protocol, the addresses, and a log with the endpoint log level `debug` (or `trace` for frames).
Remove IP addresses and passwords that you do not want to publish.
