import {
  EASINGS,
  type AnimationSpec,
  type CharacterSpec,
  type EaseType,
  type PhaseRange,
  type TransformTRS,
} from "@motion-editor/shared";

export const MOTION_CRAFT_GUIDE_URI = "motion-editor://guides/motion-craft";

export interface MotionCraftGuideOptions {
  character?: CharacterSpec;
  animationName?: string;
  animation?: AnimationSpec;
  feedback?: string;
}

export interface FeedbackRecipe {
  id: string;
  title: string;
  symptomsJa: string[];
  symptomsEn: string[];
  keywords: string[];
  cause: string;
  fixOperations: string[];
  exampleDelta: string;
}

export interface VisualCritiqueCriterion {
  id: string;
  title: string;
  checkQuestions: string[];
}

export interface MotionBoneSummary {
  id: string;
  parentId: string | null;
  role: string;
  length: number;
  bindPose: TransformTRS;
  notes?: string;
}

export interface MotionSlotSummary {
  id: string;
  boneId: string;
  partId: string;
  zOrder: number;
  meshCols: number;
  meshRows: number;
}

export interface MotionCharacterBrief {
  characterId: string;
  name: string;
  facing: CharacterSpec["facing"];
  fps: number;
  archetypeHint?: string;
  notes?: string;
  bones: MotionBoneSummary[];
  slots: MotionSlotSummary[];
  existingAnimations: string[];
}

export interface MotionAnimationBrief {
  animationName: string;
  durationFrames: number;
  loop: boolean;
  phases: PhaseRange[];
  usedBoneIds: string[];
  usedMeshSlotIds: string[];
  boxCount: number;
  eventCount: number;
}

export interface MotionCraftGuideData {
  guideUri: string;
  conventionsSummary: {
    coordinateSpace: string;
    angleUnit: string;
    boneTrackSemantics: string;
    easingValues: EaseType[];
    meshSpace: string;
    defaultFps: number;
  };
  twoStageWorkflow: {
    stage1DesignBeforeNumbers: string[];
    stage2AuthoringAndVerification: string[];
  };
  corePrinciples: {
    easingAndTiming: {
      summary: string;
      easingUsage: Record<EaseType, string>;
    };
    anticipation: string;
    overshootAndFollowThrough: string;
    secondaryMotionOverlapLag: string;
    weightGroundingSquashStretch: string;
    jointBoneRules: string;
    loopContinuity: string;
  };
  feedbackRecipes: FeedbackRecipe[];
  feedbackQuery?: string;
  matchedFeedbackRecipes?: FeedbackRecipe[];
  visualCritiqueRubric: {
    steps: string[];
    criteria: VisualCritiqueCriterion[];
  };
  targetAnimationName?: string;
  characterBrief?: MotionCharacterBrief;
  animationBrief?: MotionAnimationBrief;
  markdown: string;
}

