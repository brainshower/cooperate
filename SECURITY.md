# Security Policy

We take security bugs in CoOperate seriously. Thank you for taking the time to report one responsibly; we will make every effort to acknowledge your contribution.

**Please don't report security vulnerabilities in public issues, discussions or pull requests.**

## Reporting a vulnerability

Use GitHub's private reporting: open the repository's **Security** tab and choose ["Report a vulnerability"](https://github.com/planoramadesign/cooperate/security/advisories/new). Only the maintainers can see the report.

Please include what you can of:

- the CoOperate version (in the About window) and your operating system
- what an attacker could do, and what they would need first (for example, being on the same network as a CoOperate server, or getting a user to open a workspace or install an extension)
- the steps to reproduce it, or a proof of concept
- any logs or screenshots, with your own data removed

## What happens next

- We aim to acknowledge your report within **7 days**.
- After that first reply we keep you informed as we work on a fix, and may ask you for more detail.
- When a fix is released, we publish a security advisory and credit you, unless you'd rather not be named.

## Supported versions

CoOperate is in early development. Only the latest release gets security fixes.

## In scope

Vulnerabilities in the code in this repository, including:

- the desktop app and its built-in agent's tools
- the workspace server and how other computers join it
- the extension host and the isolation between extensions and the app

## Out of scope

- Vulnerabilities in a third-party dependency: report them to its maintainers. If the dependency is used in a way that makes CoOperate vulnerable, report that here too.
- Anything that needs an attacker who already controls the user's computer or account.
- What a model or agent provider does with data that a user chose to send to it.
