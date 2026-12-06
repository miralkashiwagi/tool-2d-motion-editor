# 2D横スクロールアクション敵モーションエディター 本番実装仕様書（完全最新版）

## 1. 概要と目的
本仕様書は、ブラウザ単一HTMLプロトタイプで検証した2Dアクション向け敵キャラクターモーション編集機能をベースに、**Cloudflare Pages/Workers・D1・R2** 上の本番Webエディターおよび**外部AIエージェント連携（REST API / リモートMCP）**を実装するための完全最新版仕様書である。

### 1.1 対象敵タイプと拡張性
- 人型・四足獣・ドラゴン・鳥・植物に加え、スライム・機械・砲台・浮遊体・異形など将来追加される未知の敵タイプにも対応する。
- 固定の骨格テンプレートや固定 `role` 列挙に縛られず、「ボーン階層＋格子メッシュ変形（4×4等）＋描画順（`zOrder`）＋疑似奥行き（スケール/反転）＋当たり判定（`hitbox`/`hurtbox`）＋汎用イベント」の組み合わせで表現する。

### 1.2 設計原則
1. **フロントエンドは素のTypeScript（Vanilla TS）:** React/Vue/Svelte等のUIフレームワークは使わず、`TypeScript + Vite + PixiJS（またはCanvas） + DOM/CSS` で実装する。
2. **AIアシストは外部連携前提:** 画像切り出しやモーション生成AIの推論処理はエディター内部に抱え込まず、外部AIが仕様とリグ情報を読み取ってAPI/MCP経由で編集し、人間がエディターで微調整して出力するパイプラインとする。
3. **再生・停止挙動の明確化:**
   - **停止中（`stopped: true`）** または終端到達後の再生は `0F` から開始する。
   - **一時停止中（`stopped: false`, `playing: false`）**（コマ送り・トラッククリック・キー選択・キャンバス操作で止めた状態を含む）の再生は現在フレームから再開する。
4. **ZIP一括インポート・エクスポート対応:** `character.json` と `parts/` 画像群を含む `.zip` の一括読み込みと、JSON＋組み込みAI向け要約メモの出力に対応する。

---

## 2. 推奨技術スタックとリポジトリ構成

### 2.1 技術スタック
- **フロントエンド:** Vanilla TypeScript + Vite + PixiJS（メッシュ頂点変形・ボーン・判定描画・タイムラインUI）
- **バックエンド＆外部AI連携:** Cloudflare Workers（TypeScript、REST API + リモートMCP）
- **データベース:** Cloudflare D1（プロジェクト・キャラメタ・アニメーション索引・リビジョン履歴）
- **オブジェクトストレージ:** Cloudflare R2（パーツ画像、モーションJSON、スナップショットJSON、ZIP/出力物）

### 2.2 モノレポ構成
```text
/
├── package.json
├── pnpm-workspace.yaml
├── packages/
│   └── shared/                 # 共通型定義、JSONスキーマ、補間・メッシュ・要約ロジック
│       ├── package.json
│       └── src/
│           ├── types.ts
│           ├── interpolate.ts
│           ├── mesh.ts
│           └── summary.ts
├── apps/
│   ├── worker/                 # Cloudflare Workers（REST API + リモートMCP + D1/R2）
│   │   ├── package.json
│   │   ├── wrangler.toml
│   │   ├── schema.sql
│   │   └── src/
│   │       ├── index.ts
│   │       ├── mcp.ts
│   │       ├── zip.ts
│   │       └── storage.ts
│   └── web/                    # フロントエンド（Vanilla TS + Vite + PixiJS）
│       ├── package.json
│       ├── vite.config.ts
│       └── src/
│           ├── main.ts
│           ├── store.ts
│           ├── api.ts
│           ├── zipClient.ts
│           ├── viewport.ts
│           ├── timeline.ts
│           ├── inspector.ts
│           └── exporter.ts
└── docs/
    └── ai-motion-guide.md      # 外部AI・組み込みAI向け操作/出力ガイド
```

---

## 3. 共有データモデル仕様（`packages/shared`）

