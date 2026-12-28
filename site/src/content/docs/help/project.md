---
title: The project
description: Who makes node-red-contrib-s7-rust, how to contribute, the license and the sources.
---

`node-red-contrib-s7-rust` is a personal project of [Oriol Rius](https://oriolrius.cat). It has no commercial interest. It is the next generation of
[@oriolrius/node-red-contrib-s7](https://www.npmjs.com/package/@oriolrius/node-red-contrib-s7).

| | |
|---|---|
| Source | [github.com/oriolrius/node-red-contrib-s7-rust](https://github.com/oriolrius/node-red-contrib-s7-rust) |
| Package | [npm](https://www.npmjs.com/package/node-red-contrib-s7-rust), [Flow Library](https://flows.nodered.org/node/node-red-contrib-s7-rust) |
| Changes | [Changelog](https://github.com/oriolrius/node-red-contrib-s7-rust/blob/main/CHANGELOG.md), [releases](https://github.com/oriolrius/node-red-contrib-s7-rust/releases) |
| Author | [oriolrius.cat](https://oriolrius.cat), blog: [oriolrius.blog](https://oriolrius.blog), work: [oriolrius.me](https://oriolrius.me) |

## Help the project

- **Tell us which CPU you use.** A report "works with CPU x, firmware y" is a real help: see [Compatibility](/node-red-contrib-s7-rust/help/compatibility/).
- **Review a pull request.** A change needs an approval from a person who is not its author.
- **Add a missing function.** [Protocol coverage](/node-red-contrib-s7-rust/reference/coverage/) shows what is missing.
- **Correct this manual.** Each page has a link **Edit page** at the end.

[CONTRIBUTING.md](https://github.com/oriolrius/node-red-contrib-s7-rust/blob/main/CONTRIBUTING.md) explains the setup, the tests and the rules.

## How it is made

The code is written with an AI model (Claude), and a different AI model reviews each pull request. The maintainer decides what goes in. Each change must pass the tests against simulated PLCs, a static analysis and the security checks. Each package on
npm has a signature that shows the source and the build.

## License

[LGPL-3.0-only](https://github.com/oriolrius/node-red-contrib-s7-rust/blob/main/LICENSE). Siemens, SIMATIC, S7-1200, S7-1500, LOGO! and TIA Portal are trademarks of Siemens AG. This project is not affiliated with Siemens AG.
