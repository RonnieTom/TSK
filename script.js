/**
 * LAPD TR-130 拟真罚单本 - 3.5x 印刷级超清排版 (1080×1872) + 无损矢量缩放 + 拖拽上翻 + 左下撕纸 + 蓝/黑双色圆珠笔引擎
 *
 * 核心修正：
 * 1. 修复背面分裂两块 BUG：背面纸层统一采用 50% 50% 中心点翻转并贴合于顶卷后方 (z = -118px)，与纸本合为完整一体
 * 2. 修复正面底部截断与全套正反面比例：采用真实 LAPD 罚单 0.577 比例 (1080×1872)，所有字号 >=15.5px（远高于浏览器 12px 最小字号限制），底部红框签名、条形码与正反各页 100% 完整紧凑呈现、无多余留空
 * 3. 修复放大变模糊 BUG：3D 渲染面原生 1080×1872×DPR 超采样；常规缩放区间纯下采样零失真，超大倍率 (>1.0x 原生尺寸) 自动切换浏览器级矢量重绘，放大任意倍数均清晰锐利
 */

const PAD_WIDTH = 1080;
const PAD_HEIGHT = 2124;
const DETACHED_HEIGHT = PAD_HEIGHT - 80; // 2044px
const STAPLE_EXIT_Y = 72;
const BASE_SERIAL_NUM = 35941;
const FLIP_DURATION_FWD = 780;
const FLIP_DURATION_BWD = 820;

const PEN_PALETTE = {
    blue: "#193b8a",
    black: "#1e2022"
};

let currentPenColor = PEN_PALETTE.blue;

const COVER_PAGE = {
    key: "cover",
    color: "#ceddc2",
    backColor: "#c7d6bb",
    frontTpl: "tpl-cover-front",
    backTpl: "tpl-cover-back",
    name: "#ceddc2"
};

const CYCLE_PAGES = [
    {
        key: "white",
        copyTitle: "COURT COPY",
        isCarbon: false,
        color: "#f8f6f0",
        backColor: "#f5f3ec",
        frontTpl: "tpl-citation-front",
        backTpl: "tpl-white-back",
        name: "白色"
    },
    {
        key: "cream",
        copyTitle: "DEFENDANT COPY",
        isCarbon: true,
        color: "#faebc3",
        backColor: "#f6e6bc",
        frontTpl: "tpl-citation-front",
        backTpl: "tpl-cream-back",
        name: "#faebc3"
    },
    {
        key: "pink",
        copyTitle: "AGENCY COPY",
        isCarbon: true,
        color: "#f6b2d9",
        backColor: "#f1add4",
        frontTpl: "tpl-citation-front",
        backTpl: "tpl-pink-back",
        name: "#f6b2d9"
    }
];

function hexToRgba(hex, alpha) {
    const clean = hex.replace("#", "");
    const num = parseInt(clean, 16);
    return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${alpha})`;
}

function formatSerial(setIndex) {
    return `J0${BASE_SERIAL_NUM + Math.max(0, setIndex)}`;
}

/* ==========================================================================
   1. 廉价草浆纸纤维纹理 (384×384 无缝平铺) 与顶卷背面微缩文字纹理
   ========================================================================== */
const GRAIN_TILE_SIZE = 384;
let paperGrainCanvas = null;
let coverGrainCanvas = null;

function createCheapPaperTexture({ isCover = false } = {}) {
    const size = GRAIN_TILE_SIZE;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return { url: "none", canvas };

    const imgData = ctx.createImageData(size, size);
    const data = imgData.data;

    let seed = isCover ? 749201 : 318457;
    const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
    };

    const gridN = 14;
    const pulpGrid = new Float32Array(gridN * gridN);
    for (let i = 0; i < pulpGrid.length; i++) pulpGrid[i] = rand() * 2 - 1;

    const streakWave = new Float32Array(size);
    for (let x = 0; x < size; x++) {
        streakWave[x] =
            Math.sin((x / size) * Math.PI * 22) * 0.22 +
            Math.cos((x / size) * Math.PI * 48 + 1.3) * 0.18 +
            (rand() - 0.5) * 0.35;
    }

    const sampleGrid = (gx, gy) => {
        const x0 = ((Math.floor(gx) % gridN) + gridN) % gridN;
        const y0 = ((Math.floor(gy) % gridN) + gridN) % gridN;
        const x1 = (x0 + 1) % gridN;
        const y1 = (y0 + 1) % gridN;
        const fx = gx - Math.floor(gx);
        const fy = gy - Math.floor(gy);
        const sx = fx * fx * (3 - 2 * fx);
        const sy = fy * fy * (3 - 2 * fy);
        const v00 = pulpGrid[y0 * gridN + x0];
        const v10 = pulpGrid[y0 * gridN + x1];
        const v01 = pulpGrid[y1 * gridN + x0];
        const v11 = pulpGrid[y1 * gridN + x1];
        return (v00 * (1 - sx) + v10 * sx) * (1 - sy) + (v01 * (1 - sx) + v11 * sx) * sy;
    };

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const idx = (y * size + x) * 4;
            const blotch =
                sampleGrid((x / size) * gridN, (y / size) * gridN) * 0.62 +
                sampleGrid((x / size) * gridN * 2 + 1.9, (y / size) * gridN * 2 + 3.1) * 0.38;
            const coarseTooth = (rand() - 0.5) * (isCover ? 1.5 : 1.28);
            const val = blotch * 1.16 + streakWave[x] * 0.52 + coarseTooth;

            if (val >= 0) {
                data[idx] = 255;
                data[idx + 1] = 252;
                data[idx + 2] = 244;
                data[idx + 3] = Math.min(42, Math.round(val * (isCover ? 23 : 20)));
            } else {
                data[idx] = 44;
                data[idx + 1] = 37;
                data[idx + 2] = 28;
                data[idx + 3] = Math.min(34, Math.round(-val * (isCover ? 18 : 15)));
            }
        }
    }
    ctx.putImageData(imgData, 0, 0);

    const fiberCount = isCover ? 280 : 210;
    for (let i = 0; i < fiberCount; i++) {
        const x = rand() * size;
        const y = rand() * size;
        const len = 9 + rand() * 20;
        const angle = rand() * Math.PI * 2;
        const curve = (rand() - 0.5) * 9;
        const isLight = rand() > 0.52;

        ctx.strokeStyle = isLight
            ? `rgba(255, 252, 244, ${(0.05 + rand() * 0.07).toFixed(3)})`
            : `rgba(54, 45, 33, ${(0.04 + rand() * 0.06).toFixed(3)})`;
        ctx.lineWidth = 1.0 + rand() * 1.1;

        const ex = x + Math.cos(angle) * len;
        const ey = y + Math.sin(angle) * len;
        const cx = (x + ex) * 0.5 - Math.sin(angle) * curve;
        const cy = (y + ey) * 0.5 + Math.cos(angle) * curve;

        for (const ox of [-size, 0, size]) {
            for (const oy of [-size, 0, size]) {
                if (
                    Math.max(x, ex) + ox < -6 ||
                    Math.min(x, ex) + ox > size + 6 ||
                    Math.max(y, ey) + oy < -6 ||
                    Math.min(y, ey) + oy > size + 6
                ) {
                    continue;
                }
                ctx.beginPath();
                ctx.moveTo(x + ox, y + oy);
                ctx.quadraticCurveTo(cx + ox, cy + oy, ex + ox, ey + oy);
                ctx.stroke();
            }
        }
    }

    const speckCount = isCover ? 110 : 64;
    for (let i = 0; i < speckCount; i++) {
        const sx = rand() * size;
        const sy = rand() * size;
        const r = 0.9 + rand() * 1.8;
        ctx.fillStyle = `rgba(62, 50, 36, ${(0.07 + rand() * 0.13).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
    }

    return { url: `url("${canvas.toDataURL("image/png")}")`, canvas };
}

function createRollBackPrintUrl() {
    const w = PAD_WIDTH;
    const h = PAD_HEIGHT;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "none";

    ctx.fillStyle = "rgba(42, 44, 40, 0.34)";
    ctx.font = "bold 25px Arial, sans-serif";
    ctx.fillText("WHAT YOU NEED TO DO / REVERSE INSTRUCTIONS", 56, 118);
    ctx.font = "19px Arial, sans-serif";
    const sampleLines = [
        "Step 1: Check which box is marked on the front of this citation.",
        "Step 2: Follow instructions for APPEAR IN COURT or RESPOND TO CITATION.",
        "Missing court or failing to respond on time may result in a warrant or added fees.",
        "Option A: Pay or Ask for Reduction  |  Option B: Request Traffic School",
        "Option C: Dispute Citation (Trial)  |  Option D: Correctable ('Fix-It' Violation)",
        "Officers should make a reasonable effort to verify identification information provided."
    ];
    let y = 172;
    while (y < h - 96) {
        for (const ln of sampleLines) {
            if (y > h - 80) break;
            ctx.fillText(ln, 54, y);
            y += 44;
        }
        y += 32;
    }
    return `url("${canvas.toDataURL("image/png")}")`;
}

/* ==========================================================================
   2. 3.5x 超清加长条带几何 (72 + 18*36 + (6*200 + 204) = 72 + 648 + 1404 = 2124px)
   ========================================================================== */
const LOOP_STRIP_COUNT = 18;
const STRIPS = [];

(() => {
    let offset = STAPLE_EXIT_Y;
    for (let i = 0; i < LOOP_STRIP_COUNT; i++) {
        STRIPS.push({ index: i, len: 36, domHeight: 38.6, offset });
        offset += 36;
    }
    for (let i = 0; i < 7; i++) {
        const isLast = i === 6;
        const segLen = isLast ? 204 : 200;
        STRIPS.push({
            index: LOOP_STRIP_COUNT + i,
            len: segLen,
            domHeight: isLast ? segLen : segLen + 2.4,
            offset
        });
        offset += segLen;
    }
})();

const STRIP_COUNT = STRIPS.length; // 25

const REST_FRONT_DEG = new Float32Array(
    STRIPS.map((_, k) => (k < 21 ? 0 : (k - 20) * 0.35))
);

const angleBuffer = new Float32Array(STRIP_COUNT);
const loopAngleBuffer = new Float32Array(STRIP_COUNT);