const FEEDBACK_RECIPES: FeedbackRecipe[] = [
  {
    id: "stiff_robotic_linear",
    title: "ロボットっぽい / 硬い / カクカク / 等速すぎる (Stiff, Robotic, Linear)",
    symptomsJa: ["ロボットっぽい", "硬い", "カクカク", "等速すぎる", "機械的"],
    symptomsEn: ["stiff", "robotic", "linear", "mechanical", "jerky"],
    keywords: [
      "ロボット",
      "硬い",
      "硬く",
      "固い",
      "カクカク",
      "等速",
      "機械",
      "stiff",
      "robotic",
      "linear",
      "mechanical",
      "jerky",
    ],
    cause:
      "全区間の ease が linear のまま、全ボーンが同一フレームで開始・停止しており、終点のオーバーシュートもないため等速で不自然に見える。",
    fixOperations: [
      "boneTracks[*][i].ease を役割に応じて変更: 溜め・加速開始は 'cubic-in'（easeIn）、勢いよく出て減速・着地・停止前は 'cubic-out'（easeOut）、待機や往復は 'cubic-in-out'（easeInOut）。",
      "親ボーンと末端ボーン（arm/weapon/tail/hair）のピークフレームを 2〜4f ずらす（Overlap/Lag）。",
      "主動作の目標姿勢の直後に 5〜15% 行き過ぎるオーバーシュートキーを置き、3〜6f かけて目標値へ戻す。",
    ],
    exampleDelta:
      "frame 10 (rot: 60, ease: 'cubic-out') -> frame 13 (rot: 68, ease: 'cubic-in-out') -> frame 18 (rot: 60)",
  },
  {
    id: "weightless_floaty",
    title: "重みがない / 軽い / ペラペラ (Weightless, Floaty)",
    symptomsJa: ["重みがない", "軽い", "ペラペラ", "ふわふわ", "浮いている"],
    symptomsEn: ["weightless", "floaty", "light", "no weight"],
    keywords: [
      "重み",
      "軽い",
      "軽く",
      "ペラペラ",
      "ふわふわ",
      "重さ",
      "weightless",
      "floaty",
      "weight",
      "light",
    ],
    cause:
      "root.y の上下動・着地時の沈み込みがなく、重力を感じる加速（cubic-in）や着地の受け止めが不足している。",
    fixOperations: [
      "踏み切り直前と着地直後に root.y を -6〜-14px 下げ、脚ボーン（thigh/shin）を曲げて腰を落とす。",
      "落下区間は 'cubic-in' で重力加速させ、着地後の沈み込み〜立ち上がりは 'cubic-out' で長めに余韻を取る。",
      "着地・インパクトの 2〜4f に軽い体積保存スクワッシュ（例: root または body に sx: 1.08, sy: 0.92）を入れ、4〜6f 後に (1, 1) へ戻す。",
    ],
    exampleDelta:
      "root: frame 20 (y: 0, sx: 1.08, sy: 0.92, ease: 'cubic-out') -> frame 23 (y: -10, sx: 1.06, sy: 0.94, ease: 'cubic-in-out') -> frame 29 (y: 0, sx: 1, sy: 1)",
  },
  {
    id: "weak_lacks_punch",
    title: "迫力がない / 弱そう / メリハリがない (Weak, Lacks Punch)",
    symptomsJa: ["迫力がない", "弱そう", "メリハリがない", "地味", "パンチがない"],
    symptomsEn: ["weak", "lacks punch", "no impact", "flat"],
    keywords: [
      "迫力",
      "弱い",
      "弱そう",
      "メリハリ",
      "パンチ",
      "インパクト",
      "地味",
      "weak",
      "lacks punch",
      "punch",
      "impact",
    ],
    cause:
      "予備動作（anticipation）が浅い・短いか、主動作（active）にフレームをかけすぎて速度差が出ていない。ヒットストップも不足している。",
    fixOperations: [
      "anticipation フェーズで逆方向へ大きく引く（肩・胴体・武器を 15〜35° 引き、root.y も下げて 'cubic-in' で溜める）。",
      "active フェーズを 3〜6f（60fps）へ圧縮し、一気に目標角度を振り切る（'cubic-out'）。",
      "ヒット瞬間に 'stepped' を使って 2〜4f ポーズを固定（ヒットストップ）し、set_attack_window の phases / hitbox と同期させる。",
    ],
    exampleDelta:
      "anticipation F0..F12 (rot: -45, ease: 'cubic-in') -> active F12..F16 (rot: 85, ease: 'stepped') -> hitstop F16..F19 (rot: 85, ease: 'cubic-out') -> follow-through F22 (rot: 95)",
  },
  {
    id: "foot_sliding_floating",
    title: "足が浮く / 滑る / ムーンウォーク (Foot Sliding, Floating)",
    symptomsJa: ["足が浮く", "滑る", "ムーンウォーク", "接地していない"],
    symptomsEn: ["foot sliding", "floating", "moonwalk", "slipping"],
    keywords: [
      "足",
      "浮く",
      "浮い",
      "滑る",
      "滑り",
      "ムーンウォーク",
      "接地",
      "foot sliding",
      "sliding",
      "floating",
      "moonwalk",
      "ground",
    ],
    cause:
      "y-up 原点 (0, 0) の地面に対して、root.y の高さと脚関節の角度（rot）が噛み合っていない、または接地相の root.x 移動と接地脚の後方送り速度が一致していない。",
    fixOperations: [
      "接地フェーズでは足先が y=0 付近に留まるよう、膝・股関節を曲げた分だけ root.y を下げる。",
      "歩行・走行の接地中は、接地側レッグの回転送り（ease: 'linear'）と root.x の前進量（またはその場ループなら接地足同士の逆位相送り）を一致させる。",
      "足を上げる（遊脚）フェーズと接地（立脚）フェーズで ease を使い分け、接地瞬間に余計な横滑りを入れない。",
    ],
    exampleDelta:
      "接地中: root.y を -6px 下げて leg_thigh rot を前後に振りつつ、遊脚期のみ足首・膝を曲げてクリアランスを確保",
  },
  {
    id: "secondary_motion_lag_missing",
    title: "髪・マント・尻尾・腕先が硬い / 胴体と同時すぎる (Missing Secondary Motion / Drag / Lag)",
    symptomsJa: [
      "髪・マント・尻尾・腕先が硬い",
      "胴体と同時すぎる",
      "追従が遅れていない",
      "棒みたい",
    ],
    symptomsEn: [
      "secondary motion",
      "drag",
      "lag",
      "too synchronized",
      "stiff cape/hair/tail",
    ],
    keywords: [
      "髪",
      "マント",
      "尻尾",
      "腕先",
      "二次動作",
      "遅れ",
      "同時",
      "追従",
      "揺れ",
      "secondary motion",
      "secondary",
      "drag",
      "lag",
      "overlap",
      "hair",
      "cape",
      "tail",
    ],
    cause:
      "親ボーン（root/torso/head）と同じフレームに子ボーンや柔らかパーツのキーが打たれており、慣性による遅延（Overlap/Drag）が表現されていない。",
    fixOperations: [
      "親ボーン → 中間ボーン → 末端ボーン（arm/weapon/tail/hair/cape）の順に、到達・反転ピークフレームを 2〜4f ずつ後ろへずらす。",
      "親が急停止した後も、子ボーンは進行方向へ 3〜5f 行き過ぎてから遅れて戻るようにキーを追加する。",
      "meshCols/meshRows > 1 のパーツには upsert_mesh_keyframes（meshTracks[slotId]）を使い、先端側の頂点（c/r の端）を画像ローカル座標（+x右, +y下, px）で移動と逆方向にたわませる。",
    ],
    exampleDelta:
      "torso peak F10 -> upper_arm peak F12 (+2f) -> forearm/weapon peak F14 (+4f); meshOffsets 先端 dx: -12, dy: 6 at F12",
  },
  {
    id: "hyperextension_flipped_joint",
    title: "関節が逆に曲がる / 折れる (Hyperextension, Flipped Joint)",
    symptomsJa: ["関節が逆に曲がる", "折れる", "逆向きに回転", "変な方向に曲がる"],
    symptomsEn: ["hyperextension", "flipped joint", "bending backwards", "wrong rotation"],
    keywords: [
      "関節",
      "逆",
      "折れる",
      "折れ",
      "曲がる",
      "回転方向",
      "hyperextension",
      "flipped",
      "joint",
      "backwards",
    ],
    cause:
      "y-up / CCW+ / rot=0 が +Y 上向きという規約、または boneTracks が親ローカル絶対値である規約を取り違え、逆符号や ±180° をまたぐ回転角を設定した。",
    fixOperations: [
      "get_character_rig で対象ボーンの bindPose.rot・parentId・facing を確認し、可動域の回転符号（CCW が +、CW が -）を検証する。",
      "bindPose.rot からの差分ではなく親ローカル絶対 rot に修正し、肘・膝が自然な一方向へ曲がる角度範囲に制限する。",
      "350° のような大回り補間ではなく -10° のように連続した近い角度値を使う。",
    ],
    exampleDelta:
      "bindPose.rot = -15 の肘で少し曲げる場合: delta の +25 ではなく親ローカル絶対値 rot = 10（または意図した曲げ方向へ連続値）を指定",
  },
  {
    id: "timing_too_fast_or_slow",
    title: "速すぎる / 遅すぎる / 読めない (Too Fast, Too Slow, Timing)",
    symptomsJa: ["速すぎる", "遅すぎる", "読めない", "一瞬で終わる", "もっさり"],
    symptomsEn: ["too fast", "too slow", "timing", "unreadable", "sluggish"],
    keywords: [
      "速すぎ",
      "速い",
      "遅すぎ",
      "遅い",
      "読めない",
      "一瞬",
      "もっさり",
      "テンポ",
      "タイミング",
      "too fast",
      "too slow",
      "timing",
      "fast",
      "slow",
      "unreadable",
    ],
    cause:
      "60fps（1フレーム ≒ 16.7ms）に対してフェーズ配分が偏っており、予備動作が短すぎて視認できない、または主動作のフレーム数が多すぎて鈍重に見える。",
    fixOperations: [
      "60fps 基準でフェーズ比率を再設計する（標準近接攻撃の目安: anticipation 8〜16f / active 3〜6f / recovery 10〜18f）。",
      "速すぎて読めない場合は anticipation の溜めフレームを増やし、active 直前のタメ（cubic-in）を明確にする。",
      "遅すぎ・もっさりする場合は active 区間のフレームを詰めて 'cubic-out' で抜けさせ、durationFrames と phases も合わせて更新する。",
    ],
    exampleDelta:
      "60fps 攻撃例: phases = [anticipation: 0..11, active: 12..16, recovery: 17..32], durationFrames: 33",
  },
  {
    id: "parts_detached_drifting",
    title: "パーツが外れる / バラバラになる (Parts Detached, Drifting)",
    symptomsJa: ["パーツが外れる", "バラバラになる", "関節が離れる", "ズレる"],
    symptomsEn: ["detached", "drifting", "parts separating", "broken rig"],
    keywords: [
      "外れる",
      "外れ",
      "バラバラ",
      "離れる",
      "ズレる",
      "千切れる",
      "detached",
      "drifting",
      "separating",
    ],
    cause:
      "root 以外の通常関節ボーン（arm, leg, head 等）のキーフレームで x, y を bindPose から動かしてしまっている、または差分値のつもりで x, y=0 等を上書きした。",
    fixOperations: [
      "root 以外の関節ボーンの boneTracks では x, y を bindPose.x, bindPose.y に固定する（upsert_bone_keyframes では x, y を省略すれば既存/bindPose が維持される）。",
      "キャラクター全体の移動・ジャンプ・沈み込みはすべて root ボーンの x, y に集約する。",
    ],
    exampleDelta:
      "upsert_bone_keyframes({ boneId: 'forearm', frame: 10, rot: 45, ease: 'cubic-out' }) // x, y は省略して bindPose を維持",
  },
  {
    id: "loop_seam_pop",
    title: "ループがガクッと飛ぶ (Loop Seam, Pop)",
    symptomsJa: ["ループがガクッと飛ぶ", "繋ぎ目が途切れる", "ループで跳ねる"],
    symptomsEn: ["loop seam", "pop", "loop discontinuity", "snaps at loop"],
    keywords: [
      "ループ",
      "飛ぶ",
      "飛び",
      "繋ぎ目",
      "つなぎ目",
      "途切れる",
      "跳ねる",
      "loop",
      "seam",
      "pop",
    ],
    cause:
      "loop: true のアニメーションで frame 0 と最終フレーム（durationFrames）の姿勢・速度方向が一致していない、または境界直前の ease が急すぎる。",
    fixOperations: [
      "すべてのアクティブな boneTracks / meshTracks について、frame: 0 と frame: durationFrames（または終端）の x, y, rot, sx, sy, offsets を一致させる。",
      "ループ境界をまたぐ前後のキーフレームの ease を 'cubic-in-out' にし、周期的な連続速度を保つ。",
      "二次動作の遅延（Overlap）を入れている場合、子ボーンのサイクルも durationFrames 周期で折り返して frame: 0 の状態に戻す。",
    ],
    exampleDelta:
      "loop: true, durationFrames: 48 の場合: 全ボーンで frame 0 === frame 48 の数値を一致させ、終端へ戻る区間を ease: 'cubic-in-out' に設定",
  },
];

