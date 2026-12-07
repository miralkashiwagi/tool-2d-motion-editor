# Remote MCP デプロイ & Claude 連携ガイド

本ドキュメントでは、`tool-2d-motion-editor` を **Cloudflare Workers + D1 のみ（R2 不要・クレジットカード登録不要）** の **Free Tier** 範囲内でデプロイし、**Claude Code / Claude Desktop** から Remote MCP 経由でモーション確認・差分取得・実装反映を行う手順をまとめます。

---

## 1. Cloudflare Free Tier ガードレールと本リポジトリの設計

| サービス | Free Tier 上限（目安） | 本リポジトリの対策 |
| --- | --- | --- |
| **Workers + Static Assets** | 100,000 req/日、CPU 10ms/req | 静的ファイル（`apps/web/dist`）は `[assets]` バインディングで Worker 外配信し、`run_worker_first` を `/api/*`, `/mcp`, `/health` に限定してリクエスト消費を最小化 |
| **D1** | 5GB ストレージ / 日次読み書き上限あり | メタデータ（プロジェクト / キャラリグ / アニメ索引 / リビジョン索引）と、`assets` テーブルへのアニメーション JSON・スナップショット JSON・パーツ画像（1件 900KB 上限）をまとめて保存。`MAX_REVISIONS_PER_ANIMATION = "20"` により、スナップショット作成時に古いリビジョンを D1 から自動削除（剪定） |
| **認証** | 単一ユーザー向け Bearer トークン | `REQUIRE_AUTH = "true"`（fail-closed）。`API_AUTH_TOKEN` シークレット未設定時は `/api/*` と `/mcp` を 503 で遮断し、設定時は SHA-256 + `timingSafeEqual` で検証 |

---

## 2. 初回 Cloudflare セットアップ手順

### 2.1 D1 データベース作成とスキーマ適用

```bash
cd apps/worker
npx wrangler login
npx wrangler d1 create motion-editor-db
```

出力された `database_id` を `apps/worker/wrangler.toml` の `[[d1_databases]]` に設定した後、リモートへスキーマを適用します。

```bash
npx wrangler d1 execute motion-editor-db --remote --file=schema.sql
```

### 2.2 Bearer トークンの生成・登録

ランダムなトークンを生成し、Cloudflare Workers Secret として登録します（ここで生成したトークンは Web UI の「接続設定」および Claude の MCP 設定で使用します）。

```bash
# 例: OpenSSL / Node でランダムトークン生成
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# Worker Secret へ登録
npx wrangler secret put API_AUTH_TOKEN
```

### 2.3 Web UI のビルドと Worker デプロイ

リポジトリルートで Web UI をビルドしてから Worker をデプロイします（`wrangler.toml` の `[assets] directory = "../web/dist"` が自動アップロードされます）。

```bash
# リポジトリルートから実行
npm run build
npm run deploy --workspace=@motion-editor/worker
```

デプロイ後、表示された URL（例: `https://tool-2d-motion-editor-worker.<subdomain>.workers.dev`）へアクセスし、ヘッダーの **接続設定**（またはステータスバッジ）から `API_AUTH_TOKEN` を入力して **保存して再接続** を押してください。

> **ローカル開発時**: `apps/worker/.dev.vars.example` を `apps/worker/.dev.vars` にコピーすると `API_AUTH_TOKEN=dev-local-token` が有効になります（認証なしで試す場合は `REQUIRE_AUTH=false` を設定）。

---

## 3. Claude との接続設定

以下では Worker URL を `https://YOUR_WORKER_URL`、トークンを `YOUR_API_AUTH_TOKEN` として記載します。

### 3.1 Claude Code（CLI）

Streamable HTTP トランスポートで直接登録できます。

```bash
claude mcp add --transport http motion-editor https://YOUR_WORKER_URL/mcp \
  --header "Authorization: Bearer YOUR_API_AUTH_TOKEN"
```

プロジェクト共有設定（`.mcp.json`）に書く場合の例（トークンは環境変数等で管理推奨）：

```json
{
  "mcpServers": {
    "motion-editor": {
      "type": "http",
      "url": "https://YOUR_WORKER_URL/mcp",
      "headers": {
        "Authorization": "Bearer ${MOTION_EDITOR_AUTH_TOKEN}"
      }
    }
  }
}
```

