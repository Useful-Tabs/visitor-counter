# Contributing

Thank you for helping. A few things work differently here, so please read this first.

- **This repository is exported.** The code is maintained in a private upstream repository and
  copied here for each release. A pull request is welcome: it is reviewed here, applied upstream
  with you credited (`Co-authored-by`), and arrives back in the next export. Your pull request
  is then closed with a link to that release, not merged.
- **No runtime dependencies.** A change that adds one will not be accepted. Use the Node standard
  library. Development tools are fine if CI does not need them.
- **Small changes with tests.** One fix or one feature per pull request, with a test that fails
  without it. Run `node --test` before you send it.
- **Failures fail closed.** When something cannot be checked or read, the code reports that. It
  never reports a pass. Changes that turn an error into a silent success will be declined.
- **Security problems** go through `SECURITY.md`, never an issue.