function smoothstep(edge0, edge1, x) {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
}

function computeRollAngles(n, yieldAmt, out) {
    const clampedN = Math.max(1, n);
    const gRaw = Math.log2(1 + Math.min(clampedN - 1, 18) * 1.05);
    const g = gRaw * (1 - yieldAmt * 0.85);

    // 匹配 18*36 = 648px 顶卷弧长，使纸卷底部自然垂在订书钉下方并随翻页数渐大
    const bellyLen = (120 + g * 23.3) * (1 - yieldAmt * 0.65);
    const climbLen = Math.max(27, (75 + g * 14.4) - yieldAmt * 34);
    const archLen = (192 + g * 25.7) * (1 - yieldAmt * 0.48);
    const startDeg = 6 + yieldAmt * 140;

    const s1 = bellyLen;
    const s2 = s1 + climbLen;
    const s3 = Math.min(640, s2 + archLen);
    const effArch = Math.max(3, s3 - s2);

    for (let k = 0; k < out.length; k++) {
        const s = STRIPS[k].offset - STAPLE_EXIT_Y + STRIPS[k].len * 0.5;
        if (s < s1) {
            out[k] = startDeg + (175 - startDeg) * Math.pow(s / s1, 1.2);
        } else if (s < s2) {
            out[k] = 175 + 22 * ((s - s1) / climbLen);
        } else if (s < s3) {
            const u = (s - s2) / effArch;
            const ease = u < 0.5
                ? 0.5 * Math.pow(u * 2, 0.8)
                : 1 - 0.5 * Math.pow((1 - u) * 2, 0.8);
            out[k] = 197 + (360 - 197) * ease;
        } else {
            out[k] = 360;
        }
    }
}

function computeForwardAngles(t, targetBackDeg, out) {
    for (let k = 0; k < STRIP_COUNT; k++) {
        const u = k / (STRIP_COUNT - 1);
        const peelStart = (1 - u) * 0.24;
        const pPeel = smoothstep(peelStart, peelStart + 0.36, t);
        const peelAngle = pPeel * (10 + 138 * Math.pow(u, 0.9));

        const rollStart = 0.22 + u * 0.30;
        const pRoll = smoothstep(rollStart, Math.min(1, rollStart + 0.48), t);

        const base = REST_FRONT_DEG[k] * (1 - pPeel) + peelAngle;
        out[k] = base * (1 - pRoll) + targetBackDeg[k] * pRoll;
    }
}

function computeBackwardAngles(t, startBackDeg, out) {
    for (let k = 0; k < STRIP_COUNT; k++) {
        const u = k / (STRIP_COUNT - 1);
        const liftStart = (1 - u) * 0.08;
        const pLift = smoothstep(liftStart, liftStart + 0.36, t);
        const midApex = Math.min(startBackDeg[k], 14 + 190 * Math.pow(u, 0.65));

        const landStart = 0.28 + u * 0.32;
        const pLand = smoothstep(landStart, Math.min(1, landStart + 0.40), t);

        const lifted = startBackDeg[k] * (1 - pLift) + midApex * pLift;
        out[k] = lifted * (1 - pLand) + REST_FRONT_DEG[k] * pLand;
    }
}

function computeFrontShadeOpacity(deg) {
    if (deg <= 2) return 0;
    const rad = (deg * Math.PI) / 180;
    const ndotl = 0.48 * Math.sin(rad) + 0.877 * Math.cos(rad);
    return Math.min(0.22, Math.max(0, 0.877 - ndotl) * 0.32);
}

function computeBackShadeOpacity(deg) {
    const rad = (deg * Math.PI) / 180;
    const ndotl = -0.58 * Math.sin(rad) - 0.815 * Math.cos(rad);
    return Math.min(0.26, Math.max(0, 0.96 - ndotl) * 0.21);
}

function applyStripKinematics(stripNodes, anglesDeg, count, zStart = 6.8) {
    let y = STAPLE_EXIT_Y;
    let z = zStart;
    let minFrontY = 9999;

    for (let k = 0; k < count; k++) {
        const deg = anglesDeg[k];
        const rad = (deg * Math.PI) / 180;
        const node = stripNodes[k];

        node.el.style.transform = `translate3d(0px,${y.toFixed(2)}px,${z.toFixed(2)}px) rotateX(${deg.toFixed(2)}deg)`;

        if (node.frontShade) {
            const fOp = computeFrontShadeOpacity(deg);
            if (Math.abs(fOp - node.lastFrontOp) > 0.004) {
                node.frontShade.style.opacity = fOp.toFixed(3);
                node.lastFrontOp = fOp;
            }
        }

        if (node.backShade) {
            const bOp = computeBackShadeOpacity(deg);
            if (Math.abs(bOp - node.lastBackOp) > 0.004) {
                node.backShade.style.opacity = bOp.toFixed(3);
                node.lastBackOp = bOp;
            }
        }

        y += STRIPS[k].len * Math.cos(rad);
        z += STRIPS[k].len * Math.sin(rad);

        if (k < 14 && z > 16 && y < minFrontY) {
            minFrontY = y;
        }
    }

    return { endY: y, endZ: z, minFrontY };
}

/* ==========================================================================
   3. DOM 引用、双色圆珠笔切换与每页状态持久化
   ========================================================================== */
const flipBook = document.getElementById("flip_book");
const basePage = document.getElementById("base_page");
const basePageContent = document.getElementById("base_page_content");
const nextPageBleed = document.getElementById("next_page_bleed");
const nextPageGhostContent = document.getElementById("next_page_ghost_content");
const ownBackGhostContent = document.getElementById("own_back_ghost_content");
const tearRipIndicator = document.getElementById("tear_rip_indicator");

const bookBackSheet = document.getElementById("book_back_sheet");
const bookBackContent = document.getElementById("book_back_content");
const bookBackGhost = document.getElementById("book_back_ghost");

const coverTopPinned = document.getElementById("cover_top_pinned");
const staplesGroup = document.getElementById("staples_group");
const flipCastShadow = document.getElementById("flip_cast_shadow");
const backDrapeSheet = document.getElementById("back_drape_sheet");
const rolledTopLoop = document.getElementById("rolled_top_loop");
const flipLayer = document.getElementById("flip_layer");

const prevBtn = document.getElementById("prev_btn");
const nextBtn = document.getElementById("next_btn");
const flipBookBackBtn = document.getElementById("flip_book_back_btn");
const flipBookBackLabel = document.getElementById("flip_book_back_label");
const tornTrayBtn = document.getElementById("torn_tray_btn");
const tornCountEl = document.getElementById("torn_count");
const indicatorDot = document.getElementById("indicator_dot");
const indicatorText = document.getElementById("indicator_text");
const themeToggle = document.getElementById("theme_toggle");
const penSwatches = document.querySelectorAll(".pen-swatch[data-pen]");

const padViewport = document.getElementById("pad_viewport");
const panStage = document.getElementById("pan_stage");
const zoomStage = document.getElementById("zoom_stage");
const zoomInBtn = document.getElementById("zoom_in_btn");
const zoomOutBtn = document.getElementById("zoom_out_btn");
const zoomResetBtn = document.getElementById("zoom_reset_btn");

const detachedOverlay = document.getElementById("detached_overlay");
const detachedCard = document.getElementById("detached_card");
const detachedTitle = document.getElementById("detached_title");
const detachedPrevTorn = document.getElementById("detached_prev_torn");
const detachedNextTorn = document.getElementById("detached_next_torn");
const detachedFlipBtn = document.getElementById("detached_flip_btn");
const detachedFlipLabel = document.getElementById("detached_flip_label");
const detachedCloseBtn = document.getElementById("detached_close_btn");
const detachedFrontFace = document.getElementById("detached_front_face");
const detachedFrontContent = document.getElementById("detached_front_content");
const detachedFrontGhost = document.getElementById("detached_front_ghost");
const detachedBackFace = document.getElementById("detached_back_face");
const detachedBackContent = document.getElementById("detached_back_content");
const detachedBackGhost = document.getElementById("detached_back_ghost");
const sheetContextMenu = document.getElementById("sheet_context_menu");

let currentIndex = 0;
let currentRolledPageIndex = -1;
let isViewingBookBack = false;
let isTearingAnimationBusy = false;
let lastFlipTime = 0;
const MIN_FLIP_GAP_MS = 90;

const pageStateStore = new Map();
const tornPagesSet = new Set();
const tornPagesList = [];
let activeDetachedListIdx = -1;
let isDetachedShowingBack = false;

function setPenColorMode(penKey) {
    const hex = PEN_PALETTE[penKey] || PEN_PALETTE.blue;
    currentPenColor = hex;
    document.documentElement.style.setProperty("--pen-ink", hex);
    for (const btn of penSwatches) {
        btn.classList.toggle("is-selected", btn.dataset.pen === penKey);
    }
    const active = document.activeElement;
    if (active && active.matches(".pen-inp, .pen-area") && active.value === "") {
        active.style.setProperty("--item-ink", hex);
        active.dataset.inkColor = hex;
    }
}

for (const btn of penSwatches) {
    btn.addEventListener("click", () => setPenColorMode(btn.dataset.pen));
}

function getOrCreatePageState(pageIndex) {
    let st = pageStateStore.get(pageIndex);
    if (!st) {
        st = {
            fields: {},
            fieldInks: {},
            checks: new Set(),
            checkInks: {},
            circles: new Set(),
            circleInks: {},
            dirtySeq: 0
        };
        pageStateStore.set(pageIndex, st);
    }
    return st;
}

function getPageConfig(index) {
    if (index <= 0) {
        return {
            index: 0,
            key: COVER_PAGE.key,
            isCover: true,
            serial: formatSerial(0),
            copyTitle: "BOOK COVER",
            isCarbon: false,
            color: COVER_PAGE.color,
            backColor: COVER_PAGE.backColor,
            frontTpl: COVER_PAGE.frontTpl,
            backTpl: COVER_PAGE.backTpl,
            statusLabel: `封面\n${COVER_PAGE.name}`,
            fullTitle: `封面 · LAPD BOOK ${formatSerial(0)}`
        };
    }

    const zeroBased = index - 1;
    const cycleIdx = zeroBased % 3;
    const setIdx = Math.floor(zeroBased / 3);
    const def = CYCLE_PAGES[cycleIdx];
    const serial = formatSerial(setIdx);

    return {
        index,
        key: def.key,
        isCover: false,
        serial,
        copyTitle: def.copyTitle,
        isCarbon: def.isCarbon,
        color: def.color,
        backColor: def.backColor,
        frontTpl: def.frontTpl,
        backTpl: def.backTpl,
        statusLabel: `${serial}\n${def.copyTitle.split(" ")[0]}`,
        fullTitle: `${serial} · ${def.copyTitle}`
    };
}

