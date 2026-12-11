/**
 * LAPD TR-130 拟真罚单本 - 高帧率双语 GPU 引擎 (1080×2124)
 *
 * 核心特性：
 * 1. 中/英双语无损实时切换：点击左侧 EN / 中 即可切换整本罚单（封面、三联正面、四款反面、翻页网格、独立撕纸与导出 PDF/PNG）的印刷语言，100% 保留已写字迹、勾选、画圈与蓝/黑笔色
 * 2. 真实打孔虚线撕纸与订书钉残留纸根：沿 y=84px 虚线撕下后，订书钉处会保留对应纸色的分层微孔虚线残留纸根；撕下的独立纸张顶部呈平直打孔虚线边缘（非锯齿三角）
 * 3. 正反双面透明底 PNG 导出：并排导出正反双面 PNG 时不填充任何底色，仅保留左右两张纸面，其余间隙与打孔豁口均为 100% 透明通道
 * 4. 高帧率零卡顿：纯 <span> 静态条带与残影预编译、O(1) 稀疏字段直写、共享 ObjectURL 纹理与全程纯 GPU transform 缩放
 * 5. 同序列复写纸：只从前面的页往后面透，每隔一张再淡一档。第一页写到第二页少一点色，第三页在第二页上再少一点；第二页写到第三页只少一档。第三页不向外透。背面不复写
 */

const PAD_WIDTH = 1080;
const PAD_HEIGHT = 2124;
const DETACHED_HEIGHT = PAD_HEIGHT - 84; // 2040px（扣除留在订书钉上的 84px 虚线残留纸根）
const STAPLE_EXIT_Y = 72;
const BASE_SERIAL_NUM = 35941;
const FLIP_DURATION_FWD = 720;
const FLIP_DURATION_BWD = 760;

const PEN_PALETTE = {
    blue: "#193b8a",
    black: "#1e2022"
};

let currentPenColor = PEN_PALETTE.blue;
let currentLang = "en"; // "en" | "zh"

const UI_STRINGS = {
    en: {
        next: "Flip Up",
        prev: "Flip Back",
        viewBack: "Back Side",
        viewFront: "Front Side",
        pen: "Ink",
        torn: "Torn",
        backToPad: "Back to Pad",
        seeBack: "See Back",
        seeFront: "See Front",
        backSuffix: "\n(Back)",
        coverShort: "COVER",
        coverFull: "BOOK COVER",
        backingShort: "BACKING\nBOARD",
        detachedTip: "Click to check, circle, or write · <strong>Right-click sheet</strong> to export transparent PNG or 2-page PDF"
    },
    zh: {
        next: "上翻",
        prev: "翻回",
        viewBack: "看背面",
        viewFront: "回正面",
        pen: "笔色",
        torn: "已撕",
        backToPad: "返回罚单本",
        seeBack: "看反面",
        seeFront: "看正面",
        backSuffix: "\n(背面)",
        coverShort: "封面",
        coverFull: "罚单本封面",
        backingShort: "纸壳底板",
        detachedTip: "可直接点击勾选或书写 · <strong>右键点击纸面</strong>可保存为透明底 PNG 或双面 PDF"
    }
};

