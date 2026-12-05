# Notes for coding agents

Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it covers the branches, the checks to run before a
pull request, and how changes that write to a device must work.

## Commit messages

- First line: a lower-case prefix (`feat:`, `fix:`, `refactor:`, `docs:`, `chore:`, `test:`),
  then what the commit does, as a command, with no full stop.
- Under 50 characters if you can, 72 at most. Don't squeeze several changes into one title:
  make separate commits.
- Say why in the body, after a blank line, when the title doesn't: what was wrong, and the issue
  or discussion it came from (`#563`, `Discussion #85`). Keep it to a few lines.
- Release commits stay `Release <version>`, e.g. `Release 1.2.0-beta.16`.

Examples:

```
fix: parse "proto" in interface names

A firewall log line from an interface called "a.proto" read the wrong
word as the protocol. Found by the fuzz tests.
```

```
docs: add commit message conventions (#563)
```
