# Star map benchmark

Made-up data, no game files needed. Start `npm run dev` and open:

- `/bench/starmap.html?pois=3000&detailed=50`: six camera scenarios on a synthetic system, about a minute. Results appear on the page and in `window.benchResults`. Keep the page in view: browsers slow hidden pages down, and such a run is marked INVALID.
- `/bench/starmap.html?ui&base=/map-assets&system=stanton`: the real star map screen on your own pack, without login.

Compare runs only on the same machine and GPU. `fpsP5` and `fpsP1` are the slowest 5% and 1% of frames; `cpu` is main-thread time per frame in ms (budget: 8).

## Reference, 2026-12-24

Production build, headless Edge at 1500x900, Intel Iris Xe (integrated). 3,000 POIs, 50 with 3D models; the worse of two runs.

| Scenario | fps p50 / p5 / p1 | CPU p50 / p95 | Heap MiB |
| :--- | :--- | :--- | :--- |
| System view | 238 / 118 / 81 | 3.1 / 4.8 | 24 |
| System view, every POI shown | 122 / 118 / 79 | 5.0 / 7.2 | 25 |
| Moon with its POIs | 238 / 118 / 115 | 3.6 / 5.1 | 32 |
| Ground, models streaming | 119 / 78 / 40 | 6.9 / 9.2 | 33 |
| Ground, models loaded | 120 / 80 / 79 | 6.5 / 8.8 | 43 |

- Draw calls stay at 36 in system view for any number of POIs. The scene held at most 21 geometries and 4 textures; browsers do not report GPU memory in bytes.
- 10,000 POIs: 60 to 119 fps at p50, CPU p50 7.8 to 13.9 ms, so over budget.

Against the code before the star map rework, real pack, same machine:

| | Before | After |
| :--- | :--- | :--- |
| Cold load of Stanton, 783-POI pack | 1.8 to 4.9 s | 1.3 to 4.1 s |
| Cold load of Stanton, 3,886-POI pack | not measured | 1.8 to 5.6 s |
| Heap after load, 783-POI pack | 14 MiB | 10 MiB |
| Heap after load, 3,886-POI pack | not measured | 12 MiB |
| New Babbage, frame time p50 | 62 to 79 ms | 46 to 67 ms |
| New Babbage, peak heap | 367 to 372 MiB | 358 to 381 MiB |

Load times vary too much between runs to call them different. New Babbage stays slow on integrated graphics: its buildings, not the POIs, take the time.