### 3.1 キャラクター・リグ定義（`CharacterSpec`）
```ts
export type FacingDirection = "right" | "left";
export type EaseType = "linear" | "stepped" | "cubic-in" | "cubic-out" | "cubic-in-out";

export interface TransformTRS {
  x: number;
  y: number;
  rot: number; // deg
  sx: number;
  sy: number;
}

export interface PartSpec {
  id: string;
  name: string;
  file?: string;       // ZIP/R2内の相対パス（例: "parts/dragon_wing_front.svg"）
  r2Key?: string;      // R2保存キー
  kind?: string;
  w: number;
  h: number;
  color?: string;
  pivotX: number;      // 0.0〜1.0
  pivotY: number;      // 0.0〜1.0
  meshCols: number;    // デフォルト 4
  meshRows: number;    // デフォルト 4
}

export interface BoneSpec {
  id: string;
  role: string;        // 固定Enumではなく自由文字列（例: "root", "core", "pelvis", "limb", "wing", "tail", "weapon" 等）
  parentId: string | null;
  length: number;
  notes?: string;
  bindPose: TransformTRS;
}

export interface SlotSpec {
  id: string;
  boneId: string;
  partId: string;
  zOrder: number;
  visible: boolean;
  tags?: string[];
}

export interface CharacterSpec {
  id: string;
  projectId?: string;
  name: string;
  archetypeHint?: string; // 自由文字列（例: "humanoid", "dragon_wyvern", "plant", "turret", "slime" 等）
  notes?: string;
  fps: number;            // デフォルト 60
  facing: FacingDirection;
  parts: Record<string, PartSpec>;
  bones: BoneSpec[];
  slots: SlotSpec[];
  animations: Record<string, AnimationSpec>;
}
```

### 3.2 アニメーション・トラック・判定・イベント仕様（`AnimationSpec`）
```ts
export interface PhaseRange {
  name: string;        // 例: "anticipation", "active", "recovery"
  label?: string;      // UI表示ラベル（例: "溜め", "発生", "硬直"）
  startFrame: number;
  endFrame: number;
  color?: string;
}

export interface BoneKeyframe extends TransformTRS {
  frame: number;
  ease?: EaseType;
  _aiEdited?: boolean; // 外部AIによる直近更新ハイライト用メタフラグ
}

export interface MeshVertexOffset {
  c: number;
  r: number;
  dx: number;
  dy: number;
}

export interface MeshKeyframe {
  frame: number;
  ease?: EaseType;
  offsets: MeshVertexOffset[];
  _aiEdited?: boolean;
}

export interface SlotOrderKeyframe {
  frame: number;
  zOrder: number;
  ease?: EaseType;
  _aiEdited?: boolean;
}

export interface BoxKeyframe {
  frame: number;
  active: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CollisionBoxTrack {
  id: string;
  type: "hitbox" | "hurtbox";
  boneId: string;
  payload?: Record<string, unknown>; // damage, knockbackX, knockbackY, hitstopFrames, tags 等
  keys: BoxKeyframe[];
}

export interface MotionEvent {
  frame: number;
  name: string;        // 例: "play_se", "spawn_vfx", "spawn_projectile", "ai_window", "custom_state" 等
  params?: Record<string, unknown>;
}

export interface AnimationSpec {
  durationFrames: number;
  loop: boolean;
  phases: PhaseRange[];
  boneTracks: Record<string, BoneKeyframe[]>;
  meshTracks: Record<string, MeshKeyframe[]>;
  slotOrderTracks: Record<string, SlotOrderKeyframe[]>;
  boxes: CollisionBoxTrack[];
  events: MotionEvent[];
}
```

### 3.3 補間・評価ルール（`packages/shared/src/interpolate.ts`）
- 存在しないボーンIDや未定義ロールを参照してもエラー停止せず、安全にスキップまたはバインド姿勢／デフォルト値を返すこと。
- イージング関数は `linear`、`stepped`、`cubic-in`、`cubic-out`、`cubic-in-out` をサポートする。
- `computeWorldBones` で親子ボーンのワールド座標・回転・スケールを算出し、`slotOrderTracks` の補間値でスロット描画順（`zOrder`）を決定する。

