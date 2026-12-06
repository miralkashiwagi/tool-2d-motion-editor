## Efficient Code Reading & Editing (Prefer CLI Batching)
- **Reading**: Limit `read_file` to inspecting images/PDFs or skimming the overall structure of 1–2 unfamiliar files. When checking multiple files or targeted lines, do not chain `read_file` calls—locate line numbers with `git grep -n` first, then fetch only the relevant ranges in a single `run_command` (`sed -n`).
- **Editing**: Limit `edit_file` to small, localized changes (1–2 files, 1–2 hunks each). Never queue multiple `edit_file` calls for **3+ hunks in the same file** or across **3+ files**—use a single `python3 - <<'PY'` batch replacement script with uniqueness assertions instead.
- **Context Isolation**: When an implementation spans **20+ files**, do not accumulate all edits in the parent session; delegate logical units (e.g., per commit or package) to subagents to prevent context bloat and late-turn slowdown.

### Few-shot: Reading Multiple Locations
Bad: Calling `read_file` repeatedly across target files.
Good: Extracting exact line ranges in one command.
```sh
sed -n '45,65p; 210,230p' apps/server/src/a.ts; echo '---'; sed -n '10,35p' apps/server/src/b.ts
```

### Few-shot: Multi-hunk / Multi-file Editing
Bad: Firing parallel `edit_file` calls against the same file or many files.
Good: Single-quoted heredoc (`<<'PY'` to prevent shell `$` / backtick expansion) with `assert count == 1`.
```sh
python3 - <<'PY'
from pathlib import Path

def edit(path: str, reps: list[tuple[str, str]]) -> None:
    p = Path(path)
    s = p.read_text()
    for old, new in reps:
        assert s.count(old) == 1, f"{path}: count={s.count(old)} for {old[:80]!r}"
        s = s.replace(old, new, 1)
    p.write_text(s)

edit("apps/server/src/a.ts", [
    ('import { Foo } from "./Foo.ts";\n', ""),
    ("  readonly foo: Foo;\n", ""),
])
edit("apps/server/src/b.ts", [
    ("run(scope, foo)", "run(scope)"),
])
PY
```

## エージェント運用
- 
- メインエージェントが Neon などの上位モデルで動作している場合、**実際の実装作業（コード編集、ファイル作成・削除、ビルド・テスト実行など）は原則として下位モデルのサブエージェントに委譲**してください。
- **役割分担**:
  - **メインエージェント（Neon 等）**: 要件整理、コード調査、設計・実装方針の決定、事前提案と合意形成、サブエージェントへの具体的な指示作成、最終報告を担当します。
  - **実装サブエージェント（下位モデル）**: メインから渡された方針・仕様に基づき、実際のファイル変更とビルド・テスト検証を担当します。
- **委譲の方法**:
  - `invoke_subagent` を使用し、`TypeName: "self"`（書き込み権限あり）、`Model: "flash"` を指定して実装を委譲してください（単純な定型作業や大量の機械的処理は `Model: "flash_lite"` も可）。
  - 委譲プロンプトには、変更対象ファイル、具体的な実装内容、遵守すべき制約、実行すべきテスト・ビルドコマンド、完了条件を明確に含めてください。
  - 独立して進められる複数タスクがある場合は、複数のサブエージェントに並列で委譲してかまいません。
- **再委譲の禁止（ループ防止）**:
  - すでにサブエージェントとして起動されている場合、または下位モデル（Flash / Flash Lite 等）で動作している場合は、さらに実装を再委譲せず、自分自身で直接実装・検証を完了してください。