function findNextUntornIndex(fromIdx, step) {
    let candidate = fromIdx + step;
    while (candidate >= 0 && tornPagesSet.has(candidate)) {
        candidate += step;
    }
    return candidate;
}

function getUntornFlippedIndices(belowIndex = currentIndex) {
    const arr = [];
    for (let i = 0; i < belowIndex; i++) {
        if (!tornPagesSet.has(i)) arr.push(i);
    }
    return arr;
}

function getTopFlippedPageIndex() {
    const arr = getUntornFlippedIndices(currentIndex);
    return arr.length > 0 ? arr[arr.length - 1] : -1;
}

/* ==========================================================================
   4. 构建正反面 DOM 片段（还原每个栏位独立的蓝/黑笔迹颜色）
   ========================================================================== */
function hydrateNodeWithState(rootNode, pageIndex, isReadOnlyGhost = false) {
    const st = pageStateStore.get(pageIndex);

    const inputs = rootNode.querySelectorAll(".pen-inp, .pen-area");
    for (const inp of inputs) {
        const key = inp.dataset.field;
        const val = st && key && st.fields[key] !== undefined ? st.fields[key] : "";
        const ink = st && key && st.fieldInks[key] ? st.fieldInks[key] : "";
        inp.value = val;
        if (ink) {
            inp.style.setProperty("--item-ink", ink);
            inp.dataset.inkColor = ink;
        } else {
            inp.style.removeProperty("--item-ink");
            delete inp.dataset.inkColor;
        }

        if (isReadOnlyGhost) {
            inp.tabIndex = -1;
            inp.readOnly = true;
        } else {
            inp.dataset.pageIndex = String(pageIndex);
        }
    }

    const checks = rootNode.querySelectorAll(".pen-chk");
    for (const chk of checks) {
        const key = chk.dataset.chk;
        const isOn = Boolean(st && key && st.checks.has(key));
        chk.classList.toggle("is-checked", isOn);
        if (isOn && st.checkInks[key]) {
            chk.style.setProperty("--item-ink", st.checkInks[key]);
            chk.dataset.inkColor = st.checkInks[key];
        } else {
            chk.style.removeProperty("--item-ink");
            delete chk.dataset.inkColor;
        }
        if (!isReadOnlyGhost) chk.dataset.pageIndex = String(pageIndex);
    }

    const circles = rootNode.querySelectorAll(".pen-circ");
    for (const circ of circles) {
        const key = circ.dataset.circ;
        const isOn = Boolean(st && key && st.circles.has(key));
        circ.classList.toggle("is-circled", isOn);
        if (isOn && st.circleInks[key]) {
            circ.style.setProperty("--item-ink", st.circleInks[key]);
            circ.dataset.inkColor = st.circleInks[key];
        } else {
            circ.style.removeProperty("--item-ink");
            delete circ.dataset.inkColor;
        }
        if (!isReadOnlyGhost) circ.dataset.pageIndex = String(pageIndex);
    }
}

function buildSheetSideFragment(cfg, side = "front", isReadOnlyGhost = false) {
    const tplId = side === "front" ? cfg.frontTpl : cfg.backTpl;
    const tpl = document.getElementById(tplId);
    if (!tpl) return document.createDocumentFragment();

    const frag = tpl.content.cloneNode(true);
    if (side === "front" && !cfg.isCover) {
        const root = frag.querySelector(".tr130");
        if (root) root.classList.toggle("is-carbon-copy", cfg.isCarbon);
        const sEl = frag.querySelector(".js-serial");
        if (sEl) sEl.textContent = cfg.serial;
        const bEl = frag.querySelector(".js-barcode-no");
        if (bEl) bEl.textContent = `*${cfg.serial}*`;
        const cEl = frag.querySelector(".js-copy-name");
        if (cEl) cEl.textContent = cfg.copyTitle;
    }

    hydrateNodeWithState(frag, cfg.index, isReadOnlyGhost);
    return frag;
}

document.addEventListener("focusin", (e) => {
    const target = e.target;
    if (target.matches && target.matches(".pen-inp, .pen-area") && target.value === "") {
        target.style.setProperty("--item-ink", currentPenColor);
        target.dataset.inkColor = currentPenColor;
    }
});

document.addEventListener("input", (e) => {
    const target = e.target;
    if (!target.matches(".pen-inp, .pen-area")) return;
    const pageIdx = Number(target.dataset.pageIndex);
    const field = target.dataset.field;
    if (Number.isNaN(pageIdx) || !field) return;

    const st = getOrCreatePageState(pageIdx);
    if (!st.fieldInks[field] || st.fields[field] === "" || target.value.length <= 1) {
        st.fieldInks[field] = currentPenColor;
        target.style.setProperty("--item-ink", currentPenColor);
        target.dataset.inkColor = currentPenColor;
    }
    st.fields[field] = target.value;
    st.dirtySeq += 1;

    refreshGhostLayersForPage(pageIdx);
});

document.addEventListener("click", (e) => {
    const chk = e.target.closest(".pen-chk");
    if (chk && chk.dataset.pageIndex !== undefined) {
        e.stopPropagation();
        const pageIdx = Number(chk.dataset.pageIndex);
        const key = chk.dataset.chk;
        const st = getOrCreatePageState(pageIdx);
        if (st.checks.has(key)) {
            st.checks.delete(key);
            delete st.checkInks[key];
            chk.classList.remove("is-checked");
            chk.style.removeProperty("--item-ink");
            delete chk.dataset.inkColor;
        } else {
            st.checks.add(key);
            st.checkInks[key] = currentPenColor;
            chk.style.setProperty("--item-ink", currentPenColor);
            chk.dataset.inkColor = currentPenColor;
            chk.classList.add("is-checked");
        }
        st.dirtySeq += 1;
        refreshGhostLayersForPage(pageIdx);
        return;
    }

    const circ = e.target.closest(".pen-circ");
    if (circ && circ.dataset.pageIndex !== undefined) {
        e.stopPropagation();
        const pageIdx = Number(circ.dataset.pageIndex);
        const key = circ.dataset.circ;
        const st = getOrCreatePageState(pageIdx);
        if (st.circles.has(key)) {
            st.circles.delete(key);
            delete st.circleInks[key];
            circ.classList.remove("is-circled");
            circ.style.removeProperty("--item-ink");
            delete circ.dataset.inkColor;
        } else {
            st.circles.add(key);
            st.circleInks[key] = currentPenColor;
            circ.style.setProperty("--item-ink", currentPenColor);
            circ.dataset.inkColor = currentPenColor;
            circ.classList.add("is-circled");
        }
        st.dirtySeq += 1;
        refreshGhostLayersForPage(pageIdx);
    }
});

function refreshGhostLayersForPage(changedPageIdx) {
    if (changedPageIdx === currentIndex) {
        const cfg = getPageConfig(currentIndex);
        ownBackGhostContent.replaceChildren(buildSheetSideFragment(cfg, "back", true));
    }
    const nextUntorn = findNextUntornIndex(currentIndex, 1);
    if (changedPageIdx === nextUntorn) {
        const nextCfg = getPageConfig(nextUntorn);
        nextPageGhostContent.replaceChildren(buildSheetSideFragment(nextCfg, "front", true));
    }
    const topFlipped = getTopFlippedPageIndex();
    if (isViewingBookBack && changedPageIdx === topFlipped) {
        const cfg = getPageConfig(topFlipped);
        bookBackGhost.replaceChildren(buildSheetSideFragment(cfg, "front", true));
    }
    if (!detachedOverlay.classList.contains("is-hidden") && activeDetachedListIdx >= 0) {
        const detachedPageIdx = tornPagesList[activeDetachedListIdx];
        if (changedPageIdx === detachedPageIdx) {
            const cfg = getPageConfig(detachedPageIdx);
            detachedFrontGhost.replaceChildren(buildSheetSideFragment(cfg, "back", true));
            detachedBackGhost.replaceChildren(buildSheetSideFragment(cfg, "front", true));
        }
    }
}

/* ==========================================================================
   5. 3D 翻页动画网格池
   ========================================================================== */
const activeFlips = [];
const coverMeshPool = [];
const citationMeshPool = [];
let persistentLoopMesh = null;
let rafId = null;

function createPooledMesh(kind, count, isStaticLoop = false) {
    const container = document.createElement("div");
    container.className = isStaticLoop ? "deform-sheet" : "deform-sheet is-idle";

    const nodes = [];
    const sliceRoots = [];
    const serialRefs = [];
    const barcodeRefs = [];
    const copyNameRefs = [];
    const tr130Roots = [];

    const tplId = kind === "cover" ? "tpl-cover-front" : "tpl-citation-front";
    const tpl = !isStaticLoop ? document.getElementById(tplId) : null;

    for (let k = 0; k < count; k++) {
        const spec = STRIPS[k];
        const stripEl = document.createElement("div");
        stripEl.className = "paper-strip";
        stripEl.style.height = `${spec.domHeight}px`;

        const front = document.createElement("div");
        front.className = "strip-face strip-front";
        front.style.backgroundPosition = `0px -${(spec.offset % GRAIN_TILE_SIZE).toFixed(1)}px`;

        if (tpl) {
            const slice = document.createElement("div");
            slice.className = "strip-custom-slice";
            slice.style.transform = `translateY(-${spec.offset}px)`;

            const box = document.createElement("div");
            box.className = "sheet-content";
            const cloned = tpl.content.cloneNode(true);

            if (kind === "citation") {
                const trRoot = cloned.querySelector(".tr130");
                const sEl = cloned.querySelector(".js-serial");
                const bEl = cloned.querySelector(".js-barcode-no");
                const cEl = cloned.querySelector(".js-copy-name");
                if (trRoot) tr130Roots.push(trRoot);
                if (sEl) serialRefs.push(sEl);
                if (bEl) barcodeRefs.push(bEl);
                if (cEl) copyNameRefs.push(cEl);
            }

            box.appendChild(cloned);
            slice.appendChild(box);
            front.appendChild(slice);
            sliceRoots.push(box);
        }

        const frontShade = document.createElement("div");
        frontShade.className = "strip-shade";
        if (isStaticLoop) frontShade.style.opacity = "0.24";
        front.appendChild(frontShade);

        const back = document.createElement("div");
        back.className = "strip-face strip-back";
        const backPrintY = PAD_HEIGHT - spec.offset - spec.domHeight;
        const backGrainY = backPrintY % GRAIN_TILE_SIZE;
        back.style.backgroundPosition = `0px -${backPrintY.toFixed(1)}px, 0px -${backGrainY.toFixed(1)}px`;

        const backShade = document.createElement("div");
        backShade.className = "strip-shade";
        back.appendChild(backShade);

        stripEl.append(front, back);
        container.appendChild(stripEl);

        nodes.push({
            el: stripEl,
            frontShade: isStaticLoop ? null : frontShade,
            backShade,
            lastFrontOp: -1,
            lastBackOp: -1
        });
    }

    return {
        kind,
        container,
        nodes,
        sliceRoots,
        tr130Roots,
        serialRefs,
        barcodeRefs,
        copyNameRefs,
        hydratedPageIdx: -1,
        hydratedSeq: -1
    };
}