const VISUAL_CRITIQUE_RUBRIC: {
  steps: string[];
  criteria: VisualCritiqueCriterion[];
} = {
  steps: [
    "1. 動画またはコンタクトシート左上の焼き込みフレーム番号（例: `F00`, `F12`）とフェーズ名ラベルから、違和感がある具体的なフレーム番号・区間を特定する。",
    "2. 下記の4観点（シルエット / 重心・接地 / タイミング・緩急 / 軌跡・二次動作の遅れ）で原因を診断し、該当するフィードバックレシピと照合する。",
    "3. 修正対象となる具体的な `boneId` / `slotId`、フレーム番号、変更後の `rot`/`x`/`y`/`sx`/`sy`/`ease`/`offsets` を言語化したうえで、`create_snapshot` → `upsert_bone_keyframes` / `upsert_mesh_keyframes` / `set_attack_window` → `get_motion_diff` の順で修正と検証を行う。",
  ],
  criteria: [
    {
      id: "silhouette",
      title: "シルエット (Silhouette & Readability)",
      checkQuestions: [
        "主要ポーズ（構え・予備動作最大・ヒット瞬間）の輪郭が、他パーツと重なり潰れずに一目で読めるか？",
        "予備動作（anticipation）と主動作（active）で対照的な傾き・シルエット差が出ているか？",
      ],
    },
    {
      id: "weight_and_grounding",
      title: "重心・接地 (Weight & Grounding)",
      checkQuestions: [
        "接地すべき足が地面ライン y=0 から浮いたり滑ったり（ムーンウォーク）していないか？",
        "`root.y` の沈み込みと脚角度、着地・インパクト時の軽いスクワッシュ（`sx`/`sy`）で重さが伝わるか？",
      ],
    },
    {
      id: "timing_and_easing",
      title: "タイミング・緩急 (Timing & Easing)",
      checkQuestions: [
        "60fps 前提で、予備動作が短すぎて視認できない（または主動作が長すぎて鈍い）箇所はないか？",
        "`linear` だらけになっておらず、`cubic-in`（溜め）、`cubic-out`（勢い・減速）、`cubic-in-out`（滑らか往復）、`stepped`（ヒットストップ）が適切に使われているか？",
      ],
    },
    {
      id: "arcs_and_secondary_lag",
      title: "軌跡・二次動作の遅れ (Arcs & Overlap/Lag)",
      checkQuestions: [
        "剣・手先・尻尾の軌道が直線的（ロボット的）ではなく滑らかな円弧（Arc）を描いているか？",
        "親ボーンに対して子ボーン（arm/weapon/tail/hair/cape）や `meshTracks` の変形ピークが 2〜4f 遅れて追従し、目標姿勢で 5〜15% のオーバーシュートが入っているか？",
      ],
    },
  ],
};