---

## 4. ZIPアーカイブ仕様（一括インポート・エクスポート）

### 4.1 フォルダ構造
```text
<character_id>.zip
├── character.json          # CharacterSpec（または { character, animationName } ラッパー）
└── parts/
    ├── <part_a>.svg        # または .png / .webp / .jpg / .gif
    └── <part_b>.png
```

### 4.2 読み込み・パス解決ルール
- ZIP内の `character.json`（または直下/ルート内の `.json`）をUTF-8テキストとしてパースする。
- 各 `PartSpec` の `file`（または `src`、未指定時は `parts/<partId>.svg`）を基準にZIPエントリを検索する（先頭 `./` や `/` の揺れを吸収し、完全一致 → `parts/` 付与一致 → ファイル名一致の順で解決）。
- 読み込んだ画像は MIME タイプ（`image/svg+xml`, `image/png`, `image/webp`, `image/jpeg`, `image/gif`）を判別して Blob / Object URL 化（本番R2保存時はR2オブジェクトへアップロード）する。
- `w` / `h` が未指定または `0` の場合、画像読み込み完了時の `naturalWidth` / `naturalHeight`（上限値クランプ可）を補完する。

---

## 5. Cloudflare バックエンド＆外部AI連携仕様（`apps/worker`）

### 5.1 D1 スキーマ（`schema.sql`）
```sql
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  archetype_hint TEXT,
  rig_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS animations (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL,
  name TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(character_id, name)
);

CREATE TABLE IF NOT EXISTS revisions (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL,
  animation_name TEXT NOT NULL,
  source TEXT NOT NULL, -- 'human' | 'ai'
  note TEXT,
  r2_snapshot_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);
```

### 5.2 R2 キー命名規則
- パーツ画像: `projects/{projectId}/characters/{characterId}/parts/{filename}`
- アニメーションJSON: `projects/{projectId}/characters/{characterId}/animations/{animName}.json`
- リビジョンスナップショット: `projects/{projectId}/characters/{characterId}/revisions/{animName}/{revisionId}.json`

### 5.3 REST API エンドポイント
- `GET /health`：ヘルスチェック
- `GET /api/characters` / `POST /api/characters`：キャラ一覧・作成
- `GET /api/characters/:id` / `PUT /api/characters/:id`：キャラ詳細・リグ/パーツ更新
- `GET /api/characters/:id/animations/:animName` / `PUT /api/characters/:id/animations/:animName`：アニメーションJSON取得・保存
- `POST /api/characters/:id/animations/:animName/snapshots`：スナップショット作成（`revisions` レコード＋R2保存）
- `GET /api/characters/:id/animations/:animName/revisions`：リビジョン一覧取得
- `POST /api/revisions/:revId/restore`：指定リビジョンへ復元
- `POST /api/assets` / `GET /api/assets/:key`：パーツ画像アップロード・取得
- `POST /api/characters/import-zip`：ZIP一括取り込み（R2へ画像・JSON展開＋D1登録）

### 5.4 リモートMCP ツール仕様（`/mcp`）
外部AIエージェントが仕様と対象キャラのリグを読んだうえで操作できるよう、以下のMCPツールを提供する。
1. `list_characters`: キャラ一覧（`id`, `name`, `archetypeHint`, アニメーション名一覧）を返す。
2. `get_character_rig`: 対象キャラの `bones`（`id`, `role`, `parentId`, `length`, `notes`, `bindPose`）、`slots`（`id`, `boneId`, `partId`, `zOrder`, `tags`）、`parts` メタ情報を返す。
3. `get_animation`: 指定キャラ・アニメーションの `durationFrames`, `loop`, `phases`, `boneTracks`, `meshTracks`, `slotOrderTracks`, `boxes`, `events` を返す。
4. `create_snapshot`: AI編集前の状態をスナップショット保存し、`revisionId` を返す。
5. `upsert_bone_keyframes`: 指定ボーン・フレームのキーフレームを追加・更新（`_aiEdited: true` を付与。存在しないボーンIDは警告付きで安全にスキップ）。
6. `upsert_mesh_keyframes`: 指定スロット・フレームの格子メッシュ頂点オフセット（`c`, `r`, `dx`, `dy`）を追加・更新（`_aiEdited: true` を付与）。
7. `set_attack_window`: 予備動作・発生・硬直の `phases` と、指定 `hitbox` のアクティブ区間・判定メタ・イベントを一括設定する。
- 全ツールレスポンスに、変更内容の簡潔なサマリーテキストを含める。