function initPoolsAndStaticLoop() {
    const covMesh = createPooledMesh("cover", STRIP_COUNT, false);
    flipLayer.appendChild(covMesh.container);
    coverMeshPool.push(covMesh);

    for (let i = 0; i < 2; i++) {
        const citMesh = createPooledMesh("citation", STRIP_COUNT, false);
        flipLayer.appendChild(citMesh.container);
        citationMeshPool.push(citMesh);
    }

    persistentLoopMesh = createPooledMesh("staticLoop", LOOP_STRIP_COUNT, true);
    rolledTopLoop.appendChild(persistentLoopMesh.container);
}

function acquireMesh(cfg) {
    let mesh;
    if (cfg.isCover) {
        mesh = coverMeshPool.length > 0 ? coverMeshPool.pop() : createPooledMesh("cover", STRIP_COUNT, false);
    } else {
        mesh = citationMeshPool.length > 0 ? citationMeshPool.pop() : createPooledMesh("citation", STRIP_COUNT, false);
    }

    if (!mesh.container.parentNode) flipLayer.appendChild(mesh.container);

    mesh.container.style.setProperty("--sheet-solid", cfg.color);
    mesh.container.style.setProperty("--sheet-back-solid", cfg.backColor);
    mesh.container.style.setProperty(
        "--slice-grain",
        cfg.isCover ? "var(--cover-grain-url)" : "var(--paper-grain-url)"
    );

    if (!cfg.isCover) {
        for (const r of mesh.tr130Roots) r.classList.toggle("is-carbon-copy", cfg.isCarbon);
        for (const s of mesh.serialRefs) s.textContent = cfg.serial;
        const bText = `*${cfg.serial}*`;
        for (const b of mesh.barcodeRefs) b.textContent = bText;
        for (const c of mesh.copyNameRefs) c.textContent = cfg.copyTitle;
    }

    const st = pageStateStore.get(cfg.index);
    const seq = st ? st.dirtySeq : 0;
    if (seq > 0 || mesh.hydratedSeq > 0) {
        if (mesh.hydratedPageIdx !== cfg.index || mesh.hydratedSeq !== seq) {
            for (const box of mesh.sliceRoots) {
                hydrateNodeWithState(box, cfg.index, true);
            }
            mesh.hydratedPageIdx = cfg.index;
            mesh.hydratedSeq = seq;
        }
    }

    mesh.container.classList.remove("is-idle");
    return mesh;
}

function releaseMesh(mesh) {
    mesh.container.classList.add("is-idle");
    if (mesh.kind === "cover") coverMeshPool.push(mesh);
    else citationMeshPool.push(mesh);
}

/* ==========================================================================
   6. 页面渲染、顶卷更新与「翻转本子看背面」
   ========================================================================== */
function syncStaplesVisibility(livePeelMinY = null) {
    if (tornPagesSet.has(0)) {
        const hasRolled = getUntornFlippedIndices(currentIndex).length > 0;
        staplesGroup.classList.toggle("is-covered", hasRolled);
        coverTopPinned.classList.toggle("is-hidden", hasRolled);
        return;
    }

    if (livePeelMinY !== null) {
        const notCoveredYet = livePeelMinY > -6;
        staplesGroup.classList.toggle("is-covered", !notCoveredYet);
        coverTopPinned.classList.toggle("is-hidden", !notCoveredYet);
        return;
    }

    const coverAnim = activeFlips.find((a) => a.pageIndex === 0);
    if (coverAnim) {
        const notCoveredYet = coverAnim.minFrontY > -6;
        staplesGroup.classList.toggle("is-covered", !notCoveredYet);
        coverTopPinned.classList.toggle("is-hidden", !notCoveredYet);
        return;
    }

    const onFirstPage = currentIndex === 0;
    staplesGroup.classList.toggle("is-covered", !onFirstPage);
    coverTopPinned.classList.add("is-hidden");
}

function renderPersistentLoopPose(yieldAmt = 0) {
    const flippedArr = getUntornFlippedIndices(currentIndex);
    const topFlippedIdx = flippedArr.length > 0 ? flippedArr[flippedArr.length - 1] : -1;
    currentRolledPageIndex = topFlippedIdx;

    if (topFlippedIdx < 0 || !persistentLoopMesh) {
        rolledTopLoop.classList.add("is-hidden");
        backDrapeSheet.classList.add("is-hidden");
        return;
    }

    const rolledCount = flippedArr.length;
    computeRollAngles(rolledCount, yieldAmt, loopAngleBuffer);
    const { endY, endZ } = applyStripKinematics(
        persistentLoopMesh.nodes,
        loopAngleBuffer,
        LOOP_STRIP_COUNT,
        6.8 - yieldAmt * 2.0
    );

    backDrapeSheet.style.transform = `translate3d(0px,${(endY - 2).toFixed(1)}px,${endZ.toFixed(2)}px)`;
    rolledTopLoop.classList.remove("is-hidden");
    backDrapeSheet.classList.toggle("is-hidden", isViewingBookBack);
}

function setRolledLoopAppearance(yieldAmt = 0) {
    const topFlippedIdx = getTopFlippedPageIndex();
    if (topFlippedIdx >= 0 && persistentLoopMesh) {
        const cfg = getPageConfig(topFlippedIdx);
        persistentLoopMesh.container.style.setProperty("--sheet-solid", cfg.color);
        persistentLoopMesh.container.style.setProperty("--sheet-back-solid", cfg.backColor);
        persistentLoopMesh.container.style.setProperty(
            "--slice-grain",
            cfg.isCover ? "var(--cover-grain-url)" : "var(--paper-grain-url)"
        );
        backDrapeSheet.style.setProperty("--drape-solid", cfg.backColor);
    }
    renderPersistentLoopPose(yieldAmt);
}

function renderBasePage(index) {
    const cfg = getPageConfig(index);
    const nextIdx = findNextUntornIndex(index, 1);
    const nextCfg = getPageConfig(nextIdx);

    basePage.style.setProperty("--sheet-color", cfg.color);
    basePage.classList.toggle("is-cover", cfg.isCover);

    nextPageBleed.style.setProperty(
        "--next-sheet-tint",
        hexToRgba(nextCfg.color, cfg.isCover ? 0.03 : 0.055)
    );

    basePageContent.replaceChildren(buildSheetSideFragment(cfg, "front", false));
    nextPageGhostContent.replaceChildren(buildSheetSideFragment(nextCfg, "front", true));
    ownBackGhostContent.replaceChildren(buildSheetSideFragment(cfg, "back", true));
}

function renderBookBackSheet() {
    const topFlippedIdx = getTopFlippedPageIndex();
    if (topFlippedIdx < 0) {
        bookBackSheet.classList.add("is-hidden");
        return;
    }

    const cfg = getPageConfig(topFlippedIdx);
    bookBackSheet.style.setProperty("--back-sheet-color", cfg.backColor);
    bookBackSheet.classList.toggle("is-cover", cfg.isCover);
    bookBackSheet.style.transform = "";
    bookBackContent.replaceChildren(buildSheetSideFragment(cfg, "back", false));
    bookBackGhost.replaceChildren(buildSheetSideFragment(cfg, "front", true));
    bookBackSheet.classList.remove("is-hidden");
}

function setBookBackView(showBack) {
    const topFlippedIdx = getTopFlippedPageIndex();
    if (showBack && topFlippedIdx < 0) return;

    isViewingBookBack = showBack;
    if (isViewingBookBack) {
        renderBookBackSheet();
        backDrapeSheet.classList.add("is-hidden");
    } else {
        bookBackSheet.style.transform = "";
        backDrapeSheet.classList.toggle("is-hidden", topFlippedIdx < 0);
    }

    flipBook.classList.toggle("is-viewing-back", isViewingBookBack);
    updateControlsUI();
}

function updateControlsUI() {
    const topFlippedIdx = getTopFlippedPageIndex();
    const hasPrevUntorn = findNextUntornIndex(currentIndex, -1) >= 0;

    prevBtn.disabled = !hasPrevUntorn;
    flipBookBackBtn.disabled = topFlippedIdx < 0 && !isViewingBookBack;
    flipBookBackBtn.classList.toggle("is-active", isViewingBookBack);
    flipBookBackLabel.textContent = isViewingBookBack ? "回正面" : "看背面";

    const displayCfg = isViewingBookBack && topFlippedIdx >= 0
        ? getPageConfig(topFlippedIdx)
        : getPageConfig(currentIndex);

    indicatorDot.style.backgroundColor = displayCfg.color;
    const suffix = isViewingBookBack ? "\n(背面)" : "";
    indicatorText.innerHTML = (displayCfg.statusLabel + suffix).replace(/\n/g, "<br>");

    tornCountEl.textContent = String(tornPagesList.length);
    tornTrayBtn.classList.toggle("is-hidden", tornPagesList.length === 0);
}