function matchFeedbackRecipes(feedback: string): FeedbackRecipe[] {
  const query = feedback.trim().toLowerCase();
  if (!query) return [];

  const scored: Array<{ recipe: FeedbackRecipe; score: number }> = [];
  for (const recipe of FEEDBACK_RECIPES) {
    let score = 0;
    for (const kw of recipe.keywords) {
      if (query.includes(kw.toLowerCase())) {
        score += kw.length >= 4 ? 2 : 1;
      }
    }
    for (const sym of [...recipe.symptomsJa, ...recipe.symptomsEn]) {
      if (query.includes(sym.toLowerCase())) {
        score += 3;
      }
    }
    if (score > 0) {
      scored.push({ recipe, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map((item) => item.recipe);
}

function buildCharacterBrief(character: CharacterSpec): MotionCharacterBrief {
  const partMap = character.parts ?? {};
  return {
    characterId: character.id,
    name: character.name,
    facing: character.facing,
    fps: character.fps,
    ...(character.archetypeHint
      ? { archetypeHint: character.archetypeHint }
      : {}),
    ...(character.notes ? { notes: character.notes } : {}),
    bones: character.bones.map((b) => ({
      id: b.id,
      parentId: b.parentId,
      role: b.role,
      length: b.length,
      bindPose: { ...b.bindPose },
      ...(b.notes ? { notes: b.notes } : {}),
    })),
    slots: character.slots.map((s) => {
      const part = partMap[s.partId];
      return {
        id: s.id,
        boneId: s.boneId,
        partId: s.partId,
        zOrder: s.zOrder,
        meshCols: part?.meshCols ?? 4,
        meshRows: part?.meshRows ?? 4,
      };
    }),
    existingAnimations: Object.keys(character.animations ?? {}),
  };
}

function buildAnimationBrief(
  animationName: string,
  animation: AnimationSpec,
): MotionAnimationBrief {
  return {
    animationName,
    durationFrames: animation.durationFrames,
    loop: animation.loop,
    phases: animation.phases.map((p) => ({ ...p })),
    usedBoneIds: Object.keys(animation.boneTracks ?? {}),
    usedMeshSlotIds: Object.keys(animation.meshTracks ?? {}),
    boxCount: (animation.boxes ?? []).length,
    eventCount: (animation.events ?? []).length,
  };
}

function formatRecipeMarkdown(recipe: FeedbackRecipe): string[] {
  return [
    `### ${recipe.title} (\`${recipe.id}\`)`,
    `- **症状キーワード**: ${recipe.symptomsJa.join(" / ")} (${recipe.symptomsEn.join(", ")})`,
    `- **原因**: ${recipe.cause}`,
    "- **修正操作**:",
    ...recipe.fixOperations.map((op) => `  - ${op}`),
    `- **調整例 (60fps)**: \`${recipe.exampleDelta}\``,
    "",
  ];
}

export function buildMotionCraftGuideData(
  options?: MotionCraftGuideOptions,
): MotionCraftGuideData {
  const character = options?.character;
  const animationName = options?.animationName?.trim() || undefined;
  const animation = options?.animation;
  const feedbackQuery = options?.feedback?.trim() || undefined;

  const conventionsSummary: MotionCraftGuideData["conventionsSummary"] = {
    coordinateSpace:
      "y-up (+x forward in facing direction, +y up, origin (0, 0) at character feet)",
    angleUnit: "deg (counter-clockwise CCW positive); rot=0 points along +Y (upward)",
    boneTrackSemantics:
      "boneTracks and upsert_bone_keyframes (x, y, rot, sx, sy) are parent-local ABSOLUTE values (NOT deltas from bindPose). Omitted fields fall back to existing keyframe at the same frame or bindPose.",
    easingValues: [...EASINGS],
    meshSpace:
      "meshTracks[slotId] / upsert_mesh_keyframes use c (0..meshCols-1), r (0..meshRows-1), dx, dy in part image-local space (+x right, +y down, px).",
    defaultFps: 60,
  };

  const twoStageWorkflow: MotionCraftGuideData["twoStageWorkflow"] = {
    stage1DesignBeforeNumbers: [
      "まず `get_character_rig` でボーン階層（`parentId`）・`length`・`bindPose`・`facing`（`right` / `left`）・スロット/`meshCols`x`meshRows` を確認する。",
      "いきなり数値キーフレームを書かず、先に言語で以下を設計する: (1) フェーズ分割（`anticipation` / `active` / `recovery` と 60fps でのフレーム配分）、(2) 重心（`root`）軌道（x/y 移動と沈み込み）、(3) 接地足・アンカー（どの足が `y=0` に接地し、脚角度とどう連動するか）。",
      "既存アニメーションがある場合は `get_animation` で Few-shot 参照し、そのキャラクター特有の回転符号（`rot` の `+`/`-` 向き）・角度感・テンポを把握する。",
    ],
    stage2AuthoringAndVerification: [
      "編集前に必ず `create_snapshot` を取得してロールバック可能にする。",
      "`upsert_bone_keyframes` / `upsert_mesh_keyframes` / `set_attack_window` でキーフレーム・フェーズ・ヒットボックスを更新する。",
      "変更後に `get_motion_diff` を呼び出し、変更差分・意図しないトラック書き換え・人間ノートとの整合を確認する。",
    ],
  };

  const corePrinciples: MotionCraftGuideData["corePrinciples"] = {
    easingAndTiming: {
      summary:
        "全区間 `linear` だらけの等速モーションを避ける。各キーフレームの `ease` は「そのキーから次のキーへの補間カーブ」を指定する（60fps 基準）。",
      easingUsage: {
        "cubic-in":
          "easeIn（溜め→急加速）: 予備動作の終わりから主動作への振り出し、ジャンプの落下加速などに使う。",
        "cubic-out":
          "easeOut（勢いよく出て減速・着地）: 振り抜き後の減速、オーバーシュート到達、着地時の受け止めに使う。",
        "cubic-in-out":
          "easeInOut（自然な往復・待機）: 待機呼吸、オーバーシュートからの戻し、ループ境界の滑らかな接続に使う。",
        stepped:
          "step（ヒットストップ・瞬間切替）: 攻撃ヒット時の 2〜4f ポーズ固定（ヒットストップ）や瞬間的な構え切替に使う。",
        linear:
          "等速補間: 接地足の後方送りや一定速度の移動など、等速が物理的に正しい区間のみに限定する。",
      },
    },
    anticipation:
      "主動作の直前に逆方向へ小さく引く（例: 斬撃前に腰を落とし `root.y` を下げつつ肩・腕を逆方向へ 10〜30° 引く）。目安は 60fps で 6〜14f、`cubic-in` へ繋ぐとタメと爆発力が出る。",
    overshootAndFollowThrough:
      "目標角度でピタッと即停止させない。目標姿勢より進行方向へ 5〜15% 行き過ぎたキーを打ち（`cubic-out`）、その 3〜6f 後に目標角度へ戻す（`cubic-in-out`）ことで重さと余韻を生む。",
    secondaryMotionOverlapLag:
      "親ボーン（`root`/`torso`）→ 中間ボーン（`upper_arm`/`shoulder`）→ 子ボーン・末端（`forearm`/`weapon`/`tail`/`hair`/`cape`）の順に、ピークフレームを **2〜4 フレームずつ遅らせる**。柔らかいパーツは `meshTracks`（`upsert_mesh_keyframes`）で先端グリッド頂点も移動と逆方向へ遅らせてたわませる。",
    weightGroundingSquashStretch:
      "原点 `(0, 0)` が足元（y-up）。接地足が浮いたり滑ったりしないよう、`root.y` の上下と脚ボーンの `rot` を必ず連動させる。着地・踏切・強攻撃では `root.y` の沈み込みと軽い体積保存スクワッシュ＆ストレッチ（例: `sx: 1.08, sy: 0.92`、伸びは `sx: 0.94, sy: 1.08`）を 2〜5f だけ入れ、直後に `(1, 1)` へ戻す。",
    jointBoneRules:
      "通常の関節ボーンは **`rot`（deg CCW+、`rot=0` は `+Y` 上向き）を動かし、`x, y` は `bindPose` を維持**する（全体の平行移動・ジャンプ・沈み込みは `root` で行う）。`boneTracks` の値は `bindPose` からの差分ではなく**親ローカル絶対値**。`upsert_bone_keyframes` で `x, y` を省略すれば既存キーまたは `bindPose` が自動維持される。",
    loopContinuity:
      "`loop: true` のアニメーションでは、`frame: 0` と最終フレーム（`durationFrames`）の姿勢（`x, y, rot, sx, sy` および `offsets`）を滑らかに一致させ、境界区間の `ease` を `cubic-in-out` 等にして繋ぎ目のガクつきを防ぐ。",
  };

  const matchedFeedbackRecipes = feedbackQuery
    ? matchFeedbackRecipes(feedbackQuery)
    : undefined;

  const characterBrief = character ? buildCharacterBrief(character) : undefined;
  const animationBrief = animation
    ? buildAnimationBrief(animationName ?? "(current)", animation)
    : undefined;

  const mdLines: string[] = [
    "# tool-2d-motion-editor Motion Craft & Feedback Guide",
    "",
    "## Tool Specification Quick Reference",
    `- **Coordinate space**: ${conventionsSummary.coordinateSpace}`,
    `- **Angles & bone axis**: ${conventionsSummary.angleUnit}`,
    `- **Keyframe semantics**: ${conventionsSummary.boneTrackSemantics}`,
    `- **Valid \`ease\` values**: ${conventionsSummary.easingValues.map((e) => `\`${e}\``).join(", ")} (default \`linear\`; applies from keyframe to next keyframe)`,
    `- **Mesh deformation**: ${conventionsSummary.meshSpace}`,
    `- **Frame rate**: ${character?.fps ?? conventionsSummary.defaultFps} fps (default 60fps)`,
    "",
  ];

  if (feedbackQuery) {
    mdLines.push(`## Highlighted Feedback Recipes (Query: "${feedbackQuery}")`);
    if (matchedFeedbackRecipes && matchedFeedbackRecipes.length > 0) {
      for (const recipe of matchedFeedbackRecipes) {
        mdLines.push(...formatRecipeMarkdown(recipe));
      }
    } else {
      mdLines.push(
        "- 指定されたフィードバックに完全一致するキーワードが見つかりませんでした。下記の全レシピおよび視覚批評ルーブリックを参照して、該当する症状（タイミング・緩急・接地・二次動作・絶対値座標）を特定してください。",
        "",
      );
    }
  }

  if (characterBrief) {
    mdLines.push(
      `## Character Context: ${characterBrief.name} (\`${characterBrief.characterId}\`)`,
      `- **Facing**: \`${characterBrief.facing}\` (+x forward) | **FPS**: ${characterBrief.fps}${characterBrief.archetypeHint ? ` | **Archetype**: \`${characterBrief.archetypeHint}\`` : ""}`,
      ...(characterBrief.notes ? [`- **Notes**: ${characterBrief.notes}`] : []),
      `- **Existing animations**: ${characterBrief.existingAnimations.length > 0 ? characterBrief.existingAnimations.map((a) => `\`${a}\``).join(", ") : "(none)"}`,
      "- **Bone hierarchy**:",
      ...characterBrief.bones.map(
        (b) =>
          `  - \`${b.id}\` (parent: \`${b.parentId ?? "null"}\`, role: \`${b.role}\`, length: ${b.length}, bindPose: {x:${b.bindPose.x}, y:${b.bindPose.y}, rot:${b.bindPose.rot}, sx:${b.bindPose.sx}, sy:${b.bindPose.sy}})${b.notes ? ` — ${b.notes}` : ""}`,
      ),
      ...(characterBrief.slots.length > 0
        ? [
            "- **Slots / Mesh grids**:",
            ...characterBrief.slots.map(
              (s) =>
                `  - \`${s.id}\` -> bone \`${s.boneId}\`, part \`${s.partId}\` (zOrder=${s.zOrder}, mesh=${s.meshCols}x${s.meshRows})`,
            ),
          ]
        : []),
      "",
    );
  }

  if (animationBrief) {
    mdLines.push(
      `## Target Animation Context: \`${animationBrief.animationName}\``,
      `- **Duration**: ${animationBrief.durationFrames}F | **Loop**: ${animationBrief.loop} | **Boxes**: ${animationBrief.boxCount} | **Events**: ${animationBrief.eventCount}`,
      `- **Phases**: ${animationBrief.phases.length > 0 ? animationBrief.phases.map((p) => `\`${p.name}\` (${p.startFrame}..${p.endFrame}F)`).join(", ") : "(none)"}`,
      `- **Used boneTracks**: ${animationBrief.usedBoneIds.length > 0 ? animationBrief.usedBoneIds.map((id) => `\`${id}\``).join(", ") : "(none)"}`,
      `- **Used meshTracks**: ${animationBrief.usedMeshSlotIds.length > 0 ? animationBrief.usedMeshSlotIds.map((id) => `\`${id}\``).join(", ") : "(none)"}`,
      "",
    );
  } else if (animationName) {
    mdLines.push(
      `## Target Animation Name: \`${animationName}\``,
      "- *(Animation does not exist on the server yet — design phases and tracks before authoring with `upsert_bone_keyframes` / `set_attack_window`.)*",
      "",
    );
  }

  mdLines.push(
    "## 1. Two-Stage Workflow (設計 → 数値生成)",
    "### Stage 1: Rig Inspection & Verbal Motion Design",
    ...twoStageWorkflow.stage1DesignBeforeNumbers.map((s) => `- ${s}`),
    "### Stage 2: Snapshot, Authoring & Diff Verification",
    ...twoStageWorkflow.stage2AuthoringAndVerification.map((s) => `- ${s}`),
    "",
    "## 2. Core Principles for Natural 2D Motion",
    `- **イージングと緩急 (\`ease\`)**: ${corePrinciples.easingAndTiming.summary}`,
    ...EASINGS.map(
      (ease) =>
        `  - \`${ease}\`: ${corePrinciples.easingAndTiming.easingUsage[ease]}`,
    ),
    `- **予備動作 (Anticipation)**: ${corePrinciples.anticipation}`,
    `- **オーバーシュート＆フォロースルー (Overshoot & Follow-through)**: ${corePrinciples.overshootAndFollowThrough}`,
    `- **二次動作の遅延 (Overlap / Lag)**: ${corePrinciples.secondaryMotionOverlapLag}`,
    `- **重心・接地・スクワッシュ＆ストレッチ**: ${corePrinciples.weightGroundingSquashStretch}`,
    `- **関節ボーンの鉄則 (絶対値・\`x,y\` 維持)**: ${corePrinciples.jointBoneRules}`,
    `- **ループ整合性 (\`loop: true\`)**: ${corePrinciples.loopContinuity}`,
    "",
    "## 3. Visual Critique Rubric (動画・コンタクトシート診断手順)",
    "### 診断・修正フロー",
    ...VISUAL_CRITIQUE_RUBRIC.steps.map((s) => `- ${s}`),
    "### 4観点チェックリスト",
    ...VISUAL_CRITIQUE_RUBRIC.criteria.flatMap((c) => [
      `- **${c.title}**`,
      ...c.checkQuestions.map((q) => `  - ${q}`),
    ]),
    "",
    "## 4. Feedback Translation Recipes (「こう言われたらこう動かす」)",
    ...FEEDBACK_RECIPES.flatMap((recipe) => formatRecipeMarkdown(recipe)),
  );

  return {
    guideUri: MOTION_CRAFT_GUIDE_URI,
    conventionsSummary,
    twoStageWorkflow,
    corePrinciples,
    feedbackRecipes: FEEDBACK_RECIPES,
    ...(feedbackQuery ? { feedbackQuery } : {}),
    ...(matchedFeedbackRecipes ? { matchedFeedbackRecipes } : {}),
    visualCritiqueRubric: VISUAL_CRITIQUE_RUBRIC,
    ...(animationName && !animationBrief ? { targetAnimationName: animationName } : {}),
    ...(characterBrief ? { characterBrief } : {}),
    ...(animationBrief ? { animationBrief } : {}),
    markdown: mdLines.join("\n"),
  };
}

