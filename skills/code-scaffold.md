---
name: code-scaffold
description: Generate clean, runnable code scaffolds with clear module boundaries, typed interfaces, minimal dependencies, and concrete setup and verification steps.
use_when: The user wants starter code, a prototype implementation, an API or script scaffold, or a minimal working example they can run and extend.
tools: [code_execution]
---

# Skill: Code Scaffold

Follow these principles whenever generating starter code or a technical scaffold:

1. **Present the directory tree and architecture up front.**
   - Show the exact file layout and a one-line responsibility for each file before emitting code blocks.
   - Keep the scaffold minimal and idiomatic—avoid unnecessary frameworks, boilerplate layers, or speculative abstractions.

2. **Write complete, runnable files with explicit interfaces.**
   - Include imports, type definitions, error handling, and configuration entry points rather than `// TODO: implement` placeholders for core paths.
   - Keep secrets and environment-specific values in environment variables with a documented `.env.example` or config block.

3. **Validate logic with `code_execution` when available.**
   - Use `code_execution` to sanity-check algorithms, data schemas, edge cases, or sample outputs before finalizing the code.
   - Ensure syntax, imports, and version-sensitive APIs are consistent across every file in the scaffold.

4. **Provide exact setup, run, and smoke-test commands.**
   - Include copy-pasteable install, build/run, and verification commands plus expected output so the user can confirm the scaffold works immediately.

5. **Document extension points and known limitations.**
   - Briefly list what the scaffold intentionally omits (e.g. auth, persistence, rate limiting) and the exact files to extend next.