/* ==========================================================================
   7. 上翻 / 翻回 / 拖拽松手衔接动画循环
   ========================================================================== */
function updateGpuCastShadow(progress, direction) {
    const pFront = direction === "forward"
        ? Math.min(1, progress / 0.56)
        : Math.max(0, 1 - Math.max(0, progress - 0.36) / 0.64);

    if (pFront >= 0.99 || pFront <= 0.004) {
        flipCastShadow.style.opacity = "0";
        return;
    }

    const shiftY = -pFront * PAD_HEIGHT * 0.85;
    const alpha = (1 - pFront) * 0.85;
    flipCastShadow.style.transform = `translate3d(0px,${shiftY.toFixed(1)}px,0px)`;
    flipCastShadow.style.opacity = alpha.toFixed(3);
}

function stepAnimations(now) {
    let innerYield = 0;

    for (let i = activeFlips.length - 1; i >= 0; i--) {
        const anim = activeFlips[i];
        const uTime = Math.min(1, Math.max(0, (now - anim.startTime) / anim.duration));
        const rawT = anim.fromT + (anim.toT - anim.fromT) * uTime;

        if (anim.direction === "forward") {
            computeForwardAngles(rawT, anim.rollProfile, angleBuffer);
            innerYield = Math.max(innerYield, smoothstep(0.06, 0.34, rawT));
        } else {
            computeBackwardAngles(rawT, anim.rollProfile, angleBuffer);
            innerYield = Math.max(innerYield, 1 - smoothstep(0.56, 0.94, rawT));
        }

        const res = applyStripKinematics(anim.mesh.nodes, angleBuffer, STRIP_COUNT, 6.8);
        anim.minFrontY = res.minFrontY;

        if (i === activeFlips.length - 1) {
            updateGpuCastShadow(rawT, anim.direction);
        }

        if (uTime >= 1) {
            activeFlips.splice(i, 1);
            anim.onComplete();
        }
    }

    if (currentRolledPageIndex >= 0 && activeFlips.length > 0) {
        renderPersistentLoopPose(innerYield);
    }

    syncStaplesVisibility();

    if (activeFlips.length > 0) {
        rafId = requestAnimationFrame(stepAnimations);
    } else {
        rafId = null;
        flipCastShadow.style.opacity = "0";
        if (currentRolledPageIndex >= 0) {
            renderPersistentLoopPose(0);
        }
    }
}

function ensureAnimationLoop() {
    if (rafId === null) rafId = requestAnimationFrame(stepAnimations);
}

function settleOppositeFlips(targetDirection) {
    for (let i = activeFlips.length - 1; i >= 0; i--) {
        if (activeFlips[i].direction !== targetDirection) {
            const anim = activeFlips[i];
            activeFlips.splice(i, 1);
            anim.onComplete();
        }
    }
}

function flipNext(initialProgress = 0, preAcquiredMesh = null, preLeavingIdx = null) {
    if (isTearingAnimationBusy) return;
    if (isViewingBookBack) {
        setBookBackView(false);
        return;
    }

    const now = performance.now();
    if (preAcquiredMesh === null) {
        if (now - lastFlipTime < MIN_FLIP_GAP_MS) return;
    }
    lastFlipTime = now;

    settleOppositeFlips("forward");

    const leavingIndex = preLeavingIdx !== null ? preLeavingIdx : currentIndex;
    if (preLeavingIdx === null) {
        currentIndex = findNextUntornIndex(leavingIndex, 1);
        renderBasePage(currentIndex);
    }
    updateControlsUI();

    const targetRolledCount = getUntornFlippedIndices(currentIndex).length;
    const pageCfg = getPageConfig(leavingIndex);
    const mesh = preAcquiredMesh || acquireMesh(pageCfg);
    const rollProfile = new Float32Array(STRIP_COUNT);
    computeRollAngles(targetRolledCount, 0, rollProfile);

    computeForwardAngles(initialProgress, rollProfile, angleBuffer);
    applyStripKinematics(mesh.nodes, angleBuffer, STRIP_COUNT, 6.8);

    activeFlips.push({
        direction: "forward",
        pageIndex: leavingIndex,
        fromT: initialProgress,
        toT: 1,
        minFrontY: 9999,
        rollProfile,
        mesh,
        startTime: now,
        duration: Math.max(260, FLIP_DURATION_FWD * (1 - initialProgress * 0.72)),
        onComplete: () => {
            releaseMesh(mesh);
            if (!activeFlips.some((a) => a.direction === "backward")) {
                setRolledLoopAppearance(0);
                bookBackSheet.classList.add("is-hidden");
            }
        }
    });

    syncStaplesVisibility();
    ensureAnimationLoop();
}

function flipPrev() {
    if (isTearingAnimationBusy) return;
    if (isViewingBookBack) {
        setBookBackView(false);
        return;
    }

    const returningIndex = findNextUntornIndex(currentIndex, -1);
    if (returningIndex < 0) return;

    const now = performance.now();
    if (now - lastFlipTime < MIN_FLIP_GAP_MS) return;
    lastFlipTime = now;

    settleOppositeFlips("backward");

    const startRolledCount = getUntornFlippedIndices(currentIndex).length;
    currentIndex = returningIndex;

    setRolledLoopAppearance(1);
    updateControlsUI();

    const pageCfg = getPageConfig(returningIndex);
    const mesh = acquireMesh(pageCfg);
    const rollProfile = new Float32Array(STRIP_COUNT);
    computeRollAngles(startRolledCount, 0, rollProfile);

    applyStripKinematics(mesh.nodes, rollProfile, STRIP_COUNT, 6.8);

    activeFlips.push({
        direction: "backward",
        pageIndex: returningIndex,
        fromT: 0,
        toT: 1,
        minFrontY: -60,
        rollProfile,
        mesh,
        startTime: now,
        duration: FLIP_DURATION_BWD,
        onComplete: () => {
            renderBasePage(returningIndex);
            releaseMesh(mesh);
        }
    });

    syncStaplesVisibility();
    ensureAnimationLoop();
}

/* ==========================================================================
   8. 往左下方斜撕脱离动画（全程向下向左，绝不经过上方顶卷）& 独立纸张视图
   ========================================================================== */
function tearOffCurrentSheet() {
    if (isTearingAnimationBusy) return;

    const targetIdx = isViewingBookBack ? getTopFlippedPageIndex() : currentIndex;
    if (targetIdx < 0) return;

    isTearingAnimationBusy = true;

    const finishTear = () => {
        tornPagesSet.add(targetIdx);
        tornPagesList.push(targetIdx);
        activeDetachedListIdx = tornPagesList.length - 1;

        if (isViewingBookBack) {
            isViewingBookBack = false;
            flipBook.classList.remove("is-viewing-back");
            bookBackSheet.classList.remove("is-tear-returning");
            bookBackSheet.style.transform = "";
            bookBackSheet.classList.add("is-hidden");
        } else {
            currentIndex = findNextUntornIndex(targetIdx, 1);
            renderBasePage(currentIndex);
        }

        basePage.classList.remove("is-tearing-away", "is-tear-returning");
        basePage.style.transform = "";
        tearRipIndicator.style.width = "0%";

        setRolledLoopAppearance(0);
        syncStaplesVisibility();
        updateControlsUI();

        isTearingAnimationBusy = false;
        openDetachedOverlay(activeDetachedListIdx, false);
    };

    if (isViewingBookBack) {
        finishTear();
        return;
    }

    tearRipIndicator.style.width = "100%";
    basePage.classList.remove("is-tear-returning");
    basePage.classList.add("is-tearing-away");
    setTimeout(finishTear, 450);
}

function updateDetachedScale() {
    const availH = Math.max(300, window.innerHeight - 126);
    const availW = Math.max(240, window.innerWidth - 48);
    const s = Math.min(0.95, availH / DETACHED_HEIGHT, availW / PAD_WIDTH);
    detachedCard.style.setProperty("--detached-scale", s.toFixed(4));
}

function openDetachedOverlay(listIdx, showBack = false) {
    if (listIdx < 0 || listIdx >= tornPagesList.length) return;
    activeDetachedListIdx = listIdx;
    isDetachedShowingBack = showBack;

    const pageIdx = tornPagesList[listIdx];
    const cfg = getPageConfig(pageIdx);

    updateDetachedScale();
    detachedTitle.textContent = cfg.fullTitle;
    detachedPrevTorn.disabled = listIdx <= 0;
    detachedNextTorn.disabled = listIdx >= tornPagesList.length - 1;

    detachedFrontFace.style.setProperty("--sheet-color", cfg.color);
    detachedFrontFace.classList.toggle("is-cover", cfg.isCover);
    detachedFrontContent.replaceChildren(buildSheetSideFragment(cfg, "front", false));
    detachedFrontGhost.replaceChildren(buildSheetSideFragment(cfg, "back", true));

    detachedBackFace.style.setProperty("--sheet-color", cfg.backColor);
    detachedBackFace.classList.toggle("is-cover", cfg.isCover);
    detachedBackContent.replaceChildren(buildSheetSideFragment(cfg, "back", false));
    detachedBackGhost.replaceChildren(buildSheetSideFragment(cfg, "front", true));

    detachedCard.classList.toggle("is-flipped", isDetachedShowingBack);
    detachedFlipLabel.textContent = isDetachedShowingBack ? "看正面" : "看反面";
    detachedOverlay.classList.remove("is-hidden");
    hideContextMenu();
}

function toggleDetachedSide() {
    isDetachedShowingBack = !isDetachedShowingBack;
    detachedCard.classList.toggle("is-flipped", isDetachedShowingBack);
    detachedFlipLabel.textContent = isDetachedShowingBack ? "看正面" : "看反面";
}

detachedFlipBtn.addEventListener("click", toggleDetachedSide);
detachedCloseBtn.addEventListener("click", () => {
    detachedOverlay.classList.add("is-hidden");
    hideContextMenu();
});
detachedPrevTorn.addEventListener("click", () => openDetachedOverlay(activeDetachedListIdx - 1, false));
detachedNextTorn.addEventListener("click", () => openDetachedOverlay(activeDetachedListIdx + 1, false));
tornTrayBtn.addEventListener("click", () => openDetachedOverlay(tornPagesList.length - 1, false));