---

## 6. フロントエンドエディター仕様（`apps/web`）

### 6.1 画面レイアウト（4ペイン＋ヘッダー＋モーダル）
- **ヘッダー:** キャラ切替、アニメーション切替、新規アニメ追加、ZIP一括インポート、JSON＋要約出力、JSONインポート、保存。
- **左ペイン（階層・パーツ）:** ボーン階層ツリー（AI編集バッジ表示対応）、スロット／パーツ一覧（`zOrder`・割り当てボーン表示）、画像追加。
- **中央ビューポート（プレビュー＆直接操作）:**
  - ボーン操作モード（ジョイント付近ドラッグで回転打刻、背景ドラッグでパン）
  - メッシュ頂点（4×4等）モード（格子線・頂点ハンドル表示、頂点クリック選択＆直接ドラッグで `dx`/`dy` キーフレームリアルタイム打刻、逆変換でパン/ズーム/向き反転に対応）
  - オニオンスキン表示切替、ボーン表示切替、当たり判定表示切替、左右反転（`L/R`）、視点リセット
- **右ペイン（インスペクター）:**
  - 選択ボーンの `role`（自由文字列）、親ボーン、`x`, `y`, `rot`, `sx`, `sy`, `ease` 編集とキー反映／ボーン削除
  - 選択スロットの割り当てボーン、`zOrder`、表示切替、メッシュ頂点 `col`/`row`/`dx`/`dy` 編集とキー打刻／スロット削除
  - 現在フレームの有効判定数・発火イベント表示、判定ボックス（`hitbox`/`hurtbox`）の有効切替・座標・サイズ編集、イベントの追加・削除
- **下部タイムライン:**
  - `▶ 再生` / `❚❚ 一時停止`、`■ 停止`、`◀ -1F`、`+1F ▶`、ループ切替、FPS、総尺（F）、再生状態バッジ
  - フェーズ帯表示（`anticipation` / `active` / `recovery` 等）
  - ボーン・メッシュ・判定・イベントの各トラックとキーフレームドット（クリックでフレーム移動＆キー選択）
  - 現在フレームキー打刻、選択キー削除

### 6.2 出力仕様（JSON＋組み込みAI向け要約）
- 組み込みAIがゲームエンジンへ実装しやすいよう、以下の2点をセットで表示・コピー・ダウンロードできるようにする。
  1. **モーションJSON:** キャラクター／リグ／スロット／アニメーション（`boneTracks`, `meshTracks`, `slotOrderTracks`, `boxes`, `events`, `phases`）
  2. **モーション要約（Markdownテキスト）:** キャラID・名前・アーキタイプヒント・FPS・総尺・ループ有無・ボーン一覧・フェーズ区間・判定ボックス有効フレーム・発火イベント一覧

---

## 7. 実装マイルストーンと完了基準

1. **M1（`packages/shared`）:** 型定義、補間・ワールド行列・メッシュ補間・要約生成関数の実装とユニットテスト。
2. **M2（`apps/worker`）:** D1スキーマ適用、R2読み書き、REST API、ZIP展開取り込み、リモートMCPツール実装。
3. **M3（`apps/web`）:** 4ペインUI、ビューポート描画（ボーン回転・4×4メッシュ頂点直接ドラッグ打刻・判定・オニオンスキン）、タイムライン再生/停止/一時停止制御、ZIP/JSON入出力・要約出力の実装。
4. **M4（通し結合確認）:** 兵士・ドラゴン（または未知タイプ）のZIPインポート → 外部AI（MCP/API）経由でのキーフレーム編集 → エディターでの微調整・判定/イベント設定 → JSON＋要約出力まで一気通貫で動作確認完了。