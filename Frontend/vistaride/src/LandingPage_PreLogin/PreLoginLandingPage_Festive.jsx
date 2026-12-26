import React, { useEffect, useRef, useState } from 'react';
import './PreloginLandingPage.css';
import LandingPageHeader from '../reusable_Components/LandingPageHeader';
import RequestRide_Section from '../reusable_Components/RequestRide_Section';
import Morewwaystosevistaride from '../reusable_Components/Morewwaystosevistaride';
import { API_BASE_URL, getSession } from '../Components/StateTransfer';
import { useNavigate } from 'react-router-dom';

const API = API_BASE_URL;

const DEBUG = true;
const FETCH_WAIT_MS = 12000;
const FIRST_FIX_WAIT_MS = 30000;
const REFINE_WAIT_MS = 15000;
const TARGET_ACCURACY = 30;
const ROUGH_ACCURACY = 100;
const SEARCH_DEBOUNCE_MS = 400;
const SEARCH_MIN_CHARS = 3;

const log = (...args) => DEBUG && console.log('[Vistaride]', ...args);
const warn = (...args) => DEBUG && console.warn('[Vistaride]', ...args);
const fail = (...args) => console.error('[Vistaride]', ...args);

const IMG =
    'https://cn-geo1.uber.com/image-proc/crop/resizecrop/udam/format=auto/width=1344/height=1344/srcb64=aHR0cHM6Ly90Yi1zdGF0aWMudWJlci5jb20vcHJvZC91ZGFtLWFzc2V0cy83NzM4YTcyYS02NzQ1LTQxNDItOTMxZS1hYWFjMjAyNTIzZDEuanBlZw==';

const COLLAGE = {
    left: [IMG, IMG, IMG],
    right: [IMG, IMG, IMG],
};

const PICKUP_OPTIONS = ['Pickup now', 'Schedule later'];

// Active through the end of Jan 2, 2027 (IST); shuts off automatically at 12:00 AM on Jan 3, 2027
const SNOW_END_TIME = new Date('2027-01-03T00:00:00+05:30').getTime();

const SNOW_PRESETS = {
    gentle: { label: 'Gentle', count: 80, speedMult: 0.75, depositMult: 0.65 },
    medium: { label: 'Medium', count: 145, speedMult: 1.0, depositMult: 1.0 },
    heavy: { label: 'Heavy', count: 245, speedMult: 1.35, depositMult: 1.5 },
};

const SNOW_LEVELS = ['gentle', 'medium', 'heavy'];
const CELL_PX = 3;
const ISLAND_MIN_H = 0.35;
const MAX_SNOWBALLS = 220;

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

const getCornerRadii = (el, w, h) => {
    const cs = window.getComputedStyle(el);
    let rL = parseFloat(cs.borderTopLeftRadius) || 0;
    let rR = parseFloat(cs.borderTopRightRadius) || 0;
    const maxR = Math.min(w * 0.5, h * 0.5);
    rL = clamp(rL, 0, maxR);
    rR = clamp(rR, 0, maxR);
    if (rL + rR > w) {
        const scale = w / (rL + rR);
        rL *= scale;
        rR *= scale;
    }
    return { rL, rR };
};

// Exact curved top-edge Y offset following the element's top-left and top-right border radii
const topEdgeOffset = (x, w, rL, rR) => {
    if (rL > 0.5 && x < rL) {
        const dx = rL - x;
        return rL - Math.sqrt(Math.max(0, rL * rL - dx * dx));
    }
    if (rR > 0.5 && x > w - rR) {
        const dx = x - (w - rR);
        return rR - Math.sqrt(Math.max(0, rR * rR - dx * dx));
    }
    return 0;
};

