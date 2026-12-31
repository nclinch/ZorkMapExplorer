# Zork Map Explorer

An interactive browser-based **Infocom Z-Machine virtual machine** paired with a **live 3D auto-mapper** for playing classic text adventures like Zork I, II, III and other Z-Machine interactive fiction stories.

No build step, no backend, and zero external dependencies — just open `index.html` in a modern browser.

## Features

- **Pure JavaScript Z-Machine VM** ([zmachine.js](zmachine.js)): Supports Z-Machine versions 1–5 and 8 plus Blorb containers (`.dat`, `.z1`–`.z5`, `.z8`, `.zblorb`, `.blb`, `.zcode`) with live Object Tree & Status introspection.
- **Dynamic 3D Non-Grid Auto-Mapper** ([automapper.js](automapper.js)): Tracks rooms by Z-Machine Object ID (accurately distinguishing identical maze/forest room names), handles multi-level floors, non-Euclidean corridors, one-way traps, blocked exits, self-loops, and verified step-by-step BFS pathfinding.
- **Interactive SVG Map & DevTools Console** ([index.html](index.html), [app.js](app.js), [style.css](style.css)): Drag-and-drop story loading, live Infocom score/moves/mapped HUD, Trizbort-style 8-compass anchor ports, ASCII map export, in-game save/restore, built-in Web Speech **Voice Narrator** (Auto-Read, Read Last, Read Highlighted, voice & speed controls), About/GitHub updater, and toggleable retro sound effects.
- **Built-in Demo Story** ([demo_story.js](demo_story.js)): Assembles a spec-compliant Z-Machine v3 demo story ("White House Cellar") at runtime so you can try the interpreter and live auto-mapper immediately without supplying a game file.

## Getting Started

1. Download **`ZorkMapExplorer-v2.2.zip`** from the [Releases](https://github.com/nclinch/ZorkMapExplorer/releases) page (or clone this repository).
2. Extract the archive and open **`index.html`** in your browser.
3. Click **Demo** to explore the built-in Z-Machine v3 story, or drag & drop your own Infocom / Z-Machine story file (`ZORK1.DAT`, `.z3`, `.z4`, `.z5`, `.z8`, `.zblorb`).

## License

MIT — see [LICENSE](LICENSE).