export function buildDesignNaturalMotionPromptText(params: {
  character?: CharacterSpec;
  animationName?: string;
  motionGoal: string;
  styleNotes?: string;
}): string {
  const guide = buildMotionCraftGuideData({
    character: params.character,
    animationName: params.animationName,
  });

  const lines: string[] = [
    `Design and author a natural 2D skeletal/mesh animation in tool-2d-motion-editor.`,
    "",
    `- **Motion goal**: ${params.motionGoal}`,
    ...(params.animationName
      ? [`- **Target animationName**: \`${params.animationName}\``]
      : []),
    ...(params.styleNotes ? [`- **Style / feel notes**: ${params.styleNotes}`] : []),
    "",
    "Follow the 2-stage workflow strictly:",
    "1. **Design before numbers**:",
    "   - Inspect the rig hierarchy (`get_character_rig`) and any existing animation (`get_animation`) for rotation sign conventions and scale.",
    "   - First write out the verbal design: phase split (`anticipation` / `active` / `recovery` at 60fps), `root` center-of-gravity trajectory, grounded foot/anchor plan, and parent->child overlap/lag timing (2-4 frames).",
    "2. **Author & verify**:",
    "   - If the animation already exists, call `create_snapshot` first.",
    "   - Remember: y-up, deg CCW+, `rot=0` points along `+Y`, `boneTracks` are parent-local ABSOLUTE values (keep joint `x, y` at `bindPose` and move translation via `root`), and valid `ease` values are `linear`, `stepped`, `cubic-in`, `cubic-out`, `cubic-in-out`.",
    "   - Apply anticipation, overshoot (5-15% + 3-6f settle), 2-4f secondary lag (and `upsert_mesh_keyframes` for soft parts), then call `get_motion_diff`.",
    "",
    guide.markdown,
  ];

  return lines.join("\n");
}

