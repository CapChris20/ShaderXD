# Shader curator

Browse, run and pick shaders from the Shadertoy part of `3dcodeverse/3dcodeverse-2m`.
Needs Node.js 22.18 or newer and about 2 GB of disk. Run from the project root:

```bash
npm install
npm run shaders:download
npm run shaders:index
npm run curator
```

Then open http://127.0.0.1:4400. Decisions are saved in `selected-shaders.json`.

To save the kept shaders, copy `.env.example` to `.env`, set `DATABASE_URL`, then:

```bash
npm run shaders:export
```

Add `-- --commercial-only` to export only shaders whose license plainly allows commercial use.

- `npm run shaders:download -- --prefix sc --renders` also fetches the dataset's own images for a folder (0.4 to 3 GB each).
- The dataset, including its descriptions and images, is CC BY-NC-SA 4.0. Each shader also has its own license.
- `npm run shaders:rank` picks the best-looking shaders and splits them into paid and free. `npm run curator:hosted` then builds a paid and a free curator that need no server.