const BOOK_SHEET_COUNT = 19;
const LAST_PAGE_INDEX = BOOK_SHEET_COUNT - 1;
const CARDBOARD_COLOR = "#c4a06a";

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
        copyTitleEn: "COURT COPY",
        copyTitleZh: "法院存查联",
        shortZh: "法院联",
        isCarbon: false,
        color: "#f8f6f0",
        backColor: "#f5f3ec",
        frontTpl: "tpl-citation-front",
        backTpl: "tpl-white-back"
    },
    {
        key: "cream",
        copyTitleEn: "DEFENDANT COPY",
        copyTitleZh: "当事人存执联",
        shortZh: "当事人联",
        isCarbon: true,
        color: "#faebc3",
        backColor: "#f6e6bc",
        frontTpl: "tpl-citation-front",
        backTpl: "tpl-cream-back"
    },
    {
        key: "pink",
        copyTitleEn: "AGENCY COPY",
        copyTitleZh: "警局存根联",
        shortZh: "警局联",
        isCarbon: true,
        color: "#f6b2d9",
        backColor: "#f1add4",
        frontTpl: "tpl-citation-front",
        backTpl: "tpl-pink-back"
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
   1. 轻量共享 ObjectURL 纸张纤维纹理 (256×256) 与背面微缩文字纹理
   ========================================================================== */
const GRAIN_TILE_SIZE = 256;
let paperGrainCanvas = null;
let coverGrainCanvas = null;
const activeBlobUrls = new Map();

function applyCanvasAsCssVar(canvas, cssVarName) {
    const rootStyle = document.documentElement.style;
    if (canvas.toBlob) {
        canvas.toBlob((blob) => {
            if (blob) {
                const prevUrl = activeBlobUrls.get(cssVarName);
                const blobUrl = URL.createObjectURL(blob);
                activeBlobUrls.set(cssVarName, blobUrl);
                rootStyle.setProperty(cssVarName, `url("${blobUrl}")`);
                if (prevUrl) setTimeout(() => URL.revokeObjectURL(prevUrl), 1000);
            }
        }, "image/png");
    } else {
        rootStyle.setProperty(cssVarName, `url("${canvas.toDataURL("image/png")}")`);
    }
}

function createCheapPaperTexture({ isCover = false } = {}) {
    const size = GRAIN_TILE_SIZE;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return canvas;

    const imgData = ctx.createImageData(size, size);
    const data = imgData.data;

    let seed = isCover ? 749201 : 318457;
    const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
    };

    const gridN = 12;
    const pulpGrid = new Float32Array(gridN * gridN);
    for (let i = 0; i < pulpGrid.length; i++) pulpGrid[i] = rand() * 2 - 1;

    const streakWave = new Float32Array(size);
    for (let x = 0; x < size; x++) {
        streakWave[x] =
            Math.sin((x / size) * Math.PI * 20) * 0.22 +
            Math.cos((x / size) * Math.PI * 46 + 1.3) * 0.18 +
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

    const fiberCount = isCover ? 180 : 135;
    for (let i = 0; i < fiberCount; i++) {
        const x = rand() * size;
        const y = rand() * size;
        const len = 6 + rand() * 14;
        const angle = rand() * Math.PI * 2;
        const curve = (rand() - 0.5) * 6;
        const isLight = rand() > 0.52;

        ctx.strokeStyle = isLight
            ? `rgba(255, 252, 244, ${(0.05 + rand() * 0.07).toFixed(3)})`
            : `rgba(54, 45, 33, ${(0.04 + rand() * 0.06).toFixed(3)})`;
        ctx.lineWidth = 0.7 + rand() * 0.8;

        const ex = x + Math.cos(angle) * len;
        const ey = y + Math.sin(angle) * len;
        const cx = (x + ex) * 0.5 - Math.sin(angle) * curve;
        const cy = (y + ey) * 0.5 + Math.cos(angle) * curve;

        for (const ox of [-size, 0, size]) {
            for (const oy of [-size, 0, size]) {
                if (
                    Math.max(x, ex) + ox < -4 ||
                    Math.min(x, ex) + ox > size + 4 ||
                    Math.max(y, ey) + oy < -4 ||
                    Math.min(y, ey) + oy > size + 4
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

    const speckCount = isCover ? 72 : 42;
    for (let i = 0; i < speckCount; i++) {
        const sx = rand() * size;
        const sy = rand() * size;
        const r = 0.6 + rand() * 1.2;
        ctx.fillStyle = `rgba(62, 50, 36, ${(0.07 + rand() * 0.13).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
    }

    return canvas;
}

function createChipboardTexture() {
    const size = GRAIN_TILE_SIZE;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return canvas;

    const imgData = ctx.createImageData(size, size);
    const data = imgData.data;
    let seed = 90211;
    const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
    };

    const gridN = 10;
    const pulp = new Float32Array(gridN * gridN);
    for (let i = 0; i < pulp.length; i++) pulp[i] = rand() * 2 - 1;
    const sample = (gx, gy) => {
        const x0 = ((Math.floor(gx) % gridN) + gridN) % gridN;
        const y0 = ((Math.floor(gy) % gridN) + gridN) % gridN;
        const x1 = (x0 + 1) % gridN;
        const y1 = (y0 + 1) % gridN;
        const fx = gx - Math.floor(gx);
        const fy = gy - Math.floor(gy);
        const sx = fx * fx * (3 - 2 * fx);
        const sy = fy * fy * (3 - 2 * fy);
        const v00 = pulp[y0 * gridN + x0];
        const v10 = pulp[y0 * gridN + x1];
        const v01 = pulp[y1 * gridN + x0];
        const v11 = pulp[y1 * gridN + x1];
        return (v00 * (1 - sx) + v10 * sx) * (1 - sy) + (v01 * (1 - sx) + v11 * sx) * sy;
    };

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const idx = (y * size + x) * 4;
            const blotch =
                sample((x / size) * gridN, (y / size) * gridN) * 0.7 +
                sample((x / size) * gridN * 2.4 + 0.6, (y / size) * gridN * 2.4 + 1.4) * 0.3;
            const tooth = (rand() - 0.5) * 0.55;
            const press = Math.sin((y / size) * Math.PI * 38) * 0.08;
            const v = blotch * 0.85 + tooth + press;
            const r = 168 + v * 28;
            const g = 118 + v * 24;
            const b = 62 + v * 16;
            data[idx] = Math.max(0, Math.min(255, r));
            data[idx + 1] = Math.max(0, Math.min(255, g));
            data[idx + 2] = Math.max(0, Math.min(255, b));
            data[idx + 3] = 255;
        }
    }
    ctx.putImageData(imgData, 0, 0);

    for (let i = 0; i < 220; i++) {
        const x = rand() * size;
        const y = rand() * size;
        const len = 8 + rand() * 22;
        const angle = rand() * Math.PI * 2;
        const curve = (rand() - 0.5) * 8;
        const light = rand() > 0.58;
        ctx.strokeStyle = light
            ? `rgba(214, 176, 112, ${(0.12 + rand() * 0.16).toFixed(3)})`
            : `rgba(92, 54, 22, ${(0.1 + rand() * 0.14).toFixed(3)})`;
        ctx.lineWidth = 0.6 + rand() * 0.9;
        const ex = x + Math.cos(angle) * len;
        const ey = y + Math.sin(angle) * len;
        const cx = (x + ex) * 0.5 - Math.sin(angle) * curve;
        const cy = (y + ey) * 0.5 + Math.cos(angle) * curve;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(cx, cy, ex, ey);
        ctx.stroke();
    }

    for (let i = 0; i < 90; i++) {
        const sx = rand() * size;
        const sy = rand() * size;
        const r = 0.5 + rand() * 1.6;
        ctx.fillStyle = rand() > 0.7
            ? `rgba(236, 206, 150, ${(0.12 + rand() * 0.16).toFixed(3)})`
            : `rgba(72, 40, 16, ${(0.1 + rand() * 0.18).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
    }

    return canvas;
}

function createRollBackPrintCanvas(lang = "en") {
    const w = 360;
    const h = 708;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return canvas;

    ctx.fillStyle = "rgba(42, 44, 40, 0.34)";
    if (lang === "zh") {
        ctx.font = "bold 9px 'Microsoft YaHei', sans-serif";
        ctx.fillText("罚单处理办理指南 / 背面详细说明", 18, 40);
        ctx.font = "7px 'Microsoft YaHei', sans-serif";
        const zhLines = [
            "第 1 步：查看罚单正面勾选的是按时出庭还是限期前处理。",
            "第 2 步：请根据正面所勾选的项目，按照对应说明及时办理。",
            "逾期未出庭或未回应可能导致法院签发逮捕令或加收滞纳金。",
            "选项 A：缴纳罚款或申请减免  |  选项 B：申请参加交通学校",
            "选项 C：提出无罪异议申诉    |  选项 D：可更正违章限期整改",
            "警员在开具罚单前应尽合理努力核实当事人的真实身份信息。"
        ];
        let y = 58;
        while (y < h - 32) {
            for (const ln of zhLines) {
                if (y > h - 26) break;
                ctx.fillText(ln, 18, y);
                y += 15;
            }
            y += 11;
        }
    } else {
        ctx.font = "bold 9px Arial, sans-serif";
        ctx.fillText("WHAT YOU NEED TO DO / REVERSE INSTRUCTIONS", 18, 40);
        ctx.font = "6.8px Arial, sans-serif";
        const enLines = [
            "Step 1: Check which box is marked on the front of this citation.",
            "Step 2: Follow instructions for APPEAR IN COURT or RESPOND TO CITATION.",
            "Missing court or failing to respond on time may result in a warrant or added fees.",
            "Option A: Pay or Ask for Reduction  |  Option B: Request Traffic School",
            "Option C: Dispute Citation (Trial)  |  Option D: Correctable ('Fix-It' Violation)",
            "Officers should make a reasonable effort to verify identification information provided."
        ];
        let y = 58;
        while (y < h - 32) {
            for (const ln of enLines) {
                if (y > h - 26) break;
                ctx.fillText(ln, 18, y);
                y += 15;
            }
            y += 11;
        }
    }
    return canvas;
}

/* ==========================================================================
   2. 18 段高帧率条带几何 (72 + 13*50 + (4*280 + 282) = 72 + 650 + 1402 = 2124px)
   ========================================================================== */
const LOOP_STRIP_COUNT = 13;
const STRIPS = [];

(() => {
    let offset = STAPLE_EXIT_Y;
    for (let i = 0; i < LOOP_STRIP_COUNT; i++) {
        STRIPS.push({ index: i, len: 50, domHeight: 52.8, offset });
        offset += 50;
    }
    for (let i = 0; i < 5; i++) {
        const isLast = i === 4;
        const segLen = isLast ? 282 : 280;
        STRIPS.push({
            index: LOOP_STRIP_COUNT + i,
            len: segLen,
            domHeight: isLast ? segLen : segLen + 2.6,
            offset
        });
        offset += segLen;
    }
})();

const STRIP_COUNT = STRIPS.length; // 18

const REST_FRONT_DEG = new Float32Array(
    STRIPS.map((_, k) => (k < 15 ? 0 : (k - 14) * 0.4))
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

    const bellyLen = (120 + g * 23.3) * (1 - yieldAmt * 0.65);
    const climbLen = Math.max(27, (75 + g * 14.4) - yieldAmt * 34);
    const archLen = (192 + g * 25.7) * (1 - yieldAmt * 0.48);
    const startDeg = 6 + yieldAmt * 140;

    const s1 = bellyLen;
    const s2 = s1 + climbLen;
    const s3 = Math.min(642, s2 + archLen);
    const effArch = Math.max(3, s3 - s2);

    for (let k = 0; k < out.length; k++) {
        const s = STRIPS[k].offset - STAPLE_EXIT_Y + STRIPS[k].len * 0.5;
        if (s < s1) {
            out[k] = startDeg + (175 - startDeg) * Math.pow(s / s1, 1.05);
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
            if (Math.abs(fOp - node.lastFrontOp) > 0.005) {
                node.frontShade.style.opacity = fOp.toFixed(3);
                node.lastFrontOp = fOp;
            }
        }

        if (node.backShade) {
            const bOp = computeBackShadeOpacity(deg);
            if (Math.abs(bOp - node.lastBackOp) > 0.005) {
                node.backShade.style.opacity = bOp.toFixed(3);
                node.lastBackOp = bOp;
            }
        }

        y += STRIPS[k].len * Math.cos(rad);
        z += STRIPS[k].len * Math.sin(rad);

        if (k < 10 && z > 16 && y < minFrontY) {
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
const tearFlySheet = document.getElementById("tear_fly_sheet");
const tearFlyContent = document.getElementById("tear_fly_content");
const tornStubsStack = document.getElementById("torn_stubs_stack");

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
const uiNextLabel = document.getElementById("ui_next_label");
const uiPrevLabel = document.getElementById("ui_prev_label");
const uiPenLabel = document.getElementById("ui_pen_label");
const uiTornLabel = document.getElementById("ui_torn_label");
const uiBackPadLabel = document.getElementById("ui_back_pad_label");
const uiDetachedTip = document.getElementById("ui_detached_tip");

const flipBookBackBtn = document.getElementById("flip_book_back_btn");
const flipBookBackLabel = document.getElementById("flip_book_back_label");
const langToggleBtn = document.getElementById("lang_toggle_btn");
const langOptEn = document.getElementById("lang_opt_en");
const langOptZh = document.getElementById("lang_opt_zh");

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
const MIN_FLIP_GAP_MS = 85;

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

/** 仅罚单正面（TR-130）参与复写；封面与各页背面不复写 */
function isCitationFrontControl(el) {
    return Boolean(el && el.closest && el.closest(".tr130"));
}

/** 同一套里排在本页前面的页（复写来源）。第一页没有来源，第三页没有更后面的目标 */
function getCarbonSourceIndices(pageIndex) {
    if (pageIndex <= 0) return [];
    const slot = (pageIndex - 1) % 3;
    if (slot === 0) return [];
    const base = pageIndex - slot;
    const sources = [];
    for (let s = 0; s < slot; s++) sources.push(base + s);
    return sources;
}

function getCarbonTargetIndices(pageIndex) {
    if (pageIndex <= 0) return [];
    const slot = (pageIndex - 1) % 3;
    if (slot >= 2) return [];
    const base = pageIndex - slot;
    const targets = [];
    for (let s = slot + 1; s < 3; s++) targets.push(base + s);
    return targets;
}

function carbonInk(hex, depth) {
    const step = depth >= 2 ? 2 : 1;
    const keep = step === 1 ? 0.9 : 0.66;
    const alpha = step === 1 ? 0.92 : 0.74;
    const clean = String(hex || "#193b8a").replace("#", "");
    const num = parseInt(clean.slice(0, 6), 16);
    if (Number.isNaN(num)) return `rgba(25, 59, 138, ${alpha})`;
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    const mix = (c) => Math.round(c * keep + 255 * (1 - keep));
    return `rgba(${mix(r)}, ${mix(g)}, ${mix(b)}, ${alpha})`;
}

/** 本页自己的笔迹优先。复写深度 = 隔了几张纸：第二页是 1 档，从第一页透到第三页是 2 档 */
function resolveFrontMark(pageIndex, kind, key) {
    const own = pageStateStore.get(pageIndex);
    const sources = getCarbonSourceIndices(pageIndex);

    if (kind === "field") {
        const ownVal = own && own.fields[key] ? own.fields[key] : "";
        if (ownVal) return { on: true, value: ownVal, ink: own.fieldInks[key] || "", carbon: 0 };
        for (let i = sources.length - 1; i >= 0; i--) {
            const st = pageStateStore.get(sources[i]);
            const val = st && st.fields[key] ? st.fields[key] : "";
            if (val) return { on: true, value: val, ink: st.fieldInks[key] || "", carbon: sources.length - i };
        }
        return { on: false, value: "", ink: "", carbon: 0 };
    }

    const setName = kind === "check" ? "checks" : "circles";
    const inkName = kind === "check" ? "checkInks" : "circleInks";
    if (own && own[setName].has(key)) {
        return { on: true, value: "", ink: own[inkName][key] || "", carbon: 0 };
    }
    for (let i = sources.length - 1; i >= 0; i--) {
        const st = pageStateStore.get(sources[i]);
        if (st && st[setName].has(key)) {
            return { on: true, value: "", ink: st[inkName][key] || "", carbon: sources.length - i };
        }
    }
    return { on: false, value: "", ink: "", carbon: 0 };
}

function paintInk(el, ink, carbon) {
    const depth = Number(carbon) || 0;
    const shown = depth ? carbonInk(ink, depth) : ink;
    el.classList.toggle("is-carbon-ink", depth > 0);
    el.classList.toggle("is-carbon-deep", depth >= 2);
    if (shown) {
        el.style.setProperty("--item-ink", shown);
        el.dataset.inkColor = shown;
    } else {
        el.style.removeProperty("--item-ink");
        delete el.dataset.inkColor;
    }
}

function bumpSerialMeshDirty(pageIndices) {
    for (const anim of activeFlips) {
        if (!anim.mesh || !pageIndices.includes(anim.pageIndex)) continue;
        anim.mesh.hydratedSeq = -1;
        syncMeshHandwritingFast(anim.mesh, anim.pageIndex);
    }
}

function refreshDownstreamCarbon(sourcePageIdx) {
    const targets = getCarbonTargetIndices(sourcePageIdx);
    if (!targets.length) return;

    for (const idx of targets) {
        if (currentIndex === idx && !isViewingBookBack) {
            hydrateNodeWithState(basePageContent, idx, false);
        }
        if (!detachedOverlay.classList.contains("is-hidden") && activeDetachedListIdx >= 0
            && tornPagesList[activeDetachedListIdx] === idx && !isDetachedShowingBack) {
            hydrateNodeWithState(detachedFrontContent, idx, false);
        }
        for (const box of getRelevantGhostContainers(idx)) {
            const readOnly = !box.querySelector(".pen-inp, .pen-area");
            hydrateNodeWithState(box, idx, readOnly);
        }
    }
    bumpSerialMeshDirty(targets);
}

function getPageConfig(index) {
    if (index < 0 || index > LAST_PAGE_INDEX) return null;
    const t = UI_STRINGS[currentLang];
    if (index <= 0) {
        return {
            index: 0,
            key: COVER_PAGE.key,
            isCover: true,
            serial: "",
            copyTitle: t.coverFull,
            fileCopyTag: "BOOK_COVER",
            isCarbon: false,
            color: COVER_PAGE.color,
            backColor: COVER_PAGE.backColor,
            frontTpl: COVER_PAGE.frontTpl,
            backTpl: COVER_PAGE.backTpl,
            statusLabel: `${t.coverShort}\n${COVER_PAGE.name}`,
            fullTitle: t.coverFull
        };
    }

    const zeroBased = index - 1;
    const cycleIdx = zeroBased % 3;
    const setIdx = Math.floor(zeroBased / 3);
    const def = CYCLE_PAGES[cycleIdx];
    const serial = formatSerial(setIdx);
    const copyTitle = currentLang === "zh" ? def.copyTitleZh : def.copyTitleEn;
    const shortTag = currentLang === "zh" ? def.shortZh : def.copyTitleEn.split(" ")[0];

    return {
        index,
        key: def.key,
        isCover: false,
        serial,
        copyTitle,
        fileCopyTag: def.copyTitleEn.replace(/\s+/g, "_"),
        isCarbon: def.isCarbon,
        color: def.color,
        backColor: def.backColor,
        frontTpl: def.frontTpl,
        backTpl: def.backTpl,
        statusLabel: `${serial}\n${shortTag}`,
        fullTitle: `${serial} · ${copyTitle}`
    };
}

function findNextUntornIndex(fromIdx, step) {
    if (!step) return -1;
    let candidate = fromIdx < 0 && step < 0 ? LAST_PAGE_INDEX : fromIdx + step;
    while (candidate >= 0 && candidate <= LAST_PAGE_INDEX) {
        if (!tornPagesSet.has(candidate)) return candidate;
        candidate += step;
    }
    return -1;
}

function getUntornFlippedIndices(belowIndex = currentIndex) {
    const end = belowIndex < 0 ? BOOK_SHEET_COUNT : belowIndex;
    const arr = [];
    for (let i = 0; i < end; i++) {
        if (!tornPagesSet.has(i)) arr.push(i);
    }
    return arr;
}

function getTopFlippedPageIndex() {
    const arr = getUntornFlippedIndices(currentIndex);
    return arr.length > 0 ? arr[arr.length - 1] : -1;
}

/* ==========================================================================
   4. 中英双语模板翻译引擎 + 零 Shadow-DOM 静态模板预编译器
   ========================================================================== */
const ALL_TEMPLATE_IDS = [
    "tpl-cover-front",
    "tpl-cover-back",
    "tpl-citation-front",
    "tpl-white-back",
    "tpl-cream-back",
    "tpl-pink-back"
];

const staticTemplateCache = new Map();

function applyLangToRoot(root, lang) {
    const nodes = root.querySelectorAll("[data-zh]");
    for (const el of nodes) {
        if (el.dataset.en === undefined) {
            el.dataset.en = el.innerHTML;
        }
        el.innerHTML = lang === "zh" ? el.dataset.zh : el.dataset.en;
    }
}

function syncTemplatesAndUiLanguage(lang) {
    document.documentElement.setAttribute("data-lang", lang);

    // 1. 翻译右键菜单等常驻节点中的 [data-zh]
    applyLangToRoot(document.body, lang);

    // 2. 翻译全部 6 个 <template> 源内容
    for (const tplId of ALL_TEMPLATE_IDS) {
        const tpl = document.getElementById(tplId);
        if (tpl) applyLangToRoot(tpl.content, lang);
    }

    // 3. 清空静态模板缓存以按新语言重新编译
    staticTemplateCache.clear();

    // 4. 更新悬浮控制栏按钮文案
    const t = UI_STRINGS[lang];
    langOptEn.classList.toggle("is-active", lang === "en");
    langOptZh.classList.toggle("is-active", lang === "zh");
    uiNextLabel.textContent = t.next;
    uiPrevLabel.textContent = t.prev;
    if (uiPenLabel) uiPenLabel.textContent = t.pen;
    uiTornLabel.textContent = t.torn;
    uiBackPadLabel.textContent = t.backToPad;
    uiDetachedTip.innerHTML = t.detachedTip;
    detachedFlipLabel.textContent = isDetachedShowingBack ? t.seeFront : t.seeBack;
}

function setLanguage(nextLang) {
    if (nextLang === currentLang) return;
    currentLang = nextLang;

    // 若正在翻页动画中，先结算当前动画帧以便安全重建网格池
    for (let i = activeFlips.length - 1; i >= 0; i--) {
        const anim = activeFlips[i];
        activeFlips.splice(i, 1);
        anim.onComplete();
    }

    syncTemplatesAndUiLanguage(currentLang);
    applyCanvasAsCssVar(createRollBackPrintCanvas(currentLang), "--reverse-print-url");

    // 重建翻页条带池（纯 <span> 极速构建 <4ms）
    for (const m of coverMeshPool) m.container.remove();
    for (const m of citationMeshPool) m.container.remove();
    coverMeshPool.length = 0;
    citationMeshPool.length = 0;

    const covMesh = createPooledMesh("cover", STRIP_COUNT, false);
    applyStripKinematics(covMesh.nodes, REST_FRONT_DEG, STRIP_COUNT, 6.8);
    flipLayer.appendChild(covMesh.container);
    coverMeshPool.push(covMesh);

    for (let i = 0; i < 2; i++) {
        const citMesh = createPooledMesh("citation", STRIP_COUNT, false);
        applyStripKinematics(citMesh.nodes, REST_FRONT_DEG, STRIP_COUNT, 6.8);
        flipLayer.appendChild(citMesh.container);
        citationMeshPool.push(citMesh);
    }

    // 重新渲染当前可见页与已撕独立页，100% 保留手写笔迹与勾选状态
    renderBasePage(currentIndex);
    if (isViewingBookBack) {
        renderBookBackSheet();
    }
    if (!detachedOverlay.classList.contains("is-hidden") && activeDetachedListIdx >= 0) {
        openDetachedOverlay(activeDetachedListIdx, isDetachedShowingBack);
    }
    updateControlsUI();
}

langToggleBtn.addEventListener("click", () => {
    setLanguage(currentLang === "en" ? "zh" : "en");
});

function getStaticTemplate(tplId) {
    let cached = staticTemplateCache.get(tplId);
    if (cached) return cached;

    const srcTpl = document.getElementById(tplId);
    if (!srcTpl) return null;

    const staticTpl = document.createElement("template");
    const frag = srcTpl.content.cloneNode(true);

    const formControls = frag.querySelectorAll("input, textarea");
    for (const ctrl of formControls) {
        const span = document.createElement("span");
        const isArea = ctrl.tagName === "TEXTAREA";
        span.className = ctrl.className
            .replace(/\bpen-inp\b/g, "pen-static-val")
            .replace(/\bpen-area\b/g, "pen-static-area");
        if (!span.classList.contains("pen-static-val") && !span.classList.contains("pen-static-area")) {
            span.classList.add(isArea ? "pen-static-area" : "pen-static-val");
        }
        if (ctrl.dataset.field) {
            span.dataset.field = ctrl.dataset.field;
        }
        ctrl.replaceWith(span);
    }

    staticTpl.content.appendChild(frag);
    staticTemplateCache.set(tplId, staticTpl);
    return staticTpl;
}

function hydrateNodeWithState(rootNode, pageIndex, isReadOnlyGhost = false) {
    const st = pageStateStore.get(pageIndex);
    const useCarbon = Boolean(rootNode.querySelector && rootNode.querySelector(".tr130"));
    const markOf = (kind, key) => {
        if (!useCarbon) {
            if (kind === "field") {
                const val = st && key && st.fields[key] ? st.fields[key] : "";
                return { on: Boolean(val), value: val, ink: st && st.fieldInks[key] ? st.fieldInks[key] : "", carbon: false };
            }
            const setName = kind === "check" ? "checks" : "circles";
            const inkName = kind === "check" ? "checkInks" : "circleInks";
            const on = Boolean(st && key && st[setName].has(key));
            return { on, value: "", ink: on && st[inkName][key] ? st[inkName][key] : "", carbon: false };
        }
        return resolveFrontMark(pageIndex, kind, key);
    };

    if (isReadOnlyGhost) {
        const staticFields = rootNode.querySelectorAll(".pen-static-val, .pen-static-area");
        for (const sf of staticFields) {
            const key = sf.dataset.field;
            const mark = markOf("field", key);
            sf.textContent = mark.value;
            paintInk(sf, mark.on ? mark.ink : "", mark.on && mark.carbon);
        }
    } else {
        const inputs = rootNode.querySelectorAll(".pen-inp, .pen-area");
        for (const inp of inputs) {
            const key = inp.dataset.field;
            const mark = markOf("field", key);
            if (document.activeElement !== inp) inp.value = mark.value;
            paintInk(inp, mark.on ? mark.ink : "", mark.on && mark.carbon);
            inp.dataset.pageIndex = String(pageIndex);
        }
    }

    const checks = rootNode.querySelectorAll(".pen-chk");
    for (const chk of checks) {
        const key = chk.dataset.chk;
        const mark = markOf("check", key);
        chk.classList.toggle("is-checked", mark.on);
        paintInk(chk, mark.on ? mark.ink : "", mark.on && mark.carbon);
        if (!isReadOnlyGhost) chk.dataset.pageIndex = String(pageIndex);
    }

    const circles = rootNode.querySelectorAll(".pen-circ");
    for (const circ of circles) {
        const key = circ.dataset.circ;
        const mark = markOf("circle", key);
        circ.classList.toggle("is-circled", mark.on);
        paintInk(circ, mark.on ? mark.ink : "", mark.on && mark.carbon);
        if (!isReadOnlyGhost) circ.dataset.pageIndex = String(pageIndex);
    }
}

function buildSheetSideFragment(cfg, side = "front", isReadOnlyGhost = false) {
    const tplId = side === "front" ? cfg.frontTpl : cfg.backTpl;
    const tpl = isReadOnlyGhost ? getStaticTemplate(tplId) : document.getElementById(tplId);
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

function patchGhostContainerField(container, field, value, ink) {
    const node = container.querySelector(`[data-field="${field}"]`);
    if (!node) return;
    node.textContent = value;
    node.classList.remove("is-carbon-ink", "is-carbon-deep");
    if (ink) node.style.setProperty("--item-ink", ink);
    else node.style.removeProperty("--item-ink");
}

function patchGhostContainerToggle(container, attrName, key, className, isOn, ink) {
    const node = container.querySelector(`[data-${attrName}="${key}"]`);
    if (!node) return;
    node.classList.toggle(className, isOn);
    node.classList.remove("is-carbon-ink", "is-carbon-deep");
    if (isOn && ink) node.style.setProperty("--item-ink", ink);
    else node.style.removeProperty("--item-ink");
}

function getRelevantGhostContainers(changedPageIdx) {
    const list = [];
    if (changedPageIdx === currentIndex) list.push(ownBackGhostContent);
    if (changedPageIdx === findNextUntornIndex(currentIndex, 1)) list.push(nextPageGhostContent);
    if (isViewingBookBack && changedPageIdx === getTopFlippedPageIndex()) list.push(bookBackGhost);
    if (!detachedOverlay.classList.contains("is-hidden") && activeDetachedListIdx >= 0) {
        if (changedPageIdx === tornPagesList[activeDetachedListIdx]) {
            list.push(detachedFrontGhost, detachedBackGhost);
        }
    }
    return list;
}

document.addEventListener("focusin", (e) => {
    const target = e.target;
    if (!target.matches || !target.matches(".pen-inp, .pen-area")) return;
    if (target.classList.contains("is-carbon-ink")) {
        target.value = "";
        target.classList.remove("is-carbon-ink", "is-carbon-deep");
        target.style.setProperty("--item-ink", currentPenColor);
        target.dataset.inkColor = currentPenColor;
        return;
    }
    if (target.value === "") {
        target.style.setProperty("--item-ink", currentPenColor);
        target.dataset.inkColor = currentPenColor;
    }
});

document.addEventListener("focusout", (e) => {
    const target = e.target;
    if (!target.matches || !target.matches(".pen-inp, .pen-area")) return;
    if (!isCitationFrontControl(target)) return;
    const pageIdx = Number(target.dataset.pageIndex);
    const field = target.dataset.field;
    if (Number.isNaN(pageIdx) || !field) return;
    const st = pageStateStore.get(pageIdx);
    const ownVal = st && st.fields[field] ? st.fields[field] : "";
    if (ownVal) return;
    const mark = resolveFrontMark(pageIdx, "field", field);
    target.value = mark.value;
    paintInk(target, mark.on ? mark.ink : "", mark.on && mark.carbon);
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
    }
    st.fields[field] = target.value;
    st.dirtySeq += 1;

    const ink = st.fieldInks[field];
    paintInk(target, ink || currentPenColor, false);

    for (const ghostBox of getRelevantGhostContainers(pageIdx)) {
        patchGhostContainerField(ghostBox, field, target.value, ink);
    }
    if (isCitationFrontControl(target)) {
        refreshDownstreamCarbon(pageIdx);
    }

    const nextField = target.dataset.nextField;
    const maxLen = target.maxLength;
    if (nextField && maxLen > 0 && target.value.length >= maxLen) {
        const scope = target.closest(".sheet-content");
        if (scope) {
            const nextInp = scope.querySelector(`input[data-field="${nextField}"]`);
            if (nextInp) {
                nextInp.focus();
                nextInp.select();
            }
        }
    }
});

document.addEventListener("click", (e) => {
    const chk = e.target.closest(".pen-chk");
    if (chk && chk.dataset.pageIndex !== undefined) {
        e.stopPropagation();
        const pageIdx = Number(chk.dataset.pageIndex);
        const key = chk.dataset.chk;
        const st = getOrCreatePageState(pageIdx);
        let isOn = false;
        let ink = "";

        if (st.checks.has(key)) {
            st.checks.delete(key);
            delete st.checkInks[key];
            isOn = false;
        } else {
            isOn = true;
            ink = currentPenColor;
            st.checks.add(key);
            st.checkInks[key] = ink;
        }
        st.dirtySeq += 1;
        if (!isOn && isCitationFrontControl(chk)) {
            const mark = resolveFrontMark(pageIdx, "check", key);
            chk.classList.toggle("is-checked", mark.on);
            paintInk(chk, mark.on ? mark.ink : "", mark.on && mark.carbon);
        } else {
            chk.classList.toggle("is-checked", isOn);
            paintInk(chk, isOn ? ink : "", false);
        }

        for (const ghostBox of getRelevantGhostContainers(pageIdx)) {
            patchGhostContainerToggle(ghostBox, "chk", key, "is-checked", isOn, ink);
        }
        if (isCitationFrontControl(chk)) refreshDownstreamCarbon(pageIdx);
        return;
    }

    const circ = e.target.closest(".pen-circ");
    if (circ && circ.dataset.pageIndex !== undefined) {
        e.stopPropagation();
        const pageIdx = Number(circ.dataset.pageIndex);
        const key = circ.dataset.circ;
        const st = getOrCreatePageState(pageIdx);
        let isOn = false;
        let ink = "";

        if (st.circles.has(key)) {
            st.circles.delete(key);
            delete st.circleInks[key];
            isOn = false;
        } else {
            isOn = true;
            ink = currentPenColor;
            st.circles.add(key);
            st.circleInks[key] = ink;
        }
        st.dirtySeq += 1;
        if (!isOn && isCitationFrontControl(circ)) {
            const mark = resolveFrontMark(pageIdx, "circle", key);
            circ.classList.toggle("is-circled", mark.on);
            paintInk(circ, mark.on ? mark.ink : "", mark.on && mark.carbon);
        } else {
            circ.classList.toggle("is-circled", isOn);
            paintInk(circ, isOn ? ink : "", false);
        }

        for (const ghostBox of getRelevantGhostContainers(pageIdx)) {
            patchGhostContainerToggle(ghostBox, "circ", key, "is-circled", isOn, ink);
        }
        if (isCitationFrontControl(circ)) refreshDownstreamCarbon(pageIdx);
    }
});

/* ==========================================================================
   5. 3D 翻页动画网格池（预建 O(1) 字段索引映射）
   ========================================================================== */
const activeFlips = [];
const coverMeshPool = [];
const citationMeshPool = [];
let persistentLoopMesh = null;
let rafId = null;

function pushToMultiMap(map, key, el) {
    if (!key) return;
    let arr = map.get(key);
    if (!arr) {
        arr = [];
        map.set(key, arr);
    }
    arr.push(el);
}

function createPooledMesh(kind, count, isStaticLoop = false) {
    const container = document.createElement("div");
    container.className = isStaticLoop ? "deform-sheet" : "deform-sheet is-idle";

    const nodes = [];
    const serialRefs = [];
    const barcodeRefs = [];
    const copyNameRefs = [];
    const tr130Roots = [];
    const fieldMap = new Map();
    const checkMap = new Map();
    const circleMap = new Map();

    const tplId = kind === "cover" ? "tpl-cover-front" : "tpl-citation-front";
    const staticTpl = !isStaticLoop ? getStaticTemplate(tplId) : null;

    for (let k = 0; k < count; k++) {
        const spec = STRIPS[k];
        const stripEl = document.createElement("div");
        stripEl.className = "paper-strip";
        stripEl.style.height = `${spec.domHeight}px`;

        const front = document.createElement("div");
        front.className = "strip-face strip-front";
        front.style.backgroundPosition = `0px -${(spec.offset % GRAIN_TILE_SIZE).toFixed(1)}px`;

        if (staticTpl) {
            const slice = document.createElement("div");
            slice.className = "strip-custom-slice";
            slice.style.transform = `translateY(-${spec.offset}px)`;

            const box = document.createElement("div");
            box.className = "sheet-content";
            const cloned = staticTpl.content.cloneNode(true);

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

            for (const fEl of cloned.querySelectorAll("[data-field]")) {
                pushToMultiMap(fieldMap, fEl.dataset.field, fEl);
            }
            for (const cEl of cloned.querySelectorAll(".pen-chk")) {
                pushToMultiMap(checkMap, cEl.dataset.chk, cEl);
            }
            for (const rEl of cloned.querySelectorAll(".pen-circ")) {
                pushToMultiMap(circleMap, rEl.dataset.circ, rEl);
            }

            box.appendChild(cloned);
            slice.appendChild(box);
            front.appendChild(slice);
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
        tr130Roots,
        serialRefs,
        barcodeRefs,
        copyNameRefs,
        fieldMap,
        checkMap,
        circleMap,
        activeFields: new Set(),
        activeChecks: new Set(),
        activeCircles: new Set(),
        hydratedPageIdx: -1,
        hydratedSeq: -1
    };
}

function frontCompositeSeq(pageIdx) {
    let seq = 0;
    const pages = [pageIdx, ...getCarbonSourceIndices(pageIdx)];
    for (const idx of pages) {
        const st = pageStateStore.get(idx);
        seq = (Math.imul(seq, 100003) + (st ? st.dirtySeq : 0)) | 0;
    }
    return seq;
}

function syncMeshHandwritingFast(mesh, pageIdx) {
    const seq = frontCompositeSeq(pageIdx);
    if (mesh.hydratedPageIdx === pageIdx && mesh.hydratedSeq === seq) return;

    const fieldKeys = new Set(mesh.activeFields);
    const checkKeys = new Set(mesh.activeChecks);
    const circleKeys = new Set(mesh.activeCircles);
    const pages = [pageIdx, ...getCarbonSourceIndices(pageIdx)];
    for (const idx of pages) {
        const st = pageStateStore.get(idx);
        if (!st) continue;
        for (const [k, val] of Object.entries(st.fields)) if (val) fieldKeys.add(k);
        for (const k of st.checks) checkKeys.add(k);
        for (const k of st.circles) circleKeys.add(k);
    }

    mesh.activeFields.clear();
    for (const k of fieldKeys) {
        const arr = mesh.fieldMap.get(k);
        if (!arr) continue;
        const mark = resolveFrontMark(pageIdx, "field", k);
        const depth = mark.on ? (Number(mark.carbon) || 0) : 0;
        const shown = depth ? carbonInk(mark.ink, depth) : (mark.on ? mark.ink : "");
        for (const el of arr) {
            el.textContent = mark.on ? mark.value : "";
            el.classList.toggle("is-carbon-ink", depth > 0);
            el.classList.toggle("is-carbon-deep", depth >= 2);
            if (shown) el.style.setProperty("--item-ink", shown);
            else el.style.removeProperty("--item-ink");
        }
        if (mark.on) mesh.activeFields.add(k);
    }

    mesh.activeChecks.clear();
    for (const k of checkKeys) {
        const arr = mesh.checkMap.get(k);
        if (!arr) continue;
        const mark = resolveFrontMark(pageIdx, "check", k);
        const depth = mark.on ? (Number(mark.carbon) || 0) : 0;
        const shown = depth ? carbonInk(mark.ink, depth) : (mark.on ? mark.ink : "");
        for (const el of arr) {
            el.classList.toggle("is-checked", mark.on);
            el.classList.toggle("is-carbon-ink", depth > 0);
            el.classList.toggle("is-carbon-deep", depth >= 2);
            if (shown) el.style.setProperty("--item-ink", shown);
            else el.style.removeProperty("--item-ink");
        }
        if (mark.on) mesh.activeChecks.add(k);
    }

    mesh.activeCircles.clear();
    for (const k of circleKeys) {
        const arr = mesh.circleMap.get(k);
        if (!arr) continue;
        const mark = resolveFrontMark(pageIdx, "circle", k);
        const depth = mark.on ? (Number(mark.carbon) || 0) : 0;
        const shown = depth ? carbonInk(mark.ink, depth) : (mark.on ? mark.ink : "");
        for (const el of arr) {
            el.classList.toggle("is-circled", mark.on);
            el.classList.toggle("is-carbon-ink", depth > 0);
            el.classList.toggle("is-carbon-deep", depth >= 2);
            if (shown) el.style.setProperty("--item-ink", shown);
            else el.style.removeProperty("--item-ink");
        }
        if (mark.on) mesh.activeCircles.add(k);
    }

    mesh.hydratedPageIdx = pageIdx;
    mesh.hydratedSeq = seq;
}

function initPoolsAndStaticLoop() {
    const covMesh = createPooledMesh("cover", STRIP_COUNT, false);
    applyStripKinematics(covMesh.nodes, REST_FRONT_DEG, STRIP_COUNT, 6.8);
    flipLayer.appendChild(covMesh.container);
    coverMeshPool.push(covMesh);

    for (let i = 0; i < 2; i++) {
        const citMesh = createPooledMesh("citation", STRIP_COUNT, false);
        applyStripKinematics(citMesh.nodes, REST_FRONT_DEG, STRIP_COUNT, 6.8);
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
        if (mesh.lastSerial !== cfg.serial) {
            for (const s of mesh.serialRefs) s.textContent = cfg.serial;
            const bText = `*${cfg.serial}*`;
            for (const b of mesh.barcodeRefs) b.textContent = bText;
            mesh.lastSerial = cfg.serial;
        }
        if (mesh.lastCopyTitle !== cfg.copyTitle) {
            for (const c of mesh.copyNameRefs) c.textContent = cfg.copyTitle;
            mesh.lastCopyTitle = cfg.copyTitle;
        }
    }

    syncMeshHandwritingFast(mesh, cfg.index);
    mesh.container.classList.remove("is-idle");
    return mesh;
}

function releaseMesh(mesh) {
    mesh.container.classList.add("is-idle");
    if (mesh.kind === "cover") coverMeshPool.push(mesh);
    else citationMeshPool.push(mesh);
}

/* ==========================================================================
   6. 页面渲染、订书钉虚线残留纸根、顶卷更新与「翻转本子看背面」
   ========================================================================== */
function renderTornStubsStack() {
    const topFlippedIdx = getTopFlippedPageIndex();
    // 物理暴露在当前纸面上方（且未被上翻纸卷完全包裹）的已撕页虚线残留纸根
    const exposedStubs = [];
    const stubEnd = currentIndex < 0 ? BOOK_SHEET_COUNT : currentIndex;
    for (let i = topFlippedIdx + 1; i < stubEnd; i++) {
        if (tornPagesSet.has(i)) {
            exposedStubs.push(i);
        }
    }

    if (exposedStubs.length === 0) {
        tornStubsStack.classList.add("is-hidden");
        tornStubsStack.replaceChildren();
        return;
    }

    // 最多展示叠在最外侧/边缘可见的 4 层残留纸根：越靠下（页码越大）略微露出 2.2px 分层纸阶，最顶层紧贴订书钉
    const visibleSlice = exposedStubs.slice(-4);
    const frag = document.createDocumentFragment();
    const total = visibleSlice.length;

    // 先渲染底层（页码较大，高度略长一点点露出纸边），再叠放上层（页码较小，位于订书钉正下方）
    for (let s = total - 1; s >= 0; s--) {
        const idx = visibleSlice[s];
        const cfg = getPageConfig(idx);
        const stub = document.createElement("div");
        stub.className = "torn-stub-piece";
        const stubH = 84 + s * 2.2;
        stub.style.setProperty("--stub-h", `${stubH.toFixed(1)}px`);
        stub.style.setProperty("--stub-color", cfg.color);
        stub.style.setProperty(
            "--stub-grain",
            cfg.isCover ? "var(--cover-grain-url)" : "var(--paper-grain-url)"
        );
        frag.appendChild(stub);
    }

    tornStubsStack.replaceChildren(frag);
    tornStubsStack.classList.remove("is-hidden");
}

function syncStaplesVisibility(livePeelMinY = null) {
    if (tornPagesSet.has(0)) {
        const hasRolled = getUntornFlippedIndices(currentIndex).length > 0;
        staplesGroup.classList.toggle("is-covered", hasRolled);
        coverTopPinned.classList.add("is-hidden");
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
    renderTornStubsStack();
}

function renderBasePage(index) {
    flipBook.classList.toggle("is-on-board", index < 0);
    if (index < 0) {
        basePage.classList.add("is-board-open");
        basePage.classList.remove("is-cover", "is-cardboard");
        basePageContent.replaceChildren();
        nextPageGhostContent.replaceChildren();
        ownBackGhostContent.replaceChildren();
        nextPageBleed.style.setProperty("--next-sheet-tint", "transparent");
        renderTornStubsStack();
        return;
    }

    const cfg = getPageConfig(index);
    const nextIdx = findNextUntornIndex(index, 1);
    const nextCfg = nextIdx >= 0 ? getPageConfig(nextIdx) : null;

    basePage.style.setProperty("--sheet-color", cfg.color);
    basePage.classList.toggle("is-cover", cfg.isCover);
    basePage.classList.remove("is-board-open", "is-cardboard");
    basePageContent.replaceChildren(buildSheetSideFragment(cfg, "front", false));

    if (nextCfg) {
        nextPageBleed.style.setProperty(
            "--next-sheet-tint",
            hexToRgba(nextCfg.color, cfg.isCover ? 0.03 : 0.055)
        );
        nextPageGhostContent.replaceChildren(buildSheetSideFragment(nextCfg, "front", true));
    } else {
        nextPageBleed.style.setProperty("--next-sheet-tint", "rgba(196, 160, 106, 0.42)");
        nextPageGhostContent.replaceChildren();
    }
    ownBackGhostContent.replaceChildren(buildSheetSideFragment(cfg, "back", true));
    renderTornStubsStack();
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
    const t = UI_STRINGS[currentLang];
    const topFlippedIdx = getTopFlippedPageIndex();
    const onBoard = currentIndex < 0;
    const hasPrevUntorn = findNextUntornIndex(currentIndex, -1) >= 0;
    const hasNextSheet = !onBoard;

    prevBtn.disabled = !hasPrevUntorn;
    nextBtn.disabled = !isViewingBookBack && !hasNextSheet;
    flipBookBackBtn.disabled = topFlippedIdx < 0 && !isViewingBookBack;
    flipBookBackBtn.classList.toggle("is-active", isViewingBookBack);
    flipBookBackLabel.textContent = isViewingBookBack ? t.viewFront : t.viewBack;

    const displayCfg = onBoard
        ? null
        : (isViewingBookBack && topFlippedIdx >= 0
            ? getPageConfig(topFlippedIdx)
            : getPageConfig(currentIndex));

    if (!displayCfg) {
        indicatorDot.style.backgroundColor = CARDBOARD_COLOR;
        indicatorText.innerHTML = t.backingShort.replace(/\n/g, "<br>");
        tornCountEl.textContent = String(tornPagesList.length);
        tornTrayBtn.classList.toggle("is-hidden", tornPagesList.length === 0);
        return;
    }

    indicatorDot.style.backgroundColor = displayCfg.color;
    const suffix = isViewingBookBack ? t.backSuffix : "";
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
    if (leavingIndex < 0) return;
    const pageCfg = getPageConfig(leavingIndex);
    if (!pageCfg) return;
    const mesh = preAcquiredMesh || acquireMesh(pageCfg);

    if (preLeavingIdx === null) {
        currentIndex = findNextUntornIndex(leavingIndex, 1);
        renderBasePage(currentIndex);
    }
    updateControlsUI();

    const targetRolledCount = getUntornFlippedIndices(currentIndex).length;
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
        duration: Math.max(240, FLIP_DURATION_FWD * (1 - initialProgress * 0.72)),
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
   8. 沿打孔虚线撕离纸身（上方 84px 纸根留钉上，纸身飞片动画）& 独立纸张视图
   ========================================================================== */
let liveTearSession = null;

function hideTearFlySheet() {
    if (!tearFlySheet) return;
    tearFlySheet.classList.add("is-hidden");
    tearFlySheet.classList.remove("is-tear-returning");
    tearFlySheet.style.transform = "";
    tearFlySheet.style.opacity = "";
    if (tearFlyContent) tearFlyContent.replaceChildren();
}

function applyTearFlyPose(tx, ty, rotDeg, liftZ = 14) {
    if (!tearFlySheet) return;
    tearFlySheet.style.transform =
        `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, ${liftZ}px) rotateZ(${rotDeg.toFixed(2)}deg)`;
}

function beginLiveTearSession(targetIdx) {
    if (liveTearSession || targetIdx < 0 || !tearFlySheet) return null;

    const cfg = getPageConfig(targetIdx);
    const nextIdx = findNextUntornIndex(targetIdx, 1);

    tearFlySheet.style.setProperty("--sheet-color", cfg.color);
    tearFlySheet.classList.toggle("is-cover", cfg.isCover);
    tearFlyContent.replaceChildren(buildSheetSideFragment(cfg, "front", true));
    tearFlySheet.classList.remove("is-hidden", "is-tear-returning");
    tearFlySheet.style.opacity = "1";
    applyTearFlyPose(0, 0, 0, 14);

    // 纸根立刻留在钉上；底页切到下一页，露出下面那张
    tornPagesSet.add(targetIdx);
    renderTornStubsStack();
    currentIndex = nextIdx;
    renderBasePage(currentIndex);
    basePage.classList.add("is-tear-underlay");
    updateControlsUI();
    syncStaplesVisibility();

    liveTearSession = {
        targetIdx,
        nextIdx,
        startTransform: "translate3d(0px, 0px, 14px) rotateZ(0deg)"
    };
    return liveTearSession;
}

function cancelLiveTearSession() {
    if (!liveTearSession) {
        hideTearFlySheet();
        tearRipIndicator.style.transform = "scaleX(0)";
        basePage.classList.remove("is-tear-underlay");
        return;
    }

    const { targetIdx } = liveTearSession;
    try {
        tearFlySheet.getAnimations().forEach((a) => a.cancel());
    } catch (_) {
        /* ignore */
    }

    tornPagesSet.delete(targetIdx);
    currentIndex = targetIdx;
    renderBasePage(currentIndex);
    renderTornStubsStack();
    basePage.classList.remove("is-tear-underlay");
    updateControlsUI();
    syncStaplesVisibility();

    tearFlySheet.classList.add("is-tear-returning");
    applyTearFlyPose(0, 0, 0, 14);
    tearRipIndicator.style.transform = "scaleX(0)";
    isTearingAnimationBusy = false;

    liveTearSession = null;
    window.setTimeout(() => {
        if (!liveTearSession) hideTearFlySheet();
    }, 280);
}

function commitTearFlyAway(fromTx, fromTy, fromRot) {
    if (!liveTearSession || isTearingAnimationBusy) return;

    const { targetIdx } = liveTearSession;
    isTearingAnimationBusy = true;
    tearRipIndicator.style.transform = "scaleX(1)";
    basePage.classList.remove("is-tear-underlay");
    tearFlySheet.classList.remove("is-tear-returning");

    const startTx = Number.isFinite(fromTx) ? fromTx : -120;
    const startTy = Number.isFinite(fromTy) ? fromTy : 70;
    const startRot = Number.isFinite(fromRot) ? fromRot : 8;

    const start = `translate3d(${startTx.toFixed(1)}px, ${startTy.toFixed(1)}px, 18px) rotateZ(${startRot.toFixed(2)}deg)`;
    const mid = `translate3d(${(startTx - 380).toFixed(1)}px, ${(startTy + 240).toFixed(1)}px, 30px) rotateZ(${(startRot + 12).toFixed(2)}deg)`;
    const end = `translate3d(${(startTx - 920).toFixed(1)}px, ${(startTy + 620).toFixed(1)}px, 40px) rotateZ(${(startRot + 20).toFixed(2)}deg)`;

    let finished = false;
    const finishTear = () => {
        if (finished) return;
        finished = true;

        if (!tornPagesSet.has(targetIdx)) tornPagesSet.add(targetIdx);
        if (!tornPagesList.includes(targetIdx)) tornPagesList.push(targetIdx);
        activeDetachedListIdx = tornPagesList.length - 1;

        try {
            tearFlySheet.getAnimations().forEach((a) => a.cancel());
        } catch (_) {
            /* ignore */
        }

        hideTearFlySheet();
        tearRipIndicator.style.transform = "scaleX(0)";
        renderTornStubsStack();
        setRolledLoopAppearance(0);
        syncStaplesVisibility();
        updateControlsUI();

        liveTearSession = null;
        isTearingAnimationBusy = false;
        openDetachedOverlay(activeDetachedListIdx, false);
    };

    applyTearFlyPose(startTx, startTy, startRot, 18);

    if (typeof tearFlySheet.animate === "function") {
        try {
            tearFlySheet.getAnimations().forEach((a) => a.cancel());
        } catch (_) {
            /* ignore */
        }
        const anim = tearFlySheet.animate(
            [
                { transform: start, opacity: 1, offset: 0 },
                { transform: mid, opacity: 1, offset: 0.58 },
                { transform: end, opacity: 0, offset: 1 }
            ],
            {
                duration: 560,
                easing: "cubic-bezier(0.28, 0.02, 0.22, 1)",
                fill: "forwards"
            }
        );
        anim.onfinish = finishTear;
        anim.oncancel = finishTear;
        window.setTimeout(finishTear, 650);
    } else {
        applyTearFlyPose(startTx - 920, startTy + 620, startRot + 20, 40);
        tearFlySheet.style.opacity = "0";
        window.setTimeout(finishTear, 560);
    }
}

function tearOffCurrentSheet() {
    if (isTearingAnimationBusy) return;

    const targetIdx = isViewingBookBack ? getTopFlippedPageIndex() : currentIndex;
    if (targetIdx < 0) return;

    if (isViewingBookBack) {
        isTearingAnimationBusy = true;
        tornPagesSet.add(targetIdx);
        if (!tornPagesList.includes(targetIdx)) tornPagesList.push(targetIdx);
        activeDetachedListIdx = tornPagesList.length - 1;
        isViewingBookBack = false;
        flipBook.classList.remove("is-viewing-back");
        bookBackSheet.classList.remove("is-tear-returning");
        bookBackSheet.style.transform = "";
        bookBackSheet.classList.add("is-hidden");
        renderTornStubsStack();
        syncStaplesVisibility();
        updateControlsUI();
        isTearingAnimationBusy = false;
        openDetachedOverlay(activeDetachedListIdx, false);
        return;
    }

    // 无拖拽会话时（快捷触发）：先建立飞片再播飞走动画
    if (!liveTearSession) {
        beginLiveTearSession(targetIdx);
    }
    commitTearFlyAway(-120, 70, 8);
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
    const t = UI_STRINGS[currentLang];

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
    detachedFlipLabel.textContent = isDetachedShowingBack ? t.seeFront : t.seeBack;
    detachedOverlay.classList.remove("is-hidden");
    hideContextMenu();
}

function toggleDetachedSide() {
    const t = UI_STRINGS[currentLang];
    isDetachedShowingBack = !isDetachedShowingBack;
    detachedCard.classList.toggle("is-flipped", isDetachedShowingBack);
    detachedFlipLabel.textContent = isDetachedShowingBack ? t.seeFront : t.seeBack;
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
   9. 独立纸张右键菜单 & 离线超清透明底 PNG / 双面 PDF 导出
   ========================================================================== */
function hideContextMenu() {
    sheetContextMenu.classList.add("is-hidden");
}

detachedCard.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const menuW = 246;
    const menuH = 165;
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

function rasterizeSheetSideToCanvas(pageIdx, side = "front", scale = 1.5, forJpegPdf = false) {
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

    // 顶部微孔打孔虚线平直撕口（PNG 冲出真实透明半圆打孔豁口，非三角锯齿）
    if (!forJpegPdf) {
        ctx.save();
        ctx.globalCompositeOperation = "destination-out";
        ctx.beginPath();
        for (let sx = 6; sx < w; sx += 12) {
            ctx.moveTo(sx + 2.6, 0);
            ctx.arc(sx, 0, 2.6, 0, Math.PI, false);
        }
        ctx.fill();
        ctx.restore();
    } else {
        ctx.save();
        ctx.fillStyle = "rgba(32, 28, 24, 0.28)";
        ctx.beginPath();
        for (let sx = 6; sx < w; sx += 12) {
            ctx.moveTo(sx + 2.4, 0);
            ctx.arc(sx, 0, 2.4, 0, Math.PI, false);
        }
        ctx.fill();
        ctx.restore();
    }

    ctx.save();
    ctx.strokeStyle = "rgba(38, 34, 28, 0.24)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 7]);
    ctx.lineDashOffset = -3.5;
    ctx.beginPath();
    ctx.moveTo(0, 0.8);
    ctx.lineTo(w, 0.8);
    ctx.stroke();
    ctx.restore();

    const sandbox = document.createElement("div");
    sandbox.className = `detached-face ${cfg.isCover ? "is-cover" : ""}`;
    sandbox.style.cssText = `
        position: fixed !important;
        left: -12000px !important;
        top: 0 !important;
        width: ${w}px !important;
        height: ${h}px !important;
        transform: none !important;
        visibility: visible !important;
    `;
    const contentWrap = document.createElement("div");
    contentWrap.className = "sheet-content";
    contentWrap.appendChild(buildSheetSideFragment(cfg, side, false));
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
                    const range = document.createRange();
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

    const pw = 306;
    const ph = 578;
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
    const langTag = currentLang === "zh" ? "_ZH" : "";
    const serialPart = cfg.serial ? `_${cfg.serial}` : "";
    const filePrefix = `LAPD${serialPart}_${cfg.fileCopyTag}${langTag}`;

    if (action === "flip-detached") {
        toggleDetachedSide();
        return;
    }

    if (action === "save-png-current") {
        const side = isDetachedShowingBack ? "back" : "front";
        const cvs = rasterizeSheetSideToCanvas(pageIdx, side, 1.5, false);
        cvs.toBlob((blob) => {
            if (blob) triggerBlobDownload(blob, `${filePrefix}_${side.toUpperCase()}.png`);
        }, "image/png");
        return;
    }

    if (action === "save-png-both") {
        const frontCvs = rasterizeSheetSideToCanvas(pageIdx, "front", 1.5, false);
        const backCvs = rasterizeSheetSideToCanvas(pageIdx, "back", 1.5, false);
        const gap = 64;
        const merged = document.createElement("canvas");
        merged.width = frontCvs.width * 2 + gap;
        merged.height = frontCvs.height;
        const mCtx = merged.getContext("2d");
        // 不绘制任何底色，除左右两张正反面纸张外其余区域 100% 全透明
        mCtx.clearRect(0, 0, merged.width, merged.height);
        mCtx.drawImage(frontCvs, 0, 0);
        mCtx.drawImage(backCvs, frontCvs.width + gap, 0);
        merged.toBlob((blob) => {
            if (blob) triggerBlobDownload(blob, `${filePrefix}_FRONT_AND_BACK.png`);
        }, "image/png");
        return;
    }

    if (action === "save-pdf") {
        const frontCvs = rasterizeSheetSideToCanvas(pageIdx, "front", 1.5, true);
        const backCvs = rasterizeSheetSideToCanvas(pageIdx, "back", 1.5, true);
        const pdfBlob = buildTwoPagePdfBlob(frontCvs, backCvs);
        triggerBlobDownload(pdfBlob, `${filePrefix}.pdf`);
    }
});

/* ==========================================================================
   10. 右侧加减号零卡顿纯 GPU 缩放引擎
   ========================================================================== */
const MIN_ZOOM = 0.55;
const MAX_ZOOM = 2.4;
const ZOOM_STEP = 0.2;

let userZoom = 1.0;
let panX = 0;
let panY = 0;

function getBaseFitScale() {
    const availH = Math.max(260, window.innerHeight - 64);
    const availW = Math.max(200, window.innerWidth - 230);
    return Math.min(0.46, availH / (PAD_HEIGHT + 136), availW / (PAD_WIDTH + 90));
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
    zoomStage.style.transform = `scale(${effScale.toFixed(4)})`;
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
   11. 高响应纸面手势系统（全程纯 GPU transform/opacity 更新）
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
    if (e.button !== 0 || isTearingAnimationBusy || liveTearSession || currentIndex < 0) return;
    const onInteractive = Boolean(e.target.closest(".pen-inp, .pen-area, .pen-chk, .pen-circ"));
    const sheetEl = e.currentTarget;
    const rect = sheetEl.getBoundingClientRect();
    const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
    const sheetH = Math.max(180, rect.height);
    // 上半段只撕纸，下半段只翻页，两条手势不再互相抢判定
    const zone = relY < 0.4 ? "upper" : "lower";
    sheetGesture = {
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        invScale: 1 / Math.max(0.22, getBaseFitScale() * userZoom),
        onInteractive,
        zone,
        sheetH,
        mode: "idle", // "idle" | "tear" | "peelUp"
        liveMesh: null,
        liveLeavingIdx: -1,
        liveRollProfile: null,
        liveProgress: 0,
        tearTx: 0,
        tearTy: 0,
        tearRot: 0
    };
    if (tearFlySheet) tearFlySheet.classList.remove("is-tear-returning");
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
        const tearThresh = sheetGesture.onInteractive ? 28 : 16;
        const upThresh = sheetGesture.onInteractive ? -32 : -16;

        if (sheetGesture.zone === "upper" && dy > tearThresh && dy > Math.abs(dx) * 0.65) {
            sheetGesture.mode = "tear";
            if (document.activeElement && document.activeElement.matches(".pen-inp, .pen-area")) {
                document.activeElement.blur();
            }
            if (!isViewingBookBack) {
                beginLiveTearSession(currentIndex);
            }
        } else if (sheetGesture.zone === "lower" && !isViewingBookBack && activeFlips.length === 0 && dy < upThresh && Math.abs(dy) > Math.abs(dx) * 1.05) {
            sheetGesture.mode = "peelUp";
            if (document.activeElement && document.activeElement.matches(".pen-inp, .pen-area")) {
                document.activeElement.blur();
            }

            const leavingIdx = currentIndex;
            const cfg = getPageConfig(leavingIdx);
            const mesh = acquireMesh(cfg);

            const nextIdx = findNextUntornIndex(leavingIdx, 1);
            currentIndex = nextIdx;
            renderBasePage(currentIndex);

            const targetRolledCount = getUntornFlippedIndices(currentIndex).length;
            const prof = new Float32Array(STRIP_COUNT);
            computeRollAngles(targetRolledCount, 0, prof);

            sheetGesture.liveLeavingIdx = leavingIdx;
            sheetGesture.liveMesh = mesh;
            sheetGesture.liveRollProfile = prof;
        }
    }

    if (sheetGesture.mode === "tear") {
        const pullDown = Math.max(0, dy);
        const pullLeft = Math.min(0, dx);
        const invScale = sheetGesture.invScale;
        const pullRatio = Math.min(1, pullDown / 90);

        // 从上半段往下拽：纸身沿虚线往下撕开，不再和上翻抢同一方向
        const tx = (pullLeft * 0.45 - pullDown * 0.28) * invScale;
        const ty = pullDown * invScale * 0.92;
        const rot = Math.min(16, pullDown * 0.055);
        sheetGesture.tearTx = tx;
        sheetGesture.tearTy = ty;
        sheetGesture.tearRot = rot;

        if (isViewingBookBack) {
            bookBackSheet.style.transform = `translate3d(${(-tx).toFixed(1)}px, ${ty.toFixed(1)}px, -120px) rotateY(180deg) rotateZ(${(-rot).toFixed(2)}deg)`;
        } else {
            applyTearFlyPose(tx, ty, rot, 14 + pullRatio * 12);
        }
        return;
    }

    if (sheetGesture.mode === "peelUp" && sheetGesture.liveMesh) {
        const dragUpPx = Math.max(0, -dy);
        // 跟手再灵敏一点：大约拖过纸面可见高度的 0.78 倍，卷页就到中段
        const travel = Math.max(320, (sheetGesture.sheetH || 480) * 0.78);
        const liveT = Math.min(0.55, dragUpPx / travel);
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
        duration: Math.max(180, startT * 500),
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
        const pulledDown = dy >= 64 || (g.tearTy || 0) >= 70;
        if (pulledDown) {
            if (isViewingBookBack) {
                tearOffCurrentSheet();
            } else if (liveTearSession) {
                commitTearFlyAway(g.tearTx || -40, g.tearTy || 80, g.tearRot || 6);
            } else {
                tearOffCurrentSheet();
            }
        } else if (isViewingBookBack) {
            bookBackSheet.classList.add("is-tear-returning");
            bookBackSheet.style.transform = "";
        } else {
            cancelLiveTearSession();
        }
        return;
    }

    if (g.mode === "peelUp") {
        const need = Math.max(110, (g.sheetH || 480) * 0.28);
        if (-dy >= need) {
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
    if (sheetGesture && sheetGesture.mode === "tear" && !isViewingBookBack) {
        cancelLiveTearSession();
    }
    sheetGesture = null;
    padViewport.classList.remove("is-panning");
    basePage.style.transform = "";
    bookBackSheet.style.transform = "";
    tearRipIndicator.style.transform = "scaleX(0)";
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
    paperGrainCanvas = createCheapPaperTexture({ isCover: false });
    coverGrainCanvas = createCheapPaperTexture({ isCover: true });
    const boardGrainCanvas = createChipboardTexture();
    const reversePrintCanvas = createRollBackPrintCanvas(currentLang);

    applyCanvasAsCssVar(paperGrainCanvas, "--paper-grain-url");
    applyCanvasAsCssVar(coverGrainCanvas, "--cover-grain-url");
    applyCanvasAsCssVar(boardGrainCanvas, "--board-grain-url");
    applyCanvasAsCssVar(reversePrintCanvas, "--reverse-print-url");

    syncTemplatesAndUiLanguage(currentLang);
    initPoolsAndStaticLoop();
    renderBasePage(0);
    setRolledLoopAppearance(0);
    syncStaplesVisibility();
    updateControlsUI();
    applyZoomTransform();
})();