export function buildRefineMotionFeedbackPromptText(params: {
  character?: CharacterSpec;
  animationName: string;
  animation?: AnimationSpec | null;
  feedback: string;
}): string {
  const guide = buildMotionCraftGuideData({
    character: params.character,
    animationName: params.animationName,
    animation: params.animation ?? undefined,
    feedback: params.feedback,
  });

  const lines: string[] = [
    `Refine animation \`${params.animationName}\` based on user/visual feedback in tool-2d-motion-editor.`,
    "",
    `- **User / Visual Feedback**: ${params.feedback}`,
    "",
    "Required diagnostic & refinement workflow:",
    "1. If reviewing a video or contact sheet, identify exact burned-in frame numbers (`Fxx`) and phase names where the issue occurs.",
    "2. Diagnose using the 4 visual critique criteria (Silhouette, Weight & Grounding, Timing & Easing, Arcs & Secondary Lag) and the matched feedback recipes below.",
    "3. Call `get_animation` (and `get_character_rig` if needed) to inspect current keyframe values.",
    "4. Call `create_snapshot` BEFORE editing.",
    "5. Explicitly state which `boneId`/`slotId`, frame numbers, and absolute parent-local values (`rot`, `x`, `y`, `sx`, `sy`, `ease`, `offsets`) you are modifying, apply changes with `upsert_bone_keyframes` / `upsert_mesh_keyframes` / `set_attack_window`, and verify with `get_motion_diff`.",
    "",
    guide.markdown,
  ];

  return lines.join("\n");
}