const drawRoundedRectPath = (ctx, x, y, w, h, r) => {
    const rad = Math.min(r, w * 0.5, h * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
};

class SnowTarget {
    constructor({ id, getEl, maxHeight, shelter = 1, overhangMax = 4, hasFrost = false, initialFill = 0.68 }) {
        this.id = id;
        this.getEl = getEl;
        this.maxHeight = maxHeight;
        this.shelter = shelter;
        this.overhangMax = overhangMax;
        this.hasFrost = hasFrost;
        this.initialFill = initialFill;

        this.cols = 0;
        this.width = 0;
        this.height = 0;
        this.rect = null;
        this.rL = 0;
        this.rR = 0;
        this.heights = new Float32Array(0);
        this.cap = new Float32Array(0);
        this.cooldown = new Float32Array(0);
        this.seed = Math.random() * 100;
        this.wasPaused = false;
        this.hidden = false;

        this.frostCanvas = hasFrost ? document.createElement('canvas') : null;
        this.frostCtx = this.frostCanvas ? this.frostCanvas.getContext('2d') : null;
        this.frostCooldown = 0;
        this.frostLevel = hasFrost ? 0.85 : 0;
    }

    sync(paused, hideOverlay) {
        const el = this.getEl();
        if (!el) {
            this.rect = null;
            return false;
        }
        const rect = el.getBoundingClientRect();
        this.rect = rect;
        this.hidden = hideOverlay;
        if (rect.width < 12 || rect.height < 12) return false;

        const { rL, rR } = getCornerRadii(el, rect.width, rect.height);
        this.rL = rL;
        this.rR = rR;

        const nextCols = Math.max(8, Math.round(rect.width / CELL_PX));
        if (nextCols !== this.cols) {
            this.resizeField(nextCols, rect.width, rect.height);
        } else {
            this.width = rect.width;
            this.height = rect.height;
        }

        if (this.hasFrost && this.frostCanvas) {
            const fw = Math.round(rect.width);
            const fh = Math.round(rect.height);
            if (this.frostCanvas.width !== fw || this.frostCanvas.height !== fh) {
                this.frostCanvas.width = fw;
                this.frostCanvas.height = fh;
                this.seedFrost();
            }
        }

        const justPaused = paused && !this.wasPaused;
        this.wasPaused = paused;
        return justPaused;
    }

    resizeField(nextCols, w, h) {
        const prevHeights = this.heights;
        const prevCols = this.cols;

        this.cols = nextCols;
        this.width = w;
        this.height = h;
        this.heights = new Float32Array(nextCols);
        this.cap = new Float32Array(nextCols);
        this.cooldown = new Float32Array(nextCols);

        for (let i = 0; i < nextCols; i += 1) {
            const t = nextCols > 1 ? i / (nextCols - 1) : 0.5;
            const x = t * w;
            // Taper gently over the rounded corners so snow curves smoothly into the border radius
            const leftTaper = this.rL > 1 ? clamp((x - this.rL * 0.15) / (this.rL * 1.1), 0.12, 1) : 1;
            const rightTaper = this.rR > 1 ? clamp((w - x - this.rR * 0.15) / (this.rR * 1.1), 0.12, 1) : 1;
            const edgeTaper = Math.min(leftTaper, rightTaper);

            // Organic uneven snowbank hills
            const wave =
                0.76 +
                0.15 * Math.sin(t * Math.PI * 3.1 + this.seed) +
                0.09 * Math.sin(t * Math.PI * 7.3 + this.seed * 1.7);

            // Sheltered targets (Dropoff) pile slightly more near the exposed left/right edges
            const shelterShape =
                this.shelter < 0.85 ? 0.62 + 0.38 * Math.pow(Math.abs(t - 0.5) * 2, 1.4) : 1;

            this.cap[i] = this.maxHeight * edgeTaper * wave * shelterShape;

            if (prevCols > 0) {
                const srcIdx = Math.min(prevCols - 1, Math.floor(t * prevCols));
                this.heights[i] = Math.min(this.cap[i], prevHeights[srcIdx]);
            } else {
                this.heights[i] = this.cap[i] * this.initialFill * (0.85 + Math.random() * 0.25);
            }
        }
    }

    seedFrost() {
        if (!this.frostCtx || !this.frostCanvas) return;
        const ctx = this.frostCtx;
        const w = this.frostCanvas.width;
        const h = this.frostCanvas.height;
        ctx.clearRect(0, 0, w, h);
        const frostBand = h * 0.44;
        const blobs = Math.round(w * 0.55);

        for (let i = 0; i < blobs; i += 1) {
            const x = Math.random() * w;
            const yFrac = Math.pow(Math.random(), 1.65);
            const y = yFrac * frostBand;
            const r = 6 + Math.random() * 14;
            const alpha = (1 - yFrac) * (0.08 + Math.random() * 0.12);
            const g = ctx.createRadialGradient(x, y, 0, x, y, r);
            g.addColorStop(0, `rgba(245, 250, 255, ${alpha})`);
            g.addColorStop(1, 'rgba(245, 250, 255, 0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            ctx.fill();
        }
        this.frostLevel = 0.85;
    }

    dustFrost(amount) {
        if (!this.frostCtx || !this.frostCanvas || this.frostCooldown > 0) return;
        const ctx = this.frostCtx;
        const w = this.frostCanvas.width;
        const h = this.frostCanvas.height;
        const frostBand = h * 0.42;
        const specks = Math.max(1, Math.round(amount * 2));

        ctx.globalCompositeOperation = 'source-over';
        for (let i = 0; i < specks; i += 1) {
            const x = Math.random() * w;
            const yFrac = Math.pow(Math.random(), 1.75);
            const y = yFrac * frostBand;
            const r = 4 + Math.random() * 9;
            const alpha = (1 - yFrac) * 0.035;
            const g = ctx.createRadialGradient(x, y, 0, x, y, r);
            g.addColorStop(0, `rgba(245, 250, 255, ${alpha})`);
            g.addColorStop(1, 'rgba(245, 250, 255, 0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            ctx.fill();
        }
        this.frostLevel = Math.min(1, this.frostLevel + 0.004 * amount);
    }

    wipeFrost(localX, localY, radius) {
        if (!this.frostCtx || !this.frostCanvas) return false;
        if (localY > this.height * 0.58) return false;
        const ctx = this.frostCtx;
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        const g = ctx.createRadialGradient(localX, localY, radius * 0.2, localX, localY, radius);
        g.addColorStop(0, 'rgba(0,0,0,0.92)');
        g.addColorStop(0.65, 'rgba(0,0,0,0.48)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(localX, localY, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        this.frostCooldown = 4.0;
        this.frostLevel = Math.max(0, this.frostLevel - 0.015);
        return true;
    }

    depositAt(worldX, amount) {
        if (!this.rect || this.cols === 0) return;
        const localX = worldX - this.rect.left;
        const idx = Math.floor((localX / this.width) * this.cols);
        if (idx < 0 || idx >= this.cols) return;

        const weights = [
            [-1, 0.25],
            [0, 0.5],
            [1, 0.25],
        ];
        for (let k = 0; k < weights.length; k += 1) {
            const c = idx + weights[k][0];
            if (c < 0 || c >= this.cols || this.cooldown[c] > 0) continue;
            const add = amount * weights[k][1] * this.shelter;
            this.heights[c] = Math.min(this.cap[c], this.heights[c] + add);
        }
    }

    stepPhysics(dt, { enabled, paused, depositMult, tiltDeg, spawnSnowball }) {
        if (!this.rect || this.cols === 0) return;
        const n = this.cols;
        const h = this.heights;

        if (this.frostCooldown > 0) {
            this.frostCooldown = Math.max(0, this.frostCooldown - dt);
        }

        // Smooth melt if snow is toggled off
        if (!enabled) {
            for (let i = 0; i < n; i += 1) {
                h[i] = Math.max(0, h[i] - dt * 11);
            }
            if (this.frostCtx && this.frostCanvas && this.frostLevel > 0) {
                this.frostCtx.save();
                this.frostCtx.globalCompositeOperation = 'destination-out';
                this.frostCtx.fillStyle = 'rgba(0,0,0,0.12)';
                this.frostCtx.fillRect(0, 0, this.frostCanvas.width, this.frostCanvas.height);
                this.frostCtx.restore();
                this.frostLevel = Math.max(0, this.frostLevel - dt * 1.4);
            }
            return;
        }

        // Cooldown decay & gentle ambient regrowth on cleared spots
        for (let i = 0; i < n; i += 1) {
            if (this.cooldown[i] > 0) {
                this.cooldown[i] = Math.max(0, this.cooldown[i] - dt);
            } else if (!paused && h[i] < this.cap[i]) {
                const ambient = 0.24 * depositMult * this.shelter * dt;
                h[i] = Math.min(this.cap[i], h[i] + ambient);
            }
        }

        if (this.hasFrost && !paused && this.frostCooldown <= 0 && Math.random() < 0.35 * depositMult) {
            this.dustFrost(depositMult);
        }

        // Angle-of-repose relaxation so piles settle realistically
        const maxSlope = 1.45;
        for (let i = 0; i < n - 1; i += 1) {
            const diff = h[i] - h[i + 1];
            if (Math.abs(diff) > maxSlope) {
                const transfer = (Math.abs(diff) - maxSlope) * 0.22;
                if (diff > 0) {
                    h[i] -= transfer;
                    h[i + 1] = Math.min(this.cap[i + 1] * 1.15, h[i + 1] + transfer);
                } else {
                    h[i + 1] -= transfer;
                    h[i] = Math.min(this.cap[i] * 1.15, h[i] + transfer);
                }
            }
        }

        // Accelerometer / tilt-driven avalanche sliding
        const absTilt = Math.abs(tiltDeg);
        if (absTilt > 10) {
            const dir = tiltDeg > 0 ? 1 : -1;
            const strength = clamp((absTilt - 10) / 35, 0, 1);
            const flow = 0.08 + strength * 0.34;
            let edgeSpill = 0;

            if (dir > 0) {
                for (let i = n - 1; i >= 0; i -= 1) {
                    if (h[i] <= ISLAND_MIN_H) continue;
                    const move = h[i] * flow * Math.min(1, dt * 16);
                    h[i] -= move;
                    if (i === n - 1) {
                        edgeSpill += move;
                    } else {
                        h[i + 1] += move * 0.94;
                        if (h[i + 1] > this.cap[i + 1] * 1.25) {
                            const overflow = h[i + 1] - this.cap[i + 1] * 1.25;
                            h[i + 1] -= overflow;
                            if (Math.random() < 0.28) {
                                const px = this.rect.left + ((i + 1) / (n - 1)) * this.width;
                                const py = this.rect.top + topEdgeOffset(((i + 1) / (n - 1)) * this.width, this.width, this.rL, this.rR) - h[i + 1];
                                spawnSnowball(px, py, dir * (1.2 + strength * 2.4), -0.4 - Math.random() * 0.9, 2.1 + Math.random() * 1.9, this.id);
                            }
                        }
                    }
                }
            } else {
                for (let i = 0; i < n; i += 1) {
                    if (h[i] <= ISLAND_MIN_H) continue;
                    const move = h[i] * flow * Math.min(1, dt * 16);
                    h[i] -= move;
                    if (i === 0) {
                        edgeSpill += move;
                    } else {
                        h[i - 1] += move * 0.94;
                        if (h[i - 1] > this.cap[i - 1] * 1.25) {
                            const overflow = h[i - 1] - this.cap[i - 1] * 1.25;
                            h[i - 1] -= overflow;
                            if (Math.random() < 0.28) {
                                const px = this.rect.left + ((i - 1) / (n - 1)) * this.width;
                                const py = this.rect.top + topEdgeOffset(((i - 1) / (n - 1)) * this.width, this.width, this.rL, this.rR) - h[i - 1];
                                spawnSnowball(px, py, dir * (1.2 + strength * 2.4), -0.4 - Math.random() * 0.9, 2.1 + Math.random() * 1.9, this.id);
                            }
                        }
                    }
                }
            }

            if (edgeSpill > 0.14) {
                const spillCount = Math.min(4, Math.ceil(edgeSpill * 2.2));
                const edgeX = dir > 0 ? this.rect.right - 4 : this.rect.left + 4;
                const edgeY = this.rect.top + (dir > 0 ? this.rR * 0.4 : this.rL * 0.4);
                for (let s = 0; s < spillCount; s += 1) {
                    spawnSnowball(
                        edgeX + (Math.random() - 0.5) * 6,
                        edgeY + (Math.random() - 0.5) * 4,
                        dir * (1.6 + strength * 3.4 + Math.random() * 1.2),
                        -0.6 - Math.random() * 1.4,
                        2.3 + Math.random() * 2.2,
                        this.id
                    );
                }
            }

            if (this.hasFrost && absTilt > 20 && this.frostCtx && this.frostCanvas && this.frostLevel > 0.05) {
                this.frostCtx.save();
                this.frostCtx.globalCompositeOperation = 'destination-out';
                this.frostCtx.fillStyle = `rgba(0,0,0,${0.015 + strength * 0.03})`;
                this.frostCtx.fillRect(0, 0, this.frostCanvas.width, this.frostCanvas.height);
                this.frostCtx.restore();
                this.frostLevel = Math.max(0, this.frostLevel - dt * 0.25 * strength);
            }
        }
    }

    plow(worldX, worldY, vx, vy, spawnSnowball) {
        if (!this.rect || this.cols === 0 || this.hidden) return;
        const r = this.rect;
        const localX = worldX - r.left;
        const localY = worldY - r.top;

        const speed = Math.hypot(vx, vy);
        const radius = 20 + Math.min(24, speed * 0.65);

        // Check top snowbank interaction zone
        const inTopBand =
            localX >= -radius * 0.5 &&
            localX <= this.width + radius * 0.5 &&
            localY >= -this.maxHeight - 20 &&
            localY <= (this.hasFrost ? this.height * 0.55 : 26);

        if (!inTopBand) return;

        let removedMass = 0;
        const dirX = Math.abs(vx) > 0.4 ? Math.sign(vx) : Math.random() < 0.5 ? 1 : -1;
        const leadColOffset = Math.round((dirX * radius * 0.6) / CELL_PX);

        if (localY <= 28) {
            const startCol = clamp(Math.floor((localX - radius) / CELL_PX), 0, this.cols - 1);
            const endCol = clamp(Math.ceil((localX + radius) / CELL_PX), 0, this.cols - 1);

            for (let i = startCol; i <= endCol; i += 1) {
                const cellX = (i / Math.max(1, this.cols - 1)) * this.width;
                const dist = Math.abs(cellX - localX);
                if (dist > radius) continue;

                const falloff = Math.cos((dist / radius) * (Math.PI * 0.5));
                const power = clamp(0.45 + speed * 0.025, 0.45, 0.96);
                const cut = this.heights[i] * falloff * power;
                if (cut > 0.05) {
                    this.heights[i] = Math.max(0, this.heights[i] - cut);
                    if (this.heights[i] < ISLAND_MIN_H) this.heights[i] = 0;
                    removedMass += cut;
                    this.cooldown[i] = 4.2;

                    // Push a subtle berm slightly ahead of the cursor
                    const bermIdx = i + leadColOffset;
                    if (bermIdx >= 0 && bermIdx < this.cols && Math.abs(vx) > 1.2) {
                        this.heights[bermIdx] = Math.min(
                            this.cap[bermIdx] * 1.22,
                            this.heights[bermIdx] + cut * 0.16
                        );
                    }
                }
            }
        }

        // Wipe frosted-glass dusting on Ready to travel card
        let wipedFrost = false;
        if (this.hasFrost && localX >= 0 && localX <= this.width && localY >= 0 && localY <= this.height * 0.58) {
            wipedFrost = this.wipeFrost(localX, localY, radius * 0.95);
        }

        if (removedMass > 0.65 || (wipedFrost && speed > 2 && this.frostLevel > 0.08)) {
            const count = clamp(Math.floor(removedMass * 0.45) + (wipedFrost ? 1 : 0), 1, 6);
            const clampedX = clamp(localX, 0, this.width);
            const surfaceY = r.top + topEdgeOffset(clampedX, this.width, this.rL, this.rR);

            for (let k = 0; k < count; k += 1) {
                const svx = clamp(vx * 0.24, -4.5, 4.5) + (Math.random() - 0.5) * 2.2;
                const svy = -1.0 - Math.random() * 2.2 + clamp(vy * 0.12, -1.5, 1.5);
                const sRadius = 2.0 + Math.random() * 2.4;
                spawnSnowball(
                    worldX + (Math.random() - 0.5) * 14,
                    Math.min(worldY, surfaceY + 4) - Math.random() * 5,
                    svx,
                    svy,
                    sRadius,
                    this.id
                );
            }
        }
    }

    shakeOff(intensity, dir, spawnSnowball) {
        if (!this.rect || this.cols === 0) return;
        const r = this.rect;
        let spawned = 0;

        for (let i = 0; i < this.cols; i += 1) {
            if (this.heights[i] <= ISLAND_MIN_H) continue;
            const drop = this.heights[i] * intensity;
            this.heights[i] = Math.max(0, this.heights[i] - drop);
            if (this.heights[i] < ISLAND_MIN_H) this.heights[i] = 0;
            this.cooldown[i] = Math.max(this.cooldown[i], 3.2);

            if (drop > 0.9 && spawned < 26 && Math.random() < 0.35) {
                const lx = (i / Math.max(1, this.cols - 1)) * this.width;
                const ly = topEdgeOffset(lx, this.width, this.rL, this.rR);
                spawnSnowball(
                    r.left + lx,
                    r.top + ly - this.heights[i] * 0.5,
                    dir * (1.2 + Math.random() * 2.6) + (Math.random() - 0.5) * 1.8,
                    -0.8 - Math.random() * 2.0,
                    2.1 + Math.random() * 2.2,
                    this.id
                );
                spawned += 1;
            }
        }

        if (this.hasFrost && this.frostCtx && this.frostCanvas) {
            this.frostCtx.save();
            this.frostCtx.globalCompositeOperation = 'destination-out';
            this.frostCtx.fillStyle = `rgba(0,0,0,${clamp(intensity * 0.85, 0.25, 0.85)})`;
            this.frostCtx.fillRect(0, 0, this.frostCanvas.width, this.frostCanvas.height);
            this.frostCtx.restore();
            this.frostLevel = Math.max(0, this.frostLevel * (1 - intensity * 0.8));
            this.frostCooldown = 3.5;
        }
    }

    render(ctx, viewW, viewH, tick) {
        if (!this.rect || this.cols < 2 || this.hidden) return;
        const r = this.rect;
        if (r.bottom < -30 || r.top > viewH + 30 || r.right < -30 || r.left > viewW + 30) return;

        // 1. Render rounded-clipped surface frost on .travel-card
        if (this.hasFrost && this.frostCanvas && this.frostLevel > 0.01) {
            ctx.save();
            drawRoundedRectPath(ctx, r.left, r.top, r.width, r.height, Math.max(this.rL, this.rR));
            ctx.clip();
            ctx.drawImage(this.frostCanvas, r.left, r.top, r.width, r.height);
            ctx.restore();
        }

        // 2. Render snowbank strictly as contiguous islands (h > ISLAND_MIN_H) following the rounded top edge
        const n = this.cols;
        const h = this.heights;
        let i = 0;

        while (i < n) {
            while (i < n && h[i] <= ISLAND_MIN_H) i += 1;
            if (i >= n) break;
            const start = i;
            while (i < n && h[i] > ISLAND_MIN_H) i += 1;
            const end = i - 1;
            if (end - start < 1) continue;

            const xAt = (idx) => (idx / (n - 1)) * this.width;
            const baseAt = (lx) => r.top + topEdgeOffset(lx, this.width, this.rL, this.rR);

            // Extend island edges by half a cell so endpoints taper smoothly to h = 0 on the rounded border
            const leftPadIdx = Math.max(0, start - 1);
            const rightPadIdx = Math.min(n - 1, end + 1);
            const lxStart = xAt(leftPadIdx);
            const lxEnd = xAt(rightPadIdx);

            const topPts = [{ x: r.left + lxStart, y: baseAt(lxStart) }];
            const botPts = [{ x: r.left + lxStart, y: baseAt(lxStart) }];
            let peakH = 0;

            for (let c = start; c <= end; c += 1) {
                const lx = xAt(c);
                const by = baseAt(lx);
                const ch = h[c];
                if (ch > peakH) peakH = ch;

                // Softly taper the very first and last cell of an island into the rounded edge
                const edgeScale = c === start || c === end ? 0.65 : 1;
                const effH = ch * edgeScale;
                const ov = Math.min(this.overhangMax, effH * 0.34);

                topPts.push({ x: r.left + lx, y: by - effH });
                botPts.push({ x: r.left + lx, y: by + ov });
            }

            topPts.push({ x: r.left + lxEnd, y: baseAt(lxEnd) });
            botPts.push({ x: r.left + lxEnd, y: baseAt(lxEnd) });

            const traceSmooth = (pts, reverse = false) => {
                if (!reverse) {
                    ctx.moveTo(pts[0].x, pts[0].y);
                    for (let p = 1; p < pts.length - 1; p += 1) {
                        const mx = (pts[p].x + pts[p + 1].x) * 0.5;
                        const my = (pts[p].y + pts[p + 1].y) * 0.5;
                        ctx.quadraticCurveTo(pts[p].x, pts[p].y, mx, my);
                    }
                    const last = pts[pts.length - 1];
                    ctx.lineTo(last.x, last.y);
                } else {
                    for (let p = pts.length - 2; p > 0; p -= 1) {
                        const mx = (pts[p].x + pts[p - 1].x) * 0.5;
                        const my = (pts[p].y + pts[p - 1].y) * 0.5;
                        ctx.quadraticCurveTo(pts[p].x, pts[p].y, mx, my);
                    }
                    ctx.lineTo(pts[0].x, pts[0].y);
                }
            };

            // Pass A: Soft cool-ice underside shadow lip (strictly inside this island)
            ctx.save();
            ctx.beginPath();
            traceSmooth(topPts, false);
            traceSmooth(botPts, true);
            ctx.closePath();

            const grad = ctx.createLinearGradient(0, r.top - peakH, 0, r.top + this.overhangMax + 2);
            grad.addColorStop(0, '#ffffff');
            grad.addColorStop(0.65, '#f2f7ff');
            grad.addColorStop(1, '#d3e6ff');

            ctx.shadowColor = 'rgba(130, 175, 225, 0.42)';
            ctx.shadowBlur = 4;
            ctx.shadowOffsetY = 1.5;
            ctx.fillStyle = grad;
            ctx.fill();
            ctx.restore();

            // Pass B: Crisp bright specular rim only along the raised snow crest
            ctx.save();
            ctx.beginPath();
            traceSmooth(topPts, false);
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
            ctx.lineWidth = 1;
            ctx.lineCap = 'round';
            ctx.stroke();
            ctx.restore();

            // Pass C: Subtle sparkling snow-crystal glints inside thicker cells
            for (let c = start + 1; c < end; c += 5) {
                if (h[c] < 3.2) continue;
                const twinkle = Math.sin(tick * 0.045 + c * 1.7 + this.seed);
                if (twinkle < 0.72) continue;
                const lx = xAt(c);
                const gy = baseAt(lx) - h[c] * 0.48;
                ctx.fillStyle = `rgba(255, 255, 255, ${(twinkle - 0.72) * 3.1})`;
                ctx.beginPath();
                ctx.arc(r.left + lx, gy, 1.15, 0, Math.PI * 2);
                ctx.fill();
            }
        }
    }
}

const SnowfallOverlay = ({
    pickupRef,
    dropoffRef,
    travelCardRef,
    pickupSuggestionsOpen,
    dropoffSuggestionsOpen,
}) => {
    const canvasRef = useRef(null);
    const controlsRef = useRef(null);

    const [isActive, setIsActive] = useState(() => Date.now() < SNOW_END_TIME);
    const [enabled, setEnabled] = useState(() => {
        if (typeof window === 'undefined' || !window.matchMedia) return true;
        return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    });
    const [level, setLevel] = useState('medium');
    const [tiltEnabled, setTiltEnabled] = useState(true);
    const [popoverOpen, setPopoverOpen] = useState(false);
    const [manualTilt, setManualTilt] = useState(0);
    const [holdAngle, setHoldAngle] = useState(false);
    const [sensorActive, setSensorActive] = useState(false);
    const [needsIosPerm, setNeedsIosPerm] = useState(false);

    // Live refs read by the animation loop without resetting snowbanks
    const enabledRef = useRef(enabled);
    const levelRef = useRef(level);
    const tiltEnabledRef = useRef(tiltEnabled);
    const manualTiltRef = useRef(manualTilt);
    const springTiltRef = useRef(0);
    const draggingSliderRef = useRef(false);
    const holdAngleRef = useRef(holdAngle);
    const sensorTiltRef = useRef(0);
    const pickupSugOpenRef = useRef(pickupSuggestionsOpen);
    const dropoffSugOpenRef = useRef(dropoffSuggestionsOpen);
    const shakeQueueRef = useRef(0);

    enabledRef.current = enabled;
    levelRef.current = level;
    tiltEnabledRef.current = tiltEnabled;
    manualTiltRef.current = manualTilt;
    holdAngleRef.current = holdAngle;
    pickupSugOpenRef.current = pickupSuggestionsOpen;
    dropoffSugOpenRef.current = dropoffSuggestionsOpen;

    // Live Jan 2, 2027 (IST) cutoff timer
    useEffect(() => {
        if (!isActive) return undefined;
        let timer = null;

        const scheduleCutoff = () => {
            const remaining = SNOW_END_TIME - Date.now();
            if (remaining <= 0) {
                setIsActive(false);
                return;
            }
            timer = window.setTimeout(scheduleCutoff, Math.min(remaining, 2147483647));
        };

        scheduleCutoff();
        return () => window.clearTimeout(timer);
    }, [isActive]);

    // Close Tilt popover on outside click or Escape
    useEffect(() => {
        if (!popoverOpen) return undefined;
        const onDown = (e) => {
            if (controlsRef.current && !controlsRef.current.contains(e.target)) {
                setPopoverOpen(false);
            }
        };
        const onKey = (e) => {
            if (e.key === 'Escape') setPopoverOpen(false);
        };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [popoverOpen]);

    // Accelerometer & Device Orientation binding (active by default)
    const bindMotionSensors = () => {
        let lastShakeAt = 0;

        const onOrientation = (e) => {
            if (!tiltEnabledRef.current) return;
            const gamma = typeof e.gamma === 'number' ? e.gamma : null;
            const beta = typeof e.beta === 'number' ? e.beta : null;
            if (gamma === null && beta === null) return;

            const angle =
                (window.screen && window.screen.orientation && window.screen.orientation.angle) ||
                window.orientation ||
                0;
            let rawTilt = gamma || 0;
            if (angle === 90 && beta !== null) rawTilt = beta;
            else if (angle === -90 || angle === 270) rawTilt = -(beta || 0);

            const clamped = clamp(rawTilt, -45, 45);
            sensorTiltRef.current = sensorTiltRef.current * 0.78 + clamped * 0.22;
            setSensorActive(true);
        };

        const onMotion = (e) => {
            if (!tiltEnabledRef.current || !enabledRef.current) return;
            const acc = e.acceleration || e.accelerationIncludingGravity;
            if (!acc) return;
            const ax = acc.x || 0;
            const ay = acc.y || 0;
            const az = acc.z || 0;
            const mag = Math.hypot(ax, ay, az);
            const threshold = e.acceleration ? 14 : 23;
            const now = performance.now();
            if (mag > threshold && now - lastShakeAt > 650) {
                lastShakeAt = now;
                shakeQueueRef.current = ax >= 0 ? 1 : -1;
            }
        };

        window.addEventListener('deviceorientation', onOrientation, { passive: true });
        window.addEventListener('devicemotion', onMotion, { passive: true });

        return () => {
            window.removeEventListener('deviceorientation', onOrientation);
            window.removeEventListener('devicemotion', onMotion);
        };
    };

    const requestIosMotionPermission = async () => {
        try {
            let granted = true;
            if (
                typeof window.DeviceOrientationEvent !== 'undefined' &&
                typeof window.DeviceOrientationEvent.requestPermission === 'function'
            ) {
                const res = await window.DeviceOrientationEvent.requestPermission();
                granted = res === 'granted';
            }
            if (
                granted &&
                typeof window.DeviceMotionEvent !== 'undefined' &&
                typeof window.DeviceMotionEvent.requestPermission === 'function'
            ) {
                await window.DeviceMotionEvent.requestPermission();
            }
            if (granted) {
                setNeedsIosPerm(false);
                setSensorActive(true);
                return true;
            }
        } catch (err) {
            warn('tilt permission request declined or unavailable:', err);
        }
        return false;
    };

    useEffect(() => {
        if (!isActive || !tiltEnabled) {
            sensorTiltRef.current = 0;
            return undefined;
        }

        const requiresPerm =
            typeof window.DeviceOrientationEvent !== 'undefined' &&
            typeof window.DeviceOrientationEvent.requestPermission === 'function';

        let unbind = null;

        if (!requiresPerm) {
            unbind = bindMotionSensors();
            return () => {
                if (unbind) unbind();
            };
        }

        setNeedsIosPerm(true);
        const onFirstGesture = async () => {
            const ok = await requestIosMotionPermission();
            if (ok && !unbind) {
                unbind = bindMotionSensors();
            }
        };

        window.addEventListener('pointerdown', onFirstGesture, { once: true, passive: true });
        return () => {
            window.removeEventListener('pointerdown', onFirstGesture);
            if (unbind) unbind();
        };
    }, [isActive, tiltEnabled]);

    // Main snow, heightfield accumulation, hover plowing, and 3D snowball physics loop
    useEffect(() => {
        if (!isActive) return undefined;
        const canvas = canvasRef.current;
        if (!canvas) return undefined;
        const ctx = canvas.getContext('2d');
        if (!ctx) return undefined;

        let width = window.innerWidth;
        let height = window.innerHeight;
        let dpr = Math.min(window.devicePixelRatio || 1, 2);
        let rafId = null;

        const resize = () => {
            width = window.innerWidth;
            height = window.innerHeight;
            dpr = Math.min(window.devicePixelRatio || 1, 2);
            canvas.width = Math.floor(width * dpr);
            canvas.height = Math.floor(height * dpr);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        };

        resize();
        window.addEventListener('resize', resize);

        const targets = [
            new SnowTarget({
                id: 'pickup',
                getEl: () => pickupRef.current,
                maxHeight: 11.5,
                shelter: 1.0,
                overhangMax: 4.5,
                hasFrost: false,
                initialFill: 0.72,
            }),
            new SnowTarget({
                id: 'dropoff',
                getEl: () => dropoffRef.current,
                maxHeight: 7.0,
                shelter: 0.62,
                overhangMax: 2.8,
                hasFrost: false,
                initialFill: 0.64,
            }),
            new SnowTarget({
                id: 'travel',
                getEl: () => travelCardRef.current,
                maxHeight: 13.5,
                shelter: 1.0,
                overhangMax: 4.0,
                hasFrost: true,
                initialFill: 0.74,
            }),
        ];

        const snowballs = [];
        const spawnSnowball = (x, y, vx, vy, r, sourceId) => {
            if (snowballs.length >= MAX_SNOWBALLS) snowballs.shift();
            snowballs.push({
                x,
                y,
                vx,
                vy,
                r,
                rot: Math.random() * Math.PI * 2,
                vrot: (Math.random() - 0.5) * 0.28,
                alpha: 0.96,
                bounces: 0,
                sourceId,
                wobble: 0.88 + Math.random() * 0.22,
            });
        };

        const makeFlake = (randomY = true) => {
            const preset = SNOW_PRESETS[levelRef.current];
            const roll = Math.random();
            const layer = roll < 0.5 ? 0 : roll < 0.85 ? 1 : 2;
            const radius =
                layer === 0
                    ? 0.8 + Math.random() * 1.1
                    : layer === 1
                        ? 1.5 + Math.random() * 1.4
                        : 2.5 + Math.random() * 1.8;
            const baseSpeed =
                layer === 0
                    ? 0.35 + Math.random() * 0.45
                    : layer === 1
                        ? 0.75 + Math.random() * 0.65
                        : 1.35 + Math.random() * 0.9;
            const opacity =
                layer === 0
                    ? 0.24 + Math.random() * 0.24
                    : layer === 1
                        ? 0.48 + Math.random() * 0.28
                        : 0.72 + Math.random() * 0.25;

            return {
                x: Math.random() * width,
                y: randomY ? Math.random() * height : -10 - Math.random() * 40,
                radius,
                baseSpeed,
                speedY: baseSpeed * preset.speedMult,
                drift: (Math.random() - 0.5) * (layer === 2 ? 0.55 : 0.3),
                swayAmp: 0.28 + Math.random() * (layer === 2 ? 0.85 : 0.48),
                swayFreq: 0.008 + Math.random() * 0.015,
                phase: Math.random() * Math.PI * 2,
                opacity,
                layer,
            };
        };

        const flakes = Array.from(
            { length: SNOW_PRESETS[levelRef.current].count },
            () => makeFlake(true)
        );

        let lastPtrX = null;
        let lastPtrY = null;
        let ptrVx = 0;
        let ptrVy = 0;

        const onPointerMove = (e) => {
            if (!enabledRef.current) return;
            const x = e.clientX;
            const y = e.clientY;
            if (lastPtrX !== null) {
                ptrVx = ptrVx * 0.4 + (x - lastPtrX) * 0.6;
                ptrVy = ptrVy * 0.4 + (y - lastPtrY) * 0.6;
            }
            lastPtrX = x;
            lastPtrY = y;

            for (let t = 0; t < targets.length; t += 1) {
                targets[t].plow(x, y, ptrVx, ptrVy, spawnSnowball);
            }
        };

        const onPointerLeave = () => {
            lastPtrX = null;
            lastPtrY = null;
            ptrVx = 0;
            ptrVy = 0;
        };

        window.addEventListener('pointermove', onPointerMove, { passive: true });
        window.addEventListener('pointerleave', onPointerLeave);

        let tick = 0;
        let lastTime = performance.now();

        const render = (now) => {
            const dt = Math.min(0.05, Math.max(0.004, (now - lastTime) / 1000));
            lastTime = now;
            tick += 1;

            const isEnabled = enabledRef.current;
            const preset = SNOW_PRESETS[levelRef.current];

            // Adjust flake pool smoothly when intensity changes
            if (flakes.length < preset.count) {
                const toAdd = Math.min(8, preset.count - flakes.length);
                for (let k = 0; k < toAdd; k += 1) flakes.push(makeFlake(false));
            } else if (flakes.length > preset.count) {
                flakes.length = Math.max(preset.count, flakes.length - 8);
            }

            // Compute active tilt angle (manual slider overrides sensor; springs back when released)
            if (!draggingSliderRef.current && !holdAngleRef.current) {
                springTiltRef.current *= Math.pow(0.04, dt);
                if (Math.abs(springTiltRef.current) < 0.15) springTiltRef.current = 0;
            } else {
                springTiltRef.current = manualTiltRef.current;
            }

            const manualActive =
                draggingSliderRef.current || holdAngleRef.current || Math.abs(springTiltRef.current) > 0.2;
            const effectiveTiltDeg = tiltEnabledRef.current
                ? manualActive
                    ? springTiltRef.current
                    : sensorTiltRef.current
                : 0;
            const tiltRad = (effectiveTiltDeg * Math.PI) / 180;
            const tiltWind = Math.sin(tiltRad) * 3.4;

            // Sync DOM rects & input focus/suggestions state
            const activeEl = document.activeElement;
            const pickupFocused =
                Boolean(pickupRef.current && activeEl && pickupRef.current.contains(activeEl));
            const dropoffFocused =
                Boolean(dropoffRef.current && activeEl && dropoffRef.current.contains(activeEl));

            const shakeDir = shakeQueueRef.current;
            shakeQueueRef.current = 0;

            for (let t = 0; t < targets.length; t += 1) {
                const tgt = targets[t];
                const paused =
                    (tgt.id === 'pickup' && (pickupFocused || pickupSugOpenRef.current)) ||
                    (tgt.id === 'dropoff' && (dropoffFocused || dropoffSugOpenRef.current || pickupSugOpenRef.current));
                const hideOverlay =
                    (tgt.id === 'dropoff' && pickupSugOpenRef.current) ||
                    (tgt.id === 'pickup' && pickupSugOpenRef.current);

                const justPaused = tgt.sync(paused, hideOverlay);
                if (justPaused && isEnabled) {
                    tgt.shakeOff(0.55, Math.random() < 0.5 ? 1 : -1, spawnSnowball);
                }
                if (shakeDir !== 0 && isEnabled) {
                    tgt.shakeOff(0.62, shakeDir, spawnSnowball);
                }

                tgt.stepPhysics(dt, {
                    enabled: isEnabled,
                    paused,
                    depositMult: preset.depositMult,
                    tiltDeg: effectiveTiltDeg,
                    spawnSnowball,
                });
            }

            ctx.clearRect(0, 0, width, height);

            // 1. Falling 3-layer snowflakes with physical collision onto targets
            if (isEnabled) {
                const breeze = Math.sin(tick * 0.003) * 0.25;
                for (let i = 0; i < flakes.length; i += 1) {
                    const f = flakes[i];
                    const stepY = f.baseSpeed * preset.speedMult * (dt * 60);
                    const stepX =
                        (f.drift + breeze + tiltWind * (0.45 + f.layer * 0.25) +
                            Math.sin(tick * f.swayFreq + f.phase) * f.swayAmp) *
                        (dt * 60);

                    f.y += stepY;
                    f.x += stepX;

                    // Mid & foreground flakes collide with target top edges and deposit real mass
                    let landed = false;
                    if (f.layer >= 1) {
                        for (let t = 0; t < targets.length; t += 1) {
                            const tgt = targets[t];
                            if (!tgt.rect || tgt.hidden || tgt.wasPaused) continue;
                            const r = tgt.rect;
                            if (f.x >= r.left && f.x <= r.right && f.y >= r.top - 10 && f.y <= r.top + 8) {
                                tgt.depositAt(f.x, (0.35 + f.radius * 0.22) * preset.depositMult);
                                landed = true;
                                break;
                            }
                        }
                    }

                    if (landed || f.y > height + f.radius * 2) {
                        flakes[i] = makeFlake(false);
                        continue;
                    }
                    if (f.x > width + f.radius * 2) f.x = -f.radius * 2;
                    if (f.x < -f.radius * 2) f.x = width + f.radius * 2;

                    ctx.beginPath();
                    if (f.layer === 2) {
                        const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.radius * 1.4);
                        grad.addColorStop(0, `rgba(255, 255, 255, ${f.opacity})`);
                        grad.addColorStop(0.65, `rgba(255, 255, 255, ${f.opacity * 0.55})`);
                        grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
                        ctx.fillStyle = grad;
                        ctx.arc(f.x, f.y, f.radius * 1.4, 0, Math.PI * 2);
                    } else {
                        ctx.fillStyle = `rgba(255, 255, 255, ${f.opacity})`;
                        ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
                    }
                    ctx.fill();
                }
            }

            // 2. Render accumulated snowbanks & glass frost
            for (let t = 0; t < targets.length; t += 1) {
                targets[t].render(ctx, width, height, tick);
            }

            // 3. Update & render 3D tumbling small snowballs with surface bounce
            const gravityX = Math.sin(tiltRad) * 0.22 * (dt * 60);
            const gravityY = 0.28 * (dt * 60);

            for (let i = snowballs.length - 1; i >= 0; i -= 1) {
                const b = snowballs[i];
                b.vx += gravityX;
                b.vy += gravityY;
                b.vx *= Math.pow(0.992, dt * 60);
                b.x += b.vx * (dt * 60);
                b.y += b.vy * (dt * 60);
                b.rot += b.vrot * (dt * 60);
                b.alpha -= 0.0085 * (dt * 60);

                // Bounce off lower surfaces (e.g. Pickup snowball bouncing onto Dropoff)
                if (b.vy > 0 && b.bounces < 2) {
                    for (let t = 0; t < targets.length; t += 1) {
                        const tgt = targets[t];
                        if (tgt.id === b.sourceId || !tgt.rect || tgt.hidden) continue;
                        const r = tgt.rect;
                        if (b.x >= r.left + 4 && b.x <= r.right - 4 && b.y + b.r >= r.top && b.y - b.r <= r.top + 10) {
                            b.y = r.top - b.r;
                            b.vy = -b.vy * 0.36;
                            b.vx *= 0.76;
                            b.bounces += 1;
                            if (!tgt.wasPaused) tgt.depositAt(b.x, b.r * 0.22);
                            break;
                        }
                    }
                }

                if (b.alpha <= 0.02 || b.y > height + 24 || b.x < -30 || b.x > width + 30) {
                    snowballs.splice(i, 1);
                    continue;
                }

                ctx.save();
                ctx.globalAlpha = clamp(b.alpha, 0, 1);
                ctx.translate(b.x, b.y);
                ctx.rotate(b.rot);

                const rx = b.r;
                const ry = b.r * b.wobble;
                const g = ctx.createRadialGradient(-rx * 0.3, -ry * 0.32, rx * 0.12, 0, 0, rx * 1.05);
                g.addColorStop(0, '#ffffff');
                g.addColorStop(0.58, '#e8f2ff');
                g.addColorStop(1, '#a9c5e6');

                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
                ctx.fill();
                ctx.restore();
            }

            rafId = window.requestAnimationFrame(render);
        };

        rafId = window.requestAnimationFrame(render);

        return () => {
            window.removeEventListener('resize', resize);
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerleave', onPointerLeave);
            if (rafId) window.cancelAnimationFrame(rafId);
        };
    }, [isActive, pickupRef, dropoffRef, travelCardRef]);

    if (!isActive) return null;

    const cycleLevel = () => {
        const nextIdx = (SNOW_LEVELS.indexOf(level) + 1) % SNOW_LEVELS.length;
        setLevel(SNOW_LEVELS[nextIdx]);
        if (!enabled) setEnabled(true);
    };

    const handleTiltButtonClick = async () => {
        if (needsIosPerm) {
            await requestIosMotionPermission();
        }
        setPopoverOpen((prev) => !prev);
    };

    const handleSliderChange = (e) => {
        const val = Number(e.target.value);
        draggingSliderRef.current = true;
        springTiltRef.current = val;
        setManualTilt(val);
        if (!tiltEnabled) setTiltEnabled(true);
    };

    const handleSliderRelease = () => {
        draggingSliderRef.current = false;
        if (!holdAngleRef.current) {
            setManualTilt(0);
        }
    };

    const triggerShake = () => {
        if (!enabled) setEnabled(true);
        shakeQueueRef.current = Math.random() < 0.5 ? 1 : -1;
    };

    return (
        <>
            <canvas
                ref={canvasRef}
                aria-hidden="true"
                style={{
                    position: 'fixed',
                    inset: 0,
                    width: '100vw',
                    height: '100vh',
                    pointerEvents: 'none',
                    zIndex: 9998,
                }}
            />

            <div
                ref={controlsRef}
                style={{
                    position: 'fixed',
                    right: '20px',
                    bottom: '20px',
                    zIndex: 9999,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-end',
                    gap: '10px',
                }}
            >
                {popoverOpen && (
                    <div
                        role="dialog"
                        aria-label="Tilt and shake snow controls"
                        style={{
                            width: '238px',
                            padding: '12px 14px',
                            borderRadius: '16px',
                            background: 'rgba(16, 16, 16, 0.92)',
                            backdropFilter: 'blur(14px)',
                            WebkitBackdropFilter: 'blur(14px)',
                            border: '1px solid rgba(255, 255, 255, 0.16)',
                            color: '#ffffff',
                            boxShadow: '0 14px 32px rgba(0, 0, 0, 0.55)',
                            fontSize: '12px',
                        }}
                    >
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                marginBottom: '10px',
                            }}
                        >
                            <span style={{ fontWeight: 600, fontSize: '13px' }}>
                                Device Tilt
                            </span>
                            <button
                                type="button"
                                onClick={() => setTiltEnabled((v) => !v)}
                                style={{
                                    background: tiltEnabled ? '#ffffff' : 'rgba(255,255,255,0.14)',
                                    color: tiltEnabled ? '#000000' : '#ffffff',
                                    border: 'none',
                                    borderRadius: '999px',
                                    padding: '3px 9px',
                                    fontSize: '11px',
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                }}
                            >
                                {tiltEnabled ? 'Active' : 'Paused'}
                            </button>
                        </div>

                        <div
                            style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                color: 'rgba(255,255,255,0.68)',
                                marginBottom: '4px',
                            }}
                        >
                            <span>Test angle</span>
                            <span style={{ color: '#ffffff', fontVariantNumeric: 'tabular-nums' }}>
                                {manualTilt > 0 ? `+${manualTilt}°` : `${manualTilt}°`}
                            </span>
                        </div>

                        <input
                            type="range"
                            min="-45"
                            max="45"
                            step="1"
                            value={manualTilt}
                            onChange={handleSliderChange}
                            onPointerUp={handleSliderRelease}
                            onMouseUp={handleSliderRelease}
                            onTouchEnd={handleSliderRelease}
                            aria-label="Simulate device tilt angle"
                            style={{
                                width: '100%',
                                accentColor: '#ffffff',
                                cursor: 'pointer',
                                marginBottom: '10px',
                            }}
                        />

                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: '8px',
                            }}
                        >
                            <label
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '6px',
                                    color: 'rgba(255,255,255,0.78)',
                                    cursor: 'pointer',
                                    userSelect: 'none',
                                }}
                            >
                                <input
                                    type="checkbox"
                                    checked={holdAngle}
                                    onChange={(e) => {
                                        const checked = e.target.checked;
                                        setHoldAngle(checked);
                                        if (!checked) setManualTilt(0);
                                    }}
                                    style={{ accentColor: '#ffffff', cursor: 'pointer' }}
                                />
                                Hold angle
                            </label>

                            <button
                                type="button"
                                onClick={triggerShake}
                                style={{
                                    background: 'rgba(255,255,255,0.14)',
                                    border: '1px solid rgba(255,255,255,0.16)',
                                    borderRadius: '999px',
                                    color: '#ffffff',
                                    padding: '4px 10px',
                                    fontSize: '11px',
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                }}
                            >
                                Shake
                            </button>
                        </div>

                        {sensorActive && (
                            <div
                                style={{
                                    marginTop: '8px',
                                    fontSize: '11px',
                                    color: 'rgba(255,255,255,0.55)',
                                }}
                            >
                                Motion sensor connected
                            </div>
                        )}
                    </div>
                )}

                <div
                    style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '6px 10px',
                        borderRadius: '999px',
                        background: 'rgba(18, 18, 18, 0.84)',
                        backdropFilter: 'blur(10px)',
                        WebkitBackdropFilter: 'blur(10px)',
                        border: '1px solid rgba(255, 255, 255, 0.16)',
                        color: '#ffffff',
                        fontSize: '13px',
                        fontWeight: 500,
                        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)',
                    }}
                >
                    <button
                        type="button"
                        onClick={() => setEnabled((prev) => !prev)}
                        aria-pressed={enabled}
                        title={enabled ? 'Pause snow' : 'Enable snow'}
                        style={{
                            background: 'transparent',
                            border: 'none',
                            color: enabled ? '#ffffff' : 'rgba(255, 255, 255, 0.5)',
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            padding: '4px 6px',
                            fontSize: '13px',
                            fontWeight: 500,
                        }}
                    >
                        <span aria-hidden="true">❄</span>
                        <span>{enabled ? 'Snow On' : 'Snow Off'}</span>
                    </button>

                    {enabled && (
                        <>
                            <span
                                aria-hidden="true"
                                style={{
                                    width: '1px',
                                    height: '14px',
                                    background: 'rgba(255, 255, 255, 0.2)',
                                }}
                            />
                            <button
                                type="button"
                                onClick={cycleLevel}
                                title="Change snow intensity"
                                style={{
                                    background: 'rgba(255, 255, 255, 0.12)',
                                    border: 'none',
                                    borderRadius: '999px',
                                    color: '#ffffff',
                                    cursor: 'pointer',
                                    padding: '4px 10px',
                                    fontSize: '12px',
                                    fontWeight: 500,
                                }}
                            >
                                {SNOW_PRESETS[level].label}
                            </button>

                            <span
                                aria-hidden="true"
                                style={{
                                    width: '1px',
                                    height: '14px',
                                    background: 'rgba(255, 255, 255, 0.2)',
                                }}
                            />
                            {/* <button
                                type="button"
                                onClick={handleTiltButtonClick}
                                aria-expanded={popoverOpen}
                                title="Tilt & shake snow controls"
                                style={{
                                    background: tiltEnabled ? '#ffffff' : 'rgba(255, 255, 255, 0.12)',
                                    border: 'none',
                                    borderRadius: '999px',
                                    color: tiltEnabled ? '#000000' : '#ffffff',
                                    cursor: 'pointer',
                                    padding: '4px 10px',
                                    fontSize: '12px',
                                    fontWeight: 600,
                                }}
                            >
                                {tiltEnabled ? 'Tilt On' : 'Tilt Off'}
                            </button> */}
                        </>
                    )}
                </div>
            </div>
        </>
    );
};