/* ==========================================================================
   9. 独立纸张右键菜单 & 离线超清 PNG / 双面 PDF 导出（1620×2688 印刷分辨率）
   ========================================================================== */
function hideContextMenu() {
    sheetContextMenu.classList.add("is-hidden");
}

detachedCard.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const menuW = 206;
    const menuH = 160;
    const x = Math.min(window.innerWidth - menuW - 10, Math.max(10, e.clientX));
    const y = Math.min(window.innerHeight - menuH - 10, Math.max(10, e.clientY));
    sheetContextMenu.style.left = `${x}px`;
    sheetContextMenu.style.top = `${y}px`;
    sheetContextMenu.classList.remove("is-hidden");
});

window.addEventListener("pointerdown", (e) => {
    if (!e.target.closest("#sheet_context_menu")) {
        hideContextMenu();
    }
});

function rasterizeSheetSideToCanvas(pageIdx, side = "front", scale = 1.5) {
    const cfg = getPageConfig(pageIdx);
    const w = PAD_WIDTH;
    const h = DETACHED_HEIGHT;

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext("2d");
    ctx.scale(scale, scale);

    ctx.fillStyle = side === "front" ? cfg.color : cfg.backColor;
    ctx.fillRect(0, 0, w, h);

    const grainSrc = cfg.isCover ? coverGrainCanvas : paperGrainCanvas;
    if (grainSrc) {
        const pat = ctx.createPattern(grainSrc, "repeat");
        if (pat) {
            ctx.fillStyle = pat;
            ctx.fillRect(0, 0, w, h);
        }
    }

    ctx.fillStyle = "rgba(25, 21, 18, 0.22)";
    ctx.beginPath();
    ctx.moveTo(0, 0);
    for (let sx = 0; sx <= w; sx += 11) {
        ctx.lineTo(sx + 5.5, 10);
        ctx.lineTo(sx + 11, 0);
    }
    ctx.closePath();
    ctx.fill();

    const sandbox = document.createElement("div");
    sandbox.className = `detached-face ${cfg.isCover ? "is-cover" : ""}`;
    sandbox.style.cssText = `
        position: fixed !important;
        left: -12000px !important;
        top: 0 !important;
        width: ${w}px !important;
        height: ${h}px !important;
        transform: none !important;
        zoom: 1 !important;
        visibility: visible !important;
    `;
    const contentWrap = document.createElement("div");
    contentWrap.className = "sheet-content";
    contentWrap.appendChild(buildSheetSideFragment(cfg, side, true));
    sandbox.appendChild(contentWrap);
    document.body.appendChild(sandbox);

    const rootRect = sandbox.getBoundingClientRect();
    const walker = document.createTreeWalker(contentWrap, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();

    const chkPath = new Path2D("M2.5 10.8 C4.4 13.1 6.2 15.8 7.7 17.4 C10.8 11.6 15.4 5.5 20.2 1.8");

    while (node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
            const el = node;
            const cs = window.getComputedStyle(el);
            if (cs.display !== "none" && cs.visibility !== "hidden") {
                const r = el.getBoundingClientRect();
                const x = r.left - rootRect.left;
                const y = r.top - rootRect.top;
                const rw = r.width;
                const rh = r.height;

                const isMaskStroke =
                    (el.classList.contains("pen-chk") && el.classList.contains("is-checked")) ||
                    (el.classList.contains("pen-circ") && el.classList.contains("is-circled"));

                if (!isMaskStroke && cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent") {
                    ctx.save();
                    ctx.fillStyle = cs.backgroundColor;
                    if (cs.borderRadius && parseFloat(cs.borderRadius) >= rw * 0.4) {
                        ctx.beginPath();
                        ctx.arc(x + rw / 2, y + rh / 2, Math.min(rw, rh) / 2, 0, Math.PI * 2);
                        ctx.fill();
                    } else {
                        ctx.fillRect(x, y, rw, rh);
                    }
                    ctx.restore();
                }

                if (el.classList.contains("tr-barcode")) {
                    ctx.save();
                    ctx.fillStyle = "rgba(24, 24, 23, 0.88)";
                    const pattern = [3.6, 3.4, 6.6, 3.6, 3.0, 5.6, 6.0, 3.4];
                    let bx = x;
                    let pi = 0;
                    while (bx < x + rw - 1) {
                        const seg = pattern[pi % pattern.length];
                        if (pi % 2 === 0) {
                            ctx.fillRect(bx, y, Math.min(seg, x + rw - bx), rh);
                        }
                        bx += seg;
                        pi++;
                    }
                    ctx.restore();
                }

                const drawEdge = (bw, bs, bc, x1, y1, x2, y2) => {
                    const wNum = parseFloat(bw);
                    if (!wNum || bs === "none" || bs === "hidden") return;
                    ctx.save();
                    ctx.strokeStyle = bc;
                    ctx.lineWidth = wNum;
                    if (bs === "dashed") ctx.setLineDash([9, 6.5]);
                    ctx.beginPath();
                    ctx.moveTo(x1, y1);
                    ctx.lineTo(x2, y2);
                    ctx.stroke();
                    ctx.restore();
                };

                drawEdge(cs.borderTopWidth, cs.borderTopStyle, cs.borderTopColor, x, y, x + rw, y);
                drawEdge(cs.borderRightWidth, cs.borderRightStyle, cs.borderRightColor, x + rw, y, x + rw, y + rh);
                drawEdge(cs.borderBottomWidth, cs.borderBottomStyle, cs.borderBottomColor, x, y + rh, x + rw, y + rh);
                drawEdge(cs.borderLeftWidth, cs.borderLeftStyle, cs.borderLeftColor, x, y, x, y + rh);

                const itemInk = el.dataset.inkColor || currentPenColor;

                if (el.classList.contains("pen-chk") && el.classList.contains("is-checked")) {
                    ctx.save();
                    ctx.translate(x - 7, y - 13);
                    ctx.scale(36 / 22, 34 / 20);
                    ctx.strokeStyle = itemInk;
                    ctx.lineWidth = 2.35;
                    ctx.lineCap = "round";
                    ctx.lineJoin = "round";
                    ctx.stroke(chkPath);
                    ctx.restore();
                }

                if (el.classList.contains("pen-circ") && el.classList.contains("is-circled")) {
                    ctx.save();
                    const cx = x + rw / 2;
                    const cy = y + rh / 2;
                    const rx = rw / 2 + 10;
                    const ry = rh / 2 + 6.5;
                    ctx.strokeStyle = itemInk;
                    ctx.lineWidth = 3.4;
                    ctx.beginPath();
                    ctx.ellipse(cx, cy, rx, ry, -0.05, -0.3, Math.PI * 2 + 0.35);
                    ctx.stroke();
                    ctx.restore();
                }

                if ((el.tagName === "INPUT" || el.tagName === "TEXTAREA") && el.value.trim() !== "") {
                    ctx.save();
                    ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
                    ctx.fillStyle = el.dataset.inkColor || cs.color;
                    ctx.textBaseline = "middle";

                    if (el.tagName === "INPUT") {
                        const align = cs.textAlign;
                        let tx = x + 6;
                        if (align === "center") {
                            ctx.textAlign = "center";
                            tx = x + rw / 2;
                        } else if (align === "right") {
                            ctx.textAlign = "right";
                            tx = x + rw - 6;
                        }
                        ctx.beginPath();
                        ctx.rect(x, y - 6, rw, rh + 12);
                        ctx.clip();
                        ctx.fillText(el.value, tx, y + rh / 2 + 1.5);
                    } else {
                        const lines = el.value.split("\n");
                        const lh = parseFloat(cs.lineHeight) || 46;
                        ctx.textBaseline = "top";
                        let ly = y + (parseFloat(cs.paddingTop) || 6);
                        const lx = x + (parseFloat(cs.paddingLeft) || 6);
                        for (const ln of lines) {
                            ctx.fillText(ln, lx, ly);
                            ly += lh;
                        }
                    }
                    ctx.restore();
                }
            }
        } else if (node.nodeType === Node.TEXT_NODE) {
            const raw = node.nodeValue;
            if (raw && raw.trim() !== "") {
                const parent = node.parentElement;
                const cs = window.getComputedStyle(parent);
                if (cs.display !== "none" && cs.visibility !== "hidden") {
                    const isVertical = cs.writingMode && cs.writingMode.startsWith("vertical");
                    const range = document.createRange();

                    if (isVertical) {
                        const pr = parent.getBoundingClientRect();
                        ctx.save();
                        ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
                        ctx.fillStyle = cs.color;
                        ctx.translate(pr.left - rootRect.left + pr.width / 2, pr.top - rootRect.top + pr.height / 2);
                        ctx.rotate(-Math.PI / 2);
                        ctx.textAlign = "center";
                        ctx.textBaseline = "middle";
                        ctx.fillText(raw.trim(), 0, 0);
                        ctx.restore();
                    } else {
                        const text = node.nodeValue;
                        range.selectNodeContents(node);
                        const rects = range.getClientRects();

                        if (rects.length <= 1) {
                            if (rects.length === 1) {
                                const rr = rects[0];
                                ctx.save();
                                ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
                                ctx.fillStyle = cs.color;
                                ctx.textBaseline = "top";
                                const cleanLine = text.replace(/\s+/g, " ").trim();
                                const tx = rr.left - rootRect.left;
                                const ty = rr.top - rootRect.top + 1.2;
                                ctx.fillText(cleanLine, tx, ty);
                                if (cs.textDecorationLine.includes("underline")) {
                                    ctx.strokeStyle = cs.color;
                                    ctx.lineWidth = 1.6;
                                    ctx.beginPath();
                                    ctx.moveTo(tx, rr.bottom - rootRect.top - 1.5);
                                    ctx.lineTo(tx + rr.width, rr.bottom - rootRect.top - 1.5);
                                    ctx.stroke();
                                }
                                ctx.restore();
                            }
                        } else {
                            ctx.save();
                            ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
                            ctx.fillStyle = cs.color;
                            ctx.textBaseline = "top";

                            let lineStart = 0;
                            let prevTop = null;
                            let prevLeft = 0;
                            let prevBottom = 0;

                            for (let ci = 0; ci < text.length; ci++) {
                                range.setStart(node, ci);
                                range.setEnd(node, ci + 1);
                                const cr = range.getBoundingClientRect();
                                if (cr.width === 0 && cr.height === 0) continue;

                                if (prevTop === null) {
                                    prevTop = cr.top;
                                    prevLeft = cr.left;
                                    prevBottom = cr.bottom;
                                } else if (Math.abs(cr.top - prevTop) > 7) {
                                    const segStr = text.slice(lineStart, ci).replace(/\s+/g, " ").trim();
                                    if (segStr) {
                                        const lx = prevLeft - rootRect.left;
                                        const ly = prevTop - rootRect.top + 1.2;
                                        ctx.fillText(segStr, lx, ly);
                                        if (cs.textDecorationLine.includes("underline")) {
                                            ctx.strokeStyle = cs.color;
                                            ctx.lineWidth = 1.6;
                                            ctx.beginPath();
                                            ctx.moveTo(lx, prevBottom - rootRect.top - 1.5);
                                            ctx.lineTo(lx + ctx.measureText(segStr).width, prevBottom - rootRect.top - 1.5);
                                            ctx.stroke();
                                        }
                                    }
                                    lineStart = ci;
                                    prevTop = cr.top;
                                    prevLeft = cr.left;
                                    prevBottom = cr.bottom;
                                }
                            }
                            const lastStr = text.slice(lineStart).replace(/\s+/g, " ").trim();
                            if (lastStr && prevTop !== null) {
                                const lx = prevLeft - rootRect.left;
                                const ly = prevTop - rootRect.top + 1.2;
                                ctx.fillText(lastStr, lx, ly);
                                if (cs.textDecorationLine.includes("underline")) {
                                    ctx.strokeStyle = cs.color;
                                    ctx.lineWidth = 1.6;
                                    ctx.beginPath();
                                    ctx.moveTo(lx, prevBottom - rootRect.top - 1.5);
                                    ctx.lineTo(lx + ctx.measureText(lastStr).width, prevBottom - rootRect.top - 1.5);
                                    ctx.stroke();
                                }
                            }
                            ctx.restore();
                        }
                    }
                }
            }
        }
        node = walker.nextNode();
    }

    sandbox.remove();
    return canvas;
}

