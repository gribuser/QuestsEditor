# Primitive Quests Editor

Tauri 2 desktop editor for quest definitions in `Content/Lua/200_GameProgress` (plus `Bootstrap` in `Content/Lua/190_GameProgress.lua`) and localization strings in `Content/Localization/NarrativeDialogs.csv`.

## Run

```bash
npm install
npm run tauri dev
```

## Tests

```bash
npm test            # TypeScript tests (encoding round-trip, luaparse, quest extraction, CSV, range patches)
cd src-tauri && cargo test   # Rust file loader tests
npm run build       # tsc + vite production bundle check
```

## Layout of the code

- `src-tauri/src/lib.rs` — `load_quest_sources` command loading `.lua` files from the opened quests folder (plus `190_GameProgress.lua` and `NarrativeDialogs.csv` found via parent directories), returning file hashes; `write_files` command verifying all hashes and project-root paths before writing any file, then writing via atomic temp-file rename.
- Toolbar buttons: folder icon **Open quests folder** (native folder picker, updates window title `QuestsEditor: <folder>`), circular arrows **Reload**, floppy disk **Save** (writes all unsaved changes; `Ctrl+S` also saves). Cards with unsaved changes show a `*` in their top-right corner.
- Right details panel (`src/ui/DetailsPanel.ts`, `src/model/draftStore.ts`): shows selected quest's `PlayerQuest.Title` and per-stage `Hint`, `Dialogue`, `Marker3D` (int or empty), `QuestIcon` (`{0, X, Y}` as two inputs `X:Y`), `RiseStateFlags` (validated comma-separated numbers), and read-only `NumParams` derived from `RiseStateFlags`. Drafts update as you type and persist across card selection. Saving applies minimal source-span patches (`src/lua/fieldPatches.ts`) to `.lua` files and minimal `SourceString` cell patches to `NarrativeDialogs.csv`, preserving encoding, line endings, comments, and untouched code.
- `src/lua/encoding.ts` — per-file UTF-8 / CP1251 detection and exact byte round-trip encoding.
- `src/lua/parseQuests.ts` — `luaparse` (5.3, `ranges: true`, `encodingMode: 'none'`) extraction of quest `Name`, `Title.TextToken` and `StartedOn` `GameProgress` triggers. Handles both `GameProgress["X"] = ...` and `GameProgress = { X = ... }`.
- `src/lua/patch.ts` — foundation for future minimal edits: non-overlapping source-span text patches applied on the decoded string. Untouched characters (comments, expressions, functions, indentation) stay byte-identical.
- `src/data/csv.ts` — CSV reader with cell spans (foundation for future in-place row edits).
- `src/model/questGraph.ts` — quest cards and directed edges from `StartedOn` GameProgress prerequisites.
- `src/canvas/QuestCanvas.ts` — dagre auto-layout, draggable cards, pan/zoom canvas, SVG dependency arrows.
