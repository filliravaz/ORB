# ORB SC Map Builder (`tools/sc-map-builder`)

Standalone, operator-run CLI that compiles locally extracted Star Citizen data (or custom community/synthetic JSONs) into a lightweight, self-hosted `map-assets/` pack for the ORB tactical dashboard.

## 1. Legal Notice

**ORB never distributes, bundles, or hosts Star Citizen game assets.**

- Never commit `.p4k`, `.dds`, `.cgf`, extracted CIG data files, or compiled `map-assets/` packs to Git (`.gitignore` already ignores `map-assets/` and `web/public/map-assets/`).
- Operators who want real system geometry, planet textures, or detailed POI layouts must generate their own pack locally from their own licensed installation of Star Citizen.
- Without a `map-assets/` pack, ORB automatically falls back to its built-in synthetic demo system and POI.

---

## 2. Requirements & Setup

- Node.js **>= 20**

```powershell
cd tools/sc-map-builder
npm install
```

Optional (only needed if you want automatic texture resizing and WebP conversion for `--textures low|standard` or `--planet-res 512|2048`):

```powershell
npm install --no-save sharp
```

Basic JSON compilation and geometry-only GLB optimization (`--textures none`) work cleanly without `sharp`.

---

## 3. Extraction Workflow (Community Tools)

1. **Initialize a clean staging directory:**

   ```powershell
   node src/build-pack.mjs --init-template C:\orb-staging
   ```

   This creates empty folders: `universe/`, `planets/`, `pois/`, and `raw-modules/`.