function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function dataUrlToUint8Array(dataUrl) {
    const base64 = dataUrl.split(",")[1];
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
}

function buildTwoPagePdfBlob(frontCanvas, backCanvas) {
    const jpg1 = dataUrlToUint8Array(frontCanvas.toDataURL("image/jpeg", 0.94));
    const jpg2 = dataUrlToUint8Array(backCanvas.toDataURL("image/jpeg", 0.94));

    // 精确对应 1080 : 2044 撕下后独立加长罚单纸比例 (pt)
    const pw = 306;
    const ph = 579;
    const iw = frontCanvas.width;
    const ih = frontCanvas.height;

    const enc = new TextEncoder();
    const chunks = [];
    const offsets = [0];
    let byteLen = 0;

    const pushStr = (s) => {
        const b = enc.encode(s);
        chunks.push(b);
        byteLen += b.length;
    };
    const pushBytes = (b) => {
        chunks.push(b);
        byteLen += b.length;
    };
    const startObj = (id) => {
        offsets[id] = byteLen;
        pushStr(`${id} 0 obj\n`);
    };
    const endObj = () => pushStr("\nendobj\n");

    pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");

    startObj(1);
    pushStr("<< /Type /Catalog /Pages 2 0 R >>");
    endObj();

    startObj(2);
    pushStr("<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>");
    endObj();

    startObj(3);
    pushStr(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 7 0 R >>`);
    endObj();

    startObj(4);
    pushStr(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im2 6 0 R >> >> /Contents 8 0 R >>`);
    endObj();

    startObj(5);
    pushStr(`<< /Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg1.length} >>\nstream\n`);
    pushBytes(jpg1);
    pushStr("\nendstream");
    endObj();

    startObj(6);
    pushStr(`<< /Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg2.length} >>\nstream\n`);
    pushBytes(jpg2);
    pushStr("\nendstream");
    endObj();

    const c1 = `q ${pw} 0 0 ${ph} 0 0 cm /Im1 Do Q`;
    startObj(7);
    pushStr(`<< /Length ${c1.length} >>\nstream\n${c1}\nendstream`);
    endObj();

    const c2 = `q ${pw} 0 0 ${ph} 0 0 cm /Im2 Do Q`;
    startObj(8);
    pushStr(`<< /Length ${c2.length} >>\nstream\n${c2}\nendstream`);
    endObj();

    const xrefOffset = byteLen;
    pushStr("xref\n0 9\n0000000000 65535 f \n");
    for (let id = 1; id <= 8; id++) {
        pushStr(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
    }
    pushStr(`trailer\n<< /Size 9 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

    return new Blob(chunks, { type: "application/pdf" });
}

sheetContextMenu.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn || activeDetachedListIdx < 0) return;

    const action = btn.dataset.action;
    hideContextMenu();

    const pageIdx = tornPagesList[activeDetachedListIdx];
    const cfg = getPageConfig(pageIdx);
    const filePrefix = `LAPD_${cfg.serial}_${cfg.copyTitle.replace(/\s+/g, "_")}`;

    if (action === "flip-detached") {
        toggleDetachedSide();
        return;
    }

    if (action === "save-png-current") {
        const side = isDetachedShowingBack ? "back" : "front";
        const cvs = rasterizeSheetSideToCanvas(pageIdx, side, 1.5);
        cvs.toBlob((blob) => {
            if (blob) triggerBlobDownload(blob, `${filePrefix}_${side.toUpperCase()}.png`);
        }, "image/png");
        return;
    }

    if (action === "save-png-both") {
        const frontCvs = rasterizeSheetSideToCanvas(pageIdx, "front", 1.5);
        const backCvs = rasterizeSheetSideToCanvas(pageIdx, "back", 1.5);
        const gap = 56;
        const merged = document.createElement("canvas");
        merged.width = frontCvs.width * 2 + gap * 3;
        merged.height = frontCvs.height + gap * 2;
        const mCtx = merged.getContext("2d");
        mCtx.fillStyle = "#dbd5c9";
        mCtx.fillRect(0, 0, merged.width, merged.height);
        mCtx.drawImage(frontCvs, gap, gap);
        mCtx.drawImage(backCvs, frontCvs.width + gap * 2, gap);
        merged.toBlob((blob) => {
            if (blob) triggerBlobDownload(blob, `${filePrefix}_FRONT_AND_BACK.png`);
        }, "image/png");
        return;
    }

    if (action === "save-pdf") {
        const frontCvs = rasterizeSheetSideToCanvas(pageIdx, "front", 1.5);
        const backCvs = rasterizeSheetSideToCanvas(pageIdx, "back", 1.5);
        const pdfBlob = buildTwoPagePdfBlob(frontCvs, backCvs);
        triggerBlobDownload(pdfBlob, `${filePrefix}.pdf`);
    }
});

/* ==========================================================================
   10. 右侧加减号无损高清缩放引擎（彻底解决放大变模糊 & 缩小内容固定不变）
       - effScale <= 1.0：从 1080×1872×DPR 超清 3D 纹理纯下采样，零拉伸失真且完全免疫最小字号限制
       - effScale > 1.0 ：自动切换浏览器级原生 CSS zoom 矢量重绘，即使放大到 260% 依然与浏览器 Ctrl++ 同样锐利清晰
   ========================================================================== */
const MIN_ZOOM = 0.55;
const MAX_ZOOM = 2.6;
const ZOOM_STEP = 0.2;

let userZoom = 1.0;
let panX = 0;
let panY = 0;
let lastUsedCssZoom = false;

function getBaseFitScale() {
    const availH = Math.max(260, window.innerHeight - 64);
    const availW = Math.max(200, window.innerWidth - 230);
    return Math.min(0.50, availH / (PAD_HEIGHT + 136), availW / (PAD_WIDTH + 90));
}

function clampPan() {
    const effScale = getBaseFitScale() * userZoom;
    const scaledW = (PAD_WIDTH + 120) * effScale;
    const scaledH = (PAD_HEIGHT + 210) * effScale;

    const maxPanX = Math.max(0, (scaledW - window.innerWidth + 210) * 0.5);
    const maxPanY = Math.max(0, (scaledH - window.innerHeight + 80) * 0.5);

    panX = Math.max(-maxPanX, Math.min(maxPanX, panX));
    panY = Math.max(-maxPanY, Math.min(maxPanY, panY));
}

function applyZoomTransform() {
    if (userZoom <= 1.01) {
        panX = 0;
        panY = 0;
    } else {
        clampPan();
    }

    const effScale = getBaseFitScale() * userZoom;
    const useCssZoom = effScale > 1.005;

    if (useCssZoom !== lastUsedCssZoom) {
        zoomStage.classList.add("no-zoom-anim");
        lastUsedCssZoom = useCssZoom;
        requestAnimationFrame(() => zoomStage.classList.remove("no-zoom-anim"));
    }

    if (useCssZoom) {
        zoomStage.style.transform = "none";
        zoomStage.style.zoom = effScale.toFixed(4);
    } else {
        zoomStage.style.zoom = "1";
        zoomStage.style.transform = `scale(${effScale.toFixed(4)})`;
    }

    panStage.style.transform = `translate(${panX.toFixed(1)}px, ${panY.toFixed(1)}px)`;

    const pct = Math.round(userZoom * 100);
    zoomResetBtn.textContent = `${pct}%`;
    zoomInBtn.disabled = userZoom >= MAX_ZOOM - 0.001;
    zoomOutBtn.disabled = userZoom <= MIN_ZOOM + 0.001;
    padViewport.classList.toggle("can-pan", userZoom > 1.01);
}

function setZoom(nextZoom) {
    userZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(nextZoom * 100) / 100));
    applyZoomTransform();
}

zoomInBtn.addEventListener("click", () => setZoom(userZoom + ZOOM_STEP));
zoomOutBtn.addEventListener("click", () => setZoom(userZoom - ZOOM_STEP));
zoomResetBtn.addEventListener("click", () => {
    panX = 0;
    panY = 0;
    setZoom(1.0);
});

window.addEventListener("resize", () => {
    applyZoomTransform();
    if (!detachedOverlay.classList.contains("is-hidden")) {
        updateDetachedScale();
    }
});

padViewport.addEventListener(
    "wheel",
    (e) => {
        if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            setZoom(userZoom + (e.deltaY < 0 ? 0.12 : -0.12));
            return;
        }
        if (userZoom > 1.01) {
            e.preventDefault();
            panX -= e.deltaX * 0.8;
            panY -= e.deltaY * 0.8;
            applyZoomTransform();
        }
    },
    { passive: false }
);

let panDrag = null;

padViewport.addEventListener("pointerdown", (e) => {
    const onBook = Boolean(e.target.closest("#flip_book"));
    const isMiddleBtn = e.button === 1;
    if (userZoom <= 1.01 || (onBook && !isMiddleBtn)) return;

    e.preventDefault();
    panDrag = {
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        originPanX: panX,
        originPanY: panY
    };
    padViewport.classList.add("is-panning");
});

/* ==========================================================================
   11. 纸面手势系统：
       - 普通点击仅用于勾选、画圈或聚焦输入，不触发上翻
       - 按住纸面往上拖 -> 实时掀起软纸并完成上翻
       - 按住纸面往左/左下拖 -> 往左下方斜撕脱离（不碰上方顶卷）
       - 点击上方已卷起的纸卷 (#rolled_top_loop) -> 保持点击翻回
   ========================================================================== */
nextBtn.addEventListener("click", () => flipNext(0));
prevBtn.addEventListener("click", flipPrev);
flipBookBackBtn.addEventListener("click", () => setBookBackView(!isViewingBookBack));

rolledTopLoop.addEventListener("click", (e) => {
    e.stopPropagation();
    flipPrev();
});

let sheetGesture = null;

function onSheetPointerDown(e) {
    if (e.button !== 0 || isTearingAnimationBusy) return;
    const onInteractive = Boolean(e.target.closest(".pen-inp, .pen-area, .pen-chk, .pen-circ"));
    sheetGesture = {
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        onInteractive,
        mode: "idle", // "idle" | "tear" | "peelUp"
        liveMesh: null,
        liveLeavingIdx: -1,
        liveRollProfile: null,
        liveProgress: 0
    };
    basePage.classList.remove("is-tear-returning");
    bookBackSheet.classList.remove("is-tear-returning");
}

basePage.addEventListener("pointerdown", onSheetPointerDown);
bookBackSheet.addEventListener("pointerdown", onSheetPointerDown);

window.addEventListener("pointermove", (e) => {
    if (panDrag && e.pointerId === panDrag.id) {
        panX = panDrag.originPanX + (e.clientX - panDrag.startX);
        panY = panDrag.originPanY + (e.clientY - panDrag.startY);
        applyZoomTransform();
        return;
    }

    if (!sheetGesture || e.pointerId !== sheetGesture.id) return;

    const dx = e.clientX - sheetGesture.startX;
    const dy = e.clientY - sheetGesture.startY;

    if (sheetGesture.mode === "idle") {
        const tearThresh = sheetGesture.onInteractive ? -34 : -18;
        const upThresh = sheetGesture.onInteractive ? -32 : -16;

        // 判定 1：向左 / 左下拖拽 -> 进入左下撕纸模式
        if (dx < tearThresh && dy >= -30 && Math.abs(dx) > Math.abs(dy) * 0.85) {
            sheetGesture.mode = "tear";
            if (document.activeElement && document.activeElement.matches(".pen-inp, .pen-area")) {
                document.activeElement.blur();
            }
        }
        // 判定 2：正面按住往上拖拽 -> 进入实时柔性掀纸上翻模式
        else if (!isViewingBookBack && activeFlips.length === 0 && dy < upThresh && Math.abs(dy) > Math.abs(dx) * 1.15) {
            sheetGesture.mode = "peelUp";
            if (document.activeElement && document.activeElement.matches(".pen-inp, .pen-area")) {
                document.activeElement.blur();
            }

            const leavingIdx = currentIndex;
            const nextIdx = findNextUntornIndex(leavingIdx, 1);
            currentIndex = nextIdx;
            renderBasePage(currentIndex);

            const targetRolledCount = getUntornFlippedIndices(currentIndex).length;
            const cfg = getPageConfig(leavingIdx);
            const mesh = acquireMesh(cfg);
            const prof = new Float32Array(STRIP_COUNT);
            computeRollAngles(targetRolledCount, 0, prof);

            sheetGesture.liveLeavingIdx = leavingIdx;
            sheetGesture.liveMesh = mesh;
            sheetGesture.liveRollProfile = prof;
        }
    }

    // 执行左下撕纸实时跟随（顺时针下垂往左下移，背面保持 50% 50% 中心点防分裂）
    if (sheetGesture.mode === "tear") {
        const pullLeft = Math.min(0, dx);
        const pullRatio = Math.min(1, Math.abs(pullLeft) / 76);
        const effScale = Math.max(0.22, getBaseFitScale() * userZoom);
        const invScale = 1 / effScale;

        const tx = pullLeft * invScale * 0.86;
        const ty = (Math.abs(pullLeft) * 0.62 + Math.max(0, dy) * 0.55) * invScale;
        const rot = Math.min(16, Math.abs(pullLeft) * 0.1);

        if (isViewingBookBack) {
            bookBackSheet.style.transform = `translate3d(${(-tx).toFixed(1)}px, ${ty.toFixed(1)}px, -120px) rotateY(180deg) rotateZ(${(-rot).toFixed(2)}deg)`;
        } else {
            basePage.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 7px) rotateZ(${rot.toFixed(2)}deg)`;
            tearRipIndicator.style.width = `${(pullRatio * 100).toFixed(0)}%`;
        }
        return;
    }

    // 执行往上拖拽实时柔性掀纸跟随
    if (sheetGesture.mode === "peelUp" && sheetGesture.liveMesh) {
        const dragUpPx = Math.max(0, -dy);
        const liveT = Math.min(0.46, dragUpPx / 240);
        sheetGesture.liveProgress = liveT;

        computeForwardAngles(liveT, sheetGesture.liveRollProfile, angleBuffer);
        const res = applyStripKinematics(sheetGesture.liveMesh.nodes, angleBuffer, STRIP_COUNT, 6.8);
        updateGpuCastShadow(liveT, "forward");

        if (currentRolledPageIndex >= 0) {
            renderPersistentLoopPose(smoothstep(0.06, 0.34, liveT));
        }
        if (sheetGesture.liveLeavingIdx === 0) {
            syncStaplesVisibility(res.minFrontY);
        }
    }
});

