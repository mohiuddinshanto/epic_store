# Development environment repair notes

- Install locked dependencies with `npm ci --ignore-scripts`. The root `postinstall` runs Prisma generation, so plain `npm install` or `npm ci` can trigger a Windows engine-file rename failure when another process has loaded `query_engine-windows.dll.node`.
- Keep the Prisma version pinned by `package-lock.json`; do not upgrade Prisma as part of environment repair.
- Run Prisma directly with `node node_modules\prisma\build\index.js <command>`. This makes generation explicit and avoids npm lifecycle scripts.
- A missing `node_modules\.bin` directory can leave installed package folders present while commands such as `next`, `tsx`, and `prisma` are unavailable. `npm ci --ignore-scripts` recreates the lockfile-exact dependency tree and command shims without running the project postinstall.
- If a native package fails after an ignore-scripts install, identify that package from the actual failing command and run `npm rebuild <package-name>` for that package only. Do not use bare `npm rebuild`.
