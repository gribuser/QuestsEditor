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

- `src-tauri/src/lib.rs` — `load_quest_sources` command taking the **Content** folder and reading hardcoded subpaths `Lua/200_GameProgress` (recursive `.lua`), `Lua/190_GameProgress.lua` (framework/`Bootstrap`), and `Localization/NarrativeDialogs.csv`, and non-English `Localization/Primitive/<lang>/*.po` files, returning file hashes; `write_files` command verifying all hashes and project-root paths before writing any `.lua`/`.csv`/`.po` file, then writing via atomic temp-file rename and returning new hashes.
- Toolbar buttons: folder icon **Open Content folder** (native folder picker, updates window title `QuestsEditor: <Content folder>`), circular arrows **Reload**, floppy disk **Save** (`Ctrl+S` saves; baseline AST/spans stay fixed, dirty state tracks a `lastSaved` snapshot while Save writes the full `B0 → currentDraft` diff and updates file hashes), and **Undo / Redo** icons (`Ctrl+Z` / `Ctrl+Y` outside string inputs/textareas, which use native field undo while focused). Cards with unsaved changes show a yellow border and a `*` in their top-right corner.
- Right details panel (`src/ui/DetailsPanel.ts`, `src/model/draftStore.ts`): shows selected quest's `PlayerQuest.Title` and per-stage `Hint`, `Dialogue`, `Marker3D` (int or empty), `QuestIcon` (`{0, X, Y}` as two inputs `X:Y`), `RiseStateFlags` (validated comma-separated numbers), and read-only `NumParams` derived from `RiseStateFlags`. Drafts update as you type and persist across card selection. Saving applies minimal source-span patches (`src/lua/fieldPatches.ts`) to `.lua` files and minimal `SourceString` cell patches to `NarrativeDialogs.csv`, preserving encoding, line endings, comments, and untouched code.
- `src/lua/encoding.ts` — per-file UTF-8 / CP1251 detection and exact byte round-trip encoding.
- `src/lua/parseQuests.ts` — `luaparse` (5.3, `ranges: true`, `encodingMode: 'none'`) extraction of quest `Name`, `Title.TextToken` and `StartedOn` `GameProgress` triggers. Handles both `GameProgress["X"] = ...` and `GameProgress = { X = ... }`.
- `src/lua/patch.ts` — foundation for future minimal edits: non-overlapping source-span text patches applied on the decoded string. Untouched characters (comments, expressions, functions, indentation) stay byte-identical.
- `src/po/poFile.ts` — span-preserving `.po` parser (`msgctxt` `NarrativeDialogs,<token>`, multiline string continuations, escape decoding/encoding) producing minimal `msgstr` patches plus Unreal-format entry blocks for missing tokens.
- `src/data/csv.ts` — CSV reader with cell spans (foundation for future in-place row edits).
- `src/model/questGraph.ts` — quest cards and directed edges from `StartedOn` GameProgress prerequisites.
- `src/canvas/QuestCanvas.ts` — dagre auto-layout, draggable cards, pan/zoom canvas, SVG dependency arrows.

## Trigger filters (StartedOn / ProgressOn spoilers)

- Populated from `StartedOn.Triggers` and `ProgressOn.Triggers`, with section-level `Delay` and `CheckModeAND` fields (matching `CheckIfEventMatches` in `190_GameProgress.lua`).
- Each filter row has a type selector (event key), per-event adaptive fields (smart searchable quest selector for `GameProgress`, searchable `ProducibleItems` name/ID catalog selector for structure/cargo IDs, C++ `UI_ElementClick` block lists, `InventoryNature` enum, `LocationReached` coordinates supporting Lua expressions like `P2PDOM.DistanceQuantsPerMeter * 5`), and a drop button.
- Non-table filter values (e.g. `= true` in `TechProgress.Master`) are shown read-only; drop still allowed. Non-table or unedited entries produce zero Lua patches.
- Validation blocks Save on nonexistent quest names, nonexistent catalog IDs, invalid states/counts, invalid raw Lua expressions, and duplicate event keys in one `Triggers` table.
- Logic lives in `src/triggers/` (`triggerCatalog.ts`, `triggerDraft.ts`, `triggerPatches.ts`), wired into `DraftSession` minimal patches, `lastSaved` dirty state and Undo/Redo snapshots.

- The trigger section editor (`renderTriggerSectionDraft` in `DetailsPanel.ts`) and section patcher (`buildTriggerSectionLuaPatches` in `src/triggers/triggerPatches.ts`) are shared by branch `StartedOn`/`ProgressOn` and per-stage `ProgressOn` (spoiler below `QuestIcon` in each stage). Open state of stage/spoiler `<details>` blocks is preserved across re-renders.