### 3.2 Claude Desktop

`claude_desktop_config.json` でリモート MCP を接続する例（`mcp-remote` 経由）：

```json
{
  "mcpServers": {
    "motion-editor": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://YOUR_WORKER_URL/mcp",
        "--header",
        "Authorization:Bearer YOUR_API_AUTH_TOKEN"
      ]
    }
  }
}
```

> **注意**: `mcp-remote` の `--header` 引数ではコロン前後に余分なスペースを入れない形式（`Authorization:Bearer ...`）が安定します。

---

## 4. 推奨ワークフローとプロンプト例

### 4.1 ゲーム → ツールへ反映（Claude から新規キャラ／リグを直接登録）

ゲームのキャラクター定義やボーン構成をもとに、Claude から `upsert_character` を呼び出して新規キャラクター＆リグを登録し、続けて初期モーションを作成できます（既存キャラ更新時に `animations` を省略すると、サーバー上の既存アニメーションは保持されます）。

```text
ゲームの `src/entities/sky_wyvern.ts` の部位・ボーン構成をもとに、
Remote MCP (motion-editor) の `upsert_character` でキャラクター `sky_wyvern` を登録し、
`upsert_bone_keyframes` と `set_attack_window` で `dive_attack` の初期モーションを作成してください。
```

### 4.2 ツール → ゲームへ反映（差分確認・コード更新）

1. **AI が初期モーションを生成**（`create_snapshot(source="ai")` → `upsert_bone_keyframes` / `set_attack_window` 等）
2. **人間が Web UI で微調整**（タイムライン・ボーン・ヒットボックスを調整）
3. **Web UI ヘッダーの「AI用スナップショット」をクリック**し、変更メモ（例: `攻撃発生を2F早めた・ヒットボックス拡大`）を入力して保存
4. **ゲーム実装リポジトリ側の Claude に以下を依頼**:

```text
Remote MCP (motion-editor) でキャラクター `sky_wyvern` / アニメーション `dive_attack` について、
`get_motion_diff` で私がエディタで調整した差分とメモを確認し、
`get_export_payload` の最新データ（`keshin-action-2d-v1`）を使ってゲームの実装コードを修正してください。
```

> **削除操作について（ツール側のみ削除）**: Web UI ヘッダーのキャラ／アニメ横にある「削除」ボタンは、ツール側（Cloudflare D1 およびブラウザの `localStorage`）のデータのみを削除します。ゲームリポジトリ側のファイルには一切影響しません（MCP ツールには削除コマンドを公開していません）。

### 4.3 パーツ画像の登録（MCP 軽量登録 vs HTTP API）

キャラクターの各パーツへの画像登録は、画像サイズと用途に応じて使い分けます。

- **MCP `upload_part_asset`（デフォルト上限 64KB）**:
  - トークン肥大化を防ぐため、軽量な SVG テキストまたは Base64 画像（PNG / WebP / JPEG / GIF、環境変数 `MAX_MCP_ASSET_BYTES` で調整可）のみを受け付けます。
- **HTTP API `POST /api/characters/:id/parts/:partId/asset` / Web UI（D1 単一行上限 900KB まで）**:
  - 64KB を超える高解像度パーツ画像やローカルファイルのアップロードに使用します。`multipart/form-data` と生バイナリの両方に対応しています。

```bash
# multipart/form-data でアップロードする例
curl -X POST "https://YOUR_WORKER_URL/api/characters/sky_wyvern/parts/wing_front/asset" \
  -H "Authorization: Bearer YOUR_API_AUTH_TOKEN" \
  -F "file=@./assets/wing_front.png;type=image/png" \
  -F "w=128" \
  -F "h=96"

# 生バイナリでアップロードする例（任意クエリ: filename, w, h）
curl -X POST "https://YOUR_WORKER_URL/api/characters/sky_wyvern/parts/wing_front/asset?filename=wing_front.png&w=128&h=96" \
  -H "Authorization: Bearer YOUR_API_AUTH_TOKEN" \
  -H "Content-Type: image/png" \
  --data-binary "@./assets/wing_front.png"
```