const cityText = (d) =>
    d && d.city ? `${d.city}, ${d.country_code || ''}`.replace(/, $/, '') : '';

const newSession = () =>
    window.crypto && window.crypto.randomUUID
        ? window.crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;

const isValidNumber = (val) => typeof val === 'number' && Number.isFinite(val);

const buildSearchUrl = (query, session, bias) => {
    const qs = new URLSearchParams({ q: query, session });
    if (bias && isValidNumber(bias.lat) && isValidNumber(bias.lng)) {
        qs.set('lat', String(bias.lat));
        qs.set('lng', String(bias.lng));
    }
    return `/api/location/search?${qs.toString()}`;
};

const apiRequest = async (label, path, options) => {
    const url = `${API}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_WAIT_MS);
    const started = performance.now();
    log(`${label}: request ->`, url, options || {});

    let res;
    try {
        res = await fetch(url, { ...(options || {}), signal: controller.signal });
    } catch (e) {
        fail(
            `${label}: network failure after ${Math.round(performance.now() - started)}ms. ` +
            'Check: server running? correct port (macOS AirPlay uses 5000)? CORS origin allowed? ' +
            'http/https mixed content? REACT_APP_API_URL correct?',
            e
        );
        throw new Error(e.name === 'AbortError' ? `${label}: request timed out` : `${label}: network error`);
    } finally {
        clearTimeout(timer);
    }

    const raw = await res.text();
    log(`${label}: response <-`, res.status, `${Math.round(performance.now() - started)}ms`, raw.slice(0, 500));

    let data;
    try {
        data = JSON.parse(raw);
    } catch (e) {
        fail(`${label}: response was not JSON. Something other than the Flask API may be on this port.`, raw.slice(0, 200));
        throw new Error(`${label}: invalid response (HTTP ${res.status})`);
    }

    if (!res.ok || data.ok === false) {
        fail(`${label}: API reported failure`, res.status, data);
        throw new Error(data.error || `${label} failed (HTTP ${res.status})`);
    }
    return data;
};

const watchBestPosition = (onFix) =>
    new Promise((resolve, reject) => {
        log('gps: starting watch');
        if (!navigator.geolocation) {
            return reject(new Error('Geolocation is not supported in this browser.'));
        }

        let best = null;
        let done = false;
        let watchId = null;
        let timer = null;

        const finish = (err) => {
            if (done) return;
            done = true;
            if (watchId !== null) navigator.geolocation.clearWatch(watchId);
            clearTimeout(timer);
            if (best) {
                log('gps: finished with best accuracy', best.coords.accuracy);
                resolve(best);
            } else {
                reject(err || new Error('GPS timed out'));
            }
        };

        timer = setTimeout(() => {
            warn('gps: no fix received in time (permission prompt ignored or no signal)');
            finish(new Error('GPS timed out'));
        }, FIRST_FIX_WAIT_MS);

        watchId = navigator.geolocation.watchPosition(
            (pos) => {
                const { latitude, longitude, accuracy } = pos.coords;
                log('gps: fix', { latitude, longitude, accuracy });
                if (!best) {
                    clearTimeout(timer);
                    timer = setTimeout(() => {
                        log('gps: refine window ended');
                        finish();
                    }, REFINE_WAIT_MS);
                }
                if (!best || accuracy < best.coords.accuracy) {
                    best = pos;
                    onFix(pos);
                }
                if (accuracy <= TARGET_ACCURACY) finish();
            },
            (err) => {
                warn('gps: error', err.code, err.message, '(1=denied, 2=unavailable, 3=timeout)');
                if (err.code === 1) finish(err);
                else if (best) finish();
            },
            { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
        );
    });

const reverseLookup = async (lat, lng, accuracy, source) => {
    try {
        const data = await apiRequest('reverse', '/api/location/reverse', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ lat, lng, accuracy }),
        });
        return { ...data, source, accuracy };
    } catch (e) {
        warn('reverse: failed, using raw coordinates instead', e.message);
        const label = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
        return {
            ok: true,
            source,
            lat,
            lng,
            accuracy,
            address: label,
            short_address: label,
            city: '',
            country_code: '',
        };
    }
};

const PinIcon = () => (
    <svg viewBox="0 0 24 24" width="20" height="20">
        <path
            fill="currentColor"
            d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"
        />
    </svg>
);

const SuggestionList = ({ items, onPick }) => (
    <ul className="suggestions" role="listbox">
        {items.map((s) => (
            <li key={s.place_id} role="presentation">
                <button type="button" role="option" className="suggestion-item" onClick={() => onPick(s)}>
                    <span className="suggestion-icon" aria-hidden="true">
                        <PinIcon />
                    </span>
                    <span className="suggestion-text">
                        <strong>{s.short_address || s.address}</strong>
                        <span>{s.secondary || s.address}</span>
                    </span>
                </button>
            </li>
        ))}
        <li className="suggestions-attrib" role="presentation">
            Powered by OpenStreetMap
        </li>
    </ul>
);

const usePlaceSearch = (bias) => {
    const [text, setText] = useState('');
    const [suggestions, setSuggestions] = useState([]);
    const [place, setPlace] = useState(null);
    const [error, setError] = useState('');
    const boxRef = useRef(null);
    const timer = useRef(null);
    const seq = useRef(0);
    const pick = useRef(0);
    const session = useRef(newSession());
    const biasRef = useRef(bias);
    biasRef.current = bias;

    useEffect(() => () => clearTimeout(timer.current), []);

    const onChange = (e) => {
        const value = e.target.value;
        setText(value);
        setPlace(null);
        setError('');
        clearTimeout(timer.current);
        pick.current += 1;
        const mySeq = ++seq.current;

        if (value.trim().length < SEARCH_MIN_CHARS) {
            setSuggestions([]);
            return;
        }

        timer.current = setTimeout(async () => {
            try {
                const path = buildSearchUrl(value.trim(), session.current, biasRef.current);
                const data = await apiRequest('dropoff search', path);
                if (mySeq !== seq.current) return;
                setSuggestions(Array.isArray(data.results) ? data.results : []);
            } catch (err) {
                warn('dropoff search failed:', err.message);
                if (mySeq === seq.current) {
                    setSuggestions([]);
                    setError('Could not search right now. Please try again.');
                }
            }
        }, SEARCH_DEBOUNCE_MS);
    };

    const choose = async (s) => {
        clearTimeout(timer.current);
        seq.current += 1;
        const myPick = ++pick.current;
        setSuggestions([]);
        setError('');
        setText(s.short_address || s.address || '');

        const used = session.current;
        session.current = newSession();

        try {
            const qs = new URLSearchParams({ place_id: s.place_id, session: used });
            const data = await apiRequest('dropoff details', `/api/location/details?${qs.toString()}`);
            if (myPick !== pick.current) return;
            setPlace({ ...data, source: 'search', accuracy: null });
            setText(data.short_address || data.address || '');
        } catch (err) {
            warn('dropoff details failed:', err.message);
            if (myPick === pick.current) setError('Could not load that place. Try another search.');
        }
    };

    const clear = () => {
        clearTimeout(timer.current);
        seq.current += 1;
        pick.current += 1;
        setText('');
        setPlace(null);
        setError('');
        setSuggestions([]);
    };

    const closeSuggestions = () => setSuggestions([]);

    return { text, suggestions, place, error, boxRef, onChange, choose, clear, closeSuggestions };
};

const PreLoginLandingPage_Festive = () => {
    const [pickup, setPickup] = useState('');

    const [mode, setMode] = useState(PICKUP_OPTIONS[0]);
    const [open, setOpen] = useState(false);
    const [when, setWhen] = useState('');
    const dropdownRef = useRef(null);
    const pickupBoxRef = useRef(null);
    const travelCardRef = useRef(null);

    const [cityLabel, setCityLabel] = useState('');
    const [place, setPlace] = useState(null);
    const [locating, setLocating] = useState(false);
    const [locError, setLocError] = useState('');
    const [suggestions, setSuggestions] = useState([]);
    const dropoff = usePlaceSearch(place);

    const runRef = useRef(0);
    const pickRef = useRef(0);
    const manualRef = useRef(false);
    const searchTimer = useRef(null);
    const searchSeq = useRef(0);
    const sessionRef = useRef(newSession());

    useEffect(() => {
        document.title = 'Earn Money by Driving or Get a Ride Now | Vistaride India';
        log('mount: config', {
            API,
            origin: window.location.origin,
            isSecureContext: window.isSecureContext,
            hasGeolocation: 'geolocation' in navigator,
        });

        if (!window.isSecureContext) {
            warn('mount: page is not a secure context, browsers block precise GPS here. Use https or localhost.');
        }

        if (navigator.permissions && navigator.permissions.query) {
            navigator.permissions
                .query({ name: 'geolocation' })
                .then((status) => {
                    log('mount: geolocation permission =', status.state);
                    status.onchange = () => log('permission changed ->', status.state);
                })
                .catch((e) => warn('mount: permissions API failed', e));
        }

        fetch(`${API}/api/health`)
            .then((r) => r.text().then((t) => log('mount: health check', r.status, t)))
            .catch((e) => fail('mount: health check FAILED - backend unreachable or CORS blocked', e));

        handleLocate();
        return () => clearTimeout(searchTimer.current);
    }, []);

    useEffect(() => {
        const onDown = (e) => {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target)) setOpen(false);
            if (pickupBoxRef.current && !pickupBoxRef.current.contains(e.target)) setSuggestions([]);
            if (dropoff.boxRef.current && !dropoff.boxRef.current.contains(e.target)) dropoff.closeSuggestions();
        };
        const onKey = (e) => {
            if (e.key === 'Escape') {
                setOpen(false);
                setSuggestions([]);
                dropoff.closeSuggestions();
            }
        };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, []);

    const applyPlace = (data) => {
        log('applyPlace:', data);
        if (!isValidNumber(data.lat) || !isValidNumber(data.lng)) {
            fail('applyPlace: invalid coordinates, ignoring', data);
            return;
        }
        setPlace(data);
        if (data.source !== 'ip') setPickup(data.short_address || data.address || '');
        const c = cityText(data);
        if (c) setCityLabel(c);
    };

    const handleLocate = async () => {
        const runId = ++runRef.current;
        manualRef.current = false;
        log(`handleLocate: run #${runId} started`);
        setLocating(true);
        setLocError('');
        setSuggestions([]);

        const isCurrent = () => runId === runRef.current && !manualRef.current;

        const ipPromise = apiRequest('ip', '/api/location/ip')
            .then((d) => {
                if (runId === runRef.current) {
                    const c = cityText(d);
                    if (c) setCityLabel(c);
                }
                return d;
            })
            .catch((e) => {
                warn('ip lookup failed:', e.message);
                return null;
            });

        try {
            const best = await watchBestPosition((pos) => {
                if (!isCurrent()) return;
                const { latitude, longitude, accuracy } = pos.coords;
                setPlace({
                    ok: true,
                    source: 'gps',
                    lat: latitude,
                    lng: longitude,
                    accuracy,
                    address: 'Finding your address...',
                });
            });

            if (!isCurrent()) {
                log(`handleLocate: run #${runId} superseded, discarding GPS result`);
                return;
            }

            const { latitude, longitude, accuracy } = best.coords;
            const data = await reverseLookup(latitude, longitude, accuracy, 'gps');
            if (!isCurrent()) {
                log(`handleLocate: run #${runId} superseded after reverse, discarding`);
                return;
            }
            applyPlace(data);
            if (accuracy > ROUGH_ACCURACY) {
                setLocError(
                    `Your device gave a rough fix (about ${Math.round(accuracy)} m). Search your address to set the exact pickup spot.`
                );
            }
        } catch (gpsErr) {
            warn('handleLocate: GPS failed, trying IP fallback', gpsErr.message || gpsErr);
            const ipData = await ipPromise;
            if (!isCurrent()) return;
            if (ipData) {
                applyPlace({ ...ipData, source: 'ip' });
            } else {
                setLocError('Could not detect your location. Search your address to set the pickup.');
            }
        } finally {
            if (runId === runRef.current) setLocating(false);
            log(`handleLocate: run #${runId} finished`);
        }
    };

    const handlePickupChange = (e) => {
        const value = e.target.value;
        setPickup(value);
        setLocError('');
        clearTimeout(searchTimer.current);
        const seq = ++searchSeq.current;

        if (value.trim().length < SEARCH_MIN_CHARS) {
            setSuggestions([]);
            return;
        }

        searchTimer.current = setTimeout(async () => {
            try {
                const path = buildSearchUrl(value.trim(), sessionRef.current, place);
                const data = await apiRequest('search', path);
                if (seq !== searchSeq.current) return;
                setSuggestions(Array.isArray(data.results) ? data.results : []);
            } catch (err) {
                warn('search failed:', err.message);
                if (seq === searchSeq.current) {
                    setSuggestions([]);
                    setLocError('Could not search right now. Please try again.');
                }
            }
        }, SEARCH_DEBOUNCE_MS);
    };

    const clearPickup = () => {
        clearTimeout(searchTimer.current);
        searchSeq.current += 1;
        setPickup('');
        setSuggestions([]);
        setLocError('');
    };

    const pickSuggestion = async (s) => {
        log('suggestion: selected', s);
        manualRef.current = true;
        runRef.current += 1;
        searchSeq.current += 1;
        const pickId = ++pickRef.current;
        clearTimeout(searchTimer.current);
        setSuggestions([]);
        setLocating(false);
        setLocError('');
        setPickup(s.short_address || s.address || '');

        const session = sessionRef.current;
        sessionRef.current = newSession();

        try {
            const qs = new URLSearchParams({ place_id: s.place_id, session });
            const data = await apiRequest('details', `/api/location/details?${qs.toString()}`);
            if (pickId !== pickRef.current) {
                log(`suggestion: #${pickId} superseded, discarding`);
                return;
            }
            applyPlace({ ...data, source: 'search', accuracy: null });
        } catch (err) {
            warn('details failed:', err.message);
            if (pickId === pickRef.current) {
                setLocError('Could not load that place. Try another search.');
            }
        }
    };

    const choose = (option) => {
        log('dropdown: selected', option);
        setMode(option);
        setOpen(false);
    };

    const navigate = useNavigate();
    useEffect(() => {
        if (getSession()) {
            navigate('/go/home');
        }
    });

    return (
        <div className="prelandingbody">
            <SnowfallOverlay
                pickupRef={pickupBoxRef}
                dropoffRef={dropoff.boxRef}
                travelCardRef={travelCardRef}
                pickupSuggestionsOpen={suggestions.length > 0}
                dropoffSuggestionsOpen={dropoff.suggestions.length > 0}
            />
            <LandingPageHeader />

            <main className="hero">
                <section className="hero-left">
                    <div className="hero-city">
                        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                            <path
                                fill="currentColor"
                                d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"
                            />
                        </svg>
                        <span className="hero-city-name">{cityLabel}</span>
                        <button type="button" className="link-btn">Change city</button>
                    </div>

                    <h1 className="hero-title">Go anywhere</h1>

                    <div className="pickup-wrap" ref={dropdownRef}>
                        <button
                            type="button"
                            className="pill-select"
                            aria-haspopup="listbox"
                            aria-expanded={open}
                            onClick={() => setOpen((o) => !o)}
                        >
                            <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
                                <path
                                    fill="currentColor"
                                    d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 5v5.2l4 2.4-.8 1.3L11 13V7h2z"
                                />
                            </svg>
                            <span>{mode}</span>
                            <svg
                                className={`chevron ${open ? 'up' : ''}`}
                                viewBox="0 0 24 24"
                                width="20"
                                height="20"
                                aria-hidden="true"
                            >
                                <path fill="currentColor" d="M7 10l5 5 5-5H7z" />
                            </svg>
                        </button>

                        {open && (
                            <ul className="dropdown" role="listbox">
                                {PICKUP_OPTIONS.map((opt) => (
                                    <li key={opt} role="presentation">
                                        <button
                                            type="button"
                                            role="option"
                                            aria-selected={mode === opt}
                                            className="dropdown-item"
                                            onClick={() => choose(opt)}
                                        >
                                            {opt}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>

                    {mode === 'Schedule later' && (
                        <input
                            type="datetime-local"
                            className="when-input"
                            value={when}
                            min={new Date().toISOString().slice(0, 16)}
                            onChange={(e) => setWhen(e.target.value)}
                            aria-label="Pickup date and time"
                        />
                    )}

                    <div className="route-box">
                        <span className="route-line" aria-hidden="true" />

                        <div className="route-input" ref={pickupBoxRef}>
                            <span className="dot" aria-hidden="true" />
                            <input
                                type="text"
                                placeholder="Pickup location"
                                value={pickup}
                                onChange={handlePickupChange}
                                autoComplete="off"
                            />
                            {pickup && (
                                <button
                                    type="button"
                                    className="clear-btn"
                                    onClick={clearPickup}
                                    aria-label="Clear pickup location"
                                    title="Clear"
                                >
                                    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                                        <path
                                            fill="currentColor"
                                            d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.3 12.9-1.4 1.4-2.9-2.9-2.9 2.9-1.4-1.4 2.9-2.9-2.9-2.9 1.4-1.4 2.9 2.9 2.9-2.9 1.4 1.4-2.9 2.9 2.9 2.9z"
                                        />
                                    </svg>
                                </button>
                            )}
                            <button
                                type="button"
                                className={`locate-btn ${locating ? 'busy' : ''}`}
                                onClick={handleLocate}
                                disabled={locating}
                                aria-label="Use my current location"
                                title="Use my current location"
                            >
                                <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
                                    <path fill="currentColor" d="M3 11l18-8-8 18-2-8-8-2z" />
                                </svg>
                            </button>

                            {suggestions.length > 0 && (
                                <ul className="suggestions" role="listbox">
                                    {suggestions.map((s) => (
                                        <li key={s.place_id} role="presentation">
                                            <button
                                                type="button"
                                                role="option"
                                                className="suggestion-item"
                                                onClick={() => pickSuggestion(s)}
                                            >
                                                <span className="suggestion-icon" aria-hidden="true">
                                                    <svg viewBox="0 0 24 24" width="20" height="20">
                                                        <path
                                                            fill="currentColor"
                                                            d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"
                                                        />
                                                    </svg>
                                                </span>
                                                <span className="suggestion-text">
                                                    <strong>{s.short_address || s.address}</strong>
                                                    <span>{s.secondary || s.address}</span>
                                                </span>
                                            </button>
                                        </li>
                                    ))}
                                    <li className="suggestions-attrib" role="presentation">
                                        Powered by OpenStreetMap
                                    </li>
                                </ul>
                            )}
                        </div>

                        <div className="route-input" ref={dropoff.boxRef}>
                            <span className="square" aria-hidden="true" />
                            <input
                                type="text"
                                placeholder="Dropoff location"
                                value={dropoff.text}
                                onChange={dropoff.onChange}
                                autoComplete="off"
                            />
                            {dropoff.text && (
                                <button
                                    type="button"
                                    className="clear-btn"
                                    onClick={dropoff.clear}
                                    aria-label="Clear dropoff location"
                                    title="Clear"
                                >
                                    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                                        <path
                                            fill="currentColor"
                                            d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.3 12.9-1.4 1.4-2.9-2.9-2.9 2.9-1.4-1.4 2.9-2.9-2.9-2.9 1.4-1.4 2.9 2.9 2.9-2.9 1.4 1.4-2.9 2.9 2.9 2.9z"
                                        />
                                    </svg>
                                </button>
                            )}
                            {dropoff.suggestions.length > 0 && (
                                <SuggestionList items={dropoff.suggestions} onPick={dropoff.choose} />
                            )}
                        </div>
                    </div>

                    {locError && <p className="loc-msg" role="status">{locError}</p>}
                    {dropoff.error && <p className="loc-msg" role="status">{dropoff.error}</p>}

                    <div className="hero-actions">
                        <button type="button" className="btn-white">See prices</button>
                        <a href="/auth/login" className="text-link">Log in to check your activity</a>
                    </div>
                </section>

                <section className="hero-right" aria-hidden="true">
                    <div className="collage-col col-left">
                        {COLLAGE.left.map((src, i) => (
                            <img key={i} src={src} alt="" className={`collage-img l${i + 1}`} />
                        ))}
                    </div>
                    <div className="collage-col col-right">
                        {COLLAGE.right.map((src, i) => (
                            <img key={i} src={src} alt="" className={`collage-img r${i + 1}`} />
                        ))}
                    </div>

                    <div className="travel-card" ref={travelCardRef}>
                        <span>Ready to travel?</span>
                        <button type="button" className="btn-white">Schedule ahead</button>
                    </div>
                </section>
            </main>

            <div className="slidingdesignlandingpage">
                <div className="imgsectionlanding">
                    <img src="https://tb-static.uber.com/prod/udam-assets/f614283b-4cc9-41ab-b7d7-69e7a5bc16be.gif" alt="" />
                </div>
            </div>
            <RequestRide_Section />
            <Morewwaystosevistaride />
        </div>
    );
};

export default PreLoginLandingPage_Festive;