2. **Extract DataForge & `.socpak` layouts (`scdatatools` / `unp4k`):**
   - Locate your local Star Citizen `Data.p4k` (read-only).
   - Use [`scdatatools`](https://github.com/StarCitizenTools/scdatatools) or `unp4k` to extract starmap DataForge records (system/body hierarchy, radii, orbits, reference frame names) and `.socpak` Object Container layouts (module transforms, positions, quaternions, scales).
   - Convert the extracted records into:
     - `universe/<system-id>.json` matching `UniverseSystemData` in [`web/src/types/assets.ts`](../../web/src/types/assets.ts). `compile-universe.mjs` writes these for you, see [below](#compile-the-universe-compile-universemjs) (optional fields supported by the renderer: `referenceFrameAliases`, `texturePath`, `textures.{lowRes,standard}`, `innerRadiusMeters`, `outerRadiusMeters`, `inclinationDeg`).
     - `pois/<poi-id>/manifest.json` matching `PoiManifest` in [`web/src/types/assets.ts`](../../web/src/types/assets.ts).
     - Optional `pois/<poi-id>/terrain.bin` (raw little-endian `Uint16Array` heightmap) paired with `manifest.terrain`:
       ```json
       "terrain": {
         "path": "pois/my-outpost/terrain.bin",
         "width": 256,
         "height": 256,
         "sizeMeters": 200,
         "minHeight": -20,
         "maxHeight": 20
       }
       ```

3. **Convert `.socpak` / `.cgf` meshes to `.glb` (`starbreaker.exe` or `cgf-converter`):**
   - With `starbreaker.exe`: export both the exterior and interior `.socpak` containers (e.g. `covalexshippinghub.socpak` and `covalexshippinghub_int.socpak`).
   - Because `starbreaker.exe socpak export` records `.tif` texture paths in `material.extras` instead of embedding bitmap images, run `embed-textures.mjs` before compiling with `--textures low|standard`:

     ```powershell
     node src/embed-textures.mjs `
       --p4k "D:\RSI\StarCitizen\LIVE\Data.p4k" `
       --starbreaker "C:\path\to\starbreaker.exe" `
       --in-place `
       C:\orb-staging\raw-modules\station\*.glb
     ```

     (Extracted PNGs are cached in a shared temp folder across runs. Pass `--normals` to include normal/ddna maps, or `--texture-dir <dir>` to reuse already-extracted PNGs without `Data.p4k`.)
   - Place the converted modules under `raw-modules/` (preserving subfolders is supported, e.g. `raw-modules/station/hab_block_a.glb`).
   - Reference them inside each POI's `manifest.json` via `modules[].assetPath` (e.g. `"station/hab_block_a.glb"`). Set `"category": "interior"` on indoor modules so ORB's automatic floor detector ignores exterior hulls and terrain.

4. **Convert planet `.dds` textures (optional, `planets` tier):**
   - Convert equirectangular planet/moon `.dds` maps to `.png`, `.jpg`, or `.webp` before staging them in `planets/`.
   - Any `.dds` files left in `planets/` are skipped with a warning.

### Automated Orchestrator (`extract-starbreaker.mjs`)

To preview or run the StarBreaker extraction, texture embedding, and `build-pack.mjs` + `--validate` stages in one command (uses `shell: false` arg arrays and never touches loot records):

```powershell
# Preview every command without executing starbreaker.exe
node src/extract-starbreaker.mjs --dry-run `
  --p4k "C:\RSI\StarCitizen\LIVE\Data.p4k" `
  --starbreaker "C:\tools\starbreaker.exe" `
  --staging "C:\orb-staging" `
  --socpaks "covalexshippinghub,newbabbage" `
  --textures low `
  --lods

# Run selected stages via npm script
npm run extract -- --steps universe,planets,atmo,terrain,pois,textures,build `
  --p4k "C:\RSI\StarCitizen\LIVE\Data.p4k" `
  --starbreaker "C:\tools\starbreaker.exe" `
  --staging "C:\orb-staging" `
  --output ..\..\map-assets `
  --socpaks "covalexshippinghub,newbabbage" `
  --game-version "4.0-custom" `
  --textures low `
  --planet-res 512 `
  --lods
```

> **Terrain note:** StarBreaker extracts raw `.ale`, height, splat, `eco_*`, `clim_*`, `ddn_*`, and `gtex` files only. Compiling them into `terrain/index.json` + `<body>_<hash>.bin` requires an operator conversion step.

---

### Compile the Universe (`compile-universe.mjs`)

Turns the extracted star map records and object containers into `universe/<system-id>.json`. The orchestrator runs it at the end of its `universe` step; on its own:

```powershell
node src/compile-universe.mjs `
  --staging C:\orb-staging `
  --output C:\orb-staging `
  --report-coverage C:\orb-staging\audit\universe-coverage.json
```

It reads, from the staging folder, the `starmap` DataForge records, `global.ini` and the system and body `.socpak` files (in `universe/raw-dcb` and `universe/raw-p4k`, where the orchestrator puts them).

- Every POI gets a `poiType` from the rules in `src/poi-taxonomy.mjs`, matched in order against record and container names. `category` keeps its coarse v1 value.
- `frameType` is `surface` up to 6% of the body radius above the ground, `orbital` beyond.
- `quantumTarget` comes from the record's type and quantum travel data. Containers without a star map record leave it out.
- `confidence` is absent for places the star map knows, `inferred` for containers recognised by name only, `procedural` for spots a mission or event may fill.
- Not in the extracted data, so never written: `security`, `gateState`, `hasLootAnchors`, orbital markers, and the extent of asteroid belts.

**Coverage workflow.** The report puts every container in exactly one group: bodies, mapped, deduplicated, without coordinates, part of a mapped place, or unmapped. The run fails if the groups do not add up. After a game update:

1. Run the compile and open the report.
2. Look for real places in `unmappedClasses` (the 50 largest groups, with an example each) and at the `unclassified` POIs, which show up as `other`.
3. Add or widen a line in `RULES`, add a case to `poi-taxonomy.test.mjs`, and run again.

---

### Models for Every POI (`export-pois.mjs`)

Exports the 3D models of the whole universe. Places share most of their containers (about 3,900 places use 4,000 models), so each is exported once and every manifest points at the shared copy. Needs `sharp`.

```powershell
# Every container, about 4 GB
& $starbreaker p4k extract --p4k $p4k -o C:\orb-staging\p4k --regex '(?i)^Data\\ObjectContainers\\.*\.socpak$'

node src/export-pois.mjs --staging C:\orb-staging --p4k $p4k --starbreaker $starbreaker --skip ..\..\map-assets\catalog.json
node src/build-pack.mjs --input C:\orb-staging --output C:\orb-staging\pack --textures low
```

- Takes hours. It can be stopped and restarted: finished models are kept in `export-cache/<game build>-lod<N>/`, and failures are listed in `failed.json` there (delete the file to try them again). A game patch or another `--lod` starts a new folder; delete the old ones to free space.
- `--skip` leaves out the POIs a pack already has, `--only <regex>` picks POIs by id. Build into that same pack: `build-pack.mjs` keeps the POIs and systems that a run does not rebuild. To drop places, build into an empty folder.
- Interiors, loot, props and gas clouds are left out. Models get one flat colour per surface, so each is one draw call.

Pyro and Nyx I have no orbit picture in the game files. `bake-planet-textures.mjs` makes an approximate one from the climate and height maps and the terrain pack.

---

### POI Container Export & Coverage (`export-city.mjs`)

A POI root `.socpak` is exported as its own geometry plus every child container below it, recursively (for example a landing pad holds a cargo pad, which holds a freight elevator). Child containers the exterior filter rejects (interiors, loot, lighting, ...) are not placed, but their children are still explored.

Every placement is either exported or listed with a reason. Each run writes `pois/<slug>/export-report.json` with `sourcePlacements`, `exportedPlacements`, `skippedByReason` and `unexpected` entries. Unexpected drops (failed or empty exports, unreadable child lists) print a warning. `--strict-coverage` makes them fail before `manifest.json` is written.

`--coverage-only` walks the whole tree, extracting XML as needed, and writes `audit/<slug>/export-report.json` without exporting any GLB. Use it to check a POI before a costly re-export.

## 4. Build & Validate Your Pack

### Incremental, Parallel Builds

Modules are optimized in parallel (`--concurrency`, default CPUs - 1, at most 8), and a rebuild into the same `--output` only redoes the modules whose input or options changed. The record is `.build-cache.json` in the output folder; `--no-cache` ignores it. It is only useful to the builder, so you need not publish it with the pack.

### Fast Holo / Clay Pack (Recommended — `--textures none`)

Strips all embedded textures, UV attributes, and extra materials, then runs `dedup`, `prune`, `weld`, `quantize`, and `meshopt` compression. Typical output is **1–4 MB per POI**, deduplicated across POIs into `modules/<sha256-12>.glb`:

```powershell
node src/build-pack.mjs `
  --input C:\orb-staging `
  --output ..\..\map-assets `
  --game-version "4.0-custom" `
  --textures none
```

### Optional Low-Res / Standard Textured Pack

Keeps materials and UVs. When optional `sharp` is installed, module textures are resized and WebP-encoded (512 px for `low`, 1024 px for `standard`), and planet textures are resized to `--planet-res` (`512` or `2048`):

```powershell
node src/build-pack.mjs `
  --input C:\orb-staging `
  --output ..\..\map-assets `
  --game-version "4.0-custom" `
  --tiers universe,planets,pois `
  --textures low `
  --planet-res 512
```

### Standalone Single-Module Optimization

```powershell
node src/optimize-glb.mjs C:\orb-staging\raw-modules\hab_a.glb ..\..\map-assets --textures none
```

### Validate a Compiled Pack

Verifies `catalog.json`, every `universe/*.json`, every `pois/*/manifest.json`, all referenced `.glb` modules, optional LODs, and optional `terrain.bin` (`Uint16Array`) byte lengths. Exits non-zero on any error:

```powershell
node src/build-pack.mjs --validate ..\..\map-assets
```

### Upgrade a v1 Pack

Pack v2 adds the POI types and a POI index for search across systems. Without the extracted files, an existing v1 pack can be classified in place:

```powershell
node src/build-pack.mjs --upgrade ..\..\map-assets --output ..\..\map-assets
```

Only `catalog.json`, `index.json` and `universe/*.json` are written. `--output` is required; point it at another folder to look at the result first. An upgrade cannot add places the v1 pack never held, correct positions, or fill `quantumTarget` (the index then says 0): that takes a new compile.

### Output Structure

```text
map-assets/
├── catalog.json                  # Entry point (version "2", poiIndexPath, generatedAt, gameVersion, tiers, systems, pois)
├── index.json                    # PoiIndex: every POI of every system, one array per column
├── universe/
│   └── <system-id>.json          # UniverseSystemData
├── planets/
│   └── <texture>.webp            # Optional equirectangular maps (planets tier)
├── modules/
│   └── <12-char-sha256>.glb      # Content-hashed, meshopt-compressed, deduplicated modules
└── pois/
    └── <poi-id>/
        ├── manifest.json         # PoiManifest with rewritten assetPath -> modules/<hash>.glb
        └── terrain.bin           # Optional raw Uint16Array heightmap
```

### CLI Options

| Flag | Default | Description |
| --- | --- | --- |
| `--input <dir>` | — | Staging directory (`universe/`, `planets/`, `pois/`, `raw-modules/`) |
| `--output <dir>` | `../../map-assets` | Output pack directory |
| `--game-version <str>` | `"custom"` | Build label written to `catalog.json` |
| `--tiers <csv>` | `"universe,planets,pois"` | Subset of tiers to compile |
| `--textures <none\|low\|standard>` | `"none"` | Strip textures (`none`) or retain/compress (`low`, `standard`) |
| `--concurrency <n>` | CPUs - 1, max 8 | Modules optimized in parallel |
| `--no-cache` | off | Rebuild every module; `.build-cache.json` is neither read nor written |
| `--planet-res <512\|2048>` | `512` | Max equirectangular width for planet textures (with `sharp`) |
| `--report-coverage <file>` | — | With `--input` or `--upgrade`: write POI numbers as JSON (by type, unclassified, without coordinates, without 3D) |
| `--upgrade <dir>` | — | Turn a v1 pack into v2; requires `--output` |
| `--validate <dir>` | — | Validate an existing pack and exit non-zero on errors |
| `--init-template <dir>` | — | Create an empty staging folder structure with README |

---

## 5. Hosting Options

### Option A: Docker Read-Only Nginx Mount (Same Origin)

[`web/nginx.conf`](../../web/nginx.conf) is preconfigured with `.glb` / `.bin` / `.webp` MIME types, `no-cache` revalidation for `catalog.json`, and 1-year `immutable` caching for content-hashed binaries.

Mount your compiled `map-assets/` folder read-only into the web container:

```yaml
services:
  orb-web:
    build:
      context: .
      dockerfile: web/Dockerfile
    restart: unless-stopped
    ports:
      - "3000:80"
    volumes:
      - ./map-assets:/usr/share/nginx/html/map-assets:ro
```

**Optional Nginx `auth_request` gating** (for private/org-only packs):

```nginx
location /map-assets/ {
    auth_request /_orb_auth;
    add_header Cache-Control "private, max-age=31536000, immutable";
    try_files $uri =404;
}

location = /map-assets/catalog.json {
    auth_request /_orb_auth;
    add_header Cache-Control "private, no-cache, must-revalidate";
    try_files $uri =404;
}

location = /_orb_auth {
    internal;
    proxy_pass http://orb-server:8080/api/auth/me;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
}
```

### Option B: External S3 / Cloudflare R2 / MinIO Bucket

Upload the contents of `map-assets/` to your bucket (with CORS allowing your ORB web origin and `Cache-Control: public, max-age=31536000, immutable` on `modules/*.glb` and `no-cache` on `catalog.json`), then point the web container at it via `MAP_ASSETS_URL` (injected into `/config.json` by [`web/docker-entrypoint.sh`](../../web/docker-entrypoint.sh)):

```yaml
services:
  orb-web:
    environment:
      MAP_ASSETS_URL: "https://assets.example.com/orb-map-assets"
```

### Option C: Zero-Host Local Folder Mode (Browser Only)

No server upload required. Open the ORB **Detailed** view and select your local `map-assets/` directory with the **Load Local Folder** picker. `PoiAssetLoader.loadFromLocal()` reads `catalog.json` (or auto-discovers `pois/*/manifest.json`), meshopt-compressed `modules/*.glb`, and optional `terrain.bin` files straight from disk in the browser.

## Fitting a whole city in the viewer (`city-lod.mjs`)

Re-exports a POI at the game's lower detail levels and simplifies it further.

```
node src/city-lod.mjs --manifest <pois/x/manifest.json> --staging <dir> --p4k <Data.p4k> --starbreaker <exe>
node src/build-pack.mjs --input <dir> --output <dir>/pack --textures low
```

- Textures are baked into one vertex colour per surface, so a model is one draw call; `--textured` keeps them.
- `--lod` (default 3), `--min-size` metres (default 2.5) and `--error` metres (default 0.3) set how light the result is. Thin walkways and bridges break at coarse values (`--min-size 12 --error 4`): to fit a budget, keep the defaults for structures placed once (`--only <ids>`).
- `--containers <extracted p4k dir>` places every container of the POI's tree, interiors and train platforms included, plus the root's own meshes.
- For the sharp models the tactical view swaps in near the camera, export a second set (`--lod 1 --min-size 0.5 --error 0.08 --textured`)
  and set each module's `nearPath` in the POI manifest to the matching GLB. Stage them beside the light set under different paths
  (for example `raw-modules/near/`); `build-pack` copies and checks them, applying its `--textures` setting to both sets.