function cancelLivePeel(g) {
    if (!g || !g.liveMesh) return;
    const mesh = g.liveMesh;
    const leavingIdx = g.liveLeavingIdx;
    const startT = g.liveProgress;
    const prof = g.liveRollProfile;

    currentIndex = leavingIdx;
    updateControlsUI();

    activeFlips.push({
        direction: "forward",
        pageIndex: leavingIdx,
        fromT: startT,
        toT: 0,
        minFrontY: 9999,
        rollProfile: prof,
        mesh,
        startTime: performance.now(),
        duration: Math.max(180, startT * 520),
        onComplete: () => {
            renderBasePage(leavingIdx);
            releaseMesh(mesh);
            if (currentRolledPageIndex >= 0) renderPersistentLoopPose(0);
            syncStaplesVisibility();
        }
    });
    ensureAnimationLoop();
}

window.addEventListener("pointerup", (e) => {
    if (panDrag && e.pointerId === panDrag.id) {
        panDrag = null;
        padViewport.classList.remove("is-panning");
    }

    if (!sheetGesture || e.pointerId !== sheetGesture.id) return;
    const dx = e.clientX - sheetGesture.startX;
    const dy = e.clientY - sheetGesture.startY;
    const g = sheetGesture;
    sheetGesture = null;

    if (g.mode === "tear") {
        if (dx <= -70) {
            tearOffCurrentSheet();
        } else {
            basePage.classList.add("is-tear-returning");
            bookBackSheet.classList.add("is-tear-returning");
            basePage.style.transform = "";
            bookBackSheet.style.transform = "";
            tearRipIndicator.style.width = "0%";
        }
        return;
    }

    if (g.mode === "peelUp") {
        if (-dy >= 58) {
            flipNext(g.liveProgress, g.liveMesh, g.liveLeavingIdx);
        } else {
            cancelLivePeel(g);
        }
    }
});

window.addEventListener("pointercancel", () => {
    panDrag = null;
    if (sheetGesture && sheetGesture.mode === "peelUp") {
        cancelLivePeel(sheetGesture);
    }
    sheetGesture = null;
    padViewport.classList.remove("is-panning");
    basePage.style.transform = "";
    bookBackSheet.style.transform = "";
    tearRipIndicator.style.width = "0%";
});

window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !detachedOverlay.classList.contains("is-hidden")) {
        detachedOverlay.classList.add("is-hidden");
        hideContextMenu();
        return;
    }

    if (e.target.closest("input, textarea, select, [contenteditable='true']")) {
        return;
    }

    if (!detachedOverlay.classList.contains("is-hidden")) return;

    if (e.key === "ArrowUp" || e.key === "ArrowRight") {
        e.preventDefault();
        flipNext(0);
    } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
        e.preventDefault();
        flipPrev();
    } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        setZoom(userZoom + ZOOM_STEP);
    } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        setZoom(userZoom - ZOOM_STEP);
    } else if (e.key === "0") {
        e.preventDefault();
        panX = 0;
        panY = 0;
        setZoom(1.0);
    }
});

themeToggle.addEventListener("click", () => {
    const root = document.documentElement;
    const nextTheme = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
    root.setAttribute("data-theme", nextTheme);
});

/* ==========================================================================
   12. 初始化启动
   ========================================================================== */
(() => {
    const rootStyle = document.documentElement.style;
    const pTex = createCheapPaperTexture({ isCover: false });
    const cTex = createCheapPaperTexture({ isCover: true });
    paperGrainCanvas = pTex.canvas;
    coverGrainCanvas = cTex.canvas;

    rootStyle.setProperty("--paper-grain-url", pTex.url);
    rootStyle.setProperty("--cover-grain-url", cTex.url);
    rootStyle.setProperty("--reverse-print-url", createRollBackPrintUrl());

    initPoolsAndStaticLoop();
    renderBasePage(0);
    setRolledLoopAppearance(0);
    syncStaplesVisibility();
    updateControlsUI();
    applyZoomTransform();
})();
